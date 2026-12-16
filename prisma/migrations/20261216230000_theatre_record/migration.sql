-- CreateEnum
CREATE TYPE "CountPhase" AS ENUM ('FIRST', 'CLOSING', 'FINAL');

-- CreateEnum
CREATE TYPE "TheatreRole" AS ENUM ('ASSISTANT', 'SCRUB_NURSE', 'RUNNING_NURSE', 'ANAESTHETIC_HELPER', 'PERFUSIONIST', 'OTHER');

-- AlterEnum
ALTER TYPE "WarningKind" ADD VALUE 'AIRWAY';

-- AlterTable
ALTER TABLE "surgeries" ADD COLUMN     "recovery_note" VARCHAR(255);

-- CreateTable
CREATE TABLE "surgery_counts" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "phase" "CountPhase" NOT NULL,
    "items" JSONB NOT NULL,
    "agrees" BOOLEAN NOT NULL,
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "counted_by_id" INTEGER NOT NULL,
    "counted_with_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surgery_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_members" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "role" "TheatreRole" NOT NULL,
    "user_id" INTEGER,
    "name" VARCHAR(120) NOT NULL,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "removed_by_id" INTEGER,

    CONSTRAINT "surgery_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_implants" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "maker" VARCHAR(120),
    "product_code" VARCHAR(80),
    "batch_no" VARCHAR(80),
    "serial_no" VARCHAR(80),
    "expires_on" DATE,
    "place" VARCHAR(120),
    "request_key" VARCHAR(64) NOT NULL,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "removed_by_id" INTEGER,
    "remove_reason" VARCHAR(255),

    CONSTRAINT "surgery_implants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_samples" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lab_order_id" INTEGER,
    "removed_at" TIMESTAMP(3),
    "removed_by_id" INTEGER,
    "remove_reason" VARCHAR(255),

    CONSTRAINT "surgery_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_readings" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "taken_at" TIMESTAMP(3) NOT NULL,
    "systolic" INTEGER,
    "diastolic" INTEGER,
    "pulse" INTEGER,
    "oxygen" INTEGER,
    "respiration" INTEGER,
    "carbon_dioxide" INTEGER,
    "temperature" DECIMAL(4,1),
    "pain" INTEGER,
    "score" JSONB,
    "score_total" INTEGER,
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "surgery_readings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "surgery_counts_surgery_id_request_key_key" ON "surgery_counts"("surgery_id", "request_key");

-- CreateIndex
CREATE INDEX "surgery_members_surgery_id_idx" ON "surgery_members"("surgery_id");

-- CreateIndex
CREATE INDEX "surgery_members_user_id_idx" ON "surgery_members"("user_id");

-- CreateIndex
CREATE INDEX "surgery_implants_hospital_id_batch_no_idx" ON "surgery_implants"("hospital_id", "batch_no");

-- CreateIndex
CREATE INDEX "surgery_implants_hospital_id_serial_no_idx" ON "surgery_implants"("hospital_id", "serial_no");

-- CreateIndex
CREATE UNIQUE INDEX "surgery_implants_surgery_id_request_key_key" ON "surgery_implants"("surgery_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "surgery_samples_surgery_id_request_key_key" ON "surgery_samples"("surgery_id", "request_key");

-- CreateIndex
CREATE INDEX "surgery_readings_surgery_id_taken_at_idx" ON "surgery_readings"("surgery_id", "taken_at");

-- CreateIndex
CREATE UNIQUE INDEX "surgery_readings_surgery_id_request_key_key" ON "surgery_readings"("surgery_id", "request_key");

-- AddForeignKey
ALTER TABLE "surgery_counts" ADD CONSTRAINT "surgery_counts_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_counts" ADD CONSTRAINT "surgery_counts_counted_by_id_fkey" FOREIGN KEY ("counted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_counts" ADD CONSTRAINT "surgery_counts_counted_with_id_fkey" FOREIGN KEY ("counted_with_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_members" ADD CONSTRAINT "surgery_members_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_members" ADD CONSTRAINT "surgery_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_members" ADD CONSTRAINT "surgery_members_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_members" ADD CONSTRAINT "surgery_members_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_implants" ADD CONSTRAINT "surgery_implants_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_implants" ADD CONSTRAINT "surgery_implants_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_implants" ADD CONSTRAINT "surgery_implants_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_implants" ADD CONSTRAINT "surgery_implants_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_samples" ADD CONSTRAINT "surgery_samples_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_samples" ADD CONSTRAINT "surgery_samples_lab_order_id_fkey" FOREIGN KEY ("lab_order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_samples" ADD CONSTRAINT "surgery_samples_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_samples" ADD CONSTRAINT "surgery_samples_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_readings" ADD CONSTRAINT "surgery_readings_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_readings" ADD CONSTRAINT "surgery_readings_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_readings" ADD CONSTRAINT "surgery_readings_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Counts are made by two people and never changed.
ALTER TABLE "surgery_counts" ADD CONSTRAINT "surgery_counts_two_people" CHECK ("counted_by_id" <> "counted_with_id");
CREATE TRIGGER "surgery_counts_are_final" BEFORE UPDATE OR DELETE ON "surgery_counts" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();

-- The rest of the theatre record can only be crossed out, once, with the line still there.
CREATE TRIGGER "surgery_members_are_final" BEFORE UPDATE OR DELETE ON "surgery_members" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('removed_at', 'removed_by_id');
CREATE TRIGGER "surgery_implants_are_final" BEFORE UPDATE OR DELETE ON "surgery_implants" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('removed_at', 'removed_by_id', 'remove_reason');
CREATE TRIGGER "surgery_samples_are_final" BEFORE UPDATE OR DELETE ON "surgery_samples" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('removed_at', 'removed_by_id', 'remove_reason', 'lab_order_id');
CREATE TRIGGER "surgery_readings_are_final" BEFORE UPDATE OR DELETE ON "surgery_readings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');

-- One person has one part, and what went to the lab can't be crossed out.
CREATE UNIQUE INDEX "surgery_members_once" ON "surgery_members"("surgery_id", "user_id") WHERE "removed_at" IS NULL;
ALTER TABLE "surgery_samples" ADD CONSTRAINT "surgery_samples_sent_or_removed" CHECK ("lab_order_id" IS NULL OR "removed_at" IS NULL);
ALTER TABLE "surgery_readings" ADD CONSTRAINT "surgery_readings_score" CHECK (("score" IS NULL) = ("score_total" IS NULL) AND "score_total" BETWEEN 0 AND 10);
