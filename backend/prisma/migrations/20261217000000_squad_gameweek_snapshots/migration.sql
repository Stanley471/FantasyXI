-- CreateTable
CREATE TABLE "squad_gameweek_snapshots" (
    "id" SERIAL NOT NULL,
    "squad_id" TEXT NOT NULL,
    "gameweek_id" INTEGER NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "bench_points" INTEGER NOT NULL DEFAULT 0,
    "captain_points" INTEGER NOT NULL DEFAULT 0,
    "transfer_cost" INTEGER NOT NULL DEFAULT 0,
    "formation" TEXT,
    "players" JSONB NOT NULL,
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "squad_gameweek_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "squad_gameweek_snapshots_squad_id_gameweek_id_key" ON "squad_gameweek_snapshots"("squad_id", "gameweek_id");

-- CreateIndex
CREATE INDEX "squad_gameweek_snapshots_squad_id_captured_at_idx" ON "squad_gameweek_snapshots"("squad_id", "captured_at");

-- AddForeignKey
ALTER TABLE "squad_gameweek_snapshots" ADD CONSTRAINT "squad_gameweek_snapshots_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "squad_gameweek_snapshots" ADD CONSTRAINT "squad_gameweek_snapshots_gameweek_id_fkey" FOREIGN KEY ("gameweek_id") REFERENCES "gameweeks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
