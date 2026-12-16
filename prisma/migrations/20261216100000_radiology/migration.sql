-- CreateEnum
CREATE TYPE "ImagingKind" AS ENUM ('XRAY', 'ULTRASOUND', 'CT', 'MRI', 'MAMMOGRAM', 'ECHO', 'OTHER');

-- CreateEnum
CREATE TYPE "ImagingStatus" AS ENUM ('UNPAID', 'WAITING', 'TAKEN', 'DONE', 'CANCELLED');

-- AlterEnum
ALTER TYPE "BillLineKind" ADD VALUE 'IMAGING';

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'RADIOGRAPHER';

-- AlterEnum
ALTER TYPE "TaxScope" ADD VALUE 'IMAGING';

-- AlterTable
ALTER TABLE "admission_charges" ADD COLUMN     "imaging_order_id" INTEGER;

-- CreateTable
CREATE TABLE "imaging_studies" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "kind" "ImagingKind" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "preparation" VARCHAR(255),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_studies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imaging_orders" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "appointment_id" INTEGER,
    "admission_id" INTEGER,
    "ordered_by_id" INTEGER NOT NULL,
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "note" VARCHAR(500),
    "status" "ImagingStatus" NOT NULL DEFAULT 'UNPAID',
    "cancel_reason" VARCHAR(255),
    "paid_bill_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMP(3),

    CONSTRAINT "imaging_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imaging_order_studies" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "study_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "kind" "ImagingKind" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "taken_at" TIMESTAMP(3),
    "taken_by_id" INTEGER,
    "taken_note" VARCHAR(255),

    CONSTRAINT "imaging_order_studies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imaging_reports" (
    "id" SERIAL NOT NULL,
    "order_study_id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "findings" TEXT NOT NULL,
    "impression" TEXT NOT NULL,
    "read_by" VARCHAR(160),
    "reason" VARCHAR(255),
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imaging_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "imaging_studies_hospital_id_name_key" ON "imaging_studies"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_orders_paid_bill_id_key" ON "imaging_orders"("paid_bill_id");

-- CreateIndex
CREATE INDEX "imaging_orders_hospital_id_status_idx" ON "imaging_orders"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "imaging_orders_patient_id_idx" ON "imaging_orders"("patient_id");

-- CreateIndex
CREATE INDEX "imaging_orders_appointment_id_idx" ON "imaging_orders"("appointment_id");

-- CreateIndex
CREATE INDEX "imaging_orders_admission_id_idx" ON "imaging_orders"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_order_studies_order_id_study_id_key" ON "imaging_order_studies"("order_id", "study_id");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_reports_order_study_id_version_key" ON "imaging_reports"("order_study_id", "version");

-- CreateIndex
CREATE INDEX "admission_charges_imaging_order_id_idx" ON "admission_charges"("imaging_order_id");

-- AddForeignKey
ALTER TABLE "imaging_studies" ADD CONSTRAINT "imaging_studies_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_ordered_by_id_fkey" FOREIGN KEY ("ordered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_paid_bill_id_fkey" FOREIGN KEY ("paid_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_order_studies" ADD CONSTRAINT "imaging_order_studies_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "imaging_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_order_studies" ADD CONSTRAINT "imaging_order_studies_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "imaging_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_order_studies" ADD CONSTRAINT "imaging_order_studies_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_reports" ADD CONSTRAINT "imaging_reports_order_study_id_fkey" FOREIGN KEY ("order_study_id") REFERENCES "imaging_order_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_reports" ADD CONSTRAINT "imaging_reports_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_imaging_order_id_fkey" FOREIGN KEY ("imaging_order_id") REFERENCES "imaging_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "imaging_studies" ADD CONSTRAINT "imaging_studies_valid" CHECK ("price" >= 0);
ALTER TABLE "imaging_order_studies" ADD CONSTRAINT "imaging_order_studies_valid" CHECK (
  "price" >= 0 AND (("taken_at" IS NULL) = ("taken_by_id" IS NULL))
);

-- Reports are medical records: only ever added, like the lab's.
CREATE TRIGGER "imaging_reports_are_final" BEFORE UPDATE OR DELETE ON "imaging_reports" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();

-- The order a charge is for is part of what can't be changed about it.
CREATE OR REPLACE FUNCTION "refuse_charge_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."cancelled_at" IS NOT NULL
     OR (NEW."admission_id", NEW."kind", NEW."service_id", NEW."dispense_id", NEW."lab_order_id", NEW."imaging_order_id", NEW."description", NEW."quantity", NEW."unit_price", NEW."tax_included")
        IS DISTINCT FROM (OLD."admission_id", OLD."kind", OLD."service_id", OLD."dispense_id", OLD."lab_order_id", OLD."imaging_order_id", OLD."description", OLD."quantity", OLD."unit_price", OLD."tax_included") THEN
    RAISE EXCEPTION 'A row in admission_charges is a financial record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
