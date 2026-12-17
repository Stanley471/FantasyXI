-- Backward-compatible event schema versioning (issue #630).
-- Existing rows were emitted before versioned envelopes and are schema v1.
ALTER TABLE "soroban_contract_events"
  ADD COLUMN "schema_version" INTEGER NOT NULL DEFAULT 1;
