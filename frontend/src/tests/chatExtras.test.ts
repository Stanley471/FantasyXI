import { describe, it } from "node:test";
import assert from "node:assert";
import { applyUpdate, splitMentions, updatePinned } from "../lib/chat";
import type { ChatEntry } from "../types";

const msg = (id: string, extra: Partial<ChatEntry> = {}) => ({ id, body: id, ...extra }) as ChatEntry;

describe("chat extras", () => {
  it("updates loaded messages only", () => {
    assert.equal(applyUpdate([msg("a")], msg("old", { updated: true })).length, 1);
    assert.equal(applyUpdate([msg("a")], msg("a", { body: "b" }))[0].body, "b");
  });

  it("adds and removes pins", () => {
    const pinned = updatePinned<ChatEntry>([], msg("a", { pinnedAt: "now" }));
    assert.equal(pinned.length, 1);
    assert.equal(updatePinned(pinned, msg("a")).length, 0);
  });

  it("highlights only confirmed mentions", () => {
    assert.deepEqual(splitMentions("hi @Sam and @nobody", ["sam"]).filter((p) => p.mention).map((p) => p.text), ["@Sam"]);
  });
});
