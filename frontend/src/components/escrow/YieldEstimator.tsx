"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  COMPOUNDING_OPTIONS,
  MAX_PLATFORM_FEE_BPS,
  calculateEscrowYield,
  formatDurationDays,
  formatPercent,
  formatUsdc,
  validateEscrowYieldInput,
  type CompoundingFrequency,
  type EscrowYieldInput,
  type EscrowYieldProjection,
} from "@/lib/finance/escrowYield";
import { IconAlertCircle, IconShield, IconTrendingUp } from "@/components/ui/Icons";

export interface YieldEstimatorProps {
  defaultPrincipalUsdc?: number;
  defaultAnnualRatePercent?: number;
  defaultTermDays?: number;
  defaultElapsedDays?: number;
  defaultPlatformFeeBps?: number;
  defaultCompounding?: CompoundingFrequency;
  compact?: boolean;
  theme?: "light" | "dark";
  title?: string;
  showFullPageLink?: boolean;
  className?: string;
}

function envNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const DEFAULT_PRINCIPAL_USDC = envNumber(
  process.env.NEXT_PUBLIC_ESCROW_DEFAULT_PRINCIPAL,
  5000
);
const DEFAULT_ANNUAL_RATE_PERCENT = envNumber(
  process.env.NEXT_PUBLIC_ESCROW_DEFAULT_APY,
  8.5
);
const DEFAULT_TERM_DAYS = envNumber(
  process.env.NEXT_PUBLIC_ESCROW_DEFAULT_TERM_DAYS,
  90
);

function numberText(value: number): string {
  return Number.isFinite(value) ? String(value) : "";
}

export const YieldEstimator: React.FC<YieldEstimatorProps> = ({
  defaultPrincipalUsdc = DEFAULT_PRINCIPAL_USDC,
  defaultAnnualRatePercent = DEFAULT_ANNUAL_RATE_PERCENT,
  defaultTermDays = DEFAULT_TERM_DAYS,
  defaultElapsedDays = 30,
  defaultPlatformFeeBps = 500,
  defaultCompounding = "daily",
  compact = false,
  theme = "light",
  title = "Escrow yield estimator",
  showFullPageLink = true,
  className = "",
}) => {
  const [principal, setPrincipal] = useState(numberText(defaultPrincipalUsdc));
  const [rate, setRate] = useState(numberText(defaultAnnualRatePercent));
  const [termDays, setTermDays] = useState(numberText(defaultTermDays));
  const [elapsedDays, setElapsedDays] = useState(
    numberText(Math.min(defaultElapsedDays, Math.max(1, defaultTermDays)))
  );
  const [feeBps, setFeeBps] = useState(numberText(defaultPlatformFeeBps));
  const [compounding, setCompounding] =
    useState<CompoundingFrequency>(defaultCompounding);

  useEffect(() => {
    setPrincipal(numberText(defaultPrincipalUsdc));
  }, [defaultPrincipalUsdc]);

  useEffect(() => {
    setRate(numberText(defaultAnnualRatePercent));
  }, [defaultAnnualRatePercent]);

  useEffect(() => {
    setTermDays(numberText(defaultTermDays));
  }, [defaultTermDays]);

  useEffect(() => {
    setElapsedDays(numberText(Math.min(defaultElapsedDays, Math.max(1, defaultTermDays))));
  }, [defaultElapsedDays, defaultTermDays]);

  useEffect(() => {
    setFeeBps(numberText(defaultPlatformFeeBps));
  }, [defaultPlatformFeeBps]);

  const input: EscrowYieldInput = {
    principalUsdc: Number(principal),
    annualRatePercent: Number(rate),
    termDays: Number(termDays),
    elapsedDays: Number(elapsedDays),
    compounding,
    platformFeeBps: Number(feeBps),
  };

  const validation = validateEscrowYieldInput(input);
  const projection = useMemo<EscrowYieldProjection | null>(() => {
    try {
      return calculateEscrowYield({
        principalUsdc: Number(principal),
        annualRatePercent: Number(rate),
        termDays: Number(termDays),
        elapsedDays: Number(elapsedDays),
        compounding,
        platformFeeBps: Number(feeBps),
      });
    } catch {
      return null;
    }
  }, [principal, rate, termDays, elapsedDays, compounding, feeBps]);

  const isDark = theme === "dark";
  const surfaceClass = isDark
    ? "bg-slate-950/90 border-slate-800 text-white"
    : "bg-white border-slate-200/80 text-slate-900";
  const mutedClass = isDark ? "text-slate-400" : "text-slate-500";
  const subCardClass = isDark
    ? "bg-slate-900/80 border-slate-800"
    : "bg-slate-50 border-slate-200";
  const inputClass = isDark
    ? "border-slate-700 bg-slate-950 text-white focus:border-emerald-400"
    : "border-slate-200 bg-white text-slate-900 focus:border-[#37003c]";
  const labelClass = `text-[10px] font-bold uppercase tracking-wider ${
    isDark ? "text-slate-400" : "text-slate-500"
  }`;
  const sectionHeadingClass = `text-xs font-black uppercase tracking-wider ${
    isDark ? "text-white" : "text-slate-900"
  }`;
  const dividerClass = isDark ? "border-slate-800" : "border-slate-200";

  const sliderMax = Math.max(1, Math.min(3650, Math.round(Number(termDays) || 90)));
  const sliderValue = Math.max(
    0,
    Math.min(sliderMax, Math.round(Number(elapsedDays) || 0))
  );

  const updateTerm = (value: string) => {
    setTermDays(value);
    const parsedTerm = Number(value);
    const parsedElapsed = Number(elapsedDays);
    if (Number.isFinite(parsedTerm) && parsedTerm >= 1 && parsedElapsed > parsedTerm) {
      setElapsedDays(String(parsedTerm));
    }
  };

  const errors = Object.entries(validation.errors);

  return (
    <section
      className={`rounded-3xl border p-5 sm:p-6 shadow-sm space-y-5 ${surfaceClass} ${className}`}
      aria-label={title}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
              isDark
                ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                : "bg-emerald-50 text-emerald-700 border border-emerald-200"
            }`}
          >
            <IconTrendingUp className="h-5 w-5" />
          </span>
          <div>
            <h2 className={`text-sm sm:text-base font-black tracking-tight ${isDark ? "text-white" : "text-slate-900"}`}>
              {title}
            </h2>
            <p className={`mt-0.5 text-[11px] leading-relaxed ${mutedClass}`}>
              Model escrowed pool yield using a fixed rate, compounding schedule and the capped
              platform fee.
            </p>
          </div>
        </div>
        <span
          className={`self-start rounded-full px-2.5 py-1 text-[10px] font-black uppercase tracking-wider ${
            isDark
              ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
              : "bg-amber-50 text-amber-700 border border-amber-200"
          }`}
        >
          Estimate only
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label htmlFor="yield-principal" className={labelClass}>
            Escrow principal (USDC)
          </label>
          <input
            id="yield-principal"
            type="number"
            min={0}
            step="1"
            value={principal}
            onChange={(event) => setPrincipal(event.target.value)}
            aria-invalid={Boolean(validation.errors.principalUsdc)}
            className={`mt-1 w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold outline-none ${inputClass}`}
          />
        </div>

        <div>
          <label htmlFor="yield-rate" className={labelClass}>
            Nominal annual rate (%)
          </label>
          <div className="mt-1 flex items-center gap-2">
            <input
              id="yield-rate"
              type="number"
              min={0}
              max={1000}
              step="0.25"
              value={rate}
              onChange={(event) => setRate(event.target.value)}
              aria-invalid={Boolean(validation.errors.annualRatePercent)}
              className={`w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold outline-none ${inputClass}`}
            />
            <input
              type="range"
              min={0}
              max={25}
              step={0.25}
              value={Math.max(0, Math.min(25, Number(rate) || 0))}
              onChange={(event) => setRate(event.target.value)}
              aria-label="Adjust annual rate up to 25 percent"
              className="w-24 accent-emerald-500"
            />
          </div>
        </div>

        <div>
          <label htmlFor="yield-compounding" className={labelClass}>
            Compounding
          </label>
          <select
            id="yield-compounding"
            value={compounding}
            onChange={(event) =>
              setCompounding(event.target.value as CompoundingFrequency)
            }
            className={`mt-1 w-full rounded-xl border px-3 py-2 text-xs font-semibold outline-none ${inputClass}`}
          >
            {COMPOUNDING_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="yield-term" className={labelClass}>
            Escrow term (days)
          </label>
          <input
            id="yield-term"
            type="number"
            min={1}
            max={3650}
            step="1"
            value={termDays}
            onChange={(event) => updateTerm(event.target.value)}
            aria-invalid={Boolean(validation.errors.termDays)}
            className={`mt-1 w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold outline-none ${inputClass}`}
          />
        </div>

        <div>
          <label htmlFor="yield-fee" className={labelClass}>
            Platform fee (bps, max {MAX_PLATFORM_FEE_BPS})
          </label>
          <input
            id="yield-fee"
            type="number"
            min={0}
            max={MAX_PLATFORM_FEE_BPS}
            step="5"
            value={feeBps}
            onChange={(event) => setFeeBps(event.target.value)}
            aria-invalid={Boolean(validation.errors.platformFeeBps)}
            className={`mt-1 w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold outline-none ${inputClass}`}
          />
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="yield-elapsed" className={labelClass}>
              Elapsed time
            </label>
            <span className={`font-mono text-[11px] font-bold ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
              {formatDurationDays(Number(elapsedDays) || 0)}
            </span>
          </div>
          <input
            id="yield-elapsed-slider"
            type="range"
            min={0}
            max={sliderMax}
            step={1}
            value={sliderValue}
            onChange={(event) => setElapsedDays(event.target.value)}
            aria-label="Elapsed escrow days"
            className="mt-2 w-full accent-emerald-500"
          />
          <input
            id="yield-elapsed"
            type="number"
            min={0}
            max={sliderMax}
            step="1"
            value={elapsedDays}
            onChange={(event) => setElapsedDays(event.target.value)}
            aria-invalid={Boolean(validation.errors.elapsedDays)}
            className={`mt-1 w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold outline-none ${inputClass}`}
          />
        </div>
      </div>

      {errors.length > 0 && (
        <div
          role="alert"
          className={`rounded-xl border p-3 text-xs flex items-start gap-2 ${
            isDark
              ? "border-rose-500/40 bg-rose-950/30 text-rose-200"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          <IconAlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <ul className="space-y-0.5">
            {errors.map(([field, message]) => (
              <li key={field}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      {projection && (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className={`rounded-2xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Effective APY</div>
              <div className={`mt-1 font-mono text-lg font-black ${isDark ? "text-white" : "text-slate-900"}`}>
                {formatPercent(projection.effectiveApyPercent)}
              </div>
              <div className={`mt-0.5 text-[10px] ${mutedClass}`}>
                Net {formatPercent(projection.netApyPercent)} after fee
              </div>
            </div>
            <div className={`rounded-2xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Gross accrued</div>
              <div className={`mt-1 font-mono text-lg font-black ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
                +{formatUsdc(projection.grossAccruedYieldUsdc)}
              </div>
              <div className={`mt-0.5 text-[10px] ${mutedClass}`}>
                {formatDurationDays(projection.input.elapsedDays)} elapsed
              </div>
            </div>
            <div className={`rounded-2xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Platform fee</div>
              <div className={`mt-1 font-mono text-lg font-black ${isDark ? "text-amber-300" : "text-amber-700"}`}>
                -{formatUsdc(projection.platformFeeAccruedUsdc)}
              </div>
              <div className={`mt-0.5 text-[10px] ${mutedClass}`}>
                {projection.input.platformFeeBps} bps of yield
              </div>
            </div>
            <div className={`rounded-2xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Net accrued yield</div>
              <div className={`mt-1 font-mono text-lg font-black ${isDark ? "text-white" : "text-slate-900"}`}>
                +{formatUsdc(projection.netAccruedYieldUsdc)}
              </div>
              <div className={`mt-0.5 text-[10px] ${mutedClass}`}>
                Value {formatUsdc(projection.accruedTotalValueUsdc)} USDC
              </div>
            </div>
          </div>

          <div className={`rounded-2xl border p-4 space-y-3 ${subCardClass}`}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className={labelClass}>Accrued yield breakdown</div>
                <div className={`mt-0.5 text-[11px] ${mutedClass}`}>
                  {formatPercent(projection.elapsedFraction * 100)} of the escrow term has elapsed
                </div>
              </div>
              <div className={`font-mono text-xs font-black ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
                {formatUsdc(projection.accruedTotalValueUsdc)} USDC
              </div>
            </div>
            <div className={`h-2.5 w-full overflow-hidden rounded-full ${isDark ? "bg-slate-800" : "bg-slate-200"}`}>
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-[#00c97a] transition-all"
                style={{ width: `${Math.min(100, Math.max(0, projection.elapsedFraction * 100))}%` }}
              />
            </div>
            <dl className={`grid grid-cols-1 gap-x-6 gap-y-2 border-t pt-3 text-xs sm:grid-cols-2 ${dividerClass}`}>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Principal</dt>
                <dd className="font-mono font-bold">{formatUsdc(projection.input.principalUsdc)} USDC</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Gross yield accrued</dt>
                <dd className="font-mono font-bold">+{formatUsdc(projection.grossAccruedYieldUsdc)} USDC</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Platform fee accrued</dt>
                <dd className="font-mono font-bold">-{formatUsdc(projection.platformFeeAccruedUsdc)} USDC</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Net accrued yield</dt>
                <dd className={`font-mono font-black ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
                  +{formatUsdc(projection.netAccruedYieldUsdc)} USDC
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Projected total yield</dt>
                <dd className="font-mono font-bold">+{formatUsdc(projection.projectedNetYieldUsdc)} USDC</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className={mutedClass}>Remaining net yield</dt>
                <dd className="font-mono font-bold">+{formatUsdc(projection.remainingNetYieldUsdc)} USDC</dd>
              </div>
            </dl>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className={`rounded-xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Projected gross</div>
              <div className="mt-1 font-mono text-sm font-black">
                +{formatUsdc(projection.projectedGrossYieldUsdc)}
              </div>
            </div>
            <div className={`rounded-xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Projected fee</div>
              <div className="mt-1 font-mono text-sm font-black">
                -{formatUsdc(projection.projectedPlatformFeeUsdc)}
              </div>
            </div>
            <div className={`rounded-xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Projected total value</div>
              <div className={`mt-1 font-mono text-sm font-black ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
                {formatUsdc(projection.projectedTotalValueUsdc)}
              </div>
            </div>
            <div className={`rounded-xl border p-3 ${subCardClass}`}>
              <div className={labelClass}>Net accrual / day</div>
              <div className="mt-1 font-mono text-sm font-black">
                +{formatUsdc(projection.dailyNetAccrualUsdc)}
              </div>
            </div>
          </div>

          {!compact && (
            <div className={`overflow-hidden rounded-2xl border ${isDark ? "border-slate-800" : "border-slate-200"}`}>
              <div className={`px-4 py-3 border-b ${dividerClass} ${subCardClass}`}>
                <div className={labelClass}>Milestone schedule</div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className={isDark ? "bg-slate-900 text-slate-400" : "bg-slate-50 text-slate-500"}>
                    <tr>
                      <th className="px-4 py-2 font-bold uppercase tracking-wider">Milestone</th>
                      <th className="px-4 py-2 font-bold uppercase tracking-wider">Days</th>
                      <th className="px-4 py-2 text-right font-bold uppercase tracking-wider">Gross</th>
                      <th className="px-4 py-2 text-right font-bold uppercase tracking-wider">Fee</th>
                      <th className="px-4 py-2 text-right font-bold uppercase tracking-wider">Net</th>
                      <th className="px-4 py-2 text-right font-bold uppercase tracking-wider">Value</th>
                    </tr>
                  </thead>
                  <tbody className={isDark ? "divide-y divide-slate-800" : "divide-y divide-slate-100"}>
                    {projection.milestones.map((milestone) => (
                      <tr key={milestone.label}>
                        <td className="px-4 py-2.5 font-semibold">{milestone.label}</td>
                        <td className="px-4 py-2.5 font-mono">{formatDurationDays(milestone.days)}</td>
                        <td className="px-4 py-2.5 text-right font-mono">+{formatUsdc(milestone.grossYieldUsdc)}</td>
                        <td className="px-4 py-2.5 text-right font-mono">-{formatUsdc(milestone.platformFeeUsdc)}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">+{formatUsdc(milestone.netYieldUsdc)}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-black">{formatUsdc(milestone.totalValueUsdc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      <div className={`flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between ${dividerClass}`}>
        <p className={`flex items-start gap-1.5 text-[10px] leading-relaxed ${mutedClass}`}>
          <IconShield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
          Projection only. Actual yield depends on the deployed strategy, available liquidity and
          market conditions. The platform fee is capped at 5% of earned yield.
        </p>
        {showFullPageLink && (
          <Link
            href="/escrow/yield"
            className={`shrink-0 text-[11px] font-bold underline ${
              isDark ? "text-emerald-400 hover:text-emerald-300" : "text-emerald-700 hover:text-emerald-600"
            }`}
          >
            Open full estimator &rarr;
          </Link>
        )}
      </div>
    </section>
  );
};

export default YieldEstimator;
