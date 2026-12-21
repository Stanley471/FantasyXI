"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Player } from "@/types";
import { PositionBadge } from "@/components/ui/Badge";
import { IconClose } from "@/components/ui/Icons";

export interface UpcomingFixture {
  fixtureId: number;
  gameweekId: number;
  kickoffTime: string | null;
  isHome: boolean;
  opponentShortName: string | null;
  fdr: number;
}

const UPCOMING_COUNT = 5;

/** FDR 1 (easiest) to 5 (hardest). */
export const FDR_CLASSES: Record<number, string> = {
  1: "bg-emerald-600 text-white",
  2: "bg-emerald-200 text-emerald-900",
  3: "bg-slate-200 text-slate-800",
  4: "bg-rose-300 text-rose-950",
  5: "bg-rose-700 text-white",
};

type Tab = "overview" | "fixtures";

interface Props {
  player: Player | null;
  onClose: () => void;
}

export const PlayerDetailsModal: React.FC<Props> = ({ player, onClose }) => {
  const [tab, setTab] = useState<Tab>("overview");
  const [fixtures, setFixtures] = useState<UpcomingFixture[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const playerId = player?.id;

  useEffect(() => {
    setTab("overview");
    setFixtures(null);
    setError(null);
    if (playerId === undefined) return;

    let cancelled = false;
    api
      .get<{ success: boolean; data: { gameweeks: { fixtures: UpcomingFixture[] }[] } }>(
        `/api/v1/players/${playerId}/analytics?horizon=${UPCOMING_COUNT}`
      )
      .then((res) => {
        if (cancelled) return;
        setFixtures(res.data.gameweeks.flatMap((gw) => gw.fixtures).slice(0, UPCOMING_COUNT));
      })
      .catch(() => {
        if (!cancelled) setError("Could not load upcoming fixtures.");
      });
    return () => {
      cancelled = true;
    };
  }, [playerId]);

  useEffect(() => {
    if (playerId === undefined) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playerId, onClose]);

  if (!player) return null;
  const name = player.displayName || `${player.firstName} ${player.lastName}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${name} details`}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50">
          <div className="min-w-0">
            <h2 className="text-base font-black text-slate-900 truncate">{name}</h2>
            <div className="mt-1 flex items-center gap-2">
              <PositionBadge position={player.position} />
              <span className="text-[11px] font-mono text-slate-500">
                {player.team?.shortName || `Team ${player.teamId}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close player details"
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <IconClose className="w-5 h-5" />
          </button>
        </div>

        <div role="tablist" className="flex border-b border-slate-100 text-xs font-bold">
          {(["overview", "fixtures"] as const).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex-1 py-2.5 cursor-pointer ${
                tab === key ? "border-b-2 border-emerald-600 text-emerald-700" : "text-slate-500"
              }`}
            >
              {key === "overview" ? "Overview" : "Fixtures"}
            </button>
          ))}
        </div>

        <div role="tabpanel" className="p-4 overflow-auto text-xs">
          {tab === "overview" ? (
            <dl className="grid grid-cols-2 gap-3">
              {[
                ["Total points", player.totalPoints],
                ["Form", player.form ?? "—"],
                ["Goals", player.goalsScored],
                ["Assists", player.assists],
                ["Clean sheets", player.cleanSheets],
                ["Minutes", player.minutesPlayed],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-slate-400 font-bold uppercase text-[10px]">{label}</dt>
                  <dd className="font-mono font-bold text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>
          ) : error ? (
            <p role="alert" className="text-rose-600">{error}</p>
          ) : fixtures === null ? (
            <p className="text-slate-500">Loading fixtures…</p>
          ) : fixtures.length === 0 ? (
            <p className="text-slate-500">No upcoming fixtures.</p>
          ) : (
            <ul className="space-y-2">
              {fixtures.map((fixture) => (
                <li key={fixture.fixtureId} className="flex items-center justify-between gap-3">
                  <span className="font-mono text-slate-500">GW{fixture.gameweekId}</span>
                  <span className="flex-1 font-bold text-slate-900">
                    {fixture.opponentShortName ?? "TBC"} ({fixture.isHome ? "H" : "A"})
                  </span>
                  <span
                    aria-label={`Difficulty ${fixture.fdr} of 5`}
                    className={`w-8 rounded-md py-1 text-center font-black ${FDR_CLASSES[fixture.fdr] ?? FDR_CLASSES[3]}`}
                  >
                    {fixture.fdr}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};

export default PlayerDetailsModal;
