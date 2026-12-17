-- A verified hospital's page is at its address from the start. Null: its admin has not
-- chosen yet, and services/hospital/website.service.js decides.
ALTER TABLE "websites" ALTER COLUMN "is_published" DROP NOT NULL,
ALTER COLUMN "is_published" DROP DEFAULT,
ALTER COLUMN "show_doctors" SET DEFAULT false,
ALTER COLUMN "is_listed" SET DEFAULT false,
ADD COLUMN     "address" VARCHAR(255);

-- Until now every page began offline, whether anyone wanted that or not. One that was
-- taken offline on purpose stays so. The others open now, and a page names doctors, and
-- search engines list it, only once the admin says so: both used to be on by themselves and
-- were saved along with everything else, so nobody can tell who wanted them.
UPDATE "websites" SET "is_published" = NULL, "show_doctors" = false, "is_listed" = false
WHERE NOT "is_published" AND NOT EXISTS (
    SELECT 1 FROM "audit_entries" WHERE "audit_entries"."hospital_id" = "websites"."hospital_id" AND "text" = 'Your web page is no longer public'
);

-- From here on, null means that nobody has chosen: those are the pages that open now.

-- The ready-made front page has new words, true of every hospital. Where the old ones
-- were added and never changed or published, the new ones below take their place.
DELETE FROM "site_pages"
WHERE NOT EXISTS (SELECT 1 FROM "websites" WHERE "websites"."hospital_id" = "site_pages"."hospital_id" AND "is_published" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "site_page_versions" WHERE "page_id" = "site_pages"."id")
  AND "slug" = 'home' AND "sections" = '[{
    "type": "STEPS",
    "title": "How a visit works",
    "ground": "TINT",
    "items": [
        { "title": "Come to the front desk", "text": "Tell us whom you want to see, or what troubles you. You get a token with your number." },
        { "title": "Wait for your number", "text": "It shows on the screen in the waiting room, with the room to go to." },
        { "title": "See the doctor", "text": "Bring old reports, and the medicines you take." },
        { "title": "Tests and medicines", "text": "The laboratory and the pharmacy get what the doctor ordered. You need not carry papers from desk to desk." }
    ]
}]'::jsonb;

-- Their front pages get the ready-made sections that new hospitals start with
-- (config/siteStarters.js), unless there are sections of their own. The app reads every
-- time as UTC, which the database's own clock need not show.
WITH ready AS (
    SELECT now() AT TIME ZONE 'UTC' AS "at", '{
        "title": "Front page",
        "summary": null,
        "sections": [{
            "type": "TEXT",
            "title": "What to bring",
            "ground": "PLAIN",
            "text": "- Old reports, X-rays and prescriptions\n- The medicines you take now\n- Your insurance card, if you have one\n- The phone number of someone we can call"
        }, {
            "type": "STEPS",
            "title": "How a visit works",
            "ground": "TINT",
            "items": [
                { "title": "Come to the front desk", "text": "Tell us whom you want to see, or what troubles you." },
                { "title": "See the doctor, or have your test", "text": "Say what troubles you and since when, and what you are allergic to. Ask about anything that isn’t clear." },
                { "title": "Before you go", "text": "Ask when to come back or when your report is ready, and whom to call if you feel worse." }
            ]
        }]
    }'::jsonb AS content
), added AS (
    INSERT INTO "site_pages" ("hospital_id", "slug", "title", "sections", "live", "published_at", "created_at", "updated_at")
    SELECT "hospitals"."id", 'home', content->>'title', content->'sections', content, "at", "at", "at"
    FROM "hospitals" LEFT JOIN "websites" ON "websites"."hospital_id" = "hospitals"."id" CROSS JOIN ready
    WHERE "websites"."is_published" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "site_pages" WHERE "site_pages"."hospital_id" = "hospitals"."id" AND "slug" = 'home')
    RETURNING "id", "live", "published_at"
)
INSERT INTO "site_page_versions" ("page_id", "content", "created_at") SELECT "id", "live", "published_at" FROM added;

-- And their admins are told.
INSERT INTO "notices" ("hospital_id", "user_id", "text", "page", "created_at")
SELECT "hospitals"."id", "users"."id", 'Your hospital has a web page. See what it says, and whether visitors can see it.', 'WEBSITE', now() AT TIME ZONE 'UTC'
FROM "users" JOIN "hospitals" ON "hospitals"."id" = "users"."hospital_id" LEFT JOIN "websites" ON "websites"."hospital_id" = "hospitals"."id"
WHERE "users"."role" = 'ADMIN' AND "users"."is_active" AND "hospitals"."status" = 'ACTIVE' AND "websites"."is_published" IS NULL;
