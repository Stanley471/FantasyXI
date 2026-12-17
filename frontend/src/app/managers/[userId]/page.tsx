"use client";

import React, { use, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Finish } from "@/lib/trophies";
import { TrophyCabinet } from "@/components/league/TrophyCabinet";

interface Career {
  manager: { id: string; username: string; joinedAt: string };
  totals: { leagues: number; titles: number; podiums: number; bestRank: number | null; averageRank: number | null; points: number };
  seasons: Array<{ season: string; leagues: number; titles: number; podiums: number; bestRank: number | null; points: number }>;
  finishes: Finish[];
}

export default function ManagerProfilePage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = use(params);
  const [career, setCareer] = useState<Career | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ data: Career }>(`/api/v1/managers/${encodeURIComponent(userId)}/career`)
      .then((r) => setCareer(r.data))
      .catch((e) => setError(e instanceof ApiError && e.status === 404 ? "This manager profile is not available." : "The profile could not be loaded."));
  }, [userId]);

  if (error) return <p role="alert" className="py-20 text-center text-sm text-slate-500">{error}</p>;
  if (!career) return <p className="py-20 text-center text-sm text-slate-500">Loading profile…</p>;

  const { totals } = career;
  const stats: Array<[string, string | number]> = [
    ["Leagues", totals.leagues],
    ["Titles", totals.titles],
    ["Podiums", totals.podiums],
    ["Best finish", totals.bestRank ?? "–"],
    ["Average finish", totals.averageRank ?? "–"],
    ["Total points", totals.points],
  ];

  return (
    <main className="mx-auto max-w-4xl space-y-6 pb-12">
      <header className="rounded-3xl border border-slate-200 bg-white p-6">
        <h1 className="text-2xl font-black text-slate-900">@{career.manager.username}</h1>
        <p className="text-xs text-slate-500">Member since {new Date(career.manager.joinedAt).getFullYear()}. Finished public leagues only.</p>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
            <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
            <dd className="font-mono text-2xl font-black text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>

      <TrophyCabinet finishes={career.finishes} />

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-900">Historical finishes</h2>
        {career.finishes.length === 0 ? (
          <p className="text-xs text-slate-500">No finished leagues yet.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="text-[10px] uppercase text-slate-500">
              <tr><th className="py-2">Season</th><th>League</th><th>Finish</th><th className="text-right">Points</th></tr>
            </thead>
            <tbody>
              {career.finishes.map((f) => (
                <tr key={f.leagueId} className="border-t border-slate-100">
                  <td className="py-2">{f.season}</td>
                  <td>{f.leagueName}</td>
                  <td>{f.rank} of {f.participants}</td>
                  <td className="text-right font-mono">{f.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
