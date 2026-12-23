import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LeagueStatus, MembershipStatus, Position } from "../types/index.js";
import {
  buildPlayerXPProjection,
  computeFixtureXPProjection,
  computeIctRates,
  computeMinutesProjection,
  deriveIctRecord,
  type IctRates,
  type PlayerHistoryRecord,
  type PlayerXPProjection,
} from "../services/fpl/xpProjectionEngine.js";
import {
  analyzeRateMyTeam,
  RateMyTeamNotFoundError,
  RateMyTeamService,
  type RateMyTeamSquadPlayer,
} from "../services/squad/rateMyTeamService.js";
import {
  LeagueService,
  LeagueValidationError,
} from "../services/league/leagueService.js";
import { SquadService } from "../services/squad/squadService.js";
import { SquadValidationError } from "../services/squad/squadValidator.js";
import {
  findLeagueSquadOverrideViolation,
  validatePrivateLeagueOverrideSettings,
} from "../services/league/leagueOverrideRules.js";
import {
  buildHybridCupSchedule,
  buildHybridKnockoutFirstRound,
  computeHybridGroupStandings,
  HybridCupValidationError,
  rankHybridCupQualifiers,
} from "../services/league/hybridCupScheduler.js";
import { HybridCupService } from "../services/league/hybridCupService.js";

const futureDeadline = new Date("2099-01-01T00:00:00.000Z");

function makeTeam(id: number, overall: number, attack: number, defence: number) {
  return {
    id,
    name: `Team ${id}`,
    shortName: `T${id}`,
    strengthOverallHome: overall,
    strengthOverallAway: overall,
    strengthAttackHome: attack,
    strengthAttackAway: attack,
    strengthDefenceHome: defence,
    strengthDefenceAway: defence,
  };
}

const explicitHistory: PlayerHistoryRecord[] = [
  { gameweekId: 3, fixtureId: 3, minutes: 90, totalPoints: 9, influence: 30, creativity: 20, threat: 10, ictIndex: 6 },
  { gameweekId: 2, fixtureId: 2, minutes: 90, totalPoints: 7, influence: 26, creativity: 18, threat: 12, ictIndex: 5.6 },
  { gameweekId: 1, fixtureId: 1, minutes: 90, totalPoints: 6, influence: 24, creativity: 16, threat: 14, ictIndex: 5.4 },
];

describe("ICT expected points projections", () => {
  it("derives recency weighted ICT rates from gameweek history", () => {
    const rates = computeIctRates(explicitHistory, "MID");
    assert.equal(rates.source, "gameweek_history");
    assert.equal(rates.sampleSize, 3);
    assert.ok(rates.influencePer90 > 11);
    assert.ok(rates.creativityPer90 > 0);
    assert.ok(rates.threatPer90 > 0);
  });

  it("falls back to a season aggregate and then a positional baseline", () => {
    const aggregate = computeIctRates([], "MID", {
      minutesPlayed: 900,
      influence: "300",
      creativity: "200",
      threat: "100",
    });
    assert.equal(aggregate.source, "season_aggregate");
    assert.equal(aggregate.sampleSize, 10);
    assert.equal(aggregate.influencePer90, 30);
    assert.equal(aggregate.creativityPer90, 20);
    assert.equal(aggregate.threatPer90, 10);

    const baseline = computeIctRates([], "FWD");
    assert.equal(baseline.source, "positional_baseline");
    assert.equal(baseline.sampleSize, 0);
  });

  it("derives fallback ICT inputs when FPL fields are missing", () => {
    const derived = deriveIctRecord({
      gameweekId: 1,
      minutes: 90,
      totalPoints: 8,
      goals: 1,
      assists: 1,
      bps: 30,
      bonus: 2,
    });
    assert.equal(derived.explicit, false);
    assert.ok(derived.influence > 0);
    assert.ok(derived.creativity > 0);
    assert.ok(derived.threat > 0);
  });

  it("reduces expected minutes for unavailable and doubtful players", () => {
    const history: PlayerHistoryRecord[] = Array.from({ length: 5 }, (_, index) => ({
      gameweekId: index + 1,
      fixtureId: index + 1,
      minutes: 90,
      totalPoints: 6,
    }));
    const available = computeMinutesProjection({ history, position: "FWD", status: "a" });
    assert.equal(available.pPlay, 1);
    assert.equal(available.p60, 1);
    assert.equal(available.appearancePoints, 2);
    assert.equal(available.expectedMinutes, 80);

    const injured = computeMinutesProjection({ history, position: "FWD", status: "i" });
    assert.equal(injured.expectedMinutes, 0);
    const doubtful = computeMinutesProjection({
      history,
      position: "FWD",
      status: "d",
      chanceOfPlayingNextRound: 50,
    });
    assert.equal(doubtful.pPlay, 0.5);
  });

  it("scores easier fixtures higher and projects a complete player horizon", () => {
    const ict = computeIctRates(explicitHistory, "MID");
    const minutes = computeMinutesProjection({ history: explicitHistory, position: "MID" });
    const easy = computeFixtureXPProjection({
      position: "MID",
      ict,
      minutes,
      history: explicitHistory,
      difficulty: { fdr: 1, attackFdr: 1, defenceFdr: 1 },
      isHome: true,
    });
    const hard = computeFixtureXPProjection({
      position: "MID",
      ict,
      minutes,
      history: explicitHistory,
      difficulty: { fdr: 5, attackFdr: 5, defenceFdr: 5 },
      isHome: false,
    });
    assert.ok(easy.xP > hard.xP);
    assert.ok(easy.xP <= 20);

    const now = new Date("2026-12-17T12:00:00.000Z");
    const projection = buildPlayerXPProjection({
      player: {
        id: 1,
        displayName: "Projected Mid",
        position: "MID",
        teamId: 1,
        status: "a",
        minutesPlayed: 900,
        influence: 300,
        creativity: 200,
        threat: 100,
        team: makeTeam(1, 1400, 1400, 1400),
      },
      history: explicitHistory,
      gameweekIds: [7],
      fixtures: [
        {
          id: 70,
          gameweekId: 7,
          homeTeamId: 1,
          awayTeamId: 2,
          kickoffTime: new Date("2026-12-18T15:00:00.000Z"),
          homeTeam: makeTeam(1, 1400, 1400, 1400),
          awayTeam: makeTeam(2, 1250, 1200, 1300),
        },
      ],
      horizon: 1,
      now,
    });
    assert.equal(projection.playerId, 1);
    assert.equal(projection.gameweeks[0].fixtures.length, 1);
    assert.equal(projection.gameweeks[0].fixtures[0].isHome, true);
    assert.equal(projection.gameweeks[0].fixtures[0].opponentTeamId, 2);
    assert.ok(projection.totalXP > 0);
    assert.equal(projection.generatedAt, now.toISOString());
  });
});

const squadPositions: Array<"GKP" | "DEF" | "MID" | "FWD"> = [
  "GKP", "GKP",
  "DEF", "DEF", "DEF", "DEF", "DEF",
  "MID", "MID", "MID", "MID", "MID",
  "FWD", "FWD", "FWD",
];
const starterIndexes = new Set([0, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13]);

function makeRateMyTeamPlayers(): RateMyTeamSquadPlayer[] {
  return squadPositions.map((position, index) => ({
    playerId: index + 1,
    displayName: `Player ${index + 1}`,
    position,
    teamId: (index % 10) + 1,
    price: 4.5,
    isStarter: starterIndexes.has(index),
    isCaptain: index === 7,
    isViceCaptain: index === 8,
    status: "a",
    chanceOfPlayingNextRound: null,
  }));
}

function makeProjection(playerId: number, xP: number, fdr = 3, minutes = 80): PlayerXPProjection {
  return {
    playerId,
    playerName: `Player ${playerId}`,
    position: "MID",
    teamId: (playerId % 10) + 1,
    horizon: 1,
    totalXP: xP,
    averageXP: xP,
    averageFdr: fdr,
    ict: { influencePer90: 11, creativityPer90: 9, threatPer90: 9, ictIndexPer90: 2.9, sampleSize: 5, source: "gameweek_history" },
    minutes: { expectedMinutes: minutes, pPlay: 1, p60: 1, appearancePoints: 2 },
    gameweeks: [
      {
        gameweekId: 1,
        xP,
        fixtures: [
          {
            fixtureId: playerId,
            gameweekId: 1,
            kickoffTime: null,
            opponentTeamId: 99,
            opponentTeamName: "Opponent",
            isHome: true,
            difficulty: { fdr: fdr as 1 | 2 | 3 | 4 | 5, attackFdr: fdr as 1 | 2 | 3 | 4 | 5, defenceFdr: fdr as 1 | 2 | 3 | 4 | 5 },
            expectedMinutes: minutes,
            xP,
            breakdown: {
              appearancePoints: 2,
              influencePoints: 0,
              creativityPoints: 0,
              threatPoints: 0,
              cleanSheetPoints: 0,
              bonusPoints: 0,
              cardPoints: 0,
              fixtureMultiplier: 1,
            },
          },
        ],
      },
    ],
    generatedAt: new Date("2026-12-17T12:00:00.000Z").toISOString(),
  };
}

describe("Rate My Team analyzer", () => {
  it("returns a complete tactical report for a valid squad", () => {
    const players = makeRateMyTeamPlayers();
    const projections = new Map<number, PlayerXPProjection>(
      players.map((player, index) => [player.playerId, makeProjection(player.playerId, index === 7 ? 12 : 8)])
    );
    const report = analyzeRateMyTeam({
      squadId: "squad-1",
      squadName: "Test XI",
      players,
      projections,
      horizon: 1,
    });
    assert.equal(report.formation, "4-4-2");
    assert.deepEqual(report.positionCounts, { GKP: 2, DEF: 5, MID: 5, FWD: 3 });
    assert.ok(report.overallScore >= 0 && report.overallScore <= 100);
    assert.ok(report.expectedPoints.startingXI > 0);
    assert.equal(report.fixtureRun.byGameweek.length, 1);
    assert.equal(report.captaincy.optimal, true);
  });

  it("flags an unavailable starter and recommends a captaincy switch", () => {
    const players = makeRateMyTeamPlayers();
    players[0] = { ...players[0], status: "i", chanceOfPlayingNextRound: 0 };
    const projections = new Map<number, PlayerXPProjection>(
      players.map((player, index) => [player.playerId, makeProjection(player.playerId, index === 12 ? 16 : 8)])
    );
    const report = analyzeRateMyTeam({
      squadId: "squad-1",
      squadName: "Risk XI",
      players,
      projections,
      horizon: 1,
    });
    assert.equal(report.risk.unavailable, 1);
    assert.equal(report.risk.startingXIUnavailable, 1);
    assert.equal(report.captaincy.optimal, false);
    assert.ok(report.recommendations.some((item) => item.code === "unavailable_starter"));
    assert.ok(report.recommendations.some((item) => item.code === "captaincy_switch"));
  });

  it("throws a not-found error for an unknown squad", async () => {
    const service = new RateMyTeamService({ squad: { findUnique: async () => null } } as any);
    await assert.rejects(() => service.analyzeSquad("missing"), RateMyTeamNotFoundError);
  });
});

function makeSquadFixture() {
  const players = squadPositions.map((position, index) => ({
    id: index + 1,
    teamId: index < 3 ? 1 : (index % 7) + 2,
    position: position as Position,
    price: 4.5,
    displayName: `Player ${index + 1}`,
  }));
  const selections = players.map((player, index) => ({
    playerId: player.id,
    isStarter: starterIndexes.has(index),
    isCaptain: index === 7,
    isViceCaptain: index === 8,
    positionOrder: index,
  }));
  const existing = {
    id: "squad-1",
    userId: "user-1",
    name: "Test Squad",
    budgetRemaining: 32.5,
    freeTransfers: 1,
    freeTransfersGameweekId: null,
    updatedAt: new Date("2026-12-17T12:00:00.000Z"),
    players: players.map((player, index) => ({
      squadId: "squad-1",
      playerId: player.id,
      purchasePrice: 4.5,
      isCaptain: index === 7,
      isViceCaptain: index === 8,
      isStarter: starterIndexes.has(index),
      positionOrder: index,
      player,
    })),
  };
  return { players, selections, existing };
}

describe("Private league override rules", () => {
  it("validates override ranges", () => {
    assert.equal(validatePrivateLeagueOverrideSettings({}).length, 0);
    assert.equal(validatePrivateLeagueOverrideSettings({ squadBudget: 95.5, maxPlayersPerClub: 2 }).length, 0);
    assert.equal(validatePrivateLeagueOverrideSettings({ squadBudget: 0, maxPlayersPerClub: 0 }).length, 2);
    assert.equal(validatePrivateLeagueOverrideSettings({ squadBudget: 90.55 }).length, 1);
  });

  it("detects budget and per-club violations", () => {
    const players = [
      { teamId: 1, price: 20, teamName: "Club One" },
      { teamId: 1, price: 20, teamName: "Club One" },
      { teamId: 1, price: 20, teamName: "Club One" },
    ];
    assert.match(
      findLeagueSquadOverrideViolation({ squadBudget: 50 }, players) ?? "",
      /exceeds the private league budget/
    );
    assert.match(
      findLeagueSquadOverrideViolation({ squadBudget: 100, maxPlayersPerClub: 2 }, players) ?? "",
      /private league maximum is 2 per club/
    );
    assert.equal(findLeagueSquadOverrideViolation({ squadBudget: 100, maxPlayersPerClub: 3 }, players), null);
  });

  it("only allows overrides on private leagues", async () => {
    const service = new LeagueService({} as any);
    await assert.rejects(
      () =>
        service.createLeague("user-1", {
          name: "Public Oversight",
          entryFee: 0,
          startGameweekId: 1,
          endGameweekId: 2,
          squadId: "squad-1",
          isPrivate: false,
          squadBudget: 90,
        }),
      LeagueValidationError
    );
  });

  it("rejects joining a league with a squad outside the override limits", async () => {
    const { existing } = makeSquadFixture();
    const league = {
      id: "league-1",
      status: LeagueStatus.UPCOMING,
      isPrivate: false,
      currentMembers: 1,
      maxMembers: 10,
      entryFee: 0,
      squadBudget: "10.0",
      maxPlayersPerClub: null,
      startGameweekId: 1,
      endGameweekId: 2,
      startGameweek: { deadline: futureDeadline },
    };
    const db: any = {
      league: { findUnique: async () => league },
      leagueMember: { findUnique: async () => null },
      squad: { findFirst: async () => existing },
    };
    await assert.rejects(
      () => new LeagueService(db).joinLeague("league-1", "user-1", "squad-1"),
      LeagueValidationError
    );
  });

  it("rejects squad edits that violate a league override", async () => {
    const { players, selections, existing } = makeSquadFixture();
    const makeService = (memberships: Array<{ league: any }>) => {
      const tx: any = {
        $queryRaw: async () => [],
        squad: { findUnique: async () => existing },
        gameweek: { findFirst: async () => null },
        player: { findMany: async () => players },
        leagueMember: { findMany: async () => memberships },
      };
      const db: any = {
        squad: { findUnique: async () => existing },
        gameweek: { findFirst: async () => null },
        $transaction: async (callback: (client: any) => Promise<unknown>) => callback(tx),
      };
      return new SquadService(db);
    };

    await assert.rejects(
      () => makeService([{ league: { squadBudget: 10, maxPlayersPerClub: null } }]).updateSquad(
        "squad-1",
        { players: selections },
        "user-1"
      ),
      SquadValidationError
    );
    await assert.rejects(
      () => makeService([{ league: { squadBudget: 500, maxPlayersPerClub: 2 } }]).updateSquad(
        "squad-1",
        { players: selections },
        "user-1"
      ),
      SquadValidationError
    );
  });
});

describe("Hybrid cup group and knockout scheduler", () => {
  const participants = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"];

  it("builds deterministic snake seeded groups and a round robin schedule", () => {
    const schedule = buildHybridCupSchedule(participants, { groupCount: 2, qualifiersPerGroup: 2 });
    assert.deepEqual(schedule.groups.map((group) => group.label), ["A", "B"]);
    assert.deepEqual(schedule.groups[0].participants, ["m1", "m4", "m5", "m8"]);
    assert.deepEqual(schedule.groups[1].participants, ["m2", "m3", "m6", "m7"]);
    assert.equal(schedule.groupRounds, 3);
    assert.equal(schedule.groupStage.length, 3);
    assert.ok(schedule.groupStage.every((round) => round.matches.length === 4));
    assert.equal(schedule.knockoutSize, 4);
    assert.equal(schedule.knockoutRounds, 2);
    assert.equal(schedule.knockoutBracket[0].matches[0].home, "1A");
    assert.equal(schedule.knockoutBracket[0].matches[0].away, "2B");
  });

  it("supports two legged group ties", () => {
    const schedule = buildHybridCupSchedule(participants, { groupCount: 2, qualifiersPerGroup: 2, legs: 2 });
    assert.equal(schedule.groupRounds, 6);
  });

  it("rejects invalid hybrid cup configurations", () => {
    assert.throws(
      () => buildHybridCupSchedule(["m1", "m1", "m2", "m3"], { groupCount: 2, qualifiersPerGroup: 1 }),
      HybridCupValidationError
    );
    assert.throws(
      () => buildHybridCupSchedule(participants, { groupCount: 5, qualifiersPerGroup: 1 }),
      HybridCupValidationError
    );
    assert.throws(
      () => buildHybridCupSchedule(participants, { groupCount: 2, qualifiersPerGroup: 3 }),
      HybridCupValidationError
    );
  });

  it("ranks group qualifiers with deterministic tie-breaks", () => {
    const standings = computeHybridGroupStandings(
      ["a", "b", "c", "d"],
      [
        { homeMemberId: "a", awayMemberId: "b", homeScore: 60, awayScore: 40, isFinished: true },
        { homeMemberId: "c", awayMemberId: "d", homeScore: 50, awayScore: 50, isFinished: true },
        { homeMemberId: "a", awayMemberId: "c", homeScore: 30, awayScore: 40, isFinished: true },
        { homeMemberId: "b", awayMemberId: "d", homeScore: 50, awayScore: 45, isFinished: true },
        { homeMemberId: "a", awayMemberId: "d", homeScore: 70, awayScore: 20, isFinished: false },
      ]
    );
    assert.deepEqual(standings.map((standing) => standing.memberId), ["c", "a", "b", "d"]);
    assert.deepEqual(standings.map((standing) => standing.points), [4, 3, 3, 1]);

    const qualifiers = rankHybridCupQualifiers(
      [
        { label: "A", standings },
        { label: "B", standings },
      ],
      2
    );
    assert.equal(qualifiers.length, 4);
    const firstRound = buildHybridKnockoutFirstRound(qualifiers);
    assert.equal(firstRound[0].home, qualifiers[0]);
    assert.equal(firstRound[0].away, qualifiers[3]);
  });

  it("persists group fixtures and seeds the knockout stage after group completion", async () => {
    const state = {
      league: {
        id: "league-1",
        creatorId: "user-1",
        startGameweekId: 1,
        endGameweekId: 10,
      },
      members: participants.map((id) => ({ id })),
      fixtures: [] as any[],
      brackets: [] as any[],
    };
    const db: any = {
      league: { findUnique: async () => state.league },
      leagueMember: { findMany: async () => state.members },
      leagueFixture: {
        count: async ({ where }: any) =>
          state.fixtures.filter(
            (fixture) =>
              fixture.leagueId === where.leagueId &&
              (where.isCup === undefined || fixture.isCup === where.isCup) &&
              (where.cupStage === undefined || fixture.cupStage === where.cupStage)
          ).length,
        createMany: async ({ data }: any) => {
          state.fixtures.push(
            ...data.map((fixture: any, index: number) => ({
              id: `fixture-${state.fixtures.length + index + 1}`,
              isFinished: false,
              homeScore: null,
              awayScore: null,
              winnerMemberId: null,
              ...fixture,
            }))
          );
          return { count: data.length };
        },
        findMany: async ({ where }: any) =>
          state.fixtures.filter(
            (fixture) =>
              fixture.leagueId === where.leagueId &&
              (where.isCup === undefined || fixture.isCup === where.isCup) &&
              (where.cupStage === undefined || fixture.cupStage === where.cupStage)
          ),
      },
      playoffBracket: {
        create: async ({ data }: any) => {
          const bracket = { id: "bracket-1", ...data };
          state.brackets.push(bracket);
          return bracket;
        },
        findFirst: async () => state.brackets[state.brackets.length - 1] ?? null,
        update: async ({ where, data }: any) => {
          const bracket = state.brackets.find((item) => item.id === where.id);
          Object.assign(bracket, data);
          return bracket;
        },
      },
      $transaction: async (callback: (client: any) => Promise<unknown>) => callback(db),
    };

    const service = new HybridCupService(db);
    const created = await service.createHybridCup({
      leagueId: "league-1",
      requesterUserId: "user-1",
      startGameweekId: 1,
      groupCount: 2,
      qualifiersPerGroup: 2,
    });
    assert.equal(created.fixturesCreated, 12);
    assert.equal(state.brackets[0].stage, "GROUP_STAGE");
    assert.ok(state.fixtures.every((fixture) => fixture.cupStage === "GROUP"));

    await assert.rejects(() => service.resolveGroupStage("league-1"), HybridCupValidationError);
    state.fixtures.forEach((fixture, index) => {
      fixture.isFinished = true;
      fixture.homeScore = 60 - (index % 3) * 10;
      fixture.awayScore = 40;
    });
    const resolved = await service.resolveGroupStage("league-1");
    assert.equal(resolved.qualifiers.length, 4);
    assert.equal(new Set(resolved.qualifiers).size, 4);
    assert.equal(resolved.pairings.length, 2);
    assert.equal(state.brackets[0].stage, "KNOCKOUT");
    assert.equal(state.fixtures.filter((fixture) => fixture.cupStage === "KNOCKOUT").length, 2);
  });
});
