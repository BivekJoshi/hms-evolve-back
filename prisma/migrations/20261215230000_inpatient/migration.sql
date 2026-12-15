-- Hospital stays: wards, beds, admissions and their account; and patients' deposits.

-- CreateEnum
CREATE TYPE "DepositPot" AS ENUM ('TREATMENT', 'MEDICINE');

-- CreateEnum
CREATE TYPE "DepositChange" AS ENUM ('PAID_IN', 'USED', 'REFUNDED', 'PAID_OUT');

-- CreateEnum
CREATE TYPE "ConsultationKind" AS ENUM ('VISIT', 'ROUND', 'DISCHARGE');

-- CreateEnum
CREATE TYPE "AdmissionStatus" AS ENUM ('REQUESTED', 'ADMITTED', 'DISCHARGED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "BillLineKind" ADD VALUE 'BED';

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'DEPOSIT';

-- AlterEnum
ALTER TYPE "TaxScope" ADD VALUE 'BED';

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "admission_id" INTEGER,
ADD COLUMN     "from_deposit" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "consultations" ADD COLUMN     "admission_id" INTEGER,
ADD COLUMN     "kind" "ConsultationKind" NOT NULL DEFAULT 'VISIT',
ALTER COLUMN "appointment_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "dispenses" ADD COLUMN     "admission_id" INTEGER,
ADD COLUMN     "request_key" VARCHAR(64),
ALTER COLUMN "bill_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_admission_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_receipt_no" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "lab_orders" ADD COLUMN     "admission_id" INTEGER;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "deposit_medicine" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "deposit_treatment" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "to_deposit" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "vital_signs" ADD COLUMN     "admission_id" INTEGER,
ALTER COLUMN "appointment_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "deposit_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "pot" "DepositPot" NOT NULL,
    "change" "DepositChange" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "balance" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod",
    "reference" VARCHAR(100),
    "reason" VARCHAR(255),
    "receipt_no" INTEGER,
    "bill_id" INTEGER,
    "request_key" VARCHAR(64),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deposit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wards" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "daily_price" DECIMAL(12,2) NOT NULL,
    "deposit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "beds" (
    "id" SERIAL NOT NULL,
    "ward_id" INTEGER NOT NULL,
    "name" VARCHAR(30) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "beds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admissions" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_no" INTEGER,
    "patient_id" INTEGER NOT NULL,
    "doctor_id" INTEGER NOT NULL,
    "appointment_id" INTEGER,
    "status" "AdmissionStatus" NOT NULL DEFAULT 'REQUESTED',
    "note" VARCHAR(255),
    "cancel_reason" VARCHAR(255),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "admitted_by_id" INTEGER,
    "admitted_at" TIMESTAMP(3),
    "ready_at" TIMESTAMP(3),
    "discharged_by_id" INTEGER,
    "discharged_at" TIMESTAMP(3),
    "paid_bill_id" INTEGER,

    CONSTRAINT "admissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bed_stays" (
    "id" SERIAL NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "bed_id" INTEGER NOT NULL,
    "ward_name" VARCHAR(120) NOT NULL,
    "bed_name" VARCHAR(30) NOT NULL,
    "daily_price" DECIMAL(12,2) NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "created_by_id" INTEGER NOT NULL,

    CONSTRAINT "bed_stays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_charges" (
    "id" SERIAL NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "kind" "BillLineKind" NOT NULL,
    "service_id" INTEGER,
    "dispense_id" INTEGER,
    "lab_order_id" INTEGER,
    "description" VARCHAR(255) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "tax_included" BOOLEAN NOT NULL DEFAULT false,
    "request_key" VARCHAR(64),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by_id" INTEGER,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "admission_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deposit_entries_patient_id_idx" ON "deposit_entries"("patient_id");

-- CreateIndex
CREATE INDEX "deposit_entries_bill_id_idx" ON "deposit_entries"("bill_id");

-- CreateIndex
CREATE INDEX "deposit_entries_hospital_id_created_at_idx" ON "deposit_entries"("hospital_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_entries_hospital_id_receipt_no_pot_key" ON "deposit_entries"("hospital_id", "receipt_no", "pot");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_entries_hospital_id_request_key_pot_key" ON "deposit_entries"("hospital_id", "request_key", "pot");

-- CreateIndex
CREATE UNIQUE INDEX "wards_hospital_id_name_key" ON "wards"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "beds_ward_id_name_key" ON "beds"("ward_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "admissions_paid_bill_id_key" ON "admissions"("paid_bill_id");

-- CreateIndex
CREATE INDEX "admissions_hospital_id_status_idx" ON "admissions"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "admissions_patient_id_idx" ON "admissions"("patient_id");

-- CreateIndex
CREATE INDEX "admissions_appointment_id_idx" ON "admissions"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "admissions_hospital_id_admission_no_key" ON "admissions"("hospital_id", "admission_no");

-- CreateIndex
CREATE INDEX "bed_stays_admission_id_idx" ON "bed_stays"("admission_id");

-- CreateIndex
CREATE INDEX "bed_stays_bed_id_idx" ON "bed_stays"("bed_id");

-- CreateIndex
CREATE INDEX "admission_charges_dispense_id_idx" ON "admission_charges"("dispense_id");

-- CreateIndex
CREATE INDEX "admission_charges_lab_order_id_idx" ON "admission_charges"("lab_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_charges_admission_id_request_key_key" ON "admission_charges"("admission_id", "request_key");

-- CreateIndex
CREATE INDEX "bills_admission_id_idx" ON "bills"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "consultations_admission_id_editor_key" ON "consultations"("admission_id", "editor");

-- CreateIndex
CREATE INDEX "dispenses_admission_id_idx" ON "dispenses"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispenses_hospital_id_request_key_key" ON "dispenses"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "lab_orders_admission_id_idx" ON "lab_orders"("admission_id");

-- CreateIndex
CREATE INDEX "vital_signs_admission_id_idx" ON "vital_signs"("admission_id");

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_entries" ADD CONSTRAINT "deposit_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_entries" ADD CONSTRAINT "deposit_entries_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_entries" ADD CONSTRAINT "deposit_entries_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_entries" ADD CONSTRAINT "deposit_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beds" ADD CONSTRAINT "beds_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_admitted_by_id_fkey" FOREIGN KEY ("admitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_discharged_by_id_fkey" FOREIGN KEY ("discharged_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_paid_bill_id_fkey" FOREIGN KEY ("paid_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_stays" ADD CONSTRAINT "bed_stays_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_stays" ADD CONSTRAINT "bed_stays_bed_id_fkey" FOREIGN KEY ("bed_id") REFERENCES "beds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bed_stays" ADD CONSTRAINT "bed_stays_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_dispense_id_fkey" FOREIGN KEY ("dispense_id") REFERENCES "dispenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_lab_order_id_fkey" FOREIGN KEY ("lab_order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "wards" ADD CONSTRAINT "wards_valid" CHECK ("daily_price" >= 0 AND "deposit" >= 0);

-- One patient in a bed, one bed for a patient, one stay at a time. The last word
-- when two desks give out the same bed at once.
CREATE UNIQUE INDEX "bed_stays_one_per_bed" ON "bed_stays" ("bed_id") WHERE "ended_at" IS NULL;
CREATE UNIQUE INDEX "bed_stays_one_per_stay" ON "bed_stays" ("admission_id") WHERE "ended_at" IS NULL;
CREATE UNIQUE INDEX "admissions_one_per_patient" ON "admissions" ("patient_id") WHERE "status" IN ('REQUESTED', 'ADMITTED');
ALTER TABLE "bed_stays" ADD CONSTRAINT "bed_stays_valid" CHECK ("daily_price" >= 0 AND ("ended_at" IS NULL OR "ended_at" >= "started_at"));
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_valid" CHECK (
  ("status" NOT IN ('ADMITTED', 'DISCHARGED') OR ("admission_no" IS NOT NULL AND "admitted_at" IS NOT NULL))
  AND (("status" = 'DISCHARGED') = ("discharged_at" IS NOT NULL))
  AND ("paid_bill_id" IS NULL OR "status" = 'DISCHARGED')
);

-- Bed days are money: a stay in a bed can be ended once, and nothing else changes.
CREATE FUNCTION "refuse_bed_stay_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."ended_at" IS NOT NULL
     OR (NEW."admission_id", NEW."bed_id", NEW."ward_name", NEW."bed_name", NEW."daily_price", NEW."started_at")
        IS DISTINCT FROM (OLD."admission_id", OLD."bed_id", OLD."ward_name", OLD."bed_name", OLD."daily_price", OLD."started_at") THEN
    RAISE EXCEPTION 'A row in bed_stays is a financial record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "bed_stays_are_final" BEFORE UPDATE OR DELETE ON "bed_stays" FOR EACH ROW EXECUTE FUNCTION "refuse_bed_stay_change"();

-- A charge can be cancelled once, with who did it.
ALTER TABLE "admission_charges" ADD CONSTRAINT "admission_charges_valid" CHECK (
  "quantity" > 0 AND "unit_price" >= 0 AND (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL))
);
CREATE FUNCTION "refuse_charge_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."cancelled_at" IS NOT NULL
     OR (NEW."admission_id", NEW."kind", NEW."service_id", NEW."dispense_id", NEW."lab_order_id", NEW."description", NEW."quantity", NEW."unit_price", NEW."tax_included")
        IS DISTINCT FROM (OLD."admission_id", OLD."kind", OLD."service_id", OLD."dispense_id", OLD."lab_order_id", OLD."description", OLD."quantity", OLD."unit_price", OLD."tax_included") THEN
    RAISE EXCEPTION 'A row in admission_charges is a financial record and cannot be changed or deleted';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "admission_charges_are_final" BEFORE UPDATE OR DELETE ON "admission_charges" FOR EACH ROW EXECUTE FUNCTION "refuse_charge_change"();

-- Written at a visit or during a stay, never both and never neither.
ALTER TABLE "vital_signs" ADD CONSTRAINT "vital_signs_belong" CHECK (num_nonnulls("appointment_id", "admission_id") = 1);
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_belong" CHECK (
  num_nonnulls("appointment_id", "admission_id") = 1 AND (("kind" = 'VISIT') = ("appointment_id" IS NOT NULL))
);
-- Medicines were paid for, or are on a stay's account.
ALTER TABLE "dispenses" ADD CONSTRAINT "dispenses_belong" CHECK (num_nonnulls("bill_id", "admission_id") = 1);

-- Deposits. DEPOSIT was only just added to the enum, so it is compared as text here.
ALTER TABLE "bills" ADD CONSTRAINT "bills_from_deposit_valid" CHECK (
  "from_deposit" >= 0 AND "from_deposit" <= "total"
  AND ("from_deposit" = 0 OR "patient_id" IS NOT NULL)
  AND ("method"::text <> 'DEPOSIT' OR "from_deposit" = "total")
);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_to_deposit_valid" CHECK (
  "to_deposit" >= 0 AND "to_deposit" <= "amount" AND ("method"::text <> 'DEPOSIT' OR "to_deposit" = "amount")
);
ALTER TABLE "patients" ADD CONSTRAINT "deposits_never_below_zero" CHECK ("deposit_treatment" >= 0 AND "deposit_medicine" >= 0);
ALTER TABLE "deposit_entries" ADD CONSTRAINT "deposit_entries_valid" CHECK (
  "balance" >= 0 AND "amount" <> 0
  AND (("change" IN ('PAID_IN', 'REFUNDED')) = ("amount" > 0))
  AND (("change" IN ('PAID_IN', 'PAID_OUT')) = ("method" IS NOT NULL AND "receipt_no" IS NOT NULL))
  AND (("change" IN ('USED', 'REFUNDED')) = ("bill_id" IS NOT NULL))
  AND ("method" IS NULL OR "method"::text <> 'DEPOSIT')
);
CREATE TRIGGER "deposit_entries_are_final" BEFORE UPDATE OR DELETE ON "deposit_entries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- A balance may only change together with an entry that explains it, like stock.
-- Checked when the transaction ends, so the two can be written in either order.
CREATE FUNCTION "check_deposit_explained"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE who INTEGER; held RECORD; entered RECORD;
BEGIN
  IF TG_TABLE_NAME = 'patients' THEN who := NEW."id"; ELSE who := NEW."patient_id"; END IF;
  SELECT "deposit_treatment" AS treatment, "deposit_medicine" AS medicine INTO held FROM "patients" WHERE "id" = who;
  SELECT COALESCE(SUM("amount") FILTER (WHERE "pot" = 'TREATMENT'), 0) AS treatment,
         COALESCE(SUM("amount") FILTER (WHERE "pot" = 'MEDICINE'), 0) AS medicine
    INTO entered FROM "deposit_entries" WHERE "patient_id" = who;
  IF held.treatment <> entered.treatment OR held.medicine <> entered.medicine THEN
    RAISE EXCEPTION 'The deposit of patient % does not match its entries', who;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "deposit_is_explained" AFTER INSERT OR UPDATE OF "deposit_treatment", "deposit_medicine" ON "patients"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_deposit_explained"();
CREATE CONSTRAINT TRIGGER "deposit_entry_is_applied" AFTER INSERT ON "deposit_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_deposit_explained"();
