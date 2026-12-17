-- The phone numbers of patients and their contacts in the one form they are now kept and
-- looked for in (src/utils/search.js): digits only, without the country code of Nepal.
-- Several numbers stay side by side, and anything that isn't only numbers stays as it is.
CREATE FUNCTION pg_temp.in_one_form(typed TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT CASE
    WHEN bool_and(part ~ '^[+0-9\s().-]+$' AND number ~ '^\+?[0-9]{7,15}$') THEN string_agg(number, ', ' ORDER BY place)
    ELSE typed
  END
  FROM (
    SELECT place, part, regexp_replace(regexp_replace(digits, '^(\+|00)?977([0-9]{8})$', '0\2'), '^(\+|00)?977([0-9]{9,10})$', '\2') AS number
    FROM (
      SELECT place, part, regexp_replace(btrim(part), '(?!^\+)[^0-9]', '', 'g') AS digits
      FROM regexp_split_to_table(translate(typed, '०१२३४५६७८९', '0123456789'), '[,;/]') WITH ORDINALITY AS parts(part, place)
      WHERE btrim(part) <> ''
    ) AS read
  ) AS numbers
$$;

UPDATE "patients" SET "phone" = pg_temp.in_one_form("phone") WHERE "phone" <> pg_temp.in_one_form("phone");
UPDATE "patient_contacts" SET "phone" = pg_temp.in_one_form("phone") WHERE "phone" <> pg_temp.in_one_form("phone");

-- And their names with one space between the words.
UPDATE "patients" SET "name" = btrim(regexp_replace("name", '\s+', ' ', 'g')) WHERE "name" <> btrim(regexp_replace("name", '\s+', ' ', 'g'));
