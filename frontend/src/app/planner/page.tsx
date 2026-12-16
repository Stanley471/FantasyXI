"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";
import {
  opponentsFor,
  squadAt,
  Transfer,
  transferError,
  upcomingGameweeks,
} from "@/lib/transferPlanner";
import { Fixture, Gameweek, Player } from "@/types";

const COLOURS = ["bg-emerald-600 text-white", "bg-emerald-200", "bg-slate-200", "bg-orange-300", "bg-rose-600 text-white"];
type Res<T> = { data: T };

export default function TransferPlannerPage() {
  const [gameweeks, setGameweeks] = useState<Gameweek[]>([]);
  const [fixtures, setFixtures] = useState<Record<number, Fixture[]>>({});
  const [squad, setSquad] = useState<Player[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [gwId, setGwId] = useState<number | null>(null);
  const [outId, setOutId] = useState<number | null>(null);
  const [bank, setBank] = useState(0);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Player[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const gws = upcomingGameweeks((await api.get<Res<Gameweek[]>>("/api/v1/gameweeks")).data ?? []);
      const lists = await Promise.all(
        gws.map((g) => api.get<Res<Fixture[]>>(`/api/v1/fixtures?gameweekId=${g.id}`))
      );
      setGameweeks(gws);
      setFixtures(Object.fromEntries(gws.map((g, i) => [g.id, lists[i].data ?? []])));
      setGwId(gws[0]?.id ?? null);
    })()
      .catch(() => setError("Could not load fixtures. Please try again."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (search.trim().length < 2) return;
    const timer = setTimeout(() => {
      api
        .get<Res<Player[]>>(`/api/v1/players?limit=10&search=${encodeURIComponent(search.trim())}`)
        .then((r) => setResults(r.data ?? []))
        .catch(() => setError("Player search failed"));
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const order = gameweeks.map((g) => g.id);
  const planned = gwId === null ? squad : squadAt(squad, transfers, order, gwId);
  const spent = transfers.reduce((sum, t) => {
    const out = [...squad, ...transfers.map((x) => x.in)].find((p) => p.id === t.out);
    return sum + Number(t.in.price) - Number(out?.price ?? 0);
  }, 0);

  function choose(player: Player) {
    setError("");
    const out = planned.find((p) => p.id === outId);
    if (!out) {
      // Building the starting sandbox squad
      if (transfers.length) return setError("Reset the plan before changing the starting squad");
      if (squad.length >= 15) return setError("A squad holds 15 players");
      if (squad.some((p) => p.id === player.id)) return setError("That player is already in your squad");
      return setSquad([...squad, player]);
    }
    const problem = transferError(planned, out, player, bank - spent);
    if (problem) return setError(problem);
    // Changing an earlier week invalidates the moves planned after it
    const kept = transfers.filter((t) => order.indexOf(t.gameweekId) <= order.indexOf(gwId!));
    setTransfers([...kept, { gameweekId: gwId!, out: out.id, in: player }]);
    setOutId(null);
  }

  if (loading) return <p className="p-6">Loading planner…</p>;

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Transfer planner (sandbox)</h1>
      <p className="text-sm">Plans here never change your real team. Difficulty: green is easy, red is hard.</p>
      {error && <p role="alert" className="text-rose-600">{error}</p>}
      {gameweeks.length === 0 && <p>No upcoming gameweeks.</p>}

      <div className="flex flex-wrap items-center gap-2">
        <label>
          Bank £m{" "}
          <input type="number" min={0} step={0.1} value={bank} onChange={(e) => setBank(Math.max(0, Number(e.target.value) || 0))} className="w-20 rounded border px-2" />
        </label>
        <span>Remaining: £{(bank - spent).toFixed(1)}m · Transfers: {transfers.length}</span>
        <button type="button" className="rounded border px-2" onClick={() => { setTransfers([]); setOutId(null); }}>
          Reset plan
        </button>
      </div>

      <input aria-label="Search players" placeholder={outId ? "Search a replacement" : "Search players to add"} value={search} onChange={(e) => setSearch(e.target.value)} className="w-full rounded border px-3 py-1" />
      {search.trim().length >= 2 && (
        <ul>
          {results.map((p) => (
            <li key={p.id}>
              <button type="button" className="underline" onClick={() => choose(p)}>
                {p.displayName} · {p.position} · {p.team?.shortName} · £{Number(p.price).toFixed(1)}m
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">Player (select to transfer out)</th>
              {gameweeks.map((g) => (
                <th key={g.id}>
                  <button type="button" aria-pressed={g.id === gwId} className={g.id === gwId ? "font-bold underline" : ""} onClick={() => { setGwId(g.id); setOutId(null); }}>
                    {g.name}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {planned.map((p) => (
              <tr key={p.id}>
                <td>
                  <button type="button" aria-pressed={p.id === outId} className={p.id === outId ? "font-bold text-rose-600" : ""} onClick={() => setOutId(p.id === outId ? null : p.id)}>
                    {p.displayName} ({p.position})
                  </button>
                </td>
                {gameweeks.map((g) => {
                  const games = opponentsFor(p.teamId, fixtures[g.id] ?? []);
                  return (
                    <td key={g.id} className="text-center">
                      {games.length === 0 ? "Blank" : games.map((o, i) => (
                        <span key={i} className={`m-0.5 inline-block rounded px-1 ${COLOURS[o.difficulty - 1]}`} title={`Difficulty ${o.difficulty} of 5`}>
                          {o.label}
                        </span>
                      ))}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
