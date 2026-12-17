"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { TeamRatingCategory, TeamRatingResult } from "@/types";
import { AlertCircleIcon, CloseIcon, RefreshIcon } from "@/components/ui/Icons";
import { Button } from "@/components/ui/Button";

export interface RateMyTeamModalProps {
  isOpen: boolean;
  squadId: string | null;
  gameweekId?: number | null;
  onClose: () => void;
}

function scoreTone(score: number): string {
  if (score >= 78) return "text-emerald-700 bg-emerald-50 border-emerald-200";
  if (score >= 58) return "text-amber-700 bg-amber-50 border-amber-200";
  return "text-rose-700 bg-rose-50 border-rose-200";
}

function barTone(score: number): string {
  if (score >= 78) return "bg-emerald-500";
  if (score >= 58) return "bg-amber-400";
  return "bg-rose-500";
}

function gradeTone(grade: TeamRatingResult["grade"]): string {
  if (grade.startsWith("A")) return "text-emerald-700";
  if (grade.startsWith("B")) return "text-lime-700";
  if (grade.startsWith("C")) return "text-amber-700";
  return "text-rose-700";
}

/**
 * Rate My Team modal (issue #604). Fetches the squad rating and presents the
 * overall grade, category breakdown, strengths, weaknesses and next actions.
 */
export const RateMyTeamModal: React.FC<RateMyTeamModalProps> = ({
  isOpen,
  squadId,
  gameweekId,
  onClose,
}) => {
  const [rating, setRating] = useState<TeamRatingResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !squadId) return;
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    const params = new URLSearchParams();
    if (gameweekId !== null && gameweekId !== undefined) {
      params.set("gameweekId", String(gameweekId));
    }
    const query = params.toString() ? `?${params.toString()}` : "";

    api
      .get<{ success: boolean; data: TeamRatingResult }>(
        `/api/v1/squads/${encodeURIComponent(squadId)}/rating${query}`
      )
      .then((response) => {
        if (!cancelled) setRating(response.data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Unable to rate this squad right now."
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, squadId, gameweekId, refreshKey]);

  const categories = useMemo<TeamRatingCategory[]>(() => {
    if (!rating) return [];
    return Object.values(rating.breakdown);
  }, [rating]);

  const retry = useCallback(() => setRefreshKey((value) => value + 1), []);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rate-my-team-title"
      data-testid="rate-my-team-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-700">
              Squad analysis
            </p>
            <h2 id="rate-my-team-title" className="text-xl font-black text-slate-900">
              Rate My Team
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              A live breakdown of quality, balance, fixtures, captaincy and value.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Rate My Team"
            className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {isLoading && !rating && (
            <div className="space-y-4" aria-live="polite" data-testid="rate-my-team-loading">
              <div className="h-28 animate-pulse rounded-3xl bg-slate-100" />
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <div key={index} className="h-24 animate-pulse rounded-2xl bg-slate-100" />
                ))}
              </div>
            </div>
          )}

          {error && !isLoading && (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-10 text-center"
            >
              <AlertCircleIcon className="h-7 w-7 text-rose-600" />
              <div>
                <p className="text-sm font-bold text-rose-900">We could not rate your team</p>
                <p className="mt-1 text-xs text-rose-700">{error}</p>
              </div>
              <Button type="button" variant="secondary" size="sm" onClick={retry} leftIcon={<RefreshIcon className="h-3.5 w-3.5" />}>
                Try again
              </Button>
            </div>
          )}

          {!isLoading && !error && rating && (
            <div className="space-y-5">
              <section className="grid gap-4 rounded-3xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-[164px_1fr] sm:p-5">
                <div className="flex flex-col items-center justify-center">
                  <div
                    className="flex h-32 w-32 items-center justify-center rounded-full"
                    style={{
                      background: `conic-gradient(#10b981 ${Math.max(0, Math.min(100, rating.overall)) * 3.6}deg, #e2e8f0 0deg)`,
                    }}
                  >
                    <div className="flex h-24 w-24 flex-col items-center justify-center rounded-full bg-white shadow-inner">
                      <span className="font-mono text-3xl font-black text-slate-900">{rating.overall}</span>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">out of 100</span>
                    </div>
                  </div>
                  <span className={`mt-2 text-lg font-black ${gradeTone(rating.grade)}`}>Grade {rating.grade}</span>
                </div>
                <div className="flex flex-col justify-center">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-black text-slate-900">Current squad verdict</h3>
                    <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      {rating.squadSize}/15 players
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-600">{rating.summary}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Confidence</div>
                      <div className="mt-0.5 font-mono font-bold text-slate-800">{rating.confidence}%</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Squad value</div>
                      <div className="mt-0.5 font-mono font-bold text-slate-800">£{rating.totalValue.toFixed(1)}m</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Avg FDR</div>
                      <div className="mt-0.5 font-mono font-bold text-slate-800">
                        {rating.averageFixtureDifficulty === null ? "N/A" : rating.averageFixtureDifficulty.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Gameweek</div>
                      <div className="mt-0.5 font-mono font-bold text-slate-800">{rating.gameweekId ?? "Next"}</div>
                    </div>
                  </div>
                </div>
              </section>

              <section aria-labelledby="rating-breakdown-heading">
                <div className="mb-3 flex items-center justify-between">
                  <h3 id="rating-breakdown-heading" className="text-sm font-black uppercase tracking-wider text-slate-900">
                    Category breakdown
                  </h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={retry}
                    disabled={isLoading}
                    leftIcon={<RefreshIcon className="h-3.5 w-3.5" />}
                  >
                    Refresh
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {categories.map((item) => (
                    <div
                      key={item.key}
                      data-testid={`rating-category-${item.key}`}
                      className={`rounded-2xl border p-3.5 ${scoreTone(item.score)}`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider opacity-80">{item.label}</span>
                        <span className="font-mono text-xl font-black">{item.score}</span>
                      </div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/70">
                        <div className={`h-full rounded-full ${barTone(item.score)}`} style={{ width: `${item.score}%` }} />
                      </div>
                      <p className="mt-2 text-[11px] leading-relaxed text-slate-600">{item.insight}</p>
                    </div>
                  ))}
                </div>
              </section>

              <div className="grid gap-4 lg:grid-cols-3">
                <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
                  <h3 className="text-xs font-black uppercase tracking-wider text-emerald-800">Strengths</h3>
                  <ul className="mt-2 space-y-2 text-xs leading-relaxed text-emerald-950">
                    {rating.strengths.map((item) => (
                      <li key={item} className="flex gap-2">
                        <span aria-hidden="true" className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
                <section className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
                  <h3 className="text-xs font-black uppercase tracking-wider text-rose-800">Weaknesses</h3>
                  <ul className="mt-2 space-y-2 text-xs leading-relaxed text-rose-950">
                    {rating.weaknesses.map((item) => (
                      <li key={item} className="flex gap-2">
                        <span aria-hidden="true" className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
                <section className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4">
                  <h3 className="text-xs font-black uppercase tracking-wider text-indigo-800">Next moves</h3>
                  <ul className="mt-2 space-y-2 text-xs leading-relaxed text-indigo-950">
                    {rating.recommendations.map((item) => (
                      <li key={item} className="flex gap-2">
                        <span aria-hidden="true" className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default RateMyTeamModal;
