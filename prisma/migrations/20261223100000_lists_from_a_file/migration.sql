-- 1. The number a patient had in the old system or on the paper file.
-- 2. What was brought in from a file: which list, by whom, how many. The file is not kept.

-- CreateEnum
CREATE TYPE "ListKind" AS ENUM ('PATIENTS', 'MEDICINES', 'SERVICES', 'LAB_TESTS', 'IMAGING_STUDIES', 'SUPPLIERS', 'STORE_ITEMS');

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "old_number" VARCHAR(40);

-- CreateTable
CREATE TABLE "list_imports" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "list" "ListKind" NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "added" INTEGER NOT NULL,
    "there" INTEGER NOT NULL,
    "left_out" INTEGER NOT NULL,
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "list_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "list_imports_hospital_id_request_key_key" ON "list_imports"("hospital_id", "request_key");

-- AddForeignKey
ALTER TABLE "list_imports" ADD CONSTRAINT "list_imports_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "list_imports" ADD CONSTRAINT "list_imports_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "list_imports" ADD CONSTRAINT "list_imports_valid" CHECK ("added" > 0 AND "there" >= 0 AND "left_out" >= 0);
CREATE TRIGGER "list_imports_are_final" BEFORE UPDATE OR DELETE ON "list_imports" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
