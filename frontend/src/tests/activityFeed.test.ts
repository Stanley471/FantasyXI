import { describe, it } from "node:test";
import assert from "node:assert";
import { Activity, describeActivity, mergeActivity } from "../lib/activityFeed";

const item = (id: string, at: string, extra: Partial<Activity> = {}) => ({ id, at, type: "transfer", ...extra }) as Activity;

describe("activity feed", () => {
  it("merges refreshes without duplicates, newest first", () => {
    const merged = mergeActivity([item("a", "1")], [item("b", "2"), item("a", "1")]);
    assert.deepEqual(merged.map((a) => a.id), ["b", "a"]);
  });

  it("describes transfers and chips", () => {
    assert.equal(describeActivity(item("a", "1", { playerIn: "Saka", playerOut: "Son", pointsCost: 4 })), "brought in Saka for Son (-4 pts)");
    assert.equal(describeActivity(item("c", "1", { type: "chip", chip: "TRIPLE_CAPTAIN" })), "played triple captain");
  });
});
