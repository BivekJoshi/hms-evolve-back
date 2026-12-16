-- AlterTable
ALTER TABLE "allergies" ADD COLUMN     "is_severe" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "consultations" ADD COLUMN     "warning_reason" VARCHAR(500),
ADD COLUMN     "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "medicines" ADD COLUMN     "contains" VARCHAR(255),
ADD COLUMN     "is_high_alert" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ward_medicines" ADD COLUMN     "checked_by_id" INTEGER,
ADD COLUMN     "needs_check" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "medicine_pairs" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "first" VARCHAR(120) NOT NULL,
    "second" VARCHAR(120) NOT NULL,
    "effect" VARCHAR(255) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medicine_pairs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "note_templates" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "owner_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_shared" BOOLEAN NOT NULL DEFAULT false,
    "complaint" TEXT,
    "findings" TEXT,
    "diagnosis" TEXT,
    "advice" TEXT,
    "medicines" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "note_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "medicine_pairs_hospital_id_first_second_key" ON "medicine_pairs"("hospital_id", "first", "second");

-- CreateIndex
CREATE INDEX "note_templates_hospital_id_is_shared_idx" ON "note_templates"("hospital_id", "is_shared");

-- CreateIndex
CREATE UNIQUE INDEX "note_templates_owner_id_name_key" ON "note_templates"("owner_id", "name");

-- AddForeignKey
ALTER TABLE "medicine_pairs" ADD CONSTRAINT "medicine_pairs_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medicine_pairs" ADD CONSTRAINT "medicine_pairs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checked by a second person only where a check is needed, and not by the one who gave it.
ALTER TABLE "ward_medicines" ADD CONSTRAINT "ward_medicines_checked" CHECK ("checked_by_id" IS NULL OR ("needs_check" AND "checked_by_id" <> "recorded_by_id"));
-- Going on in spite of a warning needs a reason.
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_warnings_answered" CHECK (cardinality("warnings") = 0 OR "warning_reason" IS NOT NULL);
