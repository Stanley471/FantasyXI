"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

interface Dispute {
  id: string;
  status: string;
  reason: string;
  createdAt: string;
  frozen: boolean;
  resolutionNotes: string | null;
  evidence: Array<{ id: string; submittedAt: string; description: string; evidenceUrl: string | null }>;
}
interface Review {
  escrow: { leagueStatus: string; paidMembers: number; expected: number; confirmed: number; shortfall: number; openDisputes: number; settlementBlocked: boolean };
  disputes: Dispute[];
}

/** Creator-only escrow status and dispute review (#590). Resolution stays with platform administrators. */
export function DisputeReview({ leagueId }: { leagueId: string }) {
  const base = `/api/v1/leagues/${encodeURIComponent(leagueId)}/dispute-review`;
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    api
      .get<{ data: Review }>(base)
      .then((r) => setReview(r.data))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load disputes"));
  }, [base]);
  useEffect(load, [load]);

  async function addNote(id: string) {
    setError("");
    try {
      await api.post(`${base}/${encodeURIComponent(id)}/notes`, { description: notes[id] ?? "" });
      setNotes((n) => ({ ...n, [id]: "" }));
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the note");
    }
  }

  const input = "w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white";
  return (
    <section aria-label="Escrow and disputes" className="space-y-3 rounded-xl border border-pitch-border bg-pitch-surface p-5 text-xs text-slate-300">
      <h3 className="font-bold uppercase tracking-wider text-white">Escrow &amp; disputes</h3>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {!review && !error && <p>Loading…</p>}
      {review && (
        <>
          <dl className="grid grid-cols-2 gap-2">
            <dt>Paid members</dt><dd className="text-right text-white">{review.escrow.paidMembers}</dd>
            <dt>Expected</dt><dd className="text-right text-white">{review.escrow.expected.toFixed(2)} USDC</dd>
            <dt>Confirmed</dt><dd className="text-right text-white">{review.escrow.confirmed.toFixed(2)} USDC</dd>
            <dt>Shortfall</dt><dd className="text-right text-white">{review.escrow.shortfall.toFixed(2)} USDC</dd>
          </dl>
          {review.escrow.settlementBlocked && (
            <p role="status" className="rounded border border-amber-700 px-2 py-1 text-amber-200">
              {review.escrow.openDisputes} open dispute(s): settlement is on hold until an administrator resolves them.
            </p>
          )}
          {review.disputes.length === 0 && <p>No disputes filed.</p>}
          <ul className="space-y-3">
            {review.disputes.map((d) => (
              <li key={d.id} className="space-y-1 border-t border-slate-800 pt-2">
                <p><strong className="text-white">{d.status.replace(/_/g, " ")}</strong>{d.frozen && " · funds frozen"} · {new Date(d.createdAt).toLocaleDateString()}</p>
                <p className="[overflow-wrap:anywhere]">{d.reason}</p>
                {d.resolutionNotes && <p>Resolution: {d.resolutionNotes}</p>}
                {d.evidence.map((e) => (
                  <p key={e.id} className="text-slate-400 [overflow-wrap:anywhere]">
                    • {e.description}{" "}
                    {e.evidenceUrl && <a className="underline" href={e.evidenceUrl} target="_blank" rel="noopener noreferrer">link</a>}
                  </p>
                ))}
                {(d.status === "OPEN" || d.status === "UNDER_REVIEW") && (
                  <div className="flex gap-2">
                    <input aria-label="Add a note" className={input} maxLength={1000} value={notes[d.id] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [d.id]: e.target.value }))} />
                    <button type="button" onClick={() => addNote(d.id)} className="rounded border border-slate-600 px-3">Add</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
