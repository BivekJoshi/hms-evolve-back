-- Until claims are made here, an insured patient gets the insurer's discount.

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "insurance_id" INTEGER;

-- AlterTable
ALTER TABLE "insurers" ADD COLUMN     "discount_percent" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "bills_insurance_id_idx" ON "bills"("insurance_id");

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_insurance_id_fkey" FOREIGN KEY ("insurance_id") REFERENCES "patient_insurances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "insurers" ADD CONSTRAINT "insurers_discount_valid" CHECK ("discount_percent" BETWEEN 0 AND 100);
-- A discount for insurance belongs to a patient, and to nobody who bought at the counter without a name.
ALTER TABLE "bills" ADD CONSTRAINT "bills_insurance_valid" CHECK ("insurance_id" IS NULL OR "patient_id" IS NOT NULL);
