import { prisma } from "../../config/db.js";
import { playerAnalyticsEngine } from "../analytics/playerAnalyticsEngine.js";

export const PLAYER_COMPARISON_MIN_PLAYERS = 2;
export const PLAYER_COMPARISON_MAX_PLAYERS = 4;

export class InvalidPlayerComparisonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPlayerComparisonError";
  }
}

export class PlayerComparisonNotFoundError extends Error {
  constructor(public readonly missingIds: number[]) {
    super(`Players not found: ${missingIds.join(", ")}`);
    this.name = "PlayerComparisonNotFoundError";
  }
}

export interface PlayerComparisonMetric {
  key: string;
  label: string;
  unit: string | null;
  lowerIsBetter: boolean;
  values: Array<number | null>;
  bestPlayerIds: number[];
}

export interface PlayerComparisonEntry {
  id: number;
  fplId: number;
  displayName: string;
  position: string;
  teamName: string;
  photoUrl: string | null;
  price: number;
  totalPoints: number;
  form: number | null;
  metrics: Record<string, number | null>;
}

export interface PlayerComparisonResult {
  playerIds: number[];
  players: PlayerComparisonEntry[];
  metrics: PlayerComparisonMetric[];
}

interface AnalyticsProvider {
  getPlayerAnalytics(playerId: number, horizon?: number): Promise<{ averageFdr: number | null }>;
}

const round = (value: number, decimals = 2) => Number(value.toFixed(decimals));

export class PlayerComparisonService {
  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly db: any = prisma,
    private readonly analytics: AnalyticsProvider = playerAnalyticsEngine
  ) {}

  public static normalizeIds(rawIds: unknown): number[] {
    const values = Array.isArray(rawIds)
      ? rawIds.flatMap((value) => String(value).split(","))
      : String(rawIds ?? "").split(",");
    const ids = values
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => Number(value));

    if (
      ids.length < PLAYER_COMPARISON_MIN_PLAYERS ||
      ids.length > PLAYER_COMPARISON_MAX_PLAYERS ||
      ids.some((id) => !Number.isSafeInteger(id) || id < 1)
    ) {
      throw new InvalidPlayerComparisonError(
        `Provide between ${PLAYER_COMPARISON_MIN_PLAYERS} and ${PLAYER_COMPARISON_MAX_PLAYERS} positive player IDs`
      );
    }
    if (new Set(ids).size !== ids.length) {
      throw new InvalidPlayerComparisonError("Player IDs must be unique");
    }
    return ids;
  }

  public async compare(playerIds: number[]): Promise<PlayerComparisonResult> {
    const ids = PlayerComparisonService.normalizeIds(playerIds);
    const records = await this.db.player.findMany({
      where: { id: { in: ids } },
      include: { team: true },
    });
    const byId = new Map<number, any>(records.map((record: any) => [record.id, record]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new PlayerComparisonNotFoundError(missing);
    }

    const ordered = ids.map((id) => byId.get(id));
    const fixtureDifficulties = await Promise.all(
      ids.map(async (id) => {
        try {
          const analytics = await this.analytics.getPlayerAnalytics(id, 5);
          return analytics.averageFdr == null ? null : round(analytics.averageFdr, 1);
        } catch {
          return null;
        }
      })
    );

    const metricValues = ordered.map((player) => {
      const price = Number(player.price);
      const totalPoints = Number(player.totalPoints ?? 0);
      const minutesPlayed = Number(player.minutesPlayed ?? 0);
      const goals = Number(player.goalsScored ?? 0);
      const assists = Number(player.assists ?? 0);
      const ownership = player.selectedByPercent == null ? null : Number(player.selectedByPercent);
      const fixtureDifficulty = fixtureDifficulties[ids.indexOf(player.id)];

      return {
        price,
        totalPoints,
        form: player.form == null ? null : Number(player.form),
        minutesPlayed,
        goalsScored: goals,
        assists,
        goalContributions: goals + assists,
        cleanSheets: Number(player.cleanSheets ?? 0),
        ownership: ownership == null ? null : round(ownership, 1),
        pointsPerMillion: price > 0 ? round(totalPoints / price) : null,
        pointsPer90: minutesPlayed > 0 ? round(totalPoints / (minutesPlayed / 90)) : null,
        fixtureDifficulty,
      } as Record<string, number | null>;
    });

    const definitions: Array<{
      key: string;
      label: string;
      unit: string | null;
      lowerIsBetter: boolean;
    }> = [
      { key: "price", label: "Price", unit: "£m", lowerIsBetter: true },
      { key: "totalPoints", label: "Total Points", unit: "pts", lowerIsBetter: false },
      { key: "form", label: "Form", unit: null, lowerIsBetter: false },
      { key: "minutesPlayed", label: "Minutes Played", unit: "mins", lowerIsBetter: false },
      { key: "goalsScored", label: "Goals", unit: null, lowerIsBetter: false },
      { key: "assists", label: "Assists", unit: null, lowerIsBetter: false },
      { key: "goalContributions", label: "Goal Contributions", unit: null, lowerIsBetter: false },
      { key: "cleanSheets", label: "Clean Sheets", unit: null, lowerIsBetter: false },
      { key: "ownership", label: "Ownership", unit: "%", lowerIsBetter: false },
      { key: "pointsPerMillion", label: "Points per £m", unit: "pts/£m", lowerIsBetter: false },
      { key: "pointsPer90", label: "Points per 90", unit: "pts/90", lowerIsBetter: false },
      { key: "fixtureDifficulty", label: "Fixture Difficulty", unit: "FDR", lowerIsBetter: true },
    ];

    const metrics = definitions.map((definition) => {
      const values = metricValues.map((valuesByKey) => valuesByKey[definition.key] ?? null);
      const nonNull = values.filter((value): value is number => value !== null);
      const extreme = nonNull.length
        ? definition.lowerIsBetter
          ? Math.min(...nonNull)
          : Math.max(...nonNull)
        : null;
      const allEqual = nonNull.length > 1 && nonNull.every((value) => value === nonNull[0]);
      const bestPlayerIds =
        extreme === null || allEqual
          ? []
          : ids.filter((_, index) => values[index] === extreme);
      return { ...definition, values, bestPlayerIds };
    });

    const players: PlayerComparisonEntry[] = ordered.map((player, index) => ({
      id: player.id,
      fplId: player.fplId,
      displayName: player.displayName,
      position: player.position,
      teamName: player.team?.shortName ?? player.team?.name ?? `Team ${player.teamId}`,
      photoUrl: player.photoUrl ?? null,
      price: Number(player.price),
      totalPoints: Number(player.totalPoints ?? 0),
      form: player.form == null ? null : Number(player.form),
      metrics: metricValues[index],
    }));

    return { playerIds: ids, players, metrics };
  }
}

export const playerComparisonService = new PlayerComparisonService();
