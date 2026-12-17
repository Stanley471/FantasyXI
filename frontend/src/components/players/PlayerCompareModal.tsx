"use client";

import React, { useEffect, useState } from "react";
import { Player } from "@/types";
import { api } from "@/lib/api";
import { PositionBadge } from "@/components/ui/Badge";
import { IconClose } from "@/components/ui/Icons";

export interface PlayerCompareModalProps {
  isOpen: boolean;
  onClose: () => void;
  playerA?: Player;
  playerB?: Player;
  /** Preferred prop for comparisons of two to four players. */
  players?: Player[];
}

interface PlayerAnalytics {
  averageFdr: number | null;
}

type MetricValue = number | null;

interface MetricDefinition {
  key: string;
  label: string;
  lowerIsBetter: boolean;
  value: (player: Player, fixtureDifficulty: MetricValue) => MetricValue;
  format: (value: MetricValue, fixtureDifficultyLoading: boolean) => string;
}

const MAX_COMPARISON_PLAYERS = 4;
const RESPONSE_LETTERS = ["A", "B", "C", "D"];

const METRIC_DEFINITIONS: MetricDefinition[] = [
  {
    key: "price",
    label: "Price",
    lowerIsBetter: true,
    value: (player) => player.price,
    format: (value) => (value == null ? "—" : `£${(value / 10).toFixed(1)}m`),
  },
  {
    key: "totalPoints",
    label: "Total Points",
    lowerIsBetter: false,
    value: (player) => player.totalPoints,
    format: (value) => (value == null ? "—" : String(value)),
  },
  {
    key: "form",
    label: "Form",
    lowerIsBetter: false,
    value: (player) => player.form ?? null,
    format: (value) => (value == null ? "—" : value.toFixed(1)),
  },
  {
    key: "minutesPlayed",
    label: "Minutes Played",
    lowerIsBetter: false,
    value: (player) => player.minutesPlayed,
    format: (value) => (value == null ? "—" : value.toLocaleString()),
  },
  {
    key: "goalsScored",
    label: "Goals",
    lowerIsBetter: false,
    value: (player) => player.goalsScored,
    format: (value) => (value == null ? "—" : String(value)),
  },
  {
    key: "assists",
    label: "Assists",
    lowerIsBetter: false,
    value: (player) => player.assists,
    format: (value) => (value == null ? "—" : String(value)),
  },
  {
    key: "goalContributions",
    label: "Goal Contributions",
    lowerIsBetter: false,
    value: (player) => player.goalsScored + player.assists,
    format: (value) => (value == null ? "—" : String(value)),
  },
  {
    key: "cleanSheets",
    label: "Clean Sheets",
    lowerIsBetter: false,
    value: (player) => player.cleanSheets,
    format: (value) => (value == null ? "—" : String(value)),
  },
  {
    key: "ownership",
    label: "Ownership",
    lowerIsBetter: false,
    value: (player) => player.selectedByPercent ?? null,
    format: (value) => (value == null ? "—" : `${value.toFixed(1)}%`),
  },
  {
    key: "pointsPerMillion",
    label: "Points per £m",
    lowerIsBetter: false,
    value: (player) => (player.price > 0 ? player.totalPoints / player.price : null),
    format: (value) => (value == null ? "—" : value.toFixed(2)),
  },
  {
    key: "pointsPer90",
    label: "Points per 90",
    lowerIsBetter: false,
    value: (player) => (player.minutesPlayed > 0 ? player.totalPoints / (player.minutesPlayed / 90) : null),
    format: (value) => (value == null ? "—" : value.toFixed(2)),
  },
  {
    key: "fixtureDifficulty",
    label: "Fixture Difficulty",
    lowerIsBetter: true,
    value: (_player, fixtureDifficulty) => fixtureDifficulty,
    format: (value, loading) => (value == null ? (loading ? "…" : "—") : value.toFixed(1)),
  },
];

function bestMetricIndexes(values: MetricValue[], lowerIsBetter: boolean): Set<number> {
  const nonNull = values.filter((value): value is number => value !== null);
  if (nonNull.length < 2 || nonNull.every((value) => value === nonNull[0])) return new Set();
  const best = lowerIsBetter ? Math.min(...nonNull) : Math.max(...nonNull);
  const winners = new Set<number>();
  values.forEach((value, index) => {
    if (value === best) winners.add(index);
  });
  return winners;
}

function playerName(player: Player): string {
  return player.displayName || `${player.firstName} ${player.lastName}`;
}

export const PlayerCompareModal: React.FC<PlayerCompareModalProps> = ({
  isOpen,
  onClose,
  playerA,
  playerB,
  players,
}) => {
  const [fixtureDifficulty, setFixtureDifficulty] = useState<Record<number, MetricValue>>({});
  const [isLoadingFdr, setIsLoadingFdr] = useState(false);

  const comparisonPlayers = (
    players && players.length > 0
      ? players
      : [playerA, playerB].filter((player): player is Player => Boolean(player))
  ).slice(0, MAX_COMPARISON_PLAYERS);
  const playerIdsKey = comparisonPlayers.map((player) => player.id).join(",");

  useEffect(() => {
    if (!isOpen || comparisonPlayers.length < 2) {
      setFixtureDifficulty({});
      return;
    }

    let cancelled = false;
    async function loadFixtureDifficulty() {
      setIsLoadingFdr(true);
      try {
        const responses = await Promise.all(
          comparisonPlayers.map((player) =>
            api
              .get<{ success: boolean; data: PlayerAnalytics }>(
                `/api/v1/players/${player.id}/analytics?horizon=5`
              )
              .catch(() => null)
          )
        );
        if (cancelled) return;
        const next: Record<number, MetricValue> = {};
        comparisonPlayers.forEach((player, index) => {
          next[player.id] = responses[index]?.data?.averageFdr ?? null;
        });
        setFixtureDifficulty(next);
      } finally {
        if (!cancelled) setIsLoadingFdr(false);
      }
    }
    void loadFixtureDifficulty();

    return () => {
      cancelled = true;
    };
    // The IDs key changes only when the selected players change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, playerIdsKey]);

  if (!isOpen || comparisonPlayers.length < 2) return null;

  const gridStyle = {
    gridTemplateColumns: `minmax(120px, 1.4fr) repeat(${comparisonPlayers.length}, minmax(0, 1fr))`,
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Compare players"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn"
    >
      <div className="relative w-full max-w-4xl bg-white border border-slate-200/90 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex items-center justify-between gap-4 bg-slate-50/70">
          <div>
            <h2 className="text-lg font-black text-slate-900 uppercase tracking-tight">
              Player Comparison Matrix
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {comparisonPlayers.length} players across 12 performance metrics
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comparison"
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <IconClose className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-auto">
          <div className="min-w-[560px]">
            <div
              className="grid border-b border-slate-100 bg-white"
              style={gridStyle}
            >
              <div className="p-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Metric
              </div>
              {comparisonPlayers.map((player, index) => (
                <div
                  key={player.id}
                  data-testid={`compare-player-${RESPONSE_LETTERS[index]}`}
                  className="p-3 sm:p-4 min-w-0 text-center border-l border-slate-100"
                >
                  <div className="mx-auto mb-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[10px] font-black text-white">
                    {RESPONSE_LETTERS[index]}
                  </div>
                  <div className="font-bold text-slate-900 text-xs sm:text-sm truncate">
                    {playerName(player)}
                  </div>
                  <div className="mt-1 flex items-center justify-center gap-1.5">
                    <PositionBadge position={player.position} />
                    <span className="text-[10px] font-mono text-slate-500">
                      {player.team?.shortName || `Team ${player.teamId}`}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="divide-y divide-slate-100">
              {METRIC_DEFINITIONS.map((metric) => {
                const values = comparisonPlayers.map((player) =>
                  metric.value(player, fixtureDifficulty[player.id] ?? null)
                );
                const winners = bestMetricIndexes(values, metric.lowerIsBetter);
                return (
                  <div key={metric.key} className="grid items-stretch text-xs" style={gridStyle}>
                    <div className="py-3 px-3 font-bold text-slate-600 bg-slate-50/60 flex items-center">
                      {metric.label}
                    </div>
                    {comparisonPlayers.map((player, index) => {
                      const letter = RESPONSE_LETTERS[index];
                      return (
                        <div
                          key={player.id}
                          data-testid={`cell-${metric.label}-${letter}`}
                          className={`py-3 px-2 sm:px-3 text-center font-mono font-bold border-l border-slate-100 flex items-center justify-center ${
                            winners.has(index)
                              ? "bg-emerald-50 text-emerald-700"
                              : "text-slate-700"
                          }`}
                        >
                          {metric.format(values[index], isLoadingFdr)}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PlayerCompareModal;
