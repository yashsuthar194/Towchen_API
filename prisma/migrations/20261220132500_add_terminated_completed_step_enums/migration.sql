-- AlterEnum
ALTER TYPE "ConsentStep" ADD VALUE IF NOT EXISTS 'Completed';
ALTER TYPE "ConsentStep" ADD VALUE IF NOT EXISTS 'Terminated';

-- AlterEnum
ALTER TYPE "DisputeStep" ADD VALUE IF NOT EXISTS 'Completed';
ALTER TYPE "DisputeStep" ADD VALUE IF NOT EXISTS 'Terminated';
