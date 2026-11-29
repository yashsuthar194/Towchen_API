-- AlterEnum: add VehicleActivation to ConsentType
ALTER TYPE "ConsentType" ADD VALUE IF NOT EXISTS 'VehicleActivation';
