-- AlterEnum
ALTER TYPE "DisputeStatus" ADD VALUE IF NOT EXISTS 'ReturnedToResolver';

-- AlterEnum
ALTER TYPE "DisputeAction" ADD VALUE IF NOT EXISTS 'SendBack';
