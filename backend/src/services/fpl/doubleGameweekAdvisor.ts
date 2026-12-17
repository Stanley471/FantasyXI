import { ChipType, Position } from "../../types/index.js";

export interface DgwFixtureInfo {
  fixtureId: number;
  gameweekId: number;
  opponentShortName: string;
  isHome: boolean;
  fdr: number;
}

export interface DgwPlayerInput {
  playerId: number;
  displayName: string;
  position: Position;
  teamId: number;
  teamShortName?: string | null;
  price: number;
  form?: number | null;
  totalPoints: number;
  minutesPlayed?: number;
  chanceOfPlayingNextRound?: number | null;
  isAvailable?: boolean;
  status?: string | null;
  isStarter: boolean;
  isCaptain: boolean;
  isViceCaptain: boolean;
  fixtures: DgwFixtureInfo[];
}

export interface DgwChipAvailability {
  chipType: ChipType;
  available: boolean;
  reason?: string;
}

export interface DgwTeamSummary {
  teamId: number;
  teamShortName: string;
  fixtureCount: number;
  opponentShortNames: string[];
  averageFdr: number;
}

export interface DgwCaptainCandidate {
  playerId: number;
  displayName: string;
  position: Position;
  teamShortName: string;
  fixturesCount: number;
  fixtureSummary: string[];
  projectedPoints: number;
  isDoubleGameweek: boolean;
  score: number;
  reasons: string[];
}

export interface DgwChipOption {
  chipType: ChipType;
  label: string;
  projectedGain: number;
  confidence: number;
  available: boolean;
  reasons: string[];
}

export interface DgwChipRecommendation {
  chipType: ChipType | null;
  label: string;
  projectedGain: number;
  confidence: number;
  reasons: string[];
  alternatives: DgwChipOption[];
}

export interface DgwAdvisorResult {
  gameweekId: number;
  gameweekName: string | null;
  hasDoubleGameweek: boolean;
  doubleGameweekTeams: DgwTeamSummary[];
  captainRecommendation: DgwCaptainCandidate | null;
  viceCaptainRecommendation: DgwCaptainCandidate | null;
  captainCandidates: DgwCaptainCandidate[];
  chipRecommendation: DgwChipRecommendation;
  confidence: number;
  warnings: string[];
  generatedAt: string;
}

const BASE_POINTS: Record<Position, number> = {
  [Position.GKP]: 3.2,
  [Position.DEF]: 3.8,
  [Position.MID]: 4.6,
  [Position.FWD]: 4.8,
};

const FDR_MULTIPLIER: Record<number, number> = {
  1: 1.3,
  2: 1.16,
  3: 1,
  4: 0.85,
  5: 0.7,
};

const CHIP_LABELS: Partial<Record<ChipType, string>> = {
  [ChipType.TRIPLE_CAPTAIN]: "Triple Captain",
  [ChipType.BENCH_BOOST]: "Bench Boost",
  [ChipType.FREE_HIT]: "Free Hit",
  [ChipType.WILDCARD]: "Wildcard",
  [ChipType.LIMITLESS_WILDCARD]: "Limitless Wildcard",
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function numberOr(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function availabilityMultiplier(player: DgwPlayerInput): number {
  if (player.isAvailable === false) return 0;
  const status = (player.status ?? "a").toLowerCase();
  if (status && status !== "a" && status !== "d") return 0.15;
  const chance = player.chanceOfPlayingNextRound;
  if (chance !== null && chance !== undefined) {
    return clamp(0.2 + (numberOr(chance, 100) / 100) * 0.8, 0, 1);
  }
  return status === "d" ? 0.65 : 1;
}

function fixturePoints(player: DgwPlayerInput, fixture: DgwFixtureInfo): number {
  const form = clamp(
    player.form !== null && player.form !== undefined
      ? numberOr(player.form)
      : numberOr(player.totalPoints) / 15,
    0,
    10
  );
  const seasonRate = clamp(numberOr(player.totalPoints) / 15, 0, 8);
  const base =
    BASE_POINTS[player.position] * 0.35 + seasonRate * 0.35 + form * 0.3;
  const fdr = clamp(numberOr(fixture.fdr, 3), 1, 5);
  const venue = fixture.isHome ? 1.08 : 0.97;
  return Math.max(0, base * (FDR_MULTIPLIER[fdr] ?? 1) * venue * availabilityMultiplier(player));
}

function projectedPoints(player: DgwPlayerInput): number {
  return round(
    (player.fixtures ?? []).reduce((sum, fixture) => sum + fixturePoints(player, fixture), 0),
    2
  );
}

function fixtureSummary(player: DgwPlayerInput): string[] {
  return (player.fixtures ?? []).map(
    (fixture) => `${fixture.isHome ? "vs" : "@"} ${fixture.opponentShortName} (FDR ${fixture.fdr})`
  );
}

function toCandidate(player: DgwPlayerInput): DgwCaptainCandidate {
  const fixtures = player.fixtures ?? [];
  const points = projectedPoints(player);
  const averageFdr = fixtures.length
    ? fixtures.reduce((sum, fixture) => sum + numberOr(fixture.fdr, 3), 0) / fixtures.length
    : 5;
  const doubleGameweek = fixtures.length > 1;
  const score = clamp(
    points * 6 +
      (doubleGameweek ? 18 : 0) +
      (player.isStarter ? 8 : 0) +
      (player.isCaptain ? 4 : 0) +
      (5 - averageFdr) * 3,
    0,
    100
  );
  const reasons: string[] = [];
  if (doubleGameweek) {
    reasons.push(`${player.displayName} has ${fixtures.length} fixtures this gameweek.`);
  } else if (fixtures.length === 1) {
    reasons.push(`${player.displayName} has one fixture this gameweek.`);
  } else {
    reasons.push(`${player.displayName} has no scheduled fixture this gameweek.`);
  }
  if (fixtures.length) {
    reasons.push(
      `Fixture run: ${fixtureSummary(player).join(", ")}; average FDR ${averageFdr.toFixed(1)}.`
    );
  }
  if (numberOr(player.form) >= 5) {
    reasons.push(`Strong recent form (${numberOr(player.form).toFixed(1)} points per game).`);
  }
  if (availabilityMultiplier(player) < 0.75) {
    reasons.push("Availability or injury risk reduces the projection.");
  }
  return {
    playerId: player.playerId,
    displayName: player.displayName,
    position: player.position,
    teamShortName: player.teamShortName ?? `Team ${player.teamId}`,
    fixturesCount: fixtures.length,
    fixtureSummary: fixtureSummary(player),
    projectedPoints: points,
    isDoubleGameweek: doubleGameweek,
    score: Math.round(score),
    reasons,
  };
}

function buildTeamSummaries(players: DgwPlayerInput[]): DgwTeamSummary[] {
  const byTeam = new Map<number, DgwTeamSummary>();
  for (const player of players) {
    const existing = byTeam.get(player.teamId);
    const fixtures = player.fixtures ?? [];
    if (!existing) {
      byTeam.set(player.teamId, {
        teamId: player.teamId,
        teamShortName: player.teamShortName ?? `Team ${player.teamId}`,
        fixtureCount: fixtures.length,
        opponentShortNames: fixtures.map(
          (fixture) => `${fixture.isHome ? "vs" : "@"} ${fixture.opponentShortName}`
        ),
        averageFdr: fixtures.length
          ? fixtures.reduce((sum, fixture) => sum + numberOr(fixture.fdr, 3), 0) / fixtures.length
          : 5,
      });
    }
  }
  return [...byTeam.values()]
    .filter((team) => team.fixtureCount > 1)
    .map((team) => ({ ...team, averageFdr: round(team.averageFdr, 2) }))
    .sort((a, b) => b.fixtureCount - a.fixtureCount || a.averageFdr - b.averageFdr);
}

function defaultChipAvailability(): DgwChipAvailability[] {
  return [
    { chipType: ChipType.TRIPLE_CAPTAIN, available: true },
    { chipType: ChipType.BENCH_BOOST, available: true },
    { chipType: ChipType.FREE_HIT, available: true },
    { chipType: ChipType.WILDCARD, available: true },
  ];
}

/**
 * Pure Double Gameweek advisor. Recommends captain/vice-captain and the
 * highest-value available chip from fixture counts, FDR, form and availability.
 */
export function calculateDoubleGameweekAdvice(input: {
  gameweekId: number;
  gameweekName?: string | null;
  players: DgwPlayerInput[];
  chipAvailability?: DgwChipAvailability[];
}): DgwAdvisorResult {
  const players = input.players ?? [];
  const warnings: string[] = [];
  const doubleGameweekTeams = buildTeamSummaries(players);
  const hasDoubleGameweek = doubleGameweekTeams.length > 0;

  if (players.length === 0) {
    warnings.push("No squad players were supplied to the advisor.");
  }
  if (!hasDoubleGameweek && players.length > 0) {
    warnings.push("No double gameweek fixtures were detected for this squad.");
  }

  const startingPlayers = players.filter((player) => player.isStarter);
  const candidatePool = (startingPlayers.length ? startingPlayers : players).filter(
    (player) => availabilityMultiplier(player) > 0
  );
  const candidates = candidatePool
    .map(toCandidate)
    .sort(
      (a, b) =>
        b.projectedPoints - a.projectedPoints ||
        b.score - a.score ||
        a.playerId - b.playerId
    );
  const captainRecommendation = candidates[0] ?? null;
  const viceCaptainRecommendation = candidates[1] ?? null;

  if (startingPlayers.some((player) => (player.fixtures?.length ?? 0) === 0)) {
    warnings.push("One or more starters have no fixture in this gameweek.");
  }

  const availability = input.chipAvailability?.length
    ? input.chipAvailability
    : defaultChipAvailability();
  const availabilityByChip = new Map<ChipType, DgwChipAvailability>();
  for (const option of availability) {
    availabilityByChip.set(option.chipType, option);
  }

  const chipOptions: DgwChipOption[] = [];
  if (captainRecommendation) {
    const tc = availabilityByChip.get(ChipType.TRIPLE_CAPTAIN);
    chipOptions.push({
      chipType: ChipType.TRIPLE_CAPTAIN,
      label: CHIP_LABELS[ChipType.TRIPLE_CAPTAIN] ?? "Triple Captain",
      projectedGain: round(captainRecommendation.projectedPoints),
      confidence: captainRecommendation.isDoubleGameweek ? 90 : 68,
      available: tc?.available ?? true,
      reasons: [
        `Triple Captain adds one extra captain multiplier on ${captainRecommendation.displayName}.`,
        ...(captainRecommendation.isDoubleGameweek
          ? ["The captain has multiple fixtures, compounding the extra multiplier."]
          : ["No double gameweek captain is available; the gain relies on a single fixture."]),
        ...(tc?.reason ? [tc.reason] : []),
      ],
    });
  }

  const benchPlayers = players.filter((player) => !player.isStarter);
  const benchProjection = round(
    benchPlayers.reduce((sum, player) => sum + projectedPoints(player), 0)
  );
  const bb = availabilityByChip.get(ChipType.BENCH_BOOST);
  chipOptions.push({
    chipType: ChipType.BENCH_BOOST,
    label: CHIP_LABELS[ChipType.BENCH_BOOST] ?? "Bench Boost",
    projectedGain: benchProjection,
    confidence: benchPlayers.length === 4 ? 82 : benchPlayers.length > 0 ? 55 : 0,
    available: bb?.available ?? true,
    reasons: [
      `Bench Boost projects ${benchProjection.toFixed(1)} points from ${benchPlayers.length} substitutes.`,
      ...(benchPlayers.some((player) => (player.fixtures?.length ?? 0) > 1)
        ? ["At least one bench player has a double gameweek."]
        : ["None of the bench players has a double gameweek."]),
      ...(bb?.reason ? [bb.reason] : []),
    ],
  });

  const blankStarters = startingPlayers.filter(
    (player) => (player.fixtures?.length ?? 0) === 0 && availabilityMultiplier(player) > 0
  ).length;
  const freeHit = availabilityByChip.get(ChipType.FREE_HIT);
  chipOptions.push({
    chipType: ChipType.FREE_HIT,
    label: CHIP_LABELS[ChipType.FREE_HIT] ?? "Free Hit",
    projectedGain: round(blankStarters * 2.4),
    confidence: blankStarters >= 3 ? 65 : 35,
    available: freeHit?.available ?? true,
    reasons: [
      blankStarters > 0
        ? `${blankStarters} starting player${blankStarters === 1 ? "" : "s"} have no fixture this gameweek.`
        : "A Free Hit is not needed unless several starters blank.",
      ...(freeHit?.reason ? [freeHit.reason] : []),
    ],
  });

  const bestChip = hasDoubleGameweek
    ? [...chipOptions]
        .filter((option) => option.available)
        .sort((a, b) => b.projectedGain - a.projectedGain || b.confidence - a.confidence)[0]
    : undefined;

  let chipRecommendation: DgwChipRecommendation;
  if (!hasDoubleGameweek) {
    chipRecommendation = {
      chipType: null,
      label: "Save your chips",
      projectedGain: 0,
      confidence: 88,
      reasons: [
        "No squad team has more than one fixture this gameweek.",
        "Save premium chips for a future double gameweek or a blank-gameweek recovery.",
      ],
      alternatives: chipOptions,
    };
  } else if (!bestChip || bestChip.projectedGain <= 0) {
    chipRecommendation = {
      chipType: null,
      label: "No chip recommended",
      projectedGain: 0,
      confidence: 60,
      reasons: [
        "No available chip projects a positive gain from the current squad data.",
        "Check availability and fixtures again after the next team news update.",
      ],
      alternatives: chipOptions,
    };
  } else {
    chipRecommendation = {
      chipType: bestChip.chipType,
      label: bestChip.label,
      projectedGain: bestChip.projectedGain,
      confidence: bestChip.confidence,
      reasons: bestChip.reasons,
      alternatives: chipOptions.filter((option) => option.chipType !== bestChip.chipType),
    };
  }

  const playersWithFixtures = players.filter((player) => (player.fixtures?.length ?? 0) > 0).length;
  const fixtureCoverage = players.length ? playersWithFixtures / players.length : 0;
  const dataQuality = players.length
    ? players.filter((player) => numberOr(player.totalPoints) > 0 || numberOr(player.form) > 0).length /
      players.length
    : 0;
  const confidence = Math.round(
    clamp(
      fixtureCoverage * 45 +
      dataQuality * 25 +
      (hasDoubleGameweek ? 15 : 20) +
      (captainRecommendation ? 10 : 0),
      0,
      100
    )
  );

  return {
    gameweekId: input.gameweekId,
    gameweekName: input.gameweekName ?? null,
    hasDoubleGameweek,
    doubleGameweekTeams,
    captainRecommendation,
    viceCaptainRecommendation,
    captainCandidates: candidates.slice(0, 5),
    chipRecommendation,
    confidence,
    warnings,
    generatedAt: new Date(0).toISOString(),
  };
}
