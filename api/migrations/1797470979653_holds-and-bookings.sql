-- Up Migration

CREATE TABLE holds (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    text NOT NULL REFERENCES events(id),
  user_id     text NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  seat_ids    text[] NOT NULL CHECK (cardinality(seat_ids) BETWEEN 1 AND 6),  -- what was held (kept after release)
  status      text NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'confirmed', 'expired', 'cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '10 minutes',      -- R4: DB clock, same now() as created_at
  ended_at    timestamptz,                                                     -- when status left 'active'
  CONSTRAINT holds_ended_at_matches_status CHECK ((status = 'active') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX holds_one_active_per_user ON holds (event_id, user_id) WHERE status = 'active';  -- R2
CREATE INDEX holds_active_by_expiry ON holds (expires_at) WHERE status = 'active';                  -- expiry worker
CREATE INDEX holds_by_user ON holds (user_id);

CREATE TABLE bookings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    text NOT NULL REFERENCES events(id),
  user_id     text NOT NULL,
  hold_id     uuid NOT NULL REFERENCES holds(id),
  seat_ids    text[] NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bookings_one_per_hold UNIQUE (hold_id)                            -- a hold is confirmed at most once
);
CREATE INDEX bookings_by_user ON bookings (user_id);

ALTER TABLE seats
  ADD COLUMN hold_id    uuid REFERENCES holds(id),
  ADD COLUMN booking_id uuid REFERENCES bookings(id),
  ADD CONSTRAINT seats_one_owner CHECK (num_nonnulls(hold_id, booking_id) <= 1);   -- R1
CREATE INDEX seats_by_hold    ON seats (hold_id)    WHERE hold_id IS NOT NULL;
CREATE INDEX seats_by_booking ON seats (booking_id) WHERE booking_id IS NOT NULL;

-- Down Migration

-- Dropping the columns also drops their indexes (seats_by_hold, seats_by_booking).
ALTER TABLE seats
  DROP CONSTRAINT seats_one_owner,
  DROP COLUMN booking_id,
  DROP COLUMN hold_id;
DROP TABLE bookings;
DROP TABLE holds;
