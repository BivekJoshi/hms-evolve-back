-- Laboratory: tests, orders, samples and results.

-- CreateEnum
CREATE TYPE "SampleType" AS ENUM ('BLOOD', 'URINE', 'STOOL', 'SPUTUM', 'SWAB', 'OTHER');

-- CreateEnum
CREATE TYPE "LabOrderStatus" AS ENUM ('UNPAID', 'WAITING', 'SAMPLED', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ResultFlag" AS ENUM ('NORMAL', 'LOW', 'HIGH', 'UNUSUAL');

-- AlterEnum
ALTER TYPE "BillLineKind" ADD VALUE 'LAB';

-- AlterEnum
ALTER TYPE "TaxScope" ADD VALUE 'LAB';

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_sample_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "lab_tests" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "sample" "SampleType" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_test_parts" (
    "id" SERIAL NOT NULL,
    "test_id" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "unit" VARCHAR(30) NOT NULL DEFAULT '',
    "is_text" BOOLEAN NOT NULL DEFAULT false,
    "normal_text" VARCHAR(120),
    "men_low" DECIMAL(14,4),
    "men_high" DECIMAL(14,4),
    "women_low" DECIMAL(14,4),
    "women_high" DECIMAL(14,4),
    "child_low" DECIMAL(14,4),
    "child_high" DECIMAL(14,4),

    CONSTRAINT "lab_test_parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_orders" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "appointment_id" INTEGER,
    "ordered_by_id" INTEGER NOT NULL,
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "note" VARCHAR(255),
    "status" "LabOrderStatus" NOT NULL DEFAULT 'UNPAID',
    "cancel_reason" VARCHAR(255),
    "paid_bill_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMP(3),

    CONSTRAINT "lab_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_order_tests" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "test_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "sample" "SampleType" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "lab_order_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_samples" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "order_id" INTEGER NOT NULL,
    "type" "SampleType" NOT NULL,
    "sample_no" INTEGER NOT NULL,
    "taken_by_id" INTEGER NOT NULL,
    "taken_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rejected_at" TIMESTAMP(3),
    "rejected_by_id" INTEGER,
    "reject_reason" VARCHAR(255),

    CONSTRAINT "lab_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_reports" (
    "id" SERIAL NOT NULL,
    "order_test_id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "reason" VARCHAR(255),
    "entered_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_results" (
    "id" SERIAL NOT NULL,
    "report_id" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "unit" VARCHAR(30) NOT NULL DEFAULT '',
    "value" VARCHAR(255) NOT NULL,
    "low" DECIMAL(14,4),
    "high" DECIMAL(14,4),
    "normal_text" VARCHAR(120),
    "flag" "ResultFlag",

    CONSTRAINT "lab_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lab_tests_hospital_id_name_key" ON "lab_tests"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "lab_test_parts_test_id_position_key" ON "lab_test_parts"("test_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "lab_orders_paid_bill_id_key" ON "lab_orders"("paid_bill_id");

-- CreateIndex
CREATE INDEX "lab_orders_hospital_id_status_idx" ON "lab_orders"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "lab_orders_patient_id_idx" ON "lab_orders"("patient_id");

-- CreateIndex
CREATE INDEX "lab_orders_appointment_id_idx" ON "lab_orders"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "lab_order_tests_order_id_test_id_key" ON "lab_order_tests"("order_id", "test_id");

-- CreateIndex
CREATE INDEX "lab_samples_order_id_idx" ON "lab_samples"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "lab_samples_hospital_id_sample_no_key" ON "lab_samples"("hospital_id", "sample_no");

-- CreateIndex
CREATE UNIQUE INDEX "lab_reports_order_test_id_version_key" ON "lab_reports"("order_test_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "lab_results_report_id_position_key" ON "lab_results"("report_id", "position");

-- AddForeignKey
ALTER TABLE "lab_tests" ADD CONSTRAINT "lab_tests_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_test_parts" ADD CONSTRAINT "lab_test_parts_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "lab_tests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_ordered_by_id_fkey" FOREIGN KEY ("ordered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_paid_bill_id_fkey" FOREIGN KEY ("paid_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_tests" ADD CONSTRAINT "lab_order_tests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_order_tests" ADD CONSTRAINT "lab_order_tests_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "lab_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_rejected_by_id_fkey" FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_order_test_id_fkey" FOREIGN KEY ("order_test_id") REFERENCES "lab_order_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_entered_by_id_fkey" FOREIGN KEY ("entered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "lab_reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "lab_tests" ADD CONSTRAINT "lab_tests_valid" CHECK ("price" >= 0);
ALTER TABLE "lab_test_parts" ADD CONSTRAINT "lab_test_parts_valid"
  CHECK ("men_low" <= "men_high" AND "women_low" <= "women_high" AND "child_low" <= "child_high");

-- Reports are medical records: only ever added, like consultations once finished.
CREATE TRIGGER "lab_reports_are_final" BEFORE UPDATE OR DELETE ON "lab_reports" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "lab_results_are_final" BEFORE UPDATE OR DELETE ON "lab_results" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();

-- A sample can be rejected once. Nothing else about it changes.
CREATE FUNCTION "refuse_sample_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."rejected_at" IS NOT NULL
     OR (NEW."order_id", NEW."type", NEW."sample_no", NEW."taken_by_id", NEW."taken_at")
        IS DISTINCT FROM (OLD."order_id", OLD."type", OLD."sample_no", OLD."taken_by_id", OLD."taken_at") THEN
    RAISE EXCEPTION 'A row in lab_samples is a medical record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "lab_samples_are_final" BEFORE UPDATE OR DELETE ON "lab_samples" FOR EACH ROW EXECUTE FUNCTION "refuse_sample_change"();

-- One good sample of each kind per order.
CREATE UNIQUE INDEX "lab_samples_one_in_use" ON "lab_samples" ("order_id", "type") WHERE "rejected_at" IS NULL;
