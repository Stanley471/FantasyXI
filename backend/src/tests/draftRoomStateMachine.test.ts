import { describe, it } from "node:test";
import assert from "node:assert";
import { DraftRoom, DraftRoomError } from "../services/draft/draftRoomStateMachine.js";

const pool = Array.from({ length: 8 }, (_, i) => ({
  id: i + 1,
  displayName: `P${i + 1}`,
  position: "MID" as const,
  price: 5,
  totalPoints: 100 - i,
}));
const room = () =>
  new DraftRoom({ leagueId: "l", participants: ["a", "b"], availablePlayers: pool, rounds: 2, timePerPickSec: 10 });
const expire = async (r: DraftRoom) => {
  for (let i = 0; i < 10; i++) await r.tick();
};

describe("DraftRoom state machine", () => {
  it("runs a snake draft to completion, preferring the queue on timeout", async () => {
    const r = room();
    r.start();
    await r.pick("a", 1);
    r.setQueue("b", [1, 5]); // 1 is taken, so 5 is used
    await expire(r);
    await expire(r); // b again (snake), no queue left: best available
    await r.pick("a", 3);
    assert.equal(r.status, "COMPLETED");
    assert.deepEqual(r.snapshot("a").picks.map((p) => p.playerId), [1, 5, 2, 3]);
  });

  it("rejects illegal transitions, turns and input", async () => {
    const r = room();
    await assert.rejects(r.pick("a", 1), DraftRoomError);
    assert.throws(() => r.resume(), DraftRoomError);
    r.start();
    await assert.rejects(r.pick("b", 1), /turn/);
    assert.throws(() => r.setQueue("zz", []), DraftRoomError);
    assert.throws(() => r.setQueue("a", "1"), DraftRoomError);
    r.pause();
    await assert.rejects(r.pick("a", 1), DraftRoomError);
    r.cancel();
    assert.throws(() => r.start(), DraftRoomError);
    assert.throws(
      () => new DraftRoom({ leagueId: "l", participants: ["a"], availablePlayers: pool }),
      DraftRoomError
    );
  });

  it("does not let two concurrent picks share one turn", async () => {
    const r = room();
    r.start();
    const results = await Promise.allSettled([r.pick("a", 1), r.pick("a", 2)]);
    assert.deepEqual(results.map((x) => x.status), ["fulfilled", "rejected"]);
  });
});
