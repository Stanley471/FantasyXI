"use client";

import React, { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { API_BASE_URL } from "@/lib/api";
import { availablePlayers, DraftState, draftSocketUrl, toggleQueue } from "@/lib/draftRoom";

export default function DraftRoomPage() {
  const { leagueId } = useParams<{ leagueId: string }>();
  const socket = useRef<WebSocket | null>(null);
  const [state, setState] = useState<DraftState | null>(null);
  const [me, setMe] = useState("");
  const [isCreator, setIsCreator] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let attempts = 0;
    function connect() {
      const token = localStorage.getItem("token");
      if (!token) return setError("Sign in to join the draft");
      const ws = new WebSocket(draftSocketUrl(API_BASE_URL, leagueId));
      socket.current = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
      ws.onmessage = (event) => {
        const frame = JSON.parse(event.data);
        if (frame.type === "state") {
          attempts = 0;
          setConnected(true);
          setMe(frame.userId);
          setIsCreator(frame.isCreator);
          setState(frame.state);
          setSeconds(frame.state?.remainingSeconds ?? 0);
        } else if (frame.type === "tick") {
          setSeconds(frame.remainingSeconds);
        } else if (frame.type === "error") {
          setError(frame.message);
        }
      };
      ws.onclose = (event) => {
        setConnected(false);
        if (closed) return;
        // 44xx codes are permanent (not signed in, not a member, no such league)
        if (event.code >= 4400 && event.code < 4500) return setError(`Cannot join the draft: ${event.reason}`);
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++));
      };
    }
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [leagueId]);

  function send(frame: Record<string, unknown>) {
    setError("");
    if (socket.current?.readyState !== WebSocket.OPEN) return setError("Reconnecting, please try again");
    socket.current.send(JSON.stringify(frame));
  }

  const button = (label: string, frame: Record<string, unknown>) => (
    <button type="button" className="rounded border px-3 py-1" onClick={() => send(frame)}>{label}</button>
  );
  const name = (id: number) => state?.players.find((p) => p.id === id)?.displayName ?? `#${id}`;
  const manager = (id: string) => (id === me ? "You" : `Manager ${(state?.participants.indexOf(id) ?? 0) + 1}`);
  const myTurn = state?.status === "IN_PROGRESS" && state.currentTurn?.squadId === me;

  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Snake draft room</h1>
      {!connected && !error && <p>Connecting…</p>}
      {error && <p role="alert" className="text-rose-600">{error}</p>}
      {connected && !state && <p>Waiting for the league creator to open the room.</p>}

      {isCreator && connected && (
        <div className="flex gap-2">
          {(!state || state.status === "CANCELLED") && button("Open room", { type: "create" })}
          {state?.status === "LOBBY" && button("Start", { type: "start" })}
          {state?.status === "IN_PROGRESS" && button("Pause", { type: "pause" })}
          {state?.status === "PAUSED" && button("Resume", { type: "resume" })}
          {state && !["COMPLETED", "CANCELLED"].includes(state.status) && button("Cancel", { type: "cancel" })}
        </div>
      )}

      {state && (
        <>
          <p aria-live="polite">
            {state.status}
            {state.currentTurn && ` · Round ${state.currentTurn.round}, pick ${state.currentTurn.pickNumber} · ${manager(state.currentTurn.squadId)} · ${seconds}s`}
          </p>

          <h2 className="font-semibold">Auto-pick queue</h2>
          {state.queue.length === 0 && <p>Empty: the best eligible player is picked if your timer expires.</p>}
          <ol className="list-decimal pl-5">
            {state.queue.map((id) => (
              <li key={id}>
                {name(id)}{state.picks.some((p) => p.playerId === id) && " (taken)"}{" "}
                {button("Remove", { type: "queue", playerIds: toggleQueue(state.queue, id) })}
              </li>
            ))}
          </ol>

          <input aria-label="Search players" placeholder="Search players" value={search} onChange={(e) => setSearch(e.target.value)} className="w-full rounded border px-3 py-1" />
          <ul>
            {availablePlayers(state, search).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <span>{p.displayName} · {p.position} · {p.totalPoints} pts</span>
                <span className="flex gap-2">
                  {button(state.queue.includes(p.id) ? "Unqueue" : "Queue", { type: "queue", playerIds: toggleQueue(state.queue, p.id) })}
                  {myTurn && button("Draft", { type: "pick", playerId: p.id })}
                </span>
              </li>
            ))}
          </ul>

          <h2 className="font-semibold">Picks</h2>
          <ol>
            {[...state.picks].sort((a, b) => a.pickNumber - b.pickNumber).map((p) => (
              <li key={p.pickNumber}>{p.pickNumber}. {manager(p.managerId)}: {name(p.playerId)}</li>
            ))}
          </ol>
        </>
      )}
    </main>
  );
}
