"use client";

import React, { useId } from "react";
import { IconSearch, IconX } from "@/components/ui/Icons";
import { MAX_STANDINGS_SEARCH_LENGTH } from "@/lib/standingsFilter";

export interface StandingsSearchBarProps {
  value: string;
  onChange: (nextValue: string) => void;
  totalCount: number;
  filteredCount: number;
  placeholder?: string;
  className?: string;
}

/**
 * Accessible search bar for filtering League Standings by manager username
 * or team/squad name (Issue #685).
 */
export const StandingsSearchBar: React.FC<StandingsSearchBarProps> = ({
  value,
  onChange,
  totalCount,
  filteredCount,
  placeholder = "Search manager or team...",
  className = "",
}) => {
  const inputId = useId();
  const hasQuery = value.trim().length > 0;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && value.length > 0) {
      event.preventDefault();
      onChange("");
    }
  };

  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-4 ${className}`}
      data-testid="standings-search-bar"
    >
      <div className="relative w-full sm:max-w-sm">
        <label htmlFor={inputId} className="sr-only">
          Search league standings by manager or team
        </label>
        <IconSearch
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
        />
        <input
          id={inputId}
          type="search"
          value={value}
          maxLength={MAX_STANDINGS_SEARCH_LENGTH}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Search managers or teams"
          data-testid="standings-search-input"
          autoComplete="off"
          spellCheck={false}
          className="w-full pl-9 pr-9 py-2 text-xs rounded-lg bg-slate-950/70 border border-pitch-border text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/40 transition-colors [&::-webkit-search-cancel-button]:appearance-none"
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label="Clear standings search"
            data-testid="standings-search-clear"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 transition-colors cursor-pointer"
          >
            <IconX className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div
        role="status"
        aria-live="polite"
        data-testid="standings-search-count"
        className="text-[11px] font-mono text-slate-400 shrink-0"
      >
        {hasQuery
          ? `Showing ${filteredCount} of ${totalCount} ${totalCount === 1 ? "manager" : "managers"}`
          : `${totalCount} ${totalCount === 1 ? "manager" : "managers"}`}
      </div>
    </div>
  );
};

export default StandingsSearchBar;
