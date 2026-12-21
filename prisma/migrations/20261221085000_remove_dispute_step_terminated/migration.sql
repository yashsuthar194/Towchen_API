-- Safely remove 'Terminated' from DisputeStep enum if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'DisputeStep' AND e.enumlabel = 'Terminated'
  ) THEN
    UPDATE "dispute_request"
    SET "current_step" = 'Resolution'
    WHERE "current_step"::text = 'Terminated';

    UPDATE "dispute_audit_log"
    SET "step" = 'Finalization'
    WHERE "step"::text = 'Terminated';

    CREATE TYPE "DisputeStep_new" AS ENUM ('Resolution', 'Verification', 'Finalization', 'Completed');
    ALTER TABLE "dispute_request" ALTER COLUMN "current_step" DROP DEFAULT;
    ALTER TABLE "dispute_request"
      ALTER COLUMN "current_step" TYPE "DisputeStep_new"
      USING ("current_step"::text::"DisputeStep_new");
    ALTER TABLE "dispute_audit_log"
      ALTER COLUMN "step" TYPE "DisputeStep_new"
      USING ("step"::text::"DisputeStep_new");
    ALTER TYPE "DisputeStep" RENAME TO "DisputeStep_old";
    ALTER TYPE "DisputeStep_new" RENAME TO "DisputeStep";
    DROP TYPE "DisputeStep_old";
    ALTER TABLE "dispute_request" ALTER COLUMN "current_step" SET DEFAULT 'Resolution';
  END IF;
END $$;
