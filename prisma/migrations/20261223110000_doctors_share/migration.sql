-- The doctors' share of the fees: what part a doctor gets of the work they did themselves,
-- whose work each line of a bill was, and which lines a finished payroll has settled.
-- Nobody has a share until a hospital sets one, so nothing changes for those there are.

-- CreateEnum
CREATE TYPE "ShareKind" AS ENUM ('VISIT', 'EMERGENCY', 'OPERATION', 'ANAESTHETIC', 'EXAMINATION', 'SERVICE');

-- AlterTable
ALTER TABLE "admission_charges" ADD COLUMN     "carried_out_by_id" INTEGER,
ADD COLUMN     "order_study_id" INTEGER,
ADD COLUMN     "surgery_id" INTEGER;

-- AlterTable
ALTER TABLE "bill_lines" ADD COLUMN     "carried_out_by_id" INTEGER,
ADD COLUMN     "order_study_id" INTEGER,
ADD COLUMN     "surgery_id" INTEGER;

-- AlterTable
ALTER TABLE "imaging_reports" ADD COLUMN     "read_by_id" INTEGER;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "visit_doctor_id" INTEGER;

-- CreateTable
CREATE TABLE "doctor_share_terms" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "visit" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "emergency" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "operation" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "anaesthetic" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "examination" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "service" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_share_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doctor_share_lines" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "run_id" INTEGER NOT NULL,
    "doctor_id" INTEGER NOT NULL,
    "bill_line_id" INTEGER NOT NULL,
    "kind" "ShareKind" NOT NULL,
    "is_refund" BOOLEAN NOT NULL,
    "basis" DECIMAL(12,2) NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "share" DECIMAL(12,2) NOT NULL,
    "released_at" TIMESTAMP(3),

    CONSTRAINT "doctor_share_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_doctor_changes" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "bill_line_id" INTEGER,
    "charge_id" INTEGER,
    "doctor_id" INTEGER,
    "reason" VARCHAR(255),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_doctor_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "doctor_share_terms_user_id_effective_from_idx" ON "doctor_share_terms"("user_id", "effective_from");

-- CreateIndex
CREATE INDEX "doctor_share_terms_hospital_id_idx" ON "doctor_share_terms"("hospital_id");

-- CreateIndex
CREATE INDEX "doctor_share_lines_hospital_id_doctor_id_idx" ON "doctor_share_lines"("hospital_id", "doctor_id");

-- CreateIndex
CREATE INDEX "doctor_share_lines_run_id_idx" ON "doctor_share_lines"("run_id");

-- CreateIndex
CREATE INDEX "doctor_share_lines_bill_line_id_idx" ON "doctor_share_lines"("bill_line_id");

-- CreateIndex
CREATE INDEX "work_doctor_changes_hospital_id_idx" ON "work_doctor_changes"("hospital_id");

-- CreateIndex
CREATE INDEX "work_doctor_changes_bill_line_id_idx" ON "work_doctor_changes"("bill_line_id");

-- CreateIndex
CREATE INDEX "work_doctor_changes_charge_id_idx" ON "work_doctor_changes"("charge_id");

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_order_study_id_fkey" FOREIGN KEY ("order_study_id") REFERENCES "imaging_order_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_carried_out_by_id_fkey" FOREIGN KEY ("carried_out_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_visit_doctor_id_fkey" FOREIGN KEY ("visit_doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_reports" ADD CONSTRAINT "imaging_reports_read_by_id_fkey" FOREIGN KEY ("read_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_order_study_id_fkey" FOREIGN KEY ("order_study_id") REFERENCES "imaging_order_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_carried_out_by_id_fkey" FOREIGN KEY ("carried_out_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_terms" ADD CONSTRAINT "doctor_share_terms_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_terms" ADD CONSTRAINT "doctor_share_terms_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_terms" ADD CONSTRAINT "doctor_share_terms_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_lines" ADD CONSTRAINT "doctor_share_lines_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_lines" ADD CONSTRAINT "doctor_share_lines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_lines" ADD CONSTRAINT "doctor_share_lines_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_share_lines" ADD CONSTRAINT "doctor_share_lines_bill_line_id_fkey" FOREIGN KEY ("bill_line_id") REFERENCES "bill_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_bill_line_id_fkey" FOREIGN KEY ("bill_line_id") REFERENCES "bill_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_charge_id_fkey" FOREIGN KEY ("charge_id") REFERENCES "admission_charges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "doctor_share_terms" ADD CONSTRAINT "doctor_share_terms_percent" CHECK (
  "visit" BETWEEN 0 AND 100 AND "emergency" BETWEEN 0 AND 100 AND "operation" BETWEEN 0 AND 100
  AND "anaesthetic" BETWEEN 0 AND 100 AND "examination" BETWEEN 0 AND 100 AND "service" BETWEEN 0 AND 100
);
CREATE TRIGGER "doctor_share_terms_are_final" BEFORE UPDATE ON "doctor_share_terms" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- Nobody is paid twice for the same work, whatever else goes wrong.
CREATE UNIQUE INDEX "doctor_share_lines_once" ON "doctor_share_lines"("bill_line_id", "kind", "is_refund") WHERE "released_at" IS NULL;
ALTER TABLE "doctor_share_lines" ADD CONSTRAINT "doctor_share_lines_sign" CHECK (
  "percent" > 0 AND "percent" <= 100 AND (("is_refund" AND "basis" < 0 AND "share" <= 0) OR (NOT "is_refund" AND "basis" > 0 AND "share" >= 0))
);
CREATE TRIGGER "doctor_share_lines_are_final" BEFORE UPDATE OR DELETE ON "doctor_share_lines" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('released_at');

ALTER TABLE "work_doctor_changes" ADD CONSTRAINT "work_doctor_changes_of_one" CHECK (num_nonnulls("bill_line_id", "charge_id") = 1);
CREATE TRIGGER "work_doctor_changes_are_final" BEFORE UPDATE OR DELETE ON "work_doctor_changes" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_whose_work" CHECK (
  num_nonnulls("surgery_id", "order_study_id", "carried_out_by_id") <= 1 AND ("order_study_id" IS NULL OR "kind" = 'IMAGING') AND (num_nonnulls("surgery_id", "carried_out_by_id") = 0 OR "kind" = 'SERVICE')
);
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_whose_work" CHECK (
  num_nonnulls("surgery_id", "order_study_id", "carried_out_by_id") <= 1 AND ("order_study_id" IS NULL OR "kind" = 'IMAGING') AND (num_nonnulls("surgery_id", "carried_out_by_id") = 0 OR "kind" = 'SERVICE')
);

-- What is on the account of a stay now and will be billed later: the operation and the
-- examination behind it are known.
ALTER TABLE "admission_charges" DISABLE TRIGGER "admission_charges_are_final";
UPDATE "admission_charges" c SET "surgery_id" = s."id" FROM "surgeries" s
WHERE c."kind" = 'SERVICE' AND c."admission_id" = s."admission_id" AND c."request_key" = 'surgery-' || s."id";
UPDATE "admission_charges" c SET "order_study_id" = (
  SELECT MIN(s."id") FROM "imaging_order_studies" s WHERE s."order_id" = c."imaging_order_id" AND s."name" = c."description")
WHERE c."kind" = 'IMAGING' AND c."imaging_order_id" IS NOT NULL;
ALTER TABLE "admission_charges" ENABLE TRIGGER "admission_charges_are_final";

-- Whose work it was is part of what can't be changed about a charge: a correction is a row of its own.
CREATE OR REPLACE FUNCTION "refuse_charge_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."cancelled_at" IS NOT NULL
     OR (NEW."admission_id", NEW."kind", NEW."service_id", NEW."dispense_id", NEW."lab_order_id", NEW."imaging_order_id", NEW."surgery_id", NEW."order_study_id", NEW."carried_out_by_id", NEW."description", NEW."quantity", NEW."unit_price", NEW."tax_included")
        IS DISTINCT FROM (OLD."admission_id", OLD."kind", OLD."service_id", OLD."dispense_id", OLD."lab_order_id", OLD."imaging_order_id", OLD."surgery_id", OLD."order_study_id", OLD."carried_out_by_id", OLD."description", OLD."quantity", OLD."unit_price", OLD."tax_included") THEN
    RAISE EXCEPTION 'A row in admission_charges is a financial record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
