-- Draft league ownership, waiver pool, and private league chip presets.
-- Expand-only migration: all added columns are nullable or carry safe defaults.

ALTER TYPE "ChipType" ADD VALUE IF NOT EXISTS 'MYSTERY_CHIP';
ALTER TYPE "ChipType" ADD VALUE IF NOT EXISTS 'LIMITLESS_WILDCARD';

CREATE TYPE "LeagueFormat" AS ENUM ('CLASSIC', 'DRAFT');
CREATE TYPE "ChipPreset" AS ENUM ('STANDARD', 'MYSTERY', 'LIMITLESS', 'CUSTOM');
CREATE TYPE "WaiverClaimStatus" AS ENUM ('PENDING', 'WON', 'LOST', 'CANCELLED', 'INVALID');

ALTER TABLE "leagues"
  ADD COLUMN "league_format" "LeagueFormat" NOT NULL DEFAULT 'CLASSIC',
  ADD COLUMN "chip_preset" "ChipPreset" NOT NULL DEFAULT 'STANDARD',
  ADD COLUMN "chip_config" JSONB,
  ADD COLUMN "waiver_budget" INTEGER NOT NULL DEFAULT 100;

ALTER TABLE "squad_chip_usages"
  ADD COLUMN "metadata" JSONB;

CREATE TABLE "draft_player_ownerships" (
  "id" TEXT NOT NULL,
  "league_id" TEXT NOT NULL,
  "player_id" INTEGER NOT NULL,
  "squad_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "round_drafted" INTEGER NOT NULL DEFAULT 1,
  "pick_number" INTEGER NOT NULL DEFAULT 0,
  "drafted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "draft_player_ownerships_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "waiver_priorities" (
  "id" TEXT NOT NULL,
  "league_id" TEXT NOT NULL,
  "squad_id" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "waiver_priorities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "waiver_claims" (
  "id" TEXT NOT NULL,
  "league_id" TEXT NOT NULL,
  "squad_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "gameweek_id" INTEGER NOT NULL,
  "player_to_add_id" INTEGER NOT NULL,
  "player_to_drop_id" INTEGER,
  "bid_amount" INTEGER NOT NULL DEFAULT 0,
  "priority" INTEGER NOT NULL DEFAULT 1,
  "status" "WaiverClaimStatus" NOT NULL DEFAULT 'PENDING',
  "resolution_reason" TEXT,
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMP(3),

  CONSTRAINT "waiver_claims_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "waiver_resolutions" (
  "id" TEXT NOT NULL,
  "league_id" TEXT NOT NULL,
  "gameweek_id" INTEGER NOT NULL,
  "resolved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "waiver_resolutions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "draft_player_ownerships_league_id_player_id_key"
  ON "draft_player_ownerships"("league_id", "player_id");
CREATE INDEX "draft_player_ownerships_league_id_squad_id_idx"
  ON "draft_player_ownerships"("league_id", "squad_id");
CREATE INDEX "draft_player_ownerships_league_id_pick_number_idx"
  ON "draft_player_ownerships"("league_id", "pick_number");

CREATE UNIQUE INDEX "waiver_priorities_league_id_squad_id_key"
  ON "waiver_priorities"("league_id", "squad_id");
CREATE INDEX "waiver_priorities_league_id_priority_idx"
  ON "waiver_priorities"("league_id", "priority");

CREATE UNIQUE INDEX "waiver_claims_league_id_gameweek_id_squad_id_player_to_add_id_key"
  ON "waiver_claims"("league_id", "gameweek_id", "squad_id", "player_to_add_id");
CREATE INDEX "waiver_claims_league_id_gameweek_id_status_idx"
  ON "waiver_claims"("league_id", "gameweek_id", "status");

CREATE UNIQUE INDEX "waiver_resolutions_league_id_gameweek_id_key"
  ON "waiver_resolutions"("league_id", "gameweek_id");

ALTER TABLE "draft_player_ownerships"
  ADD CONSTRAINT "draft_player_ownerships_league_id_fkey"
  FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "draft_player_ownerships"
  ADD CONSTRAINT "draft_player_ownerships_player_id_fkey"
  FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "draft_player_ownerships"
  ADD CONSTRAINT "draft_player_ownerships_squad_id_fkey"
  FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "draft_player_ownerships"
  ADD CONSTRAINT "draft_player_ownerships_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "waiver_priorities"
  ADD CONSTRAINT "waiver_priorities_league_id_fkey"
  FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_priorities"
  ADD CONSTRAINT "waiver_priorities_squad_id_fkey"
  FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_league_id_fkey"
  FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_squad_id_fkey"
  FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_gameweek_id_fkey"
  FOREIGN KEY ("gameweek_id") REFERENCES "gameweeks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_player_to_add_id_fkey"
  FOREIGN KEY ("player_to_add_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "waiver_claims"
  ADD CONSTRAINT "waiver_claims_player_to_drop_id_fkey"
  FOREIGN KEY ("player_to_drop_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "waiver_resolutions"
  ADD CONSTRAINT "waiver_resolutions_league_id_fkey"
  FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waiver_resolutions"
  ADD CONSTRAINT "waiver_resolutions_gameweek_id_fkey"
  FOREIGN KEY ("gameweek_id") REFERENCES "gameweeks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
