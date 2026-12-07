-- CreateEnum
CREATE TYPE "DealerPayoutStatus" AS ENUM ('Unpaid', 'PayoutPending', 'Paid');

-- CreateEnum
CREATE TYPE "DealerPayoutRequestStatus" AS ENUM ('Pending', 'Paid', 'Rejected');

-- AlterEnum
ALTER TYPE "ConsentEntityType" ADD VALUE IF NOT EXISTS 'DealerPayout';

-- AlterEnum
ALTER TYPE "ConsentType" ADD VALUE IF NOT EXISTS 'PayoutRequest';

-- CreateTable
CREATE TABLE "dealer_payout_request" (
    "id" SERIAL NOT NULL,
    "dealer_id" INTEGER NOT NULL,
    "total_amount" DOUBLE PRECISION NOT NULL,
    "package_count" INTEGER NOT NULL,
    "status" "DealerPayoutRequestStatus" NOT NULL DEFAULT 'Pending',
    "consent_request_id" INTEGER,
    "remarks" TEXT,
    "paid_at" TIMESTAMP(3),
    "rejected_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dealer_payout_request_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "dealer_package_order"
ADD COLUMN "payout_request_id" INTEGER,
ADD COLUMN "payout_status" "DealerPayoutStatus" NOT NULL DEFAULT 'Unpaid';

-- CreateIndex
CREATE UNIQUE INDEX "dealer_payout_request_consent_request_id_key" ON "dealer_payout_request"("consent_request_id");

-- CreateIndex
CREATE INDEX "dealer_payout_request_dealer_id_idx" ON "dealer_payout_request"("dealer_id");

-- CreateIndex
CREATE INDEX "dealer_payout_request_status_idx" ON "dealer_payout_request"("status");

-- CreateIndex
CREATE INDEX "dealer_payout_request_consent_request_id_idx" ON "dealer_payout_request"("consent_request_id");

-- CreateIndex
CREATE INDEX "dealer_package_order_payout_status_idx" ON "dealer_package_order"("payout_status");

-- CreateIndex
CREATE INDEX "dealer_package_order_payout_request_id_idx" ON "dealer_package_order"("payout_request_id");

-- AddForeignKey
ALTER TABLE "dealer_payout_request" ADD CONSTRAINT "dealer_payout_request_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dealer_package_order" ADD CONSTRAINT "dealer_package_order_payout_request_id_fkey" FOREIGN KEY ("payout_request_id") REFERENCES "dealer_payout_request"("id") ON DELETE SET NULL ON UPDATE CASCADE;
