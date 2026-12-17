-- ICT projection inputs for issues #602/#603.
ALTER TABLE "players"
  ADD COLUMN "influence" DECIMAL(8, 2),
  ADD COLUMN "creativity" DECIMAL(8, 2),
  ADD COLUMN "threat" DECIMAL(8, 2),
  ADD COLUMN "ict_index" DECIMAL(8, 2);

ALTER TABLE "player_gameweek_stats"
  ADD COLUMN "influence" DECIMAL(8, 2),
  ADD COLUMN "creativity" DECIMAL(8, 2),
  ADD COLUMN "threat" DECIMAL(8, 2),
  ADD COLUMN "ict_index" DECIMAL(8, 2);

-- Private league squad overrides for issue #606.
ALTER TABLE "leagues"
  ADD COLUMN "squad_budget" DECIMAL(6, 1),
  ADD COLUMN "max_players_per_club" INTEGER;

-- Hybrid group-stage plus knockout cup metadata for issue #607.
ALTER TABLE "league_fixtures"
  ADD COLUMN "cup_stage" TEXT,
  ADD COLUMN "cup_group" TEXT;

ALTER TABLE "playoff_brackets"
  ADD COLUMN "stage" TEXT NOT NULL DEFAULT 'KNOCKOUT',
  ADD COLUMN "group_count" INTEGER,
  ADD COLUMN "group_rounds" INTEGER,
  ADD COLUMN "qualifiers_per_group" INTEGER,
  ADD COLUMN "knockout_start_gameweek_id" INTEGER,
  ADD COLUMN "knockout_size" INTEGER,
  ADD COLUMN "knockout_rounds" INTEGER;

CREATE INDEX "league_fixtures_league_id_is_cup_cup_stage_playoff_round_idx"
  ON "league_fixtures"("league_id", "is_cup", "cup_stage", "playoff_round");
