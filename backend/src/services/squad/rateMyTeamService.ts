import { prisma } from "../../config/db.js";
import {
  normalizePosition,
  xpProjectionService,
  type CanonicalPosition,
  type PlayerXPProjection,
  type XPProjectionService,
} from "../fpl/xpProjectionEngine.js";

export class RateMyTeamNotFoundError extends Error {
  constructor(squadId: string) {
    super(`Squad ${squadId} not found`);
    this.name = "RateMyTeamNotFoundError";
  }
}

export interface RateMyTeamSquadPlayer {
  playerId: number;
  displayName: string;
  position: CanonicalPosition;
  teamId: number;
  price: number;
  isStarter: boolean;
  isCaptain: boolean;
  isViceCaptain: boolean;
  status?: string | null;
  chanceOfPlayingNextRound?: number | null;
}

export interface RateMyTeamPlayer extends RateMyTeamSquadPlayer {
  xP: number;
  expectedMinutes: number;
  fixtureCount: number;
  averageFdr: number | null;
  hasProjection: boolean;
}

export interface RateMyTeamScores {
  balance: number;
  fixtures: number;
  captaincy: number;
  bench: number;
  risk: number;
}

export interface RateMyTeamRecommendation {
  code: string;
  priority: "HIGH" | "MEDIUM" | "LOW";
  title: string;
  message: string;
  playerId?: number;
}

export interface RateMyTeamReport {
  squadId: string;
  squadName: string;
  horizon: number;
  overallScore: number;
  ratingLabel: "Elite" | "Strong" | "Balanced" | "Work Needed" | "High Risk";
  scores: RateMyTeamScores;
  formation: string;
  positionCounts: Record<CanonicalPosition, number>;
  expectedPoints: {
    total: number;
    startingXI: number;
    bench: number;
    captain: number;
    projectedWithCaptain: number;
    averagePerStarter: number;
  };
  fixtureRun: {
    averageFdr: number | null;
    byGameweek: Array<{ gameweekId: number; xP: number; averageFdr: number | null }>;
    easiestGameweek: number | null;
    hardestGameweek: number | null;
  };
  captaincy: {
    currentCaptainId: number | null;
    currentCaptainName: string | null;
    currentViceCaptainId: number | null;
    recommendedCaptainId: number | null;
    recommendedCaptainName: string | null;
    recommendedViceCaptainId: number | null;
    optimal: boolean;
    deltaXP: number;
  };
  risk: {
    unavailable: number;
    doubtful: number;
    lowMinutes: number;
    startingXIUnavailable: number;
  };
  players: RateMyTeamPlayer[];
  recommendations: RateMyTeamRecommendation[];
  generatedAt: string;
}

export interface AnalyzeRateMyTeamInput {
  squadId: string;
  squadName: string;
  players: RateMyTeamSquadPlayer[];
  projections: Map<number, PlayerXPProjection> | Record<number, PlayerXPProjection>;
  horizon: number;
  now?: Date;
}

const POSITION_TARGETS: Record<CanonicalPosition, number> = {
  GKP: 2,
  DEF: 5,
  MID: 5,
  FWD: 3,
};

const POSITION_ORDER: CanonicalPosition[] = ["GKP", "DEF", "MID", "FWD"];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === "object" && "toNumber" in value) {
    const parsed = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getProjection(
  projections: Map<number, PlayerXPProjection> | Record<number, PlayerXPProjection>,
  playerId: number
): PlayerXPProjection | undefined {
  if (projections instanceof Map) return projections.get(playerId);
  const byId = projections as Record<string, PlayerXPProjection>;
  return byId[String(playerId)];
}

function isUnavailable(status: string, chance: number | null | undefined): boolean {
  if (chance === 0) return true;
  if (["i", "s", "u", "n"].includes(status)) {
    return chance === null || chance === undefined;
  }
  return false;
}

function isDoubtful(status: string, chance: number | null | undefined): boolean {
  if (status === "d") return chance === null || chance === undefined || chance < 100;
  return chance !== null && chance !== undefined && chance > 0 && chance < 75;
}

function isValidFormation(counts: Record<CanonicalPosition, number>): boolean {
  const outfield = counts.DEF + counts.MID + counts.FWD;
  return (
    counts.GKP === 1 &&
    outfield === 10 &&
    counts.DEF >= 3 &&
    counts.DEF <= 5 &&
    counts.MID >= 2 &&
    counts.MID <= 5 &&
    counts.FWD >= 1 &&
    counts.FWD <= 3
  );
}

function ratingLabelFor(score: number): RateMyTeamReport["ratingLabel"] {
  if (score >= 85) return "Elite";
  if (score >= 70) return "Strong";
  if (score >= 55) return "Balanced";
  if (score >= 40) return "Work Needed";
  return "High Risk";
}

/**
 * Pure tactical analysis over a squad and its xP projections. Kept separate
 * from persistence so scoring rules are deterministic and directly testable.
 */
export function analyzeRateMyTeam(input: AnalyzeRateMyTeamInput): RateMyTeamReport {
  const horizon = clamp(Math.floor(input.horizon), 1, 10);
  const ratedPlayers: RateMyTeamPlayer[] = input.players.map((player) => {
    const position = normalizePosition(player.position);
    const projection = getProjection(input.projections, player.playerId);
    const fixtures = projection?.gameweeks.flatMap((gameweek) => gameweek.fixtures) ?? [];
    const averageFdr = fixtures.length > 0
      ? round2(fixtures.reduce((sum, fixture) => sum + fixture.difficulty.fdr, 0) / fixtures.length)
      : null;
    return {
      ...player,
      position,
      xP: projection?.totalXP ?? 0,
      expectedMinutes: projection?.minutes.expectedMinutes ?? 0,
      fixtureCount: fixtures.length,
      averageFdr,
      hasProjection: Boolean(projection),
    };
  });

  const starters = ratedPlayers.filter((player) => player.isStarter);
  const bench = ratedPlayers.filter((player) => !player.isStarter);
  const positionCounts: Record<CanonicalPosition, number> = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
  for (const player of ratedPlayers) positionCounts[player.position] += 1;

  const starterPositions: Record<CanonicalPosition, number> = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
  for (const player of starters) starterPositions[player.position] += 1;
  const formation = `${starterPositions.DEF}-${starterPositions.MID}-${starterPositions.FWD}`;

  const distributionPenalty = POSITION_ORDER.reduce(
    (sum, position) => sum + Math.abs(positionCounts[position] - POSITION_TARGETS[position]) * 8,
    0
  );
  const formationScore = isValidFormation(starterPositions) ? 100 : 55;
  const benchCoverage = new Set(bench.map((player) => player.position)).size;
  const benchCoverageScore = 50 + (benchCoverage / POSITION_ORDER.length) * 50;
  const balanceScore = Math.round(
    clamp(100 - distributionPenalty, 0, 100) * 0.5 +
      formationScore * 0.25 +
      benchCoverageScore * 0.25
  );

  const starterFixtures = starters.flatMap((player) => {
    const projection = getProjection(input.projections, player.playerId);
    return projection?.gameweeks.flatMap((gameweek) => gameweek.fixtures) ?? [];
  });
  const averageFdr = starterFixtures.length > 0
    ? round2(
        starterFixtures.reduce((sum, fixture) => sum + fixture.difficulty.fdr, 0) /
          starterFixtures.length
      )
    : null;
  const blankStarters = starters.filter((player) => player.fixtureCount === 0).length;
  const fixturesScore = averageFdr === null
    ? 50
    : Math.round(clamp(120 - 19 * averageFdr - blankStarters * 8, 15, 100));

  const gameweekMap = new Map<number, { xP: number; fdrSum: number; fdrCount: number }>();
  for (const player of starters) {
    const projection = getProjection(input.projections, player.playerId);
    if (!projection) continue;
    for (const gameweek of projection.gameweeks) {
      const entry = gameweekMap.get(gameweek.gameweekId) ?? { xP: 0, fdrSum: 0, fdrCount: 0 };
      entry.xP += gameweek.xP;
      for (const fixture of gameweek.fixtures) {
        entry.fdrSum += fixture.difficulty.fdr;
        entry.fdrCount += 1;
      }
      gameweekMap.set(gameweek.gameweekId, entry);
    }
  }
  const byGameweek = [...gameweekMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([gameweekId, entry]) => ({
      gameweekId,
      xP: round2(entry.xP),
      averageFdr: entry.fdrCount > 0 ? round2(entry.fdrSum / entry.fdrCount) : null,
    }));
  const fdrGameweeks = byGameweek.filter(
    (gameweek): gameweek is typeof gameweek & { averageFdr: number } => gameweek.averageFdr !== null
  );
  const easiestGameweek = fdrGameweeks.length > 0
    ? fdrGameweeks.reduce((best, entry) => (entry.averageFdr < best.averageFdr ? entry : best)).gameweekId
    : null;
  const hardestGameweek = fdrGameweeks.length > 0
    ? fdrGameweeks.reduce((worst, entry) => (entry.averageFdr > worst.averageFdr ? entry : worst)).gameweekId
    : null;

  const rankedStarters = [...starters].sort((a, b) => b.xP - a.xP || a.playerId - b.playerId);
  const topStarter = rankedStarters[0] ?? null;
  const secondStarter = rankedStarters[1] ?? null;
  const currentCaptain = starters.find((player) => player.isCaptain) ?? null;
  const currentViceCaptain = starters.find((player) => player.isViceCaptain) ?? null;
  const captainXP = currentCaptain?.xP ?? 0;
  const topXP = topStarter?.xP ?? 0;
  const deltaXP = round2(Math.max(0, topXP - captainXP));
  let captaincyScore = topXP > 0 ? clamp(100 - (deltaXP / topXP) * 100, 0, 100) : 50;
  if (
    currentViceCaptain &&
    secondStarter &&
    currentViceCaptain.playerId !== secondStarter.playerId &&
    secondStarter.xP > currentViceCaptain.xP
  ) {
    captaincyScore = clamp(captaincyScore - 5, 0, 100);
  }
  captaincyScore = Math.round(captaincyScore);

  const starterXP = starters.reduce((sum, player) => sum + player.xP, 0);
  const benchXP = bench.reduce((sum, player) => sum + player.xP, 0);
  const starterAverage = starters.length > 0 ? starterXP / starters.length : 0;
  const benchAverage = bench.length > 0 ? benchXP / bench.length : 0;
  const benchScore = Math.round(
    starterAverage > 0 ? clamp((benchAverage / starterAverage) * 100, 20, 100) : 50
  );

  let unavailable = 0;
  let doubtful = 0;
  let lowMinutes = 0;
  let startingXIUnavailable = 0;
  let riskPenalty = 0;

  for (const player of ratedPlayers) {
    const status = (player.status ?? "a").toLowerCase();
    const chance = player.chanceOfPlayingNextRound;
    const out = isUnavailable(status, chance) || (!player.hasProjection && player.expectedMinutes === 0);
    const doubt = !out && (isDoubtful(status, chance) || (player.hasProjection && player.expectedMinutes < 45));

    if (out) {
      unavailable += 1;
      if (player.isStarter) startingXIUnavailable += 1;
      riskPenalty += player.isStarter ? 28 : 8;
      continue;
    }
    if (doubt) {
      doubtful += 1;
      riskPenalty += player.isStarter ? 12 : 3;
    }
    if (player.hasProjection && player.expectedMinutes < 45) {
      lowMinutes += 1;
      if (!doubt) riskPenalty += player.isStarter ? 6 : 2;
    }
  }
  const riskScore = Math.round(clamp(100 - riskPenalty, 0, 100));

  const scores: RateMyTeamScores = {
    balance: balanceScore,
    fixtures: fixturesScore,
    captaincy: captaincyScore,
    bench: benchScore,
    risk: riskScore,
  };
  const overallScore = Math.round(
    balanceScore * 0.25 +
      fixturesScore * 0.25 +
      captaincyScore * 0.15 +
      benchScore * 0.15 +
      riskScore * 0.2
  );

  const startingXI = round2(starterXP);
  const benchPoints = round2(benchXP);
  const expectedPoints = {
    total: round2(starterXP + benchXP),
    startingXI,
    bench: benchPoints,
    captain: round2(captainXP),
    projectedWithCaptain: round2(starterXP + captainXP),
    averagePerStarter: round2(starterAverage),
  };

  const recommendations: RateMyTeamRecommendation[] = [];
  const unavailableStarters = starters.filter((player) => {
    const status = (player.status ?? "a").toLowerCase();
    return isUnavailable(status, player.chanceOfPlayingNextRound) || (!player.hasProjection && player.expectedMinutes === 0);
  });
  for (const player of unavailableStarters) {
    recommendations.push({
      code: "unavailable_starter",
      priority: "HIGH",
      title: `Replace ${player.displayName}`,
      message: `${player.displayName} is flagged unavailable and is unlikely to score in the projected horizon.`,
      playerId: player.playerId,
    });
  }

  const doubtfulStarters = starters.filter((player) => {
    const status = (player.status ?? "a").toLowerCase();
    return isDoubtful(status, player.chanceOfPlayingNextRound);
  });
  for (const player of doubtfulStarters) {
    recommendations.push({
      code: "doubtful_starter",
      priority: "MEDIUM",
      title: `Monitor ${player.displayName}`,
      message: `${player.displayName} is a rotation or fitness risk; confirm team news before the deadline.`,
      playerId: player.playerId,
    });
  }

  if (topStarter && currentCaptain && currentCaptain.playerId !== topStarter.playerId) {
    recommendations.push({
      code: "captaincy_switch",
      priority: deltaXP >= 1.5 ? "HIGH" : "MEDIUM",
      title: `Consider ${topStarter.displayName} for captain`,
      message: `Switching the armband from ${currentCaptain.displayName} to ${topStarter.displayName} adds about ${deltaXP.toFixed(2)} expected points.`,
      playerId: topStarter.playerId,
    });
  }

  if (averageFdr !== null && averageFdr >= 3.6) {
    recommendations.push({
      code: "difficult_fixture_run",
      priority: "MEDIUM",
      title: "Difficult fixture run ahead",
      message: `The starting XI faces an average FDR of ${averageFdr.toFixed(2)} over the next ${horizon} gameweeks. Consider rotating in bench options with easier fixtures.`,
    });
  } else if (blankStarters > 0) {
    recommendations.push({
      code: "blank_gameweek_exposure",
      priority: blankStarters >= 3 ? "HIGH" : "MEDIUM",
      title: "Blank gameweek exposure",
      message: `${blankStarters} starting players have no projected fixture in this horizon. Check your bench cover.`,
    });
  }

  if (benchScore < 55) {
    recommendations.push({
      code: "weak_bench",
      priority: benchScore < 35 ? "HIGH" : "LOW",
      title: "Strengthen the bench",
      message: "Bench expected points are well below the starting XI; improving bench cover protects against rotation and injuries.",
    });
  }

  if (!isValidFormation(starterPositions)) {
    recommendations.push({
      code: "invalid_formation",
      priority: "MEDIUM",
      title: "Rebalance the starting formation",
      message: `The ${formation} setup falls outside the supported FPL formations.`,
    });
  }

  if (recommendations.length === 0) {
    recommendations.push({
      code: "squad_healthy",
      priority: "LOW",
      title: "Squad looks ready",
      message: "Balance, fixture run and captaincy are all in a healthy range. Recheck team news before the deadline.",
    });
  }

  const priorityRank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
  recommendations.sort(
    (a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.code.localeCompare(b.code)
  );

  return {
    squadId: input.squadId,
    squadName: input.squadName,
    horizon,
    overallScore,
    ratingLabel: ratingLabelFor(overallScore),
    scores,
    formation,
    positionCounts,
    expectedPoints,
    fixtureRun: {
      averageFdr,
      byGameweek,
      easiestGameweek,
      hardestGameweek,
    },
    captaincy: {
      currentCaptainId: currentCaptain?.playerId ?? null,
      currentCaptainName: currentCaptain?.displayName ?? null,
      currentViceCaptainId: currentViceCaptain?.playerId ?? null,
      recommendedCaptainId: topStarter?.playerId ?? null,
      recommendedCaptainName: topStarter?.displayName ?? null,
      recommendedViceCaptainId: secondStarter?.playerId ?? null,
      optimal: Boolean(currentCaptain && topStarter && currentCaptain.playerId === topStarter.playerId),
      deltaXP,
    },
    risk: {
      unavailable,
      doubtful,
      lowMinutes,
      startingXIUnavailable,
    },
    players: ratedPlayers.sort(
      (a, b) =>
        Number(b.isStarter) - Number(a.isStarter) ||
        b.xP - a.xP ||
        a.playerId - b.playerId
    ),
    recommendations: recommendations.slice(0, 6),
    generatedAt: (input.now ?? new Date()).toISOString(),
  };
}

export class RateMyTeamService {
  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly db: any = prisma,
    private readonly projectionService: Pick<XPProjectionService, "projectPlayers"> = xpProjectionService,
    private readonly now: () => Date = () => new Date()
  ) {}

  public async analyzeSquad(squadId: string, horizon = 5): Promise<RateMyTeamReport> {
    const squad = await this.db.squad.findUnique({
      where: { id: squadId },
      include: {
        players: {
          include: { player: true },
          orderBy: { positionOrder: "asc" },
        },
      },
    });
    if (!squad) throw new RateMyTeamNotFoundError(squadId);

    const safeHorizon = clamp(Math.floor(horizon), 1, 10);
    const squadSelections: Array<{ playerId: number }> = squad.players ?? [];
    const projections = squadSelections.length > 0
      ? await this.projectionService.projectPlayers(
          squadSelections.map((selection) => selection.playerId),
          safeHorizon
        )
      : [];
    const projectionMap = new Map<number, PlayerXPProjection>(
      projections.map((projection) => [projection.playerId, projection])
    );

    const players: RateMyTeamSquadPlayer[] = (squad.players ?? []).map((selection: any) => ({
      playerId: selection.playerId,
      displayName: selection.player?.displayName ?? `Player ${selection.playerId}`,
      position: normalizePosition(selection.player?.position ?? "MID"),
      teamId: selection.player?.teamId ?? 0,
      price: toNumber(selection.player?.price ?? selection.purchasePrice),
      isStarter: Boolean(selection.isStarter),
      isCaptain: Boolean(selection.isCaptain),
      isViceCaptain: Boolean(selection.isViceCaptain),
      status: selection.player?.status ?? null,
      chanceOfPlayingNextRound: selection.player?.chanceOfPlayingNextRound ?? null,
    }));

    return analyzeRateMyTeam({
      squadId: squad.id,
      squadName: squad.name,
      players,
      projections: projectionMap,
      horizon: safeHorizon,
      now: this.now(),
    });
  }
}

export const rateMyTeamService = new RateMyTeamService();

export default rateMyTeamService;
