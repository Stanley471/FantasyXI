import { prisma } from "../../config/db.js";
import { MembershipStatus } from "../../types/index.js";
import { LeagueForbiddenError, LeagueNotFoundError } from "./leagueService.js";
import {
  buildHybridCupSchedule,
  buildHybridKnockoutFirstRound,
  computeHybridGroupStandings,
  hybridKnockoutRoundName,
  rankHybridCupQualifiers,
  HybridCupValidationError,
  type HybridCupGroup,
  type HybridCupGroupStanding,
} from "./hybridCupScheduler.js";

export class HybridCupNotFoundError extends Error {
  constructor(leagueId: string) {
    super(`No hybrid cup exists for league ${leagueId}`);
    this.name = "HybridCupNotFoundError";
  }
}

export interface CreateHybridCupInput {
  leagueId: string;
  requesterUserId?: string;
  startGameweekId: number;
  groupCount: number;
  qualifiersPerGroup: number;
  legs?: number;
  seededMemberIds?: string[];
}

export interface HybridCupCreateResult {
  bracketId: string;
  leagueId: string;
  startGameweekId: number;
  groupCount: number;
  groupRounds: number;
  qualifiersPerGroup: number;
  groups: HybridCupGroup[];
  knockoutStartGameweekId: number;
  knockoutSize: number;
  knockoutRounds: number;
  totalRounds: number;
  fixturesCreated: number;
}

export interface HybridCupState {
  bracket: any;
  groups: Array<{
    label: string;
    standings: HybridCupGroupStanding[];
    fixtures: any[];
  }>;
  groupFixtures: any[];
  knockout: {
    rounds: Array<{
      round: number;
      name: string;
      gameweekId: number | null;
      fixtures: any[];
    }>;
    championMemberId: string | null;
  };
}

function uniqueMemberIds(fixtures: any[]): string[] {
  return [
    ...new Set<string>(
      fixtures.flatMap((fixture) =>
        [fixture.homeMemberId, fixture.awayMemberId].filter(
          (memberId): memberId is string => typeof memberId === "string" && memberId.length > 0
        )
      )
    ),
  ].sort((a, b) => a.localeCompare(b));
}

export class HybridCupService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  public async createHybridCup(input: CreateHybridCupInput): Promise<HybridCupCreateResult> {
    const league = await this.db.league.findUnique({
      where: { id: input.leagueId },
      select: {
        id: true,
        creatorId: true,
        startGameweekId: true,
        endGameweekId: true,
      },
    });
    if (!league) throw new LeagueNotFoundError(input.leagueId);
    if (input.requesterUserId && league.creatorId !== input.requesterUserId) {
      throw new LeagueForbiddenError("Only the league creator can schedule a cup");
    }

    const members: Array<{ id: string }> = await this.db.leagueMember.findMany({
      where: { leagueId: input.leagueId, status: MembershipStatus.ACTIVE },
      orderBy: [
        { h2hPoints: "desc" },
        { totalPoints: "desc" },
        { pointsFor: "desc" },
        { joinedAt: "asc" },
      ],
      select: { id: true },
    });
    const activeMemberIds = members.map((member) => member.id);
    let participants = activeMemberIds;
    if (input.seededMemberIds) {
      const activeSet = new Set(activeMemberIds);
      const invalid = input.seededMemberIds.filter((memberId) => !activeSet.has(memberId));
      if (invalid.length > 0) {
        throw new HybridCupValidationError(`Not active league members: ${invalid.join(", ")}`);
      }
      participants = input.seededMemberIds;
    }

    const schedule = buildHybridCupSchedule(participants, {
      groupCount: input.groupCount,
      qualifiersPerGroup: input.qualifiersPerGroup,
      legs: input.legs,
    });

    const groupStageEndGameweekId = input.startGameweekId + schedule.groupRounds - 1;
    const knockoutStartGameweekId = groupStageEndGameweekId + 1;
    const finalGameweekId = knockoutStartGameweekId + schedule.knockoutRounds - 1;
    if (
      input.startGameweekId < league.startGameweekId ||
      finalGameweekId > league.endGameweekId
    ) {
      throw new HybridCupValidationError(
        `A ${schedule.groupRounds + schedule.knockoutRounds}-round hybrid cup starting in gameweek ${input.startGameweekId} does not fit the league's gameweeks`
      );
    }

    const existingCupFixtures = await this.db.leagueFixture.count({
      where: { leagueId: input.leagueId, isCup: true },
    });
    if (existingCupFixtures > 0) {
      throw new HybridCupValidationError("This league already has a cup");
    }

    const fixtureData = schedule.groupStage.flatMap((round) =>
      round.matches
        .filter((match) => match.away !== null)
        .map((match) => ({
          leagueId: input.leagueId,
          gameweekId: input.startGameweekId + round.round - 1,
          homeMemberId: match.home,
          awayMemberId: match.away,
          isCup: true,
          cupStage: "GROUP",
          cupGroup: match.group,
          playoffRound: round.round,
          playoffSlot: match.slot,
        }))
    );

    return this.db.$transaction(async (tx: any) => {
      const bracket = await tx.playoffBracket.create({
        data: {
          leagueId: input.leagueId,
          format: schedule.knockoutSize,
          status: "CREATED",
          stage: "GROUP_STAGE",
          startGameweekId: input.startGameweekId,
          currentRound: 1,
          totalRounds: schedule.groupRounds + schedule.knockoutRounds,
          groupCount: schedule.groupCount,
          groupRounds: schedule.groupRounds,
          qualifiersPerGroup: schedule.qualifiersPerGroup,
          knockoutStartGameweekId,
          knockoutSize: schedule.knockoutSize,
          knockoutRounds: schedule.knockoutRounds,
        },
      });

      await tx.leagueFixture.createMany({ data: fixtureData });

      return {
        bracketId: bracket.id,
        leagueId: input.leagueId,
        startGameweekId: input.startGameweekId,
        groupCount: schedule.groupCount,
        groupRounds: schedule.groupRounds,
        qualifiersPerGroup: schedule.qualifiersPerGroup,
        groups: schedule.groups,
        knockoutStartGameweekId,
        knockoutSize: schedule.knockoutSize,
        knockoutRounds: schedule.knockoutRounds,
        totalRounds: schedule.groupRounds + schedule.knockoutRounds,
        fixturesCreated: fixtureData.length,
      };
    });
  }

  public async getHybridCupState(leagueId: string): Promise<HybridCupState | null> {
    const bracket = await this.db.playoffBracket.findFirst({
      where: { leagueId, groupCount: { not: null } },
      orderBy: { createdAt: "desc" },
    });
    if (!bracket) return null;

    const fixtures: any[] = await this.db.leagueFixture.findMany({
      where: { leagueId, isCup: true },
      orderBy: [
        { gameweekId: "asc" },
        { playoffRound: "asc" },
        { playoffSlot: "asc" },
      ],
    });
    const groupFixtures = fixtures.filter((fixture) => fixture.cupStage === "GROUP");
    const knockoutFixtures = fixtures.filter((fixture) => fixture.cupStage !== "GROUP");
    const groupLabels = [
      ...new Set<string>(
        groupFixtures
          .map((fixture) => fixture.cupGroup)
          .filter((label): label is string => typeof label === "string" && label.length > 0)
      ),
    ].sort((a, b) => a.localeCompare(b));

    const groups = groupLabels.map((label) => {
      const fixturesForGroup = groupFixtures.filter((fixture) => fixture.cupGroup === label);
      return {
        label,
        standings: computeHybridGroupStandings(
          uniqueMemberIds(fixturesForGroup),
          fixturesForGroup
        ),
        fixtures: fixturesForGroup,
      };
    });

    const knockoutRounds = bracket.knockoutRounds ?? Math.log2(bracket.knockoutSize ?? 2);
    const roundNumbers = [
      ...new Set<number>(
        knockoutFixtures
          .map((fixture) => fixture.playoffRound)
          .filter((round): round is number => typeof round === "number")
      ),
    ].sort((a, b) => a - b);
    const rounds = roundNumbers.map((round) => {
      const fixturesForRound = knockoutFixtures.filter(
        (fixture) => fixture.playoffRound === round
      );
      return {
        round,
        name: hybridKnockoutRoundName(round, knockoutRounds),
        gameweekId: fixturesForRound[0]?.gameweekId ?? null,
        fixtures: fixturesForRound,
      };
    });
    const finalFixtures = knockoutFixtures.filter(
      (fixture) => fixture.playoffRound === knockoutRounds
    );
    const championMemberId =
      bracket.championMemberId ??
      (finalFixtures.length === 1 && finalFixtures[0].isFinished
        ? finalFixtures[0].winnerMemberId ?? finalFixtures[0].homeMemberId ?? null
        : null);

    return {
      bracket,
      groups,
      groupFixtures,
      knockout: { rounds, championMemberId },
    };
  }

  public async resolveGroupStage(leagueId: string) {
    const bracket = await this.db.playoffBracket.findFirst({
      where: { leagueId, groupCount: { not: null } },
      orderBy: { createdAt: "desc" },
    });
    if (!bracket) throw new HybridCupNotFoundError(leagueId);
    if (bracket.stage === "KNOCKOUT" || bracket.stage === "COMPLETED") {
      throw new HybridCupValidationError("The group stage has already been resolved");
    }

    const groupFixtures: any[] = await this.db.leagueFixture.findMany({
      where: { leagueId, isCup: true, cupStage: "GROUP" },
    });
    if (groupFixtures.length === 0) {
      throw new HybridCupValidationError("No group-stage fixtures were found for this cup");
    }
    if (groupFixtures.some((fixture) => !fixture.isFinished)) {
      throw new HybridCupValidationError(
        "All group-stage fixtures must be finished before resolving the group stage"
      );
    }

    const groupLabels = [
      ...new Set<string>(
        groupFixtures
          .map((fixture) => fixture.cupGroup)
          .filter((label): label is string => typeof label === "string" && label.length > 0)
      ),
    ].sort((a, b) => a.localeCompare(b));
    const rankedGroups = groupLabels.map((label) => {
      const fixturesForGroup = groupFixtures.filter((fixture) => fixture.cupGroup === label);
      return {
        label,
        standings: computeHybridGroupStandings(
          uniqueMemberIds(fixturesForGroup),
          fixturesForGroup
        ),
      };
    });
    const qualifiersPerGroup = bracket.qualifiersPerGroup ?? 2;
    const qualifiers = rankHybridCupQualifiers(rankedGroups, qualifiersPerGroup);
    const pairings = buildHybridKnockoutFirstRound(qualifiers);
    const knockoutStartGameweekId =
      bracket.knockoutStartGameweekId ??
      bracket.startGameweekId + (bracket.groupRounds ?? 0);

    const existingKnockout = await this.db.leagueFixture.count({
      where: { leagueId, isCup: true, cupStage: "KNOCKOUT" },
    });
    if (existingKnockout > 0) {
      throw new HybridCupValidationError("The knockout stage has already been created");
    }

    await this.db.$transaction(async (tx: any) => {
      await tx.leagueFixture.createMany({
        data: pairings.map((pairing) => ({
          leagueId,
          gameweekId: knockoutStartGameweekId,
          homeMemberId: pairing.home,
          awayMemberId: pairing.away,
          isCup: true,
          cupStage: "KNOCKOUT",
          cupGroup: null,
          playoffRound: 1,
          playoffSlot: pairing.slot,
        })),
      });
      await tx.playoffBracket.update({
        where: { id: bracket.id },
        data: {
          stage: "KNOCKOUT",
          status: "IN_PROGRESS",
          currentRound: (bracket.groupRounds ?? 0) + 1,
        },
      });
    });

    return {
      bracketId: bracket.id,
      qualifiers,
      round: 1,
      gameweekId: knockoutStartGameweekId,
      pairings,
    };
  }
}

export const hybridCupService = new HybridCupService();

export default hybridCupService;
