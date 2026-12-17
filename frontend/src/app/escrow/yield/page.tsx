import type { Metadata } from "next";
import Link from "next/link";
import YieldEstimator from "@/components/escrow/YieldEstimator";
import {
  IconChevronLeft,
  IconShield,
  IconTrendingUp,
  IconChart,
} from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "Escrow Yield Estimator | FantasyXI",
  description:
    "Estimate yield bearing escrow returns, compounding effects, accrued yield and platform fees for FantasyXI competitions.",
};

const MODEL_POINTS = [
  "Choose daily, weekly, monthly, quarterly, yearly or continuous compounding.",
  "Compare gross yield with net yield after the platform fee is applied.",
  "Adjust the elapsed term to inspect accrued yield and the remaining projection.",
  "The escrow term and nominal rate are bounded to keep inputs practical and valid.",
];

const FEE_POINTS = [
  "The platform fee is calculated only on earned yield, not on the escrow principal.",
  "Fees are hard capped at 500 basis points, which is 5% of earned yield.",
  "The selected fee rate is applied consistently to accrued and projected yield.",
  "Actual settlements depend on the deployed strategy, liquidity and market conditions.",
];

export default function EscrowYieldPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 transition-colors hover:text-[#37003c]"
        >
          <IconChevronLeft className="h-4 w-4" />
          Back to dashboard
        </Link>
      </div>

      <header className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#37003c] via-[#4d0c5a] to-[#23002a] p-6 text-white shadow-lg sm:p-8">
        <div className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full bg-[#00ff87]/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-16 left-1/3 h-40 w-40 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="relative space-y-4">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-emerald-300">
            <IconTrendingUp className="h-3.5 w-3.5" />
            Yield bearing escrow
          </span>
          <div className="max-w-3xl space-y-2">
            <h1 className="text-2xl font-black uppercase tracking-tight sm:text-3xl">
              Escrow yield estimator
            </h1>
            <p className="text-xs leading-relaxed text-slate-300 sm:text-sm">
              Explore how compounding and the capped platform fee affect escrowed league
              pools. Adjust the principal, rate and timeline to see accrued yield, net returns
              and a milestone schedule.
            </p>
          </div>
          <div className="grid gap-3 pt-2 sm:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                Compounding aware
              </div>
              <div className="mt-1 text-xs text-slate-200">
                Compare discrete schedules with continuous compounding.
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                Fee transparent
              </div>
              <div className="mt-1 text-xs text-slate-200">
                Gross yield, platform fee and net yield are shown separately.
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                Time aware
              </div>
              <div className="mt-1 text-xs text-slate-200">
                Inspect progress at any elapsed day within the escrow term.
              </div>
            </div>
          </div>
        </div>
      </header>

      <YieldEstimator
        title="Project escrow yield"
        showFullPageLink={false}
      />

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700">
              <IconChart className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-900">
              What the estimator models
            </h2>
          </div>
          <ul className="mt-4 space-y-2.5 text-xs leading-relaxed text-slate-600">
            {MODEL_POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700">
              <IconShield className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-900">
              How the platform fee applies
            </h2>
          </div>
          <ul className="mt-4 space-y-2.5 text-xs leading-relaxed text-slate-600">
            {FEE_POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900">
        Projections are illustrative only. They are not guarantees of future returns and do not
        alter the on-chain escrow balances shown in your league.
      </div>
    </div>
  );
}
