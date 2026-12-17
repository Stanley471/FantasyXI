import { LeagueFormat } from "@prisma/client";
import { prisma } from "../../config/db.js";

export interface DraftOwnershipRecord {
  id: string;
  leagueId: string;
  playerId: number;
  squadId: string;
  userId: string;
  roundDrafted: number;
  pickNumber: number;
  draftedAt: Date;
}

export interface DraftOwnershipConflict {
  leagueId: string;
  playerId: number;
  ownedBySquadId: string;
}

export class DraftLeagueError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "DraftLeagueError";
  }
}

export class NotDraftLeagueError extends DraftLeagueError {
  constructor(leagueId: string) {
    super("NOT_DRAFT_LEAGUE", `League ${leagueId} is not configured as a draft league`);
    this.name = "NotDraftLeagueError";
  }
}

export class DraftMemberNotFoundError extends DraftLeagueError {
  constructor(leagueId: string, squadId: string) {
    super(
      "DRAFT_MEMBER_NOT_FOUND",
      `Squad ${squadId} is not a member of draft league ${leagueId}`
    );
    this.name = "DraftMemberNotFoundError";
  }
}

export class DraftOwnershipConflictError extends DraftLeagueError {
  constructor(public readonly conflicts: DraftOwnershipConflict[]) {
    const first = conflicts[0];
    super(
      "PLAYER_ALREADY_OWNED",
      first
        ? `Player ${first.playerId} is already owned by squad ${first.ownedBySquadId} in league ${first.leagueId}`
        : "Player is already owned in this draft league"
    );
    this.name = "DraftOwnershipConflictError";
  }
}

/**
 * Pure exclusivity check used by both API validation and unit tests.
 * Ownership records belonging to the requesting squad are not conflicts.
 */
export function findDraftOwnershipConflicts(
  leagueId: string,
  playerIds: number[],
  ownerships: Array<Pick<DraftOwnershipRecord, "leagueId" | "playerId" | "squadId">>,
  requestingSquadId?: string
): DraftOwnershipConflict[] {
  const requested = new Set(playerIds.filter((id) => Number.isInteger(id) && id > 0));
  const conflicts: DraftOwnershipConflict[] = [];

  for (const ownership of ownerships) {
    if (ownership.leagueId !== leagueId) continue;
    if (!requested.has(ownership.playerId)) continue;
    if (requestingSquadId && ownership.squadId === requestingSquadId) continue;
    conflicts.push({
      leagueId,
      playerId: ownership.playerId,
      ownedBySquadId: ownership.squadId,
    });
  }

  return conflicts;
}

export class DraftOwnershipService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma) {}

  public async ensureDraftLeague(leagueId: string) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { id: true, leagueFormat: true, waiverBudget: true, status: true },
    });
    if (!league) {
      throw new DraftLeagueError("LEAGUE_NOT_FOUND", `League ${leagueId} not found`);
    }
    if (league.leagueFormat !== LeagueFormat.DRAFT) {
      throw new NotDraftLeagueError(leagueId);
    }
    return league;
  }

  public async ensureMember(leagueId: string, squadId: string, userId?: string) {
    const membership = await this.db.leagueMember.findFirst({
      where: {
        leagueId,
        squadId,
        ...(userId ? { userId } : {}),
      },
      select: { id: true, leagueId: true, squadId: true, userId: true, status: true },
    });
    if (!membership) {
      throw new DraftMemberNotFoundError(leagueId, squadId);
    }
    return membership;
  }

  public async getOwnerships(leagueId: string): Promise<DraftOwnershipRecord[]> {
    await this.ensureDraftLeague(leagueId);
    return this.db.draftPlayerOwnership.findMany({
      where: { leagueId },
      orderBy: [{ pickNumber: "asc" }, { draftedAt: "asc" }],
    });
  }

  public async getPlayerOwner(leagueId: string, playerId: number): Promise<DraftOwnershipRecord | null> {
    return this.db.draftPlayerOwnership.findUnique({
      where: { leagueId_playerId: { leagueId, playerId } },
    });
  }

  public async validateExclusiveOwnership(
    leagueId: string,
    playerIds: number[],
    requestingSquadId?: string
  ): Promise<void> {
    if (playerIds.length === 0) return;
    await this.ensureDraftLeague(leagueId);

    const ownerships = await this.db.draftPlayerOwnership.findMany({
      where: { leagueId, playerId: { in: playerIds } },
      select: { leagueId: true, playerId: true, squadId: true },
    });
    const conflicts = findDraftOwnershipConflicts(
      leagueId,
      playerIds,
      ownerships,
      requestingSquadId
    );
    if (conflicts.length > 0) {
      throw new DraftOwnershipConflictError(conflicts);
    }
  }

  public async recordPick(input: {
    leagueId: string;
    squadId: string;
    userId: string;
    playerId: number;
    roundDrafted?: number;
    pickNumber?: number;
  }): Promise<DraftOwnershipRecord> {
    if (!Number.isInteger(input.playerId) || input.playerId <= 0) {
      throw new DraftLeagueError("INVALID_PLAYER", "playerId must be a positive integer");
    }

    await this.ensureDraftLeague(input.leagueId);
    await this.ensureMember(input.leagueId, input.squadId, input.userId);

    const run = async (tx: any): Promise<DraftOwnershipRecord> => {
      const existing = await tx.draftPlayerOwnership.findUnique({
        where: { leagueId_playerId: { leagueId: input.leagueId, playerId: input.playerId } },
      });
      if (existing) {
        throw new DraftOwnershipConflictError([
          {
            leagueId: input.leagueId,
            playerId: input.playerId,
            ownedBySquadId: existing.squadId,
          },
        ]);
      }

      return tx.draftPlayerOwnership.create({
        data: {
          leagueId: input.leagueId,
          squadId: input.squadId,
          userId: input.userId,
          playerId: input.playerId,
          roundDrafted: Math.max(1, input.roundDrafted ?? 1),
          pickNumber: Math.max(0, input.pickNumber ?? 0),
        },
      });
    };

    try {
      if (typeof this.db.$transaction === "function") {
        return await this.db.$transaction(run);
      }
      return await run(this.db);
    } catch (error: any) {
      if (error?.code === "P2002") {
        throw new DraftOwnershipConflictError([
          {
            leagueId: input.leagueId,
            playerId: input.playerId,
            ownedBySquadId: "another squad",
          },
        ]);
      }
      throw error;
    }
  }

  public async releasePlayer(leagueId: string, squadId: string, playerId: number): Promise<boolean> {
    await this.ensureDraftLeague(leagueId);
    const result = await this.db.draftPlayerOwnership.deleteMany({
      where: { leagueId, squadId, playerId },
    });
    return (result?.count ?? 0) > 0;
  }
}

export const draftOwnershipService = new DraftOwnershipService();
