"use client";

import React, { useEffect } from "react";
import { Button } from "@/components/ui/Button";

interface Props {
  isOpen: boolean;
  leagueName: string;
  /** True once the league has started. */
  isActive: boolean;
  entryFee: number;
  /** True when the member's entry fee is already in escrow. */
  hasPaid: boolean;
  isLeaving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const LeaveLeagueModal: React.FC<Props> = ({
  isOpen,
  leagueName,
  isActive,
  entryFee,
  hasPaid,
  isLeaving,
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;
  const locked = entryFee > 0 && hasPaid;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="leave-league-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4">
        <h2 id="leave-league-title" className="text-base font-black text-white">
          Leave {leagueName}?
        </h2>
        <p className="text-xs text-slate-300">
          {locked
            ? `Your ${entryFee} USDC entry fee is held in escrow, so you cannot leave this league.`
            : isActive
              ? "This league is already under way. You will drop out of the competition and cannot rejoin."
              : entryFee > 0
                ? "This is a paid league. You have not paid yet, so you will give up your place without being charged."
                : "You will give up your place in this league."}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={isLeaving}>
            Stay
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={onConfirm}
            disabled={locked || isLeaving}
            isLoading={isLeaving}
          >
            Leave League
          </Button>
        </div>
      </div>
    </div>
  );
};

export default LeaveLeagueModal;
