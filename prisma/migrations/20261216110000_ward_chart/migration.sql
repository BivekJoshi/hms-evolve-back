-- CreateEnum
CREATE TYPE "MedicineOutcome" AS ENUM ('GIVEN', 'HELD', 'REFUSED');

-- CreateEnum
CREATE TYPE "FluidKind" AS ENUM ('ORAL', 'DRIP', 'BLOOD', 'TUBE', 'OTHER_IN', 'URINE', 'VOMIT', 'DRAIN', 'STOOL', 'OTHER_OUT');

-- CreateEnum
CREATE TYPE "NursingNoteKind" AS ENUM ('NOTE', 'HANDOVER', 'WOUND');

-- AlterTable
ALTER TABLE "admissions" ADD COLUMN     "readings_every" INTEGER;

-- AlterTable
ALTER TABLE "vital_signs" ADD COLUMN     "pain" INTEGER,
ADD COLUMN     "respiration" INTEGER;

-- CreateTable
CREATE TABLE "ward_medicines" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "prescribed_id" INTEGER NOT NULL,
    "outcome" "MedicineOutcome" NOT NULL,
    "dose" VARCHAR(120),
    "note" VARCHAR(255),
    "given_at" TIMESTAMP(3) NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "ward_medicines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medicine_stops" (
    "prescribed_id" INTEGER NOT NULL,
    "reason" VARCHAR(255),
    "stopped_by_id" INTEGER NOT NULL,
    "stopped_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medicine_stops_pkey" PRIMARY KEY ("prescribed_id")
);

-- CreateTable
CREATE TABLE "fluid_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "kind" "FluidKind" NOT NULL,
    "amount_ml" INTEGER NOT NULL,
    "measured_at" TIMESTAMP(3) NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "fluid_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nursing_notes" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "kind" "NursingNoteKind" NOT NULL DEFAULT 'NOTE',
    "text" TEXT NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nursing_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "care_plans" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "problem" VARCHAR(255) NOT NULL,
    "goal" VARCHAR(255),
    "actions" VARCHAR(1000) NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "started_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "outcome" VARCHAR(255),

    CONSTRAINT "care_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ward_medicines_prescribed_id_given_at_idx" ON "ward_medicines"("prescribed_id", "given_at");

-- CreateIndex
CREATE UNIQUE INDEX "ward_medicines_admission_id_request_key_key" ON "ward_medicines"("admission_id", "request_key");

-- CreateIndex
CREATE INDEX "fluid_entries_admission_id_measured_at_idx" ON "fluid_entries"("admission_id", "measured_at");

-- CreateIndex
CREATE UNIQUE INDEX "fluid_entries_admission_id_request_key_key" ON "fluid_entries"("admission_id", "request_key");

-- CreateIndex
CREATE INDEX "nursing_notes_admission_id_kind_id_idx" ON "nursing_notes"("admission_id", "kind", "id");

-- CreateIndex
CREATE UNIQUE INDEX "nursing_notes_admission_id_request_key_key" ON "nursing_notes"("admission_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "care_plans_admission_id_request_key_key" ON "care_plans"("admission_id", "request_key");

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_prescribed_id_fkey" FOREIGN KEY ("prescribed_id") REFERENCES "prescribed_medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_stops" ADD CONSTRAINT "medicine_stops_prescribed_id_fkey" FOREIGN KEY ("prescribed_id") REFERENCES "prescribed_medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_stops" ADD CONSTRAINT "medicine_stops_stopped_by_id_fkey" FOREIGN KEY ("stopped_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nursing_notes" ADD CONSTRAINT "nursing_notes_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "admissions" ADD CONSTRAINT "admissions_readings_valid" CHECK ("readings_every" BETWEEN 1 AND 24);
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_more_valid" CHECK ("respiration" > 0 AND "pain" BETWEEN 0 AND 10);
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_valid" CHECK (
  ("outcome" = 'GIVEN' OR "note" IS NOT NULL) AND (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL))
);
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_valid" CHECK ("amount_ml" > 0 AND (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL)));
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_valid" CHECK (("ended_at" IS NULL) = ("ended_by_id" IS NULL));

CREATE TRIGGER "nursing_notes_are_final" BEFORE UPDATE OR DELETE ON "nursing_notes" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "medicine_stops_are_final" BEFORE UPDATE OR DELETE ON "medicine_stops" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();

-- For records that can be closed once, and not changed otherwise. The arguments are
-- the columns that closing fills in; the first one says whether it is closed.
CREATE FUNCTION "only_close_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR to_jsonb(OLD) ->> TG_ARGV[0] IS NOT NULL
     OR (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'A row in % is a medical record and cannot be changed or deleted', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ward_medicines_are_final" BEFORE UPDATE OR DELETE ON "ward_medicines" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "fluid_entries_are_final" BEFORE UPDATE OR DELETE ON "fluid_entries" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "care_plans_are_final" BEFORE UPDATE OR DELETE ON "care_plans" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id', 'outcome');
