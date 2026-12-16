-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "JournalKind" AS ENUM ('EXPENSE', 'INCOME', 'TRANSFER', 'OPENING', 'GENERAL');

-- AlterTable
ALTER TABLE "dispense_lines" ADD COLUMN     "cost" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "last_journal_no" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "payroll_runs" ADD COLUMN     "booked_on" DATE;

-- AlterTable
ALTER TABLE "stock_batches" ADD COLUMN     "value" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "stock_movements" ADD COLUMN     "delivery_id" INTEGER,
ADD COLUMN     "value" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "accounts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "type" "AccountType" NOT NULL,
    "role" VARCHAR(30),
    "is_money" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "entry_no" INTEGER NOT NULL,
    "kind" "JournalKind" NOT NULL,
    "day" DATE NOT NULL,
    "memo" VARCHAR(255) NOT NULL,
    "party" VARCHAR(160),
    "reference" VARCHAR(100),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" INTEGER,
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" SERIAL NOT NULL,
    "entry_id" INTEGER NOT NULL,
    "account_id" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_counts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "expected" DECIMAL(14,2) NOT NULL,
    "counted" DECIMAL(14,2) NOT NULL,
    "notes" JSONB NOT NULL DEFAULT '{}',
    "note" VARCHAR(255),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "book_closings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "through_day" DATE NOT NULL,
    "balances" JSONB NOT NULL,
    "note" VARCHAR(255),
    "closed_by_id" INTEGER NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopened_at" TIMESTAMP(3),
    "reopened_by_id" INTEGER,
    "reopen_reason" VARCHAR(255),

    CONSTRAINT "book_closings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_hospital_id_code_key" ON "accounts"("hospital_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_hospital_id_role_key" ON "accounts"("hospital_id", "role");

-- CreateIndex
CREATE INDEX "journal_entries_hospital_id_day_idx" ON "journal_entries"("hospital_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_hospital_id_entry_no_key" ON "journal_entries"("hospital_id", "entry_no");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_hospital_id_request_key_key" ON "journal_entries"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "journal_lines_entry_id_idx" ON "journal_lines"("entry_id");

-- CreateIndex
CREATE INDEX "journal_lines_account_id_idx" ON "journal_lines"("account_id");

-- CreateIndex
CREATE INDEX "cash_counts_hospital_id_created_at_idx" ON "cash_counts"("hospital_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cash_counts_hospital_id_request_key_key" ON "cash_counts"("hospital_id", "request_key");

-- CreateIndex
CREATE INDEX "book_closings_hospital_id_through_day_idx" ON "book_closings"("hospital_id", "through_day");

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "book_closings" ADD CONSTRAINT "book_closings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "book_closings" ADD CONSTRAINT "book_closings_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "book_closings" ADD CONSTRAINT "book_closings_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- What stock cost ---------------------------------------------------------------
-- Stock already there is valued at the price its batch was last bought for.

ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_are_final";
ALTER TABLE "dispense_lines" DISABLE TRIGGER "dispense_lines_are_final";
UPDATE "stock_batches" SET "value" = "quantity" * COALESCE("unit_cost", 0);
UPDATE "stock_movements" s SET "value" = s."quantity" * COALESCE(b."unit_cost", 0) FROM "stock_batches" b WHERE b."id" = s."batch_id";
UPDATE "stock_movements" s SET "delivery_id" = d."id" FROM "deliveries" d
  WHERE s."change" = 'RECEIVED' AND d."hospital_id" = s."hospital_id" AND s."reason" = 'Delivery ' || d."delivery_no";
UPDATE "dispense_lines" l SET "cost" = l."quantity" * COALESCE(b."unit_cost", 0) FROM "stock_batches" b WHERE b."id" = l."batch_id";
ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_are_final";
ALTER TABLE "dispense_lines" ENABLE TRIGGER "dispense_lines_are_final";

ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_value_goes_with_it" CHECK ("value" >= 0 AND ("quantity" > 0 OR "value" = 0));

-- As before, and now the value has to be explained as well.
CREATE OR REPLACE FUNCTION "check_stock_explained"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE moved BIGINT; moved_value NUMERIC; held INTEGER; held_value NUMERIC; batch INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'stock_batches' THEN batch := NEW."id"; ELSE batch := NEW."batch_id"; END IF;
  SELECT COALESCE(SUM("quantity"), 0), COALESCE(SUM("value"), 0) INTO moved, moved_value FROM "stock_movements" WHERE "batch_id" = batch;
  SELECT "quantity", "value" INTO held, held_value FROM "stock_batches" WHERE "id" = batch;
  IF moved <> held OR moved_value <> held_value THEN
    RAISE EXCEPTION 'Stock of batch % is % worth % but its records add up to % worth %', batch, held, held_value, moved, moved_value;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER "stock_is_explained" ON "stock_batches";
CREATE CONSTRAINT TRIGGER "stock_is_explained" AFTER INSERT OR UPDATE OF "quantity", "value" ON "stock_batches"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_stock_explained"();

-- The day a finished payroll counts in the books ----------------------------------

UPDATE "payroll_runs" SET "booked_on" = LEAST("to_day", ("finished_at" + INTERVAL '5 hours 45 minutes')::date) WHERE "finished_at" IS NOT NULL;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_booked" CHECK (("finished_at" IS NULL) = ("booked_on" IS NULL));

-- The books ---------------------------------------------------------------------

-- The accounts new hospitals start with (config/accounts.js), for those there are.
INSERT INTO "accounts" ("hospital_id", "code", "name", "type", "role", "is_money")
SELECT h."id", a.code, a.name, a.type::"AccountType", a.role, a.is_money FROM "hospitals" h CROSS JOIN (VALUES
  ('1010', 'Cash in hand', 'ASSET', 'CASH', true),
  ('1020', 'Bank account', 'ASSET', 'BANK', true),
  ('1030', 'Card payments on the way to the bank', 'ASSET', 'CARD', true),
  ('1040', 'Online payments on the way to the bank', 'ASSET', 'ONLINE', true),
  ('1200', 'Medicines in stock', 'ASSET', 'STOCK', false),
  ('1500', 'Equipment and furniture', 'ASSET', NULL, false),
  ('2010', 'Owed to suppliers', 'LIABILITY', 'SUPPLIERS', false),
  ('2020', 'Patients'' deposits', 'LIABILITY', 'DEPOSITS', false),
  ('2030', 'Tax collected on bills', 'LIABILITY', 'TAX', false),
  ('2040', 'Salaries still to pay', 'LIABILITY', 'SALARIES_OWED', false),
  ('2050', 'Taken from salaries, to pay on', 'LIABILITY', 'DEDUCTIONS', false),
  ('2100', 'Loans', 'LIABILITY', NULL, false),
  ('3010', 'Opening balances', 'EQUITY', 'OPENING', false),
  ('3020', 'Owner''s money put in or taken out', 'EQUITY', NULL, false),
  ('4010', 'Consultations', 'INCOME', 'CONSULTATION', false),
  ('4020', 'Services', 'INCOME', 'SERVICE', false),
  ('4030', 'Medicines', 'INCOME', 'MEDICINE', false),
  ('4040', 'Lab tests', 'INCOME', 'LAB', false),
  ('4050', 'X-rays and scans', 'INCOME', 'IMAGING', false),
  ('4060', 'Beds', 'INCOME', 'BED', false),
  ('4110', 'Discounts given', 'INCOME', 'DISCOUNT', false),
  ('4120', 'Refunds given', 'INCOME', 'REFUND', false),
  ('4200', 'Credits from suppliers', 'INCOME', 'SUPPLIER_CREDIT', false),
  ('4900', 'Other income', 'INCOME', NULL, false),
  ('5010', 'Cost of medicines given out', 'EXPENSE', 'MEDICINE_COST', false),
  ('5020', 'Medicines expired, lost or corrected', 'EXPENSE', 'STOCK_LOSS', false),
  ('5100', 'Salaries', 'EXPENSE', 'SALARIES', false),
  ('5200', 'Rent', 'EXPENSE', NULL, false),
  ('5210', 'Electricity and water', 'EXPENSE', NULL, false),
  ('5220', 'Repairs and maintenance', 'EXPENSE', NULL, false),
  ('5230', 'Cleaning and laundry', 'EXPENSE', NULL, false),
  ('5240', 'Office supplies', 'EXPENSE', NULL, false),
  ('5250', 'Medical supplies', 'EXPENSE', NULL, false),
  ('5260', 'Phone and internet', 'EXPENSE', NULL, false),
  ('5270', 'Bank and card charges', 'EXPENSE', 'CHARGES', false),
  ('5280', 'Cash missing or too much', 'EXPENSE', 'CASH_DIFFERENCE', false),
  ('5900', 'Other expenses', 'EXPENSE', NULL, false)
) AS a(code, name, type, role, is_money) ORDER BY h."id", a.code;

ALTER TABLE "accounts" ADD CONSTRAINT "accounts_money_is_an_asset" CHECK (NOT "is_money" OR "type" = 'ASSET');
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_cancelled" CHECK (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL));
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_not_zero" CHECK ("amount" <> 0);
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_valid" CHECK ("counted" >= 0);
ALTER TABLE "book_closings" ADD CONSTRAINT "book_closings_reopened" CHECK (("reopened_at" IS NULL) = ("reopened_by_id" IS NULL));

CREATE TRIGGER "journal_entries_are_final" BEFORE UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');
CREATE TRIGGER "journal_lines_are_final" BEFORE UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "cash_counts_are_final" BEFORE UPDATE OR DELETE ON "cash_counts" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "book_closings_are_final" BEFORE UPDATE OR DELETE ON "book_closings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('reopened_at', 'reopened_by_id', 'reopen_reason');

-- What comes out of one account goes into another. Checked when the transaction ends.
CREATE FUNCTION "check_journal_balances"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry INTEGER; total NUMERIC; lines INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN entry := NEW."id"; ELSE entry := NEW."entry_id"; END IF;
  SELECT COALESCE(SUM("amount"), 0), COUNT(*) INTO total, lines FROM "journal_lines" WHERE "entry_id" = entry;
  IF lines < 2 OR total <> 0 THEN RAISE EXCEPTION 'The two sides of journal entry % differ by %', entry, total; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "journal_balances" AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_journal_balances"();
CREATE CONSTRAINT TRIGGER "journal_line_balances" AFTER INSERT ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "check_journal_balances"();
