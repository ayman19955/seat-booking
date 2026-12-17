-- Up Migration

CREATE TABLE waitlist_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- strict join order (timestamps can tie)
  event_id    text NOT NULL REFERENCES events(id),
  user_id     text NOT NULL,
  section     text NOT NULL,
  seat_count  smallint NOT NULL CHECK (seat_count BETWEEN 1 AND 6),   -- "count" in the API
  status      text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX waitlist_one_waiting_per_user_section
  ON waitlist_entries (event_id, user_id, section) WHERE status = 'waiting';           -- ALREADY_ON_WAITLIST
CREATE INDEX waitlist_waiting_in_order ON waitlist_entries (event_id, section, seq) WHERE status = 'waiting';
CREATE INDEX waitlist_by_user ON waitlist_entries (user_id);

ALTER TABLE holds ADD COLUMN from_waitlist_entry_id uuid REFERENCES waitlist_entries(id);  -- set on offers
CREATE UNIQUE INDEX holds_one_offer_per_entry
  ON holds (from_waitlist_entry_id) WHERE from_waitlist_entry_id IS NOT NULL;           -- R7: one offer per entry

CREATE TABLE seat_releases (                 -- the job queue between "seats released" and "waitlist checked"
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id      text NOT NULL REFERENCES events(id),
  section       text NOT NULL,
  hold_id       uuid NOT NULL REFERENCES holds(id),
  reason        text NOT NULL CHECK (reason IN ('expired', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,                 -- null = still to do
  offers_made   smallint,
  attempts      int NOT NULL DEFAULT 0,      -- failed tries (a crash doesn't count: it can't write)
  last_error    text,
  CONSTRAINT seat_releases_once_per_hold_section UNIQUE (hold_id, section)              -- R10 backstop
);
CREATE INDEX seat_releases_pending ON seat_releases (id) WHERE processed_at IS NULL;

ALTER TABLE seats ADD COLUMN release_id bigint REFERENCES seat_releases(id);   -- kept back for the waitlist
ALTER TABLE seats DROP CONSTRAINT seats_one_owner,
  ADD CONSTRAINT seats_one_owner CHECK (num_nonnulls(hold_id, booking_id, release_id) <= 1);   -- R1
CREATE INDEX seats_by_release ON seats (release_id) WHERE release_id IS NOT NULL;

-- Down Migration

-- Dropping a column also drops its indexes (seats_by_release, holds_one_offer_per_entry).
ALTER TABLE seats
  DROP CONSTRAINT seats_one_owner,
  DROP COLUMN release_id,
  ADD CONSTRAINT seats_one_owner CHECK (num_nonnulls(hold_id, booking_id) <= 1);
DROP TABLE seat_releases;
ALTER TABLE holds DROP COLUMN from_waitlist_entry_id;
DROP TABLE waitlist_entries;
