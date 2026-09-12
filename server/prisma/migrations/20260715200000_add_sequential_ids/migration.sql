-- AlterTable
ALTER TABLE "payments" ADD COLUMN "transactionNumber" SERIAL NOT NULL;

-- AlterTable
ALTER TABLE "incidents" ADD COLUMN "lossNumber" SERIAL NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "payments_transactionNumber_key" ON "payments"("transactionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_lossNumber_key" ON "incidents"("lossNumber");
