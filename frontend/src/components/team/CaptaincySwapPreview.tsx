"use client";

import React from "react";
import { Button } from "@/components/ui/Button";
import { CaptaincySwapPreviewModel, captaincyPlayerName } from "@/lib/captaincyPreview";

export interface CaptaincySwapPreviewProps {
  preview: CaptaincySwapPreviewModel;
  isApplying?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const CaptaincySwapPreview: React.FC<CaptaincySwapPreviewProps> = ({
  preview,
  isApplying = false,
  onConfirm,
  onCancel,
}) => {
  const title = preview.isSwap
    ? "Captaincy swap preview"
    : preview.role === "captain"
      ? "Captaincy change preview"
      : "Vice-captaincy change preview";

  return (
    <section
      data-testid="captaincy-swap-preview"
      aria-live="polite"
      className={`rounded-2xl border p-4 sm:p-5 shadow-sm ${
        preview.isLocked
          ? "bg-rose-50 border-rose-200"
          : preview.valid
            ? "bg-amber-50 border-amber-200"
            : "bg-slate-50 border-slate-200"
      }`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
            {title}
          </div>
          <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-xs">
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Current</div>
              <div className="font-semibold text-slate-800">
                <span className="inline-flex h-5 w-5 mr-1 items-center justify-center rounded-full bg-amber-400 text-[10px] font-black text-slate-950">C</span>
                {captaincyPlayerName(preview.currentCaptain)}
              </div>
              <div className="font-semibold text-slate-800">
                <span className="inline-flex h-5 w-5 mr-1 items-center justify-center rounded-full bg-slate-300 text-[10px] font-black text-slate-950">V</span>
                {captaincyPlayerName(preview.currentViceCaptain)}
              </div>
            </div>
            <div aria-hidden="true" className="text-xl font-black text-amber-700">&rarr;</div>
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Proposed</div>
              <div className="font-semibold text-slate-900">
                <span className="inline-flex h-5 w-5 mr-1 items-center justify-center rounded-full bg-amber-400 text-[10px] font-black text-slate-950">C</span>
                {captaincyPlayerName(preview.proposedCaptain)}
              </div>
              <div className="font-semibold text-slate-900">
                <span className="inline-flex h-5 w-5 mr-1 items-center justify-center rounded-full bg-slate-300 text-[10px] font-black text-slate-950">V</span>
                {captaincyPlayerName(preview.proposedViceCaptain)}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:items-end">
          {preview.isLocked ? (
            <p data-testid="captaincy-lock-reason" className="max-w-xs text-xs font-semibold text-rose-700">
              {preview.lockReason}
            </p>
          ) : preview.errors.length > 0 ? (
            <ul className="max-w-xs text-xs text-rose-700 list-disc list-inside">
              {preview.errors.map((error) => <li key={error}>{error}</li>)}
            </ul>
          ) : (
            <p className="max-w-xs text-xs text-slate-600">
              {preview.changed
                ? "Confirm to apply this preview to your unsaved lineup."
                : "These armbands are already selected."}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={!preview.valid || preview.isLocked || isApplying}
              onClick={onConfirm}
              data-testid="confirm-captaincy-swap"
            >
              {isApplying ? "Applying..." : "Confirm swap"}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
};
