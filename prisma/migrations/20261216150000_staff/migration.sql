-- CreateEnum
CREATE TYPE "EmploymentKind" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT');

-- CreateEnum
CREATE TYPE "PayBasis" AS ENUM ('MONTHLY', 'DAILY', 'HOURLY');

-- CreateEnum
CREATE TYPE "LeaveStatus" AS ENUM ('ASKED', 'APPROVED', 'REFUSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PayrollStatus" AS ENUM ('DRAFT', 'FINAL', 'CANCELLED');

-- AlterTable
ALTER TABLE "doctor_time_off" ADD COLUMN     "leave_id" INTEGER;

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_payroll_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "employments" (
    "user_id" INTEGER NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "staff_no" VARCHAR(30),
    "job_title" VARCHAR(120) NOT NULL,
    "kind" "EmploymentKind" NOT NULL DEFAULT 'FULL_TIME',
    "department_id" INTEGER,
    "joined_on" DATE NOT NULL,
    "left_on" DATE,
    "licence_no" VARCHAR(60),
    "licence_until" DATE,
    "pan_no" VARCHAR(30),
    "bank_name" VARCHAR(120),
    "bank_account" VARCHAR(60),
    "emergency_contact" VARCHAR(160),
    "note" VARCHAR(500),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employments_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "salaries" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "basis" "PayBasis" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "lines" JSONB NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salaries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shifts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "ward_id" INTEGER,
    "note" VARCHAR(160),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "came_at" TIMESTAMP(3) NOT NULL,
    "left_at" TIMESTAMP(3),
    "note" VARCHAR(255),
    "entered_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leave_types" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "is_paid" BOOLEAN NOT NULL DEFAULT true,
    "days_per_year" DECIMAL(4,1),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "leave_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leave_allowances" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "leave_type_id" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "days" DECIMAL(4,1) NOT NULL,

    CONSTRAINT "leave_allowances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leaves" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "leave_type_id" INTEGER NOT NULL,
    "from_day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "is_half_day" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(255),
    "status" "LeaveStatus" NOT NULL DEFAULT 'ASKED',
    "request_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" INTEGER,
    "decision_note" VARCHAR(255),

    CONSTRAINT "leaves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_runs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "run_no" INTEGER NOT NULL,
    "from_day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "status" "PayrollStatus" NOT NULL DEFAULT 'DRAFT',
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "finished_by_id" INTEGER,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payslips" (
    "id" SERIAL NOT NULL,
    "run_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "job_title" VARCHAR(120) NOT NULL,
    "basis" "PayBasis" NOT NULL,
    "rate" DECIMAL(12,2) NOT NULL,
    "period_days" INTEGER NOT NULL,
    "employed_days" INTEGER NOT NULL,
    "unpaid_days" DECIMAL(4,1) NOT NULL,
    "days_worked" INTEGER NOT NULL,
    "hours_worked" DECIMAL(7,2) NOT NULL,
    "open_entries" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,
    "extras" JSONB NOT NULL,
    "gross" DECIMAL(12,2) NOT NULL,
    "deductions" DECIMAL(12,2) NOT NULL,
    "net" DECIMAL(12,2) NOT NULL,
    "employer" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salary_payments" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "payslip_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" VARCHAR(100),
    "paid_on" DATE NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "salary_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "employments_department_id_idx" ON "employments"("department_id");

-- CreateIndex
CREATE UNIQUE INDEX "employments_hospital_id_staff_no_key" ON "employments"("hospital_id", "staff_no");

-- CreateIndex
CREATE INDEX "salaries_user_id_effective_from_idx" ON "salaries"("user_id", "effective_from");

-- CreateIndex
CREATE INDEX "shifts_hospital_id_starts_at_idx" ON "shifts"("hospital_id", "starts_at");

-- CreateIndex
CREATE INDEX "shifts_user_id_starts_at_idx" ON "shifts"("user_id", "starts_at");

-- CreateIndex
CREATE INDEX "attendance_user_id_came_at_idx" ON "attendance"("user_id", "came_at");

-- CreateIndex
CREATE INDEX "attendance_hospital_id_came_at_idx" ON "attendance"("hospital_id", "came_at");

-- CreateIndex
CREATE UNIQUE INDEX "leave_types_hospital_id_name_key" ON "leave_types"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "leave_allowances_user_id_leave_type_id_year_key" ON "leave_allowances"("user_id", "leave_type_id", "year");

-- CreateIndex
CREATE INDEX "leaves_hospital_id_from_day_idx" ON "leaves"("hospital_id", "from_day");

-- CreateIndex
CREATE INDEX "leaves_user_id_from_day_idx" ON "leaves"("user_id", "from_day");

-- CreateIndex
CREATE UNIQUE INDEX "leaves_hospital_id_request_key_key" ON "leaves"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "payroll_runs_hospital_id_from_day_idx" ON "payroll_runs"("hospital_id", "from_day");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_runs_hospital_id_run_no_key" ON "payroll_runs"("hospital_id", "run_no");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_runs_hospital_id_request_key_key" ON "payroll_runs"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "payslips_user_id_idx" ON "payslips"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "payslips_run_id_user_id_key" ON "payslips"("run_id", "user_id");

-- CreateIndex
CREATE INDEX "salary_payments_payslip_id_idx" ON "salary_payments"("payslip_id");

-- CreateIndex
CREATE INDEX "salary_payments_hospital_id_paid_on_idx" ON "salary_payments"("hospital_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "doctor_time_off_leave_id_key" ON "doctor_time_off"("leave_id");

-- AddForeignKey
ALTER TABLE "doctor_time_off" ADD CONSTRAINT "doctor_time_off_leave_id_fkey" FOREIGN KEY ("leave_id") REFERENCES "leaves"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employments" ADD CONSTRAINT "employments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employments" ADD CONSTRAINT "employments_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employments" ADD CONSTRAINT "employments_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salaries" ADD CONSTRAINT "salaries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "employments"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salaries" ADD CONSTRAINT "salaries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_entered_by_id_fkey" FOREIGN KEY ("entered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_allowances" ADD CONSTRAINT "leave_allowances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_allowances" ADD CONSTRAINT "leave_allowances_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_finished_by_id_fkey" FOREIGN KEY ("finished_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "payslips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "employments" ADD CONSTRAINT "employments_left_after_joining" CHECK ("left_on" >= "joined_on");
CREATE TRIGGER "salaries_are_final" BEFORE UPDATE ON "salaries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

ALTER TABLE "shifts" ADD CONSTRAINT "shifts_one_at_a_time" EXCLUDE USING gist ("user_id" WITH =, tsrange("starts_at", "ends_at") WITH &&);
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_end_after_start" CHECK ("ends_at" > "starts_at");

ALTER TABLE "attendance" ADD CONSTRAINT "attendance_left_after_coming" CHECK ("left_at" >= "came_at");
CREATE TRIGGER "attendance_is_final" BEFORE UPDATE OR DELETE ON "attendance" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason', 'left_at');

ALTER TABLE "leaves" ADD CONSTRAINT "leaves_days" CHECK ("to_day" >= "from_day" AND (NOT "is_half_day" OR "to_day" = "from_day"));
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_one_at_a_time"
  EXCLUDE USING gist ("user_id" WITH =, daterange("from_day", "to_day", '[]') WITH &&) WHERE ("status" IN ('ASKED', 'APPROVED'));

ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_days" CHECK ("to_day" >= "from_day");
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_closed" CHECK (("status" = 'FINAL') <= ("finished_at" IS NOT NULL) AND ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_add_up" CHECK ("net" = "gross" - "deductions");

-- A payslip people have been told about doesn't change any more.
CREATE FUNCTION "payslip_only_in_draft"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "status" FROM "payroll_runs" WHERE "id" = OLD."run_id") <> 'DRAFT' THEN
    RAISE EXCEPTION 'A finished payslip cannot be changed or deleted';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "payslips_are_final" BEFORE UPDATE OR DELETE ON "payslips" FOR EACH ROW EXECUTE FUNCTION "payslip_only_in_draft"();

ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_cancelled" CHECK (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL));
CREATE UNIQUE INDEX "salary_payments_one" ON "salary_payments"("payslip_id") WHERE "cancelled_at" IS NULL;
CREATE TRIGGER "salary_payments_are_final" BEFORE UPDATE OR DELETE ON "salary_payments" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
