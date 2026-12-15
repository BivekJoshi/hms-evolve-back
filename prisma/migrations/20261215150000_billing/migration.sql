-- Billing: price list, tax rules, bills paid in full, refunds.

-- CreateEnum
CREATE TYPE "BillLineKind" AS ENUM ('CONSULTATION', 'SERVICE');

-- CreateEnum
CREATE TYPE "TaxScope" AS ENUM ('ALL', 'CONSULTATION', 'SERVICE');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'CARD', 'ONLINE', 'BANK_TRANSFER');

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "paid_bill_id" INTEGER;

-- AlterTable
ALTER TABLE "doctor_profiles" ADD COLUMN     "consultation_fee" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_bill_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "tax_rules" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "rate_percent" DECIMAL(5,2) NOT NULL,
    "applies_to" "TaxScope" NOT NULL DEFAULT 'ALL',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "services" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bills" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "bill_no" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "appointment_id" INTEGER,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "discount_reason" VARCHAR(255),
    "taxes" JSONB NOT NULL DEFAULT '[]',
    "tax_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" VARCHAR(100),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_lines" (
    "id" SERIAL NOT NULL,
    "bill_id" INTEGER NOT NULL,
    "kind" "BillLineKind" NOT NULL,
    "service_id" INTEGER,
    "description" VARCHAR(255) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "bill_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tax_rules_hospital_id_name_key" ON "tax_rules"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "services_hospital_id_name_key" ON "services"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "bills_hospital_id_created_at_idx" ON "bills"("hospital_id", "created_at");

-- CreateIndex
CREATE INDEX "bills_patient_id_idx" ON "bills"("patient_id");

-- CreateIndex
CREATE INDEX "bills_appointment_id_idx" ON "bills"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "bills_hospital_id_bill_no_key" ON "bills"("hospital_id", "bill_no");

-- CreateIndex
CREATE UNIQUE INDEX "bills_hospital_id_request_key_key" ON "bills"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "bill_lines_bill_id_idx" ON "bill_lines"("bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_bill_id_key" ON "refunds"("bill_id");

-- CreateIndex
CREATE INDEX "refunds_hospital_id_created_at_idx" ON "refunds"("hospital_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_paid_bill_id_key" ON "appointments"("paid_bill_id");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_paid_bill_id_fkey" FOREIGN KEY ("paid_bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tax_rules" ADD CONSTRAINT "tax_rules_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "tax_rules" ADD CONSTRAINT "tax_rules_valid" CHECK ("rate_percent" >= 0 AND "rate_percent" <= 100);
ALTER TABLE "services" ADD CONSTRAINT "services_price_valid" CHECK ("price" >= 0);
ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_fee_valid" CHECK ("consultation_fee" >= 0);
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_valid"
  CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "amount" = "unit_price" * "quantity");
ALTER TABLE "bills" ADD CONSTRAINT "bills_add_up"
  CHECK ("discount" >= 0 AND "discount" <= "subtotal" AND "tax_total" >= 0 AND "total" = "subtotal" - "discount" + "tax_total");

-- A bill or refund, once made, is a record. A mistake is corrected by a refund and
-- a new bill, never by changing what the patient was given.
CREATE FUNCTION "refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A row in % is a financial record and cannot be changed or deleted', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "bills_are_final" BEFORE UPDATE OR DELETE ON "bills" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "bill_lines_are_final" BEFORE UPDATE OR DELETE ON "bill_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "refunds_are_final" BEFORE UPDATE OR DELETE ON "refunds" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
