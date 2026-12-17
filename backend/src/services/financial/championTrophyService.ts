/**
 * Automated Champion Trophy SBT minting worker (issue #619).
 *
 * When a league settles, a durable ChampionTrophyMint row is queued for the
 * league's final season. The worker resolves the champion from the finished
 * playoff bracket when one exists, otherwise from final standings, resolves
 * the champion's linked Stellar wallet, and invokes the soulbound trophy
 * contract's mint method.
 *
 * Idempotency is layered:
 *  - (league_id, season) is unique in PostgreSQL, so repeated settlement
 *    events converge on one row.
 *  - The deterministic token id is derived from league + season, and the
 *    contract itself rejects a second token for the same league/season.
 *  - Before submitting, the worker checks has_trophy on Soroban, and after an
 *    uncertain submission it re-checks on-chain state before retrying.
 *  - Row leases prevent concurrent workers from submitting the same mint.
 */

import { createHash } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { prisma } from "../../config/db.js";
import {
  LeagueStatus,
  MembershipStatus,
  ScoringType,
} from "../../types/index.js";
import { LeagueService } from "../league/leagueService.js";
import { toContractLeagueId } from "./contractLeagueId.js";
import { canonicalJson } from "./gameweekAuditAnchorService.js";
import {
  ChampionTrophyOnChainClient,
  type ChampionTrophyClientLike,
} from "./championTrophyClient.js";

export const TROPHY_MINT_MAX_ATTEMPTS = 8;
export const TROPHY_MINT_LOCK_MS = 5 * 60 * 1000;
const TROPHY_RETRY_BASE_MS = 60 * 1000;
const TROPHY_RETRY_MAX_MS = 60 * 60 * 1000;
const TROPHY_SUBMITTED_RECHECK_MS = 5 * 60 * 1000;

const TROPHY_ERROR_NOT_AUTHORIZED = 3;
const TROPHY_ERROR_INVALID_MINTER = 4;
const TROPHY_ERROR_INVALID_TOKEN_ID = 5;
const TROPHY_ERROR_INVALID_SEASON = 6;
const TROPHY_ERROR_INVALID_METADATA = 7;
const TROPHY_ERROR_TROPHY_ALREADY_MINTED = 8;
const TROPHY_ERROR_LEAGUE_SEASON_ALREADY_AWARDED = 9;

export interface TrophyChampionMember {
  id: string;
  userId: string;
  rank: number | null;
  totalPoints: number;
  h2hPoints: number;
  pointsFor: number;
  pointsAgainst: number;
  matchesWon: number;
  stellarAddress?: string | null;
  user?: {
    wallet?: { stellarAddress?: string | null } | null;
  } | null;
}

export interface TrophyPlayoffFixture {
  homeMemberId: string;
  awayMemberId: string | null;
  homeScore: number | null;
  awayScore: number | null;
  isPlayoff: boolean;
  playoffRound: number | null;
  playoffSlot?: number | null;
}

export interface TrophyMetadataInput {
  leagueId: string;
  leagueName: string;
  season: string;
  championUserId: string;
  recipient: string;
  endGameweekId: number;
}

export interface ChampionTrophyServiceOptions {
  db?: any;
  client?: ChampionTrophyClientLike;
  contractId?: string;
  minterSecret?: string;
  now?: () => Date;
  logger?: Pick<Console, "info" | "warn" | "error">;
  maxAttempts?: number;
}

export interface TrophyMintBatchResult {
  processed: number;
  confirmed: number;
  failed: number;
}

/** Deterministic nonzero token id for a league-season trophy. */
export function deriveTrophyTokenId(leagueId: string, season: string): bigint {
  const contractLeagueId = toContractLeagueId(leagueId);
  const digest = createHash("sha256")
    .update(`fantasyxi:champion-trophy:v1:${contractLeagueId}:${season}`)
    .digest();
  const tokenId = digest.readBigUInt64BE(0) & 0x7fffffffffffffffn;
  return tokenId === 0n ? 1n : tokenId;
}

/** Stable metadata commitment stored on the trophy contract. */
export function computeTrophyMetadataHash(input: TrophyMetadataInput): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        version: 1,
        type: "champion-trophy",
        leagueId: input.leagueId,
        leagueName: input.leagueName,
        season: input.season,
        championUserId: input.championUserId,
        recipient: input.recipient,
        endGameweekId: input.endGameweekId,
      })
    )
    .digest("hex");
}

function compareClassicChampions(
  left: TrophyChampionMember,
  right: TrophyChampionMember
): number {
  return (
    right.totalPoints - left.totalPoints ||
    (left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0)
  );
}

function compareH2HChampions(
  left: TrophyChampionMember,
  right: TrophyChampionMember
): number {
  return (
    right.h2hPoints - left.h2hPoints ||
    right.pointsFor - left.pointsFor ||
    right.pointsFor - right.pointsAgainst -
      (left.pointsFor - left.pointsAgainst) ||
    right.matchesWon - left.matchesWon ||
    (left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0)
  );
}

/**
 * Resolves the champion: a completed playoff final wins first, then final
 * rank 1, then the best active member by scoring rules (for the window where
 * standings recalculation has not run yet).
 */
export function resolveChampion(
  members: TrophyChampionMember[],
  fixtures: TrophyPlayoffFixture[],
  scoringType: string
): TrophyChampionMember | null {
  if (members.length === 0) return null;
  const membersById = new Map(members.map((member) => [member.id, member]));

  const finishedPlayoffs = fixtures.filter(
    (fixture) =>
      fixture.isPlayoff &&
      fixture.homeScore !== null &&
      fixture.awayScore !== null &&
      fixture.awayMemberId !== null
  );
  if (finishedPlayoffs.length > 0) {
    const finalRound = Math.max(
      ...finishedPlayoffs.map((fixture) => fixture.playoffRound ?? 1)
    );
    const finalFixtures = finishedPlayoffs.filter(
      (fixture) => (fixture.playoffRound ?? 1) === finalRound
    );
    if (finalFixtures.length === 1) {
      const final = finalFixtures[0];
      if (final.homeScore !== null && final.awayScore !== null && final.awayMemberId) {
        const winnerId = LeagueService.resolvePlayoffWinner(
          {
            homeMemberId: final.homeMemberId,
            awayMemberId: final.awayMemberId,
            homeScore: final.homeScore,
            awayScore: final.awayScore,
          },
          membersById as any
        );
        const champion = membersById.get(winnerId);
        if (champion) return champion;
      }
    }
  }

  const ranked = [...members]
    .filter((member) => typeof member.rank === "number" && member.rank > 0)
    .sort(
      (left, right) =>
        (left.rank as number) - (right.rank as number) ||
        (scoringType === ScoringType.HEAD_TO_HEAD
          ? compareH2HChampions(left, right)
          : compareClassicChampions(left, right))
    );
  if (ranked.length > 0) return ranked[0];

  const sorted = [...members].sort(
    scoringType === ScoringType.HEAD_TO_HEAD
      ? compareH2HChampions
      : compareClassicChampions
  );
  return sorted[0] ?? null;
}

/** Returns the champion's linked Stellar address, or null when absent/invalid. */
export function resolveChampionWallet(member: TrophyChampionMember): string | null {
  const candidates = [
    member.stellarAddress,
    member.user?.wallet?.stellarAddress,
  ];
  for (const candidate of candidates) {
    if (candidate && StrKey.isValidEd25519PublicKey(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isPermanentContractError(code: number | undefined): boolean {
  return (
    code === TROPHY_ERROR_NOT_AUTHORIZED ||
    code === TROPHY_ERROR_INVALID_MINTER ||
    code === TROPHY_ERROR_INVALID_TOKEN_ID ||
    code === TROPHY_ERROR_INVALID_SEASON ||
    code === TROPHY_ERROR_INVALID_METADATA
  );
}

function isAlreadyMintedContractError(code: number | undefined): boolean {
  return (
    code === TROPHY_ERROR_TROPHY_ALREADY_MINTED ||
    code === TROPHY_ERROR_LEAGUE_SEASON_ALREADY_AWARDED
  );
}

export class ChampionTrophyService {
  private readonly db: any;
  private readonly client: ChampionTrophyClientLike;
  private readonly now: () => Date;
  private readonly logger: Pick<Console, "info" | "warn" | "error">;
  private readonly maxAttempts: number;

  constructor(options: ChampionTrophyServiceOptions = {}) {
    this.db = options.db ?? prisma;
    this.client =
      options.client ??
      new ChampionTrophyOnChainClient({
        contractId: options.contractId,
        minterSecret: options.minterSecret,
      });
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? console;
    this.maxAttempts = options.maxAttempts ?? TROPHY_MINT_MAX_ATTEMPTS;
  }

  public isConfigured(): boolean {
    return this.client.isConfigured();
  }

  private normalizeSeason(value: string | null | undefined, fallbackId: number): string {
    const trimmed = (value ?? "").trim();
    if (trimmed.length > 0) return trimmed.slice(0, 64);
    return `gameweek-${fallbackId}`;
  }

  private retryDelayMs(attempts: number): number {
    return Math.min(
      TROPHY_RETRY_MAX_MS,
      TROPHY_RETRY_BASE_MS * 2 ** Math.min(Math.max(attempts - 1, 0), 6)
    );
  }

  /**
   * Creates (or returns) the idempotent pending mint row for a settled league.
   * Called when a league completes and by the periodic recovery worker.
   */
  public async enqueueLeagueSettlement(
    leagueId: string,
    seasonHint?: string | null
  ): Promise<any | null> {
    if (!this.isConfigured()) return null;
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: {
        id: true,
        status: true,
        endGameweekId: true,
        endGameweek: { select: { season: true } },
      },
    });
    if (!league || league.status !== LeagueStatus.COMPLETED) return null;

    const season = this.normalizeSeason(
      seasonHint ?? league.endGameweek?.season,
      league.endGameweekId
    );
    return this.db.championTrophyMint.upsert({
      where: { leagueId_season: { leagueId, season } },
      create: {
        leagueId,
        season,
        status: "PENDING",
        nextAttemptAt: this.now(),
      },
      update: {},
    });
  }

  /**
   * Mints trophies for every league whose final gameweek just settled. Any
   * failure leaves a durable retryable row for the queue worker.
   */
  public async processGameweek(gameweekId: number): Promise<number> {
    if (!this.isConfigured()) return 0;
    const leagues: any[] = await this.db.league.findMany({
      where: {
        status: LeagueStatus.COMPLETED,
        endGameweekId: gameweekId,
      },
      select: {
        id: true,
        endGameweek: { select: { season: true } },
      },
    });
    let confirmed = 0;
    for (const league of leagues) {
      try {
        const row = await this.enqueueLeagueSettlement(
          league.id,
          league.endGameweek?.season
        );
        if (!row) continue;
        const result = await this.processMintRow(row);
        if (result?.status === "CONFIRMED") confirmed++;
      } catch (error) {
        this.logger.error(
          `[trophy] Failed to process trophy for league ${league.id}: ${(error as Error).message}`
        );
      }
    }
    return confirmed;
  }

  /**
   * Periodic recovery entrypoint: queues completed leagues that predate the
   * feature (or were missed by a crash) and retries due pending/submitted rows.
   */
  public async processCompletedLeagues(
    limit = 50
  ): Promise<{ scanned: number; confirmed: number }> {
    if (!this.isConfigured()) return { scanned: 0, confirmed: 0 };
    const leagues: any[] = await this.db.league.findMany({
      where: {
        status: LeagueStatus.COMPLETED,
        championTrophyMints: { none: {} },
      },
      select: {
        id: true,
        endGameweek: { select: { season: true } },
      },
      take: limit,
    });
    let confirmed = 0;
    for (const league of leagues) {
      try {
        const row = await this.enqueueLeagueSettlement(
          league.id,
          league.endGameweek?.season
        );
        if (!row) continue;
        const result = await this.processMintRow(row);
        if (result?.status === "CONFIRMED") confirmed++;
      } catch (error) {
        this.logger.error(
          `[trophy] Recovery mint failed for league ${league.id}: ${(error as Error).message}`
        );
      }
    }
    const retried = await this.processPendingMints(limit);
    return {
      scanned: leagues.length + retried.processed,
      confirmed: confirmed + retried.confirmed,
    };
  }

  /** Processes all due pending, failed and uncertain-submitted mints. */
  public async processPendingMints(limit = 25): Promise<TrophyMintBatchResult> {
    const empty = { processed: 0, confirmed: 0, failed: 0 };
    if (!this.isConfigured()) return empty;
    const now = this.now();
    const rows: any[] = await this.db.championTrophyMint.findMany({
      where: {
        status: { in: ["PENDING", "FAILED", "SUBMITTED"] },
        nextAttemptAt: { lte: now },
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
      orderBy: { nextAttemptAt: "asc" },
      take: limit,
    });
    let confirmed = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const result = await this.processMintRow(row);
        if (result?.status === "CONFIRMED") confirmed++;
        else if (result?.status === "FAILED" || result?.status === "SKIPPED") failed++;
      } catch (error) {
        failed++;
        this.logger.error(
          `[trophy] Failed to process mint ${row.id}: ${(error as Error).message}`
        );
      }
    }
    return { processed: rows.length, confirmed, failed };
  }

  /** Enqueues and immediately processes one completed league. */
  public async processLeague(leagueId: string): Promise<any | null> {
    if (!this.isConfigured()) return null;
    const row = await this.enqueueLeagueSettlement(leagueId);
    if (!row) return null;
    return this.processMintRow(row);
  }

  private async loadLeagueContext(leagueId: string): Promise<{
    league: any;
    members: TrophyChampionMember[];
    fixtures: TrophyPlayoffFixture[];
  } | null> {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: {
        id: true,
        name: true,
        status: true,
        scoringType: true,
        endGameweekId: true,
      },
    });
    if (!league) return null;
    const members: TrophyChampionMember[] = await this.db.leagueMember.findMany({
      where: { leagueId, status: MembershipStatus.ACTIVE },
      select: {
        id: true,
        userId: true,
        rank: true,
        totalPoints: true,
        h2hPoints: true,
        pointsFor: true,
        pointsAgainst: true,
        matchesWon: true,
        stellarAddress: true,
        user: { select: { wallet: { select: { stellarAddress: true } } } },
      },
    });
    const fixtures: TrophyPlayoffFixture[] = await this.db.leagueFixture.findMany({
      where: {
        leagueId,
        gameweekId: league.endGameweekId,
        isPlayoff: true,
        isCup: false,
        isFinished: true,
      },
      select: {
        homeMemberId: true,
        awayMemberId: true,
        homeScore: true,
        awayScore: true,
        isPlayoff: true,
        playoffRound: true,
        playoffSlot: true,
      },
    });

    if (league.scoringType !== ScoringType.HEAD_TO_HEAD) {
      try {
        const standings = await new LeagueService(this.db).getLeagueStandings(leagueId);
        const standingByUserId = new Map<string, { rank: number; totalPoints: number }>(
          standings.standings.map((entry: any) => [
            entry.userId,
            { rank: entry.rank, totalPoints: entry.totalPoints },
          ])
        );
        for (const member of members) {
          const standing = standingByUserId.get(member.userId);
          if (standing) {
            member.rank = standing.rank;
            member.totalPoints = standing.totalPoints;
          }
        }
      } catch (error) {
        this.logger.warn(
          `[trophy] Falling back to stored standings for league ${leagueId}: ${(error as Error).message}`
        );
      }
    }

    return { league, members, fixtures };
  }

  private async markFailure(
    row: any,
    attempts: number,
    message: string,
    retryable: boolean
  ): Promise<any> {
    const now = this.now();
    const exhausted = attempts >= this.maxAttempts;
    const terminal = !retryable || exhausted;
    return this.db.championTrophyMint.update({
      where: { id: row.id },
      data: {
        status: terminal ? "SKIPPED" : "FAILED",
        errorMessage: message.slice(0, 1000),
        lockedUntil: null,
        nextAttemptAt: terminal
          ? now
          : new Date(now.getTime() + this.retryDelayMs(attempts)),
      },
    });
  }

  private async markConfirmedFromChain(
    row: any,
    txHash?: string | null,
    ledgerSeq?: number | null
  ): Promise<any> {
    const now = this.now();
    return this.db.championTrophyMint.update({
      where: { id: row.id },
      data: {
        status: "CONFIRMED",
        txHash: txHash ?? row.txHash ?? null,
        ledgerSeq: ledgerSeq ?? row.ledgerSeq ?? null,
        errorMessage: null,
        lockedUntil: null,
        confirmedAt: now,
        nextAttemptAt: now,
      },
    });
  }

  private async processMintRow(row: any): Promise<any | null> {
    if (!row || row.status === "CONFIRMED" || row.status === "SKIPPED") return row;
    const now = this.now();
    const attempts = (row.attempts ?? 0) + 1;
    if (attempts > this.maxAttempts) {
      return this.markFailure(row, attempts, "Maximum trophy mint attempts exceeded", false);
    }

    const claimed = await this.db.championTrophyMint.updateMany({
      where: {
        id: row.id,
        status: row.status,
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
      data: {
        lockedUntil: new Date(now.getTime() + TROPHY_MINT_LOCK_MS),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count !== 1) return null;

    try {
      const context = await this.loadLeagueContext(row.leagueId);
      if (!context || context.members.length === 0) {
        return this.markFailure(
          row,
          attempts,
          "League has no active members eligible for a champion trophy",
          false
        );
      }

      const champion = resolveChampion(
        context.members,
        context.fixtures,
        String(context.league.scoringType)
      );
      if (!champion) {
        return this.markFailure(
          row,
          attempts,
          "Unable to resolve a league champion",
          true
        );
      }

      const recipient = resolveChampionWallet(champion);
      if (!recipient) {
        return this.markFailure(
          row,
          attempts,
          "Champion has no valid linked Stellar wallet",
          true
        );
      }

      const season = this.normalizeSeason(row.season, context.league.endGameweekId);
      const contractLeagueId = toContractLeagueId(row.leagueId);
      const tokenId = deriveTrophyTokenId(row.leagueId, season);
      const metadataHash = computeTrophyMetadataHash({
        leagueId: row.leagueId,
        leagueName: context.league.name,
        season,
        championUserId: champion.userId,
        recipient,
        endGameweekId: context.league.endGameweekId,
      });

      await this.db.championTrophyMint.update({
        where: { id: row.id },
        data: {
          season,
          championUserId: champion.userId,
          stellarAddress: recipient,
          tokenId: tokenId.toString(),
          metadataHash,
        },
      });

      let alreadyMinted: boolean;
      try {
        alreadyMinted = await this.client.hasTrophy(contractLeagueId, season);
      } catch (error) {
        return this.markFailure(
          row,
          attempts,
          `On-chain trophy lookup failed: ${(error as Error).message}`,
          true
        );
      }
      if (alreadyMinted) {
        const reconciled = await this.markConfirmedFromChain(row);
        this.logger.info(
          `[trophy] Reconciled existing on-chain trophy for league ${row.leagueId} (${season})`
        );
        return reconciled;
      }

      const mintResult = await this.client.mint({
        recipient,
        tokenId,
        leagueId: contractLeagueId,
        season,
        metadataHash,
      });
      if (mintResult.success) {
        const confirmed = await this.markConfirmedFromChain(
          row,
          mintResult.txHash,
          mintResult.ledgerSeq
        );
        this.logger.info(
          `[trophy] Minted champion trophy for league ${row.leagueId} (${season}), tx ${mintResult.txHash ?? "n/a"}`
        );
        return confirmed;
      }

      if (isAlreadyMintedContractError(mintResult.contractErrorCode)) {
        let mintedOnChain = false;
        try {
          mintedOnChain = await this.client.hasTrophy(contractLeagueId, season);
        } catch {
          mintedOnChain = false;
        }
        if (mintedOnChain) {
          return this.markConfirmedFromChain(
            row,
            mintResult.txHash,
            mintResult.ledgerSeq
          );
        }
      }

      const message =
        mintResult.humanError ||
        mintResult.error ||
        "Champion trophy mint failed";
      if (mintResult.uncertain || mintResult.txHash) {
        const submittedAt = this.now();
        return this.db.championTrophyMint.update({
          where: { id: row.id },
          data: {
            status: "SUBMITTED",
            txHash: mintResult.txHash ?? row.txHash ?? null,
            ledgerSeq: mintResult.ledgerSeq ?? row.ledgerSeq ?? null,
            errorMessage: message.slice(0, 1000),
            lockedUntil: null,
            nextAttemptAt: new Date(
              submittedAt.getTime() + TROPHY_SUBMITTED_RECHECK_MS
            ),
          },
        });
      }

      const permanent =
        mintResult.isRetryable === false ||
        isPermanentContractError(mintResult.contractErrorCode);
      return this.markFailure(row, attempts, message, !permanent);
    } catch (error) {
      return this.markFailure(row, attempts, (error as Error).message, true);
    }
  }
}

export const championTrophyService = new ChampionTrophyService();
