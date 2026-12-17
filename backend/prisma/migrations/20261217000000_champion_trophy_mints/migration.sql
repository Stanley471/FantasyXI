-- Durable idempotency records for automated Champion Trophy SBT mints (issue #619).
CREATE TYPE "ChampionTrophyMintStatus" AS ENUM ('PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED', 'SKIPPED');

CREATE TABLE "champion_trophy_mints" (
    "id" TEXT NOT NULL,
    "league_id" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "champion_user_id" TEXT,
    "stellar_address" TEXT,
    "token_id" TEXT,
    "metadata_hash" TEXT,
    "status" "ChampionTrophyMintStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "tx_hash" TEXT,
    "ledger_seq" INTEGER,
    "error_message" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "champion_trophy_mints_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "champion_trophy_mints_league_id_season_key"
    ON "champion_trophy_mints"("league_id", "season");
CREATE UNIQUE INDEX "champion_trophy_mints_tx_hash_key"
    ON "champion_trophy_mints"("tx_hash");
CREATE INDEX "champion_trophy_mints_status_next_attempt_at_idx"
    ON "champion_trophy_mints"("status", "next_attempt_at");

ALTER TABLE "champion_trophy_mints"
    ADD CONSTRAINT "champion_trophy_mints_league_id_fkey"
    FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
