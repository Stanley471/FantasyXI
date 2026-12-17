import { describe, it } from "node:test";
import assert from "node:assert";
import { applyWeeklyPot } from "../services/financial/weeklyPot.js";
import { PrizeService } from "../services/league/prizeService.js";
import { validateSettings } from "../services/league/leagueSettingsService.js";

const members = ["a", "b"].map((id) => ({ userId: id, squadId: id }));
const overall = [{ rank: 1, userId: "a", username: "a", stellarAddress: "x", squadName: "s", totalPoints: 9, prizeAmount: 333.33 }];
const score = (squadId: string, gameweekId: number, points: number) => ({ squadId, gameweekId, points, transferCost: 0 });

describe("weekly side-pot", () => {
  it("pays weekly winners, splits ties and stays encodable", () => {
    const result = applyWeeklyPot(333.33, 2000, overall, members, [
      score("a", 1, 10), score("b", 1, 20), score("a", 2, 5), score("b", 2, 5),
    ]);
    const amounts = result.map((w) => w.prizeAmount);
    assert.equal(Math.round(amounts.reduce((x, y) => x + y, 0) * 100), 33333);
    assert.ok(result.find((w) => w.userId === "b")!.prizeAmount > 0);
    assert.doesNotThrow(() => PrizeService.encodeSorobanPayoutAmounts(amounts, 333.33));
  });

  it("leaves the plan alone without scores", () => {
    assert.deepEqual(applyWeeklyPot(333.33, 2000, overall, members, []), overall);
  });
});

describe("commissioner settings", () => {
  const league = { status: "UPCOMING", currentMembers: 4, motwPotBps: 0 };

  it("accepts valid changes", () => {
    assert.deepEqual(validateSettings({ name: " Mates ", motwPotBps: 1000 }, league, false), { name: "Mates", motwPotBps: 1000 });
  });

  it("rejects unsafe changes", () => {
    assert.throws(() => validateSettings({ maxMembers: 3 }, league, false), /between 4/);
    assert.throws(() => validateSettings({ motwPotBps: 9000 }, league, false), /0-50%/);
    assert.throws(() => validateSettings({ motwPotBps: 100 }, league, true), /locked/);
    assert.throws(() => validateSettings({}, { ...league, status: "COMPLETED" }, false), /no longer/);
  });
});
