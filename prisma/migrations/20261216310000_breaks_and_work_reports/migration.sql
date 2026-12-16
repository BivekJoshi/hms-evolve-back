-- CreateEnum
CREATE TYPE "WorkDayRating" AS ENUM ('SMOOTH', 'OK', 'DIFFICULT');

-- AlterTable
ALTER TABLE "attendance" ADD COLUMN     "break_minutes" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "attendance_breaks" (
    "id" SERIAL NOT NULL,
    "attendance_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "attendance_breaks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_reports" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "text" VARCHAR(4000),
    "blocker" VARCHAR(500),
    "rating" "WorkDayRating",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMP(3),

    CONSTRAINT "work_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attendance_breaks_attendance_id_idx" ON "attendance_breaks"("attendance_id");

-- CreateIndex
CREATE INDEX "work_reports_hospital_id_day_idx" ON "work_reports"("hospital_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "work_reports_user_id_day_key" ON "work_reports"("user_id", "day");

-- AddForeignKey
ALTER TABLE "attendance_breaks" ADD CONSTRAINT "attendance_breaks_attendance_id_fkey" FOREIGN KEY ("attendance_id") REFERENCES "attendance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Rules Prisma's schema can't express ------------------------------------------

ALTER TABLE "attendance" ADD CONSTRAINT "attendance_break_minutes" CHECK ("break_minutes" >= 0);

ALTER TABLE "attendance_breaks" ADD CONSTRAINT "attendance_breaks_end_after_start" CHECK ("ended_at" >= "started_at");
CREATE UNIQUE INDEX "attendance_breaks_one_at_a_time" ON "attendance_breaks"("attendance_id") WHERE "ended_at" IS NULL;
CREATE TRIGGER "attendance_breaks_are_final" BEFORE UPDATE OR DELETE ON "attendance_breaks" FOR EACH ROW EXECUTE FUNCTION "only_close_once"('ended_at');

ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_say_something" CHECK ("text" IS NOT NULL OR "blocker" IS NOT NULL OR "rating" IS NOT NULL);
