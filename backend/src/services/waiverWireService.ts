import { LeagueFormat, WaiverClaimStatus, type WaiverClaim as PrismaWaiverClaim } from "@prisma/client";
import { prisma } from "../config/db.js";
import { SQUAD_RULES } from "../types/index.js";

export interface WaiverClaim {
  id: string;
  leagueId: string;
  gameweek: number;
  managerId: string;
  playerToAdd: string;
  playerToDrop?: string;
  bidAmount: number;
  status: "pending" | "won" | "lost" | "cancelled" | "invalid";
  submittedAt: Date;
  resolutionReason?: string;
}

export interface WaiverResolutionDecisionSet {
  wins: Array<WaiverClaim & { finalBid: number }>;
  losses: Array<WaiverClaim & { reasonCode: string }>;
  invalids: Array<WaiverClaim & { reasonCode: string }>;
}

export interface WaiverPoolFilters {
  position?: "GKP" | "DEF" | "MID" | "FWD";
  search?: string;
  limit?: number;
}

export interface SubmitWaiverClaimInput {
  leagueId: string;
  squadId: string;
  userId: string;
  gameweekId: number;
  playerToAddId: number;
  playerToDropId?: number | null;
  bidAmount: number;
}

export class WaiverWireError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = "WaiverWireError";
  }
}

/**
 * Pure waiver resolution engine - deterministic, side-effect-free.
 *
 * Processes claims with deterministic tie-breaking:
 * 1. Highest bid wins
 * 2. Tied bids: better waiver priority wins
 * 3. Same priority: earlier submission timestamp wins
 * 4. Still tied: claim ID (stable, final tie-breaker)
 *
 * Re-validates each winning claim:
 * - Manager has sufficient remaining budget
 * - Roster limits still satisfied
 * - Player still unowned
 *
 * Cascading: a manager whose win exhausts budget or roster has remaining
 * pending claims invalidated before those claims can win another player.
 */
export function resolveWaiverClaimsEngine(
  claims: WaiverClaim[],
  managerPriorities: Record<string, number>,
  managerBudgets: Record<string, number>,
  rosterLimits: Record<string, number>,
  ownedPlayers: Set<string>
): WaiverResolutionDecisionSet {
  const wins: WaiverResolutionDecisionSet["wins"] = [];
  const losses: WaiverResolutionDecisionSet["losses"] = [];
  const invalids: WaiverResolutionDecisionSet["invalids"] = [];

  const budgets = { ...managerBudgets };
  const rosters = { ...rosterLimits };

  const claimsByPlayer = new Map<string, WaiverClaim[]>();
  for (const claim of claims) {
    const playerClaims = claimsByPlayer.get(claim.playerToAdd) ?? [];
    playerClaims.push(claim);
    claimsByPlayer.set(claim.playerToAdd, playerClaims);
  }

  const decided = new Set<string>();
  const sortedPlayers = [...claimsByPlayer.keys()].sort((a, b) => a.localeCompare(b));

  for (const playerId of sortedPlayers) {
    const playerClaims = claimsByPlayer.get(playerId) ?? [];
    const pendingForPlayer = playerClaims.filter((claim) => !decided.has(claim.id));
    if (pendingForPlayer.length === 0) continue;

    if (ownedPlayers.has(playerId)) {
      for (const claim of pendingForPlayer) {
        invalids.push({ ...claim, reasonCode: "player_already_owned" });
        decided.add(claim.id);
      }
      continue;
    }

    const sorted = [...pendingForPlayer].sort((a, b) => {
      if (a.bidAmount !== b.bidAmount) return b.bidAmount - a.bidAmount;

      const priorityA = managerPriorities[a.managerId] ?? Infinity;
      const priorityB = managerPriorities[b.managerId] ?? Infinity;
      if (priorityA !== priorityB) return priorityA - priorityB;

      if (a.submittedAt.getTime() !== b.submittedAt.getTime()) {
        return a.submittedAt.getTime() - b.submittedAt.getTime();
      }

      return a.id.localeCompare(b.id);
    });

    const winner = sorted[0];
    const losers = sorted.slice(1);
    const managerBudget = budgets[winner.managerId] ?? 0;
    const rosterSlots = rosters[winner.managerId] ?? 0;

    let invalidReason: string | null = null;
    if (winner.bidAmount > managerBudget) {
      invalidReason = "insufficient_budget";
    } else if (rosterSlots <= 0) {
      invalidReason = "roster_full";
    }

    if (invalidReason) {
      invalids.push({ ...winner, reasonCode: invalidReason });
      decided.add(winner.id);
      for (const loser of losers) {
        losses.push({ ...loser, reasonCode: "player_unavailable" });
        decided.add(loser.id);
      }
      continue;
    }

    wins.push({ ...winner, finalBid: winner.bidAmount });
    decided.add(winner.id);
    budgets[winner.managerId] = managerBudget - winner.bidAmount;
    rosters[winner.managerId] = rosterSlots - 1;

    for (const loser of losers) {
      losses.push({ ...loser, reasonCode: "outbid" });
      decided.add(loser.id);
    }

    for (const pending of claims) {
      if (pending.managerId !== winner.managerId || decided.has(pending.id)) continue;
      if (pending.bidAmount > budgets[winner.managerId]) {
        losses.push({ ...pending, reasonCode: "insufficient_budget_after_win" });
        decided.add(pending.id);
      } else if (rosters[winner.managerId] <= 0) {
        losses.push({ ...pending, reasonCode: "roster_full_after_win" });
        decided.add(pending.id);
      }
    }
  }

  return { wins, losses, invalids };
}

function toNumberId(value: string | number, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new WaiverWireError("INVALID_INPUT", `${field} must be a positive integer`);
  }
  return parsed;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

export class WaiverWireService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  private async assertDraftLeague(leagueId: string) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { id: true, leagueFormat: true, waiverBudget: true },
    });
    if (!league) {
      throw new WaiverWireError("LEAGUE_NOT_FOUND", `League ${leagueId} not found`, 404);
    }
    if (league.leagueFormat !== LeagueFormat.DRAFT) {
      throw new WaiverWireError(
        "NOT_DRAFT_LEAGUE",
        `League ${leagueId} is not a draft league`,
        409
      );
    }
    return league;
  }

  private async getSpentBudget(tx: any, leagueId: string, squadId: string): Promise<number> {
    if (!tx.waiverClaim?.aggregate) return 0;
    const aggregate = await tx.waiverClaim.aggregate({
      where: { leagueId, squadId, status: WaiverClaimStatus.WON },
      _sum: { bidAmount: true },
    });
    return aggregate?._sum?.bidAmount ?? 0;
  }

  private async ensurePriority(tx: any, leagueId: string, squadId: string): Promise<number> {
    const existing = await tx.waiverPriority.findUnique({
      where: { leagueId_squadId: { leagueId, squadId } },
    });
    if (existing) return existing.priority;

    const lowest = await tx.waiverPriority.findFirst({
      where: { leagueId },
      orderBy: { priority: "desc" },
      select: { priority: true },
    });
    const priority = (lowest?.priority ?? 0) + 1;
    await tx.waiverPriority.create({ data: { leagueId, squadId, priority } });
    return priority;
  }

  public async listWaiverPool(leagueId: string, filters: WaiverPoolFilters = {}) {
    await this.assertDraftLeague(leagueId);

    const ownerships = await this.db.draftPlayerOwnership.findMany({
      where: { leagueId },
      select: { playerId: true },
    });
    const ownedIds = ownerships.map((ownership: { playerId: number }) => ownership.playerId);

    const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
    const where: Record<string, unknown> = {
      isAvailable: true,
      ...(ownedIds.length > 0 ? { id: { notIn: ownedIds } } : {}),
      ...(filters.position ? { position: filters.position } : {}),
      ...(filters.search
        ? { displayName: { contains: filters.search.trim(), mode: "insensitive" } }
        : {}),
    };

    const players = await this.db.player.findMany({
      where,
      include: { team: true },
      orderBy: [{ totalPoints: "desc" }, { form: "desc" }],
      take: limit,
    });

    return players.map((player: any) => ({ ...player, isFreeAgent: true }));
  }

  public async listClaims(leagueId: string, gameweekId?: number) {
    await this.assertDraftLeague(leagueId);
    return this.db.waiverClaim.findMany({
      where: {
        leagueId,
        ...(gameweekId !== undefined ? { gameweekId } : {}),
      },
      include: {
        playerToAdd: { select: { id: true, displayName: true, position: true } },
        playerToDrop: { select: { id: true, displayName: true, position: true } },
      },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    });
  }

  public async submitClaim(input: SubmitWaiverClaimInput) {
    if (!Number.isInteger(input.gameweekId) || input.gameweekId <= 0) {
      throw new WaiverWireError("INVALID_GAMEWEEK", "gameweekId must be a positive integer");
    }
    if (!Number.isInteger(input.bidAmount) || input.bidAmount < 0) {
      throw new WaiverWireError("INVALID_BID", "bidAmount must be a non-negative integer");
    }

    return this.db.$transaction(async (tx: any) => {
      const league = await this.assertDraftLeague(input.leagueId);

      const membership = await tx.leagueMember.findFirst({
        where: { leagueId: input.leagueId, squadId: input.squadId, userId: input.userId },
        select: { id: true },
      });
      if (!membership) {
        throw new WaiverWireError(
          "NOT_LEAGUE_MEMBER",
          "You must be a member of this draft league to submit a waiver claim",
          403
        );
      }

      const playerToAdd = await tx.player.findUnique({
        where: { id: input.playerToAddId },
        select: { id: true, displayName: true },
      });
      if (!playerToAdd) {
        throw new WaiverWireError("PLAYER_NOT_FOUND", "Player to add was not found", 404);
      }

      const existingOwnership = await tx.draftPlayerOwnership.findUnique({
        where: { leagueId_playerId: { leagueId: input.leagueId, playerId: input.playerToAddId } },
      });
      if (existingOwnership) {
        throw new WaiverWireError(
          "PLAYER_NOT_IN_WAIVER_POOL",
          `${playerToAdd.displayName} is already owned in this draft league`,
          409
        );
      }

      if (input.playerToDropId !== undefined && input.playerToDropId !== null) {
        const droppedOwnership = await tx.draftPlayerOwnership.findUnique({
          where: { leagueId_playerId: { leagueId: input.leagueId, playerId: input.playerToDropId } },
        });
        if (!droppedOwnership || droppedOwnership.squadId !== input.squadId) {
          throw new WaiverWireError(
            "INVALID_DROP",
            "The player to drop is not owned by this squad",
            400
          );
        }
      }

      const rosterCount = await tx.draftPlayerOwnership.count({
        where: { leagueId: input.leagueId, squadId: input.squadId },
      });
      const hasDrop = input.playerToDropId !== undefined && input.playerToDropId !== null;
      if (rosterCount >= SQUAD_RULES.TOTAL_PLAYERS && !hasDrop) {
        throw new WaiverWireError(
          "ROSTER_FULL",
          "Squad roster is full; include a player to drop",
          409
        );
      }

      const spent = await this.getSpentBudget(tx, input.leagueId, input.squadId);
      const remainingBudget = (league.waiverBudget ?? 100) - spent;
      if (input.bidAmount > remainingBudget) {
        throw new WaiverWireError(
          "INSUFFICIENT_WAIVER_BUDGET",
          `Bid exceeds remaining waiver budget of ${remainingBudget}`,
          409
        );
      }

      const priority = await this.ensurePriority(tx, input.leagueId, input.squadId);

      try {
        return await tx.waiverClaim.create({
          data: {
            leagueId: input.leagueId,
            squadId: input.squadId,
            userId: input.userId,
            gameweekId: input.gameweekId,
            playerToAddId: input.playerToAddId,
            playerToDropId: input.playerToDropId ?? null,
            bidAmount: input.bidAmount,
            priority,
            status: WaiverClaimStatus.PENDING,
          },
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new WaiverWireError(
            "DUPLICATE_CLAIM",
            "This squad already has a pending claim for that player in this gameweek",
            409
          );
        }
        throw error;
      }
    });
  }

  public async cancelClaim(claimId: string, userId?: string) {
    const claim = await this.db.waiverClaim.findUnique({ where: { id: claimId } });
    if (!claim) {
      throw new WaiverWireError("CLAIM_NOT_FOUND", "Waiver claim not found", 404);
    }
    if (claim.status !== WaiverClaimStatus.PENDING) {
      throw new WaiverWireError("CLAIM_NOT_PENDING", "Only pending claims can be cancelled", 409);
    }
    if (userId && claim.userId !== userId) {
      throw new WaiverWireError(
        "CLAIM_FORBIDDEN",
        "You can only cancel your own waiver claims",
        403
      );
    }
    return this.db.waiverClaim.update({
      where: { id: claimId },
      data: {
        status: WaiverClaimStatus.CANCELLED,
        resolutionReason: "cancelled",
        resolvedAt: new Date(),
      },
    });
  }

  private async applyDecisionSet(
    tx: any,
    leagueId: string,
    gameweekId: number,
    decisions: WaiverResolutionDecisionSet,
    claimsById: Map<string, PrismaWaiverClaim>,
    leagueWaiverBudget: number
  ): Promise<void> {
    const resolvedAt = new Date();

    for (const win of decisions.wins) {
      const playerToAddId = toNumberId(win.playerToAdd, "playerToAdd");
      const playerToDropId = win.playerToDrop
        ? toNumberId(win.playerToDrop, "playerToDrop")
        : null;
      const dbClaim = claimsById.get(win.id);
      const squad = dbClaim
        ? null
        : await tx.squad.findUnique({
            where: { id: win.managerId },
            select: { userId: true },
          });
      const userId = dbClaim?.userId ?? squad?.userId;
      if (!userId) {
        throw new WaiverWireError("SQUAD_NOT_FOUND", `Squad ${win.managerId} not found`, 404);
      }

      if (playerToDropId !== null) {
        await tx.draftPlayerOwnership.deleteMany({
          where: { leagueId, squadId: win.managerId, playerId: playerToDropId },
        });
        if (tx.squadPlayer?.deleteMany) {
          await tx.squadPlayer.deleteMany({
            where: { squadId: win.managerId, playerId: playerToDropId },
          });
        }
      }

      await tx.draftPlayerOwnership.create({
        data: {
          leagueId,
          squadId: win.managerId,
          userId,
          playerId: playerToAddId,
          roundDrafted: 0,
          pickNumber: 0,
        },
      });

      if (tx.squadPlayer?.upsert && tx.player?.findUnique) {
        const player = await tx.player.findUnique({
          where: { id: playerToAddId },
          select: { price: true },
        });
        if (player) {
          const existingCount = await tx.squadPlayer.count({ where: { squadId: win.managerId } });
          await tx.squadPlayer.upsert({
            where: { squadId_playerId: { squadId: win.managerId, playerId: playerToAddId } },
            update: {},
            create: {
              squadId: win.managerId,
              playerId: playerToAddId,
              purchasePrice: player.price,
              positionOrder: existingCount + 1,
              isStarter: existingCount < SQUAD_RULES.STARTERS,
              isCaptain: false,
              isViceCaptain: false,
            },
          });
        }
      }

      if (tx.waiverPriority?.findFirst && tx.waiverPriority?.upsert) {
        const maxPriority = await tx.waiverPriority.findFirst({
          where: { leagueId },
          orderBy: { priority: "desc" },
          select: { priority: true },
        });
        const nextPriority = (maxPriority?.priority ?? 0) + 1;
        await tx.waiverPriority.upsert({
          where: { leagueId_squadId: { leagueId, squadId: win.managerId } },
          update: { priority: nextPriority },
          create: { leagueId, squadId: win.managerId, priority: Math.max(1, nextPriority) },
        });
      }

      await tx.waiverClaim.updateMany({
        where: { id: win.id, status: WaiverClaimStatus.PENDING },
        data: {
          status: WaiverClaimStatus.WON,
          resolutionReason: "won",
          resolvedAt,
        },
      });
    }

    for (const decision of [...decisions.losses, ...decisions.invalids]) {
      const status =
        decision.reasonCode === "outbid" ||
        decision.reasonCode?.startsWith("insufficient_budget_after_win") ||
        decision.reasonCode === "roster_full_after_win"
          ? WaiverClaimStatus.LOST
          : WaiverClaimStatus.INVALID;
      await tx.waiverClaim.updateMany({
        where: { id: decision.id, status: WaiverClaimStatus.PENDING },
        data: {
          status,
          resolutionReason: decision.reasonCode,
          resolvedAt,
        },
      });
    }
  }

  public async resolveWindow(leagueId: string, gameweekId: number) {
    const league = await this.assertDraftLeague(leagueId);

    const existingResolution = await this.db.waiverResolution.findUnique({
      where: { leagueId_gameweekId: { leagueId, gameweekId } },
    });
    if (existingResolution) {
      return {
        alreadyResolved: true,
        wins: [] as WaiverResolutionDecisionSet["wins"],
        losses: [] as WaiverResolutionDecisionSet["losses"],
        invalids: [] as WaiverResolutionDecisionSet["invalids"],
      };
    }

    const dbClaims: PrismaWaiverClaim[] = await this.db.waiverClaim.findMany({
      where: { leagueId, gameweekId, status: WaiverClaimStatus.PENDING },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    });
    const claimsById = new Map(dbClaims.map((claim) => [claim.id, claim]));
    const priorities: Record<string, number> = {};
    const budgets: Record<string, number> = {};
    const rosters: Record<string, number> = {};

    const priorityRows = await this.db.waiverPriority.findMany({ where: { leagueId } });
    for (const row of priorityRows) {
      priorities[row.squadId] = row.priority;
    }

    const ownershipRows = await this.db.draftPlayerOwnership.findMany({
      where: { leagueId },
      select: { playerId: true, squadId: true },
    });
    const ownedPlayers = new Set<string>(
      (ownershipRows as Array<{ playerId: number }>).map((row) => String(row.playerId))
    );

    const squadIds = [...new Set(dbClaims.map((claim) => claim.squadId))];
    for (const squadId of squadIds) {
      const spent = await this.getSpentBudget(this.db, leagueId, squadId);
      budgets[squadId] = (league.waiverBudget ?? 100) - spent;
      const ownedCount = ownershipRows.filter(
        (row: { squadId: string }) => row.squadId === squadId
      ).length;
      rosters[squadId] = Math.max(0, SQUAD_RULES.TOTAL_PLAYERS - ownedCount);
      if (priorities[squadId] === undefined) {
        const priorityRow = await this.db.waiverPriority.findUnique({
          where: { leagueId_squadId: { leagueId, squadId } },
        });
        priorities[squadId] = priorityRow?.priority ?? Number.MAX_SAFE_INTEGER;
      }
    }

    const engineClaims: WaiverClaim[] = dbClaims.map((claim) => ({
      id: claim.id,
      leagueId: claim.leagueId,
      gameweek: claim.gameweekId,
      managerId: claim.squadId,
      playerToAdd: String(claim.playerToAddId),
      playerToDrop: claim.playerToDropId ? String(claim.playerToDropId) : undefined,
      bidAmount: claim.bidAmount,
      status: "pending",
      submittedAt: claim.submittedAt,
    }));

    const decisions = resolveWaiverClaimsEngine(
      engineClaims,
      priorities,
      budgets,
      rosters,
      ownedPlayers
    );

    let applied = true;
    await this.db.$transaction(async (tx: any) => {
      try {
        await tx.waiverResolution.create({ data: { leagueId, gameweekId } });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          applied = false;
          return;
        }
        throw error;
      }

      await this.applyDecisionSet(
        tx,
        leagueId,
        gameweekId,
        decisions,
        claimsById,
        league.waiverBudget ?? 100
      );
    });

    return {
      alreadyResolved: !applied,
      ...(applied ? decisions : { wins: [], losses: [], invalids: [] }),
    };
  }
}

export const waiverWireService = new WaiverWireService();

/**
 * Legacy service-style exports retained for existing callers. New code should
 * use WaiverWireService so league, membership, and roster validation stay in
 * one place.
 */
export async function applyWaiverResolution(
  leagueId: string,
  gameweek: number,
  decisions: WaiverResolutionDecisionSet
): Promise<void> {
  await prisma.$transaction(async (tx: any) => {
    const existingResolution = await tx.waiverResolution.findUnique({
      where: { leagueId_gameweekId: { leagueId, gameweekId: gameweek } },
    });
    if (existingResolution) return;

    await tx.waiverResolution.create({ data: { leagueId, gameweekId: gameweek } });
    const service = new WaiverWireService(prisma);
    await (service as any).applyDecisionSet(tx, leagueId, gameweek, decisions, new Map(), 100);
  });
}

export async function submitWaiverClaim(
  leagueId: string,
  managerId: string,
  playerToAdd: string,
  playerToDrop: string | undefined,
  bidAmount: number
): Promise<PrismaWaiverClaim> {
  const membership = await prisma.leagueMember.findFirst({
    where: { leagueId, squadId: managerId },
    select: { userId: true },
  });
  if (!membership) {
    throw new WaiverWireError("NOT_LEAGUE_MEMBER", "Squad is not a member of this league", 403);
  }

  const gameweek =
    (await prisma.gameweek.findFirst({ where: { isCurrent: true } })) ??
    (await prisma.gameweek.findFirst({ orderBy: { deadline: "asc" } }));
  if (!gameweek) {
    throw new WaiverWireError("NO_GAMEWEEK", "No gameweek is available for waiver claims", 409);
  }

  return new WaiverWireService(prisma).submitClaim({
    leagueId,
    squadId: managerId,
    userId: membership.userId,
    gameweekId: gameweek.id,
    playerToAddId: toNumberId(playerToAdd, "playerToAdd"),
    playerToDropId: playerToDrop ? toNumberId(playerToDrop, "playerToDrop") : null,
    bidAmount,
  });
}

export async function cancelWaiverClaim(claimId: string): Promise<PrismaWaiverClaim> {
  return new WaiverWireService(prisma).cancelClaim(claimId);
}
