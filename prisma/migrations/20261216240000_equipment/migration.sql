-- CreateEnum
CREATE TYPE "EquipmentStatus" AS ENUM ('IN_USE', 'BROKEN', 'RETIRED');

-- CreateEnum
CREATE TYPE "EquipmentEventKind" AS ENUM ('SERVICE', 'CALIBRATION', 'FAULT', 'REPAIR', 'RETIRED');

-- CreateTable
CREATE TABLE "equipment" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "maker" VARCHAR(120),
    "model" VARCHAR(120),
    "serial_no" VARCHAR(80),
    "place" VARCHAR(120),
    "bought_on" DATE,
    "warranty_until" DATE,
    "service_every" INTEGER,
    "calibrate_every" INTEGER,
    "next_service_on" DATE,
    "next_calibration_on" DATE,
    "note" VARCHAR(500),
    "status" "EquipmentStatus" NOT NULL DEFAULT 'IN_USE',
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "equipment_events" (
    "id" SERIAL NOT NULL,
    "equipment_id" INTEGER NOT NULL,
    "kind" "EquipmentEventKind" NOT NULL,
    "day" DATE NOT NULL,
    "done_by" VARCHAR(160),
    "note" VARCHAR(500),
    "request_key" VARCHAR(64) NOT NULL,
    "created_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "equipment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "equipment_hospital_id_status_idx" ON "equipment"("hospital_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "equipment_events_equipment_id_request_key_key" ON "equipment_events"("equipment_id", "request_key");

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment_events" ADD CONSTRAINT "equipment_events_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equipment_events" ADD CONSTRAINT "equipment_events_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "equipment" ADD CONSTRAINT "equipment_months" CHECK ("service_every" BETWEEN 1 AND 120 AND "calibrate_every" BETWEEN 1 AND 120);
CREATE TRIGGER "equipment_events_are_final" BEFORE UPDATE OR DELETE ON "equipment_events" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
