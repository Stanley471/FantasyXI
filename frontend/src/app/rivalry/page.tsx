"use client";

import React, { useState } from "react";
import { api } from "@/lib/api";

interface Tally { wins: number; draws: number; losses: number; pointsFor: number; pointsAgainst: number }
interface Rivalry {
  sharedLeagues: number;
  gameweeks: Tally;
  meetings: Tally;
  leagues: Array<Tally & { leagueId: string; leagueName: string }>;
}

const line = (t: Tally) => `${t.wins}W ${t.draws}D ${t.losses}L (${t.pointsFor}–${t.pointsAgainst} pts)`;

export default function RivalryPage() {
  const [opponent, setOpponent] = useState("");
  const [data, setData] = useState<Rivalry | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function load(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setData(null);
    setLoading(true);
    try {
      const res = await api.get<{ data: Rivalry }>(`/api/v1/leagues/rivalry/${encodeURIComponent(opponent.trim())}`);
      setData(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the rivalry");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Head-to-head rivalry</h1>
      <form onSubmit={load} className="flex gap-2">
        <input aria-label="Opponent manager ID" placeholder="Opponent manager ID" required value={opponent} onChange={(e) => setOpponent(e.target.value)} className="flex-1 rounded border px-3 py-1" />
        <button type="submit" disabled={loading} className="rounded border px-3">{loading ? "Loading…" : "Compare"}</button>
      </form>
      {error && <p role="alert" className="text-rose-600">{error}</p>}
      {data && (
        <section className="space-y-2">
          <p>Shared leagues: {data.sharedLeagues}</p>
          <p>Gameweeks: {line(data.gameweeks)}</p>
          <p>Direct matches: {line(data.meetings)}</p>
          <ul>
            {data.leagues.map((l) => (
              <li key={l.leagueId}>{l.leagueName}: {line(l)}</li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
