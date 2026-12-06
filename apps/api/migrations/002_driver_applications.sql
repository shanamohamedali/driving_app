-- Applications from the public "Drive with us" form. Kept minimal on purpose:
-- documents (licence, police verification) are checked in person, not collected online.

CREATE TABLE driver_applications (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  phone                TEXT NOT NULL,       -- +91XXXXXXXXXX
  email                TEXT,
  district             TEXT NOT NULL,
  years_driving        INTEGER NOT NULL,
  can_drive_manual     INTEGER NOT NULL,
  can_drive_automatic  INTEGER NOT NULL,
  heard_from           TEXT,
  status               TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'approved', 'rejected')),
  admin_notes          TEXT,
  driver_user_id       TEXT REFERENCES users(id),   -- set when approved
  consent_at           TEXT NOT NULL,       -- when they agreed to be contacted and to the privacy policy
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX driver_applications_status ON driver_applications(status);
CREATE INDEX driver_applications_phone ON driver_applications(phone);
