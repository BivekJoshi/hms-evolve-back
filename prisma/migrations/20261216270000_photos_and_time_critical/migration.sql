-- AlterTable
ALTER TABLE "medicines" ADD COLUMN     "is_time_critical" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "patients" ADD COLUMN     "photo_at" TIMESTAMP(3),
ADD COLUMN     "photo_key" VARCHAR(255),
ADD COLUMN     "photo_type" VARCHAR(100);


-- The photo, its kind and its day go together.
ALTER TABLE "patients" ADD CONSTRAINT "patients_photo_whole" CHECK (num_nulls("photo_key", "photo_type", "photo_at") IN (0, 3));
