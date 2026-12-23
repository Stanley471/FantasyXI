/**
 * Automated FPL Fixture & Player Seed Integrity Validator (issue #649).
 *
 * Validates FPL bootstrap (players/teams) and fixtures payloads for structural
 * and referential integrity before they are accepted as seeds. Run standalone
 * against the live endpoint, or programmatically by passing parsed payloads.
 *
 * Guarantees:
 * - Every detected anomaly is reported with its source path and reason; the
 *   raw payload is never modified.
 * - Detection is deterministic and offline-friendly (no network when payloads
 *   are supplied), so it is safe in CI and pre-deploy checks.
 *
 * Usage:
 *   npx tsx backend/src/scripts/validateFplSeeds.ts
 *   npx tsx backend/src/scripts/validateFplSeeds.ts --bootstrap=path --fixtures=path
 */

import fs from "fs";
import path from "path";

export interface SeedValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    players: number;
    teams: number;
    fixtures: number;
    gameweeks: number;
  };
}

export interface FplBootstrapPayload {
  elements: Array<Record<string, unknown>>;
  element_types: Array<Record<string, unknown>>;
  teams: Array<Record<string, unknown>>;
}

export interface FplFixturesPayload {
  fixtures: Array<Record<string, unknown>>;
}

const KNOWN_POSITION_TYPES = new Set([1, 2, 3, 4]);

function validateBootstrap(payload: FplBootstrapPayload, result: SeedValidationResult): void {
  const players = payload.elements ?? [];
  const teams = payload.teams ?? [];
  const elementTypes = payload.element_types ?? [];

  if (!Array.isArray(payload.elements)) {
    result.errors.push("bootstrap: 'elements' must be an array");
  }
  if (!Array.isArray(payload.teams)) {
    result.errors.push("bootstrap: 'teams' must be an array");
  }

  // Required element types (GKP=1, DEF=2, MID=3, FWD=4) should be present.
  const presentTypes = new Set(elementTypes.map((t) => Number(t?.slot)));
  for (const slot of [1, 2, 3, 4]) {
    if (!presentTypes.has(slot)) {
      result.errors.push(`bootstrap: missing element type slot ${slot}`);
    }
  }

  const seenIds = new Set<number>();
  for (const [index, player] of players.entries()) {
    const id = Number(player?.id);
    if (!Number.isFinite(id) || id <= 0) {
      result.errors.push(`bootstrap: elements[${index}] has invalid id`);
      continue;
    }
    if (seenIds.has(id)) {
      result.errors.push(`bootstrap: duplicate player id ${id}`);
    }
    seenIds.add(id);

    const elementType = Number(player?.element_type);
    if (!KNOWN_POSITION_TYPES.has(elementType)) {
      result.errors.push(`bootstrap: player ${id} has unknown element_type ${elementType}`);
    }

    const price = Number(player?.now_cost);
    if (!Number.isFinite(price) || price < 0) {
      result.errors.push(`bootstrap: player ${id} has invalid now_cost ${player?.now_cost}`);
    }

    const teamId = Number(player?.team);
    if (!Number.isFinite(teamId) || teamId <= 0) {
      result.errors.push(`bootstrap: player ${id} has invalid team ${player?.team}`);
    }
  }

  const teamIds = new Set<number>();
  for (const [index, team] of teams.entries()) {
    const id = Number(team?.id);
    if (!Number.isFinite(id) || id <= 0) {
      result.errors.push(`bootstrap: teams[${index}] has invalid id`);
      continue;
    }
    if (teamIds.has(id)) {
      result.errors.push(`bootstrap: duplicate team id ${id}`);
    }
    teamIds.add(id);
    if (!team?.name) {
      result.warnings.push(`bootstrap: team ${id} has no name`);
    }
  }

  // Referential integrity: every player's team must exist.
  for (const player of players) {
    const teamId = Number(player?.team);
    if (Number.isFinite(teamId) && teamId > 0 && !teamIds.has(teamId)) {
      result.errors.push(`bootstrap: player ${player?.id} references unknown team ${teamId}`);
    }
  }

  result.stats.players = players.length;
  result.stats.teams = teams.length;
  result.stats.gameweeks = 0;
}

function validateFixtures(payload: FplFixturesPayload, result: SeedValidationResult): void {
  const fixtures = payload.fixtures ?? [];
  if (!Array.isArray(payload.fixtures)) {
    result.errors.push("fixtures: 'fixtures' must be an array");
    result.stats.fixtures = 0;
    return;
  }

  const seenFixtureKeys = new Set<string>();
  for (const [index, fixture] of fixtures.entries()) {
    const id = Number(fixture?.fixture);
    if (!Number.isFinite(id) || id <= 0) {
      result.errors.push(`fixtures: fixtures[${index}] has invalid fixture id`);
      continue;
    }

    const key = `${id}`;
    if (seenFixtureKeys.has(key)) {
      result.errors.push(`fixtures: duplicate fixture id ${id}`);
    }
    seenFixtureKeys.add(key);

    const teamHome = Number(fixture?.team_h);
    const teamAway = Number(fixture?.team_a);
    if (!Number.isFinite(teamHome) || teamHome <= 0 || !Number.isFinite(teamAway) || teamAway <= 0) {
      result.errors.push(`fixtures: fixture ${id} has invalid team_h/team_a`);
      continue;
    }
    if (teamHome === teamAway) {
      result.errors.push(`fixtures: fixture ${id} has identical home/away team ${teamHome}`);
    }

    const gw = Number(fixture?.gameweek);
    if (!Number.isFinite(gw) || gw <= 0) {
      result.warnings.push(`fixtures: fixture ${id} has missing/invalid gameweek`);
    }

    if (fixture?.finished !== undefined && typeof fixture.finished !== "boolean") {
      result.warnings.push(`fixtures: fixture ${id} 'finished' is not a boolean`);
    }
  }

  result.stats.fixtures = fixtures.length;
}

export function validateFplSeeds(
  bootstrap: FplBootstrapPayload,
  fixtures: FplFixturesPayload
): SeedValidationResult {
  const result: SeedValidationResult = {
    valid: true,
    errors: [],
    warnings: [],
    stats: { players: 0, teams: 0, fixtures: 0, gameweeks: 0 },
  };

  validateBootstrap(bootstrap, result);
  validateFixtures(fixtures, result);

  if (result.errors.length > 0) result.valid = false;
  return result;
}

async function readJsonFile(filePath: string): Promise<unknown> {
  const content = await fs.promises.readFile(filePath, "utf8");
  return JSON.parse(content);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const getFlag = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : undefined;
  };

  const bootstrapPath = getFlag("bootstrap");
  const fixturesPath = getFlag("fixtures");

  let bootstrap: FplBootstrapPayload;
  let fixtures: FplFixturesPayload;

  try {
    if (bootstrapPath) {
      bootstrap = (await readJsonFile(bootstrapPath)) as FplBootstrapPayload;
    } else {
      // Default: fetch from the public FPL endpoint.
      const res = await fetch("https://fantasy.premierleague.com/api/bootstrap-static/");
      if (!res.ok) throw new Error(`bootstrap-static HTTP ${res.status}`);
      bootstrap = (await res.json()) as FplBootstrapPayload;
    }

    if (fixturesPath) {
      fixtures = (await readJsonFile(fixturesPath)) as FplFixturesPayload;
    } else {
      const res = await fetch("https://fantasy.premierleague.com/api/fixtures/");
      if (!res.ok) throw new Error(`fixtures HTTP ${res.status}`);
      fixtures = (await res.json()) as FplFixturesPayload;
    }
  } catch (err) {
    console.error(`Failed to load FPL seeds: ${(err as Error).message}`);
    process.exit(2);
  }

  const result = validateFplSeeds(bootstrap, fixtures);

  console.log(`\nFPL Seed Integrity Validation`);
  console.log(`  Players:   ${result.stats.players}`);
  console.log(`  Teams:     ${result.stats.teams}`);
  console.log(`  Fixtures:  ${result.stats.fixtures}`);

  if (result.warnings.length > 0) {
    console.log(`\nWarnings (${result.warnings.length}):`);
    for (const w of result.warnings) console.log(`  - ${w}`);
  }

  if (result.errors.length > 0) {
    console.log(`\nErrors (${result.errors.length}):`);
    for (const e of result.errors) console.log(`  - ${e}`);
    console.log(`\nResult: INVALID`);
    process.exit(1);
  }

  console.log(`\nResult: VALID`);
}

// Only run main when executed directly (not when imported for tests).
const isDirectRun =
  typeof process !== "undefined" &&
  process.argv?.[1] &&
  /validateFplSeeds(\.ts)?$/.test(process.argv[1]);

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { validateBootstrap, validateFixtures };