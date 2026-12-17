import { Position } from "@prisma/client";
import { prisma } from "../../config/db.js";
import {
  computeFixtureDifficulty,
  type FixtureDifficulty,
  type Fdr,
  type TeamStrengths,
} from "../analytics/playerAnalyticsEngine.js";

export type CanonicalPosition = "GKP" | "DEF" | "MID" | "FWD";

export const XP_PROJECTION_CONFIG = {
  maxHistoryMatches: 10,
  recencyWeights: [5, 4, 3, 2, 1, 1, 1, 1, 1, 1],
  maxHorizon: 10,
  maxXPPerFixture: 20,
  fdrMultiplier: { 1: 1.16, 2: 1.08, 3: 1, 4: 0.9, 5: 0.78 } as Record<Fdr, number>,
  venueMultiplier: { home: 1.04, away: 0.96 },
  positionalMinutes: { GKP: 88, DEF: 78, MID: 72, FWD: 65 } as Record<CanonicalPosition, number>,
  positionalPointsPer90: { GKP: 3.8, DEF: 4.0, MID: 4.6, FWD: 4.8 } as Record<CanonicalPosition, number>,
  positionalPerformancePer90: { GKP: 1.8, DEF: 2.0, MID: 2.5, FWD: 2.7 } as Record<CanonicalPosition, number>,
  ictBaseline: {
    GKP: { influence: 8, creativity: 0.5, threat: 0.2 },
    DEF: { influence: 10, creativity: 4, threat: 4 },
    MID: { influence: 11, creativity: 9, threat: 9 },
    FWD: { influence: 8, creativity: 5, threat: 16 },
  } as Record<CanonicalPosition, { influence: number; creativity: number; threat: number }>,
  ictWeights: { influence: 0.3, creativity: 0.3, threat: 0.4 },
  componentWeights: {
    GKP: { influence: 0.5, creativity: 0.1, threat: 0.05 },
    DEF: { influence: 0.35, creativity: 0.25, threat: 0.2 },
    MID: { influence: 0.25, creativity: 0.35, threat: 0.4 },
    FWD: { influence: 0.15, creativity: 0.25, threat: 0.6 },
  } as Record<CanonicalPosition, { influence: number; creativity: number; threat: number }>,
  cleanSheetBaseline: { GKP: 0.3, DEF: 0.3, MID: 0.24, FWD: 0.24 } as Record<CanonicalPosition, number>,
  cleanSheetValue: { GKP: 4, DEF: 4, MID: 1, FWD: 0 } as Record<CanonicalPosition, number>,
  cardRatePer90: { GKP: 0.05, DEF: 0.12, MID: 0.08, FWD: 0.06 } as Record<CanonicalPosition, number>,
  minimumIctMultiplier: 0.65,
  maximumIctMultiplier: 1.65,
};

export interface PlayerHistoryRecord {
  gameweekId: number;
  fixtureId?: number;
  minutes: number;
  totalPoints: number;
  goals?: number;
  assists?: number;
  cleanSheet?: boolean;
  saves?: number;
  bps?: number;
  bonus?: number;
  yellowCards?: number;
  redCards?: number;
  influence?: number | string | { toNumber?: () => number } | null;
  creativity?: number | string | { toNumber?: () => number } | null;
  threat?: number | string | { toNumber?: () => number } | null;
  ictIndex?: number | string | { toNumber?: () => number } | null;
}

export interface PlayerIctAggregate {
  minutesPlayed?: number | string | null;
  influence?: number | string | { toNumber?: () => number } | null;
  creativity?: number | string | { toNumber?: () => number } | null;
  threat?: number | string | { toNumber?: () => number } | null;
  ictIndex?: number | string | { toNumber?: () => number } | null;
}

export type IctDataSource = "gameweek_history" | "season_aggregate" | "positional_baseline";

export interface IctRates {
  influencePer90: number;
  creativityPer90: number;
  threatPer90: number;
  ictIndexPer90: number;
  sampleSize: number;
  source: IctDataSource;
}

export interface MinutesProjection {
  expectedMinutes: number;
  pPlay: number;
  p60: number;
  appearancePoints: number;
}

export interface FixtureProjectionBreakdown {
  appearancePoints: number;
  influencePoints: number;
  creativityPoints: number;
  threatPoints: number;
  cleanSheetPoints: number;
  bonusPoints: number;
  cardPoints: number;
  fixtureMultiplier: number;
}

export interface FixtureXPProjection {
  fixtureId: number;
  gameweekId: number;
  kickoffTime: string | null;
  opponentTeamId: number;
  opponentTeamName: string;
  isHome: boolean;
  difficulty: FixtureDifficulty;
  expectedMinutes: number;
  xP: number;
  breakdown: FixtureProjectionBreakdown;
}

export interface GameweekXPProjection {
  gameweekId: number;
  xP: number;
  fixtures: FixtureXPProjection[];
}

export interface PlayerXPProjection {
  playerId: number;
  playerName: string;
  position: CanonicalPosition;
  teamId: number;
  horizon: number;
  totalXP: number;
  averageXP: number;
  averageFdr: number | null;
  ict: IctRates;
  minutes: MinutesProjection;
  gameweeks: GameweekXPProjection[];
  generatedAt: string;
}

export interface PlayerProjectionInput {
  id: number;
  displayName: string;
  position: Position | string;
  teamId: number;
  status?: string | null;
  chanceOfPlayingNextRound?: number | null;
  minutesPlayed?: number | string | null;
  influence?: PlayerIctAggregate["influence"];
  creativity?: PlayerIctAggregate["creativity"];
  threat?: PlayerIctAggregate["threat"];
  ictIndex?: PlayerIctAggregate["ictIndex"];
  team: TeamStrengths;
}

export interface ProjectionFixtureInput {
  id: number;
  gameweekId: number | null;
  homeTeamId: number;
  awayTeamId: number;
  kickoffTime: Date | string | null;
  homeTeam: TeamStrengths & { name?: string };
  awayTeam: TeamStrengths & { name?: string };
}

export class XPProjectionNotFoundError extends Error {
  constructor(playerId: number) {
    super(`Player ${playerId} not found`);
    this.name = "XPProjectionNotFoundError";
  }
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "object" && value && "toNumber" in value) {
    const parsed = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function normalizePosition(position: Position | string): CanonicalPosition {
  const value = String(position).toUpperCase();
  if (value === "GKP" || value === "GOALKEEPER") return "GKP";
  if (value === "DEF" || value === "DEFENDER") return "DEF";
  if (value === "FWD" || value === "FORWARD") return "FWD";
  return "MID";
}

export function deriveIctRecord(record: PlayerHistoryRecord): {
  influence: number;
  creativity: number;
  threat: number;
  ictIndex: number;
  explicit: boolean;
} {
  const explicitInfluence = toFiniteNumber(record.influence);
  const explicitCreativity = toFiniteNumber(record.creativity);
  const explicitThreat = toFiniteNumber(record.threat);
  const explicitIct = toFiniteNumber(record.ictIndex);
  const explicit =
    explicitInfluence !== null && explicitCreativity !== null && explicitThreat !== null;

  const goals = toFiniteNumber(record.goals) ?? 0;
  const assists = toFiniteNumber(record.assists) ?? 0;
  const saves = toFiniteNumber(record.saves) ?? 0;
  const bps = toFiniteNumber(record.bps) ?? 0;
  const bonus = toFiniteNumber(record.bonus) ?? 0;
  const cleanSheet = record.cleanSheet ? 4 : 0;

  const influence = explicitInfluence ?? clamp(goals * 6 + assists * 3 + saves * 1.5 + bps * 1.4 + cleanSheet + bonus * 2, 0, 300);
  const creativity = explicitCreativity ?? clamp(assists * 18 + bps * 0.15 + bonus, 0, 200);
  const threat = explicitThreat ?? clamp(goals * 24 + bps * 0.2 + bonus, 0, 200);
  const ictIndex = explicitIct ?? round2((influence + creativity + threat) / 10);

  return { influence, creativity, threat, ictIndex, explicit: explicit || explicitIct !== null };
}

function aggregateIctRates(
  rows: Array<{ influence: number; creativity: number; threat: number; ictIndex: number; minutes: number }>,
  position: CanonicalPosition,
  sampleSize: number
): { influence: number; creativity: number; threat: number; ictIndex: number } {
  const baseline = XP_PROJECTION_CONFIG.ictBaseline[position];
  const baselineIct = (baseline.influence + baseline.creativity + baseline.threat) / 10;
  if (rows.length === 0) {
    return { ...baseline, ictIndex: baselineIct };
  }

  let influenceWeighted = 0;
  let creativityWeighted = 0;
  let threatWeighted = 0;
  let ictWeighted = 0;
  let totalWeight = 0;

  rows.forEach((row, index) => {
    const weight = XP_PROJECTION_CONFIG.recencyWeights[Math.min(index, XP_PROJECTION_CONFIG.recencyWeights.length - 1)];
    const minutes = Math.max(1, row.minutes);
    influenceWeighted += clamp((row.influence * 90) / minutes, 0, 80) * weight;
    creativityWeighted += clamp((row.creativity * 90) / minutes, 0, 60) * weight;
    threatWeighted += clamp((row.threat * 90) / minutes, 0, 60) * weight;
    ictWeighted += clamp((row.ictIndex * 90) / minutes, 0, 20) * weight;
    totalWeight += weight;
  });

  const observed = {
    influence: influenceWeighted / totalWeight,
    creativity: creativityWeighted / totalWeight,
    threat: threatWeighted / totalWeight,
    ictIndex: ictWeighted / totalWeight,
  };
  const alpha = clamp(sampleSize / 8, 0, 1);

  return {
    influence: baseline.influence + alpha * (observed.influence - baseline.influence),
    creativity: baseline.creativity + alpha * (observed.creativity - baseline.creativity),
    threat: baseline.threat + alpha * (observed.threat - baseline.threat),
    ictIndex: baselineIct + alpha * (observed.ictIndex - baselineIct),
  };
}

export function computeIctRates(
  history: PlayerHistoryRecord[],
  positionInput: Position | string,
  aggregate?: PlayerIctAggregate | null
): IctRates {
  const position = normalizePosition(positionInput);
  const recent = [...history]
    .sort((a, b) => b.gameweekId - a.gameweekId || (b.fixtureId ?? 0) - (a.fixtureId ?? 0))
    .filter((match) => match.minutes > 0)
    .slice(0, XP_PROJECTION_CONFIG.maxHistoryMatches);

  const derivedRows = recent.map((match) => ({ ...deriveIctRecord(match), minutes: match.minutes }));
  const explicitRows = derivedRows.filter((row) => row.explicit);

  if (explicitRows.length > 0) {
    const rates = aggregateIctRates(explicitRows, position, explicitRows.length);
    return {
      influencePer90: round2(rates.influence),
      creativityPer90: round2(rates.creativity),
      threatPer90: round2(rates.threat),
      ictIndexPer90: round2(rates.ictIndex),
      sampleSize: explicitRows.length,
      source: "gameweek_history",
    };
  }

  const aggregateMinutes = toFiniteNumber(aggregate?.minutesPlayed) ?? 0;
  const aggregateInfluence = toFiniteNumber(aggregate?.influence);
  const aggregateCreativity = toFiniteNumber(aggregate?.creativity);
  const aggregateThreat = toFiniteNumber(aggregate?.threat);
  const aggregateIct = toFiniteNumber(aggregate?.ictIndex);
  const hasAggregate =
    aggregateMinutes > 0 &&
    (aggregateInfluence !== null ||
      aggregateCreativity !== null ||
      aggregateThreat !== null ||
      aggregateIct !== null);

  if (hasAggregate) {
    const baseline = XP_PROJECTION_CONFIG.ictBaseline[position];
    const inferredInfluence = aggregateInfluence ?? (aggregateIct !== null ? Math.max(0, aggregateIct * 10 - (aggregateCreativity ?? baseline.creativity) - (aggregateThreat ?? baseline.threat)) : baseline.influence);
    const inferredCreativity = aggregateCreativity ?? (aggregateIct !== null ? Math.max(0, aggregateIct * 10 - inferredInfluence - (aggregateThreat ?? baseline.threat)) : baseline.creativity);
    const inferredThreat = aggregateThreat ?? (aggregateIct !== null ? Math.max(0, aggregateIct * 10 - inferredInfluence - inferredCreativity) : baseline.threat);
    const rows = [{
      influence: inferredInfluence,
      creativity: inferredCreativity,
      threat: inferredThreat,
      ictIndex: aggregateIct ?? (inferredInfluence + inferredCreativity + inferredThreat) / 10,
      minutes: aggregateMinutes,
    }];
    const rates = aggregateIctRates(rows, position, Math.min(10, Math.max(1, aggregateMinutes / 90)));
    return {
      influencePer90: round2(rates.influence),
      creativityPer90: round2(rates.creativity),
      threatPer90: round2(rates.threat),
      ictIndexPer90: round2(rates.ictIndex),
      sampleSize: Math.min(38, Math.floor(aggregateMinutes / 90)),
      source: "season_aggregate",
    };
  }

  if (derivedRows.length > 0) {
    const rates = aggregateIctRates(derivedRows, position, derivedRows.length);
    return {
      influencePer90: round2(rates.influence),
      creativityPer90: round2(rates.creativity),
      threatPer90: round2(rates.threat),
      ictIndexPer90: round2(rates.ictIndex),
      sampleSize: derivedRows.length,
      source: "gameweek_history",
    };
  }

  const baseline = XP_PROJECTION_CONFIG.ictBaseline[position];
  return {
    influencePer90: baseline.influence,
    creativityPer90: baseline.creativity,
    threatPer90: baseline.threat,
    ictIndexPer90: round2((baseline.influence + baseline.creativity + baseline.threat) / 10),
    sampleSize: 0,
    source: "positional_baseline",
  };
}

export function computeMinutesProjection(input: {
  history: PlayerHistoryRecord[];
  position: Position | string;
  status?: string | null;
  chanceOfPlayingNextRound?: number | null;
}): MinutesProjection {
  const position = normalizePosition(input.position);
  const positionalMinutes = XP_PROJECTION_CONFIG.positionalMinutes[position];
  const status = (input.status ?? "a").toLowerCase();
  const chance = input.chanceOfPlayingNextRound;

  let availability = chance === null || chance === undefined ? 1 : clamp(chance / 100, 0, 1);
  if (["i", "s", "u", "n"].includes(status) && (chance === null || chance === undefined)) availability = 0;
  if (status === "d" && (chance === null || chance === undefined)) availability = 0.5;

  const recent = [...input.history]
    .sort((a, b) => b.gameweekId - a.gameweekId || (b.fixtureId ?? 0) - (a.fixtureId ?? 0))
    .slice(0, 5);
  const appearances = recent.filter((match) => match.minutes > 0);
  const featureRate = recent.length > 0 ? appearances.length / recent.length : 0.85;
  const pPlay = clamp(availability * featureRate, 0, 1);

  if (pPlay === 0) {
    return { expectedMinutes: 0, pPlay: 0, p60: 0, appearancePoints: 0 };
  }

  const recentMinutes = appearances.length > 0
    ? appearances.reduce((sum, match) => sum + clamp(match.minutes, 0, 90), 0) / appearances.length
    : positionalMinutes;
  const expectedMinutes = clamp((0.6 * recentMinutes + 0.4 * positionalMinutes) * pPlay, 0, 90);
  const sixtyRate = appearances.length > 0
    ? appearances.filter((match) => match.minutes >= 60).length / appearances.length
    : 0.65;
  const p60 = clamp(pPlay * sixtyRate, 0, pPlay);
  const appearancePoints = p60 * 2 + (pPlay - p60);

  return {
    expectedMinutes: round2(expectedMinutes),
    pPlay: round2(pPlay),
    p60: round2(p60),
    appearancePoints: round2(appearancePoints),
  };
}

function weightedPerformancePer90(
  history: PlayerHistoryRecord[],
  position: CanonicalPosition
): { performancePer90: number; sampleSize: number } {
  const appearances = [...history]
    .sort((a, b) => b.gameweekId - a.gameweekId || (b.fixtureId ?? 0) - (a.fixtureId ?? 0))
    .filter((match) => match.minutes > 0)
    .slice(0, 5);
  if (appearances.length === 0) {
    return { performancePer90: XP_PROJECTION_CONFIG.positionalPerformancePer90[position], sampleSize: 0 };
  }

  let weightedPoints = 0;
  let weightedMinutes = 0;
  let totalWeight = 0;
  appearances.forEach((match, index) => {
    const weight = XP_PROJECTION_CONFIG.recencyWeights[index];
    weightedPoints += (match.totalPoints * weight);
    weightedMinutes += (clamp(match.minutes, 1, 90) * weight);
    totalWeight += weight;
  });
  const pointsPer90 = weightedMinutes > 0 ? (weightedPoints / weightedMinutes) * 90 : 0;
  const performancePer90 = Math.max(0, pointsPer90 - 1.8);
  const prior = XP_PROJECTION_CONFIG.positionalPerformancePer90[position];
  const alpha = clamp(appearances.length / (appearances.length + 4), 0, 1);
  return {
    performancePer90: prior + alpha * (performancePer90 - prior),
    sampleSize: appearances.length,
  };
}

export function computeFixtureXPProjection(input: {
  position: Position | string;
  ict: IctRates;
  minutes: MinutesProjection;
  history: PlayerHistoryRecord[];
  difficulty: FixtureDifficulty;
  isHome: boolean;
}): { xP: number; breakdown: FixtureProjectionBreakdown } {
  const position = normalizePosition(input.position);
  const cfg = XP_PROJECTION_CONFIG;
  const baseline = cfg.ictBaseline[position];
  const ictWeights = cfg.ictWeights;

  const influenceRatio = clamp(input.ict.influencePer90 / Math.max(0.1, baseline.influence), 0.25, 2.5);
  const creativityRatio = clamp(input.ict.creativityPer90 / Math.max(0.1, baseline.creativity), 0.25, 2.5);
  const threatRatio = clamp(input.ict.threatPer90 / Math.max(0.1, baseline.threat), 0.25, 2.5);
  const compositeRatio = clamp(
    influenceRatio * ictWeights.influence +
      creativityRatio * ictWeights.creativity +
      threatRatio * ictWeights.threat,
    cfg.minimumIctMultiplier,
    cfg.maximumIctMultiplier
  );

  const { performancePer90 } = weightedPerformancePer90(input.history, position);
  const minutesFraction = clamp(input.minutes.expectedMinutes / 90, 0, 1);
  const adjustedPerformance = performancePer90 * compositeRatio * minutesFraction;

  const componentWeights = cfg.componentWeights[position];
  const influenceWeight = influenceRatio * componentWeights.influence;
  const creativityWeight = creativityRatio * componentWeights.creativity;
  const threatWeight = threatRatio * componentWeights.threat;
  const combinedWeight = Math.max(
    0.001,
    influenceWeight + creativityWeight + threatWeight
  );

  const attackMultiplier =
    cfg.fdrMultiplier[input.difficulty.attackFdr] *
    (input.isHome ? cfg.venueMultiplier.home : cfg.venueMultiplier.away);
  const defenceMultiplier =
    cfg.fdrMultiplier[input.difficulty.defenceFdr] *
    (input.isHome ? 1.02 : 0.98);

  const influencePoints = adjustedPerformance * (influenceWeight / combinedWeight) * attackMultiplier;
  const creativityPoints = adjustedPerformance * (creativityWeight / combinedWeight) * attackMultiplier;
  const threatPoints = adjustedPerformance * (threatWeight / combinedWeight) * attackMultiplier;

  const cleanSheetChance = clamp(
    cfg.cleanSheetBaseline[position] * defenceMultiplier,
    0.02,
    0.75
  );
  const cleanSheetPoints =
    cleanSheetChance * cfg.cleanSheetValue[position] * input.minutes.p60;

  const bonusPoints = clamp(
    influenceRatio * 0.35 * input.minutes.p60 * attackMultiplier,
    0,
    2
  );
  const cardPoints =
    -cfg.cardRatePer90[position] * minutesFraction * 1.25;
  const appearancePoints = input.minutes.appearancePoints;

  const total = clamp(
    appearancePoints +
      influencePoints +
      creativityPoints +
      threatPoints +
      cleanSheetPoints +
      bonusPoints +
      cardPoints,
    0,
    cfg.maxXPPerFixture
  );

  return {
    xP: round2(total),
    breakdown: {
      appearancePoints: round2(appearancePoints),
      influencePoints: round2(influencePoints),
      creativityPoints: round2(creativityPoints),
      threatPoints: round2(threatPoints),
      cleanSheetPoints: round2(cleanSheetPoints),
      bonusPoints: round2(bonusPoints),
      cardPoints: round2(cardPoints),
      fixtureMultiplier: round2(attackMultiplier),
    },
  };
}

export function buildPlayerXPProjection(input: {
  player: PlayerProjectionInput;
  history: PlayerHistoryRecord[];
  gameweekIds: number[];
  fixtures: ProjectionFixtureInput[];
  horizon?: number;
  now?: Date;
}): PlayerXPProjection {
  const { player, history, gameweekIds, fixtures } = input;
  const position = normalizePosition(player.position);
  const ict = computeIctRates(history, position, {
    minutesPlayed: player.minutesPlayed,
    influence: player.influence,
    creativity: player.creativity,
    threat: player.threat,
    ictIndex: player.ictIndex,
  });
  const minutes = computeMinutesProjection({
    history,
    position,
    status: player.status,
    chanceOfPlayingNextRound: player.chanceOfPlayingNextRound,
  });

  const byGameweek = new Map<number, FixtureXPProjection[]>(gameweekIds.map((id) => [id, []]));
  for (const fixture of fixtures) {
    if (!fixture.gameweekId || !byGameweek.has(fixture.gameweekId)) continue;
    const isHome = fixture.homeTeamId === player.teamId;
    if (!isHome && fixture.awayTeamId !== player.teamId) continue;
    const opponent = isHome ? fixture.awayTeam : fixture.homeTeam;
    const ownTeam = isHome ? fixture.homeTeam : fixture.awayTeam;
    const difficulty = computeFixtureDifficulty(ownTeam, opponent, isHome);
    const projection = computeFixtureXPProjection({
      position,
      ict,
      minutes,
      history,
      difficulty,
      isHome,
    });
    byGameweek.get(fixture.gameweekId)!.push({
      fixtureId: fixture.id,
      gameweekId: fixture.gameweekId,
      kickoffTime: fixture.kickoffTime ? new Date(fixture.kickoffTime).toISOString() : null,
      opponentTeamId: opponent.id,
      opponentTeamName: opponent.shortName ?? opponent.name ?? `Team ${opponent.id}`,
      isHome,
      difficulty,
      expectedMinutes: minutes.expectedMinutes,
      xP: projection.xP,
      breakdown: projection.breakdown,
    });
  }

  const gameweeks: GameweekXPProjection[] = gameweekIds.map((gameweekId) => {
    const list = byGameweek.get(gameweekId) ?? [];
    return {
      gameweekId,
      xP: round2(list.reduce((sum, fixture) => sum + fixture.xP, 0)),
      fixtures: list,
    };
  });
  const allFixtures = gameweeks.flatMap((gameweek) => gameweek.fixtures);
  const allFdrs = allFixtures.flatMap((fixture) => [
    fixture.difficulty.fdr,
    fixture.difficulty.attackFdr,
    fixture.difficulty.defenceFdr,
  ]);
  const totalXP = round2(gameweeks.reduce((sum, gameweek) => sum + gameweek.xP, 0));

  return {
    playerId: player.id,
    playerName: player.displayName,
    position,
    teamId: player.teamId,
    horizon: input.horizon ?? gameweekIds.length,
    totalXP,
    averageXP: gameweekIds.length > 0 ? round2(totalXP / gameweekIds.length) : 0,
    averageFdr: allFdrs.length > 0
      ? round2(allFdrs.reduce((sum, fdr) => sum + fdr, 0) / allFdrs.length)
      : null,
    ict,
    minutes,
    gameweeks,
    generatedAt: (input.now ?? new Date()).toISOString(),
  };
}

export class XPProjectionService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma, private readonly now: () => Date = () => new Date()) {}

  public async projectPlayer(
    playerId: number,
    horizon = 5
  ): Promise<PlayerXPProjection | null> {
    const projections = await this.projectPlayers([playerId], horizon);
    return projections[0] ?? null;
  }

  public async projectPlayers(
    playerIds: number[],
    horizon = 5
  ): Promise<PlayerXPProjection[]> {
    const uniqueIds = [...new Set(playerIds)].filter((id) => Number.isFinite(id));
    if (uniqueIds.length === 0) return [];
    const safeHorizon = clamp(Math.floor(horizon), 1, XP_PROJECTION_CONFIG.maxHorizon);
    const gameweeks: Array<{ id: number }> = await this.db.gameweek.findMany({
      where: { isFinished: false },
      orderBy: { id: "asc" },
      take: safeHorizon,
      select: { id: true },
    });
    return this.loadAndProject(uniqueIds, gameweeks.map((gameweek) => gameweek.id), safeHorizon);
  }

  public async projectGameweek(
    gameweekId: number,
    options: { position?: Position | string; limit?: number; minExpectedMinutes?: number } = {}
  ): Promise<PlayerXPProjection[]> {
    const where: Record<string, unknown> = { isAvailable: true };
    if (options.position) where.position = normalizePosition(options.position);
    const players: Array<{ id: number }> = await this.db.player.findMany({
      where,
      select: { id: true },
    });
    const projections = await this.loadAndProject(
      players.map((player) => player.id),
      [gameweekId],
      1
    );
    const limit = clamp(options.limit ?? 100, 1, 500);
    const minMinutes = clamp(options.minExpectedMinutes ?? 0, 0, 90);
    return projections
      .filter((projection) => projection.minutes.expectedMinutes >= minMinutes)
      .sort((a, b) => b.totalXP - a.totalXP || a.playerId - b.playerId)
      .slice(0, limit);
  }

  private async loadAndProject(
    playerIds: number[],
    gameweekIds: number[],
    horizon: number
  ): Promise<PlayerXPProjection[]> {
    if (playerIds.length === 0 || gameweekIds.length === 0) return [];
    const players: PlayerProjectionInput[] = await this.db.player.findMany({
      where: { id: { in: playerIds } },
      include: { team: true },
    });
    if (players.length === 0) return [];

    const teamIds = [...new Set(players.map((player) => player.teamId))];
    const [historyRows, fixtures] = await Promise.all([
      this.db.playerGameweekStats.findMany({
        where: { playerId: { in: playerIds } },
        orderBy: [{ gameweekId: "desc" }, { fixtureId: "desc" }],
      }),
      this.db.fixture.findMany({
        where: {
          gameweekId: { in: gameweekIds },
          finished: false,
          OR: [
            { homeTeamId: { in: teamIds } },
            { awayTeamId: { in: teamIds } },
          ],
        },
        include: { homeTeam: true, awayTeam: true },
        orderBy: [{ gameweekId: "asc" }, { kickoffTime: "asc" }],
      }),
    ]);

    const historyByPlayer = new Map<number, PlayerHistoryRecord[]>();
    for (const row of historyRows as Array<PlayerHistoryRecord & { playerId: number }>) {
      const list = historyByPlayer.get(row.playerId) ?? [];
      if (list.length < 38) list.push(row);
      historyByPlayer.set(row.playerId, list);
    }

    return players
      .map((player) =>
        buildPlayerXPProjection({
          player,
          history: historyByPlayer.get(player.id) ?? [],
          gameweekIds,
          fixtures: fixtures as ProjectionFixtureInput[],
          horizon,
          now: this.now(),
        })
      )
      .sort((a, b) => b.totalXP - a.totalXP || a.playerId - b.playerId);
  }
}

export const xpProjectionService = new XPProjectionService();

export default xpProjectionService;
