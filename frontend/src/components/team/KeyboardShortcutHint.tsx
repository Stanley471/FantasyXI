"use client";

import React from "react";

export const SQUAD_SHORTCUTS = {
  transferOut: { keys: "T", ariaKeyShortcuts: "t", label: "Open transfer" },
  searchPlayers: { keys: "/", ariaKeyShortcuts: "/", label: "Focus search" },
  autoPick: { keys: "A", ariaKeyShortcuts: "a", label: "Auto-pick squad" },
  saveSquad: {
    keys: "Ctrl+S",
    ariaKeyShortcuts: "Control+s Meta+s",
    label: "Save squad",
  },
  makeCaptain: { keys: "C", ariaKeyShortcuts: "c", label: "Make captain" },
  makeViceCaptain: {
    keys: "V",
    ariaKeyShortcuts: "v",
    label: "Make vice-captain",
  },
  closeModal: { keys: "Esc", ariaKeyShortcuts: "Escape", label: "Close" },
} as const;

/**
 * Returns true when a keyboard event originates from an editable form control
 * so single-key squad shortcuts never interfere with typing.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export interface KeyboardShortcutHintProps {
  keys: string;
  variant?: "light" | "emerald" | "dark";
  hideOnMobile?: boolean;
  className?: string;
}

/**
 * Compact `<kbd>` shortcut badge rendered inside or alongside Squad Transfer
 * and Formation controls.
 */
export const KeyboardShortcutHint: React.FC<KeyboardShortcutHintProps> = ({
  keys,
  variant = "light",
  hideOnMobile = false,
  className = "",
}) => {
  const toneClasses =
    variant === "dark"
      ? "border-white/25 bg-white/15 text-white"
      : variant === "emerald"
        ? "border-emerald-300/90 bg-emerald-100/80 text-emerald-900"
        : "border-slate-300 bg-slate-100 text-slate-600";

  const responsiveClass = hideOnMobile ? "hidden sm:inline-flex" : "inline-flex";

  return (
    <kbd
      aria-hidden="true"
      data-testid="shortcut-hint"
      className={`${responsiveClass} items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight ${toneClasses} ${className}`}
    >
      {keys}
    </kbd>
  );
};
