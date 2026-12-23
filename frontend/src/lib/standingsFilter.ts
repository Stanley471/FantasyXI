import type { LeagueStandingsEntry } from "@/types";

export const MAX_STANDINGS_SEARCH_LENGTH = 100;

/**
 * Normalizes a standings search query by trimming, clamping length,
 * collapsing internal whitespace, and lowercasing.
 */
export function normalizeStandingsQuery(rawQuery: string): string {
  return rawQuery
    .slice(0, MAX_STANDINGS_SEARCH_LENGTH)
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Filters league standings entries by manager username (with or without
 * leading `@`) or squad/team name using safe, case-insensitive substring
 * matching. Preserves original ranking order and never mutates the input.
 */
export function filterStandings<
  T extends Pick<LeagueStandingsEntry, "username" | "squadName">
>(standings: readonly T[], rawQuery: string): T[] {
  const normalized = normalizeStandingsQuery(rawQuery);
  if (!normalized) {
    return [...standings];
  }

  const handleQuery = normalized.startsWith("@")
    ? normalized.slice(1).trim()
    : normalized;

  if (!handleQuery) {
    return [...standings];
  }

  const terms = handleQuery.split(" ").filter(Boolean);

  return standings.filter((entry) => {
    const username = (entry.username ?? "").toLowerCase();
    const squadName = (entry.squadName ?? "").toLowerCase();
    const handle = username ? `@${username}` : "";

    // Fast path: direct match on manager handle, username, or team name
    if (
      username.includes(handleQuery) ||
      handle.includes(normalized) ||
      squadName.includes(normalized) ||
      squadName.includes(handleQuery)
    ) {
      return true;
    }

    // Multi-word query: every token must match either manager or team name
    if (terms.length > 1) {
      const combined = `${username} ${handle} ${squadName}`;
      return terms.every((term) => combined.includes(term));
    }

    return false;
  });
}
