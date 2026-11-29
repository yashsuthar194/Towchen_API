-- AlterTable: add formated_id column to consent_request
ALTER TABLE "consent_request"
ADD COLUMN IF NOT EXISTS "formated_id" VARCHAR(255) NOT NULL DEFAULT '';

-- Backfill existing rows before creating the unique index
UPDATE "consent_request"
SET "formated_id" = 'CNS' || LPAD("id"::text, 7, '0')
WHERE "formated_id" = '' OR "formated_id" IS NULL;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "consent_request_formated_id_key"
ON "consent_request"("formated_id");

-- Trigger to generate formatted ID for consent_request (CNS0000001)
CREATE OR REPLACE FUNCTION generate_consent_formatted_id()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.id IS NULL THEN
        NEW.id := nextval(pg_get_serial_sequence('consent_request', 'id'));
    END IF;

    NEW.formated_id := 'CNS' || LPAD(NEW.id::text, 7, '0');

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Create Trigger for consent_request
DROP TRIGGER IF EXISTS trg_consent_request_formatted_id ON "consent_request";
CREATE TRIGGER trg_consent_request_formatted_id
BEFORE INSERT ON "consent_request"
FOR EACH ROW
EXECUTE FUNCTION generate_consent_formatted_id();
