-- CreateEnum
CREATE TYPE "EmergencyArrival" AS ENUM ('WALKED', 'AMBULANCE', 'POLICE', 'REFERRED');

-- CreateEnum
CREATE TYPE "EmergencyOutcome" AS ENUM ('HOME', 'ADMITTED', 'REFERRED', 'LEFT_UNSEEN', 'AGAINST_ADVICE', 'DIED');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_emergency_no" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "is_unknown" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "began_unknown" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "joined_to_id" INTEGER;

-- AlterTable
ALTER TABLE "lab_orders" ADD COLUMN     "later_bill_id" INTEGER,
ADD COLUMN     "pay_later" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "imaging_orders" ADD COLUMN     "later_bill_id" INTEGER,
ADD COLUMN     "pay_later" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "emergency_setups" (
    "hospital_id" INTEGER NOT NULL,
    "minutes_1" INTEGER,
    "minutes_2" INTEGER,
    "minutes_3" INTEGER,
    "minutes_4" INTEGER,
    "minutes_5" INTEGER,
    "fee" DECIMAL(12,2),
    "places" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "emergency_setups_pkey" PRIMARY KEY ("hospital_id")
);

-- CreateTable
CREATE TABLE "emergency_visits" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "emergency_no" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "arrived_at" TIMESTAMP(3) NOT NULL,
    "came_by" "EmergencyArrival" NOT NULL,
    "trip_id" INTEGER,
    "brought_by" VARCHAR(160),
    "complaint" VARCHAR(255) NOT NULL,
    "is_police_case" BOOLEAN NOT NULL DEFAULT false,
    "police_no" VARCHAR(80),
    "rough_age" INTEGER,
    "place" VARCHAR(80),
    "priority" INTEGER,
    "appointment_id" INTEGER,
    "fee" DECIMAL(12,2),
    "seen_at" TIMESTAMP(3),
    "admission_id" INTEGER,
    "outcome" "EmergencyOutcome",
    "ended_at" TIMESTAMP(3),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_triages" (
    "id" SERIAL NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "priority" INTEGER NOT NULL,
    "note" VARCHAR(500),
    "vital_signs_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_triages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_doctors" (
    "id" SERIAL NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "doctor_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_doctors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_ends" (
    "id" SERIAL NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "outcome" "EmergencyOutcome" NOT NULL,
    "note" VARCHAR(255),
    "ended_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undone_at" TIMESTAMP(3),
    "undone_by_id" INTEGER,
    "undo_reason" VARCHAR(255),

    CONSTRAINT "emergency_ends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_changes" (
    "id" SERIAL NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "is_police_case" BOOLEAN NOT NULL,
    "police_no" VARCHAR(80),
    "brought_by" VARCHAR(160),
    "reason" VARCHAR(255),
    "changed_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_joins" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "from_patient_id" INTEGER NOT NULL,
    "to_patient_id" INTEGER NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "moved" JSONB NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_joins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ambulances" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "plate_no" VARCHAR(40) NOT NULL,
    "driver_name" VARCHAR(120),
    "driver_phone" VARCHAR(50),
    "note" VARCHAR(255),
    "is_in_service" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ambulance_trips" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "ambulance_id" INTEGER,
    "driver_name" VARCHAR(120),
    "caller_name" VARCHAR(120) NOT NULL,
    "caller_phone" VARCHAR(50),
    "pick_up" VARCHAR(255) NOT NULL,
    "destination" VARCHAR(255) NOT NULL,
    "comes_here" BOOLEAN NOT NULL DEFAULT false,
    "patient_id" INTEGER,
    "patient_name" VARCHAR(120),
    "note" VARCHAR(255),
    "asked_at" TIMESTAMP(3) NOT NULL,
    "left_at" TIMESTAMP(3),
    "reached_at" TIMESTAMP(3),
    "back_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),
    "paid_bill_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_trips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "emergency_visits_appointment_id_key" ON "emergency_visits"("appointment_id");

-- CreateIndex
CREATE INDEX "emergency_visits_hospital_id_ended_at_idx" ON "emergency_visits"("hospital_id", "ended_at");

-- CreateIndex
CREATE INDEX "emergency_visits_hospital_id_arrived_at_idx" ON "emergency_visits"("hospital_id", "arrived_at");

-- CreateIndex
CREATE INDEX "emergency_visits_patient_id_idx" ON "emergency_visits"("patient_id");

-- CreateIndex
CREATE INDEX "emergency_visits_trip_id_idx" ON "emergency_visits"("trip_id");

-- CreateIndex
CREATE INDEX "emergency_visits_admission_id_idx" ON "emergency_visits"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_visits_hospital_id_emergency_no_key" ON "emergency_visits"("hospital_id", "emergency_no");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_visits_hospital_id_request_key_key" ON "emergency_visits"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_triages_vital_signs_id_key" ON "emergency_triages"("vital_signs_id");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_triages_visit_id_request_key_key" ON "emergency_triages"("visit_id", "request_key");

-- CreateIndex
CREATE INDEX "emergency_doctors_visit_id_idx" ON "emergency_doctors"("visit_id");

-- CreateIndex
CREATE INDEX "emergency_doctors_doctor_id_idx" ON "emergency_doctors"("doctor_id");

-- CreateIndex
CREATE INDEX "emergency_ends_visit_id_idx" ON "emergency_ends"("visit_id");

-- CreateIndex
CREATE INDEX "emergency_changes_visit_id_idx" ON "emergency_changes"("visit_id");

-- CreateIndex
CREATE INDEX "patient_joins_to_patient_id_idx" ON "patient_joins"("to_patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "ambulances_hospital_id_plate_no_key" ON "ambulances"("hospital_id", "plate_no");

-- CreateIndex
CREATE UNIQUE INDEX "ambulance_trips_paid_bill_id_key" ON "ambulance_trips"("paid_bill_id");

-- CreateIndex
CREATE INDEX "ambulance_trips_hospital_id_asked_at_idx" ON "ambulance_trips"("hospital_id", "asked_at");

-- CreateIndex
CREATE INDEX "ambulance_trips_patient_id_idx" ON "ambulance_trips"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "ambulance_trips_hospital_id_request_key_key" ON "ambulance_trips"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "lab_orders_later_bill_id_idx" ON "lab_orders"("later_bill_id");

-- CreateIndex
CREATE INDEX "imaging_orders_later_bill_id_idx" ON "imaging_orders"("later_bill_id");

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_joined_to_id_fkey" FOREIGN KEY ("joined_to_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_later_bill_id_fkey" FOREIGN KEY ("later_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_orders" ADD CONSTRAINT "imaging_orders_later_bill_id_fkey" FOREIGN KEY ("later_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_setups" ADD CONSTRAINT "emergency_setups_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "ambulance_trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_triages" ADD CONSTRAINT "emergency_triages_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "emergency_visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_triages" ADD CONSTRAINT "emergency_triages_vital_signs_id_fkey" FOREIGN KEY ("vital_signs_id") REFERENCES "vital_signs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_triages" ADD CONSTRAINT "emergency_triages_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_doctors" ADD CONSTRAINT "emergency_doctors_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "emergency_visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_doctors" ADD CONSTRAINT "emergency_doctors_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_ends" ADD CONSTRAINT "emergency_ends_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "emergency_visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_ends" ADD CONSTRAINT "emergency_ends_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_ends" ADD CONSTRAINT "emergency_ends_undone_by_id_fkey" FOREIGN KEY ("undone_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_changes" ADD CONSTRAINT "emergency_changes_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "emergency_visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_changes" ADD CONSTRAINT "emergency_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_joins" ADD CONSTRAINT "patient_joins_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_joins" ADD CONSTRAINT "patient_joins_from_patient_id_fkey" FOREIGN KEY ("from_patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_joins" ADD CONSTRAINT "patient_joins_to_patient_id_fkey" FOREIGN KEY ("to_patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_joins" ADD CONSTRAINT "patient_joins_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulances" ADD CONSTRAINT "ambulances_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_ambulance_id_fkey" FOREIGN KEY ("ambulance_id") REFERENCES "ambulances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_paid_bill_id_fkey" FOREIGN KEY ("paid_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "emergency_setups" ADD CONSTRAINT "emergency_setups_valid" CHECK (
  "minutes_1" BETWEEN 0 AND 1440 AND "minutes_2" BETWEEN 0 AND 1440 AND "minutes_3" BETWEEN 0 AND 1440
  AND "minutes_4" BETWEEN 0 AND 1440 AND "minutes_5" BETWEEN 0 AND 1440 AND "fee" >= 0
);
ALTER TABLE "emergency_visits" ADD CONSTRAINT "emergency_visits_valid" CHECK (
  "priority" BETWEEN 1 AND 5 AND "fee" >= 0 AND "rough_age" BETWEEN 0 AND 120
  AND ("outcome" IS NULL) = ("ended_at" IS NULL)
  AND ("appointment_id" IS NULL OR "seen_at" IS NOT NULL)
);
ALTER TABLE "emergency_triages" ADD CONSTRAINT "emergency_triages_valid" CHECK ("priority" BETWEEN 1 AND 5);
CREATE UNIQUE INDEX "emergency_visits_one_open" ON "emergency_visits" ("patient_id") WHERE "ended_at" IS NULL;
CREATE UNIQUE INDEX "emergency_ends_one_stands" ON "emergency_ends" ("visit_id") WHERE "undone_at" IS NULL;

-- One place at a time. Times go forward.
CREATE UNIQUE INDEX "ambulance_trips_one_at_a_time" ON "ambulance_trips" ("ambulance_id") WHERE "back_at" IS NULL AND "cancelled_at" IS NULL;
ALTER TABLE "ambulance_trips" ADD CONSTRAINT "ambulance_trips_valid" CHECK (
  ("left_at" IS NULL OR "ambulance_id" IS NOT NULL)
  AND ("reached_at" IS NULL OR "reached_at" >= "left_at") AND ("reached_at" IS NULL OR "left_at" IS NOT NULL)
  AND ("back_at" IS NULL OR "left_at" IS NOT NULL) AND ("back_at" IS NULL OR "back_at" >= COALESCE("reached_at", "left_at"))
  AND ("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL)
);

ALTER TABLE "patients" ADD CONSTRAINT "patients_joined_elsewhere" CHECK ("joined_to_id" <> "id");

-- An unknown patient turns out to be somebody we know: what was written moves to the
-- right record word for word. Only the join itself may do that (patientJoin.service.js),
-- by naming itself for the length of its transaction, and only `patient_id` may change.
CREATE FUNCTION "is_joining_patients"(was JSONB, now_is JSONB) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('hms.joining_patients', true), '') = 'on' AND now_is IS NOT NULL
     AND was ? 'patient_id' AND (was - 'patient_id') = (now_is - 'patient_id')
$$;

-- The rules as they were, with that one exception.
CREATE OR REPLACE FUNCTION "refuse_medical_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'A row in % is a medical record and cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE OR REPLACE FUNCTION "refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'A row in % is a financial record and cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE OR REPLACE FUNCTION "refuse_stock_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'A row in % is a stock record and cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE OR REPLACE FUNCTION "only_close_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' OR to_jsonb(OLD) ->> TG_ARGV[0] IS NOT NULL
     OR (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'A row in % cannot be changed or deleted, only closed once', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "emergency_triages_are_final" BEFORE UPDATE OR DELETE ON "emergency_triages" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "emergency_doctors_are_final" BEFORE UPDATE OR DELETE ON "emergency_doctors" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "emergency_ends_are_final" BEFORE UPDATE OR DELETE ON "emergency_ends" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('undone_at', 'undone_by_id', 'undo_reason');
CREATE TRIGGER "emergency_changes_are_final" BEFORE UPDATE OR DELETE ON "emergency_changes" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "patient_joins_are_final" BEFORE UPDATE OR DELETE ON "patient_joins" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
