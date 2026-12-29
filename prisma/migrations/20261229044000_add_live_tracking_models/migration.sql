-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "TrackingTargetType" AS ENUM ('ORDER', 'LEAD', 'PACKAGE_ORDER');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "TrackingPhase" AS ENUM (
      'SEARCHING_DRIVER',
      'EN_ROUTE_TO_PICKUP',
      'ARRIVED_AT_PICKUP',
      'PICKUP_INSPECTION',
      'EN_ROUTE_TO_DROP',
      'ARRIVED_AT_DROP',
      'COMPLETED',
      'CANCELLED'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "order_tracking_session" (
    "id" SERIAL NOT NULL,
    "target_type" "TrackingTargetType" NOT NULL DEFAULT 'ORDER',
    "target_id" INTEGER NOT NULL,
    "order_id" INTEGER,
    "driver_id" INTEGER,
    "customer_id" INTEGER,
    "vendor_id" INTEGER,
    "phase" "TrackingPhase" NOT NULL DEFAULT 'SEARCHING_DRIVER',
    "is_four_way" BOOLEAN NOT NULL DEFAULT true,
    "dest_lat" DOUBLE PRECISION,
    "dest_lng" DOUBLE PRECISION,
    "encoded_polyline" TEXT,
    "route_distance_m" INTEGER,
    "route_duration_s" INTEGER,
    "route_steps_json" JSONB,
    "route_computed_at" TIMESTAMP(3),
    "route_version" INTEGER NOT NULL DEFAULT 0,
    "last_lat" DOUBLE PRECISION,
    "last_lng" DOUBLE PRECISION,
    "last_heading" DOUBLE PRECISION,
    "last_speed_mps" DOUBLE PRECISION,
    "last_accuracy_m" DOUBLE PRECISION,
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "last_gps_at" TIMESTAMP(3),
    "remaining_distance_m" INTEGER,
    "eta_seconds" INTEGER,
    "eta_arrival_at" TIMESTAMP(3),
    "en_route_pickup_at" TIMESTAMP(3),
    "arrived_pickup_at" TIMESTAMP(3),
    "en_route_drop_at" TIMESTAMP(3),
    "arrived_drop_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_tracking_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "order_tracking_point" (
    "id" BIGSERIAL NOT NULL,
    "session_id" INTEGER NOT NULL,
    "phase" "TrackingPhase" NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "heading" DOUBLE PRECISION,
    "speed_mps" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_tracking_point_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "driver_live_location" (
    "driver_id" INTEGER NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "heading" DOUBLE PRECISION,
    "speed_mps" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "is_on_duty" BOOLEAN NOT NULL DEFAULT false,
    "active_session_id" INTEGER,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_live_location_pkey" PRIMARY KEY ("driver_id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "order_tracking_session_order_id_key" ON "order_tracking_session"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "order_tracking_session_target_type_target_id_key" ON "order_tracking_session"("target_type", "target_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_tracking_session_driver_id_phase_idx" ON "order_tracking_session"("driver_id", "phase");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_tracking_session_vendor_id_phase_idx" ON "order_tracking_session"("vendor_id", "phase");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_tracking_session_phase_updated_at_idx" ON "order_tracking_session"("phase", "updated_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_tracking_point_session_id_recorded_at_idx" ON "order_tracking_point"("session_id", "recorded_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "driver_live_location_is_on_duty_updated_at_idx" ON "driver_live_location"("is_on_duty", "updated_at");
