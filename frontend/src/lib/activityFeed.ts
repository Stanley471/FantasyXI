export type ActivityFilter = "all" | "transfer" | "chip";

export interface Activity {
  id: string;
  type: "transfer" | "chip";
  at: string;
  gameweek: string;
  userId: string;
  username: string;
  squadName: string;
  playerIn?: string;
  playerOut?: string;
  pointsCost?: number;
  chip?: string;
}

export function describeActivity(a: Activity): string {
  if (a.type === "chip") {
    return `played ${(a.chip ?? "a chip").replace(/_/g, " ").toLowerCase()}`;
  }
  const cost = a.pointsCost ? ` (-${a.pointsCost} pts)` : "";
  return `brought in ${a.playerIn} for ${a.playerOut}${cost}`;
}

/** Combines pages and live refreshes without duplicates, newest first */
export function mergeActivity(current: Activity[], incoming: Activity[]): Activity[] {
  const byId = new Map([...current, ...incoming].map((a) => [a.id, a]));
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at));
}
