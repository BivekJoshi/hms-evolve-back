-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "letter_line" VARCHAR(255),
ADD COLUMN     "logo_at" TIMESTAMP(3),
ADD COLUMN     "logo_key" VARCHAR(255),
ADD COLUMN     "logo_type" VARCHAR(50);

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "device" VARCHAR(400),
ADD COLUMN     "ip" VARCHAR(64),
ADD COLUMN     "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "two_step_on" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "two_step_secret" VARCHAR(255),
ADD COLUMN     "two_step_used" INTEGER;

-- CreateTable
CREATE TABLE "recovery_codes" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "code_hash" CHAR(64) NOT NULL,

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recovery_codes_user_id_code_hash_key" ON "recovery_codes"("user_id", "code_hash");

-- AddForeignKey
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

