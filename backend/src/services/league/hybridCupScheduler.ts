export const HYBRID_CUP_MIN_PARTICIPANTS = 4;
export const HYBRID_CUP_MAX_KNOCKOUT_SIZE = 64;
export const HYBRID_CUP_MAX_GROUPS = 26;

export class HybridCupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HybridCupValidationError";
  }
}

export interface HybridCupConfig {
  groupCount: number;
  qualifiersPerGroup: number;
  legs?: number;
}

export interface HybridCupGroup {
  label: string;
  participants: string[];
}

export interface HybridCupGroupMatch {
  group: string;
  slot: number;
  home: string;
  away: string | null;
}

export interface HybridCupGroupRound {
  round: number;
  matches: HybridCupGroupMatch[];
}

export interface HybridCupKnockoutMatchPreview {
  slot: number;
  home: string;
  away: string;
}

export interface HybridCupKnockoutRoundPreview {
  round: number;
  name: string;
  matches: HybridCupKnockoutMatchPreview[];
}

export interface HybridCupSchedule {
  participants: string[];
  groupCount: number;
  qualifiersPerGroup: number;
  legs: number;
  groups: HybridCupGroup[];
  groupRounds: number;
  groupStage: HybridCupGroupRound[];
  knockoutSize: number;
  knockoutRounds: number;
  knockoutBracket: HybridCupKnockoutRoundPreview[];
}

export interface HybridCupGroupStanding {
  memberId: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsDifference: number;
  points: number;
  rank: number;
}

export interface HybridCupGroupFixture {
  homeMemberId: string;
  awayMemberId: string | null;
  homeScore?: number | null;
  awayScore?: number | null;
  isFinished?: boolean;
}

export interface HybridCupFirstRoundPairing {
  slot: number;
  home: string;
  away: string;
  homeSeed: number;
  awaySeed: number;
}

function groupLabel(index: number): string {
  if (index < 0 || index >= HYBRID_CUP_MAX_GROUPS) {
    throw new HybridCupValidationError(
      `Hybrid cups support between 2 and ${HYBRID_CUP_MAX_GROUPS} groups`
    );
  }
  return String.fromCharCode(65 + index);
}

function isValidKnockoutSize(size: number): boolean {
  return (
    Number.isInteger(size) &&
    size >= 2 &&
    size <= HYBRID_CUP_MAX_KNOCKOUT_SIZE &&
    (size & (size - 1)) === 0
  );
}

export function hybridStandardSeedOrder(size: number): number[] {
  if (!isValidKnockoutSize(size)) {
    throw new HybridCupValidationError(
      `Knockout size must be a power of two between 2 and ${HYBRID_CUP_MAX_KNOCKOUT_SIZE}`
    );
  }
  let order = [1, 2];
  while (order.length < size) {
    const total = order.length * 2 + 1;
    order = order.flatMap((seed) => [seed, total - seed]);
  }
  return order;
}

export function hybridKnockoutRoundName(round: number, totalRounds: number): string {
  const remaining = totalRounds - round;
  if (remaining === 0) return "Final";
  if (remaining === 1) return "Semi-final";
  if (remaining === 2) return "Quarter-final";
  return `Round of ${2 ** (remaining + 1)}`;
}

/** Circle-method round robin for one group. Rounds are in play order. */
export function generateGroupRoundRobin(
  participants: string[],
  legs = 1
): Array<Array<{ home: string; away: string | null }>> {
  if (new Set(participants).size !== participants.length) {
    throw new HybridCupValidationError("Participants must be unique");
  }
  if (participants.length < 2) return [];
  if (!Number.isInteger(legs) || legs < 1) {
    throw new HybridCupValidationError("legs must be a positive integer");
  }

  const slots: Array<string | null> = [...participants];
  if (slots.length % 2 === 1) slots.push(null);
  const size = slots.length;
  const firstLeg: Array<Array<{ home: string; away: string | null }>> = [];
  let rotation = [...slots];

  for (let roundIndex = 0; roundIndex < size - 1; roundIndex++) {
    const round: Array<{ home: string; away: string | null }> = [];
    for (let index = 0; index < size / 2; index++) {
      let home = rotation[index];
      let away = rotation[size - 1 - index];
      if (index === 0 && roundIndex % 2 === 1) [home, away] = [away, home];
      if (home === null) [home, away] = [away, home];
      round.push({ home: home as string, away });
    }
    firstLeg.push(round);
    rotation = [rotation[0], rotation[size - 1], ...rotation.slice(1, size - 1)];
  }

  const rounds: Array<Array<{ home: string; away: string | null }>> = [];
  for (let leg = 0; leg < legs; leg++) {
    for (const round of firstLeg) {
      rounds.push(
        leg % 2 === 0
          ? round
          : round.map((match) =>
              match.away === null
                ? match
                : { home: match.away, away: match.home }
            )
      );
    }
  }
  return rounds;
}

function seedGroups(participants: string[], groupCount: number): HybridCupGroup[] {
  const groups: HybridCupGroup[] = Array.from({ length: groupCount }, (_, index) => ({
    label: groupLabel(index),
    participants: [],
  }));
  participants.forEach((participant, index) => {
    const row = Math.floor(index / groupCount);
    const position = index % groupCount;
    const groupIndex = row % 2 === 0 ? position : groupCount - 1 - position;
    groups[groupIndex].participants.push(participant);
  });
  return groups;
}

export function buildHybridCupSchedule(
  participants: string[],
  config: HybridCupConfig
): HybridCupSchedule {
  if (participants.length < HYBRID_CUP_MIN_PARTICIPANTS) {
    throw new HybridCupValidationError(
      `A hybrid cup needs at least ${HYBRID_CUP_MIN_PARTICIPANTS} participants`
    );
  }
  if (
    participants.some((participant) => typeof participant !== "string" || participant.trim().length === 0) ||
    new Set(participants).size !== participants.length
  ) {
    throw new HybridCupValidationError("Participants must have unique, non-empty IDs");
  }

  const { groupCount, qualifiersPerGroup } = config;
  const legs = config.legs ?? 1;
  if (!Number.isInteger(groupCount) || groupCount < 2 || groupCount > HYBRID_CUP_MAX_GROUPS) {
    throw new HybridCupValidationError(
      `groupCount must be an integer between 2 and ${HYBRID_CUP_MAX_GROUPS}`
    );
  }
  if (participants.length < groupCount * 2) {
    throw new HybridCupValidationError("Each group must contain at least 2 participants");
  }
  if (!Number.isInteger(legs) || legs < 1 || legs > 2) {
    throw new HybridCupValidationError("legs must be 1 or 2");
  }

  const groups = seedGroups(participants, groupCount);
  const minGroupSize = Math.min(...groups.map((group) => group.participants.length));
  if (!Number.isInteger(qualifiersPerGroup) || qualifiersPerGroup < 1) {
    throw new HybridCupValidationError("qualifiersPerGroup must be a positive integer");
  }
  if (qualifiersPerGroup > minGroupSize) {
    throw new HybridCupValidationError(
      `qualifiersPerGroup cannot exceed the smallest group size (${minGroupSize})`
    );
  }

  const knockoutSize = groupCount * qualifiersPerGroup;
  if (!isValidKnockoutSize(knockoutSize)) {
    throw new HybridCupValidationError(
      `The knockout stage must have a power-of-two size between 2 and ${HYBRID_CUP_MAX_KNOCKOUT_SIZE} qualifiers`
    );
  }

  const groupRoundsByGroup = groups.map((group) =>
    generateGroupRoundRobin(group.participants, legs)
  );
  const groupRounds = Math.max(...groupRoundsByGroup.map((rounds) => rounds.length));
  const groupStage: HybridCupGroupRound[] = [];
  for (let roundIndex = 0; roundIndex < groupRounds; roundIndex++) {
    const matches: HybridCupGroupMatch[] = [];
    groups.forEach((group, groupIndex) => {
      const groupRound = groupRoundsByGroup[groupIndex][roundIndex] ?? [];
      groupRound.forEach((match, slot) => {
        matches.push({ group: group.label, slot, home: match.home, away: match.away });
      });
    });
    groupStage.push({ round: roundIndex + 1, matches });
  }

  const qualifierLabels: string[] = [];
  for (let rank = 1; rank <= qualifiersPerGroup; rank++) {
    for (const group of groups) {
      qualifierLabels.push(`${rank}${group.label}`);
    }
  }

  const knockoutRounds = Math.log2(knockoutSize);
  const knockoutBracket: HybridCupKnockoutRoundPreview[] = [];
  const firstRoundOrder = hybridStandardSeedOrder(knockoutSize);
  for (let round = 1; round <= knockoutRounds; round++) {
    const matchCount = knockoutSize / 2 ** round;
    const matches: HybridCupKnockoutMatchPreview[] = [];
    for (let slot = 0; slot < matchCount; slot++) {
      if (round === 1) {
        const homeSeed = firstRoundOrder[slot * 2];
        const awaySeed = firstRoundOrder[slot * 2 + 1];
        matches.push({
          slot,
          home: qualifierLabels[homeSeed - 1],
          away: qualifierLabels[awaySeed - 1],
        });
      } else {
        matches.push({
          slot,
          home: `Winner R${round - 1} M${slot * 2 + 1}`,
          away: `Winner R${round - 1} M${slot * 2 + 2}`,
        });
      }
    }
    knockoutBracket.push({
      round,
      name: hybridKnockoutRoundName(round, knockoutRounds),
      matches,
    });
  }

  return {
    participants: [...participants],
    groupCount,
    qualifiersPerGroup,
    legs,
    groups,
    groupRounds,
    groupStage,
    knockoutSize,
    knockoutRounds,
    knockoutBracket,
  };
}

export function computeHybridGroupStandings(
  groupMembers: string[],
  fixtures: HybridCupGroupFixture[]
): HybridCupGroupStanding[] {
  const table = new Map<string, HybridCupGroupStanding>(
    groupMembers.map((memberId) => [
      memberId,
      {
        memberId,
        played: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        pointsFor: 0,
        pointsAgainst: 0,
        pointsDifference: 0,
        points: 0,
        rank: 0,
      },
    ])
  );

  for (const fixture of fixtures) {
    if (
      !fixture.isFinished ||
      fixture.awayMemberId === null ||
      fixture.homeScore === null ||
      fixture.homeScore === undefined ||
      fixture.awayScore === null ||
      fixture.awayScore === undefined
    ) {
      continue;
    }
    const home = table.get(fixture.homeMemberId);
    const away = table.get(fixture.awayMemberId);
    if (!home || !away) continue;

    home.played += 1;
    away.played += 1;
    home.pointsFor += fixture.homeScore;
    home.pointsAgainst += fixture.awayScore;
    away.pointsFor += fixture.awayScore;
    away.pointsAgainst += fixture.homeScore;

    if (fixture.homeScore > fixture.awayScore) {
      home.won += 1;
      home.points += 3;
      away.lost += 1;
    } else if (fixture.homeScore < fixture.awayScore) {
      away.won += 1;
      away.points += 3;
      home.lost += 1;
    } else {
      home.drawn += 1;
      away.drawn += 1;
      home.points += 1;
      away.points += 1;
    }
  }

  const standings = [...table.values()].map((standing) => ({
    ...standing,
    pointsDifference: standing.pointsFor - standing.pointsAgainst,
  }));
  standings.sort(
    (a, b) =>
      b.points - a.points ||
      b.pointsDifference - a.pointsDifference ||
      b.pointsFor - a.pointsFor ||
      b.won - a.won ||
      a.memberId.localeCompare(b.memberId)
  );
  standings.forEach((standing, index) => {
    standing.rank = index + 1;
  });
  return standings;
}

/**
 * Orders qualifiers so group winners are seeded first, then runners-up, and
 * so on. That keeps the best group finishers apart in the knockout draw.
 */
export function rankHybridCupQualifiers(
  groups: Array<{ label: string; standings: HybridCupGroupStanding[] }>,
  qualifiersPerGroup: number
): string[] {
  if (!Number.isInteger(qualifiersPerGroup) || qualifiersPerGroup < 1) {
    throw new HybridCupValidationError("qualifiersPerGroup must be a positive integer");
  }
  const sortedGroups = [...groups].sort((a, b) => a.label.localeCompare(b.label));
  for (const group of sortedGroups) {
    if (group.standings.length < qualifiersPerGroup) {
      throw new HybridCupValidationError(
        `Group ${group.label} does not have enough ranked participants`
      );
    }
  }
  const qualifiers: string[] = [];
  for (let rankIndex = 0; rankIndex < qualifiersPerGroup; rankIndex++) {
    for (const group of sortedGroups) {
      qualifiers.push(group.standings[rankIndex].memberId);
    }
  }
  return qualifiers;
}

export function buildHybridKnockoutFirstRound(
  seededQualifiers: string[]
): HybridCupFirstRoundPairing[] {
  if (!isValidKnockoutSize(seededQualifiers.length)) {
    throw new HybridCupValidationError(
      `Knockout bracket needs a power-of-two number of qualifiers between 2 and ${HYBRID_CUP_MAX_KNOCKOUT_SIZE}`
    );
  }
  if (new Set(seededQualifiers).size !== seededQualifiers.length) {
    throw new HybridCupValidationError("Knockout qualifiers must be unique");
  }
  const order = hybridStandardSeedOrder(seededQualifiers.length);
  const pairings: HybridCupFirstRoundPairing[] = [];
  for (let slot = 0; slot < seededQualifiers.length / 2; slot++) {
    const homeSeed = order[slot * 2];
    const awaySeed = order[slot * 2 + 1];
    pairings.push({
      slot,
      home: seededQualifiers[homeSeed - 1],
      away: seededQualifiers[awaySeed - 1],
      homeSeed,
      awaySeed,
    });
  }
  return pairings;
}

export function hybridCupSchedulingWindow(config: {
  groupCount: number;
  qualifiersPerGroup: number;
  legs?: number;
  maxGroupSize: number;
}): { groupRounds: number; knockoutRounds: number; totalRounds: number } {
  const groupRounds = Math.max(0, config.maxGroupSize - 1) * (config.legs ?? 1);
  const knockoutSize = config.groupCount * config.qualifiersPerGroup;
  if (!isValidKnockoutSize(knockoutSize)) {
    throw new HybridCupValidationError(
      `The knockout stage must have a power-of-two size between 2 and ${HYBRID_CUP_MAX_KNOCKOUT_SIZE} qualifiers`
    );
  }
  const knockoutRounds = Math.log2(knockoutSize);
  return { groupRounds, knockoutRounds, totalRounds: groupRounds + knockoutRounds };
}

export function hybridGroupLabelCount(index: number): string {
  return groupLabel(index);
}
