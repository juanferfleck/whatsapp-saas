-- ============================================================
-- Migration: 20261206000000_known_contacts
-- Agente WhatsApp — people the business already has in its address book
--
-- The WhatsApp profile name is whatever the person typed on their own phone, so
-- the agent can never tell someone the owner already knows from a stranger and
-- keeps asking "¿Tu nombre es…?". This table holds the names the business
-- itself has for a number (the enrolment sheet, the owner's Google contacts),
-- loaded in bulk from outside the app. The agent reads it to skip the question.
--
-- phone_key is phoneKey() from src/features/inbox/services/phone.ts, so the
-- number matches whichever way WhatsApp, the sheet or a phone book wrote it.
-- Internal table: only the service role reads or writes it (RLS on, no policy,
-- no grant for anon or signed-in sessions).
-- ============================================================

CREATE TABLE IF NOT EXISTS known_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  phone_key TEXT NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  CONSTRAINT uq_known_contacts_workspace_phone UNIQUE (workspace_id, phone_key)
);

DROP TRIGGER IF EXISTS trg_known_contacts_updated_at ON known_contacts;
CREATE TRIGGER trg_known_contacts_updated_at
  BEFORE UPDATE ON known_contacts FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE known_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON known_contacts FROM anon, authenticated;

-- ============================================================
-- End of migration: 20261206000000_known_contacts
-- ============================================================
