-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('Created', 'Authorized', 'Captured', 'Failed', 'Refunded');

-- AlterEnum
ALTER TYPE "DealerPackageStatus" ADD VALUE 'PendingPayment';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PackagePaymentStatus" ADD VALUE 'Pending';
ALTER TYPE "PackagePaymentStatus" ADD VALUE 'Failed';
ALTER TYPE "PackagePaymentStatus" ADD VALUE 'Refunded';

-- CreateTable
CREATE TABLE "dealer_package_payment" (
    "id" SERIAL NOT NULL,
    "dealer_package_order_id" INTEGER NOT NULL,
    "dealer_id" INTEGER NOT NULL,
    "gateway" VARCHAR(50) NOT NULL DEFAULT 'razorpay',
    "razorpay_order_id" VARCHAR(100) NOT NULL,
    "razorpay_payment_id" VARCHAR(100),
    "razorpay_signature" VARCHAR(255),
    "amount_paise" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" VARCHAR(10) NOT NULL DEFAULT 'INR',
    "status" "PaymentTransactionStatus" NOT NULL DEFAULT 'Created',
    "payment_method" VARCHAR(50),
    "failure_code" VARCHAR(100),
    "failure_description" TEXT,
    "webhook_event_id" VARCHAR(150),
    "raw_webhook_payload" JSONB,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dealer_package_payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dealer_package_payment_razorpay_order_id_key" ON "dealer_package_payment"("razorpay_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "dealer_package_payment_razorpay_payment_id_key" ON "dealer_package_payment"("razorpay_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "dealer_package_payment_webhook_event_id_key" ON "dealer_package_payment"("webhook_event_id");

-- CreateIndex
CREATE INDEX "dealer_package_payment_dealer_package_order_id_idx" ON "dealer_package_payment"("dealer_package_order_id");

-- CreateIndex
CREATE INDEX "dealer_package_payment_dealer_id_idx" ON "dealer_package_payment"("dealer_id");

-- CreateIndex
CREATE INDEX "dealer_package_payment_status_idx" ON "dealer_package_payment"("status");
