/** Career aggregation for the public manager profile (#586). */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";
import { canSeeRealName } from "../privacy/displayName.js";

export class CareerError extends Error {
  constructor(message: string, public status = 404) {
    super(message);
    this.name = "CareerError";
  }
}

export interface Finish {
  leagueId: string;
  leagueName: string;
  season: string;
  rank: number;
  participants: number;
  points: number;
  entryFee: number;
}

export interface SeasonSummary {
  season: string;
  leagues: number;
  titles: number;
  podiums: number;
  bestRank: number;
  points: number;
}

/** Only finishes with a recorded rank count towards the rank statistics */
export function buildCareer(finishes: Finish[]) {
  const seasons = new Map<string, SeasonSummary>();
  for (const f of finishes) {
    const s = seasons.get(f.season) ?? { season: f.season, leagues: 0, titles: 0, podiums: 0, bestRank: Infinity, points: 0 };
    s.leagues++;
    s.titles += f.rank === 1 ? 1 : 0;
    s.podiums += f.rank <= 3 ? 1 : 0;
    s.bestRank = Math.min(s.bestRank, f.rank);
    s.points += f.points;
    seasons.set(f.season, s);
  }
  const bySeason = [...seasons.values()].sort((a, b) => b.season.localeCompare(a.season));
  return {
    totals: {
      leagues: finishes.length,
      titles: finishes.filter((f) => f.rank === 1).length,
      podiums: finishes.filter((f) => f.rank <= 3).length,
      bestRank: finishes.length ? Math.min(...finishes.map((f) => f.rank)) : null,
      averageRank: finishes.length ? Math.round((finishes.reduce((n, f) => n + f.rank, 0) / finishes.length) * 10) / 10 : null,
      points: finishes.reduce((n, f) => n + f.points, 0),
    },
    seasons: bySeason.map((s) => ({ ...s, bestRank: s.bestRank === Infinity ? null : s.bestRank })),
    finishes: [...finishes].sort((a, b) => b.season.localeCompare(a.season) || a.rank - b.rank),
  };
}

export async function getManagerCareer(userId: string, viewer?: { id?: string; role?: string } | null) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, isAnonymous: true, createdAt: true },
  });
  // Anonymous managers are not linkable across leagues, and unknown ids look the same
  if (!user || (user.isAnonymous && !canSeeRealName(user.id, viewer as any))) {
    throw new CareerError("Manager not found");
  }
  const isSelf = viewer?.id === user.id;
  const rows = await prisma.leagueMember.findMany({
    where: {
      userId,
      status: "ACTIVE",
      rank: { not: null },
      league: { status: "COMPLETED", ...(isSelf ? {} : { isPrivate: false }) },
    },
    include: { league: { include: { startGameweek: { select: { season: true } } } } },
    orderBy: { league: { updatedAt: "desc" } },
    take: 500,
  });
  const finishes: Finish[] = rows.map((m) => ({
    leagueId: m.leagueId,
    leagueName: m.league.name,
    season: m.league.startGameweek.season,
    rank: m.rank!,
    participants: m.league.currentMembers,
    points: m.totalPoints,
    entryFee: Number(m.league.entryFee),
  }));
  return { manager: { id: user.id, username: user.username, joinedAt: user.createdAt.toISOString() }, ...buildCareer(finishes) };
}

export async function managerCareer(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json({ success: true, data: await getManagerCareer(String(req.params.userId), req.user) });
  } catch (error) {
    if (error instanceof CareerError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
