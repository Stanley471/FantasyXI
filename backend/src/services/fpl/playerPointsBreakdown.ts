/**
 * Gameweek-by-gameweek points breakdown for one player (issue #687).
 *
 * Splits each fixture's points into FPL scoring categories. Whatever the
 * stored total holds beyond those rules (official corrections, newer rules)
 * is reported as `other`, so the categories always add up to the total.
 */

export interface StatLine {
  gameweekId: number;
  fixtureId: number;
  minutes: number;
  goals: number;
  assists: number;
  cleanSheet: boolean;
  yellowCards: number;
  redCards: number;
  saves: number;
  goalsConceded: number;
  ownGoals: number;
  penaltiesSaved: number;
  penaltiesMissed: number;
  bonus: number;
  totalPoints: number;
}

export interface PointsBreakdown {
  appearance: number;
  goals: number;
  assists: number;
  cleanSheet: number;
  saves: number;
  penaltiesSaved: number;
  penaltiesMissed: number;
  goalsConceded: number;
  yellowCards: number;
  redCards: number;
  ownGoals: number;
  bonus: number;
  other: number;
}

const GOAL_POINTS: Record<string, number> = { GKP: 10, DEF: 6, MID: 5, FWD: 4 };
const CLEAN_SHEET_POINTS: Record<string, number> = { GKP: 4, DEF: 4, MID: 1, FWD: 0 };

export function fixtureBreakdown(stat: StatLine, position: string): PointsBreakdown {
  const defensive = position === "GKP" || position === "DEF";
  const points: PointsBreakdown = {
    appearance: stat.minutes >= 60 ? 2 : stat.minutes > 0 ? 1 : 0,
    goals: stat.goals * (GOAL_POINTS[position] ?? 0),
    assists: stat.assists * 3,
    cleanSheet: stat.cleanSheet && stat.minutes >= 60 ? (CLEAN_SHEET_POINTS[position] ?? 0) : 0,
    saves: position === "GKP" ? Math.floor(stat.saves / 3) : 0,
    penaltiesSaved: stat.penaltiesSaved * 5,
    penaltiesMissed: 0 - stat.penaltiesMissed * 2,
    goalsConceded: defensive ? 0 - Math.floor(stat.goalsConceded / 2) : 0,
    yellowCards: 0 - stat.yellowCards,
    redCards: 0 - stat.redCards * 3,
    ownGoals: 0 - stat.ownGoals * 2,
    bonus: stat.bonus,
    other: 0,
  };
  const explained = Object.values(points).reduce((sum, value) => sum + value, 0);
  points.other = stat.totalPoints - explained;
  return points;
}

/** One entry per gameweek, oldest first. A double gameweek sums both fixtures. */
export function gameweekBreakdown(stats: StatLine[], position: string) {
  const byGameweek = new Map<number, StatLine[]>();
  for (const stat of stats) {
    byGameweek.set(stat.gameweekId, [...(byGameweek.get(stat.gameweekId) ?? []), stat]);
  }

  return [...byGameweek.entries()]
    .sort(([a], [b]) => a - b)
    .map(([gameweekId, lines]) => {
      const fixtures = lines.map((line) => ({
        fixtureId: line.fixtureId,
        minutes: line.minutes,
        totalPoints: line.totalPoints,
        breakdown: fixtureBreakdown(line, position),
      }));
      const breakdown = fixtures.reduce(
        (sum, fixture) => {
          for (const key of Object.keys(sum) as (keyof PointsBreakdown)[]) {
            sum[key] += fixture.breakdown[key];
          }
          return sum;
        },
        { ...fixtureBreakdown(EMPTY, position) }
      );
      return {
        gameweekId,
        minutes: lines.reduce((sum, line) => sum + line.minutes, 0),
        totalPoints: lines.reduce((sum, line) => sum + line.totalPoints, 0),
        breakdown,
        fixtures,
      };
    });
}

const EMPTY: StatLine = {
  gameweekId: 0,
  fixtureId: 0,
  minutes: 0,
  goals: 0,
  assists: 0,
  cleanSheet: false,
  yellowCards: 0,
  redCards: 0,
  saves: 0,
  goalsConceded: 0,
  ownGoals: 0,
  penaltiesSaved: 0,
  penaltiesMissed: 0,
  bonus: 0,
  totalPoints: 0,
};
