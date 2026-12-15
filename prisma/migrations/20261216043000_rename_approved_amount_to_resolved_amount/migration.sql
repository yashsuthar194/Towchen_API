-- AlterTable
ALTER TABLE "dispute_request" RENAME COLUMN "approved_amount" TO "resolved_amount";

-- AlterTable
ALTER TABLE "dispute_audit_log" RENAME COLUMN "approved_amount" TO "resolved_amount";
