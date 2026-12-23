import { Router } from "express";
import {
  createSquad,
  getSquadById,
  previewCaptaincySwap,
  updateSquad,
  getMySquads,
  getUserSquads,
  calculateGameweekScore,
  activateChip,
  cancelChip,
  getSquadValuation,
  getTeamRating,
  getDoubleGameweekAdvisor,
  getRateMyTeam,
} from "../controllers/squad.controller.js";
import { requireAuth, requirePermission } from "../middleware/authMiddleware.js";
import { Permission } from "../types/index.js";
import { squadRateLimiter, mutationRateLimiter } from "../middleware/rateLimiter.js";
import { idempotency } from "../middleware/idempotency.js";
import { getSquadSeasonReplay } from "../controllers/seasonReplay.controller.js";

const router = Router();

// POST /api/v1/squads (Protected)
router.post(
  "/",
  requireAuth,
  requirePermission(Permission.SQUAD_CREATE),
  squadRateLimiter,
  mutationRateLimiter,
  idempotency,
  createSquad
);

// GET /api/v1/squads/me (Protected: returns authenticated user's squads)
router.get("/me", requireAuth, requirePermission(Permission.SQUAD_READ_OWN), getMySquads);

// POST /api/v1/squads/:id/captaincy/preview (Protected: preview before deadline lock)
router.post(
  "/:id/captaincy/preview",
  requireAuth,
  requirePermission(Permission.SQUAD_UPDATE_OWN),
  squadRateLimiter,
  previewCaptaincySwap
);

// GET /api/v1/squads/:id/replay (Public: gameweek-by-gameweek season replay)
router.get("/:id/replay", getSquadSeasonReplay);

// GET /api/v1/squads/:id (Public: view any squad)
router.get("/:id", getSquadById);

// GET /api/v1/squads/:id/value (Public: bank, squad and total team value using live FPL prices)
router.get("/:id/value", getSquadValuation);

// Rate My Team interactive breakdown (issue #604)
router.get("/:id/rating", getTeamRating);
router.get("/:id/rate", getTeamRating);

// Automated Double Gameweek captaincy and chip advisor (issue #605)
router.get("/:id/dgw-advisor", getDoubleGameweekAdvisor);
router.get("/:id/dgw-advisor/:gameweekId", getDoubleGameweekAdvisor);
router.get("/:id/double-gameweek-advisor", getDoubleGameweekAdvisor);

// GET /api/v1/squads/:id/rate-my-team (Public: tactical squad analysis)
router.get("/:id/rate-my-team", getRateMyTeam);

// PUT /api/v1/squads/:id (Protected: update user's own squad)
router.put(
  "/:id",
  requireAuth,
  requirePermission(Permission.SQUAD_UPDATE_OWN),
  squadRateLimiter,
  mutationRateLimiter,
  idempotency,
  updateSquad
);

// POST /api/v1/squads/:id/chip (Protected: play a chip before the gameweek deadline)
router.post(
  "/:id/chip",
  requireAuth,
  requirePermission(Permission.SQUAD_UPDATE_OWN),
  squadRateLimiter,
  mutationRateLimiter,
  idempotency,
  activateChip
);

router.post(
  "/:id/chip/:gameweekId/cancel",
  requireAuth,
  requirePermission(Permission.SQUAD_UPDATE_OWN),
  squadRateLimiter,
  mutationRateLimiter,
  idempotency,
  cancelChip
);

// GET /api/v1/squads/user/:userId (Public: view squads by user ID)
router.get("/user/:userId", getUserSquads);

// POST /api/v1/squads/:id/calculate-score/:gameweekId
// (Operations: persisted scores feed standings, so only ADMIN / SERVICE may trigger it)
router.post(
  "/:id/calculate-score/:gameweekId",
  requireAuth,
  requirePermission(Permission.SCORE_CALCULATE),
  idempotency,
  calculateGameweekScore
);

export default router;
