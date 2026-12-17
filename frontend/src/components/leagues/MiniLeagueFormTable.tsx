"use client";

import React, { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { buildSparklinePath, computeSparklineCoordinates } from "@/lib/sparkline";
import type {
  LeagueFormTableEntry,
  LeagueFormTableResponse,
  LeagueFormTableWindow,
} from "@/types";
import {
  IconAlertCircle,
  IconChevronDown,
  IconChevronUp,
  IconRefresh,
  IconTrendingUp,
} from "@/components/ui/Icons";

export interface MiniLeagueFormTableProps {
  leagueId: string;
  currentUserId?: string;
}

const WINDOW_OPTIONS: ReadonlyArray<LeagueFormTableWindow> = [3, 5, 10];
const SPARKLINE_WIDTH = 112;
const SPARKLINE_HEIGHT = 32;

function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function getTrendColor(points: number[]): string {
  if (points.length < 2) return "#94a3b8";
  const first = points[0];
  const last = points[points.length - 1];
  if (last > first) return "#34d399";
  if (last < first) return "#fb7185";
  return "#94a3b8";
}

function getRankTrendColor(ranks: number[]): string {
  if (ranks.length < 2) return "#94a3b8";
  const first = ranks[0];
  const last = ranks[ranks.length - 1];
  if (last < first) return "#34d399";
  if (last > first) return "#fb7185";
  return "#94a3b8";
}

const FormSparkline: React.FC<{ entry: LeagueFormTableEntry }> = ({ entry }) => {
  const gameweekScores = Array.isArray(entry.gameweekScores) ? entry.gameweekScores : [];
  const points = Array.isArray(entry.pointsHistory) && entry.pointsHistory.length > 0
    ? entry.pointsHistory
    : gameweekScores.map((score) => score.points);
  const values = points.length > 0 ? points : [0];
  const coordinates = computeSparklineCoordinates(values, SPARKLINE_WIDTH, SPARKLINE_HEIGHT);
  const path = buildSparklinePath(coordinates);
  const color = getTrendColor(values);
  const summary = gameweekScores
    .map((score) => `${score.gameweekName}: ${score.points} pts`)
    .join(", ");

  return (
    <svg
      viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
      className="h-8 w-28 overflow-visible"
      role="img"
      aria-label={`Recent form for ${entry.squadName}${summary ? `: ${summary}` : ""}`}
    >
      <title>{summary || "No recent gameweek scores"}</title>
      {path && (
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {coordinates.map((coordinate, index) => (
        <circle
          key={`${entry.userId}-${index}`}
          cx={coordinate.x}
          cy={coordinate.y}
          r={index === coordinates.length - 1 ? 2.8 : 2}
          fill="#0f172a"
          stroke={color}
          strokeWidth="1.5"
        />
      ))}
    </svg>
  );
};

const RankSparkline: React.FC<{ entry: LeagueFormTableEntry }> = ({ entry }) => {
  const gameweekScores = Array.isArray(entry.gameweekScores) ? entry.gameweekScores : [];
  const ranks = Array.isArray(entry.rankHistory)
    ? entry.rankHistory.filter((rank) => Number.isFinite(rank))
    : [];

  if (ranks.length === 0) {
    return (
      <span
        className="font-mono text-xs text-slate-600"
        title="Rank history is unavailable for this window"
      >
        —
      </span>
    );
  }

  const values = ranks.map((rank) => -rank);
  const coordinates = computeSparklineCoordinates(values, SPARKLINE_WIDTH, SPARKLINE_HEIGHT);
  const path = buildSparklinePath(coordinates);
  const color = getRankTrendColor(ranks);
  const summary = ranks
    .map((rank, index) => {
      const label = gameweekScores[index]?.gameweekName ?? `Gameweek ${index + 1}`;
      return `${label}: rank ${rank}`;
    })
    .join(", ");

  return (
    <svg
      viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
      className="h-8 w-28 overflow-visible"
      role="img"
      aria-label={`Form rank trend for ${entry.squadName}${summary ? `: ${summary}` : ""}`}
    >
      <title>{summary || "No rank history"}</title>
      {path && (
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {coordinates.map((coordinate, index) => (
        <circle
          key={`${entry.userId}-rank-${index}`}
          cx={coordinate.x}
          cy={coordinate.y}
          r={index === coordinates.length - 1 ? 2.8 : 2}
          fill="#0f172a"
          stroke={color}
          strokeWidth="1.5"
        />
      ))}
    </svg>
  );
};

const RankDelta: React.FC<{ entry: LeagueFormTableEntry }> = ({ entry }) => {
  if (entry.previousRank === null) {
    return (
      <span
        className="inline-flex h-5 min-w-8 items-center justify-center rounded-md bg-slate-800/80 px-1.5 text-[10px] font-bold text-slate-500"
        title="No previous completed gameweek to compare"
      >
        —
      </span>
    );
  }

  if (entry.rankDelta === 0) {
    return (
      <span
        className="inline-flex h-5 min-w-8 items-center justify-center rounded-md bg-slate-800/80 px-1.5 text-[10px] font-bold text-slate-400"
        aria-label="Form rank unchanged"
        title="Unchanged from the previous form table"
      >
        0
      </span>
    );
  }

  const movedUp = entry.rankDelta > 0;
  return (
    <span
      className={`inline-flex h-5 min-w-8 items-center justify-center gap-0.5 rounded-md px-1.5 text-[10px] font-bold ${
        movedUp
          ? "bg-emerald-500/10 text-emerald-400"
          : "bg-rose-500/10 text-rose-400"
      }`}
      aria-label={`${movedUp ? "Up" : "Down"} ${Math.abs(entry.rankDelta)} ${Math.abs(entry.rankDelta) === 1 ? "place" : "places"}`}
      title={`${movedUp ? "Up" : "Down"} ${Math.abs(entry.rankDelta)} from the previous form table`}
    >
      {movedUp ? (
        <IconChevronUp className="h-3 w-3" />
      ) : (
        <IconChevronDown className="h-3 w-3" />
      )}
      <span>{Math.abs(entry.rankDelta)}</span>
    </span>
  );
};

export const MiniLeagueFormTable: React.FC<MiniLeagueFormTableProps> = ({
  leagueId,
  currentUserId,
}) => {
  const [selectedWindow, setSelectedWindow] = useState<LeagueFormTableWindow>(5);
  const [data, setData] = useState<LeagueFormTableResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    setData(null);

    api
      .get<{ success: boolean; data: LeagueFormTableResponse }>(
        `/api/v1/leagues/${leagueId}/form-table?window=${selectedWindow}`
      )
      .then((response) => {
        if (!cancelled) {
          if (response?.data) setData(response.data);
          else setError("The form table response was empty.");
        }
      })
      .catch((requestError: unknown) => {
        if (cancelled) return;
        setError(
          requestError instanceof ApiError
            ? requestError.message || "Could not load the league form table."
            : "Could not connect to the form table service."
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [leagueId, selectedWindow, reloadVersion]);

  const latestGameweekName = data?.gameweeks.at(-1)?.name;
  const entries = data?.entries ?? [];

  return (
    <section
      className="rounded-xl border border-pitch-border bg-pitch-surface p-5 shadow-md"
      aria-labelledby="league-form-table-heading"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2
            id="league-form-table-heading"
            className="flex items-center gap-2 text-lg font-bold uppercase tracking-tight text-white"
          >
            <IconTrendingUp className="h-5 w-5 text-emerald-400" />
            <span>Form Table</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            {latestGameweekName
              ? `Rolling form through ${latestGameweekName}`
              : "Rolling form across completed gameweeks"}
          </p>
        </div>

        <div
          className="inline-flex w-fit rounded-lg border border-slate-700 bg-slate-950/70 p-1"
          role="group"
          aria-label="Form table gameweek window"
        >
          {WINDOW_OPTIONS.map((option) => {
            const active = selectedWindow === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => setSelectedWindow(option)}
                aria-pressed={active}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  active
                    ? "bg-emerald-500 text-slate-950"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                Last {option}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4">
        {isLoading ? (
          <div data-testid="form-table-loading" className="space-y-2" aria-label="Loading form table">
            {[0, 1, 2, 3].map((row) => (
              <div
                key={row}
                className="h-11 animate-pulse rounded-lg border border-slate-800 bg-slate-900/60"
              />
            ))}
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-col items-center gap-3 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-5 text-center"
          >
            <IconAlertCircle className="h-5 w-5 text-rose-400" />
            <p className="text-xs font-medium text-rose-200">{error}</p>
            <button
              type="button"
              onClick={() => setReloadVersion((version) => version + 1)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-[11px] font-bold text-rose-200 hover:bg-rose-500/20"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Try again
            </button>
          </div>
        ) : entries.length === 0 || (data?.gameweeks.length ?? 0) === 0 ? (
          <div
            data-testid="form-table-empty"
            className="rounded-lg border border-dashed border-slate-700 bg-slate-950/40 px-4 py-7 text-center"
          >
            <IconTrendingUp className="mx-auto h-6 w-6 text-slate-600" />
            <p className="mt-2 text-sm font-semibold text-slate-300">No completed gameweeks yet</p>
            <p className="mt-1 text-xs text-slate-500">
              The form table will appear after the league&apos;s first gameweek is settled.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <caption className="sr-only">
                Mini league form table for the last {selectedWindow} completed gameweeks
              </caption>
              <thead>
                <tr className="border-b border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <th scope="col" className="py-2.5 pr-3 text-center">Rank</th>
                  <th scope="col" className="px-3 py-2.5">Manager</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Form</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Avg</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Rank Trend</th>
                  <th scope="col" className="py-2.5 pl-3 text-right">Pts Trend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {entries.map((entry) => {
                  const isCurrentUser = Boolean(currentUserId && entry.userId === currentUserId);
                  return (
                    <tr
                      key={entry.userId}
                      className={
                        isCurrentUser
                          ? "bg-emerald-500/10"
                          : "transition-colors hover:bg-slate-900/40"
                      }
                    >
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <span className="w-5 text-center font-mono text-xs font-bold text-slate-200">
                            {entry.rank}
                          </span>
                          <RankDelta entry={entry} />
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-xs font-bold text-white">
                            {entry.username}
                          </span>
                          {isCurrentUser && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-emerald-400">
                              You
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-slate-500">{entry.squadName}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-sm font-black text-emerald-400">
                        {formatPoints(entry.formPoints)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-300">
                        {formatPoints(entry.averagePoints)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end">
                          <RankSparkline entry={entry} />
                        </div>
                      </td>
                      <td className="py-2.5 pl-3">
                        <div className="flex items-center justify-end">
                          <FormSparkline entry={entry} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};

export default MiniLeagueFormTable;
