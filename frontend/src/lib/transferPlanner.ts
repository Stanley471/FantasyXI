/** Sandbox maths for the multi-gameweek transfer planner (#597). Nothing here is persisted. */
import type { Fixture, Gameweek, Player, Team } from "@/types";

export const HORIZON = 5;

export interface Opponent {
  label: string;
  /** 1 (easiest) to 5 (hardest) */
  difficulty: number;
}

/** The next `HORIZON` unfinished gameweeks, in order */
export function upcomingGameweeks(gameweeks: Gameweek[]): Gameweek[] {
  return gameweeks
    .filter((g) => !g.isFinished)
    .sort((a, b) => a.fplId - b.fplId)
    .slice(0, HORIZON);
}

export function difficultyOf(opponent: Team | undefined, opponentAtHome: boolean): number {
  const strength = opponent?.strength;
  if (!strength) return 3;
  return Math.min(5, Math.max(1, strength + (opponentAtHome ? 1 : 0)));
}

/** A team's fixtures in one gameweek: empty for a blank, two entries for a double */
export function opponentsFor(teamId: number, fixtures: Fixture[]): Opponent[] {
  return fixtures
    .filter((f) => f.homeTeamId === teamId || f.awayTeamId === teamId)
    .map((f) => {
      const home = f.homeTeamId === teamId;
      const opponent = home ? f.awayTeam : f.homeTeam;
      return {
        label: `${opponent?.shortName ?? "TBC"} (${home ? "H" : "A"})`,
        difficulty: difficultyOf(opponent, !home),
      };
    });
}

export interface Transfer {
  gameweekId: number;
  out: number;
  in: Player;
}

/** The squad as it would stand in `gameweekId`; `order` lists gameweek ids chronologically */
export function squadAt(squad: Player[], transfers: Transfer[], order: number[], gameweekId: number): Player[] {
  const limit = order.indexOf(gameweekId);
  return order.slice(0, limit + 1).reduce(
    (current, id) =>
      transfers
        .filter((t) => t.gameweekId === id)
        .reduce((s, t) => s.map((p) => (p.id === t.out ? t.in : p)), current),
    squad
  );
}

/** Why a transfer is not allowed, or null when it is */
export function transferError(squad: Player[], out: Player, incoming: Player, bank: number): string | null {
  if (!squad.some((p) => p.id === out.id)) return "That player is not in your squad for this gameweek";
  if (squad.some((p) => p.id === incoming.id)) return "That player is already in your squad";
  if (out.position !== incoming.position) return "Replacements must play the same position";
  if (squad.filter((p) => p.id !== out.id && p.teamId === incoming.teamId).length >= 3) {
    return "Maximum 3 players from one club";
  }
  if (Number(incoming.price) - Number(out.price) > bank + 1e-9) return "Not enough money in the bank";
  return null;
}
