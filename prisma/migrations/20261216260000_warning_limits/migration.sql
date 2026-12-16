-- CreateEnum
CREATE TYPE "WarningLimitKind" AS ENUM ('WAIT_MINUTES', 'WAITING_COUNT', 'BEDS_PERCENT', 'LAB_MINUTES');

-- CreateTable
CREATE TABLE "warning_limits" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "kind" "WarningLimitKind" NOT NULL,
    "above" INTEGER NOT NULL,

    CONSTRAINT "warning_limits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "warning_limits_hospital_id_kind_key" ON "warning_limits"("hospital_id", "kind");

-- AddForeignKey
ALTER TABLE "warning_limits" ADD CONSTRAINT "warning_limits_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

