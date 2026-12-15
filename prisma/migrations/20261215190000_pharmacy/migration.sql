-- Pharmacy: medicines, stock by batch, what was given out.

-- CreateEnum
CREATE TYPE "MedicineForm" AS ENUM ('TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'CREAM', 'DROPS', 'INHALER', 'OTHER');

-- CreateEnum
CREATE TYPE "SaleRule" AS ENUM ('ANYONE', 'PRESCRIPTION', 'CONTROLLED');

-- CreateEnum
CREATE TYPE "StockChange" AS ENUM ('RECEIVED', 'GIVEN_OUT', 'RETURNED', 'CORRECTED', 'WRITTEN_OFF');

-- AlterEnum
ALTER TYPE "BillLineKind" ADD VALUE 'MEDICINE';

-- AlterEnum
ALTER TYPE "TaxScope" ADD VALUE 'MEDICINE';

-- AlterTable
ALTER TABLE "bill_lines" ADD COLUMN     "tax_included" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "customer_name" VARCHAR(120),
ALTER COLUMN "patient_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "prescribed_medicines" ADD COLUMN     "medicine_id" INTEGER,
ADD COLUMN     "quantity" INTEGER;

-- CreateTable
CREATE TABLE "medicines" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "strength" VARCHAR(60) NOT NULL DEFAULT '',
    "form" "MedicineForm" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "price_printed" BOOLEAN NOT NULL DEFAULT false,
    "sale_rule" "SaleRule" NOT NULL DEFAULT 'PRESCRIPTION',
    "low_stock_at" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medicines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_batches" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "medicine_id" INTEGER NOT NULL,
    "batch_no" VARCHAR(60) NOT NULL,
    "expires_on" DATE NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_cost" DECIMAL(12,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "change" "StockChange" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balance" INTEGER NOT NULL,
    "reason" VARCHAR(255),
    "request_key" VARCHAR(64),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispenses" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "bill_id" INTEGER NOT NULL,
    "patient_id" INTEGER,
    "consultation_id" INTEGER,
    "allergy_reason" VARCHAR(255),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispense_lines" (
    "id" SERIAL NOT NULL,
    "dispense_id" INTEGER NOT NULL,
    "medicine_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "prescribed_id" INTEGER,
    "needed" INTEGER,

    CONSTRAINT "dispense_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "medicines_hospital_id_name_strength_form_key" ON "medicines"("hospital_id", "name", "strength", "form");

-- CreateIndex
CREATE INDEX "stock_batches_hospital_id_expires_on_idx" ON "stock_batches"("hospital_id", "expires_on");

-- CreateIndex
CREATE UNIQUE INDEX "stock_batches_medicine_id_batch_no_expires_on_key" ON "stock_batches"("medicine_id", "batch_no", "expires_on");

-- CreateIndex
CREATE INDEX "stock_movements_batch_id_idx" ON "stock_movements"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_hospital_id_request_key_key" ON "stock_movements"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "dispenses_bill_id_key" ON "dispenses"("bill_id");

-- CreateIndex
CREATE INDEX "dispenses_consultation_id_idx" ON "dispenses"("consultation_id");

-- CreateIndex
CREATE INDEX "dispense_lines_dispense_id_idx" ON "dispense_lines"("dispense_id");

-- CreateIndex
CREATE INDEX "dispense_lines_prescribed_id_idx" ON "dispense_lines"("prescribed_id");

-- CreateIndex
CREATE INDEX "dispense_lines_batch_id_idx" ON "dispense_lines"("batch_id");

-- AddForeignKey
ALTER TABLE "prescribed_medicines" ADD CONSTRAINT "prescribed_medicines_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicines" ADD CONSTRAINT "medicines_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_consultation_id_fkey" FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispense_lines" ADD CONSTRAINT "dispense_lines_dispense_id_fkey" FOREIGN KEY ("dispense_id") REFERENCES "dispenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispense_lines" ADD CONSTRAINT "dispense_lines_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispense_lines" ADD CONSTRAINT "dispense_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispense_lines" ADD CONSTRAINT "dispense_lines_prescribed_id_fkey" FOREIGN KEY ("prescribed_id") REFERENCES "prescribed_medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

-- The last word when two pharmacists sell the last box at once.
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_never_below_zero" CHECK ("quantity" >= 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_valid" CHECK ("balance" >= 0);
ALTER TABLE "dispense_lines" ADD CONSTRAINT "dispense_lines_valid" CHECK ("quantity" > 0 AND ("needed" IS NULL OR "needed" > 0));
ALTER TABLE "medicines" ADD CONSTRAINT "medicines_valid" CHECK ("price" >= 0 AND "low_stock_at" >= 0);

-- Append-only, like bills and medical records.
CREATE FUNCTION "refuse_stock_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A row in % is a stock record and cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "stock_movements_are_final" BEFORE UPDATE OR DELETE ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION "refuse_stock_change"();
CREATE TRIGGER "dispenses_are_final" BEFORE UPDATE OR DELETE ON "dispenses" FOR EACH ROW EXECUTE FUNCTION "refuse_stock_change"();
CREATE TRIGGER "dispense_lines_are_final" BEFORE UPDATE OR DELETE ON "dispense_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_stock_change"();

-- A batch's quantity may only change together with a movement that explains it.
-- Checked when the transaction ends, so the two can be written in either order.
CREATE FUNCTION "check_stock_explained"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE moved BIGINT; held INTEGER; batch INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'stock_batches' THEN batch := NEW."id"; ELSE batch := NEW."batch_id"; END IF;
  SELECT COALESCE(SUM("quantity"), 0) INTO moved FROM "stock_movements" WHERE "batch_id" = batch;
  SELECT "quantity" INTO held FROM "stock_batches" WHERE "id" = batch;
  IF moved <> held THEN
    RAISE EXCEPTION 'Stock of batch % is % but its records add up to %', batch, held, moved;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "stock_is_explained" AFTER INSERT OR UPDATE OF "quantity" ON "stock_batches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_stock_explained"();
CREATE CONSTRAINT TRIGGER "movement_is_applied" AFTER INSERT ON "stock_movements"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_stock_explained"();
