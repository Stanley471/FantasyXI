import { prisma } from "../../config/db.js";
import { ChipType } from "../../types/index.js";
import { computeFixtureDifficulty, type TeamStrengths } from "../analytics/playerAnalyticsEngine.js";
import {
  calculateDoubleGameweekAdvice,
  type DgwAdvisorResult,
  type DgwChipAvailability,
  type DgwFixtureInfo,
  type DgwPlayerInput,
} from "./doubleGameweekAdvisor.js";

export class DoubleGameweekAdvisorNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = "DoubleGameweekAdvisorNotFoundError";
  }
}

export class DoubleGameweekAdvisorValidationError extends Error {
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "DoubleGameweekAdvisorValidationError";
  }
}

export class DoubleGameweekAdvisorService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  private async loadGameweek(gameweekId?: number) {
    if (gameweekId !== undefined) {
      if (!Number.isInteger(gameweekId) || gameweekId <= 0) {
        throw new DoubleGameweekAdvisorValidationError("gameweekId must be a positive integer");
      }
      const gameweek = await this.db.gameweek.findUnique({ where: { id: gameweekId } });
      if (!gameweek) {
        throw new DoubleGameweekAdvisorNotFoundError(`Gameweek ${gameweekId} was not found`);
      }
      return gameweek;
    }

    const current = await this.db.gameweek.findFirst({
      where: { isFinished: false },
      orderBy: { deadline: "asc" },
    });
    if (!current) {
      throw new DoubleGameweekAdvisorNotFoundError("No upcoming gameweek was found");
    }
    return current;
  }

  private async loadPlayerFixtures(teamIds: number[], gameweekId: number) {
    const fixtureMap = new Map<number, DgwFixtureInfo[]>();
    if (!this.db.fixture?.findMany || teamIds.length === 0) return fixtureMap;

    const fixtures = await this.db.fixture.findMany({
      where: {
        gameweekId,
        OR: [{ homeTeamId: { in: teamIds } }, { awayTeamId: { in: teamIds } }],
      },
      include: { homeTeam: true, awayTeam: true },
      orderBy: [{ kickoffTime: "asc" }, { id: "asc" }],
    });

    for (const fixture of fixtures ?? []) {
      if (!fixture.homeTeam || !fixture.awayTeam) continue;
      const homeDifficulty = computeFixtureDifficulty(
        fixture.homeTeam as TeamStrengths,
        fixture.awayTeam as TeamStrengths,
        true
      );
      const awayDifficulty = computeFixtureDifficulty(
        fixture.awayTeam as TeamStrengths,
        fixture.homeTeam as TeamStrengths,
        false
      );

      const home = fixtureMap.get(fixture.homeTeamId) ?? [];
      home.push({
        fixtureId: fixture.id,
        gameweekId,
        opponentShortName: fixture.awayTeam.shortName,
        isHome: true,
        fdr: homeDifficulty.fdr,
      });
      fixtureMap.set(fixture.homeTeamId, home);

      const away = fixtureMap.get(fixture.awayTeamId) ?? [];
      away.push({
        fixtureId: fixture.id,
        gameweekId,
        opponentShortName: fixture.homeTeam.shortName,
        isHome: false,
        fdr: awayDifficulty.fdr,
      });
      fixtureMap.set(fixture.awayTeamId, away);
    }
    return fixtureMap;
  }

  private async loadChipAvailability(
    squadId: string,
    gameweek: { id: number; season: string }
  ): Promise<DgwChipAvailability[]> {
    const standardChips: ChipType[] = [
      ChipType.TRIPLE_CAPTAIN,
      ChipType.BENCH_BOOST,
      ChipType.FREE_HIT,
      ChipType.WILDCARD,
    ];
    if (!this.db.squadChipUsage?.findMany) {
      return standardChips.map((chipType) => ({ chipType, available: true }));
    }

    const usages = await this.db.squadChipUsage.findMany({
      where: { squadId, season: gameweek.season },
    });
    const activeByChip = new Map<ChipType, { gameweekId: number; cancelledAt: Date | null }>();
    for (const usage of usages ?? []) {
      if (usage.cancelledAt) continue;
      activeByChip.set(usage.chipType as ChipType, {
        gameweekId: usage.gameweekId,
        cancelledAt: usage.cancelledAt ?? null,
      });
    }

    return standardChips.map((chipType) => {
      const existing = activeByChip.get(chipType);
      if (!existing) return { chipType, available: true };
      if (existing.gameweekId === gameweek.id) {
        return { chipType, available: false, reason: `${chipType} is already active this gameweek.` };
      }
      return {
        chipType,
        available: false,
        reason: `${CHIP_NAMES[chipType] ?? chipType} has already been used this season.`,
      };
    });
  }

  public async getAdvisorForSquad(
    squadId: string,
    gameweekId?: number
  ): Promise<DgwAdvisorResult & { squadId: string; gameweekName: string; generatedAt: string }> {
    const squad = await this.db.squad.findUnique({
      where: { id: squadId },
      include: {
        players: {
          include: { player: { include: { team: true } } },
          orderBy: { positionOrder: "asc" },
        },
      },
    });
    if (!squad) {
      throw new DoubleGameweekAdvisorNotFoundError(`Squad ${squadId} was not found`);
    }

    const gameweek = await this.loadGameweek(gameweekId);
    const teamIds = [
      ...new Set<number>(
        (squad.players ?? [])
          .map((selection: any) => Number(selection.player?.teamId))
          .filter(Number.isFinite)
      ),
    ];
    const fixtureMap = await this.loadPlayerFixtures(teamIds, gameweek.id);

    const players: DgwPlayerInput[] = (squad.players ?? [])
      .filter((selection: any) => selection.player)
      .map((selection: any) => {
        const player = selection.player;
        const parsedForm = Number(player.form);
        return {
          playerId: player.id,
          displayName: player.displayName,
          position: player.position,
          teamId: player.teamId,
          teamShortName: player.team?.shortName ?? null,
          price: Number(player.price),
          form:
            player.form === null || player.form === undefined || !Number.isFinite(parsedForm)
              ? null
              : parsedForm,
          totalPoints: Number(player.totalPoints ?? 0),
          minutesPlayed: Number(player.minutesPlayed ?? 0),
          chanceOfPlayingNextRound: player.chanceOfPlayingNextRound ?? null,
          isAvailable: player.isAvailable !== false,
          status: player.status ?? null,
          isStarter: Boolean(selection.isStarter),
          isCaptain: Boolean(selection.isCaptain),
          isViceCaptain: Boolean(selection.isViceCaptain),
          fixtures: fixtureMap.get(player.teamId) ?? [],
        };
      });

    const chipAvailability = await this.loadChipAvailability(squadId, gameweek);
    const advice = calculateDoubleGameweekAdvice({
      gameweekId: gameweek.id,
      gameweekName: gameweek.name,
      players,
      chipAvailability,
    });

    return {
      ...advice,
      squadId,
      gameweekName: gameweek.name,
      generatedAt: new Date().toISOString(),
    };
  }
}

const CHIP_NAMES: Partial<Record<ChipType, string>> = {
  [ChipType.TRIPLE_CAPTAIN]: "Triple Captain",
  [ChipType.BENCH_BOOST]: "Bench Boost",
  [ChipType.FREE_HIT]: "Free Hit",
  [ChipType.WILDCARD]: "Wildcard",
};

export const doubleGameweekAdvisorService = new DoubleGameweekAdvisorService();
