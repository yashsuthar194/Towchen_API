-- AlterEnum: add DriverActivation to ConsentType
ALTER TYPE "ConsentType" ADD VALUE IF NOT EXISTS 'DriverActivation';
