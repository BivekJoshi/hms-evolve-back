-- CreateEnum
CREATE TYPE "BloodComponent" AS ENUM ('WHOLE_BLOOD', 'RED_CELLS', 'PLASMA', 'PLATELETS', 'CRYO');

-- CreateEnum
CREATE TYPE "BloodUnitStatus" AS ENUM ('TESTING', 'AVAILABLE', 'RESERVED', 'ISSUED', 'USED', 'RETURNED', 'BLOCKED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "BloodUrgency" AS ENUM ('ROUTINE', 'URGENT', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "BloodRequestStatus" AS ENUM ('OPEN', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BloodDecisionKind" AS ENUM ('RH_POSITIVE', 'NO_CROSSMATCH');

-- CreateEnum
CREATE TYPE "CrossmatchResult" AS ENUM ('COMPATIBLE', 'INCOMPATIBLE', 'NOT_NEEDED', 'NOT_DONE');

-- CreateEnum
CREATE TYPE "IncidentKind" AS ENUM ('FALL', 'WRONG_MEDICINE', 'NEEDLE_INJURY', 'EQUIPMENT', 'VIOLENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "IncidentHarm" AS ENUM ('NEAR_MISS', 'NO_HARM', 'SOME_HARM', 'SERIOUS_HARM', 'DEATH');

-- CreateEnum
CREATE TYPE "FollowUpStatus" AS ENUM ('NEW', 'LOOKING', 'CLOSED');

-- CreateEnum
CREATE TYPE "IncidentEntryKind" AS ENUM ('ASSIGNED', 'FINDING', 'TASK', 'CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "ComplaintAbout" AS ENUM ('WAITING', 'STAFF', 'TREATMENT', 'CLEANLINESS', 'BILLING', 'FOOD', 'OTHER');

-- CreateEnum
CREATE TYPE "ComplaintEntryKind" AS ENUM ('NOTE', 'ANSWER', 'CLOSED', 'REOPENED');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "donor_rest_days" INTEGER,
ADD COLUMN     "last_blood_unit_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_complaint_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_donor_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_incident_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "match_hours" INTEGER;

-- AlterTable
ALTER TABLE "vital_signs" ADD COLUMN     "transfusion_id" INTEGER;

-- CreateTable
CREATE TABLE "blood_component_settings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "component" "BloodComponent" NOT NULL,
    "shelf_life_days" INTEGER,
    "minimums" JSONB NOT NULL DEFAULT '{}',
    "warn_days" INTEGER,
    "service_id" INTEGER,

    CONSTRAINT "blood_component_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_screening_tests" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_screening_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_donors" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "donor_no" INTEGER NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "gender" "Gender" NOT NULL,
    "phone" VARCHAR(50),
    "date_of_birth" DATE,
    "address" VARCHAR(255),
    "patient_id" INTEGER,
    "note" VARCHAR(500),
    "added_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_donors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_donor_bars" (
    "id" SERIAL NOT NULL,
    "donor_id" INTEGER NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "until_day" DATE,
    "set_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "end_note" VARCHAR(500),

    CONSTRAINT "blood_donor_bars_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_donations" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "donor_id" INTEGER NOT NULL,
    "donated_on" DATE NOT NULL,
    "fit_note" VARCHAR(500) NOT NULL,
    "taken_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_donations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_units" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "unit_no" INTEGER NOT NULL,
    "donation_id" INTEGER,
    "source" VARCHAR(160),
    "source_no" VARCHAR(60),
    "source_key" VARCHAR(255),
    "component" "BloodComponent" NOT NULL,
    "blood_group" VARCHAR(3) NOT NULL,
    "volume_ml" INTEGER NOT NULL,
    "collected_on" DATE,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "place" VARCHAR(120),
    "status" "BloodUnitStatus" NOT NULL DEFAULT 'TESTING',
    "blocked_at" TIMESTAMP(3),
    "block_reason" VARCHAR(255),
    "cleared_at" TIMESTAMP(3),
    "cleared_by_id" INTEGER,
    "clear_note" VARCHAR(500),
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "close_reason" VARCHAR(255),
    "added_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_unit_tests" (
    "id" SERIAL NOT NULL,
    "unit_id" INTEGER NOT NULL,
    "test_id" INTEGER,
    "is_reactive" BOOLEAN,
    "blood_group" VARCHAR(3),
    "note" VARCHAR(255),
    "done_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_unit_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_holds" (
    "id" SERIAL NOT NULL,
    "unit_id" INTEGER NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "reaction_id" INTEGER,
    "set_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "end_note" VARCHAR(500),

    CONSTRAINT "blood_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_samples" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "label" VARCHAR(60) NOT NULL,
    "taken_at" TIMESTAMP(3) NOT NULL,
    "taken_by" VARCHAR(160) NOT NULL,
    "blood_group" VARCHAR(3) NOT NULL,
    "note" VARCHAR(500),
    "tested_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "blood_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_requests" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "admission_id" INTEGER,
    "component" "BloodComponent" NOT NULL,
    "units" INTEGER NOT NULL,
    "urgency" "BloodUrgency" NOT NULL DEFAULT 'ROUTINE',
    "reason" VARCHAR(500) NOT NULL,
    "status" "BloodRequestStatus" NOT NULL DEFAULT 'OPEN',
    "requested_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "close_reason" VARCHAR(255),

    CONSTRAINT "blood_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_decisions" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER NOT NULL,
    "kind" "BloodDecisionKind" NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "decided_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blood_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blood_matches" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "request_id" INTEGER NOT NULL,
    "unit_id" INTEGER NOT NULL,
    "result" "CrossmatchResult" NOT NULL,
    "warning" VARCHAR(255),
    "note" VARCHAR(500),
    "patient_group" VARCHAR(3),
    "matched_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMP(3),
    "issued_at" TIMESTAMP(3),
    "issued_by_id" INTEGER,
    "issued_to" VARCHAR(160),
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "end_reason" VARCHAR(255),

    CONSTRAINT "blood_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfusions" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "unit_id" INTEGER NOT NULL,
    "match_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_by_id" INTEGER NOT NULL,
    "checked_by_id" INTEGER NOT NULL,
    "ended_at" TIMESTAMP(3),
    "ended_by_id" INTEGER,
    "volume_ml" INTEGER,
    "end_note" VARCHAR(500),

    CONSTRAINT "transfusions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfusion_reactions" (
    "id" SERIAL NOT NULL,
    "transfusion_id" INTEGER NOT NULL,
    "signs" VARCHAR(1000) NOT NULL,
    "done" VARCHAR(1000),
    "reported_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finding" VARCHAR(1000),
    "looked_at_at" TIMESTAMP(3),
    "looked_at_by_id" INTEGER,

    CONSTRAINT "transfusion_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incidents" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "incident_no" INTEGER NOT NULL,
    "kind" "IncidentKind" NOT NULL,
    "harm" "IncidentHarm" NOT NULL,
    "happened_at" TIMESTAMP(3) NOT NULL,
    "place" VARCHAR(160) NOT NULL,
    "text" VARCHAR(4000) NOT NULL,
    "done_at_once" VARCHAR(2000),
    "patient_id" INTEGER,
    "staff_id" INTEGER,
    "reported_by_id" INTEGER,
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'NEW',
    "assignee_id" INTEGER,

    CONSTRAINT "incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incident_entries" (
    "id" SERIAL NOT NULL,
    "incident_id" INTEGER NOT NULL,
    "kind" "IncidentEntryKind" NOT NULL,
    "text" VARCHAR(4000) NOT NULL,
    "task_id" INTEGER,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incident_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaints" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "complaint_no" INTEGER NOT NULL,
    "is_praise" BOOLEAN NOT NULL,
    "about" "ComplaintAbout" NOT NULL,
    "text" VARCHAR(4000) NOT NULL,
    "from_name" VARCHAR(160),
    "phone" VARCHAR(50),
    "patient_id" INTEGER,
    "staff_id" INTEGER,
    "department_id" INTEGER,
    "taken_by_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "complaints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaint_entries" (
    "id" SERIAL NOT NULL,
    "complaint_id" INTEGER NOT NULL,
    "kind" "ComplaintEntryKind" NOT NULL,
    "text" VARCHAR(4000) NOT NULL,
    "written_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "blood_component_settings_hospital_id_component_key" ON "blood_component_settings"("hospital_id", "component");

-- CreateIndex
CREATE UNIQUE INDEX "blood_screening_tests_hospital_id_name_key" ON "blood_screening_tests"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "blood_donors_patient_id_idx" ON "blood_donors"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "blood_donors_hospital_id_donor_no_key" ON "blood_donors"("hospital_id", "donor_no");

-- CreateIndex
CREATE UNIQUE INDEX "blood_donors_hospital_id_request_key_key" ON "blood_donors"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "blood_donor_bars_donor_id_idx" ON "blood_donor_bars"("donor_id");

-- CreateIndex
CREATE INDEX "blood_donations_donor_id_idx" ON "blood_donations"("donor_id");

-- CreateIndex
CREATE UNIQUE INDEX "blood_donations_hospital_id_request_key_key" ON "blood_donations"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "blood_units_hospital_id_status_component_blood_group_idx" ON "blood_units"("hospital_id", "status", "component", "blood_group");

-- CreateIndex
CREATE INDEX "blood_units_hospital_id_source_key_idx" ON "blood_units"("hospital_id", "source_key");

-- CreateIndex
CREATE INDEX "blood_units_donation_id_idx" ON "blood_units"("donation_id");

-- CreateIndex
CREATE UNIQUE INDEX "blood_units_hospital_id_unit_no_key" ON "blood_units"("hospital_id", "unit_no");

-- CreateIndex
CREATE UNIQUE INDEX "blood_units_hospital_id_request_key_key" ON "blood_units"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "blood_unit_tests_unit_id_idx" ON "blood_unit_tests"("unit_id");

-- CreateIndex
CREATE INDEX "blood_holds_unit_id_idx" ON "blood_holds"("unit_id");

-- CreateIndex
CREATE INDEX "blood_holds_reaction_id_idx" ON "blood_holds"("reaction_id");

-- CreateIndex
CREATE INDEX "blood_samples_patient_id_idx" ON "blood_samples"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "blood_samples_hospital_id_label_key" ON "blood_samples"("hospital_id", "label");

-- CreateIndex
CREATE INDEX "blood_requests_hospital_id_status_idx" ON "blood_requests"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "blood_requests_patient_id_idx" ON "blood_requests"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "blood_requests_hospital_id_request_key_key" ON "blood_requests"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "blood_decisions_request_id_kind_key" ON "blood_decisions"("request_id", "kind");

-- CreateIndex
CREATE INDEX "blood_matches_request_id_idx" ON "blood_matches"("request_id");

-- CreateIndex
CREATE INDEX "blood_matches_unit_id_idx" ON "blood_matches"("unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "transfusions_unit_id_key" ON "transfusions"("unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "transfusions_match_id_key" ON "transfusions"("match_id");

-- CreateIndex
CREATE INDEX "transfusions_patient_id_idx" ON "transfusions"("patient_id");

-- CreateIndex
CREATE INDEX "transfusions_hospital_id_started_at_idx" ON "transfusions"("hospital_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "transfusion_reactions_transfusion_id_key" ON "transfusion_reactions"("transfusion_id");

-- CreateIndex
CREATE INDEX "incidents_hospital_id_status_idx" ON "incidents"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "incidents_reported_by_id_idx" ON "incidents"("reported_by_id");

-- CreateIndex
CREATE INDEX "incidents_assignee_id_idx" ON "incidents"("assignee_id");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_hospital_id_incident_no_key" ON "incidents"("hospital_id", "incident_no");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_hospital_id_request_key_key" ON "incidents"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "incident_entries_task_id_key" ON "incident_entries"("task_id");

-- CreateIndex
CREATE INDEX "incident_entries_incident_id_idx" ON "incident_entries"("incident_id");

-- CreateIndex
CREATE INDEX "complaints_hospital_id_closed_at_idx" ON "complaints"("hospital_id", "closed_at");

-- CreateIndex
CREATE INDEX "complaints_taken_by_id_idx" ON "complaints"("taken_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "complaints_hospital_id_complaint_no_key" ON "complaints"("hospital_id", "complaint_no");

-- CreateIndex
CREATE UNIQUE INDEX "complaints_hospital_id_request_key_key" ON "complaints"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "complaint_entries_complaint_id_idx" ON "complaint_entries"("complaint_id");

-- CreateIndex
CREATE INDEX "vital_signs_transfusion_id_idx" ON "vital_signs"("transfusion_id");

-- AddForeignKey
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_transfusion_id_fkey" FOREIGN KEY ("transfusion_id") REFERENCES "transfusions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_component_settings" ADD CONSTRAINT "blood_component_settings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_component_settings" ADD CONSTRAINT "blood_component_settings_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_screening_tests" ADD CONSTRAINT "blood_screening_tests_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donors" ADD CONSTRAINT "blood_donors_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donors" ADD CONSTRAINT "blood_donors_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donors" ADD CONSTRAINT "blood_donors_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donor_bars" ADD CONSTRAINT "blood_donor_bars_donor_id_fkey" FOREIGN KEY ("donor_id") REFERENCES "blood_donors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donor_bars" ADD CONSTRAINT "blood_donor_bars_set_by_id_fkey" FOREIGN KEY ("set_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donor_bars" ADD CONSTRAINT "blood_donor_bars_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donations" ADD CONSTRAINT "blood_donations_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donations" ADD CONSTRAINT "blood_donations_donor_id_fkey" FOREIGN KEY ("donor_id") REFERENCES "blood_donors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_donations" ADD CONSTRAINT "blood_donations_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "blood_donations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_cleared_by_id_fkey" FOREIGN KEY ("cleared_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_unit_tests" ADD CONSTRAINT "blood_unit_tests_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "blood_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_unit_tests" ADD CONSTRAINT "blood_unit_tests_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "blood_screening_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_unit_tests" ADD CONSTRAINT "blood_unit_tests_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_holds" ADD CONSTRAINT "blood_holds_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "blood_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_holds" ADD CONSTRAINT "blood_holds_reaction_id_fkey" FOREIGN KEY ("reaction_id") REFERENCES "transfusion_reactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_holds" ADD CONSTRAINT "blood_holds_set_by_id_fkey" FOREIGN KEY ("set_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_holds" ADD CONSTRAINT "blood_holds_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_samples" ADD CONSTRAINT "blood_samples_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_samples" ADD CONSTRAINT "blood_samples_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_samples" ADD CONSTRAINT "blood_samples_tested_by_id_fkey" FOREIGN KEY ("tested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_samples" ADD CONSTRAINT "blood_samples_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_decisions" ADD CONSTRAINT "blood_decisions_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "blood_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_decisions" ADD CONSTRAINT "blood_decisions_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "blood_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "blood_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_matched_by_id_fkey" FOREIGN KEY ("matched_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "blood_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "blood_matches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusion_reactions" ADD CONSTRAINT "transfusion_reactions_transfusion_id_fkey" FOREIGN KEY ("transfusion_id") REFERENCES "transfusions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusion_reactions" ADD CONSTRAINT "transfusion_reactions_reported_by_id_fkey" FOREIGN KEY ("reported_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfusion_reactions" ADD CONSTRAINT "transfusion_reactions_looked_at_by_id_fkey" FOREIGN KEY ("looked_at_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_reported_by_id_fkey" FOREIGN KEY ("reported_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_entries" ADD CONSTRAINT "incident_entries_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incidents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_entries" ADD CONSTRAINT "incident_entries_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "staff_tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident_entries" ADD CONSTRAINT "incident_entries_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaint_entries" ADD CONSTRAINT "complaint_entries_complaint_id_fkey" FOREIGN KEY ("complaint_id") REFERENCES "complaints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaint_entries" ADD CONSTRAINT "complaint_entries_written_by_id_fkey" FOREIGN KEY ("written_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

-- One patient at a time for a unit. A match that ended in giving it is never ended, so it is given once.
CREATE UNIQUE INDEX "blood_matches_one_at_a_time" ON "blood_matches"("unit_id") WHERE "ended_at" IS NULL;

ALTER TABLE "blood_units" ADD CONSTRAINT "blood_units_valid" CHECK (
  "blood_group" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-') AND "volume_ml" > 0
  AND ("status" <> 'BLOCKED' OR "blocked_at" IS NOT NULL) AND (("donation_id" IS NULL) = ("source" IS NOT NULL))
);
ALTER TABLE "blood_unit_tests" ADD CONSTRAINT "blood_unit_tests_valid" CHECK (
  ("test_id" IS NULL) = ("is_reactive" IS NULL) AND ("test_id" IS NULL) = ("blood_group" IS NOT NULL)
  AND ("blood_group" IS NULL OR "blood_group" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'))
);
ALTER TABLE "blood_samples" ADD CONSTRAINT "blood_samples_valid" CHECK (
  "blood_group" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-') AND (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL))
);
ALTER TABLE "blood_requests" ADD CONSTRAINT "blood_requests_valid" CHECK ("units" > 0);
ALTER TABLE "blood_matches" ADD CONSTRAINT "blood_matches_valid" CHECK (
  (("issued_at" IS NULL) = ("issued_by_id" IS NULL)) AND (("issued_at" IS NULL) = ("issued_to" IS NULL))
  AND (("ended_at" IS NULL) = ("ended_by_id" IS NULL)) AND ("result" <> 'INCOMPATIBLE' OR ("ended_at" IS NOT NULL AND "issued_at" IS NULL))
);
ALTER TABLE "transfusions" ADD CONSTRAINT "transfusions_valid" CHECK (
  "checked_by_id" <> "started_by_id" AND (("ended_at" IS NULL) = ("ended_by_id" IS NULL)) AND "volume_ml" >= 0
);

CREATE TRIGGER "blood_donations_are_final" BEFORE UPDATE OR DELETE ON "blood_donations" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "blood_unit_tests_are_final" BEFORE UPDATE OR DELETE ON "blood_unit_tests" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "blood_decisions_are_final" BEFORE UPDATE OR DELETE ON "blood_decisions" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "blood_holds_are_final" BEFORE UPDATE OR DELETE ON "blood_holds" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id', 'end_note');
CREATE TRIGGER "blood_donor_bars_are_final" BEFORE UPDATE OR DELETE ON "blood_donor_bars" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id', 'end_note');
CREATE TRIGGER "blood_samples_are_final" BEFORE UPDATE OR DELETE ON "blood_samples" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "blood_requests_are_final" BEFORE UPDATE OR DELETE ON "blood_requests" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('closed_at', 'closed_by_id', 'close_reason', 'status');
CREATE TRIGGER "transfusions_are_final" BEFORE UPDATE OR DELETE ON "transfusions" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at', 'ended_by_id', 'volume_ml', 'end_note');
CREATE TRIGGER "transfusion_reactions_are_final" BEFORE UPDATE OR DELETE ON "transfusion_reactions" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('looked_at_at', 'looked_at_by_id', 'finding');
CREATE TRIGGER "incident_entries_are_final" BEFORE UPDATE OR DELETE ON "incident_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "complaint_entries_are_final" BEFORE UPDATE OR DELETE ON "complaint_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- For rows of which only the columns named as arguments may change.
CREATE FUNCTION "only_change_these"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND "is_joining_patients"(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'A row in % cannot be changed or deleted', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "incidents_are_final" BEFORE UPDATE OR DELETE ON "incidents" FOR EACH ROW EXECUTE FUNCTION "only_change_these"('status', 'assignee_id');
CREATE TRIGGER "complaints_are_final" BEFORE UPDATE OR DELETE ON "complaints" FOR EACH ROW EXECUTE FUNCTION "only_change_these"('closed_at');

-- A match is given out once and ended once.
CREATE FUNCTION "guard_blood_match"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."ended_at" IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['issued_at', 'issued_by_id', 'issued_to', 'ended_at', 'ended_by_id', 'end_reason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['issued_at', 'issued_by_id', 'issued_to', 'ended_at', 'ended_by_id', 'end_reason'])
     OR (OLD."issued_at" IS NOT NULL AND (NEW."issued_at", NEW."issued_by_id", NEW."issued_to") IS DISTINCT FROM (OLD."issued_at", OLD."issued_by_id", OLD."issued_to"))
     OR (NEW."ended_at" IS NOT NULL AND EXISTS (SELECT 1 FROM "transfusions" WHERE "match_id" = OLD."id")) THEN
    RAISE EXCEPTION 'A row in % is a medical record and cannot be changed or deleted', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "blood_matches_are_final" BEFORE UPDATE OR DELETE ON "blood_matches" FOR EACH ROW EXECUTE FUNCTION "guard_blood_match"();

-- A unit that was used, thrown away or blocked never comes back, and a cleared one keeps its group.
CREATE FUNCTION "guard_blood_unit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (OLD."status" IN ('USED', 'DISCARDED') AND NEW."status" <> OLD."status")
     OR (OLD."status" = 'BLOCKED' AND NEW."status" NOT IN ('BLOCKED', 'DISCARDED'))
     OR (OLD."blocked_at" IS NOT NULL AND NEW."blocked_at" IS DISTINCT FROM OLD."blocked_at")
     OR (NEW."blocked_at" IS NOT NULL AND NEW."status" IN ('TESTING', 'AVAILABLE', 'RESERVED', 'RETURNED'))
     OR (OLD."cleared_at" IS NOT NULL AND (NEW."cleared_at", NEW."blood_group", NEW."component", NEW."expires_at") IS DISTINCT FROM (OLD."cleared_at", OLD."blood_group", OLD."component", OLD."expires_at"))
     OR (NEW."status" IN ('AVAILABLE', 'RESERVED', 'ISSUED', 'USED') AND NEW."cleared_at" IS NULL) THEN
    RAISE EXCEPTION 'This change of a unit of blood is not allowed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "blood_units_are_guarded" BEFORE UPDATE OR DELETE ON "blood_units" FOR EACH ROW EXECUTE FUNCTION "guard_blood_unit"();

-- The last look before blood is given, whatever the app did.
CREATE FUNCTION "guard_transfusion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "blood_units" u JOIN "blood_matches" m ON m."unit_id" = u."id" JOIN "blood_requests" r ON r."id" = m."request_id"
    WHERE u."id" = NEW."unit_id" AND m."id" = NEW."match_id" AND r."patient_id" = NEW."patient_id"
      AND u."status" = 'ISSUED' AND u."blocked_at" IS NULL AND u."expires_at" > NEW."started_at"
      AND m."issued_at" IS NOT NULL AND m."ended_at" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "blood_holds" h WHERE h."unit_id" = u."id" AND h."ended_at" IS NULL)
  ) THEN
    RAISE EXCEPTION 'This unit of blood cannot be given';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "transfusions_are_guarded" BEFORE INSERT ON "transfusions" FOR EACH ROW EXECUTE FUNCTION "guard_transfusion"();
