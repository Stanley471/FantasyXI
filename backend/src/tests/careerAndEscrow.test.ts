import { describe, it } from "node:test";
import assert from "node:assert";
import { buildCareer, CareerError, getManagerCareer } from "../services/league/careerService.js";
import { summariseEscrow } from "../services/league/commissionerEscrowService.js";

const finish = (season: string, rank: number, points = 100) =>
  ({ leagueId: `${season}${rank}`, leagueName: "L", season, rank, participants: 10, points, entryFee: 5 });

describe("career aggregation", () => {
  it("summarises titles, podiums and seasons", () => {
    const c = buildCareer([finish("2024/25", 1), finish("2024/25", 5), finish("2025/26", 3)]);
    assert.deepEqual(c.totals, { leagues: 3, titles: 1, podiums: 2, bestRank: 1, averageRank: 3, points: 300 });
    assert.deepEqual(c.seasons.map((s) => [s.season, s.leagues, s.bestRank]), [["2025/26", 1, 3], ["2024/25", 2, 1]]);
  });

  it("handles a manager with no finished leagues", () => {
    const c = buildCareer([]);
    assert.equal(c.totals.bestRank, null);
    assert.deepEqual(c.seasons, []);
  });

  it("treats a missing manager as not found", async () => {
    (await import("../config/db.js")).prisma.user.findUnique = (async () => null) as any;
    await assert.rejects(getManagerCareer("x"), CareerError);
  });
});

describe("escrow summary", () => {
  it("reports shortfall and blocks settlement during a dispute", () => {
    const s = summariseEscrow({ status: "ACTIVE", entryFee: 10 }, 4, 3000, 1);
    assert.deepEqual([s.expected, s.confirmed, s.shortfall, s.settlementBlocked], [40, 30, 10, true]);
    assert.equal(summariseEscrow({ status: "ACTIVE", entryFee: 10 }, 1, 2000, 0).shortfall, 0);
  });
});
