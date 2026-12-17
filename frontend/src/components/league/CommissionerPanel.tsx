"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";

interface Settings {
  name: string;
  description: string | null;
  maxMembers: number;
  isPrivate: boolean;
  motwPotBps: number;
  status: string;
  currentMembers: number;
}

/** Creator-only league settings and email invites (#589, #596). The server enforces every rule. */
export function CommissionerPanel({ leagueId }: { leagueId: string }) {
  const base = `/api/v1/leagues/${encodeURIComponent(leagueId)}`;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ data: Settings }>(`${base}/settings`)
      .then((r) => setSettings(r.data))
      .catch((e) => setMessage(e.message));
  }, [base]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      setMessage(done);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  const set = (patch: Partial<Settings>) => setSettings((s) => s && { ...s, ...patch });
  const field = "w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white";
  const closed = settings?.status === "COMPLETED" || settings?.status === "CANCELLED";

  return (
    <section aria-label="Commissioner control panel" className="space-y-3 rounded-xl border border-pitch-border bg-pitch-surface p-5 text-xs text-slate-300">
      <h3 className="font-bold uppercase tracking-wider text-white">Commissioner panel</h3>
      {message && <p role="status" className="text-amber-200">{message}</p>}
      {settings && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const { name, description, maxMembers, isPrivate, motwPotBps } = settings;
            void run(
              () => api.patch(`${base}/settings`, { name, description: description ?? "", maxMembers, isPrivate, motwPotBps }),
              "Settings saved"
            );
          }}
        >
          <label className="block">Name<input className={field} required minLength={3} maxLength={50} value={settings.name} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="block">Description<textarea className={field} maxLength={500} value={settings.description ?? ""} onChange={(e) => set({ description: e.target.value })} /></label>
          <label className="block">Maximum members<input className={field} type="number" min={Math.max(2, settings.currentMembers)} max={100} value={settings.maxMembers} onChange={(e) => set({ maxMembers: Number(e.target.value) })} /></label>
          <label className="block">Manager of the Week side-pot (% of prize pool)<input className={field} type="number" min={0} max={50} step={1} value={settings.motwPotBps / 100} onChange={(e) => set({ motwPotBps: Math.round(Number(e.target.value) * 100) })} /></label>
          <label className="flex gap-2"><input type="checkbox" checked={settings.isPrivate} onChange={(e) => set({ isPrivate: e.target.checked })} />Private league</label>
          <button type="submit" disabled={busy || closed} className="rounded border border-emerald-600 px-3 py-1 text-white disabled:opacity-50">Save settings</button>
        </form>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.post(`${base}/invite`, { email }), "Invitation sent");
        }}
      >
        <input aria-label="Invite by email" placeholder="Invite by email" type="email" required className={field} value={email} onChange={(e) => setEmail(e.target.value)} />
        <button type="submit" disabled={busy || closed} className="rounded border border-slate-700 px-3 disabled:opacity-50">Invite</button>
      </form>
    </section>
  );
}
