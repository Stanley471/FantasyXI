import { Router } from "express";
import syncRoutes from "./sync.routes.js";
import playerRoutes from "./player.routes.js";
import teamRoutes from "./team.routes.js";
import gameweekRoutes from "./gameweek.routes.js";
import fixtureRoutes from "./fixture.routes.js";
import squadRoutes from "./squad.routes.js";
import leagueRoutes from "./league.routes.js";
import authRoutes from "./auth.routes.js";
import liveRoutes from "./live.routes.js";
import ledgerAuditRoutes from "./ledgerAudit.routes.js";
import adminRoutes from "./admin.routes.js";
import analyticsRoutes from "./analytics.routes.js";
import leaderboardRoutes from "./leaderboard.routes.js";
import financialRoutes from "./financial.routes.js";
import managersRoutes from "./managers.routes.js";
import fxOracleRoutes from "./fxOracle.routes.js";
import sep8Routes from "./sep8.routes.js";
import sep24Routes from "./sep24.routes.js";
import webhookRoutes from "./webhook.routes.js";
import notificationRoutes from "./notification.routes.js";
import fixtureReschedulingRoutes from "../controllers/fixture-rescheduling.controller.js";
import auditRoutes from "./audit.routes.js";
import auditAnchorRoutes from "./auditAnchor.routes.js";
import telemetryRoutes from "./telemetry.routes.js";
import { replicaReads } from "../middleware/readConsistency.js";
import { getProofOfReserve, sponsorFeeHandler } from "../controllers/financial.controller.js";
import { requireAuth, requirePermission } from "../middleware/authMiddleware.js";
import { mutationRateLimiter } from "../middleware/rateLimiter.js";
import { Permission } from "../types/index.js";
import { fplDataFreshness } from "../middleware/fplDataFreshness.js";
import financialMerkleRoutes from "./financialMerkle.routes.js";
import privacyRoutes from "./privacy.routes.js";
import draftLeagueRoutes from "./draftLeague.routes.js";

/**
 * Main API v1 router.
 *
 * Laravel equivalent: routes/api.php route groups with prefix 'v1'.
 */
const apiV1Router = Router();
apiV1Router.use("/financial-audit", financialMerkleRoutes);
apiV1Router.use("/privacy",privacyRoutes);

apiV1Router.use("/auth", authRoutes);
apiV1Router.use("/admin/sync", syncRoutes);
apiV1Router.use("/admin/ledger-audits", ledgerAuditRoutes);
apiV1Router.use("/admin/fixtures-rescheduling", fixtureReschedulingRoutes);
apiV1Router.use("/players", playerRoutes);
apiV1Router.use("/teams", teamRoutes);
apiV1Router.use("/gameweeks", gameweekRoutes);
apiV1Router.use("/fixtures", fixtureRoutes);
apiV1Router.use("/sync", fplDataFreshness, syncRoutes);
apiV1Router.use("/admin/sync", fplDataFreshness, syncRoutes);
apiV1Router.use("/admin", adminRoutes);
apiV1Router.use("/sep8", sep8Routes);
apiV1Router.use("/sep24", sep24Routes);
apiV1Router.use("/financial", financialRoutes);
apiV1Router.use("/managers", managersRoutes);
apiV1Router.use("/fx", fxOracleRoutes);
// Public: latest proof-of-reserve roots and totals (no participant data)
apiV1Router.get("/proof-of-reserve", getProofOfReserve);
// Stellar fee-bump transaction sponsorship alias (Issue #549)
apiV1Router.post(
  "/stellar/sponsor-fee",
  requireAuth,
  mutationRateLimiter,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  sponsorFeeHandler
);
apiV1Router.use("/webhooks", webhookRoutes);
apiV1Router.use("/notifications", notificationRoutes);
apiV1Router.use("/audit", auditRoutes);
// Public: on-chain audit anchors for settled gameweeks (digest and verification only)
apiV1Router.use("/audit-anchors", auditAnchorRoutes);
apiV1Router.use("/telemetry", telemetryRoutes);

// Read-heavy public data: GET requests may be served by the nearest read replica.
// All other routers (auth, squads, admin, sync) always use the primary database.
// FPL-synced data keeps being served while the FPL circuit is open, flagged X-Data-Stale
apiV1Router.use("/players", replicaReads, fplDataFreshness, playerRoutes);
apiV1Router.use("/teams", replicaReads, teamRoutes);
apiV1Router.use("/gameweeks", replicaReads, gameweekRoutes);
apiV1Router.use("/fixtures", replicaReads, fplDataFreshness, fixtureRoutes);
apiV1Router.use("/squads", squadRoutes);
// Draft ownership and waiver-pool routes are registered before the general
// league router so they keep their own middleware and validation.
apiV1Router.use("/leagues", draftLeagueRoutes);
apiV1Router.use("/leagues", replicaReads, leagueRoutes);
apiV1Router.use("/live", replicaReads, liveRoutes);
// Historical analytics are aggregates of settled scores, so replica lag is harmless
apiV1Router.use("/analytics", replicaReads, analyticsRoutes);
apiV1Router.use("/leaderboard", replicaReads, leaderboardRoutes);

export default apiV1Router;
