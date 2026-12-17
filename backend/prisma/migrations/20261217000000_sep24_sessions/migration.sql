-- SEP-24 interactive deposit and withdrawal sessions.
CREATE TABLE "sep24_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "anchor_transaction_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "asset_code" TEXT NOT NULL,
    "asset_issuer" TEXT NOT NULL,
    "amount" DECIMAL(20,7) NOT NULL,
    "account" TEXT NOT NULL,
    "interactive_url" TEXT NOT NULL,
    "more_info_url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'incomplete',
    "stellar_transaction_id" TEXT,
    "external_transaction_id" TEXT,
    "message" TEXT,
    "last_polled_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sep24_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sep24_sessions_anchor_transaction_id_key"
    ON "sep24_sessions"("anchor_transaction_id");
CREATE INDEX "sep24_sessions_user_id_created_at_idx"
    ON "sep24_sessions"("user_id", "created_at");
CREATE INDEX "sep24_sessions_status_expires_at_idx"
    ON "sep24_sessions"("status", "expires_at");

ALTER TABLE "sep24_sessions" ADD CONSTRAINT "sep24_sessions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
