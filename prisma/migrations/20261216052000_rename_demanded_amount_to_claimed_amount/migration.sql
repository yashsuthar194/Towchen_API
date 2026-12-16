-- AlterTable
ALTER TABLE "dispute_request" RENAME COLUMN "demanded_amount" TO "claimed_amount";

-- AlterTable
ALTER TABLE "dispute_audit_log" RENAME COLUMN "demanded_amount" TO "claimed_amount";
