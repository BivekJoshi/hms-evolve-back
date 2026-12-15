-- CreateEnum
CREATE TYPE "HospitalStatus" AS ENUM ('PENDING_KYB', 'KYB_SUBMITTED', 'ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "KybStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "HospitalType" AS ENUM ('GENERAL', 'SPECIALTY', 'TEACHING', 'COMMUNITY', 'NURSING_HOME', 'POLYCLINIC', 'DIAGNOSTIC_CENTER');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('REGISTRATION', 'HEALTH_LICENSE', 'PAN_VAT', 'ID_PROOF', 'BANK_PROOF', 'OTHER');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'SUPER_ADMIN';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "hospital_id" INTEGER;

-- CreateTable
CREATE TABLE "hospitals" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(50),
    "status" "HospitalStatus" NOT NULL DEFAULT 'PENDING_KYB',
    "activated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hospitals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hospital_kyb" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "legal_name" VARCHAR(255),
    "hospital_type" "HospitalType",
    "registration_no" VARCHAR(120),
    "license_no" VARCHAR(120),
    "pan_vat" VARCHAR(120),
    "bed_count" INTEGER,
    "country" VARCHAR(120) DEFAULT 'Nepal',
    "province" VARCHAR(120),
    "city" VARCHAR(120),
    "street" VARCHAR(255),
    "postal_code" VARCHAR(30),
    "authorized_person_name" VARCHAR(255),
    "designation" VARCHAR(120),
    "email" VARCHAR(255),
    "phone" VARCHAR(50),
    "bank_name" VARCHAR(255),
    "account_name" VARCHAR(255),
    "account_no" VARCHAR(120),
    "branch" VARCHAR(255),
    "status" "KybStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "submitted_at" TIMESTAMP(3),
    "reviewed_by_id" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hospital_kyb_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hospital_documents" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "type" "DocumentType" NOT NULL DEFAULT 'OTHER',
    "storage_key" VARCHAR(255) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(120) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "uploaded_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hospital_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "hospital_kyb_hospital_id_key" ON "hospital_kyb"("hospital_id");

-- CreateIndex
CREATE INDEX "hospital_kyb_status_idx" ON "hospital_kyb"("status");

-- CreateIndex
CREATE INDEX "hospital_documents_hospital_id_type_idx" ON "hospital_documents"("hospital_id", "type");

-- CreateIndex
CREATE INDEX "users_hospital_id_idx" ON "users"("hospital_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_kyb" ADD CONSTRAINT "hospital_kyb_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_kyb" ADD CONSTRAINT "hospital_kyb_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hospital_documents" ADD CONSTRAINT "hospital_documents_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
