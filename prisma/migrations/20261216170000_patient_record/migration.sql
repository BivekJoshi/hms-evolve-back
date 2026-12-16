-- CreateEnum
CREATE TYPE "PaperKind" AS ENUM ('ID_CARD', 'INSURANCE', 'CONSENT_FORM', 'REFERRAL_LETTER', 'DISCHARGE_SUMMARY', 'LAB_REPORT', 'SCAN_REPORT', 'PRESCRIPTION', 'PHOTO', 'OTHER');

-- CreateEnum
CREATE TYPE "ProblemEnd" AS ENUM ('RESOLVED', 'MISTAKE');

-- CreateEnum
CREATE TYPE "WarningKind" AS ENUM ('FALLS', 'INFECTION', 'BEHAVIOUR', 'PROTECTION', 'NEEDS_HELP', 'OTHER');

-- CreateEnum
CREATE TYPE "ResuscitationChoice" AS ENUM ('EVERYTHING', 'NO_CPR', 'NO_BREATHING_TUBE', 'NO_CPR_NO_TUBE', 'COMFORT_ONLY');

-- CreateEnum
CREATE TYPE "WoundKind" AS ENUM ('PRESSURE', 'SURGICAL', 'INJURY', 'BURN', 'DIABETIC', 'OTHER');

-- CreateEnum
CREATE TYPE "WoundEnd" AS ENUM ('HEALED', 'MISTAKE');

-- CreateEnum
CREATE TYPE "WoundFluid" AS ENUM ('NONE', 'LITTLE', 'MODERATE', 'HEAVY');

-- CreateEnum
CREATE TYPE "ConsentKind" AS ENUM ('TREATMENT', 'OPERATION', 'ANAESTHESIA', 'BLOOD', 'TEST', 'SHARING', 'PHOTOS', 'RESEARCH', 'OTHER');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('SENT', 'ACCEPTED', 'SEEN', 'DECLINED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DeathPlace" AS ENUM ('HERE', 'ON_ARRIVAL', 'ELSEWHERE');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_referral_no" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "died_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "patient_contacts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "relation" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(50) NOT NULL,
    "address" VARCHAR(255),
    "call_first" BOOLEAN NOT NULL DEFAULT false,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by_id" INTEGER,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "patient_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_papers" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "PaperKind" NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "day" DATE,
    "file_key" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by_id" INTEGER,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "patient_papers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "problems" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "code" VARCHAR(12),
    "since" DATE,
    "note" VARCHAR(500),
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "closed_as" "ProblemEnd",
    "closed_note" VARCHAR(255),

    CONSTRAINT "problems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vaccinations" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "vaccine" VARCHAR(120) NOT NULL,
    "dose_no" INTEGER,
    "given_on" DATE NOT NULL,
    "given_here" BOOLEAN NOT NULL,
    "batch_no" VARCHAR(60),
    "site" VARCHAR(60),
    "next_due_on" DATE,
    "note" VARCHAR(255),
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "removed_by_id" INTEGER,
    "remove_reason" VARCHAR(255),

    CONSTRAINT "vaccinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_warnings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "WarningKind" NOT NULL,
    "detail" VARCHAR(255) NOT NULL,
    "until_day" DATE,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,

    CONSTRAINT "patient_warnings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resuscitations" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "choice" "ResuscitationChoice" NOT NULL,
    "discussed_with" VARCHAR(255) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "decided_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "resuscitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wounds" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "WoundKind" NOT NULL,
    "place" VARCHAR(120) NOT NULL,
    "since" DATE,
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "closed_as" "WoundEnd",

    CONSTRAINT "wounds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wound_checks" (
    "id" SERIAL NOT NULL,
    "wound_id" INTEGER NOT NULL,
    "length" INTEGER,
    "width" INTEGER,
    "depth" INTEGER,
    "stage" INTEGER,
    "fluid" "WoundFluid",
    "looks" VARCHAR(500),
    "dressing" VARCHAR(255),
    "next_on" DATE,
    "photo_key" VARCHAR(255),
    "photo_type" VARCHAR(100),
    "checked_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wound_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "ConsentKind" NOT NULL,
    "detail" VARCHAR(500) NOT NULL,
    "is_given" BOOLEAN NOT NULL,
    "given_by" VARCHAR(160) NOT NULL,
    "relation" VARCHAR(60),
    "until_day" DATE,
    "taken_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMP(3),
    "withdrawn_by_id" INTEGER,
    "withdraw_reason" VARCHAR(255),

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "referral_no" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "from_doctor_id" INTEGER NOT NULL,
    "to_doctor_id" INTEGER,
    "to_place" VARCHAR(255),
    "reason" VARCHAR(500) NOT NULL,
    "summary" TEXT NOT NULL,
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "status" "ReferralStatus" NOT NULL DEFAULT 'SENT',
    "reply" VARCHAR(1000),
    "answered_at" TIMESTAMP(3),
    "appointment_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deaths" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "died_at" TIMESTAMP(3) NOT NULL,
    "place" "DeathPlace" NOT NULL,
    "cause" VARCHAR(500) NOT NULL,
    "is_police_case" BOOLEAN NOT NULL DEFAULT false,
    "told_to" VARCHAR(255),
    "note" VARCHAR(500),
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "deaths_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patient_contacts_patient_id_idx" ON "patient_contacts"("patient_id");

-- CreateIndex
CREATE INDEX "patient_papers_patient_id_idx" ON "patient_papers"("patient_id");

-- CreateIndex
CREATE INDEX "problems_patient_id_idx" ON "problems"("patient_id");

-- CreateIndex
CREATE INDEX "vaccinations_patient_id_idx" ON "vaccinations"("patient_id");

-- CreateIndex
CREATE INDEX "vaccinations_hospital_id_next_due_on_idx" ON "vaccinations"("hospital_id", "next_due_on");

-- CreateIndex
CREATE INDEX "patient_warnings_patient_id_idx" ON "patient_warnings"("patient_id");

-- CreateIndex
CREATE INDEX "resuscitations_patient_id_idx" ON "resuscitations"("patient_id");

-- CreateIndex
CREATE INDEX "wounds_patient_id_idx" ON "wounds"("patient_id");

-- CreateIndex
CREATE INDEX "wound_checks_wound_id_idx" ON "wound_checks"("wound_id");

-- CreateIndex
CREATE INDEX "consents_patient_id_idx" ON "consents"("patient_id");

-- CreateIndex
CREATE INDEX "referrals_patient_id_idx" ON "referrals"("patient_id");

-- CreateIndex
CREATE INDEX "referrals_to_doctor_id_status_idx" ON "referrals"("to_doctor_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_hospital_id_referral_no_key" ON "referrals"("hospital_id", "referral_no");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_hospital_id_request_key_key" ON "referrals"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "deaths_patient_id_idx" ON "deaths"("patient_id");

-- CreateIndex
CREATE INDEX "deaths_hospital_id_died_at_idx" ON "deaths"("hospital_id", "died_at");

-- AddForeignKey
ALTER TABLE "patient_contacts" ADD CONSTRAINT "patient_contacts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_contacts" ADD CONSTRAINT "patient_contacts_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_contacts" ADD CONSTRAINT "patient_contacts_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_contacts" ADD CONSTRAINT "patient_contacts_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_papers" ADD CONSTRAINT "patient_papers_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_papers" ADD CONSTRAINT "patient_papers_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_papers" ADD CONSTRAINT "patient_papers_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_papers" ADD CONSTRAINT "patient_papers_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccinations" ADD CONSTRAINT "vaccinations_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccinations" ADD CONSTRAINT "vaccinations_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccinations" ADD CONSTRAINT "vaccinations_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccinations" ADD CONSTRAINT "vaccinations_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_warnings" ADD CONSTRAINT "patient_warnings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_warnings" ADD CONSTRAINT "patient_warnings_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_warnings" ADD CONSTRAINT "patient_warnings_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_warnings" ADD CONSTRAINT "patient_warnings_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resuscitations" ADD CONSTRAINT "resuscitations_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resuscitations" ADD CONSTRAINT "resuscitations_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resuscitations" ADD CONSTRAINT "resuscitations_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wounds" ADD CONSTRAINT "wounds_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wounds" ADD CONSTRAINT "wounds_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wounds" ADD CONSTRAINT "wounds_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wounds" ADD CONSTRAINT "wounds_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wound_checks" ADD CONSTRAINT "wound_checks_wound_id_fkey" FOREIGN KEY ("wound_id") REFERENCES "wounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wound_checks" ADD CONSTRAINT "wound_checks_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_withdrawn_by_id_fkey" FOREIGN KEY ("withdrawn_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_from_doctor_id_fkey" FOREIGN KEY ("from_doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_to_doctor_id_fkey" FOREIGN KEY ("to_doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deaths" ADD CONSTRAINT "deaths_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deaths" ADD CONSTRAINT "deaths_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deaths" ADD CONSTRAINT "deaths_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deaths" ADD CONSTRAINT "deaths_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The patient record --------------------------------------------------------------

-- One person to call first, and one death, for each patient.
CREATE UNIQUE INDEX "one_contact_to_call_first" ON "patient_contacts" ("patient_id") WHERE "call_first" AND "removed_at" IS NULL;
CREATE UNIQUE INDEX "one_death_each" ON "deaths" ("patient_id") WHERE "cancelled_at" IS NULL;

-- Closed means closed by someone, as something.
ALTER TABLE "problems" ADD CONSTRAINT "problems_closed" CHECK (("closed_at" IS NULL) = ("closed_as" IS NULL) AND ("closed_at" IS NULL) = ("closed_by_id" IS NULL));
ALTER TABLE "wounds" ADD CONSTRAINT "wounds_closed" CHECK (("closed_at" IS NULL) = ("closed_as" IS NULL) AND ("closed_at" IS NULL) = ("closed_by_id" IS NULL));
ALTER TABLE "consents" ADD CONSTRAINT "only_a_yes_is_taken_back" CHECK ("withdrawn_at" IS NULL OR "is_given");

-- To a doctor here or to a place elsewhere, never both and never nobody.
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_to_someone" CHECK (("to_doctor_id" IS NULL) <> ("to_place" IS NULL));
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_to_another" CHECK ("to_doctor_id" IS NULL OR "to_doctor_id" <> "from_doctor_id");

-- Medical records are added to, not changed. What can be ended is ended once.
CREATE TRIGGER "resuscitations_are_final" BEFORE UPDATE OR DELETE ON "resuscitations" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "wound_checks_are_final" BEFORE UPDATE OR DELETE ON "wound_checks" FOR EACH ROW EXECUTE FUNCTION "refuse_medical_change"();
CREATE TRIGGER "problems_are_final" BEFORE UPDATE OR DELETE ON "problems" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('closed_at', 'closed_by_id', 'closed_as', 'closed_note');
CREATE TRIGGER "vaccinations_are_final" BEFORE UPDATE OR DELETE ON "vaccinations" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('removed_at', 'removed_by_id', 'remove_reason');
CREATE TRIGGER "patient_warnings_are_final" BEFORE UPDATE OR DELETE ON "patient_warnings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id');
CREATE TRIGGER "wounds_are_final" BEFORE UPDATE OR DELETE ON "wounds" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('closed_at', 'closed_by_id', 'closed_as');
CREATE TRIGGER "consents_are_final" BEFORE UPDATE OR DELETE ON "consents" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('withdrawn_at', 'withdrawn_by_id', 'withdraw_reason');
CREATE TRIGGER "patient_papers_are_final" BEFORE UPDATE OR DELETE ON "patient_papers" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('removed_at', 'removed_by_id');
CREATE TRIGGER "deaths_are_final" BEFORE UPDATE OR DELETE ON "deaths" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
