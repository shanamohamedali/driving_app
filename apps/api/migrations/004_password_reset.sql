-- 1 once the account has proven it owns its email by entering a code we emailed it (password reset).
-- Only verified passwords survive a Google sign-in or approval as a driver, and only they open a
-- driver account.
ALTER TABLE users ADD COLUMN password_verified INTEGER NOT NULL DEFAULT 0;

-- One live code per email. Only a hash is stored; codes expire after 15 minutes or 5 wrong tries.
CREATE TABLE password_codes (
  email       TEXT PRIMARY KEY COLLATE NOCASE,
  code_hash   TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
