-- Insurance: the hospital's insurers, and what each patient is insured with.

-- CreateEnum
CREATE TYPE "InsurerKind" AS ENUM ('GOVERNMENT', 'SOCIAL_SECURITY', 'PRIVATE');

-- CreateEnum
CREATE TYPE "ClaimedBy" AS ENUM ('HOSPITAL', 'PATIENT', 'EITHER');

-- CreateTable
CREATE TABLE "insurers" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "kind" "InsurerKind" NOT NULL,
    "claimed_by" "ClaimedBy" NOT NULL,
    "patient_percent" DECIMAL(5,2),
    "phone" VARCHAR(50),
    "note" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_insurances" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "insurer_id" INTEGER NOT NULL,
    "member_no" VARCHAR(60) NOT NULL,
    "valid_from" DATE,
    "valid_until" DATE,
    "patient_percent" DECIMAL(5,2),
    "card_key" VARCHAR(255),
    "card_mime_type" VARCHAR(100),
    "added_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by_id" INTEGER,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "patient_insurances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "insurers_hospital_id_name_key" ON "insurers"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "patient_insurances_patient_id_idx" ON "patient_insurances"("patient_id");

-- CreateIndex
CREATE INDEX "patient_insurances_insurer_id_idx" ON "patient_insurances"("insurer_id");

-- AddForeignKey
ALTER TABLE "insurers" ADD CONSTRAINT "insurers_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_insurer_id_fkey" FOREIGN KEY ("insurer_id") REFERENCES "insurers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "insurers" ADD CONSTRAINT "insurers_valid" CHECK (
  ("patient_percent" IS NULL OR "patient_percent" BETWEEN 0 AND 100)
  AND (("claimed_by" = 'PATIENT') = ("patient_percent" IS NULL))
);
ALTER TABLE "patient_insurances" ADD CONSTRAINT "patient_insurances_valid" CHECK (
  ("patient_percent" IS NULL OR "patient_percent" BETWEEN 0 AND 100)
  AND "valid_until" >= "valid_from"
  AND (("card_key" IS NULL) = ("card_mime_type" IS NULL))
  AND (("removed_at" IS NULL) = ("removed_by_id" IS NULL))
);
-- Each insurer once per patient, not counting what was removed.
CREATE UNIQUE INDEX "patient_insurances_once" ON "patient_insurances" ("patient_id", "insurer_id") WHERE "removed_at" IS NULL;
