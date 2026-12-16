-- CreateEnum
CREATE TYPE "SiteDesign" AS ENUM ('BOARD', 'JOURNAL', 'NIGHT', 'GARDEN');

-- CreateEnum
CREATE TYPE "ThemeMode" AS ENUM ('LIGHT', 'DARK', 'SYSTEM');

-- CreateEnum
CREATE TYPE "PostKind" AS ENUM ('NEWS', 'HEALTH', 'NOTICE');

-- AlterTable
ALTER TABLE "websites" ADD COLUMN     "accent" VARCHAR(7) NOT NULL DEFAULT '#D9930D',
ADD COLUMN     "design" "SiteDesign" NOT NULL DEFAULT 'BOARD',
ADD COLUMN     "footer_menu" JSONB,
ADD COLUMN     "header_menu" JSONB,
ADD COLUMN     "is_listed" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "search_text" VARCHAR(160),
ADD COLUMN     "social_links" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "takes_messages" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "theme_mode" "ThemeMode" NOT NULL DEFAULT 'LIGHT';

-- A hospital may now have any colour: the five there were become what they looked like.
ALTER TABLE "websites" ALTER COLUMN "color" DROP DEFAULT,
ALTER COLUMN "color" TYPE VARCHAR(7) USING CASE "color"::text
    WHEN 'TEAL' THEN '#0E6170'
    WHEN 'BLUE' THEN '#1C4F8C'
    WHEN 'PURPLE' THEN '#5B3A8C'
    WHEN 'MAROON' THEN '#8A2436'
    ELSE '#0B5D4B' END,
ALTER COLUMN "color" SET DEFAULT '#0B5D4B';

-- DropEnum
DROP TYPE "SiteColor";

-- CreateTable
CREATE TABLE "site_pages" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "summary" VARCHAR(300),
    "sections" JSONB NOT NULL DEFAULT '[]',
    "live" JSONB,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_page_versions" (
    "id" SERIAL NOT NULL,
    "page_id" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_page_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_posts" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "kind" "PostKind" NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "summary" VARCHAR(300),
    "body" TEXT NOT NULL,
    "picture_id" INTEGER,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_files" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "alt" VARCHAR(200),
    "file_key" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(50) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_messages" (
    "id" SERIAL NOT NULL,
    "hospital_id" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(50) NOT NULL,
    "email" VARCHAR(255),
    "text" VARCHAR(2000) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),
    "answered_by_id" INTEGER,

    CONSTRAINT "site_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "site_pages_hospital_id_slug_key" ON "site_pages"("hospital_id", "slug");

-- CreateIndex
CREATE INDEX "site_page_versions_page_id_id_idx" ON "site_page_versions"("page_id", "id");

-- CreateIndex
CREATE INDEX "site_posts_hospital_id_published_at_idx" ON "site_posts"("hospital_id", "published_at");

-- CreateIndex
CREATE UNIQUE INDEX "site_posts_hospital_id_slug_key" ON "site_posts"("hospital_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "site_files_file_key_key" ON "site_files"("file_key");

-- CreateIndex
CREATE INDEX "site_files_hospital_id_id_idx" ON "site_files"("hospital_id", "id");

-- CreateIndex
CREATE INDEX "site_messages_hospital_id_answered_at_idx" ON "site_messages"("hospital_id", "answered_at");

-- AddForeignKey
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_page_versions" ADD CONSTRAINT "site_page_versions_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "site_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_posts" ADD CONSTRAINT "site_posts_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_posts" ADD CONSTRAINT "site_posts_picture_id_fkey" FOREIGN KEY ("picture_id") REFERENCES "site_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_files" ADD CONSTRAINT "site_files_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_messages" ADD CONSTRAINT "site_messages_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_messages" ADD CONSTRAINT "site_messages_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

