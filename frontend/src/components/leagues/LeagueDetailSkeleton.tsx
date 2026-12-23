import React from "react";
import { StandingsLoading } from "./StandingsLoading";

/** Skeleton loading state for the League Details and Standings page. */
export function LeagueDetailSkeleton() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading league details…">
      {/* Header skeleton */}
      <div className="bg-pitch-surface border border-pitch-border rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="h-6 bg-slate-800 rounded w-56" />
            <div className="h-3.5 bg-slate-800/70 rounded w-36" />
          </div>
          <div className="flex items-center gap-3">
            <div className="h-7 bg-slate-800 rounded-full w-20" />
            <div className="h-9 bg-slate-800 rounded-lg w-28" />
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-800/60">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="space-y-1.5">
              <div className="h-2.5 bg-slate-800/60 rounded w-16" />
              <div className="h-5 bg-slate-800 rounded w-24" />
            </div>
          ))}
        </div>
      </div>

      {/* Standings table skeleton */}
      <div className="bg-pitch-surface border border-pitch-border rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="h-5 bg-slate-800 rounded w-32" />
          <div className="h-8 bg-slate-800 rounded-lg w-24" />
        </div>
        <StandingsLoading />
      </div>
    </div>
  );
}
