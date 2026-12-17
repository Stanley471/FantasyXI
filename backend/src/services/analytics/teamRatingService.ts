import { prisma } from "../../config/db.js";
import { computeFixtureDifficulty, type TeamStrengths } from "./playerAnalyticsEngine.js";
import {
  calculateTeamRating,
  type TeamRatingFixture,
  type TeamRatingPlayer,
  type TeamRatingResult,
} from "./teamRatingEngine.js";

export class TeamRatingNotFoundError extends Error {
  public readonly statusCode = 404;

  constructor(squadId: string) {
    super(`Squad ${squadId} was not found`);
    this.name = "TeamRatingNotFoundError";
  }
}

export class TeamRatingService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  private async getGameweeks(gameweekId?: number): Promise<Array<{ id: number }>> {
    if (gameweekId !== undefined) {
      if (!this.db.gameweek?.findUnique) return [];
      const gameweek = await this.db.gameweek.findUnique({
        where: { id: gameweekId },
        select: { id: true },
      });
      if (!gameweek) {
        throw new TeamRatingNotFoundError(`Gameweek ${gameweekId}`);
      }
      const following = this.db.gameweek.findMany
        ? await this.db.gameweek.findMany({
            where: { isFinished: false, id: { gte: gameweek.id } },
            orderBy: { deadline: "asc" },
            take: 3,
            select: { id: true },
          })
        : [gameweek];
      return following.length ? following : [gameweek];
    }

    if (!this.db.gameweek?.findMany) return [];
    return this.db.gameweek.findMany({
      where: { isFinished: false },
      orderBy: { deadline: "asc" },
      take: 3,
      select: { id: true },
    });
  }

  private async loadFixtureMap(teamIds: number[], gameweekIds: number[]) {
    const map = new Map<number, TeamRatingFixture[]>();
    if (
      teamIds.length === 0 ||
      gameweekIds.length === 0 ||
      !this.db.fixture?.findMany
    ) {
      return map;
    }

    const fixtures = await this.db.fixture.findMany({
      where: {
        gameweekId: { in: gameweekIds },
        finished: false,
        OR: [{ homeTeamId: { in: teamIds } }, { awayTeamId: { in: teamIds } }],
      },
      include: { homeTeam: true, awayTeam: true },
      orderBy: [{ gameweekId: "asc" }, { kickoffTime: "asc" }],
    });

    for (const fixture of fixtures ?? []) {
      if (!fixture.homeTeam || !fixture.awayTeam || fixture.gameweekId === null) continue;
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

      const homeList = map.get(fixture.homeTeamId) ?? [];
      homeList.push({
        fixtureId: fixture.id,
        gameweekId: fixture.gameweekId,
        opponentShortName: fixture.awayTeam.shortName,
        isHome: true,
        fdr: homeDifficulty.fdr,
      });
      map.set(fixture.homeTeamId, homeList);

      const awayList = map.get(fixture.awayTeamId) ?? [];
      awayList.push({
        fixtureId: fixture.id,
        gameweekId: fixture.gameweekId,
        opponentShortName: fixture.homeTeam.shortName,
        isHome: false,
        fdr: awayDifficulty.fdr,
      });
      map.set(fixture.awayTeamId, awayList);
    }

    return map;
  }

  public async getSquadRating(
    squadId: string,
    gameweekId?: number
  ): Promise<TeamRatingResult & { squadId: string; gameweekId: number | null }> {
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
      throw new TeamRatingNotFoundError(squadId);
    }

    const gameweeks = await this.getGameweeks(gameweekId);
    const teamIds = [
      ...new Set<number>(
        (squad.players ?? []).map((selection: any) => Number(selection.player?.teamId)).filter(Number.isFinite)
      ),
    ];
    const fixtureMap = await this.loadFixtureMap(
      teamIds,
      gameweeks.map((gameweek: { id: number }) => gameweek.id)
    );

    const players: TeamRatingPlayer[] = (squad.players ?? [])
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
          totalPoints: Number(player.totalPoints ?? 0),
          form: player.form === null || player.form === undefined || !Number.isFinite(parsedForm)
            ? null
            : parsedForm,
          minutesPlayed: Number(player.minutesPlayed ?? 0),
          goalsScored: Number(player.goalsScored ?? 0),
          assists: Number(player.assists ?? 0),
          cleanSheets: Number(player.cleanSheets ?? 0),
          chanceOfPlayingNextRound: player.chanceOfPlayingNextRound ?? null,
          isAvailable: player.isAvailable !== false,
          status: player.status ?? null,
          isStarter: Boolean(selection.isStarter),
          isCaptain: Boolean(selection.isCaptain),
          isViceCaptain: Boolean(selection.isViceCaptain),
          fixtures: fixtureMap.get(player.teamId) ?? [],
        };
      });

    const rating = calculateTeamRating({
      players,
      bank: Number(squad.budgetRemaining ?? 0),
    });

    return {
      ...rating,
      squadId,
      gameweekId: gameweeks[0]?.id ?? null,
    };
  }
}

export const teamRatingService = new TeamRatingService();
