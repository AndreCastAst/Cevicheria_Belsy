-- DropIndex
DROP INDEX "daily_closures_date_key";

-- AlterTable
ALTER TABLE "daily_closures" ADD COLUMN     "excelPath" TEXT;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "includesTaper" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "documentNumber" TEXT;

-- CreateTable
CREATE TABLE "business_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "paymentQrUrl" TEXT,
    "nextBoletaNumber" INTEGER NOT NULL DEFAULT 1,
    "nextFacturaNumber" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_settings_pkey" PRIMARY KEY ("id")
);
