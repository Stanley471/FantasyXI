-- Soft delete for cancelled draft leagues (issue #690)
ALTER TABLE "leagues" ADD COLUMN "deleted_at" TIMESTAMP(3);
