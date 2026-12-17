import React from "react";
import { badgesFrom, Finish, Medal, trophiesFrom } from "@/lib/trophies";

const ICON: Record<Medal, string> = { gold: "🥇", silver: "🥈", bronze: "🥉" };

export function TrophyCabinet({ finishes }: { finishes: Finish[] }) {
  const trophies = trophiesFrom(finishes);
  const badges = badgesFrom(finishes);
  return (
    <section aria-label="Trophy cabinet" className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-sm font-bold uppercase tracking-wider text-slate-900">Trophy cabinet</h2>
      {trophies.length === 0 && badges.length === 0 && <p className="text-xs text-slate-500">No trophies yet.</p>}
      {badges.length > 0 && (
        <ul aria-label="Badges" className="flex flex-wrap gap-2">
          {badges.map((b) => (
            <li key={b.id} title={b.description} className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
              {b.label}
            </li>
          ))}
        </ul>
      )}
      <ul className="grid gap-2 sm:grid-cols-2">
        {trophies.map((t) => (
          <li key={t.leagueId} className="flex items-center gap-3 rounded-lg border border-slate-100 p-3 text-xs">
            <span aria-hidden="true" className="text-2xl">{ICON[t.medal]}</span>
            <span>
              <strong className="block text-slate-900">{t.leagueName}</strong>
              <span className="text-slate-500">
                {t.medal} · {t.season} · {t.rank} of {t.participants}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
