/**
 * League activity feed (#587): transfers and chips, derived from the source
 * tables and revealed only once that gameweek's deadline has passed, so nothing
 * leaks a rival's plans and nothing can drift out of sync.
 */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";
import { displayUsername, type PrivacyViewer } from "../privacy/displayName.js";

export type ActivityType = "transfer" | "chip";

export interface Activity {
  id: string;
  type: ActivityType;
  at: string;
  gameweek: string;
  userId: string;
  username: string;
  squadName: string;
  playerIn?: string;
  playerOut?: string;
  pointsCost?: number;
  chip?: string;
}

export class ActivityError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "ActivityError";
  }
}

interface Cursor {
  at: Date;
  type: ActivityType;
  id: number;
}

export function parseCursor(raw: unknown): Cursor | undefined {
  if (raw === undefined) return undefined;
  const [at, type, id] = String(raw).split("_");
  const cursor = { at: new Date(at), type: type as ActivityType, id: Number(id) };
  if (Number.isNaN(cursor.at.getTime()) || !["transfer", "chip"].includes(type) || !Number.isInteger(cursor.id)) {
    throw new ActivityError("Invalid cursor");
  }
  return cursor;
}

/** Newest first; ties broken by type then numeric id so paging never skips or repeats */
function compare(a: Activity, b: Activity): number {
  return b.at.localeCompare(a.at) || a.type.localeCompare(b.type) || Number(b.id.split("-")[1]) - Number(a.id.split("-")[1]);
}

/** Rows of `type` that come after the cursor in feed order */
function after(cursor: Cursor | undefined, type: ActivityType, field: "timestamp" | "usedAt") {
  if (!cursor) return {};
  if (type === cursor.type) {
    return { OR: [{ [field]: { lt: cursor.at } }, { [field]: cursor.at, id: { lt: cursor.id } }] };
  }
  return { [field]: type > cursor.type ? { lte: cursor.at } : { lt: cursor.at } };
}

export async function getLeagueActivity(
  leagueId: string,
  viewer: PrivacyViewer & { id: string },
  options: { type?: unknown; before?: unknown; limit?: unknown } = {},
  now = new Date()
): Promise<{ items: Activity[]; nextCursor: string | null }> {
  const type = options.type ?? "all";
  if (type !== "all" && type !== "transfer" && type !== "chip") {
    throw new ActivityError("type must be all, transfer or chip");
  }
  const limit = options.limit === undefined ? 30 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ActivityError("limit must be 1-100");
  const cursor = parseCursor(options.before);

  const league = await prisma.league.findUnique({
    where: { id: leagueId },
    include: { members: { include: { user: true, squad: true } } },
  });
  if (!league) throw new ActivityError("League not found", 404);
  const members = league.members.filter((m) => m.status === "ACTIVE");
  if (league.creatorId !== viewer.id && !members.some((m) => m.userId === viewer.id)) {
    throw new ActivityError("Only league members can see this feed", 403);
  }

  const bySquad = new Map(members.map((m) => [m.squadId, m]));
  const where = {
    squadId: { in: [...bySquad.keys()] },
    gameweek: { deadline: { lte: now }, id: { gte: league.startGameweekId, lte: league.endGameweekId } },
  };
  const [transfers, chips] = await Promise.all([
    type === "chip"
      ? []
      : prisma.squadTransfer.findMany({
          where: { ...where, ...after(cursor, "transfer", "timestamp") },
          include: { playerIn: true, playerOut: true, gameweek: true },
          orderBy: [{ timestamp: "desc" }, { id: "desc" }],
          take: limit + 1,
        }),
    type === "transfer"
      ? []
      : prisma.squadChipUsage.findMany({
          where: { ...where, cancelledAt: null, ...after(cursor, "chip", "usedAt") },
          include: { gameweek: true },
          orderBy: [{ usedAt: "desc" }, { id: "desc" }],
          take: limit + 1,
        }),
  ]);

  const who = (squadId: string) => {
    const m = bySquad.get(squadId)!;
    return {
      userId: m.userId,
      username: displayUsername({ id: m.userId, username: m.user.username, isAnonymous: m.user.isAnonymous }, viewer),
      squadName: m.squad.name,
    };
  };
  const all: Activity[] = [
    ...transfers.map((t) => ({
      id: `transfer-${t.id}`,
      type: "transfer" as const,
      at: t.timestamp.toISOString(),
      gameweek: t.gameweek.name,
      ...who(t.squadId),
      playerIn: t.playerIn.displayName,
      playerOut: t.playerOut.displayName,
      pointsCost: t.pointsCost,
    })),
    ...chips.map((c) => ({
      id: `chip-${c.id}`,
      type: "chip" as const,
      at: c.usedAt.toISOString(),
      gameweek: c.gameweek.name,
      ...who(c.squadId),
      chip: c.chipType,
    })),
  ].sort(compare);

  const items = all.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: all.length > limit && last ? `${last.at}_${last.type}_${last.id.split("-")[1]}` : null,
  };
}

export async function leagueActivity(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await getLeagueActivity(String(req.params.leagueId), req.user!, req.query);
    res.json({ success: true, data: data.items, meta: { nextCursor: data.nextCursor } });
  } catch (error) {
    if (error instanceof ActivityError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
