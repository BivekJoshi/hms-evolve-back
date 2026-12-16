-- CreateEnum
CREATE TYPE "WriteOffKind" AS ENUM ('EXPIRED', 'DAMAGED', 'RECALLED', 'SENT_BACK', 'MISSING', 'OTHER');

-- CreateEnum
CREATE TYPE "WriteOffStatus" AS ENUM ('WAITING', 'APPROVED', 'REFUSED');

-- CreateEnum
CREATE TYPE "LeavingStep" AS ENUM ('LINES_OUT', 'MEDICINES_BACK', 'EXPLAINED', 'PAPERS_GIVEN', 'BELONGINGS');

-- CreateEnum
CREATE TYPE "StaffPaperKind" AS ENUM ('REGISTRATION', 'QUALIFICATION', 'TRAINING', 'CONTRACT', 'IDENTITY', 'INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "LicenceKind" AS ENUM ('HOSPITAL', 'PHARMACY', 'LABORATORY', 'RADIOLOGY', 'CONTROLLED_MEDICINES', 'BLOOD_BANK', 'WASTE', 'FIRE_SAFETY', 'OTHER');

-- CreateEnum
CREATE TYPE "LicenceEnd" AS ENUM ('RENEWED', 'SUSPENDED', 'CANCELLED', 'GIVEN_UP', 'MISTAKE');

-- CreateEnum
CREATE TYPE "ReviewResult" AS ENUM ('FINE', 'TALKED', 'CHANGED', 'REPORTED');

-- AlterTable
ALTER TABLE "admission_charges" ADD COLUMN     "medicine_id" INTEGER;

-- AlterTable
ALTER TABLE "admissions" ADD COLUMN     "open_at_leaving" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "dispenses" ADD COLUMN     "rest_of_id" INTEGER;

-- AlterTable
ALTER TABLE "stock_batches" ADD COLUMN     "held" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "write_offs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "kind" "WriteOffKind" NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "status" "WriteOffStatus" NOT NULL DEFAULT 'WAITING',
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" INTEGER,
    "decided_at" TIMESTAMP(3),
    "refuse_reason" VARCHAR(255),
    "movement_id" INTEGER,

    CONSTRAINT "write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "disposals" (
    "write_off_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "how" VARCHAR(160) NOT NULL,
    "certificate_no" VARCHAR(60),
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "disposals_pkey" PRIMARY KEY ("write_off_id")
);

-- CreateTable
CREATE TABLE "leaving_checks" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "step" "LeavingStep" NOT NULL,
    "note" VARCHAR(255),
    "given" INTEGER,
    "returned" INTEGER,
    "done_by_id" INTEGER NOT NULL,
    "done_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undone_by_id" INTEGER,
    "undone_at" TIMESTAMP(3),

    CONSTRAINT "leaving_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_papers" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" "StaffPaperKind" NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "valid_until" DATE,
    "note" VARCHAR(255),
    "file_key" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by_id" INTEGER,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "staff_papers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hospital_licences" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "kind" "LicenceKind" NOT NULL,
    "number" VARCHAR(60) NOT NULL,
    "authority" VARCHAR(160) NOT NULL,
    "issued_on" DATE NOT NULL,
    "expires_on" DATE,
    "note" VARCHAR(255),
    "file_key" VARCHAR(255),
    "mime_type" VARCHAR(100),
    "file_size" INTEGER,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_as" "LicenceEnd",
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "end_note" VARCHAR(255),

    CONSTRAINT "hospital_licences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "consultation_id" INTEGER,
    "dispense_id" INTEGER,
    "ward_medicine_id" INTEGER,
    "controlled_entry_id" INTEGER,
    "result" "ReviewResult" NOT NULL,
    "note" VARCHAR(500),
    "reviewed_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "write_offs_movement_id_key" ON "write_offs"("movement_id");

-- CreateIndex
CREATE INDEX "write_offs_hospital_id_status_id_idx" ON "write_offs"("hospital_id", "status", "id");

-- CreateIndex
CREATE INDEX "write_offs_batch_id_idx" ON "write_offs"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "write_offs_hospital_id_request_key_key" ON "write_offs"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "leaving_checks_admission_id_idx" ON "leaving_checks"("admission_id");

-- CreateIndex
CREATE INDEX "staff_papers_user_id_idx" ON "staff_papers"("user_id");

-- CreateIndex
CREATE INDEX "staff_papers_hospital_id_valid_until_idx" ON "staff_papers"("hospital_id", "valid_until");

-- CreateIndex
CREATE INDEX "hospital_licences_hospital_id_ended_at_idx" ON "hospital_licences"("hospital_id", "ended_at");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_consultation_id_key" ON "reviews"("consultation_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_dispense_id_key" ON "reviews"("dispense_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_ward_medicine_id_key" ON "reviews"("ward_medicine_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_controlled_entry_id_key" ON "reviews"("controlled_entry_id");

-- CreateIndex
CREATE INDEX "reviews_hospital_id_id_idx" ON "reviews"("hospital_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dispenses_rest_of_id_key" ON "dispenses"("rest_of_id");

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_movement_id_fkey" FOREIGN KEY ("movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_write_off_id_fkey" FOREIGN KEY ("write_off_id") REFERENCES "write_offs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_rest_of_id_fkey" FOREIGN KEY ("rest_of_id") REFERENCES "dispenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaving_checks" ADD CONSTRAINT "leaving_checks_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaving_checks" ADD CONSTRAINT "leaving_checks_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaving_checks" ADD CONSTRAINT "leaving_checks_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaving_checks" ADD CONSTRAINT "leaving_checks_undone_by_id_fkey" FOREIGN KEY ("undone_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_papers" ADD CONSTRAINT "staff_papers_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_papers" ADD CONSTRAINT "staff_papers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_papers" ADD CONSTRAINT "staff_papers_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_papers" ADD CONSTRAINT "staff_papers_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_consultation_id_fkey" FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_dispense_id_fkey" FOREIGN KEY ("dispense_id") REFERENCES "dispenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_ward_medicine_id_fkey" FOREIGN KEY ("ward_medicine_id") REFERENCES "ward_medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_controlled_entry_id_fkey" FOREIGN KEY ("controlled_entry_id") REFERENCES "controlled_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- What is put aside is still on the shelf, and is settled by someone else.
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_held" CHECK ("held" BETWEEN 0 AND "quantity");
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_quantity" CHECK ("quantity" > 0);
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_two_people" CHECK ("status" <> 'APPROVED' OR "decided_by_id" IS DISTINCT FROM "created_by_id");
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_decided" CHECK (
  ("status" = 'WAITING') = ("decided_at" IS NULL) AND ("status" = 'APPROVED') = ("movement_id" IS NOT NULL) AND ("status" = 'REFUSED') = ("refuse_reason" IS NOT NULL));
CREATE TRIGGER "write_offs_are_final" BEFORE UPDATE OR DELETE ON "write_offs" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('decided_at', 'decided_by_id', 'status', 'refuse_reason', 'movement_id');
CREATE TRIGGER "disposals_are_final" BEFORE UPDATE OR DELETE ON "disposals" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- A step is ticked once, and once more only after it was taken back.
CREATE UNIQUE INDEX "leaving_checks_once" ON "leaving_checks"("admission_id", "step") WHERE "undone_at" IS NULL;
ALTER TABLE "leaving_checks" ADD CONSTRAINT "leaving_checks_undone" CHECK (("undone_at" IS NULL) = ("undone_by_id" IS NULL));
CREATE TRIGGER "leaving_checks_are_final" BEFORE UPDATE OR DELETE ON "leaving_checks" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('undone_at', 'undone_by_id');

ALTER TABLE "reviews" ADD CONSTRAINT "reviews_of_one_thing" CHECK (num_nonnulls("consultation_id", "dispense_id", "ward_medicine_id", "controlled_entry_id") = 1);
CREATE TRIGGER "reviews_are_final" BEFORE UPDATE OR DELETE ON "reviews" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

ALTER TABLE "staff_papers" ADD CONSTRAINT "staff_papers_removed" CHECK (("removed_at" IS NULL) = ("removed_by_id" IS NULL));
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_days" CHECK ("expires_on" >= "issued_on");
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_ended" CHECK (("ended_at" IS NULL) = ("ended_as" IS NULL) AND ("ended_at" IS NULL) = ("ended_by_id" IS NULL));
ALTER TABLE "hospital_licences" ADD CONSTRAINT "hospital_licences_file" CHECK (("file_key" IS NULL) = ("mime_type" IS NULL));
CREATE TRIGGER "hospital_licences_are_final" BEFORE UPDATE OR DELETE ON "hospital_licences" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id', 'ended_as', 'end_note');

-- What the review list looks for is rare among the rest.
CREATE INDEX "consultations_with_warnings" ON "consultations"("hospital_id", "id") WHERE cardinality("warnings") > 0;
CREATE INDEX "dispenses_with_reason" ON "dispenses"("hospital_id", "id") WHERE "allergy_reason" IS NOT NULL;
CREATE INDEX "ward_medicines_not_checked" ON "ward_medicines"("hospital_id", "id") WHERE "needs_check" AND "checked_by_id" IS NULL;

-- The medicine behind charges made before this was kept, where the name still tells.
ALTER TABLE "admission_charges" DISABLE TRIGGER "admission_charges_are_final";
UPDATE "admission_charges" c SET "medicine_id" = (
  SELECT MIN(l."medicine_id") FROM "dispense_lines" l JOIN "medicines" m ON m."id" = l."medicine_id"
  WHERE l."dispense_id" = c."dispense_id" AND concat_ws(' ', m."name", NULLIF(m."strength", '')) = c."description")
WHERE c."dispense_id" IS NOT NULL;
ALTER TABLE "admission_charges" ENABLE TRIGGER "admission_charges_are_final";
