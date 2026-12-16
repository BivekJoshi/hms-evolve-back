-- CreateEnum
CREATE TYPE "SurgeryStatus" AS ENUM ('PLANNED', 'IN_THEATRE', 'RECOVERY', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SurgeryStep" AS ENUM ('SIGN_IN', 'TIME_OUT', 'SIGN_OUT');

-- CreateEnum
CREATE TYPE "SurgeryNoteKind" AS ENUM ('OPERATION', 'ANAESTHESIA');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_surgery_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "operating_rooms" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "operating_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgeries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "surgery_no" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "operation" VARCHAR(255) NOT NULL,
    "site" VARCHAR(120),
    "room_id" INTEGER NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "surgeon_id" INTEGER NOT NULL,
    "anaesthetist_id" INTEGER,
    "service_id" INTEGER,
    "is_emergency" BOOLEAN NOT NULL DEFAULT false,
    "note" VARCHAR(500),
    "status" "SurgeryStatus" NOT NULL DEFAULT 'PLANNED',
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "in_room_at" TIMESTAMP(3),
    "begun_at" TIMESTAMP(3),
    "out_of_room_at" TIMESTAMP(3),
    "back_on_ward_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "surgeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_checks" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "step" "SurgeryStep" NOT NULL,
    "items" JSONB NOT NULL,
    "note" VARCHAR(500),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surgery_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "surgery_notes" (
    "id" SERIAL NOT NULL,
    "surgery_id" INTEGER NOT NULL,
    "kind" "SurgeryNoteKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "details" JSONB NOT NULL,
    "reason" VARCHAR(255),
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "surgery_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "operating_rooms_hospital_id_name_key" ON "operating_rooms"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "surgeries_hospital_id_starts_at_idx" ON "surgeries"("hospital_id", "starts_at");

-- CreateIndex
CREATE INDEX "surgeries_admission_id_idx" ON "surgeries"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "surgeries_hospital_id_surgery_no_key" ON "surgeries"("hospital_id", "surgery_no");

-- CreateIndex
CREATE UNIQUE INDEX "surgeries_hospital_id_request_key_key" ON "surgeries"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "surgery_checks_surgery_id_step_key" ON "surgery_checks"("surgery_id", "step");

-- CreateIndex
CREATE UNIQUE INDEX "surgery_notes_surgery_id_kind_version_key" ON "surgery_notes"("surgery_id", "kind", "version");

-- AddForeignKey
ALTER TABLE "operating_rooms" ADD CONSTRAINT "operating_rooms_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "operating_rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_surgeon_id_fkey" FOREIGN KEY ("surgeon_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_anaesthetist_id_fkey" FOREIGN KEY ("anaesthetist_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_checks" ADD CONSTRAINT "surgery_checks_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_checks" ADD CONSTRAINT "surgery_checks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_notes" ADD CONSTRAINT "surgery_notes_surgery_id_fkey" FOREIGN KEY ("surgery_id") REFERENCES "surgeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "surgery_notes" ADD CONSTRAINT "surgery_notes_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_ends_after_start" CHECK ("ends_at" > "starts_at");
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_cancelled" CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL) AND ("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL));

-- Two people can plan the same room in the same second, and only the database sees both.
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_room_taken"
  EXCLUDE USING gist ("room_id" WITH =, tsrange("starts_at", "ends_at") WITH &&) WHERE ("status" IN ('PLANNED', 'IN_THEATRE'));
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_surgeon_taken"
  EXCLUDE USING gist ("surgeon_id" WITH =, tsrange("starts_at", "ends_at") WITH &&) WHERE ("status" IN ('PLANNED', 'IN_THEATRE'));
ALTER TABLE "surgeries" ADD CONSTRAINT "surgeries_patient_taken"
  EXCLUDE USING gist ("admission_id" WITH =, tsrange("starts_at", "ends_at") WITH &&) WHERE ("status" IN ('PLANNED', 'IN_THEATRE'));
-- One may run late: the next can't go in until it is out, whatever the plan says.
CREATE UNIQUE INDEX "surgeries_one_in_room" ON "surgeries"("room_id") WHERE "status" = 'IN_THEATRE';

CREATE TRIGGER "surgery_checks_are_final" BEFORE UPDATE OR DELETE ON "surgery_checks" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "surgery_notes_are_final" BEFORE UPDATE OR DELETE ON "surgery_notes" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
