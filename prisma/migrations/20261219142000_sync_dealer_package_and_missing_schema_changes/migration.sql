-- Sync enum values added in schema.prisma without migrations
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'Scheduled';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'Cancelled';

ALTER TYPE "OrderType" ADD VALUE IF NOT EXISTS 'Package';
ALTER TYPE "OrderType" ADD VALUE IF NOT EXISTS 'Sample';

-- Sync older un-migrated columns on driver, vehicle, and service
ALTER TABLE "driver" ADD COLUMN IF NOT EXISTS "approved_by" INTEGER;
ALTER TABLE "vehicle" ADD COLUMN IF NOT EXISTS "approved_by" INTEGER;
ALTER TABLE "service" ADD COLUMN IF NOT EXISTS "image_url" TEXT;

-- Sync dealer_customer_vehicle columns (chassis_image, rc_front_image, rc_back_image)
ALTER TABLE "dealer_customer_vehicle"
ADD COLUMN IF NOT EXISTS "chassis_image" TEXT,
ADD COLUMN IF NOT EXISTS "rc_front_image" TEXT,
ADD COLUMN IF NOT EXISTS "rc_back_image" TEXT;

-- Sync dealer_package_plan columns (jumpstart/tyre/lockout/fuel/mechanic/hydra/included_services)
ALTER TABLE "dealer_package_plan"
ADD COLUMN IF NOT EXISTS "jumpstart_included" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "flat_tyre_included" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "key_lockout_included" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "fuel_delivery_liters" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "mechanic_tier" VARCHAR(50) NOT NULL DEFAULT 'Basic',
ADD COLUMN IF NOT EXISTS "hydra_basic" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "hydra_standard" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "hydra_premium" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "included_services" JSONB NOT NULL DEFAULT '[]';

-- Sync dealer_package_order columns (fuel_delivery_liters, mechanic_tier, hydra_allowed, hydra_used)
ALTER TABLE "dealer_package_order"
ADD COLUMN IF NOT EXISTS "fuel_delivery_liters" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "mechanic_tier" VARCHAR(50) NOT NULL DEFAULT 'Basic',
ADD COLUMN IF NOT EXISTS "hydra_allowed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "hydra_used" INTEGER NOT NULL DEFAULT 0;
