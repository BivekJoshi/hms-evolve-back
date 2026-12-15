-- Demos asked for on the landing page, answered by the platform's admins.
CREATE TABLE "demo_requests" (
    "id" SERIAL NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),
    "answered_by_id" INTEGER,

    CONSTRAINT "demo_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "demo_requests_answered_at_created_at_idx" ON "demo_requests"("answered_at", "created_at");

ALTER TABLE "demo_requests" ADD CONSTRAINT "demo_requests_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Asking twice before an answer is one request.
CREATE UNIQUE INDEX "demo_requests_open_email_key" ON "demo_requests"("email") WHERE "answered_at" IS NULL;
