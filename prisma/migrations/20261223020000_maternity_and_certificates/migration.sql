-- CreateEnum
CREATE TYPE "PregnancyEnd" AS ENUM ('BIRTH', 'MISCARRIAGE', 'ENDED', 'MOVED', 'MISTAKE');

-- CreateEnum
CREATE TYPE "BabyPosition" AS ENUM ('HEAD_DOWN', 'BREECH', 'ACROSS', 'CHANGING');

-- CreateEnum
CREATE TYPE "Waters" AS ENUM ('NOT_BROKEN', 'CLEAR', 'GREEN', 'BLOODY', 'NONE_SEEN');

-- CreateEnum
CREATE TYPE "BirthWay" AS ENUM ('NORMAL', 'VACUUM', 'FORCEPS', 'BREECH', 'CAESAREAN_PLANNED', 'CAESAREAN_URGENT', 'OTHER');

-- CreateEnum
CREATE TYPE "BabyNoteKind" AS ENUM ('FEEDING', 'CHECK', 'OTHER');

-- CreateEnum
CREATE TYPE "CertificateKind" AS ENUM ('SICK_LEAVE', 'FIT', 'ATTENDED', 'BIRTH', 'DEATH', 'OTHER');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_certificate_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "pregnancies" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "due_on" DATE,
    "next_check_on" DATE,
    "ended_on" DATE,
    "ended_as" "PregnancyEnd",
    "request_key" VARCHAR(64) NOT NULL,
    "started_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pregnancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pregnancy_facts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "last_period_on" DATE,
    "scan_due_on" DATE,
    "scan_on" DATE,
    "babies" INTEGER NOT NULL DEFAULT 1,
    "pregnancies_before" INTEGER,
    "births_before" INTEGER,
    "living_children" INTEGER,
    "history" VARCHAR(1000),
    "risks" VARCHAR(1000),
    "reason" VARCHAR(255),
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pregnancy_facts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pregnancy_checks" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "vitals_id" INTEGER,
    "fundal_height" DECIMAL(3,1),
    "heartbeat" INTEGER,
    "heartbeat2" INTEGER,
    "position" "BabyPosition",
    "note" VARCHAR(1000),
    "next_on" DATE,
    "request_key" VARCHAR(64) NOT NULL,
    "checked_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "pregnancy_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "labour_readings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "taken_at" TIMESTAMP(3) NOT NULL,
    "dilatation" INTEGER,
    "contractions" INTEGER,
    "contraction_seconds" INTEGER,
    "heartbeat" INTEGER,
    "heartbeat2" INTEGER,
    "pulse" INTEGER,
    "systolic" INTEGER,
    "diastolic" INTEGER,
    "waters" "Waters",
    "note" VARCHAR(500),
    "request_key" VARCHAR(64) NOT NULL,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "labour_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "births" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "born_at" TIMESTAMP(3) NOT NULL,
    "way" "BirthWay" NOT NULL,
    "delivered_by" VARCHAR(160) NOT NULL,
    "blood_loss_ml" INTEGER,
    "complications" VARCHAR(1000),
    "corrects_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "births_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "babies" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "birth_id" INTEGER NOT NULL,
    "baby_no" INTEGER NOT NULL,
    "born_at" TIMESTAMP(3) NOT NULL,
    "sex" "Gender" NOT NULL,
    "is_alive" BOOLEAN NOT NULL,
    "weight" INTEGER,
    "length" DECIMAL(4,1),
    "head_size" DECIMAL(4,1),
    "apgar1" INTEGER,
    "apgar5" INTEGER,
    "apgar10" INTEGER,
    "condition" VARCHAR(500),
    "patient_id" INTEGER,
    "registered_at" TIMESTAMP(3),
    "registered_by_id" INTEGER,

    CONSTRAINT "babies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "baby_notes" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "baby_no" INTEGER NOT NULL,
    "kind" "BabyNoteKind" NOT NULL,
    "weight" INTEGER,
    "text" VARCHAR(1000) NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "baby_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pregnancy_endings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "pregnancy_id" INTEGER NOT NULL,
    "ended_as" "PregnancyEnd" NOT NULL,
    "day" DATE NOT NULL,
    "note" VARCHAR(1000),
    "ended_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "pregnancy_endings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "certificates" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "certificate_no" INTEGER NOT NULL,
    "code" VARCHAR(8) NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "CertificateKind" NOT NULL,
    "title" VARCHAR(160),
    "from_day" DATE,
    "to_day" DATE,
    "fit_for" VARCHAR(120),
    "text" VARCHAR(2000),
    "paper" JSONB NOT NULL,
    "baby_id" INTEGER,
    "death_id" INTEGER,
    "others_may_print" BOOLEAN NOT NULL DEFAULT false,
    "request_key" VARCHAR(64) NOT NULL,
    "issued_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pregnancies_hospital_id_ended_on_due_on_idx" ON "pregnancies"("hospital_id", "ended_on", "due_on");

-- CreateIndex
CREATE UNIQUE INDEX "pregnancies_patient_id_request_key_key" ON "pregnancies"("patient_id", "request_key");

-- CreateIndex
CREATE INDEX "pregnancy_facts_pregnancy_id_idx" ON "pregnancy_facts"("pregnancy_id");

-- CreateIndex
CREATE UNIQUE INDEX "pregnancy_checks_vitals_id_key" ON "pregnancy_checks"("vitals_id");

-- CreateIndex
CREATE UNIQUE INDEX "pregnancy_checks_pregnancy_id_request_key_key" ON "pregnancy_checks"("pregnancy_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "labour_readings_pregnancy_id_request_key_key" ON "labour_readings"("pregnancy_id", "request_key");

-- CreateIndex
CREATE INDEX "births_hospital_id_born_at_idx" ON "births"("hospital_id", "born_at");

-- CreateIndex
CREATE UNIQUE INDEX "births_corrects_id_key" ON "births"("corrects_id");

-- CreateIndex
CREATE UNIQUE INDEX "births_pregnancy_id_request_key_key" ON "births"("pregnancy_id", "request_key");

-- CreateIndex
CREATE INDEX "babies_patient_id_idx" ON "babies"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "babies_birth_id_baby_no_key" ON "babies"("birth_id", "baby_no");

-- CreateIndex
CREATE UNIQUE INDEX "baby_notes_pregnancy_id_request_key_key" ON "baby_notes"("pregnancy_id", "request_key");

-- CreateIndex
CREATE INDEX "pregnancy_endings_pregnancy_id_idx" ON "pregnancy_endings"("pregnancy_id");

-- CreateIndex
CREATE INDEX "certificates_patient_id_idx" ON "certificates"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_hospital_id_certificate_no_key" ON "certificates"("hospital_id", "certificate_no");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_hospital_id_code_key" ON "certificates"("hospital_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_hospital_id_request_key_key" ON "certificates"("hospital_id", "request_key");

-- AddForeignKey
ALTER TABLE "pregnancies" ADD CONSTRAINT "pregnancies_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancies" ADD CONSTRAINT "pregnancies_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancies" ADD CONSTRAINT "pregnancies_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_facts" ADD CONSTRAINT "pregnancy_facts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_facts" ADD CONSTRAINT "pregnancy_facts_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_facts" ADD CONSTRAINT "pregnancy_facts_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_vitals_id_fkey" FOREIGN KEY ("vitals_id") REFERENCES "vital_signs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labour_readings" ADD CONSTRAINT "labour_readings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labour_readings" ADD CONSTRAINT "labour_readings_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labour_readings" ADD CONSTRAINT "labour_readings_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labour_readings" ADD CONSTRAINT "labour_readings_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "births" ADD CONSTRAINT "births_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "births" ADD CONSTRAINT "births_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "births"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "births" ADD CONSTRAINT "births_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "births" ADD CONSTRAINT "births_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "births" ADD CONSTRAINT "births_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "babies" ADD CONSTRAINT "babies_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "babies" ADD CONSTRAINT "babies_birth_id_fkey" FOREIGN KEY ("birth_id") REFERENCES "births"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "babies" ADD CONSTRAINT "babies_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "babies" ADD CONSTRAINT "babies_registered_by_id_fkey" FOREIGN KEY ("registered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baby_notes" ADD CONSTRAINT "baby_notes_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baby_notes" ADD CONSTRAINT "baby_notes_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baby_notes" ADD CONSTRAINT "baby_notes_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_endings" ADD CONSTRAINT "pregnancy_endings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_endings" ADD CONSTRAINT "pregnancy_endings_pregnancy_id_fkey" FOREIGN KEY ("pregnancy_id") REFERENCES "pregnancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_endings" ADD CONSTRAINT "pregnancy_endings_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pregnancy_endings" ADD CONSTRAINT "pregnancy_endings_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_baby_id_fkey" FOREIGN KEY ("baby_id") REFERENCES "babies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_death_id_fkey" FOREIGN KEY ("death_id") REFERENCES "deaths"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

-- A pregnancy keeps whose it is and who wrote it down; the rest follows from the rows under it.
-- Only an unknown mother who turns out to be somebody takes hers along (is_joining_patients).
CREATE FUNCTION "refuse_pregnancy_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE'
     OR (NEW."hospital_id", NEW."patient_id", NEW."request_key", NEW."started_by_id", NEW."created_at")
        IS DISTINCT FROM (OLD."hospital_id", OLD."patient_id", OLD."request_key", OLD."started_by_id", OLD."created_at") THEN
    RAISE EXCEPTION 'A row in pregnancies is a medical record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "pregnancies_stay" BEFORE UPDATE OR DELETE ON "pregnancies" FOR EACH ROW EXECUTE FUNCTION "refuse_pregnancy_change"();
CREATE TRIGGER "pregnancy_facts_are_final" BEFORE UPDATE OR DELETE ON "pregnancy_facts" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "baby_notes_are_final" BEFORE UPDATE OR DELETE ON "baby_notes" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();

-- These can only be crossed out, once.
CREATE TRIGGER "pregnancy_checks_are_final" BEFORE UPDATE OR DELETE ON "pregnancy_checks" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "labour_readings_are_final" BEFORE UPDATE OR DELETE ON "labour_readings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "births_are_final" BEFORE UPDATE OR DELETE ON "births" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "pregnancy_endings_are_final" BEFORE UPDATE OR DELETE ON "pregnancy_endings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "certificates_are_final" BEFORE UPDATE OR DELETE ON "certificates" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
-- A baby is registered as a patient once.
CREATE TRIGGER "babies_are_final" BEFORE UPDATE OR DELETE ON "babies" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('patient_id', 'registered_at', 'registered_by_id');

-- One pregnancy at a time, one birth and one end for each that count.
CREATE UNIQUE INDEX "pregnancies_one_open" ON "pregnancies"("patient_id") WHERE "ended_on" IS NULL;
CREATE UNIQUE INDEX "births_one_each" ON "births"("pregnancy_id") WHERE "cancelled_at" IS NULL;
CREATE UNIQUE INDEX "pregnancy_endings_one_each" ON "pregnancy_endings"("pregnancy_id") WHERE "cancelled_at" IS NULL;

ALTER TABLE "pregnancies" ADD CONSTRAINT "pregnancies_ended" CHECK (("ended_on" IS NULL) = ("ended_as" IS NULL));
ALTER TABLE "pregnancy_checks" ADD CONSTRAINT "pregnancy_checks_cancelled" CHECK (num_nonnulls("cancelled_at", "cancelled_by_id", "cancel_reason") IN (0, 3));
ALTER TABLE "labour_readings" ADD CONSTRAINT "labour_readings_valid" CHECK (
  num_nonnulls("cancelled_at", "cancelled_by_id", "cancel_reason") IN (0, 3) AND "dilatation" BETWEEN 0 AND 10 AND (("systolic" IS NULL) = ("diastolic" IS NULL))
);
ALTER TABLE "births" ADD CONSTRAINT "births_cancelled" CHECK (num_nonnulls("cancelled_at", "cancelled_by_id", "cancel_reason") IN (0, 3));
ALTER TABLE "pregnancy_endings" ADD CONSTRAINT "pregnancy_endings_cancelled" CHECK (num_nonnulls("cancelled_at", "cancelled_by_id", "cancel_reason") IN (0, 3));
ALTER TABLE "babies" ADD CONSTRAINT "babies_valid" CHECK (
  "baby_no" > 0 AND "weight" > 0 AND "apgar1" BETWEEN 0 AND 10 AND "apgar5" BETWEEN 0 AND 10 AND "apgar10" BETWEEN 0 AND 10
  AND num_nonnulls("patient_id", "registered_at", "registered_by_id") IN (0, 3) AND ("is_alive" OR "patient_id" IS NULL)
);
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_valid" CHECK (
  num_nonnulls("cancelled_at", "cancelled_by_id", "cancel_reason") IN (0, 3)
  AND ("kind" = 'BIRTH') = ("baby_id" IS NOT NULL) AND ("kind" = 'DEATH') = ("death_id" IS NOT NULL)
  AND ("kind" <> 'SICK_LEAVE' OR ("from_day" IS NOT NULL AND "to_day" >= "from_day"))
  AND ("kind" <> 'OTHER' OR ("title" IS NOT NULL AND "text" IS NOT NULL))
);
