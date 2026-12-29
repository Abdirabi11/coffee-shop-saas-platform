-- AlterTable
ALTER TABLE "FraudEvent" ALTER COLUMN "tenantUuid" DROP NOT NULL;

-- AlterTable
ALTER TABLE "RefreshToken" ADD COLUMN     "clientType" TEXT NOT NULL DEFAULT 'web';
