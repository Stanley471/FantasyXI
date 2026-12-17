/**
 * Snake draft room WebSocket: ws(s)://<api>/api/v1/leagues/:leagueId/draft/ws (#599)
 *
 *   client -> { type: "auth", token } first, then
 *             { type: "create", timePerPickSec? } | "start" | "pause" | "resume" | "cancel"  (league creator)
 *             { type: "pick", playerId } | { type: "queue", playerIds }
 *   server -> { type: "state", userId, isCreator, state } | { type: "tick", remainingSeconds }
 *             { type: "error", code, message }
 *
 * Rooms live in process memory: they do not survive a restart or span API instances.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { verifyAccessToken } from "../config/jwt.js";
import { prisma } from "../config/db.js";
import { accountErased } from "../services/privacy/accountStatus.js";
import { DraftRoom, DraftRoomError } from "../services/draft/draftRoomStateMachine.js";
import { NotYourTurnError, PlayerAlreadyDraftedError } from "../services/draft/draftService.js";

export const DRAFT_SOCKET_PATH = /^\/api(?:\/v1)?\/leagues\/([^/]+)\/draft\/ws$/;

async function loadLeague(leagueId: string) {
  const league = await prisma.league.findUnique({
    where: { id: leagueId },
    include: { members: { where: { status: "ACTIVE" }, orderBy: { joinedAt: "asc" } } },
  });
  return league && { creatorId: league.creatorId, memberIds: league.members.map((m) => m.userId) };
}

async function loadPlayers() {
  const players = await prisma.player.findMany({
    where: { isAvailable: true },
    orderBy: { totalPoints: "desc" },
  });
  return players.map((p) => ({
    id: p.id,
    displayName: p.displayName,
    position: p.position,
    price: Number(p.price),
    totalPoints: p.totalPoints,
  }));
}

export function attachDraftSocketServer(server: Server) {
  const allowedOrigin = process.env.FRONTEND_URL || "http://localhost:3000";
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  const rooms = new Map<string, DraftRoom>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = DRAFT_SOCKET_PATH.exec(new URL(req.url ?? "/", "http://localhost").pathname);
    if (!match) return; // other WebSocket servers handle their own paths
    if (req.headers.origin && req.headers.origin !== allowedOrigin) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => handle(ws, match[1]));
  };
  server.on("upgrade", onUpgrade);

  function handle(socket: WebSocket, leagueId: string): void {
    let userId: string | null = null;
    let isCreator = false;
    let unsubscribe: (() => void) | undefined;
    const send = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    };
    const sendState = () =>
      send({ type: "state", userId, isCreator, state: rooms.get(leagueId)?.snapshot(userId!) ?? null });
    const join = (room: DraftRoom) => {
      unsubscribe?.();
      unsubscribe = room.subscribe((event) => {
        if (event.type === "DRAFT_TIMER_TICK") send({ type: "tick", remainingSeconds: event.remainingSeconds });
        else if (event.type === "DRAFT_ERROR") send({ type: "error", code: "draft_error", message: event.message });
        else sendState();
      });
    };
    const authTimer = setTimeout(() => !userId && socket.close(4408, "auth_timeout"), 5_000);

    async function onFrame(frame: Record<string, unknown>): Promise<void> {
      if (!userId) {
        let candidate: string;
        try {
          if (frame.type !== "auth") throw new Error("auth required");
          candidate = verifyAccessToken(String(frame.token)).userId;
          if (!candidate || (await accountErased(candidate))) throw new Error("invalid user");
        } catch {
          return socket.close(4401, "unauthorized");
        }
        const league = await loadLeague(leagueId);
        if (!league) return socket.close(4404, "not_found");
        isCreator = league.creatorId === candidate;
        if (!isCreator && !league.memberIds.includes(candidate)) return socket.close(4403, "forbidden");
        if (socket.readyState !== WebSocket.OPEN) return;
        userId = candidate;
        const existing = rooms.get(leagueId);
        if (existing) join(existing);
        waiting.add(entry);
        return sendState();
      }

      let room = rooms.get(leagueId);
      if (frame.type === "create") {
        if (!isCreator) throw new DraftRoomError("Only the league creator can do that", "forbidden");
        const league = await loadLeague(leagueId);
        const players = await loadPlayers();
        const current = rooms.get(leagueId);
        if (current && current.status !== "CANCELLED") {
          throw new DraftRoomError("A draft room already exists", "exists");
        }
        const created = new DraftRoom({
          leagueId,
          participants: league?.memberIds ?? [],
          availablePlayers: players,
          timePerPickSec: frame.timePerPickSec === undefined ? undefined : Number(frame.timePerPickSec),
        });
        rooms.set(leagueId, created);
        for (const peer of waiting) if (peer.leagueId === leagueId) peer.attach(created);
        return;
      }
      if (!room) throw new DraftRoomError("The draft room has not been opened", "no_room");
      switch (frame.type) {
        case "start":
        case "pause":
        case "resume":
        case "cancel":
          if (!isCreator) throw new DraftRoomError("Only the league creator can do that", "forbidden");
          return room[frame.type]();
        case "pick":
          await room.pick(userId, Number(frame.playerId));
          return; // the room event pushes fresh state to everyone
        case "queue":
          room.setQueue(userId, frame.playerIds);
          return sendState();
        default:
          throw new DraftRoomError("Unknown frame type", "bad_request");
      }
    }

    const entry = {
      leagueId,
      attach: (room: DraftRoom) => {
        join(room);
        sendState();
      },
    };

    socket.on("message", (data) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(data.toString());
        if (!frame || typeof frame !== "object") throw new Error();
      } catch {
        return send({ type: "error", code: "bad_request", message: "Frames must be JSON objects" });
      }
      onFrame(frame).catch((error) => {
        const known =
          error instanceof DraftRoomError ||
          error instanceof NotYourTurnError ||
          error instanceof PlayerAlreadyDraftedError ||
          /quota exceeded|not found in available|already completed/.test(error?.message);
        if (!known) console.error("[draft] Request failed:", error);
        send({
          type: "error",
          code: error instanceof DraftRoomError ? error.code : "rejected",
          message: known ? error.message : "Request failed",
        });
      });
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      unsubscribe?.();
      waiting.delete(entry);
    });
    socket.on("error", () => socket.terminate());
  }

  const waiting = new Set<{ leagueId: string; attach: (room: DraftRoom) => void }>();

  return {
    close(): void {
      server.off("upgrade", onUpgrade);
      for (const socket of wss.clients) socket.close(1001, "Server shutting down");
      wss.close();
    },
  };
}
