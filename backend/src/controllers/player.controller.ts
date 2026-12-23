import { Request, Response, NextFunction } from "express";
import { prisma } from "../config/db.js";
import { Position } from "../types/index.js";
import {
  playerAnalyticsEngine,
  PlayerNotFoundError,
} from "../services/analytics/playerAnalyticsEngine.js";
import { ownershipStatsService } from "../services/analytics/ownershipStatsService.js";
import { marketTrendService } from "../services/fpl/marketTrendService.js";
import {
  InvalidPlayerComparisonError,
  PlayerComparisonNotFoundError,
  PlayerComparisonService,
  playerComparisonService,
} from "../services/fpl/playerComparisonService.js";
import {
  xpProjectionService,
  type CanonicalPosition,
  type PlayerXPProjection,
} from "../services/fpl/xpProjectionEngine.js";
import { gameweekBreakdown } from "../services/fpl/playerPointsBreakdown.js";

export async function getMarketTrends(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const requested = Number(req.query.windowHours ?? 6);
    const windowHours = Number.isFinite(requested) ? Math.min(24, Math.max(1, requested)) : 6;
    res.json({ success: true, data: await marketTrendService.getTrends(new Date(), windowHours) });
  } catch (error) {
    next(error);
  }
}

/**
 * Player Controller.
 *
 * Provides endpoints for searching, filtering, and retrieving footballer data.
 *
 * Laravel equivalent: Like app/Http/Controllers/PlayerController.php using
 * Player::with('team')->when(...)->paginate().
 */

export async function getPlayers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const {
      search,
      position,
      teamId,
      minPrice,
      maxPrice,
      isAvailable,
      priceChanged,
      sortBy = "totalPoints",
      sortOrder = "desc",
      page = "1",
      limit = "50",
    } = req.query;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    // Build Prisma where filter
    const where: any = {};

    if (search && typeof search === "string" && search.trim().length > 0) {
      where.OR = [
        { displayName: { contains: search.trim(), mode: "insensitive" } },
        { firstName: { contains: search.trim(), mode: "insensitive" } },
        { lastName: { contains: search.trim(), mode: "insensitive" } },
      ];
    }

    if (position && typeof position === "string" && position in Position) {
      where.position = position as Position;
    }

    if (teamId) {
      const parsedTeamId = parseInt(teamId as string, 10);
      if (!isNaN(parsedTeamId)) {
        where.teamId = parsedTeamId;
      }
    }

    if (minPrice || maxPrice) {
      where.price = {};
      if (minPrice) {
        where.price.gte = parseFloat(minPrice as string);
      }
      if (maxPrice) {
        where.price.lte = parseFloat(maxPrice as string);
      }
    }

    if (isAvailable !== undefined) {
      where.isAvailable = isAvailable === "true";
    }

    if (priceChanged === "true") {
      where.priceChanges = { some: { changedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } };
    }

    // Build orderBy
    const allowedSortFields = [
      "price",
      "totalPoints",
      "minutesPlayed",
      "goalsScored",
      "assists",
      "cleanSheets",
      "form",
    ];
    const sortField = allowedSortFields.includes(sortBy as string)
      ? (sortBy as string)
      : "totalPoints";
    const orderDirection = sortOrder === "asc" ? "asc" : "desc";

    const [players, total] = await Promise.all([
      prisma.player.findMany({
        where,
        include: {
          team: {
            select: {
              id: true,
              fplId: true,
              name: true,
              shortName: true,
              logoUrl: true,
            },
          },
          priceChanges: {
            where: { changedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
            orderBy: { changedAt: "desc" },
            take: 1,
            select: { diff: true, changedAt: true },
          },
        },
        orderBy: { [sortField]: orderDirection },
        skip,
        take: limitNum,
      }),
      prisma.player.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limitNum);
    const nextPage = pageNum < totalPages ? pageNum + 1 : null;
    const prevPage = pageNum > 1 && pageNum <= totalPages + 1 ? pageNum - 1 : null;

    res.json({
      success: true,
      data: players.map(({ priceChanges, ...player }) => ({
        ...player,
        priceDelta: priceChanges[0] ? Number(priceChanges[0].diff) : 0,
        priceChangedAt: priceChanges[0]?.changedAt ?? null,
      })),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalCount: total,
        totalPages,
        nextPage,
        prevPage,
        hasNextPage: nextPage !== null,
        hasPrevPage: pageNum > 1,
      },
    });
  } catch (error) {
    next(error);
  }
}

/** Fetches gameweek statistics for up to 50 players in one database query. */
export async function batchPlayerStats(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { playerIds, gameweekId } = req.body ?? {};
    if (
      !Array.isArray(playerIds) ||
      playerIds.length > 50 ||
      !playerIds.every((id) => Number.isSafeInteger(id) && id > 0) ||
      !Number.isSafeInteger(gameweekId) ||
      gameweekId <= 0
    ) {
      res.status(400).json({
        success: false,
        message: "playerIds must contain at most 50 positive integers and gameweekId must be a positive integer",
      });
      return;
    }

    const stats = await prisma.playerGameweekStats.findMany({
      where: { playerId: { in: playerIds }, gameweekId },
    });

    res.json({
      success: true,
      data: stats,
      byPlayerId: Object.fromEntries(stats.map((stat) => [stat.playerId, stat])),
    });
  } catch (error) {
    next(error);
  }
}

export async function getPlayerById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid player ID",
      });
      return;
    }

    const player = await prisma.player.findUnique({
      where: { id },
      include: {
        team: true,
        gameweekStats: {
          include: { gameweek: true },
          orderBy: { gameweekId: "desc" },
          take: 10,
        },
      },
    });

    if (!player) {
      res.status(404).json({
        success: false,
        message: `Player with ID ${id} not found`,
      });
      return;
    }

    res.json({
      success: true,
      data: player,
    });
  } catch (error) {
    next(error);
  }
}

interface CachedStats {
  timestamp: number;
  data: {
    totalSquads: number;
    topOwned: Array<{
      id: number;
      displayName: string;
      position: string;
      teamName: string;
      price: number;
      totalPoints: number;
      selectedCount: number;
      selectedByPercent: number;
      ppm: number;
    }>;
    ownershipVsPrice: Array<{
      id: number;
      displayName: string;
      position: string;
      teamName: string;
      price: number;
      totalPoints: number;
      selectedCount: number;
      selectedByPercent: number;
      ppm: number;
    }>;
  };
}

let statsCache: CachedStats | null = null;
const CACHE_TTL_MS = 60 * 1000;

export function clearOwnershipStatsCache(): void {
  statsCache = null;
}

export async function getPlayerOwnershipStats(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const now = Date.now();
    if (statsCache && now - statsCache.timestamp < CACHE_TTL_MS) {
      res.json({
        success: true,
        data: statsCache.data,
        cached: true,
      });
      return;
    }

    const totalSquads = await prisma.squad.count();
    const players = await prisma.player.findMany({
      include: {
        team: { select: { name: true, shortName: true } },
        _count: { select: { squadPlayers: true } },
      },
    });

    const formatted = players.map((p) => {
      const priceNum = typeof p.price === "number" ? p.price : parseFloat(p.price.toString()) || 1.0;
      const selectedCount = p._count?.squadPlayers || 0;
      const selectedByPercent =
        totalSquads > 0
          ? parseFloat(((selectedCount / totalSquads) * 100).toFixed(1))
          : p.selectedByPercent
          ? parseFloat(p.selectedByPercent.toString())
          : 0;
      const ppm = priceNum > 0 ? parseFloat((p.totalPoints / priceNum).toFixed(2)) : 0;

      return {
        id: p.id,
        displayName: p.displayName,
        position: p.position,
        teamName: p.team?.name || p.team?.shortName || "Unknown",
        price: priceNum,
        totalPoints: p.totalPoints,
        selectedCount,
        selectedByPercent,
        ppm,
      };
    });

    const topOwned = [...formatted]
      .sort((a, b) => b.selectedByPercent - a.selectedByPercent)
      .slice(0, 20);
    const ownershipVsPrice = [...formatted].sort((a, b) => b.totalPoints - a.totalPoints);

    const resultData = {
      totalSquads,
      topOwned,
      ownershipVsPrice,
    };

    statsCache = {
      timestamp: now,
      data: resultData,
    };

    res.json({
      success: true,
      data: resultData,
      cached: false,
    });
  } catch (error) {
    next(error);
  }
}


/**
 * GET /api/v1/players/compare?ids=1,2,3,4
 * Compares two to four players across the twelve core FPL metrics.
 */
export async function comparePlayers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawIds = req.query.ids ?? req.query.playerIds;
    const ids = PlayerComparisonService.normalizeIds(rawIds);
    const result = await playerComparisonService.compare(ids);
    res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof InvalidPlayerComparisonError) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof PlayerComparisonNotFoundError) {
      res.status(404).json({ success: false, message: error.message, missingIds: error.missingIds });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/players/:id/analytics?horizon=5
 * Expected points (xP) and fixture difficulty (FDR 1-5) for upcoming gameweeks.
 */
export async function getPlayerAnalytics(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json({ success: false, message: "Invalid player ID" });
      return;
    }
    const horizonParam = req.query.horizon;
    const horizon = horizonParam === undefined ? 5 : parseInt(String(horizonParam), 10);
    if (isNaN(horizon) || horizon < 1 || horizon > 10) {
      res.status(400).json({ success: false, message: "horizon must be between 1 and 10" });
      return;
    }

    const analytics = await playerAnalyticsEngine.getPlayerAnalytics(id, horizon);
    res.status(200).json({ success: true, data: analytics });
  } catch (error) {
    if (error instanceof PlayerNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

function parseProjectionHorizon(value: unknown): number | null {
  if (value === undefined) return 5;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10) return null;
  return parsed;
}

function parseProjectionPosition(value: unknown): CanonicalPosition | null | "invalid" {
  if (value === undefined || value === null || value === "") return null;
  const normalized = String(value).toUpperCase();
  if (["GKP", "DEF", "MID", "FWD"].includes(normalized)) {
    return normalized as CanonicalPosition;
  }
  return "invalid";
}

/**
 * GET /api/v1/players/:id/xp-projection?horizon=5
 * ICT-driven expected points projection for one player across upcoming gameweeks.
 */
export async function getPlayerXPProjection(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const playerId = Number(req.params.id);
    if (!Number.isInteger(playerId) || playerId < 1) {
      res.status(400).json({ success: false, message: "Invalid player ID" });
      return;
    }

    const horizon = parseProjectionHorizon(req.query.horizon);
    if (horizon === null) {
      res.status(400).json({ success: false, message: "horizon must be between 1 and 10" });
      return;
    }

    const projection = await xpProjectionService.projectPlayer(playerId, horizon);
    if (!projection) {
      res.status(404).json({
        success: false,
        message: `Player with ID ${playerId} not found`,
      });
      return;
    }

    res.status(200).json({ success: true, data: projection });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/players/xp-projections?gameweekId=1&position=MID&limit=100&minExpectedMinutes=0
 * Ranked expected points projections for every available player in one gameweek.
 */
export async function getGameweekXPProjections(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    let gameweekId: number;
    if (req.query.gameweekId === undefined) {
      const nextGameweek = await prisma.gameweek.findFirst({
        where: { isFinished: false },
        orderBy: { id: "asc" },
        select: { id: true },
      });
      if (!nextGameweek) {
        res.status(200).json({
          success: true,
          data: [] as PlayerXPProjection[],
          meta: { gameweekId: null, count: 0 },
        });
        return;
      }
      gameweekId = nextGameweek.id;
    } else {
      gameweekId = Number(req.query.gameweekId);
      if (!Number.isInteger(gameweekId) || gameweekId < 1) {
        res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
        return;
      }
    }

    const position = parseProjectionPosition(req.query.position);
    if (position === "invalid") {
      res.status(400).json({
        success: false,
        message: "position must be one of GKP, DEF, MID or FWD",
      });
      return;
    }

    const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      res.status(400).json({ success: false, message: "limit must be between 1 and 500" });
      return;
    }

    const minExpectedMinutes =
      req.query.minExpectedMinutes === undefined ? 0 : Number(req.query.minExpectedMinutes);
    if (!Number.isFinite(minExpectedMinutes) || minExpectedMinutes < 0 || minExpectedMinutes > 90) {
      res.status(400).json({
        success: false,
        message: "minExpectedMinutes must be between 0 and 90",
      });
      return;
    }

    const projections = await xpProjectionService.projectGameweek(gameweekId, {
      ...(position ? { position } : {}),
      limit,
      minExpectedMinutes,
    });
    res.status(200).json({
      success: true,
      data: projections,
      meta: { gameweekId, count: projections.length },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/players/stats/ownership
 *
 * Serves the Redis-cached platform-wide ownership/captaincy snapshot
 * computed by the post-deadline worker (issue #499). Never recomputes on
 * request, so a cache hit stays well under the 50ms response target.
 */
export async function getOwnershipAndCaptaincyStats(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const cached = await ownershipStatsService.getCached();
    if (!cached) {
      res.status(503).json({
        success: false,
        message: "Ownership stats have not been computed yet. Try again after the next gameweek deadline.",
      });
      return;
    }

    res.json({ success: true, data: cached });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/players/:id/gameweek-breakdown
 * Points by scoring category for every gameweek the player has stats in.
 */
export async function getPlayerGameweekBreakdown(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      res.status(400).json({ success: false, message: "Invalid player ID" });
      return;
    }

    const player = await prisma.player.findUnique({
      where: { id },
      select: { id: true, position: true },
    });
    if (!player) {
      res.status(404).json({ success: false, message: `Player with ID ${id} not found` });
      return;
    }

    const stats = await prisma.playerGameweekStats.findMany({
      where: { playerId: id },
      orderBy: [{ gameweekId: "asc" }, { fixtureId: "asc" }],
    });

    res.json({
      success: true,
      data: { playerId: id, gameweeks: gameweekBreakdown(stats, player.position) },
    });
  } catch (error) {
    next(error);
  }
}
