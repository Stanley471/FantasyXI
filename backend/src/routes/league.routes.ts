import { Router } from "express";
import {
  initSwissTournament,
  getSwissStandings,
  getSwissCurrentRound,
  advanceSwissRound,
  resolveSwissRound,
  createHybridCup,
  getHybridCup,
  resolveHybridCupGroupStage,
} from "../controllers/league.controller.js";
import {
  createLeague,
  getLeagues,
  getLeagueById,
  joinLeague,
  getLeagueMembers,
  getLeagueStandings,
  getLeagueFormTable,
  getH2HStandings,
  cancelLeague,
  leaveLeague,
  streamLeagueLive,
  createLeagueInvitation,
  listLeagueInvitations,
  revokeLeagueInvitation,
  previewLeagueInvitation,
  acceptLeagueInvitation,
  inviteLeagueMemberByEmail,
  getLeagueChipPolicy,
  updateLeagueChipPreset,
} from "../controllers/league.controller.js";
import { requireAuth, requirePermission, optionalAuth, requireRole } from "../middleware/authMiddleware.js";
import { Permission, UserRole } from "../types/index.js";
import { authenticatedRateLimiter, mutationRateLimiter } from "../middleware/rateLimiter.js";
import { leagueInviteRateLimiter } from "../middleware/leagueInviteRateLimiter.js";
import { primaryReads } from "../middleware/readConsistency.js";
import { getChatMessages, postChatMessage, updateChatMessage } from "../controllers/chat.controller.js";
import { requireDepositRangeProof } from "../middleware/depositRangeProof.js";

import { leagueActivity } from "../services/league/activityFeedService.js";
import { leagueEscrowAudit } from "../services/league/escrowAuditService.js";
import { getRivalry, RivalryError } from "../services/league/rivalryService.js";
import { leagueSettings } from "../services/league/leagueSettingsService.js";
import { disputeReview } from "../services/league/commissionerEscrowService.js";

const router = Router();

// POST /api/v1/leagues (Protected: creator identity derived from token)
router.post("/", requireAuth, authenticatedRateLimiter, mutationRateLimiter, requirePermission(Permission.LEAGUE_CREATE), createLeague);

// GET /api/v1/leagues (Public: search leagues; private leagues only for creator/members)
router.get("/", optionalAuth, getLeagues);

// GET /api/v1/leagues/invitations/:token (Public: preview the league behind an invite link)
router.get("/invitations/:token", primaryReads, previewLeagueInvitation);

// POST /api/v1/leagues/invitations/:token/accept (Protected: redeem a single-use invite)
router.post(
  "/invitations/:token/accept",
  requireAuth,
  requirePermission(Permission.LEAGUE_JOIN),
  acceptLeagueInvitation
);

// GET /api/v1/leagues/rivalry/:opponentId (Protected: career record across shared leagues, #595)
router.get("/rivalry/:opponentId", requireAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: await getRivalry(req.user!.id, String(req.params.opponentId)) });
  } catch (error) {
    if (error instanceof RivalryError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
});

// GET /api/v1/leagues/:id (Public: view league details; invite code only for creator)
router.get("/:id", optionalAuth, getLeagueById);

// Private league chip presets (issue #601)
router.get("/:id/chip-policy", primaryReads, optionalAuth, getLeagueChipPolicy);
router.patch(
  "/:id/chip-preset",
  requireAuth,
  authenticatedRateLimiter,
  mutationRateLimiter,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  updateLeagueChipPreset
);
router.put(
  "/:id/chip-preset",
  requireAuth,
  authenticatedRateLimiter,
  mutationRateLimiter,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  updateLeagueChipPreset
);

// POST /api/v1/leagues/:id/join (Protected: member identity derived from token)
router.post("/:id/join", requireAuth, authenticatedRateLimiter, mutationRateLimiter, requirePermission(Permission.LEAGUE_JOIN), joinLeague);

// GET /api/v1/leagues/:id/members (Public: view league member list; optionalAuth so
// the viewer themselves / admins see real names of anonymous managers, issue #511)
router.get("/:id/members", optionalAuth, getLeagueMembers);

// GET /api/v1/leagues/:id/standings (Public: view league standings; optionalAuth, issue #511)
router.get("/:id/standings", optionalAuth, getLeagueStandings);

// GET /api/v1/leagues/:id/form-table?window=5 (Public: rolling form over completed weeks)
router.get("/:id/form-table", optionalAuth, getLeagueFormTable);

// GET /api/v1/leagues/:id/live (Public: stream live standings and matchday events; optionalAuth, issue #511)
router.get("/:id/live", optionalAuth, streamLeagueLive);

// GET /api/v1/leagues/:id/h2h-standings (Public: head-to-head league table; optionalAuth, issue #511)
router.get("/:id/h2h-standings", optionalAuth, getH2HStandings);

// POST /api/v1/leagues/:id/cancel (Protected: creator only)
router.post("/:id/cancel", requireAuth, authenticatedRateLimiter, mutationRateLimiter, requirePermission(Permission.LEAGUE_CANCEL_OWN), cancelLeague);

// POST /api/v1/leagues/:id/leave (Protected: members; not the creator, #689)
router.post("/:id/leave", requireAuth, authenticatedRateLimiter, mutationRateLimiter, leaveLeague);

// Private league invitations (Protected: creator only)
router.post(
  "/:id/invitations",
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  createLeagueInvitation
);
router.get(
  "/:id/invitations",
  primaryReads,
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  listLeagueInvitations
);
router.delete(
  "/:id/invitations/:invitationId",
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  revokeLeagueInvitation
);

// POST /api/v1/leagues/:id/invite (Protected: creator only) — email invite (issue #495)
router.post(
  "/:id/invite",
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  leagueInviteRateLimiter,
  inviteLeagueMemberByEmail
);

// Activity feed: post-deadline transfers and chips (members and creator, #587)
router.get("/:leagueId/activity", requireAuth, leagueActivity);

// Escrow audit trail: indexed Soroban contract events for a league (#635)
router.get("/:leagueId/escrow/audit", requireAuth, leagueEscrowAudit);

// Commissioner dispute review and escrow status (creator only, #590)
router.get("/:leagueId/dispute-review", primaryReads, requireAuth, disputeReview);
router.post("/:leagueId/dispute-review/:disputeId/notes", requireAuth, mutationRateLimiter, disputeReview);

// League chat (Protected: creator and members only). History is read from the
// primary so a message is never missing right after it was posted.
// Real-time delivery: WebSocket at /api/v1/leagues/:leagueId/chat/ws (see realtime/chatSocketServer.ts)
router.get("/:leagueId/chat/messages", primaryReads, requireAuth, getChatMessages);
router.post("/:leagueId/chat/messages", requireAuth, postChatMessage);
router.post("/:leagueId/chat/messages/:messageId/reactions", requireAuth, updateChatMessage);
router.put("/:leagueId/chat/messages/:messageId/pin", requireAuth, updateChatMessage);

// Commissioner settings (creator only, #589 / #596)
router.get("/:leagueId/settings", primaryReads, requireAuth, requirePermission(Permission.LEAGUE_MANAGE_OWN), leagueSettings);
router.patch("/:leagueId/settings", requireAuth, mutationRateLimiter, requirePermission(Permission.LEAGUE_MANAGE_OWN), leagueSettings);

// ============================================================
// Financial & Stellar Escrow Routes
// ============================================================
import financialRoutes from "./financial.routes.js";
import {
  getPaymentRequirement,
  submitPayment,
  verifyPayment,
  reconcileDeposit,
  getSettlementPlan,
  executeSettlement,
  reconcileLeague,
} from "../controllers/financial.controller.js";

// Private high-roller leagues require a ZK buy-in range proof with each deposit
const depositRangeProof = requireDepositRangeProof();

// Financial reads feed payment decisions (and the payment requirement creates the
// membership), so they are always served by the primary, never a replica.

// Nested router under /:leagueId/financial
router.use("/:leagueId/financial", primaryReads, financialRoutes);

// Direct convenience endpoints under /:leagueId
router.get("/:leagueId/payment-requirement", primaryReads, requireAuth, getPaymentRequirement);
router.post("/:leagueId/submit-payment", requireAuth, depositRangeProof, submitPayment);
router.post("/:leagueId/verify-payment", requireAuth, verifyPayment);
router.get("/:leagueId/settlement-plan", requireAuth, getSettlementPlan);
router.post(
  "/:leagueId/settle",
  requireAuth,
  requireRole(UserRole.ADMIN),
  executeSettlement
);
router.get("/:leagueId/settlement-plan", primaryReads, requireAuth, getSettlementPlan);
router.get(
  "/:leagueId/payment-requirement",
  primaryReads,
  requireAuth,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  getPaymentRequirement
);
router.post(
  "/:leagueId/submit-payment",
  requireAuth,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  depositRangeProof,
  submitPayment
);
router.post(
  "/:leagueId/verify-payment",
  requireAuth,
  requirePermission(Permission.PAYMENT_MANAGE_OWN),
  verifyPayment
);
router.get(
  "/:leagueId/settlement-plan",
  primaryReads,
  requireAuth,
  requirePermission(Permission.SETTLEMENT_READ),
  getSettlementPlan
);
router.post("/:leagueId/reconcile-deposit", requireAuth, mutationRateLimiter, requirePermission(Permission.PAYMENT_MANAGE_OWN), reconcileDeposit);
router.get(
  "/:leagueId/reconcile",
  primaryReads,
  requireAuth,
  requirePermission(Permission.FINANCIAL_RECONCILE),
  authenticatedRateLimiter,
  reconcileLeague
);

// Swiss-system tournament routes (Issue #341)
router.post("/:leagueId/swiss/init", requireAuth, initSwissTournament);
router.get("/:leagueId/swiss/standings", primaryReads, getSwissStandings);
router.get("/:leagueId/swiss/current-round", primaryReads, getSwissCurrentRound);
router.post("/:leagueId/swiss/rounds/advance", requireAuth, advanceSwissRound);
router.post("/:leagueId/swiss/rounds/:round/resolve", requireAuth, resolveSwissRound);

// Head-to-head hybrid cup: group stage followed by a seeded knockout bracket (Issue #607)
router.post(
  "/:leagueId/cup/hybrid",
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  createHybridCup
);
router.get("/:leagueId/cup/hybrid", primaryReads, optionalAuth, getHybridCup);
router.post(
  "/:leagueId/cup/hybrid/group-stage/resolve",
  requireAuth,
  requirePermission(Permission.LEAGUE_MANAGE_OWN),
  resolveHybridCupGroupStage
);

export default router;
