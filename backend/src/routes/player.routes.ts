import { Router } from "express";
import {
  getPlayers,
  getPlayerById,
  getPlayerOwnershipStats,
  getOwnershipAndCaptaincyStats,
  batchPlayerStats,
  comparePlayers,
  getPlayerAnalytics,
  getMarketTrends,
  getPlayerXPProjection,
  getGameweekXPProjections,
  getPlayerGameweekBreakdown,
} from "../controllers/player.controller.js";
import { requireAuth } from "../middleware/authMiddleware.js";
import { authenticatedRateLimiter } from "../middleware/rateLimiter.js";

const router = Router();

// GET /api/v1/players
router.get("/", getPlayers);

// GET /api/v1/players/ownership-stats
router.get("/ownership-stats", getPlayerOwnershipStats);

// GET /api/v1/players/stats/ownership (cached ownership % + captaincy % per player)
router.get("/stats/ownership", getOwnershipAndCaptaincyStats);

// GET /api/v1/players/market-trends
router.get("/market-trends", getMarketTrends);

// GET /api/v1/players/compare?ids=1,2,3,4 (2-4 players across 12 metrics)
router.get("/compare", comparePlayers);

// GET /api/v1/players/xp-projections (bulk gameweek projections; keep before /:id)
router.get("/xp-projections", getGameweekXPProjections);

// POST /api/v1/players/batch-stats (authenticated, rate limited)
router.post("/batch-stats", requireAuth, authenticatedRateLimiter, batchPlayerStats);

// GET /api/v1/players/:id/analytics (xP and fixture difficulty)
router.get("/:id/analytics", getPlayerAnalytics);

// GET /api/v1/players/:id/gameweek-breakdown (points by category per gameweek, #687)
router.get("/:id/gameweek-breakdown", getPlayerGameweekBreakdown);

// GET /api/v1/players/:id/xp-projection (ICT-based expected points)
router.get("/:id/xp-projection", getPlayerXPProjection);

// GET /api/v1/players/:id
router.get("/:id", getPlayerById);

export default router;

