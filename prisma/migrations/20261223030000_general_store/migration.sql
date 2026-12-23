-- CreateEnum
CREATE TYPE "StoreCategory" AS ENUM ('MEDICAL', 'LINEN', 'STATIONERY', 'CLEANING', 'OTHER');

-- CreateEnum
CREATE TYPE "StoreChange" AS ENUM ('RECEIVED', 'ISSUED', 'RETURNED', 'COUNTED', 'THROWN_AWAY');

-- CreateEnum
CREATE TYPE "StoreRequestStatus" AS ENUM ('ASKED', 'APPROVED', 'GIVEN', 'REFUSED', 'CANCELLED');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_store_request_no" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "deliveries" ADD COLUMN     "is_store" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "store_items" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "unit" VARCHAR(30) NOT NULL,
    "category" "StoreCategory" NOT NULL,
    "low_at" INTEGER NOT NULL DEFAULT 0,
    "place" VARCHAR(120),
    "note" VARCHAR(255),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_batches" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "item_id" INTEGER NOT NULL,
    "batch_no" VARCHAR(60),
    "expires_on" DATE,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_movements" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "change" "StoreChange" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balance" INTEGER NOT NULL,
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "delivery_id" INTEGER,
    "handover_id" INTEGER,
    "request_line_id" INTEGER,
    "returns_id" INTEGER,
    "reason" VARCHAR(255),
    "request_key" VARCHAR(64),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_delivery_lines" (
    "id" SERIAL NOT NULL,
    "delivery_id" INTEGER NOT NULL,
    "item_id" INTEGER NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "free_quantity" INTEGER NOT NULL DEFAULT 0,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "store_delivery_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_requests" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "request_no" INTEGER NOT NULL,
    "department_id" INTEGER,
    "ward_id" INTEGER,
    "status" "StoreRequestStatus" NOT NULL DEFAULT 'ASKED',
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "asked_by_id" INTEGER NOT NULL,
    "asked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" INTEGER,
    "decided_at" TIMESTAMP(3),
    "answer" VARCHAR(255),

    CONSTRAINT "store_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_request_lines" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER NOT NULL,
    "item_id" INTEGER NOT NULL,
    "asked" INTEGER NOT NULL,
    "approved" INTEGER,
    "given" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "store_request_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_handovers" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "given_by_id" INTEGER NOT NULL,
    "given_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by_id" INTEGER,
    "received_at" TIMESTAMP(3),
    "received_note" VARCHAR(255),

    CONSTRAINT "store_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_items_hospital_id_name_key" ON "store_items"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "store_batches_item_id_idx" ON "store_batches"("item_id");

-- CreateIndex
CREATE INDEX "store_batches_hospital_id_expires_on_idx" ON "store_batches"("hospital_id", "expires_on");

-- CreateIndex
CREATE INDEX "store_movements_batch_id_idx" ON "store_movements"("batch_id");

-- CreateIndex
CREATE INDEX "store_movements_hospital_id_created_at_idx" ON "store_movements"("hospital_id", "created_at");

-- CreateIndex
CREATE INDEX "store_movements_delivery_id_idx" ON "store_movements"("delivery_id");

-- CreateIndex
CREATE INDEX "store_movements_handover_id_idx" ON "store_movements"("handover_id");

-- CreateIndex
CREATE INDEX "store_movements_request_line_id_idx" ON "store_movements"("request_line_id");

-- CreateIndex
CREATE INDEX "store_movements_returns_id_idx" ON "store_movements"("returns_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_movements_hospital_id_request_key_key" ON "store_movements"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "store_delivery_lines_delivery_id_idx" ON "store_delivery_lines"("delivery_id");

-- CreateIndex
CREATE INDEX "store_delivery_lines_item_id_idx" ON "store_delivery_lines"("item_id");

-- CreateIndex
CREATE INDEX "store_delivery_lines_batch_id_idx" ON "store_delivery_lines"("batch_id");

-- CreateIndex
CREATE INDEX "store_requests_hospital_id_status_idx" ON "store_requests"("hospital_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "store_requests_hospital_id_request_no_key" ON "store_requests"("hospital_id", "request_no");

-- CreateIndex
CREATE UNIQUE INDEX "store_requests_hospital_id_request_key_key" ON "store_requests"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "store_request_lines_item_id_idx" ON "store_request_lines"("item_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_request_lines_request_id_item_id_key" ON "store_request_lines"("request_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_handovers_request_id_request_key_key" ON "store_handovers"("request_id", "request_key");

-- AddForeignKey
ALTER TABLE "store_items" ADD CONSTRAINT "store_items_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_items" ADD CONSTRAINT "store_items_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_batches" ADD CONSTRAINT "store_batches_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_batches" ADD CONSTRAINT "store_batches_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "store_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "store_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "store_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_request_line_id_fkey" FOREIGN KEY ("request_line_id") REFERENCES "store_request_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_returns_id_fkey" FOREIGN KEY ("returns_id") REFERENCES "store_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_delivery_lines" ADD CONSTRAINT "store_delivery_lines_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_delivery_lines" ADD CONSTRAINT "store_delivery_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "store_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_delivery_lines" ADD CONSTRAINT "store_delivery_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "store_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_asked_by_id_fkey" FOREIGN KEY ("asked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_request_lines" ADD CONSTRAINT "store_request_lines_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "store_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_request_lines" ADD CONSTRAINT "store_request_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "store_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_handovers" ADD CONSTRAINT "store_handovers_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "store_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_handovers" ADD CONSTRAINT "store_handovers_given_by_id_fkey" FOREIGN KEY ("given_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_handovers" ADD CONSTRAINT "store_handovers_received_by_id_fkey" FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "store_items" ADD CONSTRAINT "store_items_low" CHECK ("low_at" >= 0);
ALTER TABLE "store_batches" ADD CONSTRAINT "store_never_below_zero" CHECK ("quantity" >= 0 AND "value" >= 0 AND ("quantity" > 0 OR "value" = 0));
ALTER TABLE "store_movements" ADD CONSTRAINT "store_movements_valid" CHECK (
  "balance" >= 0
  AND CASE "change" WHEN 'COUNTED' THEN true WHEN 'ISSUED' THEN "quantity" < 0 WHEN 'THROWN_AWAY' THEN "quantity" < 0 ELSE "quantity" > 0 END
  AND ("change" = 'RETURNED') = ("returns_id" IS NOT NULL)
  AND ("change" = 'ISSUED') = ("handover_id" IS NOT NULL)
);
ALTER TABLE "store_delivery_lines" ADD CONSTRAINT "store_delivery_lines_valid" CHECK ("quantity" >= 0 AND "free_quantity" >= 0 AND "quantity" + "free_quantity" > 0 AND "unit_cost" >= 0 AND "amount" = ROUND("quantity" * "unit_cost", 2));
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_for_one_place" CHECK (("department_id" IS NULL) <> ("ward_id" IS NULL));
ALTER TABLE "store_request_lines" ADD CONSTRAINT "store_request_lines_valid" CHECK ("asked" > 0 AND "given" >= 0 AND ("approved" IS NULL AND "given" = 0 OR "approved" BETWEEN "given" AND "asked"));
ALTER TABLE "store_handovers" ADD CONSTRAINT "store_handovers_received" CHECK (("received_at" IS NULL) = ("received_by_id" IS NULL));

CREATE TRIGGER "store_movements_are_final" BEFORE UPDATE OR DELETE ON "store_movements" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "store_delivery_lines_are_final" BEFORE UPDATE OR DELETE ON "store_delivery_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "store_handovers_are_final" BEFORE UPDATE OR DELETE ON "store_handovers" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('received_at', 'received_by_id', 'received_note');

-- As for medicines: no stock without the movements that explain it.
CREATE FUNCTION "check_store_explained"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE moved BIGINT; moved_value NUMERIC; held INTEGER; held_value NUMERIC; batch INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'store_batches' THEN batch := NEW."id"; ELSE batch := NEW."batch_id"; END IF;
  SELECT COALESCE(SUM("quantity"), 0), COALESCE(SUM("value"), 0) INTO moved, moved_value FROM "store_movements" WHERE "batch_id" = batch;
  SELECT "quantity", "value" INTO held, held_value FROM "store_batches" WHERE "id" = batch;
  IF moved <> held OR moved_value <> held_value THEN
    RAISE EXCEPTION 'Store batch % is % worth % but its records add up to % worth %', batch, held, held_value, moved, moved_value;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "store_is_explained" AFTER INSERT OR UPDATE OF "quantity", "value" ON "store_batches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_store_explained"();
CREATE CONSTRAINT TRIGGER "store_movement_is_applied" AFTER INSERT ON "store_movements"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_store_explained"();

-- The accounts of the general store (config/accounts.js), for the hospitals there are.
-- One that uses the number for an account of its own gets the next free one.
INSERT INTO "accounts" ("hospital_id", "code", "name", "type", "role")
SELECT h."id", free.code, a.name, a.type::"AccountType", a.role FROM "hospitals" h CROSS JOIN (VALUES
  ('1210', 'General store', 'ASSET', 'STORE'),
  ('5030', 'Store goods used', 'EXPENSE', 'STORE_USED'),
  ('5040', 'Store goods lost, thrown away or corrected', 'EXPENSE', 'STORE_LOSS')
) AS a(code, name, type, role) CROSS JOIN LATERAL (
  SELECT n.code FROM (SELECT 0 AS i, a.code AS code UNION ALL SELECT i, a.code || '-' || i FROM generate_series(1, 99) i) n
  WHERE NOT EXISTS (SELECT 1 FROM "accounts" x WHERE x."hospital_id" = h."id" AND x."code" = n.code) ORDER BY n.i LIMIT 1
) free ORDER BY h."id", a.code;
