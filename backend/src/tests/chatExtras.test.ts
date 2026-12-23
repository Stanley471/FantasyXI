import { describe, it } from "node:test";
import assert from "node:assert";
import { ChatService, ChatForbiddenError, ChatValidationError, extractMentions } from "../services/chat/chatService.js";

const db: any = {
  league: { findUnique: async () => ({ creatorId: "boss" }) },
  leagueMember: { findUnique: async () => ({ status: "ACTIVE" }) },
  leagueChatMessage: { findFirst: async () => null },
};

describe("chat mentions, reactions and pins", () => {
  it("extracts mentions but not email addresses", () => {
    assert.deepEqual(extractMentions("@Sam hi @sam. mail a@b.com (@Jo_1)"), ["sam", "jo_1"]);
  });

  it("rejects bad reactions, non-commissioner pins and unknown messages", async () => {
    const chat = new ChatService(db);
    await assert.rejects(chat.toggleReaction("l", "u", "m", "nope"), ChatValidationError);
    await assert.rejects(chat.setPinned("l", "u", "m", true), ChatForbiddenError);
    await assert.rejects(chat.setPinned("l", "boss", "m", true), /not found/);
  });
});
