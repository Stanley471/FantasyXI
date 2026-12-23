
"use client";

import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { LeagueStandingsEntry, MembershipStatus } from "@/types";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { StandingsSearchBar } from "@/components/leagues/StandingsSearchBar";
import { filterStandings } from "@/lib/standingsFilter";
import {
  IconCheck,
  IconAlertCircle,
  IconChevronUp,
  IconChevronDown,
  IconUsers,
  IconInfo,
  IconSearch,
} from "@/components/ui/Icons";

const TIE_BREAK_LABELS: Record<NonNullable<LeagueStandingsEntry["tieBreak"]>, string> = {
  transfers: "Fewer transfers made",
  goalsScored: "More goals scored by squad",
  goalsConceded: "Fewer goals conceded",
};

export interface StandingsTableProps {
  standings: LeagueStandingsEntry[];
  entryFee?: number;
  prizePool?: number;
  currentUserId?: string;
  /** Live points in the current gameweek by userId (shows the Live GW column) */
  livePoints?: Record<string, number>;
  /** Positions moved since the previous live update by userId (positive = up) */
  rankChanges?: Record<string, number>;
  /** Makes rows clickable, e.g. to open a manager's live squad */
  onSelectEntry?: (userId: string) => void;
  /** Shows the manager/team search bar above the table (defaults to true) */
  showSearchBar?: boolean;
  /** Optional controlled search query */
  searchQuery?: string;
  /** Optional controlled search query setter */
  onSearchQueryChange?: (query: string) => void;
}

type SortKey = "rank" | "gameweek" | "totalPoints";
type SortDirection = "asc" | "desc";

interface SortConfig {
  key: SortKey;
  direction: SortDirection;
}

/**
 * Displays league standings with sortable Rank, Best GW and Total Points columns.
 */
export const StandingsTable: React.FC<StandingsTableProps> = ({
  standings,
  entryFee = 0,
  prizePool = 0,
  currentUserId,
  livePoints,
  rankChanges = {},
  onSelectEntry,
  showSearchBar = true,
  searchQuery,
  onSearchQueryChange,
}) => {
  const [sortConfig, setSortConfig] = useState<SortConfig | null>(null);
  const [internalSearchQuery, setInternalSearchQuery] = useState<string>("");

  const activeSearchQuery = searchQuery !== undefined ? searchQuery : internalSearchQuery;
  const handleSearchQueryChange = (nextQuery: string) => {
    if (onSearchQueryChange) {
      onSearchQueryChange(nextQuery);
    } else {
      setInternalSearchQuery(nextQuery);
    }
  };

  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const lastTops = useRef(new Map<string, number>());

  const filteredStandings = useMemo(
    () => filterStandings(standings, activeSearchQuery),
    [standings, activeSearchQuery]
  );

  // Sort the displayed standings without changing the original rank calculations.
  const sortedStandings = useMemo(() => {
    if (!sortConfig) return filteredStandings;

    return [...filteredStandings].sort((a, b) => {
      let valueA: number;
      let valueB: number;

      switch (sortConfig.key) {
        case "rank":
          valueA = a.rank;
          valueB = b.rank;
          break;

        case "gameweek":
          valueA = a.bestGameweekPoints ?? 0;
          valueB = b.bestGameweekPoints ?? 0;
          break;

        case "totalPoints":
          valueA = a.totalPoints;
          valueB = b.totalPoints;
          break;

        default:
          return 0;
      }

      return sortConfig.direction === "asc"
        ? valueA - valueB
        : valueB - valueA;
    });
  }, [filteredStandings, sortConfig]);

  const order = sortedStandings.map((s) => s.userId).join(",");

  // FLIP animation: slide rows from their previous position when the ranking changes.
  useLayoutEffect(() => {
    const nextTops = new Map<string, number>();

    rowRefs.current.forEach((row, userId) => {
      const top = row.offsetTop;
      nextTops.set(userId, top);

      const previousTop = lastTops.current.get(userId);

      if (previousTop !== undefined && previousTop !== top) {
        row.animate(
          [
            { transform: `translateY(${previousTop - top}px)` },
            { transform: "translateY(0)" },
          ],
          {
            duration: 600,
            easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
          }
        );
      }
    });

    lastTops.current = nextTops;
  }, [order]);

  const handleSort = (key: SortKey) => {
    setSortConfig((current) => {
      if (current?.key === key) {
        return {
          key,
          direction: current.direction === "asc" ? "desc" : "asc",
        };
      }

      return { key, direction: "asc" };
    });
  };

  const getAriaSort = (key: SortKey): "ascending" | "descending" | "none" => {
    if (sortConfig?.key !== key) return "none";

    return sortConfig.direction === "asc" ? "ascending" : "descending";
  };

  const SortIndicator: React.FC<{ direction: SortDirection | null }> = ({
    direction,
  }) => (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className="w-3.5 h-3.5 shrink-0"
    >
      <path
        d="M4 6L8 2L12 6"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={
          direction === "asc"
            ? "text-emerald-400"
            : direction === null
              ? "text-slate-500"
              : "text-slate-700"
        }
      />
      <path
        d="M4 10L8 14L12 10"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={
          direction === "desc"
            ? "text-emerald-400"
            : direction === null
              ? "text-slate-500"
              : "text-slate-700"
        }
      />
    </svg>
  );

  const getSortDirection = (key: SortKey): SortDirection | null => {
    return sortConfig?.key === key ? sortConfig.direction : null;
  };

  const SortableHeader: React.FC<{
    label: string;
    sortKey: SortKey;
    className?: string;
  }> = ({ label, sortKey, className = "" }) => (
    <th
      scope="col"
      aria-sort={getAriaSort(sortKey)}
      className={`py-3 px-3 ${className}`}
    >
      <button
        type="button"
        onClick={() => handleSort(sortKey)}
        className="inline-flex items-center gap-1.5 uppercase font-semibold hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-sm"
        aria-label={`Sort by ${label}. ${
          sortConfig?.key === sortKey
            ? `Currently sorted ${sortConfig.direction === "asc" ? "ascending" : "descending"}`
            : "Currently unsorted"
        }`}
      >
        <span>{label}</span>
        <SortIndicator direction={getSortDirection(sortKey)} />
      </button>
    </th>
  );

  if (standings.length === 0) {
    return (
      <EmptyState
        icon={<IconUsers className="w-6 h-6" />}
        title="No teams have joined this league yet"
        description="Be the first to enter your squad and start competing for the prize pool!"
      />
    );
  }

  // Calculate projected prizes for top 3.
  const firstPrize = Math.round(prizePool * 0.6 * 100) / 100;
  const secondPrize = Math.round(prizePool * 0.3 * 100) / 100;
  const thirdPrize = Math.round(prizePool * 0.1 * 100) / 100;

  const getRankBadge = (rank: number) => {
    switch (rank) {
      case 1:
        return (
          <span className="w-6 h-6 rounded-full bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center font-mono shadow-md shadow-amber-950/40">
            1
          </span>
        );
      case 2:
        return (
          <span className="w-6 h-6 rounded-full bg-slate-300 text-slate-950 font-black text-xs flex items-center justify-center font-mono shadow-md shadow-slate-950/40">
            2
          </span>
        );
      case 3:
        return (
          <span className="w-6 h-6 rounded-full bg-amber-700 text-amber-100 font-black text-xs flex items-center justify-center font-mono shadow-md">
            3
          </span>
        );
      default:
        return (
          <span className="w-6 h-6 rounded font-bold text-slate-400 text-xs flex items-center justify-center font-mono">
            {rank}
          </span>
        );
    }
  };

  const getProjectedPrize = (rank: number) => {
    if (prizePool <= 0) return null;
    if (rank === 1) return `$${firstPrize.toFixed(2)}`;
    if (rank === 2) return `$${secondPrize.toFixed(2)}`;
    if (rank === 3) return `$${thirdPrize.toFixed(2)}`;
    return null;
  };

  return (
    <div className="w-full md:overflow-x-auto">
      {showSearchBar && (
        <StandingsSearchBar
          value={activeSearchQuery}
          onChange={handleSearchQueryChange}
          totalCount={standings.length}
          filteredCount={sortedStandings.length}
        />
      )}

      {sortedStandings.length === 0 ? (
        <div
          data-testid="standings-no-matches"
          className="rounded-xl border border-pitch-border bg-slate-950/40 py-10 px-4 text-center space-y-3"
        >
          <div className="w-10 h-10 rounded-full bg-slate-900 border border-slate-800 text-slate-400 flex items-center justify-center mx-auto">
            <IconSearch className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-bold text-white">No matching managers or teams</p>
            <p className="text-xs text-slate-400">
              No standings entries matched &ldquo;{activeSearchQuery.trim()}&rdquo;.
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleSearchQueryChange("")}
            data-testid="standings-reset-search"
            className="inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-emerald-400 hover:bg-slate-700 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 transition-colors cursor-pointer"
          >
            Clear search
          </button>
        </div>
      ) : (
      <>
      <table className="hidden md:table w-full text-left border-collapse text-xs">
        <thead>
          <tr className="border-b border-pitch-border text-slate-400 uppercase font-semibold text-[11px] bg-slate-950/50">
            <SortableHeader
              label="Rank"
              sortKey="rank"
              className="w-12 text-center"
            />

            <th scope="col" className="py-3 px-3">
              Manager &amp; Squad
            </th>

            <th scope="col" className="py-3 px-3">
              Escrow Status
            </th>

            <SortableHeader
              label="Best GW"
              sortKey="gameweek"
              className="text-center"
            />

            {livePoints && (
              <th scope="col" className="py-3 px-3 text-right">
                Live GW
              </th>
            )}

            <SortableHeader
              label="Total Pts"
              sortKey="totalPoints"
              className="text-right"
            />

            {prizePool > 0 && (
              <th scope="col" className="py-3 px-3 text-right">
                Projected USDC
              </th>
            )}
          </tr>
        </thead>

        <tbody className="divide-y divide-slate-800/60 font-medium">
          {sortedStandings.map((entry) => {
            const isMe = currentUserId && entry.userId === currentUserId;
            const prize = getProjectedPrize(entry.rank);
            const change = rankChanges[entry.userId] ?? 0;

            return (
              <tr
                key={entry.userId}
                ref={(row) => {
                  if (row) rowRefs.current.set(entry.userId, row);
                  else rowRefs.current.delete(entry.userId);
                }}
                onClick={
                  onSelectEntry
                    ? () => onSelectEntry(entry.userId)
                    : undefined
                }
                onKeyDown={
                  onSelectEntry
                    ? (e) => e.key === "Enter" && onSelectEntry(entry.userId)
                    : undefined
                }
                tabIndex={onSelectEntry ? 0 : undefined}
                className={`transition-colors ${
                  onSelectEntry ? "cursor-pointer" : ""
                } ${
                  isMe
                    ? "bg-emerald-500/10 hover:bg-emerald-500/15"
                    : "hover:bg-slate-900/40"
                }`}
              >
                {/* Rank */}
                <td className="py-3 px-3 text-center">
                  <div className="flex items-center justify-center gap-1">
                    {getRankBadge(entry.rank)}

                    {change !== 0 && (
                      <span
                        className={`flex items-center text-[10px] font-bold font-mono ${
                          change > 0 ? "text-emerald-400" : "text-rose-400"
                        }`}
                        title={`${change > 0 ? "Up" : "Down"} ${Math.abs(change)}`}
                      >
                        {change > 0 ? (
                          <IconChevronUp className="w-3 h-3" />
                        ) : (
                          <IconChevronDown className="w-3 h-3" />
                        )}
                        {Math.abs(change)}
                      </span>
                    )}
                  </div>
                </td>

                {/* Manager & Squad */}
                <td className="py-3 px-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-bold text-sm ${
                        isMe ? "text-emerald-400" : "text-white"
                      }`}
                    >
                      {entry.squadName || "Fantasy Squad"}
                    </span>

                    {isMe && (
                      <span className="text-[10px] uppercase font-bold tracking-wide text-emerald-400/80">
                        You
                      </span>
                    )}
                    {entry.tieBreak && (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-amber-400"
                        title={`Tied on points — resolved by: ${TIE_BREAK_LABELS[entry.tieBreak]}`}
                      >
                        <IconInfo className="w-3 h-3" />
                        Tie-break
                      </span>
                    )}
                  </div>

                  <div className="text-[11px] text-slate-400 font-sans">
                    Manager:{" "}
                    <span className="font-semibold text-slate-300">
                      <a href={`/managers/${encodeURIComponent(entry.userId)}`} className="hover:underline">
                        @{entry.username}
                      </a>
                    </span>
                  </div>
                </td>

                {/* Escrow Status */}
                <td className="py-3 px-3">
                  {entryFee === 0 ? (
                    <span className="text-xs text-slate-500">
                      Free league
                    </span>
                  ) : entry.membershipStatus === MembershipStatus.ACTIVE ? (
                    <Badge variant="success" className="gap-1">
                      <IconCheck className="w-3 h-3" />
                      <span>Confirmed</span>
                    </Badge>
                  ) : (
                    <Badge variant="warning" className="gap-1">
                      <IconAlertCircle className="w-3 h-3" />
                      <span>Pending Fee</span>
                    </Badge>
                  )}
                </td>

                {/* Best GW */}
                <td className="py-3 px-3 text-center font-mono text-slate-300">
                  {entry.bestGameweekPoints ?? "—"} pts
                </td>

                {/* Live Gameweek Points */}
                {livePoints && (
                  <td className="py-3 px-3 text-right font-mono font-bold text-emerald-400 tabular-nums">
                    {livePoints[entry.userId] ?? 0}
                  </td>
                )}

                {/* Total Points */}
                <td className="py-3 px-3 text-right">
                  <span className="font-mono font-black text-sm text-white">
                    {entry.totalPoints}
                  </span>
                  <span className="text-[10px] text-slate-500 ml-1">
                    pts
                  </span>
                </td>

                {/* Projected Prize */}
                {prizePool > 0 && (
                  <td className="py-3 px-3 text-right">
                    {prize ? (
                      <span className="font-mono font-black text-amber-400 text-sm">
                        {prize}
                      </span>
                    ) : (
                      <span className="text-slate-600 font-mono">—</span>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Mobile: one card per manager, same fields as a table row (#703). */}
      <ul className="md:hidden space-y-2" aria-label="League standings">
        {sortedStandings.map((entry) => {
          const isMe = currentUserId && entry.userId === currentUserId;
          const prize = getProjectedPrize(entry.rank);
          const change = rankChanges[entry.userId] ?? 0;
          const escrow =
            entryFee === 0
              ? "Free league"
              : entry.membershipStatus === MembershipStatus.ACTIVE
                ? "Confirmed"
                : "Pending Fee";

          return (
            <li
              key={entry.userId}
              data-testid="standings-card"
              onClick={onSelectEntry ? () => onSelectEntry(entry.userId) : undefined}
              onKeyDown={
                onSelectEntry
                  ? (e) => e.key === "Enter" && onSelectEntry(entry.userId)
                  : undefined
              }
              tabIndex={onSelectEntry ? 0 : undefined}
              className={`rounded-xl border border-pitch-border bg-slate-950/40 p-3 ${
                onSelectEntry ? "cursor-pointer" : ""
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  {getRankBadge(entry.rank)}
                  <div className="min-w-0">
                    <p
                      className={`font-bold text-sm truncate ${
                        isMe ? "text-emerald-400" : "text-white"
                      }`}
                    >
                      {entry.squadName || "Fantasy Squad"}
                      {isMe && (
                        <span className="ml-2 text-[10px] uppercase font-bold tracking-wide text-emerald-400/80">
                          You
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-400">@{entry.username}</p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono font-black text-sm text-white">
                    {entry.totalPoints}
                    <span className="text-[10px] text-slate-500 ml-1">pts</span>
                  </p>
                  {change !== 0 && (
                    <p
                      className={`text-[10px] font-bold font-mono ${
                        change > 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {change > 0 ? "▲" : "▼"} {Math.abs(change)}
                    </p>
                  )}
                </div>
              </div>

              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                <dt className="text-slate-500">Escrow</dt>
                <dd className="text-slate-300">{escrow}</dd>
                <dt className="text-slate-500">Best GW</dt>
                <dd className="font-mono text-slate-300">
                  {entry.bestGameweekPoints ?? "—"} pts
                </dd>
                {livePoints && (
                  <>
                    <dt className="text-slate-500">Live GW</dt>
                    <dd className="font-mono font-bold text-emerald-400">
                      {livePoints[entry.userId] ?? 0}
                    </dd>
                  </>
                )}
                {prizePool > 0 && (
                  <>
                    <dt className="text-slate-500">Projected USDC</dt>
                    <dd className="font-mono font-black text-amber-400">{prize ?? "—"}</dd>
                  </>
                )}
              </dl>
            </li>
          );
        })}
      </ul>
      </>
      )}
    </div>
  );
};

// ─── Async RSC wrapper — fetches standings on the server ──────────────────────

interface StandingsRscProps {
  leagueId: string;
  entryFee?: number;
  prizePool?: number;
}

/**
 * StandingsTableRSC — async Server Component.
 *
 * Fetches league standings server-side so they stream in via React Suspense
 * without blocking the initial page render.
 * Wrapped in <Suspense fallback={<StandingsLoading />}> by the page.
 */
export async function StandingsTableRSC({
  leagueId,
  entryFee = 0,
  prizePool = 0,
}: StandingsRscProps) {
  const apiBase =
    process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

  let standings: LeagueStandingsEntry[] = [];

  try {
    const res = await fetch(
      `${apiBase}/api/v1/leagues/${leagueId}/standings`,
      {
        next: { revalidate: 60 },
        cache: "no-store",
      }
    );

    if (res.ok) {
      const json = (await res.json()) as {
        success: boolean;
        data: LeagueStandingsEntry[] | { standings: LeagueStandingsEntry[] };
      };

      if (json?.data) {
        standings = Array.isArray(json.data)
          ? json.data
          : json.data.standings;
      }
    }
  } catch (err) {
    console.error("[StandingsTableRSC] Failed to fetch standings:", err);
  }

  return (
    <StandingsTable
      standings={standings}
      entryFee={entryFee}
      prizePool={prizePool}
    />
  );
}
