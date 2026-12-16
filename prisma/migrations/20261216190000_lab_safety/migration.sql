-- CreateEnum
CREATE TYPE "CriticalStatus" AS ENUM ('OPEN', 'SEEN', 'TOLD', 'REPLACED');

-- CreateEnum
CREATE TYPE "ControlVerdict" AS ENUM ('OK', 'WARNING', 'OUT');

-- CreateEnum
CREATE TYPE "SendOutStatus" AS ENUM ('SENT', 'BACK', 'CANCELLED');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "gives_controlled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "lab_reports" ADD COLUMN     "control_reason" VARCHAR(255);

-- AlterTable
ALTER TABLE "lab_results" ADD COLUMN     "is_critical" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "lab_test_parts" ADD COLUMN     "critical_high" DECIMAL(14,4),
ADD COLUMN     "critical_low" DECIMAL(14,4),
ADD COLUMN     "critical_text" VARCHAR(120);

-- CreateTable
CREATE TABLE "critical_results" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "report_id" INTEGER NOT NULL,
    "order_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "doctor_id" INTEGER,
    "summary" VARCHAR(500) NOT NULL,
    "status" "CriticalStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),
    "answered_by_id" INTEGER,
    "told_name" VARCHAR(120),
    "answer" VARCHAR(500),

    CONSTRAINT "critical_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_controls" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "lot_no" VARCHAR(60) NOT NULL,
    "expires_on" DATE NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_controls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "control_targets" (
    "id" SERIAL NOT NULL,
    "control_id" INTEGER NOT NULL,
    "test_id" INTEGER NOT NULL,
    "part_name" VARCHAR(120) NOT NULL,
    "unit" VARCHAR(30) NOT NULL DEFAULT '',
    "mean" DECIMAL(14,4) NOT NULL,
    "sd" DECIMAL(14,4) NOT NULL,

    CONSTRAINT "control_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "control_runs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "target_id" INTEGER NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "verdict" "ControlVerdict" NOT NULL,
    "rule" VARCHAR(20),
    "note" VARCHAR(255),
    "run_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "control_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outside_labs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "phone" VARCHAR(50),
    "address" VARCHAR(255),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outside_labs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "send_outs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "order_id" INTEGER NOT NULL,
    "lab_id" INTEGER NOT NULL,
    "status" "SendOutStatus" NOT NULL DEFAULT 'SENT',
    "expected_on" DATE,
    "carrier" VARCHAR(120),
    "reference" VARCHAR(100),
    "request_key" VARCHAR(64) NOT NULL,
    "sent_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "send_outs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "send_out_tests" (
    "id" SERIAL NOT NULL,
    "send_out_id" INTEGER NOT NULL,
    "order_test_id" INTEGER NOT NULL,

    CONSTRAINT "send_out_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "controlled_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "medicine_id" INTEGER NOT NULL,
    "movement_id" INTEGER NOT NULL,
    "balance" INTEGER NOT NULL,
    "patient_id" INTEGER,
    "prescribed_by_id" INTEGER,
    "receiver_name" VARCHAR(120),
    "receiver_id_no" VARCHAR(60),
    "witness_id" INTEGER,
    "recorded_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "controlled_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "critical_results_report_id_key" ON "critical_results"("report_id");

-- CreateIndex
CREATE INDEX "critical_results_hospital_id_status_idx" ON "critical_results"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "critical_results_patient_id_idx" ON "critical_results"("patient_id");

-- CreateIndex
CREATE INDEX "critical_results_order_id_idx" ON "critical_results"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "lab_controls_hospital_id_name_lot_no_key" ON "lab_controls"("hospital_id", "name", "lot_no");

-- CreateIndex
CREATE INDEX "control_targets_test_id_idx" ON "control_targets"("test_id");

-- CreateIndex
CREATE UNIQUE INDEX "control_targets_control_id_test_id_part_name_key" ON "control_targets"("control_id", "test_id", "part_name");

-- CreateIndex
CREATE INDEX "control_runs_target_id_id_idx" ON "control_runs"("target_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "outside_labs_hospital_id_name_key" ON "outside_labs"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "send_outs_hospital_id_status_idx" ON "send_outs"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "send_outs_order_id_idx" ON "send_outs"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "send_outs_hospital_id_request_key_key" ON "send_outs"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "send_out_tests_order_test_id_idx" ON "send_out_tests"("order_test_id");

-- CreateIndex
CREATE UNIQUE INDEX "send_out_tests_send_out_id_order_test_id_key" ON "send_out_tests"("send_out_id", "order_test_id");

-- CreateIndex
CREATE UNIQUE INDEX "controlled_entries_movement_id_key" ON "controlled_entries"("movement_id");

-- CreateIndex
CREATE INDEX "controlled_entries_medicine_id_id_idx" ON "controlled_entries"("medicine_id", "id");

-- CreateIndex
CREATE INDEX "controlled_entries_hospital_id_id_idx" ON "controlled_entries"("hospital_id", "id");

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "lab_reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_controls" ADD CONSTRAINT "lab_controls_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_targets" ADD CONSTRAINT "control_targets_control_id_fkey" FOREIGN KEY ("control_id") REFERENCES "lab_controls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_targets" ADD CONSTRAINT "control_targets_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "lab_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_runs" ADD CONSTRAINT "control_runs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_runs" ADD CONSTRAINT "control_runs_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "control_targets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_runs" ADD CONSTRAINT "control_runs_run_by_id_fkey" FOREIGN KEY ("run_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outside_labs" ADD CONSTRAINT "outside_labs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_lab_id_fkey" FOREIGN KEY ("lab_id") REFERENCES "outside_labs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_out_tests" ADD CONSTRAINT "send_out_tests_send_out_id_fkey" FOREIGN KEY ("send_out_id") REFERENCES "send_outs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "send_out_tests" ADD CONSTRAINT "send_out_tests_order_test_id_fkey" FOREIGN KEY ("order_test_id") REFERENCES "lab_order_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_movement_id_fkey" FOREIGN KEY ("movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_prescribed_by_id_fkey" FOREIGN KEY ("prescribed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_witness_id_fkey" FOREIGN KEY ("witness_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Answered once, by someone, and never rewritten.
ALTER TABLE "critical_results" ADD CONSTRAINT "critical_results_answered" CHECK (("status" = 'OPEN') = ("answered_at" IS NULL) AND ("answered_at" IS NULL) = ("answered_by_id" IS NULL));
CREATE TRIGGER "critical_results_are_final" BEFORE UPDATE OR DELETE ON "critical_results" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('answered_at', 'answered_by_id', 'status', 'told_name', 'answer');
CREATE TRIGGER "control_runs_are_final" BEFORE UPDATE OR DELETE ON "control_runs" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
ALTER TABLE "control_targets" ADD CONSTRAINT "control_targets_sd_positive" CHECK ("sd" > 0);
ALTER TABLE "send_outs" ADD CONSTRAINT "send_outs_closed" CHECK (("status" = 'SENT') = ("closed_at" IS NULL));
CREATE TRIGGER "send_outs_are_final" BEFORE UPDATE OR DELETE ON "send_outs" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('closed_at', 'closed_by_id', 'status', 'cancel_reason');
CREATE TRIGGER "controlled_entries_are_final" BEFORE UPDATE OR DELETE ON "controlled_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
ALTER TABLE "controlled_entries" ADD CONSTRAINT "controlled_entries_balance" CHECK ("balance" >= 0);
