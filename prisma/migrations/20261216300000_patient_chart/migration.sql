-- CreateEnum
CREATE TYPE "CarePlanEntryKind" AS ENUM ('REVIEW', 'HOLD', 'RESUME');

-- CreateEnum
CREATE TYPE "CarePlanProgress" AS ENUM ('BETTER', 'SAME', 'WORSE');

-- CreateEnum
CREATE TYPE "PatientNoteKind" AS ENUM ('PHONE', 'RESULTS', 'FAMILY', 'PLAN', 'OTHER');

-- DropIndex
DROP INDEX "care_plans_admission_id_request_key_key";

-- DropIndex
DROP INDEX "vital_signs_patient_id_idx";

-- AlterTable
ALTER TABLE "care_plans" ADD COLUMN     "patient_id" INTEGER,
ADD COLUMN     "review_on" DATE,
ALTER COLUMN "admission_id" DROP NOT NULL;

-- The patient of every plan there is. Its trigger lets nothing but the end be written.
ALTER TABLE "care_plans" DISABLE TRIGGER "care_plans_are_final";
UPDATE "care_plans" SET "patient_id" = a."patient_id" FROM "admissions" a WHERE a."id" = "care_plans"."admission_id";
ALTER TABLE "care_plans" ENABLE TRIGGER "care_plans_are_final";
ALTER TABLE "care_plans" ALTER COLUMN "patient_id" SET NOT NULL;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "blood_group" VARCHAR(3),
ADD COLUMN     "email" VARCHAR(255),
ADD COLUMN     "national_id" VARCHAR(40);

-- AlterTable
ALTER TABLE "vital_signs" ADD COLUMN     "correct_reason" VARCHAR(255),
ADD COLUMN     "corrected_at" TIMESTAMP(3),
ADD COLUMN     "corrects_id" INTEGER,
ADD COLUMN     "height" DECIMAL(4,1);

-- CreateTable
CREATE TABLE "care_plan_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "care_plan_id" INTEGER NOT NULL,
    "kind" "CarePlanEntryKind" NOT NULL,
    "progress" "CarePlanProgress",
    "text" VARCHAR(1000),
    "next_review_on" DATE,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_plan_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_notes" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "PatientNoteKind" NOT NULL DEFAULT 'OTHER',
    "text" TEXT NOT NULL,
    "is_nursing" BOOLEAN NOT NULL,
    "adds_to_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "care_plan_entries_care_plan_id_idx" ON "care_plan_entries"("care_plan_id");

-- CreateIndex
CREATE INDEX "patient_notes_adds_to_id_idx" ON "patient_notes"("adds_to_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_notes_patient_id_request_key_key" ON "patient_notes"("patient_id", "request_key");

-- CreateIndex
CREATE INDEX "care_plans_admission_id_idx" ON "care_plans"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "care_plans_patient_id_request_key_key" ON "care_plans"("patient_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "patients_hospital_id_national_id_key" ON "patients"("hospital_id", "national_id");

-- CreateIndex
CREATE UNIQUE INDEX "vital_signs_corrects_id_key" ON "vital_signs"("corrects_id");

-- CreateIndex
CREATE INDEX "vital_signs_patient_id_created_at_idx" ON "vital_signs"("patient_id", "created_at");

-- AddForeignKey
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "vital_signs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plan_entries" ADD CONSTRAINT "care_plan_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plan_entries" ADD CONSTRAINT "care_plan_entries_care_plan_id_fkey" FOREIGN KEY ("care_plan_id") REFERENCES "care_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plan_entries" ADD CONSTRAINT "care_plan_entries_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_notes" ADD CONSTRAINT "patient_notes_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_notes" ADD CONSTRAINT "patient_notes_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_notes" ADD CONSTRAINT "patient_notes_adds_to_id_fkey" FOREIGN KEY ("adds_to_id") REFERENCES "patient_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_notes" ADD CONSTRAINT "patient_notes_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "patients" ADD CONSTRAINT "patients_blood_group" CHECK ("blood_group" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'));

-- Readings can also be taken outside a visit and a stay, but still not in both.
ALTER TABLE "vital_signs" DROP CONSTRAINT "vital_signs_belong";
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_belong" CHECK ("appointment_id" IS NULL OR "admission_id" IS NULL);
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_height" CHECK ("height" > 0);
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_correction" CHECK (
  ("corrects_id" IS NULL) = ("corrected_at" IS NULL) AND ("corrects_id" IS NULL) = ("correct_reason" IS NULL) AND "corrects_id" <> "id"
);

ALTER TABLE "care_plan_entries" ADD CONSTRAINT "care_plan_entries_valid" CHECK (
  ("kind" = 'RESUME' OR "text" IS NOT NULL) AND ("kind" = 'REVIEW' OR "progress" IS NULL)
);
CREATE TRIGGER "care_plan_entries_are_final" BEFORE UPDATE OR DELETE ON "care_plan_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "patient_notes_are_final" BEFORE UPDATE OR DELETE ON "patient_notes" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
