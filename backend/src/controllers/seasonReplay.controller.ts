import { Request, Response, NextFunction } from "express";
import { prisma } from "../config/db.js";
import {
  SeasonReplayForbiddenError,
  SeasonReplayNotFoundError,
  seasonReplayService,
  type SeasonReplayOptions,
} from "../services/analytics/seasonReplayService.js";

function parseReplayOptions(req: Request): SeasonReplayOptions {
  const season = typeof req.query.season === "string" && req.query.season.trim()
    ? req.query.season.trim()
    : undefined;
  const parseGameweek = (value: unknown): number | undefined => {
    if (value === undefined || value === "") return undefined;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : Number.NaN;
  };
  const fromGameweek = parseGameweek(req.query.fromGameweek);
  const toGameweek = parseGameweek(req.query.toGameweek);
  if (Number.isNaN(fromGameweek) || Number.isNaN(toGameweek)) {
    throw new Error("fromGameweek and toGameweek must be positive integers");
  }
  if (fromGameweek !== undefined && toGameweek !== undefined && fromGameweek > toGameweek) {
    throw new Error("fromGameweek must be less than or equal to toGameweek");
  }
  return { season, fromGameweek, toGameweek };
}

export async function getSquadSeasonReplay(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const options = parseReplayOptions(req);
    const replay = await seasonReplayService.getSquadReplay(req.params.id as string, options);
    res.json({ success: true, data: replay });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("fromGameweek")) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SeasonReplayNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SeasonReplayForbiddenError) {
      res.status(403).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function getMySeasonReplay(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const options = parseReplayOptions(req);
    let squadId = typeof req.query.squadId === "string" && req.query.squadId.trim()
      ? req.query.squadId.trim()
      : undefined;
    if (!squadId) {
      const squad = await prisma.squad.findFirst({
        where: { userId: req.user.id },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (!squad) {
        res.status(404).json({ success: false, message: "No squad found for this user" });
        return;
      }
      squadId = squad.id;
    }
    const replay = await seasonReplayService.getSquadReplay(squadId, {
      ...options,
      userId: req.user.id,
    });
    res.json({ success: true, data: replay });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("fromGameweek")) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SeasonReplayNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SeasonReplayForbiddenError) {
      res.status(403).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
