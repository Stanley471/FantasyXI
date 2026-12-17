/** Trophy cabinet derived from a manager's finished-league record (#585). */
export interface Finish {
  leagueId: string;
  leagueName: string;
  season: string;
  rank: number;
  participants: number;
  points: number;
}

export type Medal = "gold" | "silver" | "bronze";

export interface Trophy extends Finish {
  medal: Medal;
}

export interface Badge {
  id: string;
  label: string;
  description: string;
}

const MEDALS: Record<number, Medal> = { 1: "gold", 2: "silver", 3: "bronze" };

/** Podium finishes only count in leagues with more than three managers */
export function trophiesFrom(finishes: Finish[]): Trophy[] {
  return finishes
    .filter((f) => MEDALS[f.rank] && f.participants > 3)
    .map((f) => ({ ...f, medal: MEDALS[f.rank] }))
    .sort((a, b) => a.rank - b.rank || b.season.localeCompare(a.season));
}

export function badgesFrom(finishes: Finish[]): Badge[] {
  const trophies = trophiesFrom(finishes);
  const titles = trophies.filter((t) => t.medal === "gold").length;
  const seasons = new Set(finishes.map((f) => f.season)).size;
  const badges: Array<Badge & { earned: boolean }> = [
    { id: "first-title", label: "League Champion", description: "Won a league", earned: titles >= 1 },
    { id: "dynasty", label: "Dynasty", description: "Won 3 or more leagues", earned: titles >= 3 },
    { id: "podium-regular", label: "Podium Regular", description: "5 or more podium finishes", earned: trophies.length >= 5 },
    { id: "veteran", label: "Veteran", description: "Played in 3 or more seasons", earned: seasons >= 3 },
  ];
  return badges.filter((b) => b.earned).map((b) => ({ id: b.id, label: b.label, description: b.description }));
}
