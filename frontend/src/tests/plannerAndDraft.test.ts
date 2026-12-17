import { describe, it } from "node:test";
import assert from "node:assert";
import { opponentsFor, squadAt, transferError, upcomingGameweeks } from "../lib/transferPlanner";
import { availablePlayers, draftSocketUrl, toggleQueue, DraftState } from "../lib/draftRoom";
import type { Fixture, Gameweek, Player } from "../types";

const player = (id: number, teamId = id, price = 5, position = "MID") => ({ id, teamId, price, position }) as Player;

describe("transfer planner", () => {
  it("takes the next five unfinished gameweeks", () => {
    const gws = Array.from({ length: 8 }, (_, i) => ({ id: i, fplId: i, isFinished: i < 2 }) as Gameweek);
    assert.deepEqual(upcomingGameweeks(gws).map((g) => g.id), [2, 3, 4, 5, 6]);
  });

  it("handles blank and double gameweeks", () => {
    const fixture = { homeTeamId: 1, awayTeamId: 2, awayTeam: { shortName: "BBB", strength: 5 } } as Fixture;
    assert.deepEqual(opponentsFor(9, [fixture]), []);
    assert.equal(opponentsFor(1, [fixture, fixture]).length, 2);
    assert.equal(opponentsFor(1, [fixture])[0].difficulty, 5);
  });

  it("applies transfers from their gameweek onwards", () => {
    const moves = [{ gameweekId: 11, out: 1, in: player(2) }];
    assert.equal(squadAt([player(1)], moves, [10, 11, 12], 10)[0].id, 1);
    assert.equal(squadAt([player(1)], moves, [10, 11, 12], 12)[0].id, 2);
  });

  it("rejects illegal transfers", () => {
    const squad = [player(1), player(2, 7), player(3, 7), player(4, 7)];
    assert.match(transferError(squad, squad[0], player(9, 7), 0)!, /3 players/);
    assert.match(transferError(squad, squad[0], player(9, 9, 6), 0)!, /money/);
    assert.match(transferError(squad, squad[0], player(9, 9, 5, "DEF"), 0)!, /position/);
    assert.equal(transferError(squad, squad[0], player(9), 0), null);
  });
});

describe("draft room helpers", () => {
  it("hides drafted players and toggles the queue", () => {
    const state = {
      picks: [{ playerId: 1 }],
      players: [{ id: 1, displayName: "Saka" }, { id: 2, displayName: "Salah" }],
    } as DraftState;
    assert.deepEqual(availablePlayers(state, "sa").map((p) => p.id), [2]);
    assert.deepEqual(toggleQueue([1, 2], 1), [2]);
    assert.equal(draftSocketUrl("https://x.io", "a b"), "wss://x.io/api/v1/leagues/a%20b/draft/ws");
  });
});
