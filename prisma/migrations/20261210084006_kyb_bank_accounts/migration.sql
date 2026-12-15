-- A hospital can now have several bank accounts. They move out of hospital_kyb
-- into their own table; any account already entered is carried over as primary.

-- CreateTable
CREATE TABLE "hospital_bank_accounts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "bank_name" VARCHAR(255) NOT NULL,
    "branch" VARCHAR(255),
    "account_name" VARCHAR(255) NOT NULL,
    "account_no" VARCHAR(120) NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hospital_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hospital_bank_accounts_hospital_id_idx" ON "hospital_bank_accounts"("hospital_id");

-- AddForeignKey
ALTER TABLE "hospital_bank_accounts" ADD CONSTRAINT "hospital_bank_accounts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Carry over existing bank details (before the old columns go)
INSERT INTO "hospital_bank_accounts" ("hospital_id", "bank_name", "branch", "account_name", "account_no", "is_primary")
SELECT "hospital_id",
       COALESCE("bank_name", ''),
       "branch",
       COALESCE("account_name", ''),
       COALESCE("account_no", ''),
       true
FROM "hospital_kyb"
WHERE COALESCE("bank_name", "account_name", "account_no", "branch") IS NOT NULL;

-- AlterTable
ALTER TABLE "hospital_kyb" DROP COLUMN "account_name",
DROP COLUMN "account_no",
DROP COLUMN "bank_name",
DROP COLUMN "branch";
