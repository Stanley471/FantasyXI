import { Router } from "express";
import {
  getSep24Info,
  createSep24Deposit,
  createSep24Withdraw,
  getSep24Transaction,
} from "../controllers/sep24.controller.js";
import { requireAuth, requirePermission } from "../middleware/authMiddleware.js";
import { authenticatedRateLimiter, mutationRateLimiter } from "../middleware/rateLimiter.js";
import { Permission } from "../types/index.js";

const router = Router();

// Public anchor capabilities for the interactive deposit/withdraw UI.
router.get("/info", authenticatedRateLimiter, getSep24Info);

router.post(
  "/deposit",
  requireAuth,
  authenticatedRateLimiter,
  mutationRateLimiter,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  createSep24Deposit
);
router.post(
  "/withdraw",
  requireAuth,
  authenticatedRateLimiter,
  mutationRateLimiter,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  createSep24Withdraw
);

router.get(
  "/transactions/:id",
  requireAuth,
  authenticatedRateLimiter,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  getSep24Transaction
);
// SEP-24 documents the status endpoint as /transaction?id=; accept the singular
// path as an alias for clients that mirror the anchor's wording.
router.get(
  "/transaction/:id",
  requireAuth,
  authenticatedRateLimiter,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  getSep24Transaction
);

export default router;
