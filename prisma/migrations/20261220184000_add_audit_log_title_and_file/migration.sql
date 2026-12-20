-- AlterTable
ALTER TABLE "consent_audit_log" ADD COLUMN IF NOT EXISTS "title" VARCHAR(255);

-- AlterTable
ALTER TABLE "dispute_audit_log" ADD COLUMN IF NOT EXISTS "title" VARCHAR(255);
ALTER TABLE "dispute_audit_log" ADD COLUMN IF NOT EXISTS "file" TEXT;
