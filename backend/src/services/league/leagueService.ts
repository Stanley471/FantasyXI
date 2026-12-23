import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db.js";
import {
  LeagueStatus,
  MembershipStatus,
  PaymentStatus,
  Position,
  ScoringType,
  ChipPreset,
  LeagueFormat,
  LeagueTierMovement,
  CreateLeagueInput,
  CreateLeagueTierGroupInput,
  CreateLeagueTierInput,
  LeagueStandingsEntry,
  LeagueFormTableEntry,
  LeagueFormTableResponse,
  LeagueFormTableWindow,
  H2HStandingsEntry,
  LeagueSearchFilters,
  LeagueSortField,
  UpdateLeagueChipPresetInput,
} from "../../types/index.js";
import { PrizeService } from "./prizeService.js";
import { ScoringService } from "../scoring/scoringService.js";
import {
  userNotificationHub,
  type UserNotificationHub,
} from "../notifications/userNotificationHub.js";
import {
  displayUsername,
  normalizeViewer,
  type PrivacyViewer,
} from "../privacy/displayName.js";
import {
  parseLeagueScoringConfig,
  resolveLeagueScoringConfig,
} from "../../models/leagueScoringConfig.js";
import type { LeagueScoringConfig } from "../../models/leagueScoringConfig.js";
import {
  resolveLeagueChipConfig,
  serializeLeagueChipConfig,
} from "../../models/leagueChipConfig.js";
import { sanitizePlainText } from "../../lib/sanitizeText.js";
import {
  findLeagueSquadOverrideViolation,
  hasLeagueSquadOverrides,
  validatePrivateLeagueOverrideSettings,
} from "./leagueOverrideRules.js";

function scoringConfigToJson(config: LeagueScoringConfig): Prisma.InputJsonObject {
  const positionWeights = (
    weights: Record<Position, number>
  ): Record<string, number> => ({
    [Position.GKP]: weights[Position.GKP],
    [Position.DEF]: weights[Position.DEF],
    [Position.MID]: weights[Position.MID],
    [Position.FWD]: weights[Position.FWD],
  });
  return {
    version: config.version,
    appearance: {
      underSixtyMinutes: config.appearance.underSixtyMinutes,
      sixtyOrMoreMinutes: config.appearance.sixtyOrMoreMinutes,
    },
    goals: positionWeights(config.goals),
    assists: config.assists,
    cleanSheets: positionWeights(config.cleanSheets),
    goalsConcededPerTwo: positionWeights(config.goalsConcededPerTwo),
    savesPerThree: config.savesPerThree,
    penaltySaves: config.penaltySaves,
    penaltyMisses: config.penaltyMisses,
    yellowCards: config.yellowCards,
    redCards: config.redCards,
    ownGoals: config.ownGoals,
    bonus: config.bonus,
  };
}

/** A scheduled H2H pairing. awayMemberId null = the league 'Average' team. */
export interface H2HPairing {
  gameweekId: number;
  homeMemberId: string;
  awayMemberId: string | null;
}

export interface H2HAnomalyReport {
  memberIds: [string, string];
  suspiciousGameweeks: Array<{
    gameweekId: number;
    underperformingMemberId: string;
    actualPoints: number;
    expectedPoints: number;
    opponentPoints: number;
  }>;
}

export const MAX_LEAGUE_MEMBERS = 100_000;
export const MIN_LEAGUE_MEMBERS = 2;

export interface ParticipantBoundsInput {
  maxMembers?: unknown;
  minMembers?: unknown;
  maxParticipants?: unknown;
  minParticipants?: unknown;
}

/**
 * Validates and normalizes league participant bounds, accepting either
 * `maxMembers`/`minMembers` or `maxParticipants`/`minParticipants` and
 * ensuring `maxParticipants >= minParticipants` with valid integer bounds.
 */
export function validateLeagueParticipantBounds(
  input: ParticipantBoundsInput,
  options: {
    defaultMax?: number;
    defaultMin?: number;
    maxLimit?: number;
  } = {}
): { maxMembers: number; minMembers: number } {
  const defaultMax = options.defaultMax ?? 20;
  const defaultMin = options.defaultMin ?? MIN_LEAGUE_MEMBERS;
  const maxLimit = options.maxLimit ?? MAX_LEAGUE_MEMBERS;

  if (
    input.maxMembers !== undefined &&
    input.maxParticipants !== undefined &&
    input.maxMembers !== input.maxParticipants
  ) {
    throw new LeagueValidationError(
      "Conflicting values provided for maxMembers and maxParticipants"
    );
  }
  if (
    input.minMembers !== undefined &&
    input.minParticipants !== undefined &&
    input.minMembers !== input.minParticipants
  ) {
    throw new LeagueValidationError(
      "Conflicting values provided for minMembers and minParticipants"
    );
  }

  const rawMax = input.maxMembers ?? input.maxParticipants ?? defaultMax;
  const rawMin = input.minMembers ?? input.minParticipants ?? defaultMin;

  if (
    typeof rawMax !== "number" ||
    !Number.isInteger(rawMax) ||
    rawMax < MIN_LEAGUE_MEMBERS ||
    rawMax > maxLimit
  ) {
    throw new LeagueValidationError(
      `Maximum participants must be an integer between ${MIN_LEAGUE_MEMBERS} and ${maxLimit}`
    );
  }

  if (
    typeof rawMin !== "number" ||
    !Number.isInteger(rawMin) ||
    rawMin < MIN_LEAGUE_MEMBERS
  ) {
    throw new LeagueValidationError(
      `Minimum participants must be an integer of at least ${MIN_LEAGUE_MEMBERS}`
    );
  }

  if (rawMax < rawMin) {
    throw new LeagueValidationError(
      `Maximum participants (${rawMax}) must be greater than or equal to minimum participants (${rawMin})`
    );
  }

  return { maxMembers: rawMax, minMembers: rawMin };
}

/**
 * Real-time event published to every joined manager when the dead-league
 * worker cancels their league for missing minMembers at the deadline
 * (issue #509). Payload carries the full entry fee owed back, with no fee
 * deducted.
 */
export const LEAGUE_CANCELLED_EVENT = "league.cancelled";

/** Maximum lengths (after trimming) accepted when creating a league. */
export const LEAGUE_NAME_MAX_LENGTH = 50;
export const LEAGUE_DESCRIPTION_MAX_LENGTH = 200;

export class LeagueValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeagueValidationError";
  }
}

export class LeagueNotFoundError extends Error {
  constructor(leagueId: string) {
    super(`League with ID ${leagueId} was not found`);
    this.name = "LeagueNotFoundError";
  }
}

export class LeagueForbiddenError extends Error {
  constructor(message: string = "You do not have permission to perform this action") {
    super(message);
    this.name = "LeagueForbiddenError";
  }
}

/** Raised for invitation links that are unknown, expired, revoked or already used. */
export class LeagueInvitationError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number = 410) {
    super(message);
    this.name = "LeagueInvitationError";
    this.statusCode = statusCode;
  }
}

/** Default and maximum lifetime of a private league invitation link. */
export const INVITATION_DEFAULT_TTL_HOURS = 72;
export const INVITATION_MAX_TTL_HOURS = 24 * 30;

/** Permissive RFC-5322-ish email check; the mail provider rejects anything it can't deliver. */
const LEAGUE_INVITE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const LEAGUE_SEARCH_MAX_PAGE_SIZE = 50;
const LEAGUE_SEARCH_DEFAULT_PAGE_SIZE = 20;
const LEAGUE_SORT_FIELDS: Record<LeagueSortField, string> = {
  newest: "createdAt",
  entryFee: "entryFee",
  size: "maxMembers",
  prizePool: "prizePool",
  members: "currentMembers",
};

export interface LeagueSearchResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Official tie-break criteria applied, in order, when two or more managers
 * finish with identical total points (issue #503): fewest transfers made,
 * then most goals scored by squad, then fewest goals conceded.
 */
export type TieBreakCriterion = "transfers" | "goalsScored" | "goalsConceded";

export interface SquadTieBreakStats {
  transfersMade: number;
  goalsScored: number;
  goalsConceded: number;
}

export class LeagueService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly db: any = prisma, private readonly hub: UserNotificationHub = userNotificationHub) { }

  /**
   * Generates a unique, URL-safe 6-character alphanumeric invite code.
   */
  public static generateInviteCode(): string {
    return crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
  }

  public static slugify(value: string): string {
    return value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "tier";
  }

  public static nextSeasonKey(currentSeason: string): string {
    const compact = currentSeason.trim();
    const match = compact.match(/^(\d{4})(?:\/(\d{2}))?$/);
    if (!match) {
      return compact;
    }
    const startYear = Number(match[1]);
    if (match[2]) {
      const endYear = Number(`20${match[2]}`);
      return `${startYear + 1}/${String((endYear + 1) % 100).padStart(2, "0")}`;
    }
    return `${startYear + 1}`;
  }

  public async createLeagueTierGroup(input: CreateLeagueTierGroupInput) {
    const season = input.season?.trim();
    if (!season) {
      throw new LeagueValidationError("Tier group season is required");
    }

    const name = input.name?.trim();
    if (!name) {
      throw new LeagueValidationError("Tier group name is required");
    }

    const slug = (input.slug ?? LeagueService.slugify(name)).trim();
    if (!slug) {
      throw new LeagueValidationError("Tier group slug is required");
    }

    return this.db.leagueTierGroup.create({
      data: {
        name,
        season,
        slug,
        description: input.description?.trim() || null,
        isActive: input.isActive ?? true,
      },
    });
  }

  public async createLeagueTier(input: CreateLeagueTierInput) {
    const group = await this.db.leagueTierGroup.findUnique({
      where: { id: input.groupId },
    });
    if (!group) {
      throw new LeagueValidationError("Tier group not found");
    }

    const name = input.name?.trim();
    if (!name) {
      throw new LeagueValidationError("Tier name is required");
    }

    const rank = Number(input.rank);
    if (!Number.isInteger(rank) || rank <= 0) {
      throw new LeagueValidationError("Tier rank must be a positive integer");
    }

    const slug = (input.slug ?? LeagueService.slugify(name)).trim();
    if (!slug) {
      throw new LeagueValidationError("Tier slug is required");
    }

    if (input.promotionTargetTierId) {
      const target = await this.db.leagueTier.findFirst({
        where: { id: input.promotionTargetTierId, groupId: input.groupId },
      });
      if (!target) {
        throw new LeagueValidationError("Promotion target tier does not belong to this group");
      }
    }

    if (input.relegationTargetTierId) {
      const target = await this.db.leagueTier.findFirst({
        where: { id: input.relegationTargetTierId, groupId: input.groupId },
      });
      if (!target) {
        throw new LeagueValidationError("Relegation target tier does not belong to this group");
      }
    }

    if (input.promotionTargetTierId === input.relegationTargetTierId) {
      throw new LeagueValidationError("A tier cannot promote to and be relegated to the same target");
    }

    return this.db.leagueTier.create({
      data: {
        groupId: input.groupId,
        name,
        slug,
        rank,
        description: input.description?.trim() || null,
        promotionTargetTierId: input.promotionTargetTierId || null,
        relegationTargetTierId: input.relegationTargetTierId || null,
      },
    });
  }

  public async ensureLeagueSeason(
    leagueId: string,
    season: string,
    tierGroupId?: string | null,
    tierId?: string | null,
    previousSeasonId?: string | null
  ) {
    const existing = await this.db.leagueSeason.findUnique({
      where: { leagueId_season: { leagueId, season } },
    });

    if (existing) {
      if (tierGroupId || tierId || previousSeasonId) {
        return this.db.leagueSeason.update({
          where: { id: existing.id },
          data: {
            tierGroupId: tierGroupId ?? existing.tierGroupId,
            tierId: tierId ?? existing.tierId,
            previousSeasonId: previousSeasonId ?? existing.previousSeasonId,
          },
        });
      }
      return existing;
    }

    return this.db.leagueSeason.create({
      data: {
        leagueId,
        season,
        tierGroupId: tierGroupId ?? null,
        tierId: tierId ?? null,
        previousSeasonId: previousSeasonId ?? null,
      },
    });
  }

  public async applySeasonEndTierTransitions(
    season: string,
    tierGroupId: string
  ): Promise<{ processed: number; promotions: number; relegations: number; }> {
    const tierGroup = await this.db.leagueTierGroup.findUnique({
      where: { id: tierGroupId },
      include: { tiers: { orderBy: { rank: "asc" } } },
    });
    if (!tierGroup) {
      throw new LeagueValidationError("Tier group not found");
    }

    const leagueSeasons = await this.db.leagueSeason.findMany({
      where: { season, tierGroupId },
      include: {
        league: { include: { members: true } },
        tier: true,
      },
    });

    if (leagueSeasons.length === 0) {
      return { processed: 0, promotions: 0, relegations: 0 };
    }

    let promotions = 0;
    let relegations = 0;

    for (const tier of tierGroup.tiers) {
      const entries = leagueSeasons.filter((entry: any) => entry.tierId === tier.id);
      if (entries.length === 0) {
        continue;
      }

      const ordered = [...entries].sort((a, b) => {
        const aLeader = [...a.league.members].sort((x, y) => (y.totalPoints ?? 0) - (x.totalPoints ?? 0))[0];
        const bLeader = [...b.league.members].sort((x, y) => (y.totalPoints ?? 0) - (x.totalPoints ?? 0))[0];
        const aScore = aLeader?.totalPoints ?? 0;
        const bScore = bLeader?.totalPoints ?? 0;
        if (bScore !== aScore) {
          return bScore - aScore;
        }
        return (a.league.createdAt?.getTime?.() ?? 0) - (b.league.createdAt?.getTime?.() ?? 0);
      });

      for (let index = 0; index < ordered.length; index++) {
        const seasonEntry = ordered[index];
        const isTopRanked = index === 0;
        const isBottomRanked = index === ordered.length - 1;
        let movement: LeagueTierMovement = LeagueTierMovement.STAY;
        let targetTierId: string | null = null;

        if (tier.promotionTargetTierId && isTopRanked) {
          movement = LeagueTierMovement.PROMOTE;
          targetTierId = tier.promotionTargetTierId;
        } else if (tier.relegationTargetTierId && isBottomRanked) {
          movement = LeagueTierMovement.RELEGATE;
          targetTierId = tier.relegationTargetTierId;
        }

        await this.db.leagueTierPlacement.upsert({
          where: {
            leagueSeasonId_groupId: {
              leagueSeasonId: seasonEntry.id,
              groupId: tierGroupId,
            },
          },
          update: {
            tierId: tier.id,
            groupId: tierGroupId,
            rank: index + 1,
            movement,
            promotedToSeasonId: movement === LeagueTierMovement.PROMOTE ? null : null,
            relegatedToSeasonId: movement === LeagueTierMovement.RELEGATE ? null : null,
          },
          create: {
            leagueSeasonId: seasonEntry.id,
            tierId: tier.id,
            groupId: tierGroupId,
            rank: index + 1,
            movement,
          },
        });

        if (movement === LeagueTierMovement.PROMOTE && targetTierId) {
          const nextSeason = LeagueService.nextSeasonKey(season);
          const nextSeasonRecord = await this.ensureLeagueSeason(
            seasonEntry.leagueId,
            nextSeason,
            tierGroupId,
            targetTierId,
            seasonEntry.id
          );
          await this.db.leagueTierPlacement.upsert({
            where: {
              leagueSeasonId_groupId: {
                leagueSeasonId: nextSeasonRecord.id,
                groupId: tierGroupId,
              },
            },
            update: {
              tierId: targetTierId,
              groupId: tierGroupId,
              movement: LeagueTierMovement.PROMOTE,
              rank: 1,
            },
            create: {
              leagueSeasonId: nextSeasonRecord.id,
              tierId: targetTierId,
              groupId: tierGroupId,
              movement: LeagueTierMovement.PROMOTE,
              rank: 1,
            },
          });
          promotions++;
        }

        if (movement === LeagueTierMovement.RELEGATE && targetTierId) {
          const nextSeason = LeagueService.nextSeasonKey(season);
          const nextSeasonRecord = await this.ensureLeagueSeason(
            seasonEntry.leagueId,
            nextSeason,
            tierGroupId,
            targetTierId,
            seasonEntry.id
          );
          await this.db.leagueTierPlacement.upsert({
            where: {
              leagueSeasonId_groupId: {
                leagueSeasonId: nextSeasonRecord.id,
                groupId: tierGroupId,
              },
            },
            update: {
              tierId: targetTierId,
              groupId: tierGroupId,
              movement: LeagueTierMovement.RELEGATE,
              rank: 1,
            },
            create: {
              leagueSeasonId: nextSeasonRecord.id,
              tierId: targetTierId,
              groupId: tierGroupId,
              movement: LeagueTierMovement.RELEGATE,
              rank: 1,
            },
          });
          relegations++;
        }
      }
    }

    return {
      processed: leagueSeasons.length,
      promotions,
      relegations,
    };
  }

  /**
   * Creates a new fantasy league and registers the creator as the first pending member.
   */
  public async createLeague(userId: string, input: CreateLeagueInput) {
    if (typeof input.name !== "string" || input.name.trim().length === 0) {
      throw new LeagueValidationError("League name is required");
    }
    if (input.name.trim().length > LEAGUE_NAME_MAX_LENGTH) {
      throw new LeagueValidationError(
        `League name must not exceed ${LEAGUE_NAME_MAX_LENGTH} characters`
      );
    }
    if (input.description !== undefined && input.description !== null) {
      if (typeof input.description !== "string") {
        throw new LeagueValidationError("League description must be a string");
      }
      if (input.description.trim().length > LEAGUE_DESCRIPTION_MAX_LENGTH) {
        throw new LeagueValidationError(
          `League description must not exceed ${LEAGUE_DESCRIPTION_MAX_LENGTH} characters`
        );
      }
    }
    if (input.entryFee < 0) {
      throw new LeagueValidationError("Entry fee must be 0 or greater");
    }

    const scoringType = input.scoringType ?? ScoringType.CLASSIC;
    if (!Object.values(ScoringType).includes(scoringType)) {
      throw new LeagueValidationError(`Invalid scoring type: ${scoringType}`);
    }
    let scoringConfig;
    try {
      scoringConfig = resolveLeagueScoringConfig({
        scoringConfig: input.scoringConfig,
        scoringPreset: input.scoringPreset,
      });
    } catch (error) {
      throw new LeagueValidationError(
        error instanceof Error ? error.message : "Invalid scoring configuration"
      );
    }

    if (input.isPrivate !== undefined && typeof input.isPrivate !== "boolean") {
      throw new LeagueValidationError("isPrivate must be a boolean");
    }

    const leagueFormat = input.leagueFormat ?? LeagueFormat.CLASSIC;
    if (!Object.values(LeagueFormat).includes(leagueFormat)) {
      throw new LeagueValidationError(`Invalid league format: ${leagueFormat}`);
    }

    let chipPolicy;
    try {
      chipPolicy = resolveLeagueChipConfig({
        isPrivate: input.isPrivate === true,
        preset: input.chipPreset ?? ChipPreset.STANDARD,
        config: input.chipConfig,
      });
    } catch (error) {
      throw new LeagueValidationError(
        error instanceof Error ? error.message : "Invalid chip preset configuration"
      );
    }

    if (
      input.waiverBudget !== undefined &&
      (!Number.isInteger(input.waiverBudget) || input.waiverBudget < 0)
    ) {
      throw new LeagueValidationError("waiverBudget must be a non-negative integer");
    }

    const hasOverrides = hasLeagueSquadOverrides(input);
    if (hasOverrides && !input.isPrivate) {
      throw new LeagueValidationError(
        "Squad budget and max players per club overrides are only supported for private leagues"
      );
    }
    const overrideErrors = validatePrivateLeagueOverrideSettings(input);
    if (overrideErrors.length > 0) {
      throw new LeagueValidationError(overrideErrors.join("; "));
    }

    const hasBuyInRange = input.minBuyIn !== undefined || input.maxBuyIn !== undefined;
    if (hasBuyInRange) {
      const { minBuyIn, maxBuyIn } = input;
      if (!input.isPrivate) {
        throw new LeagueValidationError("Buy-in ranges are only supported for private leagues");
      }
      if (
        typeof minBuyIn !== "number" ||
        typeof maxBuyIn !== "number" ||
        !Number.isFinite(minBuyIn) ||
        !Number.isFinite(maxBuyIn) ||
        minBuyIn <= 0 ||
        maxBuyIn < minBuyIn
      ) {
        throw new LeagueValidationError("Buy-in range requires 0 < minBuyIn <= maxBuyIn");
      }
    }

    const payoutPreset = input.payoutPreset ?? "standard";
    if (!["standard", "winner-takes-all", "top-five", "custom"].includes(payoutPreset)) {
      throw new LeagueValidationError("Invalid payout preset");
    }
    if (payoutPreset === "custom") {
      try {
        PrizeService.validateSplits(input.customPrizeSplitsBps ?? []);
      } catch (error) {
        throw new LeagueValidationError(error instanceof Error ? error.message : "Invalid custom prize splits");
      }
    }

    const { maxMembers, minMembers } = validateLeagueParticipantBounds(input);

    // Verify creator exists
    const user = await this.db.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new LeagueValidationError(`User with ID ${userId} not found`);
    }

    // Verify creator's squad exists and belongs to them
    const squad = await this.db.squad.findFirst({
      where: { id: input.squadId, userId },
      include: { players: { include: { player: { include: { team: true } } } } },
    });
    if (!squad) {
      throw new LeagueValidationError(
        "Creator must specify a valid fantasy squad they own to create a league"
      );
    }
    if (hasOverrides) {
      const violation = findLeagueSquadOverrideViolation(
        input,
        (squad.players ?? []).map((selection: any) => ({
          teamId: selection.player?.teamId ?? 0,
          teamName: selection.player?.team?.name ?? null,
          price: selection.player?.price ?? selection.purchasePrice,
        }))
      );
      if (violation) throw new LeagueValidationError(violation);
    }

    // Verify start and end gameweeks exist
    const [startGw, endGw] = await Promise.all([
      this.db.gameweek.findUnique({ where: { id: input.startGameweekId } }),
      this.db.gameweek.findUnique({ where: { id: input.endGameweekId } }),
    ]);

    if (!startGw || !endGw) {
      throw new LeagueValidationError("Specified start or end gameweek does not exist");
    }

    if (endGw.fplId < startGw.fplId) {
      throw new LeagueValidationError(
        `End gameweek (${endGw.name}) cannot be earlier than start gameweek (${startGw.name})`
      );
    }

    // Ensure start gameweek deadline has not already passed
    if (new Date().getTime() >= startGw.deadline.getTime()) {
      throw new LeagueValidationError(
        `Cannot create league for Gameweek ${startGw.fplId}: deadline has already passed on ${startGw.deadline.toISOString()}`
      );
    }

    // Generate unique invite code
    let inviteCode = LeagueService.generateInviteCode();
    let codeExists = await this.db.league.findUnique({ where: { inviteCode } });
    let attempts = 0;
    while (codeExists && attempts < 5) {
      inviteCode = LeagueService.generateInviteCode();
      codeExists = await this.db.league.findUnique({ where: { inviteCode } });
      attempts++;
    }

    // Calculate initial estimated prize pool based on entry fee and creator joining
    const prizeCalc = PrizeService.calculatePrizeDistribution(1, input.entryFee);

    return this.db.$transaction(async (tx: any) => {
      const league = await tx.league.create({
        data: {
          name: input.name.trim(),
          description: input.description ? sanitizePlainText(input.description.trim()) || null : null,
          creatorId: userId,
          inviteCode,
          entryFee: input.entryFee,
          maxMembers,
          minMembers,
          currentMembers: 1,
          prizePool: prizeCalc.prizePool,
          status: LeagueStatus.UPCOMING,
          scoringType,
          leagueFormat,
          chipPreset: chipPolicy.preset,
          chipConfig: serializeLeagueChipConfig(chipPolicy),
          waiverBudget: input.waiverBudget ?? 100,
          ...(scoringConfig
            ? { scoringConfig: scoringConfigToJson(scoringConfig) }
            : {}),
          payoutPreset,
          payoutSplitsBps: payoutPreset === "custom" ? input.customPrizeSplitsBps : [],
          isPrivate: input.isPrivate ?? false,
          ...(input.squadBudget !== undefined ? { squadBudget: input.squadBudget } : {}),
          ...(input.maxPlayersPerClub !== undefined
            ? { maxPlayersPerClub: input.maxPlayersPerClub }
            : {}),
          ...(hasBuyInRange && { minBuyIn: input.minBuyIn, maxBuyIn: input.maxBuyIn }),
          startGameweekId: startGw.id,
          endGameweekId: endGw.id,
        },
      });

      // Automatically register creator as first member with status PENDING (awaiting payment confirmation)
      await tx.leagueMember.create({
        data: {
          leagueId: league.id,
          userId,
          squadId: input.squadId,
          status: input.entryFee === 0 ? MembershipStatus.ACTIVE : MembershipStatus.PENDING,
          hasPaid: input.entryFee === 0,
        },
      });

      return tx.league.findUnique({
        where: { id: league.id },
        include: {
          creator: { select: { id: true, username: true } },
          startGameweek: true,
          endGameweek: true,
          members: {
            include: {
              user: { select: { id: true, username: true } },
              squad: { select: { id: true, name: true } },
            },
          },
        },
      });
    });
  }

  /** Updates a private league's chip preset before the league starts. */
  public async updateChipPreset(
    leagueId: string,
    userId: string,
    input: UpdateLeagueChipPresetInput
  ) {
    const league = await this.db.league.findUnique({ where: { id: leagueId } });
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    if (league.creatorId !== userId) {
      throw new LeagueForbiddenError("Only the league creator can change chip presets");
    }
    if (league.status !== LeagueStatus.UPCOMING) {
      throw new LeagueValidationError("Chip presets can only be changed before the league starts");
    }

    let policy;
    try {
      policy = resolveLeagueChipConfig({
        isPrivate: league.isPrivate,
        preset: input.chipPreset,
        config: input.chipConfig,
      });
    } catch (error) {
      throw new LeagueValidationError(
        error instanceof Error ? error.message : "Invalid chip preset configuration"
      );
    }

    return this.db.league.update({
      where: { id: leagueId },
      data: {
        chipPreset: policy.preset,
        chipConfig: serializeLeagueChipConfig(policy),
      },
    });
  }

  public async getLeagueChipPolicy(leagueId: string) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { id: true, isPrivate: true, chipPreset: true, chipConfig: true },
    });
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    try {
      return resolveLeagueChipConfig({
        isPrivate: league.isPrivate,
        preset: league.chipPreset,
        config: league.chipConfig,
      });
    } catch (error) {
      throw new LeagueValidationError(
        error instanceof Error ? error.message : "Invalid league chip configuration"
      );
    }
  }

  /**
   * Joins an upcoming league with a valid fantasy squad. Private invitation usage
   * is incremented in the same transaction that creates the membership.
   */
  public async joinLeague(
    leagueId: string,
    userId: string,
    squadId: string,
    options: { invitationToken?: string } = {}
  ) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: { startGameweek: true },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    // 0. Private leagues are invitation-only
    let invitationId: string | null = null;
    let invitationMaxUses = 1;
    let invitationUsesCount = 0;
    if (league.isPrivate) {
      if (!options.invitationToken) {
        throw new LeagueForbiddenError(
          "This league is private. A valid invitation link is required to join."
        );
      }
      const invitation = await this.findUsableInvitation(options.invitationToken);
      if (invitation.leagueId !== league.id) {
        throw new LeagueInvitationError("This invitation is not valid for this league");
      }
      invitationId = invitation.id;
      invitationMaxUses = invitation.maxUses;
      invitationUsesCount = invitation.usesCount;
    }

    // 1. Must be in UPCOMING state
    if (league.status !== LeagueStatus.UPCOMING) {
      throw new LeagueValidationError(
        `Cannot join league: League is currently ${league.status} (only UPCOMING leagues can be joined)`
      );
    }

    // 2. Start gameweek deadline must not have passed
    if (new Date().getTime() >= league.startGameweek.deadline.getTime()) {
      throw new LeagueValidationError(
        `Cannot join league: Gameweek deadline has passed (${league.startGameweek.deadline.toISOString()})`
      );
    }

    // 3. Capacity check
    if (league.currentMembers >= league.maxMembers) {
      throw new LeagueValidationError(
        `League is full (${league.currentMembers}/${league.maxMembers} participants)`
      );
    }

    // 4. Duplicate membership check
    const existingMember = await this.db.leagueMember.findUnique({
      where: {
        leagueId_userId: {
          leagueId,
          userId,
        },
      },
    });
    if (existingMember) {
      throw new LeagueValidationError("User is already a member of this league");
    }

    // 5. Squad validation
    const squad = await this.db.squad.findFirst({
      where: { id: squadId, userId },
      include: { players: { include: { player: { include: { team: true } } } } },
    });
    if (!squad) {
      throw new LeagueValidationError(
        "Invalid squad specified: Squad does not exist or does not belong to you"
      );
    }
    if (hasLeagueSquadOverrides(league)) {
      const violation = findLeagueSquadOverrideViolation(
        league,
        (squad.players ?? []).map((selection: any) => ({
          teamId: selection.player?.teamId ?? 0,
          teamName: selection.player?.team?.name ?? null,
          price: selection.player?.price ?? selection.purchasePrice,
        }))
      );
      if (violation) throw new LeagueValidationError(violation);
    }

    const newMemberCount = league.currentMembers + 1;
    const prizeCalc = PrizeService.calculatePrizeDistribution(
      newMemberCount,
      Number(league.entryFee)
    );

    return this.db.$transaction(async (tx: any) => {
      if (invitationId) {
        // Conditional update enforces the usage cap atomically under concurrent requests.
        const now = new Date();
        const consumed = await tx.leagueInvitation.updateMany({
          where: {
            id: invitationId,
            revokedAt: null,
            expiresAt: { gt: now },
            usesCount: { lt: invitationMaxUses },
          },
          data: {
            usesCount: { increment: 1 },
            ...(invitationUsesCount + 1 >= invitationMaxUses
              ? { usedAt: now, usedById: userId }
              : {}),
          },
        });
        if (consumed.count !== 1) {
          const current = await tx.leagueInvitation.findUnique({ where: { id: invitationId } });
          if (current?.revokedAt) {
            throw new LeagueInvitationError("This invitation link has been revoked");
          }
          if (current && new Date(current.expiresAt).getTime() <= now.getTime()) {
            throw new LeagueInvitationError("Invitation link has expired", 400);
          }
          throw new LeagueInvitationError("Maximum invite uses reached", 400);
        }
      }

      const member = await tx.leagueMember.create({
        data: {
          leagueId,
          userId,
          squadId,
          status: Number(league.entryFee) === 0 ? MembershipStatus.ACTIVE : MembershipStatus.PENDING,
          hasPaid: Number(league.entryFee) === 0,
        },
        include: {
          user: { select: { id: true, username: true } },
          squad: { select: { id: true, name: true } },
        },
      });

      await tx.league.update({
        where: { id: leagueId },
        data: {
          currentMembers: newMemberCount,
          prizePool: prizeCalc.prizePool,
        },
      });

      return member;
    });
  }

  // ============================================================
  // Private league invitations
  // ============================================================

  /** SHA-256 of a raw invitation token; only the hash is ever persisted. */
  public static hashInvitationToken(token: string): string {
    return crypto.createHash("sha256").update(token).digest("hex");
  }

  /** 256-bit URL-safe random token. */
  public static generateInvitationToken(): string {
    return crypto.randomBytes(32).toString("base64url");
  }

  /**
   * Creates an expiring invitation link with a configurable redemption cap. Creator only.
   * The raw token is returned exactly once and cannot be recovered later.
   */
  public async createInvitation(
    leagueId: string,
    requesterUserId: string,
    expiresInHours: number = INVITATION_DEFAULT_TTL_HOURS,
    maxUses: number = 1
  ) {
    if (
      !Number.isFinite(expiresInHours) ||
      expiresInHours < 1 ||
      expiresInHours > INVITATION_MAX_TTL_HOURS
    ) {
      throw new LeagueValidationError(
        `expiresInHours must be between 1 and ${INVITATION_MAX_TTL_HOURS}`
      );
    }
    if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 2_147_483_647) {
      throw new LeagueValidationError("maxUses must be a positive integer");
    }

    const league = await this.requireOwnedLeague(leagueId, requesterUserId);
    if (!league.isPrivate) {
      throw new LeagueValidationError(
        "Invitation links are only available for private leagues. Public leagues can be joined directly."
      );
    }
    if (league.status !== LeagueStatus.UPCOMING) {
      throw new LeagueValidationError(
        `Cannot invite members to a league in '${league.status}' status`
      );
    }

    const token = LeagueService.generateInvitationToken();
    const invitation = await this.db.leagueInvitation.create({
      data: {
        leagueId,
        tokenHash: LeagueService.hashInvitationToken(token),
        createdById: requesterUserId,
        expiresAt: new Date(Date.now() + Math.round(expiresInHours * 3_600_000)),
        maxUses,
        usesCount: 0,
      },
    });

    return {
      id: invitation.id,
      leagueId,
      token,
      expiresAt: invitation.expiresAt,
      maxUses: invitation.maxUses,
      usesCount: invitation.usesCount,
      createdAt: invitation.createdAt,
    };
  }

  /**
   * Creates a single-use invitation addressed to a specific email, for the
   * email-invite flow. Returns the invitation plus the league fields the
   * email template needs. Creator only.
   */
  public async createInvitationEmail(leagueId: string, requesterUserId: string, email: string) {
    const normalizedEmail = typeof email === "string" ? email.trim() : "";
    if (!LEAGUE_INVITE_EMAIL_PATTERN.test(normalizedEmail)) {
      throw new LeagueValidationError("A valid recipient email address is required");
    }

    const invitation = await this.createInvitation(leagueId, requesterUserId);
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { name: true, entryFee: true },
    });

    return { invitation, email: normalizedEmail, league: league as { name: string; entryFee: number } };
  }

  /**
   * Lists a private league's invitations (never the tokens). Creator only.
   */
  public async listInvitations(leagueId: string, requesterUserId: string) {
    await this.requireOwnedLeague(leagueId, requesterUserId);
    const invitations = await this.db.leagueInvitation.findMany({
      where: { leagueId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        expiresAt: true,
        maxUses: true,
        usesCount: true,
        usedAt: true,
        revokedAt: true,
        createdAt: true,
        usedBy: { select: { id: true, username: true } },
      },
    });

    const now = Date.now();
    return invitations.map((inv: any) => ({
      ...inv,
      state: LeagueService.invitationState(inv, now),
    }));
  }

  /**
   * Revokes an unused invitation. Creator only.
   */
  public async revokeInvitation(leagueId: string, invitationId: string, requesterUserId: string) {
    await this.requireOwnedLeague(leagueId, requesterUserId);
    const invitation = await this.db.leagueInvitation.findUnique({ where: { id: invitationId } });
    if (
      !invitation ||
      invitation.leagueId !== leagueId ||
      LeagueService.invitationState(invitation) !== "ACTIVE"
    ) {
      throw new LeagueInvitationError("Invitation not found, already used or already revoked");
    }

    const revoked = await this.db.leagueInvitation.updateMany({
      where: {
        id: invitationId,
        leagueId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        usesCount: { lt: invitation.maxUses },
      },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) {
      throw new LeagueInvitationError("Invitation not found, already used or already revoked");
    }
  }

  /**
   * Public preview of the league behind an invitation link, so the invitee can
   * see what they are joining before picking a squad.
   */
  public async previewInvitation(token: string) {
    const invitation = await this.findUsableInvitation(token);
    const league = await this.db.league.findUnique({
      where: { id: invitation.leagueId },
      select: {
        id: true,
        name: true,
        description: true,
        entryFee: true,
        prizePool: true,
        maxMembers: true,
        currentMembers: true,
        status: true,
        scoringType: true,
        creator: { select: { id: true, username: true } },
        startGameweek: { select: { id: true, name: true, deadline: true } },
        endGameweek: { select: { id: true, name: true } },
      },
    });
    if (!league) {
      throw new LeagueInvitationError("This invitation link is invalid");
    }
    return { league, expiresAt: invitation.expiresAt };
  }

  /**
   * Redeems an invitation link: joins its league and consumes the invitation.
   */
  public async acceptInvitation(token: string, userId: string, squadId: string) {
    const invitation = await this.findUsableInvitation(token);
    return this.joinLeague(invitation.leagueId, userId, squadId, { invitationToken: token });
  }

  private static invitationState(
    inv: {
      usedAt: Date | null;
      revokedAt: Date | null;
      expiresAt: Date;
      maxUses?: number;
      usesCount?: number;
    },
    now: number = Date.now()
  ): "ACTIVE" | "USED" | "REVOKED" | "EXPIRED" {
    if (
      (inv.maxUses !== undefined && (inv.usesCount ?? 0) >= inv.maxUses) ||
      (inv.usedAt && (inv.usesCount ?? 0) === 0)
    ) {
      return "USED";
    }
    if (inv.revokedAt) return "REVOKED";
    if (new Date(inv.expiresAt).getTime() <= now) return "EXPIRED";
    return "ACTIVE";
  }

  private async findUsableInvitation(token: string) {
    if (typeof token !== "string" || token.length < 16 || token.length > 128) {
      throw new LeagueInvitationError("This invitation link is invalid");
    }

    const invitation = await this.db.leagueInvitation.findUnique({
      where: { tokenHash: LeagueService.hashInvitationToken(token) },
    });
    if (!invitation) {
      throw new LeagueInvitationError("This invitation link is invalid");
    }

    switch (LeagueService.invitationState(invitation)) {
      case "USED":
        throw new LeagueInvitationError("Maximum invite uses reached", 400);
      case "REVOKED":
        throw new LeagueInvitationError("This invitation link has been revoked");
      case "EXPIRED":
        throw new LeagueInvitationError("Invitation link has expired", 400);
      default:
        return invitation;
    }
  }

  private async requireOwnedLeague(leagueId: string, requesterUserId: string) {
    const league = await this.db.league.findUnique({ where: { id: leagueId } });
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    if (league.creatorId !== requesterUserId) {
      throw new LeagueForbiddenError("Only the league creator can manage invitations");
    }
    return league;
  }

  /**
   * Gathers the per-squad stats needed for the official tie-break hierarchy
   * (fewest transfers, most goals scored, fewest goals conceded) in three
   * bulk queries regardless of league size.
   */
  private async computeTieBreakStats(
    squadIds: string[],
    startGameweekId: number,
    endGameweekId: number
  ): Promise<Map<string, SquadTieBreakStats>> {
    const stats = new Map<string, SquadTieBreakStats>(
      squadIds.map((id: string) => [id, { transfersMade: 0, goalsScored: 0, goalsConceded: 0 }])
    );
    if (squadIds.length === 0) return stats;

    const transferCounts = await this.db.squadTransfer.groupBy({
      by: ["squadId"],
      where: {
        squadId: { in: squadIds },
        gameweekId: { gte: startGameweekId, lte: endGameweekId },
      },
      _count: { _all: true },
    });
    for (const row of transferCounts as Array<{ squadId: string; _count: { _all: number } }>) {
      stats.get(row.squadId)!.transfersMade = row._count._all;
    }

    const squadPlayers = await this.db.squadPlayer.findMany({
      where: { squadId: { in: squadIds } },
      select: { squadId: true, playerId: true, player: { select: { goalsScored: true } } },
    });
    const playerIdsBySquad = new Map<string, number[]>();
    for (const sp of squadPlayers as Array<{ squadId: string; playerId: number; player: { goalsScored: number } }>) {
      stats.get(sp.squadId)!.goalsScored += sp.player.goalsScored;
      const list = playerIdsBySquad.get(sp.squadId) ?? [];
      list.push(sp.playerId);
      playerIdsBySquad.set(sp.squadId, list);
    }

    const allPlayerIds = [...new Set(squadPlayers.map((sp: { playerId: number }) => sp.playerId))];
    if (allPlayerIds.length > 0) {
      const concededStats = await this.db.playerGameweekStats.groupBy({
        by: ["playerId"],
        where: {
          playerId: { in: allPlayerIds },
          gameweekId: { gte: startGameweekId, lte: endGameweekId },
        },
        _sum: { goalsConceded: true },
      });
      const concededByPlayer = new Map<number, number>(
        (concededStats as Array<{ playerId: number; _sum: { goalsConceded: number | null } }>).map(
          (row) => [row.playerId, row._sum.goalsConceded ?? 0]
        )
      );
      for (const [squadId, playerIds] of playerIdsBySquad) {
        const conceded = playerIds.reduce((sum, id) => sum + (concededByPlayer.get(id) ?? 0), 0);
        stats.get(squadId)!.goalsConceded = conceded;
      }
    }

    return stats;
  }

  /** Compares two squads using the official tie-break hierarchy; 0 if still tied on every criterion. */
  private static compareByOfficialTieBreak(
    squadIdA: string,
    squadIdB: string,
    stats: Map<string, SquadTieBreakStats>
  ): number {
    const a = stats.get(squadIdA) ?? { transfersMade: 0, goalsScored: 0, goalsConceded: 0 };
    const b = stats.get(squadIdB) ?? { transfersMade: 0, goalsScored: 0, goalsConceded: 0 };
    return (
      a.transfersMade - b.transfersMade ||
      b.goalsScored - a.goalsScored ||
      a.goalsConceded - b.goalsConceded
    );
  }

  /**
   * Labels every squad tied on total points with whichever official
   * tie-break criterion actually separated it from at least one other squad
   * in its tied group, so the standings table can show which rule applied.
   */
  private static labelTieBreakGroups(
    entries: Array<{ squadId: string; totalPoints: number }>,
    stats: Map<string, SquadTieBreakStats>
  ): Map<string, TieBreakCriterion> {
    const labels = new Map<string, TieBreakCriterion>();
    let groupStart = 0;
    for (let i = 1; i <= entries.length; i++) {
      const endOfGroup = i === entries.length || entries[i].totalPoints !== entries[groupStart].totalPoints;
      if (endOfGroup) {
        const group = entries.slice(groupStart, i);
        if (group.length > 1) {
          const label = LeagueService.resolveTieBreakCriterion(group, stats);
          if (label) {
            for (const entry of group) labels.set(entry.squadId, label);
          }
        }
        groupStart = i;
      }
    }
    return labels;
  }

  /** The first criterion (in official order) that varies across a tied-on-points group. */
  private static resolveTieBreakCriterion(
    group: Array<{ squadId: string }>,
    stats: Map<string, SquadTieBreakStats>
  ): TieBreakCriterion | null {
    const values = group.map(
      (entry) => stats.get(entry.squadId) ?? { transfersMade: 0, goalsScored: 0, goalsConceded: 0 }
    );
    if (new Set(values.map((v) => v.transfersMade)).size > 1) return "transfers";
    if (new Set(values.map((v) => v.goalsScored)).size > 1) return "goalsScored";
    if (new Set(values.map((v) => v.goalsConceded)).size > 1) return "goalsConceded";
    return null;
  }

  /**
   * Computes deterministic league standings across the competition's gameweek window.
   *
   * Tie-breaking hierarchy when total points are equal (official rules, issue #503):
   * 1. Fewest transfers made (ascending)
   * 2. Most goals scored by squad (descending)
   * 3. Fewest goals conceded by squad (ascending)
   * 4. Earliest joined timestamp (ascending) — final deterministic fallback
   */
  public async getLeagueStandings(
    leagueId: string,
    gameweekId?: number,
    viewerOrId?: string | PrivacyViewer
  ): Promise<{
    league: {
      id: string;
      name: string;
      status: LeagueStatus;
      entryFee: number;
      prizePool: number;
      startGameweek: { id: number; name: string };
      endGameweek: { id: number; name: string };
    };
    standings: LeagueStandingsEntry[];
    completedGameweeks: Array<{ id: number; name: string }>;
    prizeDistribution: ReturnType<typeof PrizeService.calculatePrizeDistribution>;
  }> {
    // Anonymous managers show as "Manager #XXXX" to everyone except
    // themselves and platform admins (issue #511).
    const viewer = normalizeViewer(viewerOrId);
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: {
        startGameweek: true,
        endGameweek: true,
        members: {
          include: {
            user: { select: { id: true, username: true, isAnonymous: true } },
            squad: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    const completedGameweeks = await this.db.gameweek.findMany({
      where: {
        id: { gte: league.startGameweekId, lte: league.endGameweekId },
        isFinished: true,
      },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    });
    if (gameweekId !== undefined && !completedGameweeks.some((gameweek: { id: number }) => gameweek.id === gameweekId)) {
      throw new LeagueValidationError("The selected gameweek is not completed or is outside this league.");
    }

    const squadIds = league.members.map((m: { squadId: string }) => m.squadId);
    const previousGameweekId = gameweekId === undefined
      ? undefined
      : completedGameweeks.filter((gameweek: { id: number }) => gameweek.id < gameweekId).at(-1)?.id;

    const tieBreakStats = await this.computeTieBreakStats(
      squadIds,
      league.startGameweekId,
      league.endGameweekId
    );

    const scoringConfig = league.scoringConfig
      ? parseLeagueScoringConfig(league.scoringConfig)
      : null;
    // Only completed league weeks are shown in the time machine. The default
    // response keeps the existing full-window standings behavior. Leagues with
    // custom scoring read their isolated per-league scores.
    const scoreWindow = {
      squadId: { in: squadIds },
      gameweekId: {
        gte: league.startGameweekId,
        lte: gameweekId ?? league.endGameweekId,
      },
    };
    const scoreInclude = { gameweek: { select: { id: true, name: true } } };
    const gameweekScores: Array<{
      squadId: string;
      gameweekId: number;
      points: number;
      gameweek: { id: number; name: string };
    }> = scoringConfig
      ? await this.db.leagueGameweekScore.findMany({
          where: { leagueId, ...scoreWindow },
          include: scoreInclude,
        })
      : await this.db.squadGameweekScore.findMany({
          where: scoreWindow,
          include: scoreInclude,
        });

    // Group scores by squadId
    const scoresBySquad = new Map<
      string,
      Array<{ gameweekId: number; gameweekName: string; points: number }>
    >();

    for (const score of gameweekScores) {
      const list = scoresBySquad.get(score.squadId) || [];
      list.push({
        gameweekId: score.gameweekId,
        gameweekName: score.gameweek.name,
        points: score.points,
      });
      scoresBySquad.set(score.squadId, list);
    }

    type RankedStandings = {
      rank: number;
      userId: string;
      username: string;
      squadId: string;
      squadName: string;
      membershipStatus: MembershipStatus;
      totalPoints: number;
      bestGameweekPoints: number;
      gameweekScores: Array<{ gameweekId: number; gameweekName: string; points: number }>;
      joinedAt: Date;
      tieBreak: TieBreakCriterion | null;
    };
    const rankAt = (throughGameweekId?: number): RankedStandings[] => {
      const entries = league.members.map((member: {
        userId: string;
        squadId: string;
        user: { username: string; isAnonymous?: boolean | null };
        squad: { name: string };
        status: MembershipStatus;
        joinedAt: Date;
      }) => {
        const scores = (scoresBySquad.get(member.squadId) || []).filter(
          (score) => throughGameweekId === undefined || score.gameweekId <= throughGameweekId
        );
        return {
          userId: member.userId,
          username: displayUsername(
            { id: member.userId, username: member.user.username, isAnonymous: member.user.isAnonymous },
            viewer
          ),
          squadId: member.squadId,
          squadName: member.squad.name,
          membershipStatus: member.status,
          totalPoints: scores.reduce((sum, score) => sum + score.points, 0),
          bestGameweekPoints: scores.length > 0
            ? Math.max(...scores.map((score) => score.points))
            : 0,
          gameweekScores: scores.sort((a, b) => a.gameweekId - b.gameweekId),
          joinedAt: member.joinedAt,
        };
      });
      entries.sort((a: Omit<RankedStandings, "rank" | "tieBreak">, b: Omit<RankedStandings, "rank" | "tieBreak">) =>
        b.totalPoints - a.totalPoints ||
        LeagueService.compareByOfficialTieBreak(a.squadId, b.squadId, tieBreakStats) ||
        a.joinedAt.getTime() - b.joinedAt.getTime()
      );
      const tieBreakLabels = LeagueService.labelTieBreakGroups(entries, tieBreakStats);
      return entries.map((entry: Omit<RankedStandings, "rank" | "tieBreak">, index: number) => ({
        rank: index + 1,
        ...entry,
        tieBreak: tieBreakLabels.get(entry.squadId) ?? null,
      }));
    };

    const previousRanks = previousGameweekId === undefined
      ? new Map<string, number>()
      : new Map<string, number>(rankAt(previousGameweekId).map((entry) => [entry.userId, entry.rank]));
    const standings: LeagueStandingsEntry[] = rankAt().map((entry: RankedStandings) => {
      const previousRank = previousRanks.get(entry.userId);
      return {
        ...entry,
        rankChange: previousRank === undefined ? null : previousRank - entry.rank,
      };
    });

    const prizeDistribution = PrizeService.calculatePrizeDistribution(
      league.currentMembers,
      Number(league.entryFee)
    );

    return {
      league: {
        id: league.id,
        name: league.name,
        status: league.status,
        entryFee: Number(league.entryFee),
        prizePool: Number(league.prizePool),
        startGameweek: {
          id: league.startGameweek.id,
          name: league.startGameweek.name,
        },
        endGameweek: {
          id: league.endGameweek.id,
          name: league.endGameweek.name,
        },
      },
      standings,
      completedGameweeks,
      prizeDistribution,
    };
  }

  /**
   * Builds a rolling mini-league form table for the most recent 3, 5 or 10
   * completed gameweeks. When fewer gameweeks have finished, the available
   * completed weeks are used instead of inventing scoreless weeks.
   *
   * Form-table rank is based only on points scored inside the selected window.
   * Rank delta compares that table with the rolling form table ending one
   * gameweek earlier; a positive delta means the manager moved up.
   */
  public async getLeagueFormTable(
    leagueId: string,
    window: LeagueFormTableWindow = 5,
    viewerOrId?: string | PrivacyViewer
  ): Promise<LeagueFormTableResponse> {
    const numericWindow = Number(window);
    if (!Number.isInteger(numericWindow) || ![3, 5, 10].includes(numericWindow)) {
      throw new LeagueValidationError("window must be 3, 5, or 10 gameweeks");
    }
    const selectedWindow = numericWindow as LeagueFormTableWindow;
    const viewer = normalizeViewer(viewerOrId);

    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: {
        startGameweek: true,
        endGameweek: true,
        members: {
          include: {
            user: { select: { id: true, username: true, isAnonymous: true } },
            squad: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    const completedGameweeks: Array<{ id: number; name: string }> = await this.db.gameweek.findMany({
      where: {
        id: { gte: league.startGameweekId, lte: league.endGameweekId },
        isFinished: true,
      },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    });

    const leagueSummary = {
      id: league.id,
      name: league.name,
      status: league.status,
      startGameweek: { id: league.startGameweek.id, name: league.startGameweek.name },
      endGameweek: { id: league.endGameweek.id, name: league.endGameweek.name },
    };

    if (completedGameweeks.length === 0 || league.members.length === 0) {
      return {
        league: leagueSummary,
        window: selectedWindow,
        gameweeks: completedGameweeks.slice(-selectedWindow),
        entries: [],
      };
    }

    const selectedGameweeks = completedGameweeks.slice(-selectedWindow);
    const firstSelectedIndex = completedGameweeks.length - selectedGameweeks.length;
    // Include enough prior weeks to calculate the previous rolling form table
    // and each point of the rank-history sparkline.
    const scoreStartIndex = Math.max(0, firstSelectedIndex - selectedWindow);
    const scoreGameweeks = completedGameweeks.slice(scoreStartIndex);
    const selectedGameweekIds = new Set(selectedGameweeks.map((gameweek) => gameweek.id));

    const members: Array<{
      userId: string;
      squadId: string;
      username: string;
      isAnonymous?: boolean | null;
      squadName: string;
      membershipStatus: MembershipStatus;
      joinedAt: Date;
    }> = league.members.map((member: {
      userId: string;
      squadId: string;
      user: { username: string; isAnonymous?: boolean | null };
      squad: { name: string };
      status: MembershipStatus;
      joinedAt: Date;
    }) => ({
      userId: member.userId,
      squadId: member.squadId,
      username: displayUsername(
        { id: member.userId, username: member.user.username, isAnonymous: member.user.isAnonymous },
        viewer
      ),
      isAnonymous: member.user.isAnonymous,
      squadName: member.squad.name,
      membershipStatus: member.status,
      joinedAt: member.joinedAt,
    }));

    const squadIds = members.map((member) => member.squadId);
    const tieBreakStats = await this.computeTieBreakStats(
      squadIds,
      league.startGameweekId,
      league.endGameweekId
    );

    const scoringConfig = league.scoringConfig
      ? parseLeagueScoringConfig(league.scoringConfig)
      : null;
    const firstScoreGameweekId = scoreGameweeks[0].id;
    const lastScoreGameweekId = scoreGameweeks[scoreGameweeks.length - 1].id;
    const scoreWhere = {
      squadId: { in: squadIds },
      gameweekId: { gte: firstScoreGameweekId, lte: lastScoreGameweekId },
    };
    const scoreRows: Array<{ squadId: string; gameweekId: number; points: number }> = scoringConfig
      ? await this.db.leagueGameweekScore.findMany({
          where: { leagueId, ...scoreWhere },
        })
      : await this.db.squadGameweekScore.findMany({
          where: scoreWhere,
        });

    const scoreGameweekIds = new Set(scoreGameweeks.map((gameweek) => gameweek.id));
    const pointsBySquad = new Map<string, Map<number, number>>();
    for (const row of scoreRows) {
      if (!scoreGameweekIds.has(row.gameweekId)) continue;
      const points = Number(row.points);
      if (!Number.isFinite(points)) continue;
      const byGameweek = pointsBySquad.get(row.squadId) ?? new Map<number, number>();
      byGameweek.set(row.gameweekId, points);
      pointsBySquad.set(row.squadId, byGameweek);
    }

    const pointsFor = (squadId: string, gameweekId: number): number =>
      pointsBySquad.get(squadId)?.get(gameweekId) ?? 0;

    const rankMembers = (
      gameweeks: Array<{ id: number }>
    ): Array<{ userId: string; squadId: string; points: number; joinedAt: Date }> => {
      const rows = members.map((member) => ({
        userId: member.userId,
        squadId: member.squadId,
        points: gameweeks.reduce(
          (sum, gameweek) => sum + pointsFor(member.squadId, gameweek.id),
          0
        ),
        joinedAt: member.joinedAt,
      }));
      rows.sort(
        (a, b) =>
          b.points - a.points ||
          LeagueService.compareByOfficialTieBreak(a.squadId, b.squadId, tieBreakStats) ||
          a.joinedAt.getTime() - b.joinedAt.getTime() ||
          a.squadId.localeCompare(b.squadId)
      );
      return rows;
    };

    const rankMap = (gameweeks: Array<{ id: number }>): Map<string, number> =>
      new Map(rankMembers(gameweeks).map((row, index) => [row.userId, index + 1]));

    const currentRows = rankMembers(selectedGameweeks);
    const currentRanks = new Map(currentRows.map((row, index) => [row.userId, index + 1]));
    const previousEndIndex = firstSelectedIndex - 1;
    const previousGameweeks = previousEndIndex >= 0
      ? completedGameweeks.slice(
          Math.max(0, previousEndIndex - selectedWindow + 1),
          previousEndIndex + 1
        )
      : [];
    const previousRanks = previousGameweeks.length > 0 ? rankMap(previousGameweeks) : new Map<string, number>();

    const rankHistoryByUser = new Map<string, number[]>(
      members.map((member) => [member.userId, []])
    );
    selectedGameweeks.forEach((_gameweek, index) => {
      const compactIndex = firstSelectedIndex + index;
      const rollingRanks = index === selectedGameweeks.length - 1
        ? currentRanks
        : rankMap(
            completedGameweeks.slice(
              Math.max(0, compactIndex - selectedWindow + 1),
              compactIndex + 1
            )
          );
      for (const member of members) {
        rankHistoryByUser.get(member.userId)?.push(rollingRanks.get(member.userId) ?? 1);
      }
    });

    const currentTieBreaks = LeagueService.labelTieBreakGroups(
      currentRows.map((row) => ({ squadId: row.squadId, totalPoints: row.points })),
      tieBreakStats
    );
    const memberByUserId = new Map(members.map((member) => [member.userId, member]));

    const entries: LeagueFormTableEntry[] = currentRows.map((row, index) => {
      const member = memberByUserId.get(row.userId)!;
      const gameweekScores = selectedGameweeks.map((gameweek) => ({
        gameweekId: gameweek.id,
        gameweekName: gameweek.name,
        points: pointsFor(member.squadId, gameweek.id),
      }));
      const pointsHistory = gameweekScores
        .filter((score) => selectedGameweekIds.has(score.gameweekId))
        .map((score) => score.points);
      const previousRank = previousRanks.get(member.userId) ?? null;
      const rank = currentRanks.get(member.userId) ?? index + 1;

      return {
        rank,
        previousRank,
        rankDelta: previousRank === null ? 0 : previousRank - rank,
        userId: member.userId,
        username: member.username,
        squadId: member.squadId,
        squadName: member.squadName,
        membershipStatus: member.membershipStatus,
        formPoints: row.points,
        averagePoints: selectedGameweeks.length > 0
          ? Math.round((row.points / selectedGameweeks.length) * 100) / 100
          : 0,
        bestGameweekPoints: pointsHistory.length > 0 ? Math.max(...pointsHistory) : 0,
        gameweekScores,
        pointsHistory,
        rankHistory: rankHistoryByUser.get(member.userId) ?? [],
        joinedAt: member.joinedAt,
        tieBreak: currentTieBreaks.get(member.squadId) ?? null,
      };
    });

    return {
      league: leagueSummary,
      window: selectedWindow,
      gameweeks: selectedGameweeks,
      entries,
    };
  }

  /**
   * Recalculates every CLASSIC league member's cumulative points and rank in
   * a fixed, small number of queries regardless of how many leagues or
   * members exist on the platform.
   *
   * Previously, computing standings for every classic league at the end of a
   * gameweek meant looping over each league and querying/updating its members
   * individually — an N+1 access pattern that gets slower, not just linearly
   * but per-round-trip, as the number of leagues and members grows (the
   * scenario in issue #140: 10,000+ users across 1,000+ leagues). This version
   * does the whole platform in four queries total:
   *   1. One aggregation (`groupBy`) for every squad's cumulative points.
   *   2. One `findMany` for every active classic-league member.
   *   3. Ranking happens in memory, grouped by league (no DB round trips).
   *   4. One bulk `UPDATE ... FROM UNNEST(...)` writes every member's new
   *      total_points/rank in a single round trip instead of one UPDATE per
   *      member.
   */
  public async recalculateClassicStandings(
    gameweekId: number
  ): Promise<{ membersUpdated: number }> {
    const totals = await this.db.squadGameweekScore.groupBy({
      by: ["squadId"],
      where: { gameweekId: { lte: gameweekId } },
      _sum: { points: true },
    });
    const totalBySquad = new Map<string, number>(
      totals.map((t: any) => [t.squadId, t._sum.points ?? 0])
    );

    const members = await this.db.leagueMember.findMany({
      where: {
        status: MembershipStatus.ACTIVE,
        league: { scoringType: ScoringType.CLASSIC, status: LeagueStatus.ACTIVE },
      },
      select: { id: true, leagueId: true, squadId: true, joinedAt: true },
    });

    if (members.length === 0) {
      return { membersUpdated: 0 };
    }

    const byLeague = new Map<string, typeof members>();
    for (const member of members) {
      const list = byLeague.get(member.leagueId) ?? [];
      list.push(member);
      byLeague.set(member.leagueId, list);
    }

    const ids: string[] = [];
    const totalPoints: number[] = [];
    const ranks: number[] = [];

    for (const leagueMembers of byLeague.values()) {
      const sorted = [...leagueMembers].sort((a: any, b: any) => {
        const diff =
          (totalBySquad.get(b.squadId) ?? 0) - (totalBySquad.get(a.squadId) ?? 0);
        return diff !== 0 ? diff : a.joinedAt.getTime() - b.joinedAt.getTime();
      });
      sorted.forEach((member: any, idx: number) => {
        ids.push(member.id);
        totalPoints.push(totalBySquad.get(member.squadId) ?? 0);
        ranks.push(idx + 1);
      });
    }

    await this.db.$executeRaw`
      UPDATE league_members AS lm
      SET total_points = data.total_points, rank = data.rank
      FROM (
        SELECT * FROM UNNEST(${ids}::text[], ${totalPoints}::int[], ${ranks}::int[])
          AS t(id, total_points, rank)
      ) AS data
      WHERE lm.id = data.id
    `;

    return { membersUpdated: ids.length };
  }

  /**
   * Transitions a league through its lifecycle state machine.
   */
  public async transitionStatus(leagueId: string, targetStatus: LeagueStatus) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: { startGameweek: true, endGameweek: true },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    const currentStatus = league.status;

    // Validate state machine rules
    if (currentStatus === targetStatus) {
      return league;
    }

    if (currentStatus === LeagueStatus.COMPLETED || currentStatus === LeagueStatus.CANCELLED) {
      throw new LeagueValidationError(
        `Cannot transition from terminal state ${currentStatus}`
      );
    }

    if (targetStatus === LeagueStatus.ACTIVE) {
      if (currentStatus !== LeagueStatus.UPCOMING) {
        throw new LeagueValidationError(
          `Cannot transition to ACTIVE from ${currentStatus}`
        );
      }
      if (league.currentMembers < league.minMembers) {
        throw new LeagueValidationError(
          `Cannot activate league: Minimum participants not met (${league.currentMembers}/${league.minMembers})`
        );
      }
    }

    if (targetStatus === LeagueStatus.COMPLETED) {
      if (currentStatus !== LeagueStatus.ACTIVE) {
        throw new LeagueValidationError(
          `Cannot transition to COMPLETED from ${currentStatus}`
        );
      }
    }

    return this.db.$transaction(async (tx: any) => {
      const updated = await tx.league.update({
        where: { id: leagueId },
        data: {
          status: targetStatus,
          // Cancelled draft leagues are soft-deleted: hidden, but kept for refunds and audit.
          ...(targetStatus === LeagueStatus.CANCELLED && league.leagueFormat === LeagueFormat.DRAFT
            ? { deletedAt: new Date() }
            : {}),
        },
      });

      // If cancelling, mark all members as REFUNDED and queue confirmed deposits for refund
      if (targetStatus === LeagueStatus.CANCELLED) {
        await tx.leagueMember.updateMany({
          where: { leagueId },
          data: { status: MembershipStatus.REFUNDED },
        });
        await tx.leagueMember.updateMany({
          where: { leagueId, paymentStatus: PaymentStatus.PAYMENT_CONFIRMED },
          data: { paymentStatus: PaymentStatus.REFUND_PENDING },
        });
      }

      // Head-to-head leagues get their round-robin schedule on activation
      if (
        targetStatus === LeagueStatus.ACTIVE &&
        league.scoringType === ScoringType.HEAD_TO_HEAD
      ) {
        const members = await tx.leagueMember.findMany({
          where: { leagueId, status: MembershipStatus.ACTIVE },
          orderBy: { joinedAt: "asc" },
          select: { id: true },
        });
        const gameweeks = await tx.gameweek.findMany({
          where: { id: { gte: league.startGameweekId, lte: league.endGameweekId } },
          orderBy: { id: "asc" },
          select: { id: true },
        });

        const pairings = LeagueService.generateRoundRobinSchedule(
          members.map((m: { id: string }) => m.id),
          gameweeks.map((g: { id: number }) => g.id)
        );
        await tx.leagueFixture.createMany({
          data: pairings.map((p) => ({ leagueId, ...p })),
        });
      }

      return updated;
    });
  }

  /**
   * Generates a balanced round-robin H2H schedule using the circle method.
   * Every member meets every other member once per cycle and plays exactly once
   * per gameweek. With an odd member count a dummy 'Average' team (null) is added.
   * When there are more gameweeks than rounds the cycle repeats with home/away reversed.
   */
  public static generateRoundRobinSchedule(
    memberIds: string[],
    gameweekIds: number[]
  ): H2HPairing[] {
    if (memberIds.length < 2) {
      return [];
    }
    const teams: Array<string | null> = [...memberIds];
    if (teams.length % 2 === 1) {
      teams.push(null);
    }
    const n = teams.length;

    // Build one full cycle of n-1 rounds
    const rounds: Array<Array<[string | null, string | null]>> = [];
    let rotation = [...teams];
    for (let r = 0; r < n - 1; r++) {
      const round: Array<[string | null, string | null]> = [];
      for (let i = 0; i < n / 2; i++) {
        const a = rotation[i];
        const b = rotation[n - 1 - i];
        // Alternate home advantage each round
        round.push(r % 2 === 0 ? [a, b] : [b, a]);
      }
      rounds.push(round);
      // Keep the first team fixed, rotate the rest clockwise
      rotation = [rotation[0], rotation[n - 1], ...rotation.slice(1, n - 1)];
    }

    const pairings: H2HPairing[] = [];
    gameweekIds.forEach((gameweekId, idx) => {
      const round = rounds[idx % rounds.length];
      const reversed = Math.floor(idx / rounds.length) % 2 === 1;

      for (const [first, second] of round) {
        let home = reversed ? second : first;
        let away = reversed ? first : second;
        // The Average team is always recorded as the away side
        if (home === null) {
          [home, away] = [away, home];
        }
        pairings.push({ gameweekId, homeMemberId: home as string, awayMemberId: away });
      }
    });

    return pairings;
  }

  /**
   * Orders an H2H table by h2hPoints DESC, pointsFor DESC, pointsDifference DESC.
   */
  public static sortH2HStandings(
    entries: Array<Omit<H2HStandingsEntry, "rank" | "pointsDifference">>
  ): H2HStandingsEntry[] {
    return entries
      .map((e) => ({ ...e, pointsDifference: e.pointsFor - e.pointsAgainst }))
      .sort(
        (a, b) =>
          b.h2hPoints - a.h2hPoints ||
          b.pointsFor - a.pointsFor ||
          b.pointsDifference - a.pointsDifference
      )
      .map((e, idx) => ({ rank: idx + 1, ...e }));
  }

  /**
   * Flags repeated H2H matchups where one member scores far below their own
   * other-gameweek average while the opponent performs near their baseline.
   * These are review signals only; they do not affect scores or standings.
   */
  public async detectH2HAnomalies(leagueId: string): Promise<H2HAnomalyReport[]> {
    const [fixtures, members] = await Promise.all([
      this.db.leagueFixture.findMany({
        where: { leagueId, isFinished: true, isPlayoff: false, awayMemberId: { not: null } },
      }),
      this.db.leagueMember.findMany({ where: { leagueId } }),
    ]);
    if (fixtures.length < 2 || members.length < 2) return [];

    const membersById = new Map<string, any>(members.map((member: any) => [member.id, member]));
    const scores = await this.db.squadGameweekScore.findMany({
      where: { squadId: { in: members.map((member: any) => member.squadId) } },
    });
    const scoresBySquad = new Map<string, any[]>();
    for (const score of scores) {
      const entries = scoresBySquad.get(score.squadId) ?? [];
      entries.push(score);
      scoresBySquad.set(score.squadId, entries);
    }

    const averageBeforeGameweek = (memberId: string, gameweekId: number) => {
      const member = membersById.get(memberId);
      if (!member) return null;
      const priorScores = (scoresBySquad.get(member.squadId) ?? [])
        .filter((score) => score.gameweekId !== gameweekId)
        .map((score) => Number(score.points));
      if (priorScores.length < 2) return null;
      return priorScores.reduce((sum, points) => sum + points, 0) / priorScores.length;
    };

    const reportsByPair = new Map<string, H2HAnomalyReport>();
    for (const fixture of fixtures) {
      if (
        fixture.awayMemberId === null ||
        fixture.homeScore === null ||
        fixture.awayScore === null
      ) {
        continue;
      }

      const pairIds = [fixture.homeMemberId, fixture.awayMemberId].sort();
      const pairKey = pairIds.join("|");
      let underperformingMemberId: string;
      let actualPoints: number;
      let opponentPoints: number;
      let expectedPoints: number | null;
      let opponentExpected: number | null;

      if (fixture.homeScore < fixture.awayScore) {
        underperformingMemberId = fixture.homeMemberId;
        actualPoints = fixture.homeScore;
        opponentPoints = fixture.awayScore;
        expectedPoints = averageBeforeGameweek(fixture.homeMemberId, fixture.gameweekId);
        opponentExpected = averageBeforeGameweek(fixture.awayMemberId, fixture.gameweekId);
      } else if (fixture.awayScore < fixture.homeScore) {
        underperformingMemberId = fixture.awayMemberId;
        actualPoints = fixture.awayScore;
        opponentPoints = fixture.homeScore;
        expectedPoints = averageBeforeGameweek(fixture.awayMemberId, fixture.gameweekId);
        opponentExpected = averageBeforeGameweek(fixture.homeMemberId, fixture.gameweekId);
      } else {
        continue;
      }

      if (
        expectedPoints === null ||
        opponentExpected === null ||
        expectedPoints < 40 ||
        expectedPoints - actualPoints < 20 ||
        actualPoints > expectedPoints * 0.5 ||
        opponentPoints < opponentExpected * 0.75
      ) {
        continue;
      }

      let report = reportsByPair.get(pairKey);
      if (!report) {
        report = { memberIds: pairIds as [string, string], suspiciousGameweeks: [] };
        reportsByPair.set(pairKey, report);
      }
      report.suspiciousGameweeks.push({
        gameweekId: fixture.gameweekId,
        underperformingMemberId,
        actualPoints,
        expectedPoints,
        opponentPoints,
      });
    }

    return [...reportsByPair.values()].filter((report) => report.suspiciousGameweeks.length >= 2);
  }

  /**
   * Resolves all unfinished H2H fixtures of a league for a completed gameweek,
   * updates member H2H statistics and refreshes table ranks.
   * The 'Average' team scores the rounded mean of all active members that gameweek.
   */
  public async settleH2HGameweek(
    leagueId: string,
    gameweekId: number,
    useLeagueScoring = false
  ) {
    // Cup fixtures are settled by TournamentBracketService and stay out of the table.
    const fixtures = await this.db.leagueFixture.findMany({
      where: { leagueId, gameweekId, isFinished: false, isCup: false },
    });
    if (fixtures.length === 0) {
      return { settled: 0 };
    }

    const members = await this.db.leagueMember.findMany({
      where: { leagueId, status: MembershipStatus.ACTIVE },
    });
    const scores = useLeagueScoring
      ? await this.db.leagueGameweekScore.findMany({
          where: {
            leagueId,
            gameweekId,
            squadId: { in: members.map((m: any) => m.squadId) },
          },
        })
      : await this.db.squadGameweekScore.findMany({
          where: {
            gameweekId,
            squadId: { in: members.map((m: any) => m.squadId) },
          },
        });

    const pointsBySquad = new Map<string, number>(
      scores.map((s: any) => [s.squadId, s.points])
    );
    const pointsByMember = new Map<string, number>(
      members.map((m: any) => [m.id, pointsBySquad.get(m.squadId) ?? 0])
    );
    const memberPoints = [...pointsByMember.values()];
    const averageScore =
      memberPoints.length > 0
        ? Math.round(memberPoints.reduce((a, b) => a + b, 0) / memberPoints.length)
        : 0;

    const outcomeData = (points: number, scored: number, conceded: number) => ({
      matchesWon: { increment: points === 3 ? 1 : 0 },
      matchesDrawn: { increment: points === 1 ? 1 : 0 },
      matchesLost: { increment: points === 0 ? 1 : 0 },
      pointsFor: { increment: scored },
      pointsAgainst: { increment: conceded },
      h2hPoints: { increment: points },
    });

    await this.db.$transaction(async (tx: any) => {
      for (const fixture of fixtures) {
        const homeScore = pointsByMember.get(fixture.homeMemberId) ?? 0;
        const awayScore = fixture.awayMemberId
          ? pointsByMember.get(fixture.awayMemberId) ?? 0
          : averageScore;
        const result = ScoringService.resolveHeadToHead(homeScore, awayScore);

        await tx.leagueFixture.update({
          where: { id: fixture.id },
          data: { homeScore, awayScore, isFinished: true },
        });
        await tx.leagueMember.update({
          where: { id: fixture.homeMemberId },
          data: outcomeData(result.homePoints, homeScore, awayScore),
        });
        if (fixture.awayMemberId) {
          await tx.leagueMember.update({
            where: { id: fixture.awayMemberId },
            data: outcomeData(result.awayPoints, awayScore, homeScore),
          });
        }
      }

      const updatedMembers = await tx.leagueMember.findMany({
        where: { leagueId, status: MembershipStatus.ACTIVE },
      });
      const table = LeagueService.sortH2HStandings(
        updatedMembers.map((m: any) => ({
          memberId: m.id,
          userId: m.userId,
          username: "",
          squadName: "",
          matchesWon: m.matchesWon,
          matchesDrawn: m.matchesDrawn,
          matchesLost: m.matchesLost,
          pointsFor: m.pointsFor,
          pointsAgainst: m.pointsAgainst,
          h2hPoints: m.h2hPoints,
        }))
      );
      for (const row of table) {
        await tx.leagueMember.update({
          where: { id: row.memberId },
          data: { rank: row.rank },
        });
      }
    });

    return { settled: fixtures.length };
  }

  /**
   * Returns the official H2H table for a head-to-head league.
   */
  public async getH2HStandings(leagueId: string, viewerOrId?: string | PrivacyViewer): Promise<H2HStandingsEntry[]> {
    const viewer = normalizeViewer(viewerOrId);
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: {
        members: {
          where: { status: MembershipStatus.ACTIVE },
          include: {
            user: { select: { username: true, isAnonymous: true } },
            squad: { select: { name: true } },
          },
        },
      },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    if (league.scoringType !== ScoringType.HEAD_TO_HEAD) {
      throw new LeagueValidationError("League does not use head-to-head scoring");
    }

    return LeagueService.sortH2HStandings(
      league.members.map((m: any) => ({
        memberId: m.id,
        userId: m.userId,
        username: displayUsername(
          { id: m.userId, username: m.user.username, isAnonymous: m.user.isAnonymous },
          viewer
        ),
        squadName: m.squad.name,
        matchesWon: m.matchesWon,
        matchesDrawn: m.matchesDrawn,
        matchesLost: m.matchesLost,
        pointsFor: m.pointsFor,
        pointsAgainst: m.pointsAgainst,
        h2hPoints: m.h2hPoints,
      }))
    );
  }

  /**
   * Largest single-elimination bracket (a power of two, capped at 8) that fits
   * within the given number of qualified members. Returns 0 if fewer than 2
   * members are available, since no bracket can be formed.
   */
  public static computeBracketSize(memberCount: number): number {
    let size = 8;
    while (size > memberCount) {
      size = size / 2;
    }
    return size >= 2 ? size : 0;
  }

  /**
   * Seeds a knockout round from an ordered list of members (best first):
   * seed 1 plays the lowest seed, seed 2 the second-lowest, and so on. This
   * keeps the top seeds apart for as long as possible, standard bracket style.
   */
  public static seedPlayoffPairings(
    orderedMemberIds: string[]
  ): Array<{ homeMemberId: string; awayMemberId: string }> {
    const n = orderedMemberIds.length;
    const pairings: Array<{ homeMemberId: string; awayMemberId: string }> = [];
    for (let i = 0; i < n / 2; i++) {
      pairings.push({
        homeMemberId: orderedMemberIds[i],
        awayMemberId: orderedMemberIds[n - 1 - i],
      });
    }
    return pairings;
  }

  /** Resolves equal-score playoff fixtures by regular-season performance. */
  public static resolvePlayoffWinner(
    fixture: {
      homeMemberId: string;
      awayMemberId: string;
      homeScore: number | null;
      awayScore: number | null;
    },
    members: Map<string, { h2hPoints: number; pointsFor: number; pointsAgainst: number; matchesWon: number }>
  ): string {
    const homeScore = fixture.homeScore ?? 0;
    const awayScore = fixture.awayScore ?? 0;
    if (homeScore !== awayScore) {
      return homeScore > awayScore ? fixture.homeMemberId : fixture.awayMemberId;
    }

    const home = members.get(fixture.homeMemberId);
    const away = members.get(fixture.awayMemberId);
    if (home && away) {
      const homeMetrics = [home.h2hPoints, home.pointsFor, home.pointsFor - home.pointsAgainst, home.matchesWon];
      const awayMetrics = [away.h2hPoints, away.pointsFor, away.pointsFor - away.pointsAgainst, away.matchesWon];
      for (let index = 0; index < homeMetrics.length; index++) {
        if (homeMetrics[index] !== awayMetrics[index]) {
          return homeMetrics[index] > awayMetrics[index] ? fixture.homeMemberId : fixture.awayMemberId;
        }
      }
    }

    return fixture.homeMemberId;
  }

  /**
   * Generates the first round of an end-of-season H2H playoff bracket from the
   * current regular-season standings. Qualifies the top 2/4/8 members (whichever
   * is the largest power of two the league can fill) and schedules their round-1
   * fixtures on the first of the league's final `log2(bracketSize)` gameweeks —
   * e.g. a 4-team bracket plays its semi-final on the second-to-last gameweek
   * and its final on the last.
   *
   * Any not-yet-finished regular-season fixture already scheduled for that
   * gameweek is replaced: once the bracket is set, only the knockout fixtures
   * should decide who plays whom.
   */
  public async generatePlayoffBracket(leagueId: string): Promise<{
    gameweekId: number;
    round: number;
    bracketSize: number;
    pairings: Array<{ homeMemberId: string; awayMemberId: string }>;
  }> {
    const league = await this.db.league.findUnique({ where: { id: leagueId } });
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    if (league.scoringType !== ScoringType.HEAD_TO_HEAD) {
      throw new LeagueValidationError("League does not use head-to-head scoring");
    }

    const standings = await this.getH2HStandings(leagueId);
    const bracketSize = LeagueService.computeBracketSize(standings.length);
    if (bracketSize < 2) {
      throw new LeagueValidationError(
        "At least 2 active members are required to generate a playoff bracket"
      );
    }

    const rounds = Math.log2(bracketSize);
    const gameweekId = league.endGameweekId - rounds + 1;
    const seeds = standings.slice(0, bracketSize).map((s) => s.memberId);
    const pairings = LeagueService.seedPlayoffPairings(seeds);

    await this.db.$transaction(async (tx: any) => {
      await tx.leagueFixture.deleteMany({
        where: { leagueId, gameweekId, isFinished: false, isCup: false },
      });
      await tx.leagueFixture.createMany({
        data: pairings.map((p, slot) => ({
          leagueId,
          gameweekId,
          homeMemberId: p.homeMemberId,
          awayMemberId: p.awayMemberId,
          isPlayoff: true,
          playoffRound: 1,
          playoffSlot: slot,
        })),
      });
    });

    return { gameweekId, round: 1, bracketSize, pairings };
  }

  /**
    * Advances the bracket once every fixture of a completed playoff round has
  * been settled (via `settleH2HGameweek`). Winners of adjacent slots (0 & 1,
  * 2 & 3, ...) are paired for the next round on the following gameweek. A
  * drawn match is resolved by regular-season standings, with the better seed
  * as the final fallback. Returns the crowned champion once only
   * the final's winner remains.
   */
  public async advancePlayoffRound(
    leagueId: string,
    completedGameweekId: number
  ): Promise<
    | { champion: string }
    | { gameweekId: number; round: number; pairings: Array<{ homeMemberId: string; awayMemberId: string }> }
  > {
    const fixtures = await this.db.leagueFixture.findMany({
      where: { leagueId, gameweekId: completedGameweekId, isPlayoff: true },
    });

    if (fixtures.length === 0) {
      throw new LeagueValidationError(
        `No playoff fixtures found for league ${leagueId} in gameweek ${completedGameweekId}`
      );
    }
    if (fixtures.some((f: any) => !f.isFinished)) {
      throw new LeagueValidationError(
        "All playoff fixtures for this gameweek must be settled before advancing the bracket"
      );
    }

    const bySlot = [...fixtures].sort(
      (a: any, b: any) => (a.playoffSlot ?? 0) - (b.playoffSlot ?? 0)
    );
    const tiedMemberIds = [...new Set(bySlot
      .filter((f: any) => (f.homeScore ?? 0) === (f.awayScore ?? 0))
      .flatMap((f: any) => [f.homeMemberId, f.awayMemberId]))];
    const tiedMembers = tiedMemberIds.length > 0
      ? await this.db.leagueMember.findMany({
          where: { id: { in: tiedMemberIds } },
          select: { id: true, h2hPoints: true, pointsFor: true, pointsAgainst: true, matchesWon: true },
        })
      : [];
    const membersById = new Map<string, any>(tiedMembers.map((member: any) => [member.id, member]));
    const winners = bySlot.map((fixture: any) =>
      LeagueService.resolvePlayoffWinner(fixture, membersById)
    );

    if (winners.length === 1) {
      return { champion: winners[0] };
    }

    const round = (fixtures[0].playoffRound ?? 1) + 1;
    const gameweekId = completedGameweekId + 1;
    const pairings = LeagueService.seedPlayoffPairings(winners);

    await this.db.$transaction(async (tx: any) => {
      await tx.leagueFixture.deleteMany({
        where: { leagueId, gameweekId, isFinished: false, isCup: false },
      });
      await tx.leagueFixture.createMany({
        data: pairings.map((p, slot) => ({
          leagueId,
          gameweekId,
          homeMemberId: p.homeMemberId,
          awayMemberId: p.awayMemberId,
          isPlayoff: true,
          playoffRound: round,
          playoffSlot: slot,
        })),
      });
    });

    return { gameweekId, round, pairings };
  }

  /**
   * True when a league missed its minimum member threshold and its start
   * gameweek has kicked off (falls back to the deadline when no kickoff is known).
   * Kept for callers that gate on kickoff; the dead-league worker (issue #509)
   * cancels at the deadline instead, via isUnderfilledAtDeadline below.
   */
  public static isUnderfilledAfterKickoff(
    league: { currentMembers: number; minMembers: number },
    startGameweek: { deadline: Date; firstKickoff?: Date | null },
    now: Date = new Date()
  ): boolean {
    const kickoff = startGameweek.firstKickoff ?? startGameweek.deadline;
    return (
      league.currentMembers < league.minMembers &&
      now.getTime() >= kickoff.getTime()
    );
  }

  /**
   * True when a league missed its minimum member threshold and its start
   * gameweek deadline has been reached. This is the trigger for the automated
   * dead-league worker (issue #509): cancellation happens at the deadline,
   * without waiting for the first kickoff that follows it.
   */
  public static isUnderfilledAtDeadline(
    league: { currentMembers: number; minMembers: number },
    startGameweek: { deadline: Date },
    now: Date = new Date()
  ): boolean {
    return (
      league.currentMembers < league.minMembers &&
      now.getTime() >= startGameweek.deadline.getTime()
    );
  }

  /**
   * Cancels every UPCOMING league that did not reach minMembers by its start
   * gameweek deadline, and notifies every joined manager that the league was
   * cancelled and their full entry fee will be refunded with no fee deducted.
   * Returns the IDs of the cancelled leagues.
   *
   * Idempotent: only UPCOMING leagues are selected and transitionStatus
   * refuses transitions out of the terminal CANCELLED state, so a league
   * reaching its deadline twice is cancelled once, notified once, and its
   * paid members are queued for refund (REFUND_PENDING) exactly once.
   */
  public async cancelUnderfilledLeagues(now: Date = new Date()): Promise<string[]> {
    const leagues = await this.db.league.findMany({
      where: { status: LeagueStatus.UPCOMING },
      include: {
        startGameweek: true,
        members: {
          select: { userId: true, hasPaid: true, paymentStatus: true },
        },
      },
    });

    const cancelled: string[] = [];
    for (const league of leagues) {
      if (
        LeagueService.isUnderfilledAtDeadline(
          league,
          { deadline: league.startGameweek.deadline },
          now
        )
      ) {
        await this.transitionStatus(league.id, LeagueStatus.CANCELLED);
        this.notifyLeagueCancelled(league, league.members ?? []);
        cancelled.push(league.id);
      }
    }
    return cancelled;
  }

  /**
   * Tells every joined manager their league was cancelled for missing
   * minMembers at the deadline. Paid managers are told the exact full entry
   * fee queued for refund; unpaid managers are told no fee was taken.
   * Delivery is best-effort via the notification hub and never throws.
   */
  private notifyLeagueCancelled(
    league: { id: string; name: string; minMembers: number; currentMembers: number; entryFee: unknown },
    members: Array<{ userId: string; hasPaid?: boolean; paymentStatus?: PaymentStatus }>
  ): void {
    for (const member of members) {
      const paid =
        member.hasPaid === true ||
        member.paymentStatus === PaymentStatus.PAYMENT_CONFIRMED ||
        member.paymentStatus === PaymentStatus.REFUND_PENDING;
      const refundAmount = paid ? league.entryFee : 0;
      this.hub.publish(member.userId, LEAGUE_CANCELLED_EVENT, {
        leagueId: league.id,
        leagueName: league.name,
        minMembers: league.minMembers,
        currentMembers: league.currentMembers,
        entryFee: league.entryFee,
        refundAmount,
        reason: paid
          ? `League ${league.name} was cancelled: only ${league.currentMembers} of the required ${league.minMembers} managers joined before the deadline. Your full entry fee of ${league.entryFee} will be refunded with no fee deducted.`
          : `League ${league.name} was cancelled: only ${league.currentMembers} of the required ${league.minMembers} managers joined before the deadline. No entry fee was taken from you.`,
      });
    }
  }

  /**
   * Cancels an upcoming league. Only the creator is authorized to do so.
   */
  public async cancelLeague(leagueId: string, requesterUserId: string) {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    if (league.creatorId !== requesterUserId) {
      throw new LeagueForbiddenError(
        "Only the league creator has permission to cancel this league"
      );
    }

    if (league.status !== LeagueStatus.UPCOMING) {
      throw new LeagueValidationError(
        `Cannot cancel league: League status is ${league.status} (only UPCOMING leagues can be cancelled)`
      );
    }

    return this.transitionStatus(leagueId, LeagueStatus.CANCELLED);
  }

  /**
   * Leaves an upcoming or active league (issue #689). The creator cancels
   * instead. A member whose entry fee is paid or in flight cannot leave,
   * because the stake is held in escrow and nothing here refunds it.
   */
  public async leaveLeague(leagueId: string, userId: string) {
    const league = await this.db.league.findUnique({ where: { id: leagueId } });
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    if (league.creatorId === userId) {
      throw new LeagueForbiddenError("The league creator cannot leave; cancel the league instead");
    }
    if (league.status !== LeagueStatus.UPCOMING && league.status !== LeagueStatus.ACTIVE) {
      throw new LeagueValidationError(`Cannot leave a ${league.status} league`);
    }

    const member = await this.db.leagueMember.findUnique({
      where: { leagueId_userId: { leagueId, userId } },
    });
    if (!member || member.status === MembershipStatus.CANCELLED) {
      throw new LeagueValidationError("You are not a member of this league");
    }

    const fee = Number(league.entryFee);
    const unpaid =
      member.paymentStatus === PaymentStatus.PENDING ||
      member.paymentStatus === PaymentStatus.PAYMENT_FAILED;
    if (fee > 0 && (member.hasPaid || !unpaid)) {
      throw new LeagueValidationError(
        "Your entry fee is held in escrow for this league, so you cannot leave it"
      );
    }

    await this.db.$transaction(async (tx: any) => {
      if (league.status === LeagueStatus.UPCOMING) {
        // Nothing has started: free the slot so the manager can rejoin later.
        await tx.leagueMember.delete({ where: { id: member.id } });
        const remaining = Math.max(0, league.currentMembers - 1);
        await tx.league.update({
          where: { id: leagueId },
          data: {
            currentMembers: remaining,
            prizePool: PrizeService.calculatePrizeDistribution(remaining, fee).prizePool,
          },
        });
      } else {
        // Fixtures and scores refer to the member, so keep the row.
        await tx.leagueMember.update({
          where: { id: member.id },
          data: { status: MembershipStatus.CANCELLED },
        });
      }
    });

    return { leagueId, left: true };
  }

  /**
  * Retrieves a single league with gameweeks and creator info.
   * Retrieves a single league with members, gameweeks, and creator info.
   * The invite code of a private league is only revealed to its creator.
   */
  public async getLeagueById(leagueId: string, viewerOrId?: string | PrivacyViewer) {
    const viewer = normalizeViewer(viewerOrId);
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      include: {
        creator: { select: { id: true, username: true, isAnonymous: true } },
        startGameweek: true,
        endGameweek: true,
      },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    // A soft-deleted league stays visible to the people who were in it.
    if (league.deletedAt && league.creatorId !== viewer?.id) {
      const membership = viewer?.id
        ? await this.db.leagueMember.findUnique({
            where: { leagueId_userId: { leagueId, userId: viewer.id } },
          })
        : null;
      if (!membership) throw new LeagueNotFoundError(leagueId);
    }

    const prizeDistribution = PrizeService.calculatePrizeDistribution(
      league.currentMembers,
      Number(league.entryFee)
    );

    const redacted = LeagueService.redactForViewer(league, viewer?.id);
    return {
      ...redacted,
      // The creator's username is public on the league page; an anonymous
      // creator shows as "Manager #XXXX" to everyone but themselves/admins.
      // The creator include is optional; stay defensive so a row without
      // it can never crash the league page.
      creator: redacted.creator
        ? {
            ...redacted.creator,
            username: displayUsername(
              { id: redacted.creator.id, username: redacted.creator.username, isAnonymous: redacted.creator.isAnonymous },
              viewer
            ),
          }
        : redacted.creator,
      prizeDistribution,
    };
  }

  /** Retrieves one page without loading the full membership relation. */
  public async getLeagueMembers(leagueId: string, page: number, limit: number, viewerOrId?: string | PrivacyViewer) {
    const viewer = normalizeViewer(viewerOrId);
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { id: true },
    });

    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }

    const skip = (page - 1) * limit;
    const [members, total] = await Promise.all([
      this.db.leagueMember.findMany({
        where: { leagueId },
        include: {
          user: { select: { id: true, username: true, isAnonymous: true } },
          squad: { select: { id: true, name: true } },
        },
        orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        skip,
        take: limit,
      }),
      this.db.leagueMember.count({ where: { leagueId } }),
    ]);

    return {
      members: members.map((member: any) =>
        // The include always carries the user; stay defensive so a partial
        // row can never crash the member list.
        member.user
          ? {
              ...member,
              user: {
                ...member.user,
                username: displayUsername(
                  { id: member.user.id, username: member.user.username, isAnonymous: member.user.isAnonymous },
                  viewer
                ),
              },
            }
          : member
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Hides the static invite code of private leagues from everyone but the creator,
   * so it can never be used to bypass single-use invitations.
   */
  public static redactForViewer<T extends { isPrivate?: boolean; creatorId: string; inviteCode?: string | null }>(
    league: T,
    viewerId?: string
  ): T {
    if (league.isPrivate && league.creatorId !== viewerId) {
      return { ...league, inviteCode: null };
    }
    return league;
  }

  /**
   * Parses and validates raw query-string filters for league search.
   * Throws LeagueValidationError on malformed input.
   */
  public static parseSearchFilters(query: Record<string, unknown>): LeagueSearchFilters {
    const str = (key: string): string | undefined => {
      const value = query[key];
      if (value === undefined || value === "") return undefined;
      if (typeof value !== "string") {
        throw new LeagueValidationError(`${key} must be a single value`);
      }
      return value.trim();
    };
    const num = (key: string, { integer = false, min = 0 } = {}): number | undefined => {
      const raw = str(key);
      if (raw === undefined) return undefined;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
        throw new LeagueValidationError(
          `${key} must be ${integer ? "an integer" : "a number"} greater than or equal to ${min}`
        );
      }
      return value;
    };
    const bool = (key: string): boolean | undefined => {
      const raw = str(key);
      if (raw === undefined) return undefined;
      if (raw !== "true" && raw !== "false") {
        throw new LeagueValidationError(`${key} must be 'true' or 'false'`);
      }
      return raw === "true";
    };

    const q = str("q");
    if (q && q.length > 60) {
      throw new LeagueValidationError("Search query must not exceed 60 characters");
    }

    const code = str("code");
    if (code && !/^[A-Za-z0-9]{4,12}$/.test(code)) {
      throw new LeagueValidationError("code must be 4-12 alphanumeric characters");
    }

    const status = str("status");
    if (status && !Object.values(LeagueStatus).includes(status as LeagueStatus)) {
      throw new LeagueValidationError(`Invalid status: ${status}`);
    }
    const scoringType = str("scoringType");
    if (scoringType && !Object.values(ScoringType).includes(scoringType as ScoringType)) {
      throw new LeagueValidationError(`Invalid scoring type: ${scoringType}`);
    }
    const sortBy = str("sortBy");
    if (sortBy && !(sortBy in LEAGUE_SORT_FIELDS)) {
      throw new LeagueValidationError(
        `sortBy must be one of: ${Object.keys(LEAGUE_SORT_FIELDS).join(", ")}`
      );
    }
    const sortOrder = str("sortOrder");
    if (sortOrder && sortOrder !== "asc" && sortOrder !== "desc") {
      throw new LeagueValidationError("sortOrder must be 'asc' or 'desc'");
    }

    const filters: LeagueSearchFilters = {
      q: q || undefined,
      code: code?.toUpperCase(),
      status: status as LeagueStatus | undefined,
      scoringType: scoringType as ScoringType | undefined,
      creatorId: str("creatorId"),
      minEntryFee: num("minEntryFee"),
      maxEntryFee: num("maxEntryFee"),
      minSize: num("minSize", { integer: true, min: 2 }),
      maxSize: num("maxSize", { integer: true, min: 2 }),
      hasOpenSlots: bool("hasOpenSlots"),
      sortBy: sortBy as LeagueSortField | undefined,
      sortOrder: sortOrder as "asc" | "desc" | undefined,
      page: num("page", { integer: true, min: 1 }),
      pageSize: num("pageSize", { integer: true, min: 1 }),
    };

    if (
      filters.minEntryFee !== undefined &&
      filters.maxEntryFee !== undefined &&
      filters.minEntryFee > filters.maxEntryFee
    ) {
      throw new LeagueValidationError("minEntryFee cannot be greater than maxEntryFee");
    }
    if (filters.minSize !== undefined && filters.maxSize !== undefined && filters.minSize > filters.maxSize) {
      throw new LeagueValidationError("minSize cannot be greater than maxSize");
    }
    if (filters.pageSize !== undefined && filters.pageSize > LEAGUE_SEARCH_MAX_PAGE_SIZE) {
      throw new LeagueValidationError(`pageSize must not exceed ${LEAGUE_SEARCH_MAX_PAGE_SIZE}`);
    }

    return filters;
  }

  /**
   * Builds the Prisma `where` clause for a league search. Private leagues are only
   * visible to their creator and members.
   */
  public buildSearchWhere(filters: LeagueSearchFilters = {}, viewerId?: string) {
    const and: Record<string, unknown>[] = [];

    and.push({
      OR: [
        { isPrivate: false },
        ...(viewerId
          ? [{ creatorId: viewerId }, { members: { some: { userId: viewerId } } }]
          : []),
      ],
    });

    if (filters.q) {
      and.push({ name: { contains: filters.q, mode: "insensitive" } });
    }
    if (filters.code) and.push({ inviteCode: filters.code });
    if (filters.status) and.push({ status: filters.status });
    if (filters.scoringType) and.push({ scoringType: filters.scoringType });
    if (filters.creatorId) and.push({ creatorId: filters.creatorId });

    if (filters.minEntryFee !== undefined || filters.maxEntryFee !== undefined) {
      and.push({
        entryFee: {
          ...(filters.minEntryFee !== undefined ? { gte: filters.minEntryFee } : {}),
          ...(filters.maxEntryFee !== undefined ? { lte: filters.maxEntryFee } : {}),
        },
      });
    }
    if (filters.minSize !== undefined || filters.maxSize !== undefined) {
      and.push({
        maxMembers: {
          ...(filters.minSize !== undefined ? { gte: filters.minSize } : {}),
          ...(filters.maxSize !== undefined ? { lte: filters.maxSize } : {}),
        },
      });
    }
    if (filters.hasOpenSlots) {
      // Column-to-column comparison: currentMembers < maxMembers
      and.push({ currentMembers: { lt: this.db.league.fields.maxMembers } });
    }

    // Soft-deleted leagues never appear in search (issue #690)
    and.push({ deletedAt: null });

    return { AND: and };
  }

  /**
   * Searches leagues by name, entry fee, size and more, with pagination.
   * Private leagues only appear for their creator and members.
   */
  public async getLeagues(
    filters: LeagueSearchFilters = {},
    viewerOrId?: string | PrivacyViewer
  ): Promise<LeagueSearchResult<any>> {
    const viewer = normalizeViewer(viewerOrId);
    const viewerId = viewer?.id;
    const page = filters.page ?? 1;
    const pageSize = Math.min(filters.pageSize ?? LEAGUE_SEARCH_DEFAULT_PAGE_SIZE, LEAGUE_SEARCH_MAX_PAGE_SIZE);
    const sortField = LEAGUE_SORT_FIELDS[filters.sortBy ?? "newest"];
    const sortOrder = filters.sortOrder ?? "desc";
    const where = this.buildSearchWhere(filters, viewerId);

    const [items, total] = await Promise.all([
      this.db.league.findMany({
        where,
        include: {
          creator: { select: { id: true, username: true, isAnonymous: true } },
          startGameweek: { select: { id: true, name: true, deadline: true } },
          endGameweek: { select: { id: true, name: true } },
        },
        // Secondary key keeps pagination stable when the primary sort ties
        orderBy: [{ [sortField]: sortOrder }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.league.count({ where }),
    ]);

    return {
      items: items.map((league: any) => {
        const redacted = LeagueService.redactForViewer(league, viewerId);
        return {
          ...redacted,
          // The creator include is optional; stay defensive so a row without
          // it can never crash league search.
          creator: redacted.creator
            ? {
                ...redacted.creator,
                username: displayUsername(
                  { id: redacted.creator.id, username: redacted.creator.username, isAnonymous: redacted.creator.isAnonymous },
                  viewer
                ),
              }
            : redacted.creator,
        };
      }),
      total,
      page,
      pageSize,
    };
  }
}

export const leagueService = new LeagueService();
