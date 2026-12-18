CREATE TABLE "referral_payouts" (
  "id" TEXT NOT NULL,
  "referrer_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "amount" DECIMAL(10,2) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "batch_id" TEXT NOT NULL,
  "stellar_tx_hash" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "referral_payouts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "referral_payouts_member_id_key" ON "referral_payouts"("member_id");
CREATE INDEX "referral_payouts_referrer_id_created_at_idx" ON "referral_payouts"("referrer_id", "created_at");
CREATE INDEX "referral_payouts_batch_id_idx" ON "referral_payouts"("batch_id");
