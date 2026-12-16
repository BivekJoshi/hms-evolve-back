-- CreateEnum
CREATE TYPE "SiteColor" AS ENUM ('GREEN', 'TEAL', 'BLUE', 'PURPLE', 'MAROON');

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "slug" VARCHAR(40);

-- Hospitals already here get an address from their name, as new ones do
-- (utils/siteAddress.js): "Star Hospital" becomes "star". Where the name is taken,
-- too short or kept for ourselves, the hospital's number is added.
WITH spelled AS (
    SELECT "id", trim(both '-' from regexp_replace(lower("name"), '[^a-z0-9]+', '-', 'g')) AS whole FROM "hospitals"
), shortened AS (
    SELECT "id", whole, trim(both '-' from regexp_replace('-' || whole || '-', '-(the|hospital|hospitals|clinic|polyclinic|pvt|private|ltd|limited|p)(?=-)', '', 'g')) AS short FROM spelled
), chosen AS (
    SELECT "id", CASE
        WHEN length(short) >= 3 AND short ~ '[a-z]' THEN short
        WHEN length(whole) >= 3 AND whole ~ '[a-z]' THEN whole
        ELSE 'hospital' END AS name FROM shortened
), cut AS (
    -- Long names end after a whole word, and leave room for a number.
    SELECT "id", CASE WHEN length(name) > 28 THEN regexp_replace(left(name, 29), '-[^-]*$', '') ELSE name END AS long_base FROM chosen
), based AS (
    SELECT "id", trim(both '-' from left(long_base, 28)) AS base FROM cut
), numbered AS (
    SELECT "id", base, row_number() OVER (PARTITION BY base ORDER BY "id") AS turn FROM based
)
UPDATE "hospitals" SET "slug" = CASE
    WHEN turn = 1 AND base NOT IN ('www', 'api', 'app', 'admin', 'mail', 'smtp', 'ftp', 'ns1', 'ns2', 'static', 'assets', 'cdn', 'help', 'support', 'status', 'blog', 'docs', 'demo', 'test', 'staging', 'login', 'signup', 'account', 'platform', 'hospital', 'hms', 'localhost', 'own')
    THEN base ELSE base || '-' || numbered."id" END
FROM numbered WHERE numbered."id" = "hospitals"."id";

ALTER TABLE "hospitals" ALTER COLUMN "slug" SET NOT NULL;

-- CreateTable
CREATE TABLE "websites" (
    "hospital_id" INTEGER NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "color" "SiteColor" NOT NULL DEFAULT 'GREEN',
    "headline" VARCHAR(120),
    "intro" VARCHAR(400),
    "about" TEXT,
    "opening_hours" VARCHAR(255),
    "emergency_phone" VARCHAR(50),
    "email" VARCHAR(255),
    "show_departments" BOOLEAN NOT NULL DEFAULT true,
    "show_doctors" BOOLEAN NOT NULL DEFAULT true,
    "cover_key" VARCHAR(255),
    "cover_type" VARCHAR(50),
    "cover_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "websites_pkey" PRIMARY KEY ("hospital_id")
);

-- CreateTable
CREATE TABLE "faqs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "question" VARCHAR(255) NOT NULL,
    "answer" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "faqs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "testimonials" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "detail" VARCHAR(120),
    "text" VARCHAR(1000) NOT NULL,
    "position" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "testimonials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "faqs_hospital_id_position_idx" ON "faqs"("hospital_id", "position");

-- CreateIndex
CREATE INDEX "testimonials_hospital_id_position_idx" ON "testimonials"("hospital_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "hospitals_slug_key" ON "hospitals"("slug");

-- AddForeignKey
ALTER TABLE "websites" ADD CONSTRAINT "websites_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "faqs" ADD CONSTRAINT "faqs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonials" ADD CONSTRAINT "testimonials_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

