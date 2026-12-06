-- Initial schema. Money is stored in paise (integer), times as ISO-8601 UTC strings.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  role        TEXT NOT NULL CHECK (role IN ('customer', 'driver', 'admin')),
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  google_sub  TEXT UNIQUE,
  name        TEXT NOT NULL,
  phone       TEXT,
  photo_url   TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,           -- sha256 of the cookie value; the raw token is never stored
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX sessions_user_id ON sessions(user_id);

CREATE TABLE driver_profiles (
  user_id              TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  approved             INTEGER NOT NULL DEFAULT 0,
  can_drive_manual     INTEGER NOT NULL DEFAULT 1,
  can_drive_automatic  INTEGER NOT NULL DEFAULT 1,
  online               INTEGER NOT NULL DEFAULT 0,
  last_lat             REAL,
  last_lng             REAL,
  last_seen_at         TEXT,
  notes                TEXT                -- verification notes: licence, police verification, etc.
);

CREATE TABLE cars (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL REFERENCES users(id),
  make                 TEXT NOT NULL,
  model                TEXT NOT NULL,
  transmission         TEXT NOT NULL CHECK (transmission IN ('manual', 'automatic')),
  registration_number  TEXT NOT NULL,
  deleted_at           TEXT,
  created_at           TEXT NOT NULL
);
CREATE INDEX cars_owner_id ON cars(owner_id);

CREATE TABLE pricing_rules (
  id                     INTEGER PRIMARY KEY CHECK (id = 1),   -- single row for now; per-city later
  base_fare_paise        INTEGER NOT NULL,
  base_minutes           INTEGER NOT NULL,
  extra_block_minutes    INTEGER NOT NULL,
  extra_block_paise      INTEGER NOT NULL,
  night_surcharge_paise  INTEGER NOT NULL,
  night_start_hour       INTEGER NOT NULL,
  night_end_hour         INTEGER NOT NULL,
  commission_bps         INTEGER NOT NULL,
  updated_at             TEXT NOT NULL
);

-- Placeholder prices: Rs 350 for the first 2 hours, Rs 75 per extra 30 minutes,
-- Rs 200 if any part of the trip falls between 22:00 and 06:00 IST, 20% commission.
INSERT INTO pricing_rules VALUES (1, 35000, 120, 30, 7500, 20000, 22, 6, 2000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE bookings (
  id                    TEXT PRIMARY KEY,
  customer_id           TEXT NOT NULL REFERENCES users(id),
  car_id                TEXT NOT NULL REFERENCES cars(id),
  driver_id             TEXT REFERENCES users(id),
  status                TEXT NOT NULL CHECK (status IN ('searching', 'assigned', 'in_progress', 'completed', 'cancelled')),
  payment_status        TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'waived')),
  pickup_address        TEXT NOT NULL,
  pickup_lat            REAL NOT NULL,
  pickup_lng            REAL NOT NULL,
  scheduled_at          TEXT,              -- NULL = instant booking
  estimated_minutes     INTEGER NOT NULL,
  estimated_fare_paise  INTEGER NOT NULL,
  otp                   TEXT NOT NULL,     -- customer reads it to the driver to start the trip
  pricing_snapshot      TEXT NOT NULL,     -- JSON PricingRules at booking time, so price changes don't touch open bookings
  started_at            TEXT,
  ended_at              TEXT,
  fare_paise            INTEGER,
  commission_paise      INTEGER,
  driver_earning_paise  INTEGER,
  cancel_reason         TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX bookings_status ON bookings(status);
CREATE INDEX bookings_customer_id ON bookings(customer_id);
CREATE INDEX bookings_driver_id ON bookings(driver_id);

-- Every status change, who made it and why. Used for support and disputes.
CREATE TABLE booking_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id   TEXT NOT NULL REFERENCES bookings(id),
  from_status  TEXT,
  to_status    TEXT NOT NULL,
  actor_id     TEXT REFERENCES users(id),
  note         TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX booking_events_booking_id ON booking_events(booking_id);

-- Razorpay payments (filled in once the Razorpay integration lands).
CREATE TABLE payments (
  id                   TEXT PRIMARY KEY,
  booking_id           TEXT NOT NULL REFERENCES bookings(id),
  razorpay_order_id    TEXT UNIQUE,
  razorpay_payment_id  TEXT UNIQUE,
  amount_paise         INTEGER NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('created', 'captured', 'failed', 'refunded')),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX payments_booking_id ON payments(booking_id);

-- Money paid out to drivers by hand (bank transfer / UPI), recorded by an admin.
CREATE TABLE payouts (
  id            TEXT PRIMARY KEY,
  driver_id     TEXT NOT NULL REFERENCES users(id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  reference     TEXT,                      -- UTR / UPI reference
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL
);
CREATE INDEX payouts_driver_id ON payouts(driver_id);
