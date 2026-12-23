export const MIN_PRIVATE_SQUAD_BUDGET = 1;
export const MAX_PRIVATE_SQUAD_BUDGET = 500;
export const MIN_PRIVATE_PLAYERS_PER_CLUB = 1;
export const MAX_PRIVATE_PLAYERS_PER_CLUB = 15;

export interface LeagueOverrideSettings {
  squadBudget?: number | string | { toNumber?: () => number } | null;
  maxPlayersPerClub?: number | null;
}

export interface LeagueOverridePlayer {
  teamId: number;
  teamName?: string | null;
  price: number | string | { toNumber?: () => number };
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

export function hasLeagueSquadOverrides(settings: LeagueOverrideSettings): boolean {
  return settings.squadBudget !== undefined && settings.squadBudget !== null ||
    settings.maxPlayersPerClub !== undefined && settings.maxPlayersPerClub !== null;
}

export function validatePrivateLeagueOverrideSettings(input: {
  squadBudget?: unknown;
  maxPlayersPerClub?: unknown;
}): string[] {
  const errors: string[] = [];

  if (input.squadBudget !== undefined) {
    const budget = toFiniteNumber(input.squadBudget);
    if (
      budget === null ||
      budget < MIN_PRIVATE_SQUAD_BUDGET ||
      budget > MAX_PRIVATE_SQUAD_BUDGET ||
      Math.abs(Math.round(budget * 10) - budget * 10) > 1e-9
    ) {
      errors.push(
        `squadBudget must be between ${MIN_PRIVATE_SQUAD_BUDGET} and ${MAX_PRIVATE_SQUAD_BUDGET} in 0.1 increments`
      );
    }
  }

  if (input.maxPlayersPerClub !== undefined) {
    const maxPlayers = Number(input.maxPlayersPerClub);
    if (
      !Number.isInteger(maxPlayers) ||
      maxPlayers < MIN_PRIVATE_PLAYERS_PER_CLUB ||
      maxPlayers > MAX_PRIVATE_PLAYERS_PER_CLUB
    ) {
      errors.push(
        `maxPlayersPerClub must be an integer between ${MIN_PRIVATE_PLAYERS_PER_CLUB} and ${MAX_PRIVATE_PLAYERS_PER_CLUB}`
      );
    }
  }

  return errors;
}

export function findLeagueSquadOverrideViolation(
  settings: LeagueOverrideSettings,
  players: LeagueOverridePlayer[]
): string | null {
  const budget = toFiniteNumber(settings.squadBudget);
  if (budget !== null) {
    const totalCost = Math.round(
      players.reduce((sum, player) => sum + (toFiniteNumber(player.price) ?? 0), 0) * 10
    ) / 10;
    if (totalCost > budget + 0.0001) {
      return `Squad cost £${totalCost.toFixed(1)}m exceeds the private league budget of £${budget.toFixed(1)}m`;
    }
  }

  const maxPlayers = settings.maxPlayersPerClub;
  if (typeof maxPlayers === "number" && Number.isInteger(maxPlayers) && maxPlayers > 0) {
    const clubCounts = new Map<number, { count: number; name?: string | null }>();
    for (const player of players) {
      const current = clubCounts.get(player.teamId) ?? { count: 0, name: player.teamName };
      current.count += 1;
      if (!current.name && player.teamName) current.name = player.teamName;
      clubCounts.set(player.teamId, current);
    }
    for (const [teamId, club] of clubCounts.entries()) {
      if (club.count > maxPlayers) {
        const clubLabel = club.name ? `${club.name} (team ID ${teamId})` : `team ID ${teamId}`;
        return `Squad has ${club.count} players from ${clubLabel}; the private league maximum is ${maxPlayers} per club`;
      }
    }
  }

  return null;
}
