import Link from "next/link";
import { FantasyXILogo } from "@/components/ui/FantasyXILogo";

export default function NotFound() {
  return (
    <main className="min-h-[70vh] flex items-center justify-center px-6 py-16">
      <section className="fxi-card w-full max-w-xl p-8 text-center sm:p-12" aria-labelledby="not-found-title">
        <div className="mx-auto mb-8 flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--fxi-primary-subtle)] text-3xl font-black text-[var(--fxi-primary)]">
          404
        </div>
        <p className="mb-3 text-xs font-black uppercase tracking-[0.24em] text-[var(--fxi-success)]">Offside</p>
        <h1 id="not-found-title" className="text-3xl font-black tracking-tight text-[var(--fxi-foreground)] sm:text-4xl">
          This page is out of play
        </h1>
        <p className="mx-auto mt-4 max-w-md text-sm leading-6 text-[var(--fxi-foreground-secondary)]">
          The page you’re looking for may have moved, or the link may have been mistimed.
        </p>
        <Link
          href="/"
          className="mt-8 inline-flex items-center justify-center rounded-xl bg-[var(--fxi-primary)] px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--fxi-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--fxi-focus-ring)] focus:ring-offset-2"
        >
          Back to FantasyXI
        </Link>
        <div className="mt-10 flex justify-center opacity-80">
          <FantasyXILogo className="h-8 w-auto" size={32} showText={false} />
        </div>
      </section>
    </main>
  );
}
