-- AlterTable
ALTER TABLE "UserStore" ADD COLUMN     "pinFailedAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pinLockedUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Terminal" (
    "uuid" TEXT NOT NULL,
    "tenantUuid" TEXT NOT NULL,
    "storeUuid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "registeredBy" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Terminal_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "PosSession" (
    "uuid" TEXT NOT NULL,
    "terminalUuid" TEXT NOT NULL,
    "tenantUuid" TEXT NOT NULL,
    "storeUuid" TEXT NOT NULL,
    "userUuid" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosSession_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE INDEX "Terminal_tenantUuid_storeUuid_idx" ON "Terminal"("tenantUuid", "storeUuid");

-- CreateIndex
CREATE INDEX "PosSession_terminalUuid_endedAt_idx" ON "PosSession"("terminalUuid", "endedAt");

-- CreateIndex
CREATE INDEX "PosSession_userUuid_endedAt_idx" ON "PosSession"("userUuid", "endedAt");

-- AddForeignKey
ALTER TABLE "PosSession" ADD CONSTRAINT "PosSession_terminalUuid_fkey" FOREIGN KEY ("terminalUuid") REFERENCES "Terminal"("uuid") ON DELETE RESTRICT ON UPDATE CASCADE;
