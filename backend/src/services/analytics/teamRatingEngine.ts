import { Position } from "../../types/index.js";

export interface TeamRatingFixture {
  fixtureId?: number;
  gameweekId: number;
  opponentShortName: string;
  isHome: boolean;
  fdr: number;
}

export interface TeamRatingPlayer {
  playerId: number;
  displayName: string;
  position: Position;
  teamId: number;
  teamShortName?: string | null;
  price: number;
  totalPoints: number;
  form?: number | null;
  minutesPlayed?: number;
  goalsScored?: number;
  assists?: number;
  cleanSheets?: number;
  chanceOfPlayingNextRound?: number | null;
  isAvailable?: boolean;
  status?: string | null;
  isStarter: boolean;
  isCaptain: boolean;
  isViceCaptain: boolean;
  fixtures?: TeamRatingFixture[];
}

export type TeamRatingGrade = "A+" | "A" | "B+" | "B" | "C+" | "C" | "D" | "F";

export interface TeamRatingCategory {
  key: string;
  label: string;
  score: number;
  weight: number;
  insight: string;
}

export interface TeamRatingBreakdown {
  goalkeeper: TeamRatingCategory;
  defence: TeamRatingCategory;
  midfield: TeamRatingCategory;
  attack: TeamRatingCategory;
  bench: TeamRatingCategory;
  fixtures: TeamRatingCategory;
  captaincy: TeamRatingCategory;
  value: TeamRatingCategory;
}

export interface TeamRatingResult {
  overall: number;
  overallScore: number;
  grade: TeamRatingGrade;
  summary: string;
  breakdown: TeamRatingBreakdown;
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
  confidence: number;
  squadSize: number;
  totalValue: number;
  averageFixtureDifficulty: number | null;
  captainId: number | null;
  viceCaptainId: number | null;
}

const EXPECTED_POSITION_COUNTS: Record<Position, number> = {
  [Position.GKP]: 2,
  [Position.DEF]: 5,
  [Position.MID]: 5,
  [Position.FWD]: 3,
};

const POSITION_POINT_CEILINGS: Record<Position, number> = {
  [Position.GKP]: 140,
  [Position.DEF]: 180,
  [Position.MID]: 250,
  [Position.FWD]: 250,
};

const FIXTURE_MULTIPLIER: Record<number, number> = { 1: 100, 2: 82, 3: 64, 4: 46, 5: 28 };

const WEIGHTS = {
  goalkeeper: 0.1,
  defence: 0.16,
  midfield: 0.2,
  attack: 0.18,
  bench: 0.12,
  fixtures: 0.1,
  captaincy: 0.08,
  value: 0.06,
} as const;

function clamp(value: number, min = 0, max = 100): number {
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

function playerForm(player: TeamRatingPlayer): number {
  if (player.form !== null && player.form !== undefined && Number.isFinite(Number(player.form))) {
    return Math.max(0, Number(player.form));
  }
  const minutes = numberOr(player.minutesPlayed);
  if (minutes > 0) {
    return Math.max(0, numberOr(player.totalPoints) / Math.max(1, minutes / 90));
  }
  return 0;
}

function availabilityFactor(player: TeamRatingPlayer): number {
  if (player.isAvailable === false) return 0;
  const status = (player.status ?? "a").toLowerCase();
  if (status && !["a", "d"].includes(status)) return 0.25;
  if (status === "d") return 0.65;
  if (player.chanceOfPlayingNextRound !== null && player.chanceOfPlayingNextRound !== undefined) {
    return clamp(numberOr(player.chanceOfPlayingNextRound, 100) / 100, 0, 1);
  }
  return 1;
}

function playerQuality(player: TeamRatingPlayer): number {
  const formScore = clamp(playerForm(player) / 10, 0, 1) * 40;
  const pointsScore =
    clamp(numberOr(player.totalPoints) / POSITION_POINT_CEILINGS[player.position], 0, 1) * 40;
  const availabilityScore = availabilityFactor(player) * 20;
  return clamp(formScore + pointsScore + availabilityScore);
}

function fixtureScore(fixtures: TeamRatingFixture[]): number | null {
  if (fixtures.length === 0) return null;
  const averageFdr =
    fixtures.reduce((sum, fixture) => sum + clamp(numberOr(fixture.fdr, 3), 1, 5), 0) /
    fixtures.length;
  return clamp(100 - (averageFdr - 1) * 18);
}

function category(
  key: keyof TeamRatingBreakdown,
  label: string,
  score: number,
  weight: number,
  insight: string
): TeamRatingCategory {
  return { key, label, score: Math.round(clamp(score)), weight, insight };
}

function positionCategory(
  players: TeamRatingPlayer[],
  position: Position,
  label: string,
  weight: number
): TeamRatingCategory {
  const group = players.filter((player) => player.position === position);
  const expected = EXPECTED_POSITION_COUNTS[position];
  if (group.length === 0) {
    return category(
      position === Position.GKP
        ? "goalkeeper"
        : position === Position.DEF
          ? "defence"
          : position === Position.MID
            ? "midfield"
            : "attack",
      label,
      0,
      weight,
      `No ${label.toLowerCase()} selected.`
    );
  }
  const averageQuality = group.reduce((sum, player) => sum + playerQuality(player), 0) / group.length;
  const countFill = clamp(group.length / expected, 0, 1) * 18;
  const score = averageQuality * 0.82 + countFill;
  const best = [...group].sort((a, b) => playerQuality(b) - playerQuality(a))[0];
  const key = position === Position.GKP
    ? "goalkeeper"
    : position === Position.DEF
      ? "defence"
      : position === Position.MID
        ? "midfield"
        : "attack";
  return category(
    key,
    label,
    score,
    weight,
    `${group.length}/${expected} selected; ${best.displayName} leads this unit at ${Math.round(playerQuality(best))}/100.`
  );
}

function gradeFor(score: number): TeamRatingGrade {
  if (score >= 90) return "A+";
  if (score >= 85) return "A";
  if (score >= 78) return "B+";
  if (score >= 72) return "B";
  if (score >= 65) return "C+";
  if (score >= 58) return "C";
  if (score >= 50) return "D";
  return "F";
}

function gradeSummary(grade: TeamRatingGrade): string {
  switch (grade) {
    case "A+":
      return "An elite squad with very few weaknesses.";
    case "A":
      return "A strong championship-level squad.";
    case "B+":
      return "A well-balanced squad with clear upside.";
    case "B":
      return "A competitive squad that can climb with a few upgrades.";
    case "C+":
      return "A solid base that needs targeted improvements.";
    case "C":
      return "An average squad with several upgrade opportunities.";
    case "D":
      return "A below-par squad that needs immediate attention.";
    default:
      return "The squad is incomplete or far below the required standard.";
  }
}

/**
 * Deterministic Rate My Team engine. Evaluates squad composition, recent
 * form, attacking and defensive quality, bench strength, fixtures, captaincy
 * and value without depending on external services.
 */
export function calculateTeamRating(input: {
  players: TeamRatingPlayer[];
  bank?: number;
}): TeamRatingResult {
  const players = input.players ?? [];
  if (players.length === 0) {
    const emptyCategory = (key: keyof TeamRatingBreakdown, label: string): TeamRatingCategory =>
      category(key, label, 0, WEIGHTS[key], `No ${label.toLowerCase()} data available.`);
    const breakdown: TeamRatingBreakdown = {
      goalkeeper: emptyCategory("goalkeeper", "Goalkeeper"),
      defence: emptyCategory("defence", "Defence"),
      midfield: emptyCategory("midfield", "Midfield"),
      attack: emptyCategory("attack", "Attack"),
      bench: emptyCategory("bench", "Bench"),
      fixtures: emptyCategory("fixtures", "Fixtures"),
      captaincy: emptyCategory("captaincy", "Captaincy"),
      value: emptyCategory("value", "Value"),
    };
    return {
      overall: 0,
      overallScore: 0,
      grade: "F",
      summary: gradeSummary("F"),
      breakdown,
      strengths: [],
      weaknesses: ["No players selected"],
      recommendations: ["Add a complete 15-player squad to unlock a full team rating."],
      confidence: 0,
      squadSize: 0,
      totalValue: round(numberOr(input.bank)),
      averageFixtureDifficulty: null,
      captainId: null,
      viceCaptainId: null,
    };
  }

  const starters = players.filter((player) => player.isStarter);
  const bench = players.filter((player) => !player.isStarter);
  const captain = starters.find((player) => player.isCaptain) ?? players.find((player) => player.isCaptain);
  const viceCaptain =
    starters.find((player) => player.isViceCaptain) ?? players.find((player) => player.isViceCaptain);

  const goalkeeper = positionCategory(players, Position.GKP, "Goalkeeper", WEIGHTS.goalkeeper);
  const defence = positionCategory(players, Position.DEF, "Defence", WEIGHTS.defence);
  const midfield = positionCategory(players, Position.MID, "Midfield", WEIGHTS.midfield);
  const attack = positionCategory(players, Position.FWD, "Attack", WEIGHTS.attack);

  const benchAverage = bench.length
    ? bench.reduce((sum, player) => sum + playerQuality(player), 0) / bench.length
    : 0;
  const benchScore = clamp(benchAverage * 0.74 + clamp(bench.length / 4, 0, 1) * 26);
  const benchCategory = category(
    "bench",
    "Bench",
    benchScore,
    WEIGHTS.bench,
    bench.length
      ? `${bench.length} substitutes averaging ${Math.round(benchAverage)}/100; rotation cover is ${benchScore >= 65 ? "strong" : "limited"}.`
      : "No bench players selected."
  );

  const fixturePool = (starters.length ? starters : players).flatMap((player) => player.fixtures ?? []);
  const averageFdr = fixturePool.length
    ? fixturePool.reduce((sum, fixture) => sum + clamp(numberOr(fixture.fdr, 3), 1, 5), 0) /
      fixturePool.length
    : null;
  const fixturesScore = fixturePool.length
    ? clamp(100 - ((averageFdr ?? 3) - 1) * 18)
    : 50;
  const fixturesCategory = category(
    "fixtures",
    "Fixtures",
    fixturesScore,
    WEIGHTS.fixtures,
    averageFdr === null
      ? "Fixture difficulty is unavailable; rating uses a neutral baseline."
      : `Average fixture difficulty is ${averageFdr.toFixed(2)}/5 across the next fixtures.`
  );

  const captainQuality = captain ? playerQuality(captain) : 0;
  const captainFixtureScore = captain ? fixtureScore(captain.fixtures ?? []) ?? 50 : 50;
  const captaincyScore = captain ? clamp(captainQuality * 0.72 + captainFixtureScore * 0.28) : 20;
  const captaincyCategory = category(
    "captaincy",
    "Captaincy",
    captaincyScore,
    WEIGHTS.captaincy,
    captain
      ? `${captain.displayName} offers a ${Math.round(captaincyScore)}/100 captaincy profile${viceCaptain ? ` with ${viceCaptain.displayName} as cover.` : " with no vice-captain selected."}`
      : "No captain has been selected."
  );

  const totalValue = round(players.reduce((sum, player) => sum + numberOr(player.price), 0));
  const totalPoints = players.reduce((sum, player) => sum + numberOr(player.totalPoints), 0);
  const pointsPerMillion = totalPoints / Math.max(1, totalValue);
  const valueScore = clamp(pointsPerMillion * 7 + clamp(100 - totalValue, -10, 10) * 0.8);
  const valueCategory = category(
    "value",
    "Value",
    valueScore,
    WEIGHTS.value,
    `£${totalValue.toFixed(1)}m invested for ${Math.round(pointsPerMillion * 10) / 10} points per million.`
  );

  const breakdown: TeamRatingBreakdown = {
    goalkeeper,
    defence,
    midfield,
    attack,
    bench: benchCategory,
    fixtures: fixturesCategory,
    captaincy: captaincyCategory,
    value: valueCategory,
  };

  const weightedScore = Object.values(breakdown).reduce(
    (sum, item) => sum + item.score * item.weight,
    0
  );
  const completenessPenalty = players.length < 15 ? (15 - players.length) * 2.2 : 0;
  const overall = Math.round(clamp(weightedScore - completenessPenalty));
  const grade = gradeFor(overall);

  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const recommendations: string[] = [];
  for (const item of Object.values(breakdown)) {
    if (item.weight >= 0.08 && item.score >= 72) {
      strengths.push(`${item.label} is a clear strength (${item.score}/100): ${item.insight}`);
    }
    if (item.score < 58) {
      weaknesses.push(`${item.label} needs attention (${item.score}/100): ${item.insight}`);
    }
  }

  if (players.length < 15) {
    recommendations.push(`Add ${15 - players.length} more player${15 - players.length === 1 ? "" : "s"} to complete a legal 15-player squad.`);
  }
  if (breakdown.attack.score < 68) {
    recommendations.push("Upgrade the forward line or target in-form attackers with favorable fixtures.");
  }
  if (breakdown.midfield.score < 68) {
    recommendations.push("Add more attacking returns in midfield, prioritising minutes and set-piece involvement.");
  }
  if (breakdown.defence.score < 68 || breakdown.goalkeeper.score < 68) {
    recommendations.push("Strengthen the defensive unit or rotate toward cleaner fixture runs.");
  }
  if (breakdown.bench.score < 60) {
    recommendations.push("Improve bench cover so automatic substitutions and Bench Boost weeks remain competitive.");
  }
  if (!captain) {
    recommendations.push("Select a captain and vice-captain before the deadline.");
  } else if (breakdown.captaincy.score < 65) {
    recommendations.push("Consider a higher-form captain with a stronger fixture on the next gameweek.");
  }
  if (breakdown.fixtures.score < 55) {
    recommendations.push("Plan transfers around the difficult fixture run before committing to premium assets.");
  }
  if (breakdown.value.score < 55) {
    recommendations.push("Look for better points-per-million options to release budget for upgrades.");
  }
  if (recommendations.length === 0) {
    recommendations.push("Keep monitoring form and fixtures; make only high-value transfers from here.");
  }

  const dataQuality = players.filter((player) => numberOr(player.totalPoints) > 0 || playerForm(player) > 0).length / players.length;
  const fixtureCoverage = starters.length
    ? starters.filter((player) => (player.fixtures?.length ?? 0) > 0).length / starters.length
    : 0;
  const confidence = Math.round(
    clamp(
      (players.length / 15) * 45 +
      dataQuality * 25 +
      fixtureCoverage * 20 +
      (captain ? 10 : 0)
    )
  );

  if (strengths.length === 0) {
    strengths.push(`Squad base is stable at ${overall}/100 with room to grow.`);
  }
  if (weaknesses.length === 0) {
    weaknesses.push("No major weaknesses detected by the current model.");
  }

  return {
    overall,
    overallScore: overall,
    grade,
    summary: gradeSummary(grade),
    breakdown,
    strengths,
    weaknesses,
    recommendations,
    confidence,
    squadSize: players.length,
    totalValue,
    averageFixtureDifficulty: averageFdr === null ? null : round(averageFdr, 2),
    captainId: captain?.playerId ?? null,
    viceCaptainId: viceCaptain?.playerId ?? null,
  };
}
