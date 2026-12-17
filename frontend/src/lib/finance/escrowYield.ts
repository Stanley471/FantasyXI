export const MAX_PLATFORM_FEE_BPS = 500;
export const MAX_YIELD_TERM_DAYS = 3650;
export const MAX_YIELD_RATE_PERCENT = 1000;
export const MAX_YIELD_PRINCIPAL_USDC = 1_000_000_000_000;

export type CompoundingFrequency =
  | "daily"
  | "weekly"
  | "monthly"
  | "quarterly"
  | "yearly"
  | "continuous";

export interface CompoundingOption {
  value: CompoundingFrequency;
  label: string;
  periodsPerYear: number | null;
}

export const COMPOUNDING_OPTIONS: CompoundingOption[] = [
  { value: "daily", label: "Daily", periodsPerYear: 365 },
  { value: "weekly", label: "Weekly", periodsPerYear: 52 },
  { value: "monthly", label: "Monthly", periodsPerYear: 12 },
  { value: "quarterly", label: "Quarterly", periodsPerYear: 4 },
  { value: "yearly", label: "Yearly", periodsPerYear: 1 },
  { value: "continuous", label: "Continuous", periodsPerYear: null },
];

export interface EscrowYieldInput {
  principalUsdc: number;
  annualRatePercent: number;
  termDays: number;
  elapsedDays: number;
  compounding: CompoundingFrequency;
  platformFeeBps: number;
}

export type EscrowYieldField = keyof EscrowYieldInput;

export interface EscrowYieldValidation {
  valid: boolean;
  errors: Partial<Record<EscrowYieldField, string>>;
}

export interface EscrowYieldMilestone {
  label: string;
  days: number;
  grossYieldUsdc: number;
  platformFeeUsdc: number;
  netYieldUsdc: number;
  totalValueUsdc: number;
}

export interface EscrowYieldProjection {
  input: EscrowYieldInput;
  periodsPerYear: number | null;
  feeRate: number;
  elapsedFraction: number;
  effectiveApyPercent: number;
  netApyPercent: number;
  grossAccruedYieldUsdc: number;
  platformFeeAccruedUsdc: number;
  netAccruedYieldUsdc: number;
  accruedTotalValueUsdc: number;
  projectedGrossYieldUsdc: number;
  projectedPlatformFeeUsdc: number;
  projectedNetYieldUsdc: number;
  projectedTotalValueUsdc: number;
  dailyGrossAccrualUsdc: number;
  dailyNetAccrualUsdc: number;
  remainingNetYieldUsdc: number;
  milestones: EscrowYieldMilestone[];
}

export class EscrowYieldInputError extends Error {
  readonly field: EscrowYieldField;

  constructor(field: EscrowYieldField, message: string) {
    super(message);
    this.name = "EscrowYieldInputError";
    this.field = field;
  }
}

export function compoundingOption(frequency: CompoundingFrequency): CompoundingOption {
  return (
    COMPOUNDING_OPTIONS.find((option) => option.value === frequency) ??
    COMPOUNDING_OPTIONS[0]
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function validateEscrowYieldInput(input: EscrowYieldInput): EscrowYieldValidation {
  const errors: Partial<Record<EscrowYieldField, string>> = {};

  if (!isFiniteNumber(input.principalUsdc) || input.principalUsdc <= 0) {
    errors.principalUsdc = "Principal must be greater than 0 USDC.";
  } else if (input.principalUsdc > MAX_YIELD_PRINCIPAL_USDC) {
    errors.principalUsdc = `Principal cannot exceed ${MAX_YIELD_PRINCIPAL_USDC.toLocaleString()} USDC.`;
  }

  if (!isFiniteNumber(input.annualRatePercent) || input.annualRatePercent < 0) {
    errors.annualRatePercent = "Annual rate cannot be negative.";
  } else if (input.annualRatePercent > MAX_YIELD_RATE_PERCENT) {
    errors.annualRatePercent = `Annual rate cannot exceed ${MAX_YIELD_RATE_PERCENT}%.`;
  }

  if (!isFiniteNumber(input.termDays) || input.termDays < 1) {
    errors.termDays = "Escrow term must be at least 1 day.";
  } else if (input.termDays > MAX_YIELD_TERM_DAYS) {
    errors.termDays = `Escrow term cannot exceed ${MAX_YIELD_TERM_DAYS} days.`;
  }

  if (!isFiniteNumber(input.elapsedDays) || input.elapsedDays < 0) {
    errors.elapsedDays = "Elapsed time cannot be negative.";
  } else if (
    isFiniteNumber(input.termDays) &&
    input.elapsedDays > input.termDays
  ) {
    errors.elapsedDays = "Elapsed time cannot exceed the escrow term.";
  }

  if (
    !["daily", "weekly", "monthly", "quarterly", "yearly", "continuous"].includes(
      input.compounding
    )
  ) {
    errors.compounding = "Choose a supported compounding frequency.";
  }

  if (!isFiniteNumber(input.platformFeeBps) || input.platformFeeBps < 0) {
    errors.platformFeeBps = "Platform fee cannot be negative.";
  } else if (input.platformFeeBps > MAX_PLATFORM_FEE_BPS) {
    errors.platformFeeBps = `Platform fee is hard-capped at ${MAX_PLATFORM_FEE_BPS} bps (5%).`;
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

function assertValid(input: EscrowYieldInput): void {
  const validation = validateEscrowYieldInput(input);
  if (validation.valid) return;
  const [field, message] = Object.entries(validation.errors)[0] as [
    EscrowYieldField,
    string,
  ];
  throw new EscrowYieldInputError(field, message);
}

export function roundUsdc(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

function effectiveAnnualRate(
  nominalRate: number,
  frequency: CompoundingFrequency
): number {
  if (nominalRate <= 0) return 0;
  const periods = compoundingOption(frequency).periodsPerYear;
  if (periods === null) {
    return Math.exp(nominalRate) - 1;
  }
  return Math.pow(1 + nominalRate / periods, periods) - 1;
}

function grossYieldForDays(
  principal: number,
  nominalRate: number,
  days: number,
  frequency: CompoundingFrequency
): number {
  if (principal <= 0 || nominalRate <= 0 || days <= 0) return 0;
  const periods = compoundingOption(frequency).periodsPerYear;
  const years = days / 365;
  if (periods === null) {
    return principal * (Math.exp(nominalRate * years) - 1);
  }
  return principal * (Math.pow(1 + nominalRate / periods, years * periods) - 1);
}

function buildMilestone(
  label: string,
  days: number,
  input: EscrowYieldInput,
  nominalRate: number,
  feeRate: number
): EscrowYieldMilestone {
  const gross = grossYieldForDays(
    input.principalUsdc,
    nominalRate,
    days,
    input.compounding
  );
  const fee = gross * feeRate;
  const net = gross - fee;
  return {
    label,
    days: Math.round(days * 100) / 100,
    grossYieldUsdc: roundUsdc(gross),
    platformFeeUsdc: roundUsdc(fee),
    netYieldUsdc: roundUsdc(net),
    totalValueUsdc: roundUsdc(input.principalUsdc + net),
  };
}

export function calculateEscrowYield(input: EscrowYieldInput): EscrowYieldProjection {
  assertValid(input);
  const nominalRate = input.annualRatePercent / 100;
  const feeRate = input.platformFeeBps / 10_000;
  const option = compoundingOption(input.compounding);
  const effectiveApy = effectiveAnnualRate(nominalRate, input.compounding);
  const grossAccrued = grossYieldForDays(
    input.principalUsdc,
    nominalRate,
    input.elapsedDays,
    input.compounding
  );
  const grossProjected = grossYieldForDays(
    input.principalUsdc,
    nominalRate,
    input.termDays,
    input.compounding
  );
  const oneDayGross = grossYieldForDays(
    input.principalUsdc,
    nominalRate,
    1,
    input.compounding
  );

  const platformFeeAccrued = grossAccrued * feeRate;
  const netAccrued = grossAccrued - platformFeeAccrued;
  const projectedFee = grossProjected * feeRate;
  const projectedNet = grossProjected - projectedFee;

  const milestoneFractions = [0, 0.25, 0.5, 0.75, 1];
  const milestones = milestoneFractions.map((fraction) => {
    const days = input.termDays * fraction;
    const label =
      fraction === 0
        ? "Start"
        : fraction === 1
          ? "Full term"
          : `${Math.round(fraction * 100)}% of term`;
    return buildMilestone(label, days, input, nominalRate, feeRate);
  });

  return {
    input,
    periodsPerYear: option.periodsPerYear,
    feeRate,
    elapsedFraction: input.elapsedDays / input.termDays,
    effectiveApyPercent: roundPercent(effectiveApy * 100),
    netApyPercent: roundPercent(effectiveApy * (1 - feeRate) * 100),
    grossAccruedYieldUsdc: roundUsdc(grossAccrued),
    platformFeeAccruedUsdc: roundUsdc(platformFeeAccrued),
    netAccruedYieldUsdc: roundUsdc(netAccrued),
    accruedTotalValueUsdc: roundUsdc(input.principalUsdc + netAccrued),
    projectedGrossYieldUsdc: roundUsdc(grossProjected),
    projectedPlatformFeeUsdc: roundUsdc(projectedFee),
    projectedNetYieldUsdc: roundUsdc(projectedNet),
    projectedTotalValueUsdc: roundUsdc(input.principalUsdc + projectedNet),
    dailyGrossAccrualUsdc: roundUsdc(oneDayGross),
    dailyNetAccrualUsdc: roundUsdc(oneDayGross * (1 - feeRate)),
    remainingNetYieldUsdc: roundUsdc(Math.max(0, projectedNet - netAccrued)),
    milestones,
  };
}

export function formatUsdc(value: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

export function formatPercent(value: number): string {
  return `${(Number.isFinite(value) ? value : 0).toFixed(2)}%`;
}

export function formatDurationDays(days: number): string {
  if (!Number.isFinite(days)) return "0 days";
  if (days < 1) {
    return `${Math.round(days * 24)} hours`;
  }
  if (days === 1) return "1 day";
  return `${days.toFixed(days % 1 === 0 ? 0 : 1)} days`;
}

export function normalizeEscrowYieldInput(
  input: EscrowYieldInput
): EscrowYieldInput {
  const termDays = Math.min(
    MAX_YIELD_TERM_DAYS,
    Math.max(1, Math.round(isFiniteNumber(input.termDays) ? input.termDays : 30))
  );
  return {
    principalUsdc: Math.min(
      MAX_YIELD_PRINCIPAL_USDC,
      Math.max(0, isFiniteNumber(input.principalUsdc) ? input.principalUsdc : 0)
    ),
    annualRatePercent: Math.min(
      MAX_YIELD_RATE_PERCENT,
      Math.max(0, isFiniteNumber(input.annualRatePercent) ? input.annualRatePercent : 0)
    ),
    termDays,
    elapsedDays: Math.min(
      termDays,
      Math.max(0, isFiniteNumber(input.elapsedDays) ? input.elapsedDays : 0)
    ),
    compounding: compoundingOption(input.compounding).value,
    platformFeeBps: Math.min(
      MAX_PLATFORM_FEE_BPS,
      Math.max(0, isFiniteNumber(input.platformFeeBps) ? input.platformFeeBps : 0)
    ),
  };
}
