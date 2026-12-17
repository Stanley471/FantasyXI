/** Client helpers for the snake draft room (#599). The server is authoritative. */
export interface DraftPlayer {
  id: number;
  displayName: string;
  position: string;
  price: number;
  totalPoints: number;
}

export interface DraftState {
  status: "LOBBY" | "IN_PROGRESS" | "PAUSED" | "COMPLETED" | "CANCELLED";
  participants: string[];
  remainingSeconds: number;
  currentTurn: { squadId: string; round: number; pickNumber: number } | null;
  picks: Array<{ managerId: string; playerId: number; pickNumber: number }>;
  players: DraftPlayer[];
  queue: number[];
}

export function draftSocketUrl(apiBaseUrl: string, leagueId: string): string {
  const url = new URL(`/api/v1/leagues/${encodeURIComponent(leagueId)}/draft/ws`, apiBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function availablePlayers(state: DraftState, search: string, limit = 25): DraftPlayer[] {
  const taken = new Set(state.picks.map((p) => p.playerId));
  const term = search.trim().toLowerCase();
  return state.players
    .filter((p) => !taken.has(p.id) && p.displayName.toLowerCase().includes(term))
    .slice(0, limit);
}

export function toggleQueue(queue: number[], playerId: number): number[] {
  return queue.includes(playerId) ? queue.filter((id) => id !== playerId) : [...queue, playerId].slice(0, 50);
}
