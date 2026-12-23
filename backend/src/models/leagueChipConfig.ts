import { createHash } from "node:crypto";
import { ChipPreset, ChipType } from "@prisma/client";

export const STANDARD_CHIPS: ChipType[] = [
  ChipType.TRIPLE_CAPTAIN,
  ChipType.BENCH_BOOST,
  ChipType.FREE_HIT,
  ChipType.WILDCARD,
];

export const DEFAULT_MYSTERY_CHIP_EFFECTS: ChipType[] = [
  ChipType.TRIPLE_CAPTAIN,
  ChipType.BENCH_BOOST,
];

const MYSTERY_EFFECT_CANDIDATES = new Set<ChipType>([
  ChipType.TRIPLE_CAPTAIN,
  ChipType.BENCH_BOOST,
  ChipType.LIMITLESS_WILDCARD,
]);

export interface LeagueChipConfig {
  version: 1;
  preset: ChipPreset;
  allowedChips: ChipType[];
  mysteryEffects: ChipType[];
  limitlessBudget: number | null;
}

export interface LeagueChipPolicySource {
  isPrivate?: boolean | null;
  chipPreset?: ChipPreset | string | null;
  chipConfig?: unknown;
}

export class LeagueChipConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeagueChipConfigError";
  }
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function normalizePreset(value: unknown): ChipPreset {
  if (value === undefined || value === null || value === "") return ChipPreset.STANDARD;
  if (typeof value !== "string") {
    throw new LeagueChipConfigError("chipPreset must be a string");
  }
  const preset = value.trim().toUpperCase() as ChipPreset;
  if (!Object.values(ChipPreset).includes(preset)) {
    throw new LeagueChipConfigError(`Invalid chip preset: ${value}`);
  }
  return preset;
}

function parseChipList(value: unknown, field: string): ChipType[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new LeagueChipConfigError(`${field} must be an array of chip types`);
  }
  const chips: ChipType[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") {
      throw new LeagueChipConfigError(`${field} entries must be chip type strings`);
    }
    const chip = raw.trim().toUpperCase() as ChipType;
    if (!Object.values(ChipType).includes(chip)) {
      throw new LeagueChipConfigError(`Unknown chip type in ${field}: ${raw}`);
    }
    chips.push(chip);
  }
  return unique(chips);
}

function parseRawConfig(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new LeagueChipConfigError("chipConfig must be an object");
  }
  return raw as Record<string, unknown>;
}

/**
 * Resolves and validates a private league's chip rules. Standard public leagues
 * cannot opt into private-only chips.
 */
export function resolveLeagueChipConfig(input: {
  isPrivate?: boolean | null;
  preset?: ChipPreset | string | null;
  config?: unknown;
}): LeagueChipConfig {
  const preset = normalizePreset(input.preset);
  if (!input.isPrivate && preset !== ChipPreset.STANDARD) {
    throw new LeagueChipConfigError("Custom chip presets are only available for private leagues");
  }

  const raw = parseRawConfig(input.config);
  const configuredAllowed = parseChipList(raw.allowedChips, "allowedChips");
  const configuredMysteryEffects = parseChipList(raw.mysteryEffects, "mysteryEffects");
  if (configuredMysteryEffects?.some((chip) => !MYSTERY_EFFECT_CANDIDATES.has(chip))) {
    throw new LeagueChipConfigError(
      "mysteryEffects may only contain TRIPLE_CAPTAIN, BENCH_BOOST or LIMITLESS_WILDCARD"
    );
  }

  let limitlessBudget: number | null = null;
  if (raw.limitlessBudget !== undefined && raw.limitlessBudget !== null) {
    if (
      typeof raw.limitlessBudget !== "number" ||
      !Number.isFinite(raw.limitlessBudget) ||
      raw.limitlessBudget < 0
    ) {
      throw new LeagueChipConfigError("limitlessBudget must be a non-negative number or null");
    }
    limitlessBudget = raw.limitlessBudget;
  }

  let allowedChips: ChipType[];
  if (preset === ChipPreset.STANDARD) {
    allowedChips = [...STANDARD_CHIPS];
  } else if (preset === ChipPreset.MYSTERY) {
    allowedChips = [...STANDARD_CHIPS, ChipType.MYSTERY_CHIP];
  } else if (preset === ChipPreset.LIMITLESS) {
    allowedChips = [...STANDARD_CHIPS, ChipType.LIMITLESS_WILDCARD];
  } else {
    allowedChips = configuredAllowed?.length ? configuredAllowed : [...STANDARD_CHIPS];
  }

  allowedChips = unique(allowedChips);

  const mysteryEffects = unique(
    configuredMysteryEffects?.length ? configuredMysteryEffects : DEFAULT_MYSTERY_CHIP_EFFECTS
  );
  if (allowedChips.includes(ChipType.MYSTERY_CHIP) && mysteryEffects.length === 0) {
    throw new LeagueChipConfigError("Mystery chip requires at least one possible effect");
  }
  if (preset === ChipPreset.LIMITLESS && !allowedChips.includes(ChipType.LIMITLESS_WILDCARD)) {
    throw new LeagueChipConfigError(
      "The LIMITLESS preset must allow LIMITLESS_WILDCARD"
    );
  }

  return {
    version: 1,
    preset,
    allowedChips,
    mysteryEffects,
    limitlessBudget,
  };
}

export function serializeLeagueChipConfig(config: LeagueChipConfig) {
  return {
    version: config.version,
    allowedChips: config.allowedChips,
    mysteryEffects: config.mysteryEffects,
    limitlessBudget: config.limitlessBudget,
  };
}

export function resolveLeagueChipPolicy(league: LeagueChipPolicySource): LeagueChipConfig {
  return resolveLeagueChipConfig({
    isPrivate: league.isPrivate,
    preset: league.chipPreset ?? ChipPreset.STANDARD,
    config: league.chipConfig,
  });
}

export function assertChipPlayable(policy: LeagueChipConfig, chipType: ChipType): void {
  if (!policy.allowedChips.includes(chipType)) {
    throw new LeagueChipConfigError(
      `${chipType} is not available in this league (${policy.preset} preset)`
    );
  }
}

/**
 * Reveals a Mystery Chip effect deterministically from the league/activation
 * seed, so retries and deployments cannot change an already revealed chip.
 */
export function resolveMysteryChipEffect(
  policy: LeagueChipConfig,
  seed: string
): ChipType {
  if (policy.mysteryEffects.length === 0) {
    throw new LeagueChipConfigError("Mystery chip has no configured effects");
  }
  const digest = createHash("sha256").update(seed).digest();
  const index = digest.readUInt32BE(0) % policy.mysteryEffects.length;
  return policy.mysteryEffects[index];
}

/**
 * Resolves the scoring effect of an activated chip. Mystery Chip stores its
 * revealed effect in usage metadata so every recalculation uses the same rule.
 */
export function resolveActiveChipEffect(
  chipType: ChipType | null | undefined,
  metadata?: unknown
): ChipType | null {
  if (!chipType) return null;
  if (chipType !== ChipType.MYSTERY_CHIP) return chipType;

  const raw =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).mysteryEffect
      : undefined;
  if (typeof raw === "string") {
    const effect = raw.trim().toUpperCase() as ChipType;
    if (
      effect !== ChipType.MYSTERY_CHIP &&
      Object.values(ChipType).includes(effect)
    ) {
      return effect;
    }
  }
  return ChipType.TRIPLE_CAPTAIN;
}
