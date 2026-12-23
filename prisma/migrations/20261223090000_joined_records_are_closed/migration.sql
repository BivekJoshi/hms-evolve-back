-- An unknown patient's record that was joined to the right one is closed
-- (patientJoin.service.js). An old page or wristband still has its number, and what is
-- written there would be lost: a deposit, an allergy, a blood group. So nothing new
-- names that patient, and the record itself stays as it is.

CREATE FUNCTION "refuse_joined_patient"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE "joined" INTEGER;
BEGIN
  -- The lock a foreign key takes as well. It waits for a join going on at this moment, and then sees it.
  SELECT "joined_to_id" INTO "joined" FROM "patients" WHERE "id" = NEW."patient_id" FOR KEY SHARE;
  IF "joined" IS NOT NULL THEN RAISE EXCEPTION 'JOINED_PATIENT %', "joined"; END IF;
  RETURN NEW;
END $$;

-- On every table that names a patient, but the log of who opened what.
DO $$
DECLARE "names_one" REGCLASS;
BEGIN
  FOR "names_one" IN
    SELECT DISTINCT k.conrelid::regclass FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
    WHERE k.contype = 'f' AND k.confrelid = '"patients"'::regclass AND a.attname = 'patient_id' AND k.conrelid <> '"audit_entries"'::regclass
  LOOP
    EXECUTE format('CREATE TRIGGER "joined_patient_is_closed" BEFORE INSERT ON %s FOR EACH ROW EXECUTE FUNCTION "refuse_joined_patient"()', "names_one");
  END LOOP;
END $$;

CREATE FUNCTION "refuse_joined_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'JOINED_PATIENT %', OLD."joined_to_id";
END $$;
CREATE TRIGGER "joined_patients_are_closed" BEFORE UPDATE ON "patients" FOR EACH ROW WHEN (OLD."joined_to_id" IS NOT NULL) EXECUTE FUNCTION "refuse_joined_change"();
