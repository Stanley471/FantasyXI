import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateFplSeeds } from "../scripts/validateFplSeeds.js";

function makeBootstrap(
  overrides: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  return {
    elements: [
      { id: 1, element_type: 1, now_cost: 500, team: 1 },
      { id: 2, element_type: 2, now_cost: 600, team: 1 },
      { id: 3, element_type: 3, now_cost: 700, team: 2 },
      { id: 4, element_type: 4, now_cost: 800, team: 2 },
    ],
    element_types: [
      { slot: 1, singular_name_short: "GKP" },
      { slot: 2, singular_name_short: "DEF" },
      { slot: 3, singular_name_short: "MID" },
      { slot: 4, singular_name_short: "FWD" },
    ],
    teams: [
      { id: 1, name: "Arsenal" },
      { id: 2, name: "Chelsea" },
    ],
    ...overrides,
  };
}

function makeFixtures(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    fixtures: [
      { fixture: 100, team_h: 1, team_a: 2, gameweek: 1, finished: false },
      { fixture: 101, team_h: 2, team_a: 1, gameweek: 1, finished: true },
    ],
    ...overrides,
  };
}

describe("FPL Seed Integrity Validator (Issue #649)", () => {
  describe("validateFplSeeds happy path", () => {
    it("accepts a valid bootstrap and fixtures payload", () => {
      const result = validateFplSeeds(
        makeBootstrap() as never,
        makeFixtures() as never
      );
      assert.equal(result.valid, true);
      assert.equal(result.errors.length, 0);
      assert.equal(result.stats.players, 4);
      assert.equal(result.stats.teams, 2);
      assert.equal(result.stats.fixtures, 2);
    });

    it("rejects an empty bootstrap as missing all element types", () => {
      const result = validateFplSeeds(
        { elements: [], element_types: [], teams: [] } as never,
        { fixtures: [] } as never
      );
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("missing element type slot")));
    });
  });

  describe("validateFplSeeds error handling", () => {
    it("rejects missing element type slots", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.element_types as unknown[]).splice(1, 1); // remove DEF
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("missing element type slot 2")));
    });

    it("rejects duplicate player ids", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.elements as unknown[]).push({ id: 1, element_type: 1, now_cost: 500, team: 1 });
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("duplicate player id 1")));
    });

    it("rejects invalid element_type", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.elements as Record<string, unknown>[])[0].element_type = 99;
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("unknown element_type 99")));
    });

    it("rejects invalid now_cost", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.elements as Record<string, unknown>[])[0].now_cost = -5;
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("invalid now_cost")));
    });

    it("rejects player referencing unknown team", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.elements as Record<string, unknown>[])[0].team = 999;
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("references unknown team 999")));
    });

    it("rejects duplicate team ids", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.teams as unknown[]).push({ id: 1, name: "Duplicate" });
      const result = validateFplSeeds(bootstrap as never, makeFixtures() as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("duplicate team id 1")));
    });

    it("rejects duplicate fixture ids", () => {
      const fixtures = makeFixtures();
      (fixtures.fixtures as unknown[]).push({ fixture: 100, team_h: 1, team_a: 2, gameweek: 1 });
      const result = validateFplSeeds(makeBootstrap() as never, fixtures as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("duplicate fixture id 100")));
    });

    it("rejects fixture with identical home/away team", () => {
      const fixtures = makeFixtures();
      (fixtures.fixtures as Record<string, unknown>[])[0].team_a = 1;
      const result = validateFplSeeds(makeBootstrap() as never, fixtures as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("identical home/away team")));
    });

    it("rejects fixture with invalid team ids", () => {
      const fixtures = makeFixtures();
      (fixtures.fixtures as Record<string, unknown>[])[0].team_h = 0;
      const result = validateFplSeeds(makeBootstrap() as never, fixtures as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("invalid team_h/team_a")));
    });

    it("warns (but stays valid) on missing gameweek", () => {
      const fixtures = makeFixtures();
      delete (fixtures.fixtures as Record<string, unknown>[])[0].gameweek;
      const result = validateFplSeeds(makeBootstrap() as never, fixtures as never);
      assert.equal(result.valid, true);
      assert.ok(result.warnings.some((w) => w.includes("missing/invalid gameweek")));
    });

    it("warns on non-boolean finished flag", () => {
      const fixtures = makeFixtures();
      (fixtures.fixtures as Record<string, unknown>[])[0].finished = "yes";
      const result = validateFplSeeds(makeBootstrap() as never, fixtures as never);
      assert.equal(result.valid, true);
      assert.ok(result.warnings.some((w) => w.includes("'finished' is not a boolean")));
    });

    it("detects errors across both payloads and reports all", () => {
      const bootstrap = makeBootstrap();
      (bootstrap.elements as Record<string, unknown>[])[0].now_cost = -1;
      const fixtures = makeFixtures();
      (fixtures.fixtures as Record<string, unknown>[])[0].team_a = 1;
      const result = validateFplSeeds(bootstrap as never, fixtures as never);
      assert.equal(result.valid, false);
      assert.ok(result.errors.length >= 2);
    });
  });
});