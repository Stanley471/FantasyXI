"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";

interface Payout {
  id: string;
  amount: string;
  status: "PENDING" | "SUBMITTED" | "CONFIRMED" | "FAILED";
  stellarTxHash: string | null;
  createdAt: string;
}

const EXPLORER = process.env.NEXT_PUBLIC_STELLAR_EXPLORER_URL || "https://stellar.expert/explorer/testnet";

export function ReferralPayouts() {
  const [payouts, setPayouts] = useState<Payout[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api
      .get<{ data: Payout[] }>("/api/v1/financial/referral-payouts")
      .then((r) => setPayouts(r.data))
      .catch(() => setFailed(true));
  }, []);

  return (
    <section className="space-y-3 rounded-3xl border border-slate-200/80 bg-white p-6 text-xs text-slate-700 shadow-sm">
      <h2 className="text-sm font-bold uppercase tracking-wider text-slate-900">Payout history</h2>
      <p>Rebates are paid in USDC to your linked Stellar wallet after a league completes.</p>
      {failed && <p role="alert" className="text-rose-600">Payout history could not be loaded.</p>}
      {!failed && !payouts && <p>Loading…</p>}
      {payouts?.length === 0 && <p>No payouts yet.</p>}
      <ul className="space-y-1">
        {payouts?.map((p) => (
          <li key={p.id} className="flex flex-wrap justify-between gap-2">
            <span>{new Date(p.createdAt).toLocaleDateString()}</span>
            <span className="font-mono">{Number(p.amount).toFixed(2)} USDC</span>
            <span>{p.status === "CONFIRMED" ? "Paid" : p.status === "FAILED" ? "Failed, will retry" : "Processing"}</span>
            {p.stellarTxHash && (
              <a className="underline" href={`${EXPLORER}/tx/${p.stellarTxHash}`} target="_blank" rel="noopener noreferrer">
                Transaction
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
