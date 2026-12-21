import { Request, Response, NextFunction } from "express";
import {
  leagueService,
  LeagueService,
  LeagueValidationError,
  LeagueNotFoundError,
  LeagueForbiddenError,
  LeagueInvitationError,
  INVITATION_DEFAULT_TTL_HOURS,
} from "../services/league/leagueService.js";
import { liveService } from "../services/live/liveService.js";
import type { PrivacyViewer } from "../services/privacy/displayName.js";
import { enqueueLeagueInviteEmail } from "../queues/jobQueue.js";
import {
  hybridCupService,
  HybridCupNotFoundError,
} from "../services/league/hybridCupService.js";
import { HybridCupValidationError } from "../services/league/hybridCupScheduler.js";
import type { LeagueFormTableWindow } from "../types/index.js";

/**
 * Viewer identity for name masking (issue #511): id + role, so the owner
 * themselves and platform admins see real usernames in public views while
 * everyone else sees the "Manager #XXXX" alias for anonymous managers.
 * Undefined for signed-out viewers.
 */
function viewerOf(req: Request): PrivacyViewer | undefined {
  return req.user ? { id: req.user.id, role: req.user.role } : undefined;
}

/**
 * League Controller.
 *
 * Handles HTTP requests for league creation, joining, standings, and lifecycle operations.
 *
 * Laravel equivalent: Like app/Http/Controllers/LeagueController.php using
 * LeaguePolicy and LeagueService.
 */

export async function createLeague(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to create a league",
      });
      return;
    }

    // Always derive creator identity from authenticated user
    const userId = req.user.id;
    const { userId: _bodyUserId, creatorId: _bodyCreatorId, ...leagueInput } = req.body;

    const league = await leagueService.createLeague(userId, leagueInput);
    res.status(201).json({
      success: true,
      message: "League created successfully",
      data: league,
    });
  } catch (error) {
    if (error instanceof LeagueValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/leagues/:id/chip-policy
 * Returns the resolved chip rules for a league (private league presets included).
 */
export async function getLeagueChipPolicy(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const policy = await leagueService.getLeagueChipPolicy(req.params.id as string);
    res.json({ success: true, data: policy });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * PATCH/PUT /api/v1/leagues/:id/chip-preset
 * Allows a private league creator to select Mystery, Limitless or Custom chips
 * before the league starts.
 */
export async function updateLeagueChipPreset(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const { chipPreset, chipConfig } = req.body ?? {};
    const league = await leagueService.updateChipPreset(
      req.params.id as string,
      req.user.id,
      { chipPreset, chipConfig }
    );
    res.json({
      success: true,
      message: "League chip preset updated successfully",
      data: league,
    });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * Maps league domain errors to HTTP responses; returns false for unknown errors.
 */
function sendLeagueError(error: unknown, res: Response): boolean {
  if (error instanceof LeagueNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return true;
  }
  if (error instanceof LeagueForbiddenError) {
    res.status(403).json({ success: false, message: error.message });
    return true;
  }
  if (error instanceof LeagueInvitationError) {
    res.status(error.statusCode).json({ success: false, message: error.message });
    return true;
  }
  if (error instanceof LeagueValidationError) {
    res.status(400).json({ success: false, message: error.message });
    return true;
  }
  if (error instanceof HybridCupValidationError) {
    res.status(400).json({ success: false, message: error.message });
    return true;
  }
  if (error instanceof HybridCupNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return true;
  }
  return false;
}

/**
 * GET /api/v1/leagues
 * Query: q, status, scoringType, creatorId, minEntryFee, maxEntryFee, minSize,
 * maxSize, hasOpenSlots, sortBy, sortOrder, page, pageSize
 */
export async function getLeagues(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters = LeagueService.parseSearchFilters(req.query as Record<string, unknown>);
    const result = await leagueService.getLeagues(filters, viewerOf(req));

    res.json({
      success: true,
      data: result.items,
      meta: {
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        totalPages: Math.ceil(result.total / result.pageSize),
      },
    });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

export async function getLeagueById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const leagueId = id as string;
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(leagueId)) {
      res.status(400).json({
        success: false,
        message: "Invalid league ID: expected a UUID",
      });
      return;
    }
    const league = await leagueService.getLeagueById(leagueId, viewerOf(req));

    res.json({
      success: true,
      data: league,
    });
  } catch (error) {
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function joinLeague(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to join a league",
      });
      return;
    }

    const { id } = req.params;
    const userId = req.user.id;
    const { squadId } = req.body;

    if (!squadId) {
      res.status(400).json({
        success: false,
        message: "squadId is required to join a league",
      });
      return;
    }

    const member = await leagueService.joinLeague(id as string, userId, squadId);

    res.status(201).json({
      success: true,
      message: "Joined league successfully",
      data: member,
    });
  } catch (error) {
    if (error instanceof LeagueForbiddenError || error instanceof LeagueInvitationError) {
      sendLeagueError(error, res);
      return;
    }
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof LeagueValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function getLeagueMembers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const requestedPage = Number.parseInt(req.query.page as string, 10);
    const requestedLimit = Number.parseInt(req.query.limit as string, 10);
    const page = Number.isFinite(requestedPage) ? Math.max(1, requestedPage) : 1;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(100, Math.max(1, requestedLimit))
      : 50;
    const membersPage = await leagueService.getLeagueMembers(id as string, page, limit, viewerOf(req));

    res.json({
      success: true,
      data: membersPage.members,
      pagination: {
        page: membersPage.page,
        limit: membersPage.limit,
        total: membersPage.total,
        totalPages: membersPage.totalPages,
      },
    });
  } catch (error) {
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function getLeagueStandings(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const rawGameweekId = req.query.gameweekId;
    if (rawGameweekId !== undefined && (typeof rawGameweekId !== "string" || !/^\d+$/.test(rawGameweekId))) {
      res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
      return;
    }
    const standingsData = await leagueService.getLeagueStandings(
      id as string,
      rawGameweekId === undefined ? undefined : Number(rawGameweekId),
      viewerOf(req)
    );

    res.json({
      success: true,
      data: standingsData,
    });
  } catch (error) {
    if (error instanceof LeagueValidationError) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/leagues/:id/form-table?window=5
 * Returns a rolling form table over the last 3, 5, or 10 completed gameweeks.
 */
export async function getLeagueFormTable(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const rawWindow = req.query.window;
    let window: LeagueFormTableWindow | undefined;
    if (rawWindow !== undefined) {
      if (typeof rawWindow !== "string" || !/^\d+$/.test(rawWindow)) {
        res.status(400).json({ success: false, message: "window must be 3, 5, or 10 gameweeks" });
        return;
      }
      const parsedWindow = Number(rawWindow);
      if (![3, 5, 10].includes(parsedWindow)) {
        res.status(400).json({ success: false, message: "window must be 3, 5, or 10 gameweeks" });
        return;
      }
      window = parsedWindow as LeagueFormTableWindow;
    }

    const formTable = await leagueService.getLeagueFormTable(
      id as string,
      window,
      viewerOf(req)
    );
    res.json({ success: true, data: formTable });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

export async function getH2HStandings(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const standings = await leagueService.getH2HStandings(id as string, viewerOf(req));

    res.json({
      success: true,
      data: standings,
    });
  } catch (error) {
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof LeagueValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function leaveLeague(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({ success: false, message: "Authentication required to leave a league" });
      return;
    }

    const result = await leagueService.leaveLeague(req.params.id as string, req.user.id);
    res.json({ success: true, message: "You have left the league", data: result });
  } catch (error) {
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof LeagueForbiddenError) {
      res.status(403).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof LeagueValidationError) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function cancelLeague(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to cancel a league",
      });
      return;
    }

    const { id } = req.params;
    const userId = req.user.id;

    const cancelled = await leagueService.cancelLeague(id as string, userId);

    res.json({
      success: true,
      message: "League has been cancelled",
      data: cancelled,
    });
  } catch (error) {
    if (error instanceof LeagueNotFoundError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof LeagueForbiddenError) {
      res.status(403).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof LeagueValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

// ============================================================
// Private league invitations
// ============================================================

/**
 * POST /api/v1/leagues/:id/invitations (creator only)
 * Body: { expiresInHours?: number, maxUses?: number }
 * Returns the raw token once; the client builds the shareable link from it.
 */
export async function createLeagueInvitation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const raw = req.body?.expiresInHours;
    const expiresInHours = raw === undefined ? INVITATION_DEFAULT_TTL_HOURS : Number(raw);
    const maxUses = req.body?.maxUses === undefined ? 1 : Number(req.body.maxUses);

    const invitation = await leagueService.createInvitation(
      req.params.id as string,
      req.user.id,
      expiresInHours,
      maxUses
    );

    res.status(201).json({
      success: true,
      message: "Invitation created. The link can be used up to its configured limit and cannot be retrieved again.",
      data: invitation,
    });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * POST /api/v1/leagues/:id/invite (creator only)
 * Body: { email: string }
 * Creates a single-use invitation and queues a branded email with the join
 * link; the request returns as soon as the email is queued, not sent.
 */
export async function inviteLeagueMemberByEmail(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const { invitation, email, league } = await leagueService.createInvitationEmail(
      req.params.id as string,
      req.user.id,
      req.body?.email
    );

    const baseUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
    const inviteUrl = `${baseUrl}/leagues/invitations/${invitation.token}`;

    await enqueueLeagueInviteEmail({
      to: email,
      leagueName: league.name,
      entryFee: league.entryFee,
      inviteUrl,
      inviterName: req.user.username,
    });

    res.status(202).json({
      success: true,
      message: "Invitation email queued for delivery",
      data: { invitationId: invitation.id, expiresAt: invitation.expiresAt },
    });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * GET /api/v1/leagues/:id/invitations (creator only)
 */
export async function listLeagueInvitations(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const invitations = await leagueService.listInvitations(req.params.id as string, req.user.id);
    res.json({ success: true, data: invitations });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * DELETE /api/v1/leagues/:id/invitations/:invitationId (creator only)
 */
export async function revokeLeagueInvitation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    await leagueService.revokeInvitation(
      req.params.id as string,
      req.params.invitationId as string,
      req.user.id
    );
    res.json({ success: true, message: "Invitation revoked" });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * GET /api/v1/leagues/invitations/:token (public preview)
 */
export async function previewLeagueInvitation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const preview = await leagueService.previewInvitation(req.params.token as string);
    res.json({ success: true, data: preview });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * POST /api/v1/leagues/invitations/:token/accept
 * Body: { squadId: string }
 */
export async function acceptLeagueInvitation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required to join a league" });
      return;
    }

    const { squadId } = req.body ?? {};
    if (!squadId || typeof squadId !== "string") {
      res.status(400).json({ success: false, message: "squadId is required to join a league" });
      return;
    }

    const member = await leagueService.acceptInvitation(
      req.params.token as string,
      req.user.id,
      squadId
    );

    res.status(201).json({
      success: true,
      message: "Joined league successfully",
      data: member,
    });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * GET /api/v1/leagues/:id/live — Server-Sent Events stream of live matchday snapshots.
 * Pushes a snapshot on connect and every second by default. The interval is
 * capped at 1.5s to keep provisional bonus updates within the 2s target.
 */
export async function streamLeagueLive(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const leagueId = req.params.id as string;

  try {
    const first = await liveService.getLeagueSnapshot(leagueId, viewerOf(req));
    if (!first) {
      res.status(404).json({
        success: false,
        message: `League with ID ${leagueId} was not found`,
      });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send("snapshot", first);

    const requestedIntervalMs = Number(process.env.LIVE_FEED_INTERVAL_MS) || 1_000;
    const intervalMs = Math.min(Math.max(requestedIntervalMs, 250), 1_500);
    const timer = setInterval(async () => {
      try {
        const snapshot = await liveService.getLeagueSnapshot(leagueId, viewerOf(req));
        if (snapshot) send("snapshot", snapshot);
      } catch (error) {
        send("feed-error", { message: (error as Error).message });
      }
    }, intervalMs);

    req.on("close", () => clearInterval(timer));
  } catch (error) {
    next(error);
  }
}

import { SwissTournamentService } from "../services/league/swissTournamentService.js";

export async function initSwissTournament(req: Request, res: Response): Promise<void> {
  try {
    const leagueId = req.params.leagueId as string;
    const { participants, totalRounds } = req.body;
    const tournament = SwissTournamentService.createTournament(
      leagueId,
      participants,
      totalRounds
    );
    res.status(201).json({ success: true, data: tournament });
  } catch (error) {
    res.status(400).json({ success: false, message: (error as Error).message });
  }
}

export async function getSwissStandings(req: Request, res: Response): Promise<void> {
  try {
    const leagueId = req.params.leagueId as string;
    const standings = SwissTournamentService.getStandings(leagueId);
    res.json({ success: true, data: standings });
  } catch (error) {
    res.status(404).json({ success: false, message: (error as Error).message });
  }
}

export async function getSwissCurrentRound(req: Request, res: Response): Promise<void> {
  try {
    const leagueId = req.params.leagueId as string;
    const round = SwissTournamentService.getCurrentRound(leagueId);
    res.json({ success: true, data: round });
  } catch (error) {
    res.status(404).json({ success: false, message: (error as Error).message });
  }
}

export async function advanceSwissRound(req: Request, res: Response): Promise<void> {
  try {
    const leagueId = req.params.leagueId as string;
    const { gameweekId } = req.body;
    const round = SwissTournamentService.startOrAdvanceRound(
      leagueId,
      Number(gameweekId || 1)
    );
    res.json({ success: true, data: round });
  } catch (error) {
    res.status(400).json({ success: false, message: (error as Error).message });
  }
}

export async function resolveSwissRound(req: Request, res: Response): Promise<void> {
  try {
    const leagueId = req.params.leagueId as string;
    const round = req.params.round as string;
    const { results } = req.body;
    const state = SwissTournamentService.submitRoundResults(
      leagueId,
      Number(round),
      results
    );
    res.json({ success: true, data: state });
  } catch (error) {
    res.status(400).json({ success: false, message: (error as Error).message });
  }
}

function parseHybridCupInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

/**
 * POST /api/v1/leagues/:leagueId/cup/hybrid
 * Body: { startGameweekId, groupCount, qualifiersPerGroup, legs?, seededMemberIds? }
 */
export async function createHybridCup(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required to schedule a cup" });
      return;
    }
    const leagueId = String(req.params.leagueId ?? req.params.id ?? "");
    const startGameweekId = parseHybridCupInteger(req.body?.startGameweekId);
    const groupCount = parseHybridCupInteger(req.body?.groupCount);
    const qualifiersPerGroup = parseHybridCupInteger(req.body?.qualifiersPerGroup);
    if (!startGameweekId || !groupCount || !qualifiersPerGroup) {
      res.status(400).json({
        success: false,
        message: "startGameweekId, groupCount and qualifiersPerGroup are required integers",
      });
      return;
    }
    const legs = req.body?.legs === undefined ? undefined : parseHybridCupInteger(req.body.legs);
    if (legs !== undefined && (legs === null || legs < 1)) {
      res.status(400).json({ success: false, message: "legs must be a positive integer" });
      return;
    }
    const seededMemberIds = req.body?.seededMemberIds;
    if (
      seededMemberIds !== undefined &&
      (!Array.isArray(seededMemberIds) ||
        seededMemberIds.some((id) => typeof id !== "string" || id.length === 0))
    ) {
      res.status(400).json({ success: false, message: "seededMemberIds must be an array of member IDs" });
      return;
    }

    const result = await hybridCupService.createHybridCup({
      leagueId,
      requesterUserId: req.user.id,
      startGameweekId,
      groupCount,
      qualifiersPerGroup,
      ...(legs !== undefined && legs !== null ? { legs } : {}),
      ...(seededMemberIds !== undefined ? { seededMemberIds: seededMemberIds as string[] } : {}),
    });
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * GET /api/v1/leagues/:leagueId/cup/hybrid
 * Returns group standings, group fixtures and the persisted knockout bracket.
 */
export async function getHybridCup(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const leagueId = String(req.params.leagueId ?? req.params.id ?? "");
    const state = await hybridCupService.getHybridCupState(leagueId);
    if (!state) {
      res.status(404).json({ success: false, message: `No hybrid cup exists for league ${leagueId}` });
      return;
    }
    res.json({ success: true, data: state });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}

/**
 * POST /api/v1/leagues/:leagueId/cup/hybrid/group-stage/resolve
 * Locks in group standings and seeds the knockout stage once every group fixture is finished.
 */
export async function resolveHybridCupGroupStage(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required to resolve the cup" });
      return;
    }
    const leagueId = String(req.params.leagueId ?? req.params.id ?? "");
    const league = await leagueService.getLeagueById(leagueId, req.user.id);
    if (league.creatorId !== req.user.id) {
      res.status(403).json({ success: false, message: "Only the league creator can resolve the cup" });
      return;
    }
    const result = await hybridCupService.resolveGroupStage(leagueId);
    res.json({ success: true, data: result });
  } catch (error) {
    if (sendLeagueError(error, res)) return;
    next(error);
  }
}
