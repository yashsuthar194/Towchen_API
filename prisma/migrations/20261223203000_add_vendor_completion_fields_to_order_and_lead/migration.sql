-- AlterTable
ALTER TABLE "order"
  ADD COLUMN IF NOT EXISTS "pickup_time" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "job_card_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "damage_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "handover_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "completed_by_role" "Role",
  ADD COLUMN IF NOT EXISTS "completed_by_id" INTEGER;

-- AlterTable
ALTER TABLE "lead"
  ADD COLUMN IF NOT EXISTS "pickup_time" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "job_card_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "damage_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "handover_images" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "completed_by_role" "Role",
  ADD COLUMN IF NOT EXISTS "completed_by_id" INTEGER;
