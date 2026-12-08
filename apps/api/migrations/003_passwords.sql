-- Email and password sign-in for customers (apps/api/src/lib/passwords.ts).
-- NULL for accounts that sign in with Google only. Nobody can prove they own an email by typing it,
-- so the API clears this when the email's owner signs in with Google, or when an admin makes the
-- account a driver.
ALTER TABLE users ADD COLUMN password_hash TEXT;
