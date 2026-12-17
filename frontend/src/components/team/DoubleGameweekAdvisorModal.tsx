"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { DoubleGameweekAdvisorResult, DoubleGameweekCaptainCandidate } from "@/types";
import { AlertCircleIcon, CloseIcon, CrownIcon, RefreshIcon, StarIcon } from "@/components/ui/Icons";
import { Button } from "@/components/ui/Button";

export interface DoubleGameweekAdvisorModalProps {
  isOpen: boolean;
  squadId: string | null;
  gameweekId?: number | null;
  onClose: () => void;
}

function CandidateCard({
  title,
  candidate,
  testId,
}: {
  title: string;
  candidate: DoubleGameweekCaptainCandidate | null;
  testId: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4" data-testid={testId}>
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
        {title === "Captain" ? <CrownIcon className="h-3.5 w-3.5 text-amber-500" /> : <StarIcon className="h-3.5 w-3.5 text-slate-400" />}
        {title}
      </div>
      {candidate ? (
        <>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-base font-black text-slate-900">{candidate.displayName}</div>
              <div className="text-[11px] font-mono text-slate-500">
                {candidate.teamShortName} · {candidate.position}
              </div>
            </div>
            <div className="text-right">
              <div className="font-mono text-xl font-black text-emerald-700">
                {candidate.projectedPoints.toFixed(1)}
              </div>
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">projected pts</div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {candidate.fixtureSummary.length > 0 ? (
              candidate.fixtureSummary.map((fixture) => (
                <span
                  key={fixture}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700"
                >
                  {fixture}
                </span>
              ))
            ) : (
              <span className="text-[11px] text-rose-600">No fixture scheduled</span>
            )}
          </div>
          <ul className="mt-3 space-y-1.5 text-[11px] leading-relaxed text-slate-600">
            {candidate.reasons.slice(0, 3).map((reason) => (
              <li key={reason} className="flex gap-2">
                <span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-emerald-500" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-2 text-xs text-slate-500">No eligible player available.</p>
      )}
    </div>
  );
}

/**
 * Automated Double Gameweek captaincy and chip advisor modal (issue #605).
 */
export const DoubleGameweekAdvisorModal: React.FC<DoubleGameweekAdvisorModalProps> = ({
  isOpen,
  squadId,
  gameweekId,
  onClose,
}) => {
  const [advice, setAdvice] = useState<DoubleGameweekAdvisorResult | null>(null);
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
      .get<{ success: boolean; data: DoubleGameweekAdvisorResult }>(
        `/api/v1/squads/${encodeURIComponent(squadId)}/dgw-advisor${query}`
      )
      .then((response) => {
        if (!cancelled) setAdvice(response.data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Unable to build the double gameweek plan right now."
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, squadId, gameweekId, refreshKey]);

  const retry = useCallback(() => setRefreshKey((value) => value + 1), []);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dgw-advisor-title"
      data-testid="dgw-advisor-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-700">
              Gameweek strategy
            </p>
            <h2 id="dgw-advisor-title" className="text-xl font-black text-slate-900">
              Double Gameweek Advisor
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Captaincy, vice-captaincy and chip timing optimised from fixtures, form and availability.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Double Gameweek Advisor"
            className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {isLoading && !advice && (
            <div className="space-y-4" aria-live="polite" data-testid="dgw-advisor-loading">
              <div className="h-24 animate-pulse rounded-3xl bg-slate-100" />
              <div className="grid gap-3 md:grid-cols-2">
                <div className="h-48 animate-pulse rounded-2xl bg-slate-100" />
                <div className="h-48 animate-pulse rounded-2xl bg-slate-100" />
              </div>
              <div className="h-36 animate-pulse rounded-2xl bg-slate-100" />
            </div>
          )}

          {error && !isLoading && (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-5 py-10 text-center"
            >
              <AlertCircleIcon className="h-7 w-7 text-rose-600" />
              <div>
                <p className="text-sm font-bold text-rose-900">We could not build your gameweek plan</p>
                <p className="mt-1 text-xs text-rose-700">{error}</p>
              </div>
              <Button type="button" variant="secondary" size="sm" onClick={retry} leftIcon={<RefreshIcon className="h-3.5 w-3.5" />}>
                Try again
              </Button>
            </div>
          )}

          {!isLoading && !error && advice && (
            <div className="space-y-5">
              <section className="grid gap-4 rounded-3xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-[1fr_auto] sm:items-center sm:p-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-black text-slate-900">{advice.gameweekName}</h3>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                        advice.hasDoubleGameweek
                          ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border border-slate-200 bg-white text-slate-500"
                      }`}
                    >
                      {advice.hasDoubleGameweek ? "Double Gameweek detected" : "No double gameweek"}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-600">
                    {advice.hasDoubleGameweek
                      ? `${advice.doubleGameweekTeams.length} team${advice.doubleGameweekTeams.length === 1 ? "" : "s"} have multiple fixtures this gameweek.`
                      : "Your squad has no team playing twice, so the advisor recommends preserving chips."}
                  </p>
                  {advice.doubleGameweekTeams.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {advice.doubleGameweekTeams.map((team) => (
                        <span
                          key={team.teamId}
                          className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-emerald-800"
                        >
                          {team.teamShortName} · {team.fixtureCount} fixtures · FDR {team.averageFdr.toFixed(1)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3 sm:flex-col sm:items-end">
                  <div className="text-right">
                    <div className="font-mono text-2xl font-black text-slate-900">{advice.confidence}%</div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">confidence</div>
                  </div>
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
              </section>

              {advice.warnings.length > 0 && (
                <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                  <div className="font-bold uppercase tracking-wider text-[10px] text-amber-700">Advisor notes</div>
                  <ul className="mt-1.5 space-y-1">
                    {advice.warnings.map((warning) => (
                      <li key={warning}>• {warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              <section className="grid gap-4 md:grid-cols-2" aria-label="Captaincy recommendations">
                <CandidateCard
                  title="Captain"
                  candidate={advice.captainRecommendation}
                  testId="dgw-captain-recommendation"
                />
                <CandidateCard
                  title="Vice-captain"
                  candidate={advice.viceCaptainRecommendation}
                  testId="dgw-vice-recommendation"
                />
              </section>

              <section
                className="rounded-2xl border border-[#37003c]/20 bg-[#37003c]/[0.03] p-4 sm:p-5"
                aria-labelledby="dgw-chip-heading"
                data-testid="dgw-chip-recommendation"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 id="dgw-chip-heading" className="text-[10px] font-bold uppercase tracking-wider text-[#37003c]">
                      Chip recommendation
                    </h3>
                    <div className="mt-1 text-lg font-black text-slate-900">{advice.chipRecommendation.label}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-xl font-black text-emerald-700">
                      +{advice.chipRecommendation.projectedGain.toFixed(1)}
                    </div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">projected gain</div>
                  </div>
                </div>

                <ul className="mt-3 space-y-1.5 text-xs leading-relaxed text-slate-600">
                  {advice.chipRecommendation.reasons.map((reason) => (
                    <li key={reason} className="flex gap-2">
                      <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#37003c]/60" />
                      <span>{reason}</span>
                    </li>
                  ))}
                </ul>

                {advice.chipRecommendation.alternatives.length > 0 && (
                  <div className="mt-4 border-t border-slate-200 pt-3">
                    <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Alternatives considered
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {advice.chipRecommendation.alternatives.map((option) => (
                        <div
                          key={option.chipType}
                          className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2"
                        >
                          <div>
                            <div className="text-xs font-bold text-slate-800">{option.label}</div>
                            <div className="mt-0.5 text-[10px] text-slate-500">
                              {option.available ? `${option.confidence}% confidence` : "Unavailable"}
                            </div>
                          </div>
                          <span className="font-mono text-sm font-black text-slate-700">
                            +{option.projectedGain.toFixed(1)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {advice.captainCandidates.length > 1 && (
                <section aria-labelledby="dgw-candidates-heading">
                  <h3 id="dgw-candidates-heading" className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Captaincy shortlist
                  </h3>
                  <div className="overflow-hidden rounded-2xl border border-slate-200">
                    {advice.captainCandidates.map((candidate, index) => (
                      <div
                        key={candidate.playerId}
                        className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 text-xs last:border-b-0"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="font-mono text-[10px] font-bold text-slate-400">#{index + 1}</span>
                          <span className="truncate font-bold text-slate-900">{candidate.displayName}</span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {candidate.teamShortName} · {candidate.fixturesCount} fixture{candidate.fixturesCount === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="font-mono font-black text-slate-800">
                          {candidate.projectedPoints.toFixed(1)} pts
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DoubleGameweekAdvisorModal;
