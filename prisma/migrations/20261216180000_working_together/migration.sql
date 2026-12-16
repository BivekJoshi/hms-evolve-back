-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('OPEN', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('APPOINTMENT', 'FOLLOW_UP', 'VACCINATION');

-- CreateEnum
CREATE TYPE "CallOutcome" AS ENUM ('REACHED', 'NO_ANSWER', 'WRONG_NUMBER', 'DECLINED');

-- CreateEnum
CREATE TYPE "AuditKind" AS ENUM ('SIGNED_IN', 'SIGN_IN_FAILED', 'OPENED', 'CHANGED');

-- CreateTable
CREATE TABLE "staff_tasks" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "note" VARCHAR(1000),
    "patient_id" INTEGER,
    "assignee_id" INTEGER,
    "role" "Role",
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "due_on" DATE,
    "status" "TaskStatus" NOT NULL DEFAULT 'OPEN',
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "result" VARCHAR(500),

    CONSTRAINT "staff_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notices" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "text" VARCHAR(255) NOT NULL,
    "page" VARCHAR(20) NOT NULL,
    "target_id" INTEGER,
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_calls" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "kind" "ReminderKind" NOT NULL,
    "source_id" INTEGER NOT NULL,
    "outcome" "CallOutcome" NOT NULL,
    "note" VARCHAR(255),
    "called_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" "AuditKind" NOT NULL,
    "text" VARCHAR(255) NOT NULL,
    "subject" VARCHAR(255),
    "patient_id" INTEGER,
    "address" VARCHAR(255) NOT NULL,
    "details" JSONB,
    "ip" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "staff_tasks_assignee_id_status_idx" ON "staff_tasks"("assignee_id", "status");

-- CreateIndex
CREATE INDEX "staff_tasks_hospital_id_status_role_idx" ON "staff_tasks"("hospital_id", "status", "role");

-- CreateIndex
CREATE INDEX "staff_tasks_patient_id_idx" ON "staff_tasks"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_tasks_hospital_id_request_key_key" ON "staff_tasks"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "notices_user_id_read_at_idx" ON "notices"("user_id", "read_at");

-- CreateIndex
CREATE INDEX "reminder_calls_hospital_id_kind_source_id_idx" ON "reminder_calls"("hospital_id", "kind", "source_id");

-- CreateIndex
CREATE INDEX "audit_entries_hospital_id_id_idx" ON "audit_entries"("hospital_id", "id");

-- CreateIndex
CREATE INDEX "audit_entries_hospital_id_created_at_idx" ON "audit_entries"("hospital_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_entries_patient_id_idx" ON "audit_entries"("patient_id");

-- CreateIndex
CREATE INDEX "audit_entries_user_id_created_at_idx" ON "audit_entries"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "consultations_hospital_id_follow_up_on_idx" ON "consultations"("hospital_id", "follow_up_on");

-- AddForeignKey
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminder_calls" ADD CONSTRAINT "reminder_calls_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminder_calls" ADD CONSTRAINT "reminder_calls_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminder_calls" ADD CONSTRAINT "reminder_calls_called_by_id_fkey" FOREIGN KEY ("called_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- For a person or for a role, and closed by someone.
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_for_someone" CHECK (("assignee_id" IS NULL) <> ("role" IS NULL));
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_closed" CHECK (("status" = 'OPEN') = ("closed_at" IS NULL) AND ("closed_at" IS NULL) = ("closed_by_id" IS NULL));

-- Who did what can be read, not rewritten.
CREATE FUNCTION "refuse_audit_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The audit log cannot be changed';
END $$;
CREATE TRIGGER "audit_entries_are_final" BEFORE UPDATE OR DELETE ON "audit_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_audit_change"();
