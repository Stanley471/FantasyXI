/** Commissioner settings (#589) including the Manager of the Week side-pot (#596). */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";

export const MAX_MOTW_POT_BPS = 5000;

export class SettingsError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "SettingsError";
  }
}

export function validateSettings(
  input: Record<string, unknown>,
  league: {
    status: string;
    currentMembers: number;
    motwPotBps: number;
    minMembers?: number;
    maxMembers?: number;
  },
  anyonePaid: boolean
) {
  if (league.status === "COMPLETED" || league.status === "CANCELLED") {
    throw new SettingsError("This league can no longer be changed", 409);
  }
  const data: {
    name?: string;
    description?: string;
    maxMembers?: number;
    minMembers?: number;
    isPrivate?: boolean;
    motwPotBps?: number;
  } = {};
  const {
    name,
    description,
    maxMembers: rawMaxMembers,
    maxParticipants: rawMaxParticipants,
    minMembers: rawMinMembers,
    minParticipants: rawMinParticipants,
    isPrivate,
    motwPotBps,
  } = input ?? {};
  if (name !== undefined) {
    if (typeof name !== "string" || name.trim().length < 3 || name.trim().length > 50) {
      throw new SettingsError("Name must be 3-50 characters");
    }
    data.name = name.trim();
  }
  if (description !== undefined) {
    if (typeof description !== "string" || description.length > 500) {
      throw new SettingsError("Description must be at most 500 characters");
    }
    data.description = description.trim();
  }

  if (
    rawMaxMembers !== undefined &&
    rawMaxParticipants !== undefined &&
    rawMaxMembers !== rawMaxParticipants
  ) {
    throw new SettingsError("Conflicting values provided for maxMembers and maxParticipants");
  }
  if (
    rawMinMembers !== undefined &&
    rawMinParticipants !== undefined &&
    rawMinMembers !== rawMinParticipants
  ) {
    throw new SettingsError("Conflicting values provided for minMembers and minParticipants");
  }

  const maxMembers = rawMaxMembers ?? rawMaxParticipants;
  const minMembers = rawMinMembers ?? rawMinParticipants;
  const existingMin = league.minMembers ?? 2;

  if (minMembers !== undefined) {
    if (!Number.isInteger(minMembers) || (minMembers as number) < 2 || (minMembers as number) > 100) {
      throw new SettingsError("Minimum participants must be between 2 and 100");
    }
  }

  if (maxMembers !== undefined) {
    const floor = Math.max(2, league.currentMembers);
    if (!Number.isInteger(maxMembers) || (maxMembers as number) < floor || (maxMembers as number) > 100) {
      throw new SettingsError(`Maximum members must be between ${floor} and 100`);
    }
  }

  const effectiveMin = (minMembers as number | undefined) ?? existingMin;
  const effectiveMax = (maxMembers as number | undefined) ?? league.maxMembers;

  if (effectiveMax !== undefined && effectiveMax < effectiveMin) {
    throw new SettingsError(
      `Maximum participants (${effectiveMax}) must be greater than or equal to minimum participants (${effectiveMin})`
    );
  }

  if (maxMembers !== undefined) {
    data.maxMembers = maxMembers as number;
  }
  if (minMembers !== undefined) {
    data.minMembers = minMembers as number;
  }
  if (isPrivate !== undefined) {
    if (typeof isPrivate !== "boolean") throw new SettingsError("isPrivate must be true or false");
    data.isPrivate = isPrivate;
  }
  if (motwPotBps !== undefined && motwPotBps !== league.motwPotBps) {
    if (!Number.isInteger(motwPotBps) || (motwPotBps as number) < 0 || (motwPotBps as number) > MAX_MOTW_POT_BPS) {
      throw new SettingsError("Weekly side-pot must be 0-50% of the prize pool");
    }
    // Payout rules are locked once money is in or play has started
    if (league.status !== "UPCOMING" || anyonePaid) {
      throw new SettingsError("The weekly side-pot is locked after payments or kick-off", 409);
    }
    data.motwPotBps = motwPotBps as number;
  }
  return data;
}

/** GET returns the settings; PATCH updates them. Creator only. */
export async function leagueSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = String(req.params.leagueId);
    let league = await prisma.league.findUnique({ where: { id } });
    if (!league) throw new SettingsError("League not found", 404);
    if (league.creatorId !== req.user!.id) throw new SettingsError("Only the commissioner can do that", 403);
    if (req.method === "PATCH") {
      const paid = await prisma.leagueMember.count({ where: { leagueId: id, hasPaid: true } });
      league = await prisma.league.update({ where: { id }, data: validateSettings(req.body, league, paid > 0) });
    }
    const { name, description, maxMembers, minMembers, isPrivate, motwPotBps, status, currentMembers } = league;
    res.json({ success: true, data: { name, description, maxMembers, minMembers, isPrivate, motwPotBps, status, currentMembers } });
  } catch (error) {
    if (error instanceof SettingsError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
