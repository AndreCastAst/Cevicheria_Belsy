-- AlterTable
ALTER TABLE "payments" ADD COLUMN "refundConfirmedAt" TIMESTAMP(3),
ADD COLUMN "refundConfirmedById" TEXT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_refundConfirmedById_fkey"
  FOREIGN KEY ("refundConfirmedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
