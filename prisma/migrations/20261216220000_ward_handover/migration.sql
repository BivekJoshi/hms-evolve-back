-- CreateEnum
CREATE TYPE "BedUrgency" AS ENUM ('ROUTINE', 'URGENT', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "StayOutcome" AS ENUM ('HOME', 'REFERRED', 'AGAINST_ADVICE', 'LEFT', 'DIED');

-- AlterTable
ALTER TABLE "admissions" ADD COLUMN     "expected_days" INTEGER,
ADD COLUMN     "home_on" DATE,
ADD COLUMN     "outcome" "StayOutcome",
ADD COLUMN     "outcome_note" VARCHAR(255),
ADD COLUMN     "urgency" "BedUrgency" NOT NULL DEFAULT 'ROUTINE';

-- CreateTable
CREATE TABLE "patient_nurses" (
    "id" SERIAL NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "nurse_id" INTEGER NOT NULL,
    "given_by_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "patient_nurses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ward_handovers" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "ward_id" INTEGER NOT NULL,
    "note" VARCHAR(1000),
    "late_reason" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "given_by_id" INTEGER NOT NULL,
    "given_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taken_by_id" INTEGER,
    "taken_at" TIMESTAMP(3),

    CONSTRAINT "ward_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ward_handover_lines" (
    "id" SERIAL NOT NULL,
    "handover_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "bed_name" VARCHAR(30) NOT NULL,
    "late_doses" TEXT[],
    "reading_due_at" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "ward_handover_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patient_nurses_admission_id_idx" ON "patient_nurses"("admission_id");

-- CreateIndex
CREATE INDEX "patient_nurses_nurse_id_ended_at_idx" ON "patient_nurses"("nurse_id", "ended_at");

-- CreateIndex
CREATE INDEX "ward_handovers_ward_id_id_idx" ON "ward_handovers"("ward_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ward_handovers_hospital_id_request_key_key" ON "ward_handovers"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "ward_handover_lines_admission_id_idx" ON "ward_handover_lines"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "ward_handover_lines_handover_id_admission_id_key" ON "ward_handover_lines"("handover_id", "admission_id");

-- AddForeignKey
ALTER TABLE "patient_nurses" ADD CONSTRAINT "patient_nurses_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_nurses" ADD CONSTRAINT "patient_nurses_nurse_id_fkey" FOREIGN KEY ("nurse_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_nurses" ADD CONSTRAINT "patient_nurses_given_by_id_fkey" FOREIGN KEY ("given_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_given_by_id_fkey" FOREIGN KEY ("given_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handover_lines" ADD CONSTRAINT "ward_handover_lines_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "ward_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_handover_lines" ADD CONSTRAINT "ward_handover_lines_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "admissions" ADD CONSTRAINT "admissions_expected_days" CHECK ("expected_days" BETWEEN 1 AND 365);

-- One nurse at a time, and each turn closes once.
CREATE UNIQUE INDEX "patient_nurses_one_at_a_time" ON "patient_nurses"("admission_id") WHERE "ended_at" IS NULL;
CREATE TRIGGER "patient_nurses_are_final" BEFORE UPDATE OR DELETE ON "patient_nurses" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at');

-- Given by one person, taken by another, and not changed afterwards.
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_taken" CHECK (("taken_at" IS NULL) = ("taken_by_id" IS NULL));
ALTER TABLE "ward_handovers" ADD CONSTRAINT "ward_handovers_two_people" CHECK ("taken_by_id" <> "given_by_id");
CREATE TRIGGER "ward_handovers_are_final" BEFORE UPDATE OR DELETE ON "ward_handovers" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('taken_at', 'taken_by_id');
CREATE TRIGGER "ward_handover_lines_are_final" BEFORE UPDATE OR DELETE ON "ward_handover_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
