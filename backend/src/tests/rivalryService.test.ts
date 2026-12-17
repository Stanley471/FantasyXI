import { describe, it } from "node:test";
import assert from "node:assert";
import { computeRivalry, getRivalry, RivalryError } from "../services/league/rivalryService.js";

const scores = (...pts: number[]) => new Map(pts.map((p, i) => [i + 1, p]));

describe("computeRivalry", () => {
  it("counts a gameweek once across leagues and ignores unmatched weeks", () => {
    const league = (id: string) => ({
      leagueId: id,
      leagueName: id,
      mine: scores(50, 40, 60),
      theirs: scores(40, 40),
      meetings: [{ myScore: 30, theirScore: 45 }],
    });
    const r = computeRivalry([league("a"), league("b")]);
    assert.deepEqual(r.gameweeks, { wins: 1, draws: 1, losses: 0, pointsFor: 90, pointsAgainst: 80 });
    assert.equal(r.meetings.losses, 2);
    assert.equal(r.leagues.length, 2);
  });

  it("handles no shared history", () => {
    assert.equal(computeRivalry([]).sharedLeagues, 0);
  });

  it("rejects comparing a manager with themselves", async () => {
    await assert.rejects(getRivalry("u", "u"), RivalryError);
  });
});
