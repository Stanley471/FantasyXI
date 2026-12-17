import { describe, it } from "node:test";
import assert from "node:assert";
import { badgesFrom, trophiesFrom } from "../lib/trophies";

const f = (season: string, rank: number, participants = 10) =>
  ({ leagueId: `${season}-${rank}-${participants}`, leagueName: "L", season, rank, participants, points: 1 });

describe("trophy cabinet", () => {
  it("awards medals for podiums, best first", () => {
    const t = trophiesFrom([f("a", 3), f("b", 1), f("c", 4)]);
    assert.deepEqual(t.map((x) => x.medal), ["gold", "bronze"]);
  });

  it("ignores podiums in tiny leagues", () => {
    assert.equal(trophiesFrom([f("a", 1, 3)]).length, 0);
  });

  it("earns badges from titles, podiums and seasons", () => {
    assert.deepEqual(badgesFrom([]).map((b) => b.id), []);
    const ids = badgesFrom([f("a", 1), f("b", 1), f("c", 1)]).map((b) => b.id);
    assert.deepEqual(ids, ["first-title", "dynasty", "veteran"]);
  });
});
