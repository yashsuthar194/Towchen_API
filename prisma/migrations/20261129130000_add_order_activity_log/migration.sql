-- CreateEnum OrderActivityType
DO $$ BEGIN
    CREATE TYPE "OrderActivityType" AS ENUM (
        'OrderCreated',
        'ScheduledOrderCreated',
        'ScheduledOrderPromoted',
        'DriverAssigned',
        'DriverAccepted',
        'DriverRejected',
        'DriverReassigned',
        'OtpSent',
        'OtpVerified',
        'OrderStarted',
        'OrderCompleted',
        'OrderCancelled',
        'OrderClosed',
        'PickupEvcrfSubmitted',
        'DropoffEvcrfSubmitted',
        'ImagesUploaded',
        'ConsentRequested',
        'ConsentUpdated',
        'DisputeRequested',
        'DisputeUpdated',
        'OrderEdited'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable order_activity_log
CREATE TABLE IF NOT EXISTS "order_activity_log" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "activity_type" "OrderActivityType" NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "remarks" TEXT,
    "actor_id" INTEGER,
    "actor_role" "Role",
    "actor_name" VARCHAR(255),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_activity_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_activity_log_order_id_created_at_idx"
ON "order_activity_log"("order_id", "created_at");

CREATE INDEX IF NOT EXISTS "order_activity_log_activity_type_idx"
ON "order_activity_log"("activity_type");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "order_activity_log"
    ADD CONSTRAINT "order_activity_log_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "order"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
