-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('ORDERED', 'PART_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierPaymentKind" AS ENUM ('PAID', 'CREDIT');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_delivery_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_purchase_no" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contact" VARCHAR(120),
    "phone" VARCHAR(50),
    "email" VARCHAR(255),
    "address" VARCHAR(255),
    "pan_vat" VARCHAR(30),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "order_no" INTEGER NOT NULL,
    "supplier_id" INTEGER NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'ORDERED',
    "note" VARCHAR(255),
    "close_reason" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by_id" INTEGER,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_lines" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "medicine_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_cost" DECIMAL(12,2) NOT NULL,
    "received" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "purchase_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deliveries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "delivery_no" INTEGER NOT NULL,
    "supplier_id" INTEGER NOT NULL,
    "order_id" INTEGER,
    "invoice_no" VARCHAR(60),
    "invoiced_on" DATE,
    "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tax" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "over_reason" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_lines" (
    "id" SERIAL NOT NULL,
    "delivery_id" INTEGER NOT NULL,
    "purchase_line_id" INTEGER,
    "medicine_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "free_quantity" INTEGER NOT NULL DEFAULT 0,
    "unit_cost" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "delivery_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "supplier_id" INTEGER NOT NULL,
    "kind" "SupplierPaymentKind" NOT NULL DEFAULT 'PAID',
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod",
    "reference" VARCHAR(100),
    "paid_on" DATE NOT NULL,
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_hospital_id_name_key" ON "suppliers"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "purchase_orders_hospital_id_status_idx" ON "purchase_orders"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "purchase_orders_supplier_id_idx" ON "purchase_orders"("supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_hospital_id_order_no_key" ON "purchase_orders"("hospital_id", "order_no");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_hospital_id_request_key_key" ON "purchase_orders"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_order_id_medicine_id_key" ON "purchase_lines"("order_id", "medicine_id");

-- CreateIndex
CREATE INDEX "deliveries_hospital_id_created_at_idx" ON "deliveries"("hospital_id", "created_at");

-- CreateIndex
CREATE INDEX "deliveries_order_id_idx" ON "deliveries"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_hospital_id_delivery_no_key" ON "deliveries"("hospital_id", "delivery_no");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_hospital_id_request_key_key" ON "deliveries"("hospital_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_supplier_id_invoice_no_key" ON "deliveries"("supplier_id", "invoice_no");

-- CreateIndex
CREATE INDEX "delivery_lines_delivery_id_idx" ON "delivery_lines"("delivery_id");

-- CreateIndex
CREATE INDEX "delivery_lines_purchase_line_id_idx" ON "delivery_lines"("purchase_line_id");

-- CreateIndex
CREATE INDEX "delivery_lines_medicine_id_idx" ON "delivery_lines"("medicine_id");

-- CreateIndex
CREATE INDEX "delivery_lines_batch_id_idx" ON "delivery_lines"("batch_id");

-- CreateIndex
CREATE INDEX "supplier_payments_supplier_id_idx" ON "supplier_payments"("supplier_id");

-- CreateIndex
CREATE INDEX "supplier_payments_hospital_id_paid_on_idx" ON "supplier_payments"("hospital_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_hospital_id_request_key_key" ON "supplier_payments"("hospital_id", "request_key");

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_purchase_line_id_fkey" FOREIGN KEY ("purchase_line_id") REFERENCES "purchase_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_medicine_id_fkey" FOREIGN KEY ("medicine_id") REFERENCES "medicines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_valid" CHECK ("quantity" > 0 AND "received" >= 0 AND "unit_cost" >= 0);
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_closed" CHECK (("status" IN ('CLOSED', 'CANCELLED')) = ("closed_at" IS NOT NULL) AND ("closed_at" IS NULL) = ("closed_by_id" IS NULL));
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_valid" CHECK ("discount" >= 0 AND "tax" >= 0 AND "total" >= 0);
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_valid" CHECK ("quantity" >= 0 AND "free_quantity" >= 0 AND "quantity" + "free_quantity" > 0 AND "unit_cost" >= 0 AND "amount" = "quantity" * "unit_cost");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_valid" CHECK (
  "amount" > 0 AND ("kind" = 'PAID') = ("method" IS NOT NULL) AND ("method" IS NULL OR "method" <> 'DEPOSIT')
  AND ("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL) AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
);

CREATE TRIGGER "deliveries_are_final" BEFORE UPDATE OR DELETE ON "deliveries" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "delivery_lines_are_final" BEFORE UPDATE OR DELETE ON "delivery_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- No longer only for medical records: the same rule now keeps payments.
CREATE OR REPLACE FUNCTION "only_close_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR to_jsonb(OLD) ->> TG_ARGV[0] IS NOT NULL
     OR (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'A row in % cannot be changed or deleted, only closed once', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "supplier_payments_are_final" BEFORE UPDATE OR DELETE ON "supplier_payments" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
