import { Router } from "express";
import {
  cancelWaiverClaim,
  getDraftOwnerships,
  getWaiverPool,
  listWaiverClaims,
  recordDraftPick,
  resolveWaivers,
  submitWaiverClaim,
} from "../controllers/draftLeague.controller.js";
import { optionalAuth, requireAuth, requirePermission } from "../middleware/authMiddleware.js";
import { mutationRateLimiter } from "../middleware/rateLimiter.js";
import { Permission } from "../types/index.js";

const router = Router();

router.get("/:leagueId/draft/ownership", optionalAuth, getDraftOwnerships);
router.post("/:leagueId/draft/picks", requireAuth, mutationRateLimiter, recordDraftPick);

router.get("/:leagueId/waiver-pool", optionalAuth, getWaiverPool);
router.get("/:leagueId/waivers", requireAuth, listWaiverClaims);
router.post("/:leagueId/waivers", requireAuth, mutationRateLimiter, submitWaiverClaim);
router.post(
  "/:leagueId/waivers/resolve",
  requireAuth,
  requirePermission(Permission.SCORE_CALCULATE),
  resolveWaivers
);
router.delete("/:leagueId/waivers/:claimId", requireAuth, mutationRateLimiter, cancelWaiverClaim);

export default router;
