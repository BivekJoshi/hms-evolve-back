-- CreateEnum
CREATE TYPE "CleaningKind" AS ENUM ('BED', 'SPILL', 'ROUND', 'OTHER');

-- CreateEnum
CREATE TYPE "CleaningStatus" AS ENUM ('TO_DO', 'DOING', 'DONE', 'CANCELLED');

-- CreateTable
CREATE TABLE "cleaning_tasks" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "kind" "CleaningKind" NOT NULL,
    "status" "CleaningStatus" NOT NULL DEFAULT 'TO_DO',
    "ward_id" INTEGER,
    "bed_id" INTEGER,
    "place" VARCHAR(160),
    "note" VARCHAR(255),
    "is_urgent" BOOLEAN NOT NULL DEFAULT false,
    "request_key" VARCHAR(64),
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_by_id" INTEGER,
    "started_at" TIMESTAMP(3),
    "closed_by_id" INTEGER,
    "closed_at" TIMESTAMP(3),
    "result" VARCHAR(255),

    CONSTRAINT "cleaning_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cleaning_tasks_hospital_id_status_idx" ON "cleaning_tasks"("hospital_id", "status");

-- CreateIndex
CREATE INDEX "cleaning_tasks_bed_id_status_idx" ON "cleaning_tasks"("bed_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cleaning_tasks_hospital_id_request_key_key" ON "cleaning_tasks"("hospital_id", "request_key");

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_bed_id_fkey" FOREIGN KEY ("bed_id") REFERENCES "beds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "cleaning_tasks" ADD CONSTRAINT "cleaning_tasks_valid" CHECK (
  ("kind" = 'BED') = ("bed_id" IS NOT NULL) AND ("bed_id" IS NULL OR "ward_id" IS NOT NULL) AND ("ward_id" IS NOT NULL OR "place" IS NOT NULL)
  AND ("started_at" IS NULL) = ("started_by_id" IS NULL) AND ("closed_at" IS NULL) = ("closed_by_id" IS NULL)
  AND ("status" IN ('DONE', 'CANCELLED')) = ("closed_at" IS NOT NULL) AND ("status" <> 'DOING' OR "started_at" IS NOT NULL)
);

-- What was done stays on record.
CREATE FUNCTION "keep_closed_cleaning"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A cleaning task that is closed cannot be changed or deleted';
END $$;
CREATE TRIGGER "cleaning_tasks_are_kept" BEFORE UPDATE OR DELETE ON "cleaning_tasks" FOR EACH ROW WHEN (OLD."closed_at" IS NOT NULL) EXECUTE FUNCTION "keep_closed_cleaning"();
