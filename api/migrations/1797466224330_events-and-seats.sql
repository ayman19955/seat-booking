-- Up Migration

CREATE TABLE events (
  id          text PRIMARY KEY,                 -- readable: 'summer-concert-2027', tests use 'test-<uuid>'
  name        text NOT NULL,
  starts_at   timestamptz NOT NULL,
  timezone    text NOT NULL,                    -- IANA, e.g. 'Asia/Amman'
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE seats (
  event_id  text     NOT NULL REFERENCES events(id),
  seat_id   text     NOT NULL,                  -- 'B-4-7', exactly the id the API uses
  section   text     NOT NULL CHECK (section ~ '^[A-Z]$'),
  row_no    smallint NOT NULL CHECK (row_no >= 1),    -- "row" is avoided: it is an SQL keyword
  seat_no   smallint NOT NULL CHECK (seat_no >= 1),
  PRIMARY KEY (event_id, seat_id),
  CONSTRAINT seats_position_unique UNIQUE (event_id, section, row_no, seat_no),
  CONSTRAINT seats_id_matches_position
    CHECK (seat_id = section || '-' || row_no::text || '-' || seat_no::text)
);
CREATE INDEX seats_by_section ON seats (event_id, section);

-- Down Migration

DROP TABLE seats;
DROP TABLE events;
