"use client";

import React, { useCallback, useEffect, useState } from "react";
import { IconShield, IconInfo, IconRefresh, IconAlertCircle, IconChevronRight } from "@/components/ui/Icons";

export interface EscrowAuditEvent {
  id: string;
  eventName: string;
  category: string;
  ledgerSeq: number;
  ledgerClosedAt: string;
  txHash: string;
  leagueId: string | null;
  inSuccessfulContractCall: boolean;
}

export interface EscrowAuditTrailProps {
  leagueId: string | number;
  /** Optional max events to render per page. */
  limit?: number;
  className?: string;
}

const CATEGORY_BADGE: Record<string, string> = {
  LeagueDeposit: "text-emerald-300 bg-emerald-500/10 border-emerald-500/30",
  Settlement: "text-sky-300 bg-sky-500/10 border-sky-500/30",
  Refund: "text-amber-300 bg-amber-500/10 border-amber-500/30",
  FeeWithdrawal: "text-rose-300 bg-rose-500/10 border-rose-500/30",
};

const DEFAULT_CATEGORY_BADGE = "text-slate-300 bg-slate-500/10 border-slate-500/30";

function shortHash(hash: string): string {
  if (!hash) return "";
  return hash.length > 12 ? `${hash.slice(0, 8)}…${hash.slice(-4)}` : hash;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export const EscrowAuditTrail: React.FC<EscrowAuditTrailProps> = ({
  leagueId,
  limit = 50,
  className = "",
}) => {
  const [events, setEvents] = useState<EscrowAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const fetchAudit = useCallback(
    async (reset: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: String(limit) });
        if (reset) params.set("reset", "1");
        if (!reset && cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/v1/leagues/${leagueId}/escrow/audit?${params.toString()}`, {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) throw new Error(`Failed to load escrow audit (HTTP ${res.status})`);
        const json = (await res.json()) as {
          success: boolean;
          data: EscrowAuditEvent[];
          meta?: { nextCursor: string | null };
        };
        if (!json.success) throw new Error("Escrow audit returned unsuccessful response");
        setEvents((prev) => (reset ? json.data : [...prev, ...json.data]));
        setCursor(json.meta?.nextCursor ?? null);
        setHasMore(Boolean(json.meta?.nextCursor));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [leagueId, limit, cursor]
  );

  useEffect(() => {
    void fetchAudit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId]);

  const loadMore = () => {
    if (!cursor || loading) return;
    void fetchAudit(false);
  };

  return (
    <section
      className={`bg-pitch-surface border border-pitch-border rounded-xl p-5 shadow-md space-y-3 ${className}`}
      data-testid="escrow-audit-trail"
      aria-label="Escrow audit trail"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-white uppercase tracking-wider text-[11px] flex items-center gap-2">
            <IconShield className="w-4 h-4 text-emerald-400" />
            Escrow audit trail
          </h3>
          <p className="text-[11px] text-slate-500 mt-1">
            Indexed Soroban contract events for this league, newest first.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchAudit(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-white transition-colors disabled:opacity-50"
          aria-label="Refresh escrow audit trail"
        >
          <IconRefresh size={14} className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {error && (
        <div
          className="flex items-start gap-2 rounded-lg bg-rose-500/10 border border-rose-500/30 p-2.5 text-[11px] text-rose-200"
          data-testid="escrow-audit-error"
          role="alert"
        >
          <IconAlertCircle size={16} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!error && loading && events.length === 0 && (
        <p className="text-xs text-slate-500" data-testid="escrow-audit-loading">
          Loading escrow events…
        </p>
      )}

      {!error && !loading && events.length === 0 && (
        <p className="text-xs text-slate-500" data-testid="escrow-audit-empty">
          No escrow events recorded for this league yet.
        </p>
      )}

      {events.length > 0 && (
        <>
          <ul className="divide-y divide-slate-800" data-testid="escrow-audit-list">
            {events.map((event) => {
              const badge = CATEGORY_BADGE[event.category] ?? DEFAULT_CATEGORY_BADGE;
              return (
                <li key={event.id} className="flex items-start justify-between gap-3 py-2 text-[11px]" data-testid="escrow-audit-row">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`font-bold uppercase px-1.5 py-0.5 rounded border ${badge}`}>
                        {event.category}
                      </span>
                      <span className="text-slate-300 font-mono truncate">{event.eventName}</span>
                    </div>
                    <div className="mt-1 text-slate-500 font-mono">
                      ledger #{event.ledgerSeq} · {formatDate(event.ledgerClosedAt)}
                    </div>
                    <div className="text-slate-500 font-mono truncate" title={event.txHash}>
                      tx {shortHash(event.txHash)}
                    </div>
                    {!event.inSuccessfulContractCall && (
                      <div className="mt-1 flex items-center gap-1 text-amber-300">
                        <IconInfo size={12} /> failed contract call
                      </div>
                    )}
                  </div>
                  <IconChevronRight size={16} className="text-slate-600 shrink-0 mt-1" />
                </li>
              );
            })}
          </ul>

          {hasMore && (
            <button
              type="button"
              onClick={loadMore}
              disabled={loading}
              className="w-full text-[11px] font-bold uppercase tracking-wider text-emerald-300 hover:text-emerald-200 disabled:opacity-50"
              data-testid="escrow-audit-load-more"
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
        </>
      )}
    </section>
  );
};

export default EscrowAuditTrail;