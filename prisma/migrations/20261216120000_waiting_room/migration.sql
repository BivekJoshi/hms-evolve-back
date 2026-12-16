-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "called_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "doctor_profiles" ADD COLUMN     "room" VARCHAR(40);

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "board_code" VARCHAR(24);

-- CreateIndex
CREATE UNIQUE INDEX "hospitals_board_code_key" ON "hospitals"("board_code");

