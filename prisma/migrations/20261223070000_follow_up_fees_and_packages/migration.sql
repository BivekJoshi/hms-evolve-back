-- 1. Follow-up visits: a doctor may ask less of a patient who comes back within some days.
--    Every doctor starts without it, so nothing changes until a hospital sets it.
-- 2. Check-up packages: tests, examinations and services sold together at one price.

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "follows_id" INTEGER;

-- AlterTable
ALTER TABLE "doctor_profiles" ADD COLUMN     "follow_up_days" INTEGER,
ADD COLUMN     "follow_up_fee" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "packages" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "note" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_parts" (
    "id" SERIAL NOT NULL,
    "package_id" INTEGER NOT NULL,
    "test_id" INTEGER,
    "study_id" INTEGER,
    "service_id" INTEGER,
    "quantity" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "package_parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_sales" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "package_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "note" VARCHAR(500),
    "bill_id" INTEGER NOT NULL,
    "lab_order_id" INTEGER,
    "imaging_order_id" INTEGER,
    "sold_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_sales_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "packages_hospital_id_name_key" ON "packages"("hospital_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "package_parts_package_id_test_id_key" ON "package_parts"("package_id", "test_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_parts_package_id_study_id_key" ON "package_parts"("package_id", "study_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_parts_package_id_service_id_key" ON "package_parts"("package_id", "service_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_sales_bill_id_key" ON "package_sales"("bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_sales_lab_order_id_key" ON "package_sales"("lab_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "package_sales_imaging_order_id_key" ON "package_sales"("imaging_order_id");

-- CreateIndex
CREATE INDEX "package_sales_hospital_id_created_at_idx" ON "package_sales"("hospital_id", "created_at");

-- CreateIndex
CREATE INDEX "package_sales_patient_id_idx" ON "package_sales"("patient_id");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_follows_id_fkey" FOREIGN KEY ("follows_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_parts" ADD CONSTRAINT "package_parts_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_parts" ADD CONSTRAINT "package_parts_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "lab_tests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_parts" ADD CONSTRAINT "package_parts_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "imaging_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_parts" ADD CONSTRAINT "package_parts_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_lab_order_id_fkey" FOREIGN KEY ("lab_order_id") REFERENCES "lab_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_imaging_order_id_fkey" FOREIGN KEY ("imaging_order_id") REFERENCES "imaging_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_sales" ADD CONSTRAINT "package_sales_sold_by_id_fkey" FOREIGN KEY ("sold_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_follow_up_valid"
  CHECK (("follow_up_days" IS NULL) = ("follow_up_fee" IS NULL) AND "follow_up_days" BETWEEN 1 AND 365 AND "follow_up_fee" >= 0);
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_follows_another" CHECK ("follows_id" <> "id");

ALTER TABLE "packages" ADD CONSTRAINT "packages_price_valid" CHECK ("price" >= 0);
ALTER TABLE "package_parts" ADD CONSTRAINT "package_parts_one_thing"
  CHECK (num_nonnulls("test_id", "study_id", "service_id") = 1 AND "quantity" >= 1 AND ("quantity" = 1 OR "service_id" IS NOT NULL));

CREATE TRIGGER "package_sales_are_final" BEFORE UPDATE OR DELETE ON "package_sales" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();

-- Nothing new names a patient whose record was joined to another. The migration
-- joined_records_are_closed sees to that for every table there is when it runs. Where it
-- ran before this one, package_sales is new to it.
DO $$
BEGIN
  IF to_regprocedure('"refuse_joined_patient"()') IS NOT NULL THEN
    CREATE TRIGGER "joined_patient_is_closed" BEFORE INSERT ON "package_sales" FOR EACH ROW EXECUTE FUNCTION "refuse_joined_patient"();
  END IF;
END $$;
