"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Activity, ActivityFilter, describeActivity, mergeActivity } from "@/lib/activityFeed";

interface Page {
  data: Activity[];
  meta: { nextCursor: string | null };
}

const REFRESH_MS = 20_000;
const FILTERS: Array<[ActivityFilter, string]> = [["all", "All"], ["transfer", "Transfers"], ["chip", "Chips"]];

/** Parent remounts this per filter, so state never mixes two filters */
function FeedList({ leagueId, filter }: { leagueId: string; filter: ActivityFilter }) {
  const [items, setItems] = useState<Activity[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  const fetchPage = useCallback(
    (before?: string) =>
      api.get<Page>(
        `/api/v1/leagues/${encodeURIComponent(leagueId)}/activity?type=${filter}` +
          (before ? `&before=${encodeURIComponent(before)}` : "")
      ),
    [leagueId, filter]
  );

  useEffect(() => {
    let active = true;
    let first = true;
    const refresh = () => {
      if (!first && document.hidden) return;
      fetchPage()
        .then((page) => {
          if (!active) return;
          setItems((current) => mergeActivity(current, page.data));
          if (first) setCursor(page.meta.nextCursor);
          first = false;
          setState("ready");
        })
        .catch(() => active && setState("error"));
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [fetchPage]);

  async function loadOlder() {
    if (!cursor) return;
    try {
      const page = await fetchPage(cursor);
      setItems((current) => mergeActivity(current, page.data));
      setCursor(page.meta.nextCursor);
    } catch {
      setState("error");
    }
  }

  return (
    <>
      {state === "loading" && <p>Loading activity…</p>}
      {state === "error" && <p role="alert" className="text-rose-300">Activity could not be loaded. Retrying shortly.</p>}
      {state === "ready" && items.length === 0 && <p>Nothing yet. Moves appear once a gameweek deadline passes.</p>}
      <ul className="max-h-80 space-y-2 overflow-y-auto" aria-live="polite">
        {items.map((a) => (
          <li key={a.id} className="border-b border-slate-800 pb-2">
            <strong className="text-white">{a.username}</strong> {describeActivity(a)}
            <span className="block text-[10px] text-slate-500">
              {a.squadName} · {a.gameweek} · {new Date(a.at).toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
      {cursor && <button type="button" onClick={loadOlder} className="underline">Load older</button>}
    </>
  );
}

export function ActivityFeed({ leagueId }: { leagueId: string }) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  return (
    <section aria-label="League activity" className="space-y-3 rounded-xl border border-pitch-border bg-pitch-surface p-5 text-xs text-slate-300">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold uppercase tracking-wider text-white">League activity</h3>
        <div className="flex gap-1">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={`rounded border px-2 py-0.5 ${filter === value ? "border-emerald-400 text-white" : "border-slate-700"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <FeedList key={`${leagueId}:${filter}`} leagueId={leagueId} filter={filter} />
    </section>
  );
}
