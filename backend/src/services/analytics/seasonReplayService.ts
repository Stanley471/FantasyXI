import { prisma } from "../../config/db.js";
import { Position } from "../../types/index.js";

export class SeasonReplayNotFoundError extends Error {
  constructor(message = "Squad not found") {
    super(message);
    this.name = "SeasonReplayNotFoundError";
  }
}

export class SeasonReplayForbiddenError extends Error {
  constructor(message = "You are not authorized to view this squad's season replay") {
    super(message);
    this.name = "SeasonReplayForbiddenError";
  }
}

export interface SeasonReplayOptions {
  season?: string;
  fromGameweek?: number;
  toGameweek?: number;
  userId?: string;
}

export interface ReplaySnapshotPlayer {
  playerId: number;
  fplId: number | null;
  displayName: string;
  position: string;
  teamId: number | null;
  isStarter: boolean;
  isCaptain: boolean;
  isViceCaptain: boolean;
  positionOrder: number;
  multiplier?: number;
  minutesPlayed?: number;
  rawPoints?: number;
  effectivePoints?: number;
  subbedIn?: boolean;
  subbedOut?: boolean;
}

export interface SeasonReplayGameweek {
  gameweekId: number;
  fplId: number;
  name: string;
  season: string;
  deadline: string | null;
  isFinished: boolean;
  points: number;
  benchPoints: number;
  captainPoints: number;
  transferCost: number;
  cumulativePoints: number;
  formation: string | null;
  snapshotSource: "recorded" | "current-squad-fallback";
  players: ReplaySnapshotPlayer[];
  transfers: Array<{
    playerInId: number;
    playerInName: string | null;
    playerOutId: number;
    playerOutName: string | null;
    inPrice: number;
    outPrice: number;
    pointsCost: number;
    timestamp: string | null;
  }>;
}

export interface SeasonReplayResult {
  squad: { id: string; name: string; userId: string };
  season: string;
  availableSeasons: string[];
  gameweeks: SeasonReplayGameweek[];
  summary: {
    gameweeksPlayed: number;
    totalPoints: number;
    averagePoints: number;
    bestGameweek: { gameweekId: number; name: string; points: number } | null;
    worstGameweek: { gameweekId: number; name: string; points: number } | null;
  };
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseSnapshotPlayers(value: unknown): ReplaySnapshotPlayer[] | null {
  if (Array.isArray(value)) return value as ReplaySnapshotPlayer[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as ReplaySnapshotPlayer[]) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function formationFromSelections(
  selections: Array<{ position: string; isStarter: boolean }>
): string {
  const counts: Record<string, number> = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
  for (const selection of selections) {
    if (selection.isStarter) counts[selection.position] = (counts[selection.position] ?? 0) + 1;
  }
  return `${counts.DEF}-${counts.MID}-${counts.FWD}`;
}

export class SeasonReplayService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  public async getSquadReplay(
    squadId: string,
    options: SeasonReplayOptions = {}
  ): Promise<SeasonReplayResult> {
    const squad = await this.db.squad.findUnique({
      where: { id: squadId },
      include: {
        players: {
          include: { player: { include: { team: true } } },
          orderBy: { positionOrder: "asc" },
        },
      },
    });
    if (!squad) throw new SeasonReplayNotFoundError(`Squad ${squadId} not found`);
    if (options.userId && squad.userId !== options.userId) {
      throw new SeasonReplayForbiddenError();
    }

    const allScores = await this.db.squadGameweekScore.findMany({
      where: { squadId },
      include: { gameweek: true },
      orderBy: { gameweekId: "asc" },
    });

    const seasonValues = allScores
      .map((score: any): unknown => score.gameweek?.season)
      .filter((season: unknown): season is string => typeof season === "string" && season.length > 0);
    const availableSeasons: string[] = Array.from(new Set<string>(seasonValues)).sort();

    const filteredScores = allScores
      .filter((score: any) => {
        const gameweek = score.gameweek;
        if (!gameweek) return false;
        if (options.season && gameweek.season !== options.season) return false;
        if (options.fromGameweek !== undefined && Number(gameweek.fplId) < options.fromGameweek) return false;
        if (options.toGameweek !== undefined && Number(gameweek.fplId) > options.toGameweek) return false;
        return true;
      })
      .sort((a: any, b: any) => Number(a.gameweek.fplId ?? a.gameweekId) - Number(b.gameweek.fplId ?? b.gameweekId));

    const gameweekIds = filteredScores.map((score: any) => score.gameweekId);
    const [snapshots, transfers] = gameweekIds.length
      ? await Promise.all([
          this.db.squadGameweekSnapshot?.findMany
            ? this.db.squadGameweekSnapshot.findMany({
                where: { squadId, gameweekId: { in: gameweekIds } },
              })
            : Promise.resolve([]),
          this.db.squadTransfer?.findMany
            ? this.db.squadTransfer.findMany({
                where: { squadId, gameweekId: { in: gameweekIds } },
                include: { playerIn: true, playerOut: true },
                orderBy: { timestamp: "asc" },
              })
            : Promise.resolve([]),
        ])
      : [[], []];

    const snapshotByGameweek = new Map<number, any>(
      (snapshots ?? []).map((snapshot: any) => [snapshot.gameweekId, snapshot])
    );
    const transfersByGameweek = new Map<number, any[]>();
    for (const transfer of transfers ?? []) {
      const list = transfersByGameweek.get(transfer.gameweekId) ?? [];
      list.push(transfer);
      transfersByGameweek.set(transfer.gameweekId, list);
    }

    const fallbackPlayers: ReplaySnapshotPlayer[] = squad.players.map((selection: any) => ({
      playerId: selection.playerId,
      fplId: selection.player?.fplId ?? null,
      displayName: selection.player?.displayName ?? `Player ${selection.playerId}`,
      position: selection.player?.position ?? Position.MID,
      teamId: selection.player?.teamId ?? null,
      isStarter: selection.isStarter,
      isCaptain: selection.isCaptain,
      isViceCaptain: selection.isViceCaptain,
      positionOrder: selection.positionOrder,
    }));
    const fallbackFormation = formationFromSelections(
      fallbackPlayers.map((player) => ({ position: player.position, isStarter: player.isStarter }))
    );

    let cumulativePoints = 0;
    const gameweeks: SeasonReplayGameweek[] = filteredScores.map((score: any) => {
      const gameweek = score.gameweek;
      const snapshot = snapshotByGameweek.get(score.gameweekId);
      const recordedPlayers = snapshot ? parseSnapshotPlayers(snapshot.players) : null;
      cumulativePoints += Number(score.points ?? 0);
      return {
        gameweekId: score.gameweekId,
        fplId: Number(gameweek.fplId ?? 0),
        name: gameweek.name ?? `Gameweek ${gameweek.fplId}`,
        season: gameweek.season ?? "",
        deadline: toIso(gameweek.deadline),
        isFinished: Boolean(gameweek.isFinished),
        points: Number(score.points ?? 0),
        benchPoints: Number(score.benchPoints ?? 0),
        captainPoints: Number(score.captainPoints ?? 0),
        transferCost: Number(score.transferCost ?? 0),
        cumulativePoints,
        formation: snapshot?.formation ?? fallbackFormation,
        snapshotSource: recordedPlayers ? "recorded" : "current-squad-fallback",
        players: recordedPlayers ?? fallbackPlayers,
        transfers: (transfersByGameweek.get(score.gameweekId) ?? []).map((transfer: any) => ({
          playerInId: transfer.playerInId,
          playerInName: transfer.playerIn?.displayName ?? null,
          playerOutId: transfer.playerOutId,
          playerOutName: transfer.playerOut?.displayName ?? null,
          inPrice: Number(transfer.inPrice ?? 0),
          outPrice: Number(transfer.outPrice ?? 0),
          pointsCost: Number(transfer.pointsCost ?? 0),
          timestamp: toIso(transfer.timestamp),
        })),
      };
    });

    const totalPoints = gameweeks.reduce((sum, gameweek) => sum + gameweek.points, 0);
    const best = gameweeks.reduce<SeasonReplayGameweek | null>(
      (current, gameweek) => (current === null || gameweek.points > current.points ? gameweek : current),
      null
    );
    const worst = gameweeks.reduce<SeasonReplayGameweek | null>(
      (current, gameweek) => (current === null || gameweek.points < current.points ? gameweek : current),
      null
    );

    return {
      squad: { id: squad.id, name: squad.name, userId: squad.userId },
      season: options.season ?? "all",
      availableSeasons,
      gameweeks,
      summary: {
        gameweeksPlayed: gameweeks.length,
        totalPoints,
        averagePoints: gameweeks.length
          ? Number((totalPoints / gameweeks.length).toFixed(1))
          : 0,
        bestGameweek: best
          ? { gameweekId: best.gameweekId, name: best.name, points: best.points }
          : null,
        worstGameweek: worst
          ? { gameweekId: worst.gameweekId, name: worst.name, points: worst.points }
          : null,
      },
    };
  }
}

export const seasonReplayService = new SeasonReplayService();
