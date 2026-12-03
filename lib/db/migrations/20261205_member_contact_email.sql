-- Contact email captured at in-app sign-up (name, email, phone; SMS sign-in).
-- Unverified on purpose: email sign-in still matches members.email only. Additive and safe to re-run.
ALTER TABLE members ADD COLUMN IF NOT EXISTS contact_email text;
