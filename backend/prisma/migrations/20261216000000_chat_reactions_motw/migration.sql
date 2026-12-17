ALTER TABLE "leagues" ADD COLUMN "motw_pot_bps" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "league_chat_messages"
  ADD COLUMN "mentions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "pinned_at" TIMESTAMP(3);
CREATE TABLE "league_chat_reactions" (
  "message_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "emoji" VARCHAR(16) NOT NULL,
  CONSTRAINT "league_chat_reactions_pkey" PRIMARY KEY ("message_id", "user_id", "emoji"),
  CONSTRAINT "league_chat_reactions_message_id_fkey" FOREIGN KEY ("message_id")
    REFERENCES "league_chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
