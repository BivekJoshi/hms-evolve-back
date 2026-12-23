-- CreateEnum
CREATE TYPE "Diet" AS ENUM ('NORMAL', 'SOFT', 'LIQUID', 'DIABETIC', 'LOW_SALT', 'NOTHING', 'OTHER');

-- AlterTable
ALTER TABLE "allergies" ADD COLUMN     "is_food" BOOLEAN;

-- CreateTable
CREATE TABLE "stay_diets" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "diet" "Diet" NOT NULL,
    "other" VARCHAR(120),
    "note" VARCHAR(255),
    "set_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stay_diets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_times" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "starts_at" INTEGER NOT NULL,
    "service_id" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "meal_times_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_servings" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "admission_id" INTEGER NOT NULL,
    "meal_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "is_taken" BOOLEAN NOT NULL,
    "meal_name" VARCHAR(60) NOT NULL,
    "ward_name" VARCHAR(120) NOT NULL,
    "bed_name" VARCHAR(30) NOT NULL,
    "diet" "Diet",
    "diet_words" VARCHAR(120),
    "note" VARCHAR(255),
    "charge_key" VARCHAR(64),
    "marked_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by_id" INTEGER,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" VARCHAR(255),

    CONSTRAINT "meal_servings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stay_diets_admission_id_idx" ON "stay_diets"("admission_id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_times_hospital_id_name_key" ON "meal_times"("hospital_id", "name");

-- CreateIndex
CREATE INDEX "meal_servings_admission_id_meal_id_day_idx" ON "meal_servings"("admission_id", "meal_id", "day");

-- CreateIndex
CREATE INDEX "meal_servings_hospital_id_day_idx" ON "meal_servings"("hospital_id", "day");

-- AddForeignKey
ALTER TABLE "stay_diets" ADD CONSTRAINT "stay_diets_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay_diets" ADD CONSTRAINT "stay_diets_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay_diets" ADD CONSTRAINT "stay_diets_set_by_id_fkey" FOREIGN KEY ("set_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_times" ADD CONSTRAINT "meal_times_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_times" ADD CONSTRAINT "meal_times_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_meal_id_fkey" FOREIGN KEY ("meal_id") REFERENCES "meal_times"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "stay_diets" ADD CONSTRAINT "stay_diets_other" CHECK (("diet" = 'OTHER') = ("other" IS NOT NULL));
ALTER TABLE "meal_times" ADD CONSTRAINT "meal_times_in_a_day" CHECK ("starts_at" BETWEEN 0 AND 1439);
ALTER TABLE "meal_servings" ADD CONSTRAINT "meal_servings_cancelled" CHECK (("cancelled_at" IS NULL) = ("cancelled_by_id" IS NULL));

CREATE TRIGGER "stay_diets_are_final" BEFORE UPDATE OR DELETE ON "stay_diets" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
CREATE TRIGGER "meal_servings_are_final" BEFORE UPDATE OR DELETE ON "meal_servings" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('cancelled_at', 'cancelled_by_id', 'cancel_reason');

-- The meals new hospitals start with (config/meals.js), for those there are.
INSERT INTO "meal_times" ("hospital_id", "name", "starts_at")
SELECT h."id", m.name, m.starts_at FROM "hospitals" h CROSS JOIN (VALUES ('Breakfast', 480), ('Lunch', 780), ('Dinner', 1140)) AS m(name, starts_at) ORDER BY h."id", m.starts_at;
