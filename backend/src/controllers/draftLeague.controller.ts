import { NextFunction, Request, Response } from "express";
import {
  DraftLeagueError,
  draftOwnershipService,
} from "../services/draft/draftOwnershipService.js";
import { WaiverWireError, waiverWireService } from "../services/waiverWireService.js";

function handleKnownError(error: unknown, res: Response): boolean {
  if (error instanceof DraftLeagueError) {
    const status =
      error.code === "LEAGUE_NOT_FOUND"
        ? 404
        : error.code === "DRAFT_MEMBER_NOT_FOUND"
          ? 403
          : error.code === "PLAYER_ALREADY_OWNED"
            ? 409
            : 400;
    res.status(status).json({ success: false, code: error.code, message: error.message });
    return true;
  }
  if (error instanceof WaiverWireError) {
    res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    return true;
  }
  return false;
}

export async function getDraftOwnerships(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const ownerships = await draftOwnershipService.getOwnerships(String(req.params.leagueId));
    res.json({ success: true, data: ownerships });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function recordDraftPick(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const { squadId, playerId, roundDrafted, pickNumber } = req.body ?? {};
    if (typeof squadId !== "string" || !squadId.trim()) {
      res.status(400).json({ success: false, message: "squadId is required" });
      return;
    }
    const numericPlayerId = Number(playerId);
    if (!Number.isInteger(numericPlayerId) || numericPlayerId <= 0) {
      res.status(400).json({ success: false, message: "playerId must be a positive integer" });
      return;
    }

    const ownership = await draftOwnershipService.recordPick({
      leagueId: String(req.params.leagueId),
      squadId,
      userId: req.user.id,
      playerId: numericPlayerId,
      roundDrafted: roundDrafted === undefined ? 1 : Number(roundDrafted),
      pickNumber: pickNumber === undefined ? 0 : Number(pickNumber),
    });

    res.status(201).json({ success: true, data: ownership });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function getWaiverPool(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawPosition = typeof req.query.position === "string" ? req.query.position.toUpperCase() : undefined;
    if (rawPosition && !["GKP", "DEF", "MID", "FWD"].includes(rawPosition)) {
      res.status(400).json({ success: false, message: "position must be GKP, DEF, MID or FWD" });
      return;
    }
    const pool = await waiverWireService.listWaiverPool(String(req.params.leagueId), {
      position: rawPosition as "GKP" | "DEF" | "MID" | "FWD" | undefined,
      search: typeof req.query.search === "string" ? req.query.search : undefined,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined,
    });
    res.json({ success: true, data: pool });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function listWaiverClaims(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawGameweekId = req.query.gameweekId;
    if (rawGameweekId !== undefined && (typeof rawGameweekId !== "string" || !/^\d+$/.test(rawGameweekId))) {
      res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
      return;
    }
    const claims = await waiverWireService.listClaims(
      String(req.params.leagueId),
      rawGameweekId === undefined ? undefined : Number(rawGameweekId)
    );
    res.json({ success: true, data: claims });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function submitWaiverClaim(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const { squadId, gameweekId, playerToAddId, playerToDropId, bidAmount } = req.body ?? {};
    if (typeof squadId !== "string" || !squadId.trim()) {
      res.status(400).json({ success: false, message: "squadId is required" });
      return;
    }

    const claim = await waiverWireService.submitClaim({
      leagueId: String(req.params.leagueId),
      squadId,
      userId: req.user.id,
      gameweekId: Number(gameweekId),
      playerToAddId: Number(playerToAddId),
      playerToDropId:
        playerToDropId === undefined || playerToDropId === null || playerToDropId === ""
          ? null
          : Number(playerToDropId),
      bidAmount: Number(bidAmount ?? 0),
    });

    res.status(201).json({ success: true, data: claim });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function cancelWaiverClaim(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const claim = await waiverWireService.cancelClaim(String(req.params.claimId), req.user.id);
    res.json({ success: true, data: claim });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}

export async function resolveWaivers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const gameweekId = Number(req.body?.gameweekId);
    if (!Number.isInteger(gameweekId) || gameweekId <= 0) {
      res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
      return;
    }
    const result = await waiverWireService.resolveWindow(String(req.params.leagueId), gameweekId);
    res.json({ success: true, data: result });
  } catch (error) {
    if (!handleKnownError(error, res)) next(error);
  }
}
