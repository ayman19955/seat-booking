# Event Seat Booking Service: Implementation Plan

> This file is saved as `docs/plans/seat-booking.md`. `docs/TASK.md` is the source of truth for every requirement; this plan says how we meet each one.
> Track progress with the **Status** line of each part (`not started` / `in progress` / `done`).

## Context

This is the Shlenpower hiring task: a backend, workers and one web page for selling seats to one popular event, built so that it stays correct when many requests arrive at once. Reviewers clone the repo, run `docker compose up`, the tests and the load script, and look at rules R1, R5, R7, R8 and R10 first.

`api/` is a fresh NestJS 12 project (CommonJS, Jest 30, TypeScript 6). It still contains the sample `AppController`/`AppService`. Nothing else exists yet.

This plan covers the whole repo: the stack, the folder layout, the full database schema, how each rule R1–R10 is enforced, the SQL of the main flows, how T1–T5 are tested, and the work split into 12 parts of one commit each. You come from Laravel, so the plan explains what each part does and why, not only which files it adds.

---

## How we work through this plan

- **One part = one commit**, message `Part N: <title>`. Do the parts in order. Each part ends with a **Done when** list you can run yourself.
- **The AI never commits on its own.** After each part it reports what it did and what it ran, then stops. You check the part yourself and say when to commit. The commit message stays `Part N: <title>`.
- Backend first (Parts 1–9), then the web page (10), then README and DESIGN.md (11), then the optional 3D view (12).
- **Windows commands**: use `curl.exe`. In PowerShell, plain `curl` runs a different command (`Invoke-WebRequest`). `docker compose …` and `npm …` work the same in PowerShell and Git Bash.
- **Integration tests test the containers, not your local files.** After changing API or worker code, run `docker compose up -d --build` before `npm run test:integration`.
- **When the AI gets something wrong**, add a line to the log at the end of this file. That log becomes the README section "Where the AI was wrong". The **Verify** notes in some parts mark places where I'm not sure about a tool's current behavior; check them first.

### Parts at a glance

| # | Part | Rules / tests |
|---|------|---------------|
| 1 | Skeleton: Docker, nginx, migrations, seed, /health | setup |
| 2 | Request basics: X-User-Id, error format, CORS, event and seat reads | |
| 3 | Holds: hold, confirm, cancel, GET /me | R1 R2 R3 R4 R5 R6, **T1** |
| 4 | Expiry workers (2 processes) | R4 R5, **T2** |
| 5 | Rate limit | R8, **T4** |
| 6 | Waitlist and offers | R7 |
| 7 | Crash safety | R10, **T3** |
| 8 | Idempotency | R9, **T5** |
| 9 | Load script | R1 under load |
| 10 | Web page (Next.js) | section 5 of TASK |
| 11 | README and DESIGN.md | section 7 of TASK |
| 12 | *Optional:* 3D view from your seat | |

**Changes to your suggested order, and why:**
- **GET /me moved from Part 2 to Part 3.** Before holds exist it has nothing to return, so it would only be placeholder code.
- **Rate limit and idempotency are split, and the rate limit moves up to Part 5.** The rate limit is small, independent, and one of the five rules reviewers check first (R8). Idempotency (R9) is not on that list, and it is the trickiest change to the hold and confirm transactions, so it gets its own commit after the waitlist.
- **Waitlist (Part 6) and crash safety (Part 7) are separate commits.** Part 6 makes offers correct. Part 7 adds the deliberate-crash mechanism and T3. Each stays reviewable.
- **The load script (Part 9) comes before the web page.** It is the strongest proof of R1. If it finds a deadlock or a 500, we want that while the backend is fresh in mind, not after the UI work.
- **README and DESIGN.md come after the page.** They describe the finished system, including the page's live-update choice.

---

## Stack and libraries

| Need | Choice | Why |
|------|--------|-----|
| Runtime | Node 24 (Docker `node:24-alpine`) | NestJS 12 packages are ESM-only. Our CommonJS project loads them through `require(esm)`, which needs Node ≥ 22.12. |
| API | NestJS 12, Express adapter (as generated) | Required by TASK. |
| Database access | **`pg` (node-postgres) with hand-written SQL** | Most of the correctness here is in SQL: conditional updates, row locks, `SKIP LOCKED`, partial unique indexes. With `pg`, each statement in the code is exactly what PostgreSQL runs. Every statement is one repository method with a small row type (see "Layers"). Without an ORM, nothing can create or change tables by itself. |
| Migrations | **`node-pg-migrate`, migrations as plain `.sql` files** | Like `php artisan migrate`: it records applied files in a `pgmigrations` table, runs each file in a transaction, and takes a lock so two runners never collide. We write all the SQL ourselves. |
| Redis client | `ioredis` | Runs Lua scripts, which the atomic rate limit needs. |
| Validation | `zod`, called explicitly with `schema.safeParse(body)` in the controller | Rules read like Laravel validation rules, and we build the 400 error in our own format. No pipe hides what happens. |
| Background work | **No queue library. PostgreSQL tables + `FOR UPDATE SKIP LOCKED`** | See below. |
| Tests | Jest (already set up) + Node's built-in `fetch` + `pg` + `ioredis` | Integration tests act as clients of the running stack: HTTP through nginx, and SQL for setup and checks. We skip `supertest`, because it calls the app directly and skips nginx and the second instance. |
| Load script | TypeScript run with `tsx` | Runs a `.ts` file directly. The script has no decorators, so tsx's lack of decorator metadata doesn't matter. |
| Web | Next.js (App Router), React, TypeScript, plain CSS | Required by TASK. No UI library. |
| 3D (optional) | `three`, `@react-three/fiber`, `@react-three/drei` | As you suggested. Loaded only in the browser, only when the modal opens. |

**Why no BullMQ** (TASK suggests it, but leaves the choice to us). Every background job here must change the database atomically with the work that caused it. Take an expiry: a BullMQ delayed job per hold means two writes, one to PostgreSQL (the hold) and one to Redis (the job). They can't be one transaction. If the API crashes between them, that hold never expires. BullMQ also delivers *at least once*, so we would still need the same database guards for exactly-once effects, plus a sweeper for lost jobs. With job rows in PostgreSQL, "release the seats" and "create the job" commit together, and `SKIP LOCKED` lets two workers share the work safely. DESIGN.md will describe BullMQ as the approach we considered and rejected.

### Laravel → NestJS / Next.js map

| Laravel | Here |
|---------|------|
| Service provider + route group | Nest **module** (`events.module.ts`): lists a feature's controllers and providers |
| Controller | Nest **controller**: decorators like `@Get('events/:eventId')` replace `routes/api.php` |
| Class resolved from the container | Nest **provider** (`@Injectable()` service or repository), injected through the constructor |
| Service class + `DB::transaction()` | `*.service.ts`: business rules, with `BEGIN` / `COMMIT` / `ROLLBACK` written out |
| Repository class (queries only) | `*.repository.ts`: one method per SQL statement; the service hands it the transaction's client |
| API Resource (`HoldResource`) | `holds/holds.responses.ts`: the hold and confirm response bodies |
| Job class with `handle()` | `expireOneHold()` / `processOneRelease()`: own their transaction, use the repositories |
| Middleware that can block (`auth`) | Nest **guard** (`UserIdGuard`), runs before the controller method |
| `Handler::render()` | Nest **exception filter** (`ApiErrorFilter`): turns every thrown error into our JSON |
| `FormRequest` rules | A `zod` schema plus `safeParse` in the controller |
| `php artisan queue:work` | `node dist/worker.js`: a Nest **application context**, the same container without HTTP |
| `php artisan migrate` / `db:seed` | `npm run migrate` (node-pg-migrate) / `npm run seed` |
| Blade view | Next.js **server component** (`page.tsx`), rendered on the server |
| Vue/Alpine part with state | Next.js **client component** (`'use client'`), runs in the browser |

---

## Key design decisions (and where I changed your proposal)

Your proposal holds up. These are the changes and additions:

1. **Hold = lock and read first, then the conditional UPDATE.** You proposed one conditional UPDATE plus a row count. I add one step before it: `SELECT … WHERE seat_id = ANY($ids) ORDER BY seat_id FOR UPDATE`. That step:
   - gives the **exact** list of unavailable seats. Recomputing it after a rollback can be wrong if a seat was freed in between.
   - separates *unknown* seat ids (400) from *taken* seats (409) in the same query.
   - **locks rows in one fixed order.** Two overlapping multi-seat holds then can't deadlock, and neither can a hold and the waitlist worker.

   The conditional UPDATE stays as the write and as a second guard. Its row count must still match.
2. **Expiry and offering are two separate jobs, joined by a `seat_releases` table.** Releasing a hold's seats happens in the API (cancel) or in the expiry worker. In the same transaction it inserts one `seat_releases` row per section. The waitlist worker then takes that row and makes the offers in a second transaction. Each step is atomic. If a worker crashes between them, nothing is lost, because the job row is durable. This keeps the slow waitlist work out of the API's cancel request.
3. **Released seats are kept back for the waitlist** (your answer): `seats.release_id` points at the release job. Such seats show as `held` until the worker offers them or frees them. R7's "first to the waitlist, otherwise back on sale" then holds even for a user polling the map every second.
4. **No queue library.** PostgreSQL is the queue (see above).
5. **Expiry checks use `clock_timestamp()`, not `now()`.** In PostgreSQL, `now()` is frozen at the *start* of the transaction. `clock_timestamp()` is the database clock at the moment the check runs. Creation still uses `now()`, so `created_at` and `expires_at` come from the same instant and are exactly 10 minutes apart (R4).
6. **Rate limit = sliding window, not a fixed counter.** A per-minute counter allows 20 requests in 2 seconds across a minute boundary. A Redis sorted set of request times, updated by one Lua script, allows at most 10 in *any* 60 seconds. The script uses Redis's own clock, so both API instances share one clock.
7. **Idempotency record in the same transaction as the work.** The key row is claimed at the start of the hold/confirm transaction and filled with the response before COMMIT. Key and effect commit together, or neither does. A concurrent duplicate waits on the key's primary key, then replays. Business errors (409 etc.) are stored too, using a SAVEPOINT. The body is stored as `json`, not `jsonb`: `jsonb` reorders keys, and replays must be byte-identical.
8. **One expiry per transaction.** Your list says workers use `SKIP LOCKED` and do release plus offer in one transaction. With decision 2, each piece of work is one transaction: "expire one hold" or "process one release job". That matches TASK's wording ("each piece of work (an expiry, an offer)").

---

## Repository structure

```
.
├── docker-compose.yml          – postgres, redis, migrate, api-1, api-2, worker-1, worker-2, nginx, web (+ "tools" profile for tests/load)
├── .gitattributes              – LF line endings everywhere (CRLF breaks shell commands and configs inside Linux containers)
├── .gitignore                  – node_modules, dist, .next, coverage
├── README.md                   – run, tests, load, assumptions, skipped, next steps, "Where the AI was wrong"
├── DESIGN.md                   – ≤ 2 pages: double booking, 50k/200k scale, monitoring, rejected approach
├── docs/
│   ├── TASK.md                 – the task (source of truth)
│   └── plans/seat-booking.md   – this plan
├── nginx/
│   └── nginx.conf              – :80 inside (8080 outside), round-robin to api-1 and api-2, never resends a request
├── api/
│   ├── Dockerfile              – stage "build" (all deps + source + dist, used by tools) and stage "runtime" (prod deps + dist + migrations)
│   ├── .dockerignore
│   ├── package.json            – scripts: build, start, start:worker, migrate, migrate:create, seed, test, test:unit, test:integration, load
│   ├── migrations/             – plain SQL, applied in order by node-pg-migrate
│   │   ├── <ts>_events-and-seats.sql
│   │   ├── <ts>_holds-and-bookings.sql
│   │   ├── <ts>_waitlist-and-releases.sql
│   │   └── <ts>_idempotency-keys.sql
│   ├── src/
│   │   ├── main.ts                         – API process: X-Instance header, error filter, CORS, shutdown hooks, listen
│   │   ├── worker.ts                       – worker process: Nest application context (no HTTP), writes a boot marker to Redis
│   │   ├── app.module.ts                   – root module of the API; imports the feature modules
│   │   ├── config.ts                       – reads and checks environment variables once; exports a typed object
│   │   ├── database/database.module.ts     – one pg Pool per process (token PG_POOL); ends it on shutdown
│   │   ├── database/queryable.ts           – interface Queryable: what every repository method takes first (the pool, or a client in a transaction)
│   │   ├── database/pg-errors.ts           – '23505' (unique violation) and the constraint names; services use it to pick the API error
│   │   ├── redis/redis.module.ts           – one ioredis client per process (token REDIS)
│   │   ├── common/api-error.ts             – class ApiError(status, code, message, extra?, headers?) and errorBody()
│   │   ├── common/api-error.filter.ts      – turns every thrown error into { "error": { "code", "message", ... } }
│   │   ├── common/user-id.guard.ts         – X-User-Id must be 1–50 characters, else 400 INVALID_REQUEST
│   │   ├── common/is-uuid.ts               – lets a service answer 404 for a malformed id before any SQL runs
│   │   ├── health/health.controller.ts     – GET /health: SELECT 1 and PING, no X-User-Id needed (checks connections, so no repository)
│   │   ├── events/events.controller.ts     – GET /events/:eventId, GET /events/:eventId/seats; writes the response bodies
│   │   ├── events/events.service.ts        – EVENT_NOT_FOUND; calls the repository with the pool
│   │   ├── events/events.repository.ts     – eventExists, findEvent, listSections, listSeatsWithStatus (seat status computed in SQL)
│   │   ├── holds/holds.controller.ts       – POST /events/:eventId/holds, POST /holds/:holdId/confirm, DELETE /holds/:holdId: rate limit, validation, status codes
│   │   ├── holds/holds.service.ts          – the hold, confirm and cancel transactions: lock order and business errors, no SQL
│   │   ├── holds/holds.repository.ts       – SQL for holds, bookings and a hold's seats; due holds, release job inserts, idempotency keys
│   │   ├── holds/holds.schemas.ts          – zod schema for the hold body
│   │   ├── holds/holds.responses.ts        – holdCreatedBody(), holdConfirmedBody(): the 201 and 200 bodies (like a Laravel API Resource)
│   │   ├── holds/release-hold-seats.ts     – THE one function that releases a hold's seats, inside the caller's transaction (cancel and expiry)
│   │   ├── holds/hold-rate-limiter.ts      – R8: Lua sliding window in Redis
│   │   ├── holds/idempotency.ts            – R9: hashRequest() (the key's SQL is in holds.repository.ts)
│   │   ├── waitlist/waitlist.controller.ts – POST /events/:eventId/waitlist, DELETE /waitlist/:entryId
│   │   ├── waitlist/waitlist.service.ts    – join and leave: checks and business errors
│   │   ├── waitlist/waitlist.repository.ts – SQL for waitlist entries and for working through a release job
│   │   ├── waitlist/waitlist.schemas.ts    – zod schema for { section, count }
│   │   ├── me/me.controller.ts             – GET /me; writes the body
│   │   ├── me/me.service.ts                – calls the repository with the pool
│   │   ├── me/me.repository.ts             – active hold, bookings, waitlist entries with positions, server time
│   │   ├── worker/worker.module.ts         – providers of the worker process: the loops and the repositories they use
│   │   ├── worker/expiry.loop.ts           – loop: expireOneHold() until none is due, then sleep 500 ms
│   │   ├── worker/expire-one-hold.ts       – one expiry = one transaction, SQL through HoldsRepository (plain function; T2 calls it too)
│   │   ├── worker/waitlist.loop.ts         – loop: processOneRelease() until none is pending, then sleep 500 ms
│   │   ├── worker/process-one-release.ts   – one release job = one transaction, SQL through Waitlist/HoldsRepository: offers in join order, the rest back on sale
│   │   ├── worker/pick-offer-seats.ts      – pure function: adjacent seats in one row if possible, else any
│   │   ├── worker/pick-offer-seats.spec.ts – unit tests for it
│   │   ├── worker/fault-injection.ts       – crash on purpose when a test asks (only with FAULT_INJECTION=on)
│   │   ├── db/venue.ts                     – insertEventWithSeats(): 5 sections × 10 rows × 10 seats (used by seed, tests, load)
│   │   └── db/seed.ts                      – creates "Summer Concert" if it doesn't exist yet
│   ├── test/
│   │   ├── jest-integration.json           – Jest config for *.int-spec.ts, run in band, long timeout, global setup
│   │   ├── support/env.ts                  – API_URL, DATABASE_URL, REDIS_URL with localhost defaults
│   │   ├── support/http.ts                 – call(method, path, { userId, body, headers }) → { status, headers, body, text }
│   │   ├── support/db.ts                   – one pg Pool for setup and assertions
│   │   ├── support/redis.ts                – one ioredis client (T3 crash flag, worker boot markers)
│   │   ├── support/test-event.ts           – createTestEvent(): a fresh event with 500 seats per test file
│   │   ├── support/invariants.ts           – SQL checks: double bookings, seats pointing at non-active holds, …
│   │   ├── support/wait-for.ts             – poll a condition until true or timeout
│   │   ├── support/global-setup.ts         – fails fast with a clear message if the stack is not running
│   │   ├── health.int-spec.ts
│   │   ├── read-endpoints.int-spec.ts
│   │   ├── holds.int-spec.ts
│   │   ├── t1-same-seat.int-spec.ts
│   │   ├── expiry.int-spec.ts
│   │   ├── t2-confirm-vs-expiry.int-spec.ts
│   │   ├── t4-rate-limit.int-spec.ts
│   │   ├── waitlist.int-spec.ts
│   │   ├── t3-worker-crash.int-spec.ts
│   │   ├── expiry-crash.int-spec.ts
│   │   └── t5-idempotency.int-spec.ts
│   └── scripts/
│       └── load-test.ts                    – 1,000 simulated users; prints the report
└── web/
    ├── Dockerfile                          – multi-stage, Next.js "standalone" output
    ├── next.config.ts                      – output: 'standalone'
    ├── package.json
    └── src/
        ├── app/layout.tsx                  – <html>, global CSS
        ├── app/page.tsx                    – server component: reads ?event=, fetches the event, renders <BookingApp>
        ├── app/globals.css                 – all styles (logical properties so RTL works)
        ├── components/BookingApp.tsx       – client: name, language, polling every 1 s, selection, actions
        ├── components/NameForm.tsx         – name field (local storage)
        ├── components/LanguageSwitch.tsx   – EN / ع switch (local storage), sets <html dir lang>
        ├── components/EventHeader.tsx      – name + start time in the viewer's zone (event zone in brackets)
        ├── components/SeatMap.tsx          – stage, sections A–E with aisles, rows from the stage back, seat circles, legend, hover line
        ├── components/HoldPanel.tsx        – selected seats / active hold in words, countdown, Hold / Confirm / Cancel
        ├── components/OfferBanner.tsx      – "Seats were offered to you from the waitlist" + countdown
        ├── components/WaitlistPanel.tsx    – join (section + count), my entries with position, leave
        ├── components/BookingsList.tsx     – my confirmed seats, in words
        ├── components/ErrorBanner.tsx      – one translated message per error code (429 with seconds)
        ├── components/Countdown.tsx        – mm:ss to a server time, corrected for clock skew
        ├── components/SeatViewModal.tsx    – (Part 12) modal; loads the 3D scene with next/dynamic, ssr: false
        ├── components/SeatView3D.tsx       – (Part 12) react-three-fiber scene
        └── lib/
            ├── api.ts                      – one function per endpoint; adds X-User-Id; parses error body and Retry-After
            ├── i18n.ts                     – en and ar dictionaries (ar typed by en's keys, so a missing label fails the build)
            ├── format.ts                   – formatEventTime(), seatInWords()
            └── venue-3d.ts                 – (Part 12) seat (section,row,number) → 3D position
```

### Layers (decided before Part 2)

The API is split like a Laravel app: controller → service → repository.

| Layer | Its job | Never |
|-------|---------|-------|
| **Controller** (`*.controller.ts`) | HTTP only: the guard, reading headers (`X-User-Id`, `Idempotency-Key`), zod validation (400), the rate-limit check, status codes, writing the response body | SQL, transactions, business decisions |
| **Service** (`*.service.ts`) | Business rules and the transaction: `pool.connect()`, `BEGIN` / `COMMIT` / `ROLLBACK` (and `SAVEPOINT` in Part 8), the lock order (the order in which it calls repository methods), and deciding every business error: EVENT_NOT_FOUND, SEAT_UNAVAILABLE, a 23505 on `holds_one_active_per_user` → ACTIVE_HOLD_EXISTS, a row count that doesn't match → throw | SQL text, `req` / `res` |
| **Repository** (`*.repository.ts`) | SQL only, one method per statement. Its first parameter is `db: Queryable`, the client the service gives it. It runs its query and returns typed rows, or the row count when the service has to check it. | open or end a transaction, throw an `ApiError`, call another repository |

- **One repository per feature folder:** `events.repository.ts`, `holds.repository.ts`, `waitlist.repository.ts`, `me.repository.ts`. It holds the SQL its feature runs, whatever tables that touches. For example, `holds.repository.ts` locks and updates seats.
- **Where `db` comes from.** Inside a transaction, the service passes its `client`. For a read that is a single statement (event, seat map, /me), it passes the pool itself. `Queryable` (`database/queryable.ts`) is a small interface with only `query(text, values)`, which both match.
- **Database errors pass through.** A repository doesn't catch them. The service catches a 23505 and uses `pg-errors.ts` to decide which API error it is.
- **Workers act like services.** `expireOneHold` and `processOneRelease` own their transaction and use the same repositories as the API. They stay plain exported functions: the loop passes them the pool and the repositories, and T2 calls the exact same code with `new HoldsRepository()`.
- **`releaseHoldSeats()` is the one service-layer step without its own transaction.** Cancel and expiry both run it inside their transaction and pass it their client. It never runs BEGIN or COMMIT.
- **Response bodies are written in the controller,** in place. One exception: the bodies of hold and confirm come from `holds/holds.responses.ts`, like a Laravel API Resource. The controller uses them from Part 3. From Part 8 the service calls them, because the idempotency row must store the exact body before COMMIT.
- **Modules.** Repositories have no constructor dependencies: the client comes with each call. So a module lists every repository it uses in its own `providers`, including another feature's (HoldsModule lists `EventsRepository` to check that the event exists). Feature modules never import each other. Each one imports `DatabaseModule` (and `RedisModule` if needed). No `@Global()` modules, no shared catch-all module.
- **Outside the layers:** `HealthController` runs `SELECT 1` and `PING` itself, because it checks the connections, not data. `db/venue.ts` and `db/seed.ts` are scripts. Tests and the load script use SQL directly for setup and checks. The rate limiter talks to Redis, not SQL; the controller calls it first, like Laravel's `throttle` middleware.

### Docker Compose services

| Service | From | Runs | Starts after | Port on host |
|---------|------|------|--------------|--------------|
| postgres | `postgres:17-alpine`, volume `pgdata` | `postgres -c max_connections=200 -c idle_in_transaction_session_timeout=30s` | – | 5433 |
| redis | `redis:7-alpine` | – | – | 6380 |
| migrate | `./api` (runtime) | `npm run migrate && npm run seed`, then exits | postgres healthy | – |
| api-1, api-2 | `./api` (runtime) | `node dist/main.js` (`INSTANCE_NAME=api-1/2`) | migrate **completed successfully**, redis healthy | – |
| worker-1, worker-2 | `./api` (runtime) | `node dist/worker.js` (`WORKER_NAME`, `FAULT_INJECTION=on`), `restart: unless-stopped` | migrate completed, redis healthy | – |
| nginx | `nginx:1.27-alpine` + `nginx/nginx.conf` | – | api-1 and api-2 healthy | **8080** |
| web | `./web` | `node server.js` | nginx | **3000** |
| tools | `./api` (stage build), profile `tools` | default `npm test` | nginx | – |

Host ports 5433/6380 (not 5432/6379) avoid clashing with a PostgreSQL or Redis already installed on the reviewer's machine. A port clash would make `docker compose up` fail. `idle_in_transaction_session_timeout` makes PostgreSQL drop a connection that sits in an open transaction for 30 s, for example a hung worker, so its locks can't block forever.

---

## Database schema

All times are `timestamptz` (UTC inside). Constraint and index names are written out because the code matches on them (for example `holds_one_active_per_user` becomes ACTIVE_HOLD_EXISTS).

### Migration 1: events and seats (Part 1)

```sql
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
```

### Migration 2: holds and bookings (Part 3)

```sql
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
```

### Migration 3: waitlist and seat releases (Part 6)

```sql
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
  ADD CONSTRAINT seats_one_owner CHECK (num_nonnulls(hold_id, booking_id, release_id) <= 1);
CREATE INDEX seats_by_release ON seats (release_id) WHERE release_id IS NOT NULL;
```

### Migration 4: idempotency keys (Part 8)

```sql
CREATE TABLE idempotency_keys (
  user_id          text NOT NULL,
  idempotency_key  text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
  request_hash     text NOT NULL,       -- sha256 of method + path + body
  response_status  smallint,            -- filled before COMMIT, so other requests never see it empty
  response_body    json,                -- json, NOT jsonb: keeps the exact text, so replays are byte-identical
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, idempotency_key)
);
CREATE INDEX idempotency_keys_by_age ON idempotency_keys (created_at);
```

**A seat's state is fully described by three columns.** All three null = free. `hold_id` set = held (`mine` when it's the viewer's hold). `booking_id` set = booked. `release_id` set = kept back for the waitlist (shown as held). The CHECK allows at most one of them.

---

## How each rule is enforced

| Rule | What enforces it |
|------|------------------|
| **R1** one owner per seat | `seats` has **one column per kind of owner** and `CHECK (num_nonnulls(hold_id, booking_id, release_id) <= 1)`, so a seat row cannot point at two owners. Every write that gives a seat away is conditional (`WHERE hold_id IS NULL AND booking_id IS NULL AND release_id IS NULL`) and happens after locking the rows. Every hold status change clears `seats.hold_id` in the **same transaction**, so seats only ever point at active holds. `bookings_one_per_hold` blocks a second booking for the same hold. After every test, and at the end of the load script, invariant queries check for double bookings and stale pointers. |
| **R2** one active hold per user | Partial unique index `holds_one_active_per_user`. A 23505 violation on it becomes 409 ACTIVE_HOLD_EXISTS. The waitlist worker skips users who already hold seats. The index is the backstop if both happen at once. |
| **R3** all or nothing | One transaction: lock all requested seats, and if any is not free, ROLLBACK and return 409 with exactly those ids. The final UPDATE must touch every requested row, or the transaction fails. |
| **R4** exactly 10 minutes, DB clock | Column defaults: `created_at = now()` and `expires_at = now() + interval '10 minutes'` use the same `now()`. The API never sends times. Every expiry check compares with `clock_timestamp()` inside SQL. |
| **R5** confirm vs expiry | Both need the **hold row's lock**. Confirm runs `UPDATE holds … WHERE status = 'active' AND expires_at > clock_timestamp()`. Expiry runs `SELECT … WHERE status = 'active' AND expires_at <= clock_timestamp() FOR UPDATE SKIP LOCKED`. Whichever gets the row first changes the status. The other re-checks `status = 'active'` and finds nothing. The seat change (book or release) happens inside the winner's transaction, so the result is never both and never neither. Tested by T2. |
| **R6** cancel releases at once | `DELETE /holds/:id`: a conditional UPDATE to `cancelled` and `releaseHoldSeats()` in one transaction. |
| **R7** waitlist order and uniqueness | A `seat_releases` row is written in the same transaction as the release, and the seats are parked with `release_id` so nobody else can take them. The worker claims one release with `SKIP LOCKED` and takes an advisory lock for its (event, section): one allocation per section at a time. It walks entries in `seq` order. An offer is a hold with `from_waitlist_entry_id` (unique index: one offer per entry), and the entry moves `waiting → offered` by conditional UPDATE. Each seat goes to one offer, through `seats.hold_id`. Leftover parked seats are freed in the same transaction. |
| **R8** 10 holds/min across instances | A Redis sorted set per user, updated by one Lua script on Redis's own clock; both API instances use the same Redis. Over the limit: 429 with `Retry-After`. Tested by T4. |
| **R9** idempotency | `idempotency_keys` primary key (user, key), claimed in the same transaction as the work. Different request hash → 422. The stored status and exact JSON are replayed. A concurrent duplicate waits on the key, then replays. Keys older than 24 h are taken over as new. Tested by T5. |
| **R10** 2 workers, exactly once, crash-safe | Two worker containers. Each piece of work (one expiry, one release job) is **one transaction** claimed with `SKIP LOCKED`, so two workers never take the same item. A crash closes the connection, PostgreSQL rolls back and releases the locks, and another worker takes the job again. `UNIQUE (hold_id, section)` on releases and `holds_one_offer_per_entry` are database backstops. `restart: unless-stopped` brings a crashed worker back. Tested by T3 with a real process crash. |

---

## Core flows: the SQL that matters

### Two rules used everywhere

**Lock order.** Lock the hold row first (if any), then seat rows, always in `seat_id` order (`… ORDER BY seat_id FOR UPDATE`). When every transaction takes locks in the same order, two transactions can't wait for each other in a circle, so there are no deadlocks. The service (or worker) owns this order: it is the order in which it calls repository methods. We don't add automatic retries. If a deadlock ever happens, it shows up as a 500 INTERNAL_ERROR in the load script's error table, and we investigate it instead of hiding it.

**Transactions are written out** in each service method and worker function that needs one (hold, confirm, cancel, expire one hold, process one release). There is no helper, so each file shows exactly what runs. Every statement is a repository call that gets the same `client`:

```ts
const client = await this.pool.connect();
try {
  await client.query('BEGIN');
  const seats = await this.holdsRepository.lockSeats(client, eventId, seatIds);
  // ... business checks, then more repository calls with the same client ...
  await client.query('COMMIT');
  return result;
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();     // always give the connection back to the pool
}
```

A repository method is one statement and nothing else:

```ts
// holds.repository.ts
async lockSeats(db: Queryable, eventId: string, seatIds: string[]) {
  const result = await db.query<{
    seat_id: string; hold_id: string | null; booking_id: string | null; release_id: string | null;
  }>(
    `SELECT seat_id, hold_id, booking_id, release_id
     FROM seats WHERE event_id = $1 AND seat_id = ANY($2::text[])
     ORDER BY seat_id FOR UPDATE`,
    [eventId, seatIds],
  );
  return result.rows;
}
```

In the flows below, each SQL statement is labeled with the repository method that runs it, and each decision is marked `service:`.

### POST /events/:eventId/holds (Part 3; rate limit in Part 5, idempotency in Part 8)

The controller, step by step:
1. `UserIdGuard` (on the controller class) has already checked X-User-Id.
2. `await this.rateLimiter.check(userId)`: throws 429 (Part 5).
3. `createHoldBody.safeParse(body)`: `seatIds` is an array of 1–6 strings with no duplicates. Otherwise throws 400.
4. `this.holdsService.createHold(eventId, userId, seatIds)`, then 201 with the body from `holdCreatedBody(hold)`. (From Part 8 the service returns `{ status, body, replayed }` and the controller sends those.)

The service, in one transaction:
```sql
-- eventsRepository.eventExists(client, eventId)
SELECT 1 FROM events WHERE id = $1;                                   -- service: none → 404 EVENT_NOT_FOUND

-- holdsRepository.lockSeats(client, eventId, seatIds)
SELECT seat_id, hold_id, booking_id, release_id                       -- lock in fixed order, read state
FROM seats WHERE event_id = $1 AND seat_id = ANY($2::text[])
ORDER BY seat_id FOR UPDATE;
-- service: requested ids not found                → 400 INVALID_REQUEST "Unknown seat ids: Z-1-1"
-- service: any found seat with an owner column set → 409 SEAT_UNAVAILABLE, error.unavailable = those ids (request order)

-- holdsRepository.insertHold(client, { eventId, userId, seatIds })
INSERT INTO holds (event_id, user_id, seat_ids) VALUES ($1, $2, $3)
RETURNING id, expires_at;                                             -- service: 23505 holds_one_active_per_user → 409 ACTIVE_HOLD_EXISTS

-- holdsRepository.assignSeatsToHold(client, eventId, seatIds, holdId) → row count
UPDATE seats SET hold_id = $4
WHERE event_id = $1 AND seat_id = ANY($2::text[])
  AND hold_id IS NULL AND booking_id IS NULL AND release_id IS NULL;  -- service: count must equal seatIds.length, else throw
```
Response 201 (`holdCreatedBody`): `{ holdId, seatIds, status: 'active', expiresAt: expires_at.toISOString() }`.

Seats are locked *before* the hold is inserted. The waitlist worker uses the same order (seats, then insert hold), so a user's own hold request and an offer for that same user can't deadlock.

### POST /holds/:holdId/confirm (Part 3)

```sql
-- holdsRepository.confirmActiveHold(client, holdId, userId)
UPDATE holds SET status = 'confirmed', ended_at = now()
WHERE id = $1 AND user_id = $2 AND status = 'active' AND expires_at > clock_timestamp()
RETURNING event_id, seat_ids;
-- no row → holdsRepository.findHoldState(client, holdId, userId):
--   SELECT status, expires_at <= clock_timestamp() AS past_expiry FROM holds WHERE id = $1 AND user_id = $2
--   service: no row                                   → 404 HOLD_NOT_FOUND (also when it is someone else's hold)
--   service: 'expired', or 'active' and past_expiry   → 409 HOLD_EXPIRED
--   service: 'confirmed' or 'cancelled'               → 409 HOLD_NOT_ACTIVE
-- holdsRepository.insertBooking(client, { eventId, userId, holdId, seatIds })
INSERT INTO bookings (event_id, user_id, hold_id, seat_ids) VALUES (...) RETURNING id;
-- holdsRepository.lockSeatsOfHold(client, holdId)
SELECT seat_id FROM seats WHERE hold_id = $1 ORDER BY seat_id FOR UPDATE;   -- lock order rule
-- holdsRepository.moveSeatsToBooking(client, holdId, bookingId) → row count
UPDATE seats SET booking_id = $bookingId, hold_id = NULL WHERE hold_id = $1; -- service: count must equal seat_ids length
```
Response 200 (`holdConfirmedBody`): `{ bookingId, seatIds }`. A holdId that is not a UUID gets 404 HOLD_NOT_FOUND from the service (`is-uuid.ts`) before any SQL runs.

### DELETE /holds/:holdId (Part 3)

```sql
-- holdsRepository.cancelActiveHold(client, holdId, userId)
UPDATE holds SET status = 'cancelled', ended_at = now()
WHERE id = $1 AND user_id = $2 AND status = 'active' AND expires_at > clock_timestamp()
RETURNING id;                       -- no row → findHoldState, service: 404 HOLD_NOT_FOUND or 409 HOLD_NOT_ACTIVE (same as confirm)
-- then releaseHoldSeats(client, this.holdsRepository, holdId, 'cancelled')
```
Response 204.

### releaseHoldSeats(client, holdsRepository, holdId, reason): the only place seats are released

It lives in `holds/release-hold-seats.ts` and runs inside its caller's transaction, with the caller's client. It never runs BEGIN or COMMIT.

Part 3 version (frees the seats):
```sql
-- holdsRepository.lockSeatsOfHold(client, holdId)
SELECT seat_id FROM seats WHERE hold_id = $1 ORDER BY seat_id FOR UPDATE;
-- holdsRepository.freeSeatsOfHold(client, holdId)
UPDATE seats SET hold_id = NULL WHERE hold_id = $1;
```
Part 6 version (parks the seats for the waitlist and creates one job per section):
```sql
-- holdsRepository.lockSeatsOfHold(client, holdId), now also returning event_id and section
SELECT event_id, section, seat_id FROM seats WHERE hold_id = $1 ORDER BY seat_id FOR UPDATE;
-- for each distinct section (releaseHoldSeats groups the rows):
-- holdsRepository.insertSeatRelease(client, { eventId, section, holdId, reason })
INSERT INTO seat_releases (event_id, section, hold_id, reason) VALUES ($1, $2, $3, $4) RETURNING id;
-- holdsRepository.parkSeatsOfHold(client, holdId, section, releaseId)
UPDATE seats SET hold_id = NULL, release_id = $releaseId WHERE hold_id = $3 AND section = $2;
```
Because cancel and expiry both call this function, Part 6 changes both behaviors in one place.

### expireOneHold(pool, holdsRepository): one expiry, one transaction (Part 4; Part 7 adds `redis, workerName` for the crash point)

```sql
-- holdsRepository.lockOneDueHold(client)
SELECT id FROM holds
WHERE status = 'active' AND expires_at <= clock_timestamp()
ORDER BY expires_at LIMIT 1
FOR UPDATE SKIP LOCKED;            -- a row locked by a confirm or by the other worker is skipped, not waited for
-- none → COMMIT, return false
-- holdsRepository.markHoldExpired(client, holdId)
UPDATE holds SET status = 'expired', ended_at = now() WHERE id = $1 AND status = 'active';
-- releaseHoldSeats(client, holdsRepository, id, 'expired')
```
The expiry loop calls it until it returns false, then sleeps 500 ms. Expired seats are released within about one second of `expires_at`.

### processOneRelease(pool, holdsRepository, waitlistRepository): one release job, one transaction (Part 6; Part 7 adds `redis, workerName` for the crash point)

```sql
-- waitlistRepository.claimPendingRelease(client)
SELECT id, event_id, section FROM seat_releases
WHERE processed_at IS NULL
ORDER BY attempts, id LIMIT 1
FOR UPDATE SKIP LOCKED;                                  -- none → COMMIT, return false

-- waitlistRepository.lockSection(client, eventId, section)
SELECT pg_advisory_xact_lock(hashtext($eventId || '/' || $section));   -- one allocation per section at a time

-- waitlistRepository.lockCandidateSeats(client, eventId, section, releaseId)
SELECT seat_id, row_no, seat_no FROM seats               -- candidates: free seats + the seats this job parked
WHERE event_id = $1 AND section = $2
  AND hold_id IS NULL AND booking_id IS NULL
  AND (release_id IS NULL OR release_id = $releaseId)
ORDER BY seat_id FOR UPDATE;

-- waitlistRepository.lockWaitingEntries(client, eventId, section)
SELECT w.id, w.user_id, w.seat_count FROM waitlist_entries w
WHERE w.event_id = $1 AND w.section = $2 AND w.status = 'waiting'
  AND NOT EXISTS (SELECT 1 FROM holds h
                  WHERE h.event_id = w.event_id AND h.user_id = w.user_id AND h.status = 'active')
ORDER BY w.seq
FOR UPDATE OF w;
```
Then in TypeScript (the worker's own logic), for each entry in that order:
- If `seat_count > candidates.length`, skip it.
- `seats = pickOfferSeats(candidates, seat_count)`
- `holdsRepository.insertHold(client, { eventId, userId, seatIds: seats, fromWaitlistEntryId })`: `INSERT INTO holds (event_id, user_id, seat_ids, from_waitlist_entry_id) … RETURNING id`. Then `crashIfRequested(...)` (Part 7, the T3 crash point).
- `waitlistRepository.assignSeatsToOffer(client, eventId, seats, offerId)`: `UPDATE seats SET hold_id = $offer, release_id = NULL WHERE event_id = $1 AND seat_id = ANY($seats)`. The worker checks that the row count equals `seat_count`.
- `waitlistRepository.markEntryOffered(client, entryId)`: `UPDATE waitlist_entries SET status = 'offered', updated_at = now() WHERE id = $e AND status = 'waiting'`. The worker checks that it touched 1 row.
- Remove those seats from `candidates`.

Finally:
```sql
-- waitlistRepository.unparkLeftoverSeats(client, releaseId)
UPDATE seats SET release_id = NULL WHERE release_id = $releaseId;      -- leftovers go back on sale
-- waitlistRepository.markReleaseProcessed(client, releaseId, offersMade)
UPDATE seat_releases SET processed_at = now(), offers_made = $n WHERE id = $releaseId;
COMMIT;
```
On a caught error: ROLLBACK, then `waitlistRepository.recordReleaseFailure(pool, releaseId, message)` runs `UPDATE seat_releases SET attempts = attempts + 1, last_error = $msg WHERE id = $1` as its own statement, with the pool, outside the rolled-back transaction. A failing job then moves behind fresh ones instead of blocking them.

**pickOfferSeats(candidates, count)** is a pure function. Go through rows from the front (row 1). In each row, look for `count` consecutive seat numbers among the candidates and return the first run found. If no row has one, return the first `count` candidates by (row, seat number).

### Rate limit (Part 5): Lua script run with `redis.eval`

```lua
-- KEYS[1] = 'rate:holds:<userId>'   ARGV[1] = limit (10)   ARGV[2] = window ms (60000)   ARGV[3] = unique member (uuid)
local t = redis.call('TIME')                                  -- Redis clock: the same for both API instances
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return {1, 0}
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, tonumber(oldest[2]) + tonumber(ARGV[2]) - now}    -- ms until a slot frees up
```
Redis runs the whole script without interleaving another command, so 15 requests at the same moment can't all pass the count check. Over the limit: `ApiError(429, 'RATE_LIMITED', 'Too many hold requests. Try again in 12 seconds.', { retryAfterSeconds: 12 }, { 'Retry-After': '12' })`, where the seconds are `ceil(ms / 1000)` and at least 1. The ioredis client uses `enableOfflineQueue: false` and `commandTimeout: 1000`. If Redis is down, the request fails fast with 503 SERVICE_UNAVAILABLE instead of hanging.

### Idempotency (Part 8): inside the hold and confirm transactions

```sql
BEGIN;
-- holdsRepository.claimIdempotencyKey(client, userId, key, requestHash) → true when a row comes back
INSERT INTO idempotency_keys (user_id, idempotency_key, request_hash) VALUES ($1, $2, $3)
ON CONFLICT (user_id, idempotency_key) DO UPDATE
  SET request_hash = EXCLUDED.request_hash, response_status = NULL, response_body = NULL, created_at = now()
  WHERE idempotency_keys.created_at < now() - interval '24 hours'      -- an old key counts as new
RETURNING user_id;
```
- **No row returned**: the key was used within 24 h. If that first request was still running, this INSERT waited for it to finish. `holdsRepository.findIdempotencyKey(client, userId, key)` reads the stored row, then the service runs ROLLBACK. Service: a different `request_hash` → 422 IDEMPOTENCY_KEY_REUSED. Otherwise return the stored status and body with `replayed: true`, and the controller adds the header `Idempotent-Replayed: true`.
- **Row returned**: we own the key. The service runs `SAVEPOINT before_work` itself (transaction control stays in the service), then the normal hold/confirm steps.
  - If they throw an `ApiError` (409 etc.): `ROLLBACK TO SAVEPOINT before_work`. That undoes the seat changes but keeps the key row, and the error becomes the response (`errorBody()`). A success becomes the response through `holds.responses.ts`.
  - `holdsRepository.saveIdempotencyResponse(client, userId, key, status, body)`: `UPDATE idempotency_keys SET response_status = $s, response_body = $b`. Then COMMIT.
  - Unexpected errors (5xx) roll back everything, key included, so the client can retry.

`request_hash = sha256(JSON.stringify({ method, path, body }))`, computed by `hashRequest()` in `holds/idempotency.ts`. The controller builds `path` explicitly, for example `` `/events/${eventId}/holds` ``.

### Seat status for GET /events/:eventId/seats

```sql
-- eventsRepository.listSeatsWithStatus(db, eventId, userId), called by the service with the pool
SELECT s.seat_id, s.section, s.row_no, s.seat_no,
  CASE
    WHEN s.booking_id IS NOT NULL                     THEN 'booked'
    WHEN s.hold_id IS NOT NULL AND h.user_id = $2     THEN 'mine'
    WHEN s.hold_id IS NOT NULL OR s.release_id IS NOT NULL THEN 'held'
    ELSE 'free'
  END AS status
FROM seats s LEFT JOIN holds h ON h.id = s.hold_id
WHERE s.event_id = $1
ORDER BY s.section, s.row_no, s.seat_no;
```
The service checks that the event exists (`eventExists`, else 404 EVENT_NOT_FOUND) and returns the rows. The controller maps each row to `{ seatId, section, row, number, status }`, written out in place.

### GET /me

`me.service` calls `me.repository.ts` with the pool (separate reads, no transaction): `findActiveHold`, `listBookings`, `listWaitlistEntries` (Part 6) and `serverTime`. The controller writes the body:

- `activeHold`: `SELECT … FROM holds WHERE user_id = $1 AND status = 'active' AND expires_at > clock_timestamp() ORDER BY created_at DESC LIMIT 1` → `{ holdId, eventId, seatIds, expiresAt, fromWaitlist: from_waitlist_entry_id IS NOT NULL }` or `null`
- `bookings`: `[{ bookingId, eventId, seatIds, createdAt }]`
- `waitlist`: entries that are not cancelled → `[{ entryId, eventId, section, count, status, position }]`, where `position` = number of waiting entries in the same event and section with `seq <=` this one (null unless waiting)
- `serverTime`: `clock_timestamp()`. Added so the page's countdown can correct for a wrong computer clock.

---

## API details beyond TASK.md

TASK allows added endpoints and fields. Everything TASK lists stays exactly as written.

- **Error body:** `{ "error": { "code", "message", ...extra } }`. Extras live inside `error`: `unavailable` (SEAT_UNAVAILABLE) and `retryAfterSeconds` (RATE_LIMITED).
- **Added error codes:** `EVENT_NOT_FOUND` (404), `WAITLIST_ENTRY_NOT_FOUND` (404), `NOT_FOUND` (404, unknown route), `SERVICE_UNAVAILABLE` (503, Redis down while rate limiting), `INTERNAL_ERROR` (500, logged with the stack).
- **Added headers:** `X-Instance: api-1|api-2` on every response (lets tests prove both instances served requests); `Idempotent-Replayed: true` on replays. CORS: any origin (there are no cookies or secrets to protect); allowed headers `Content-Type`, `X-User-Id`, `Idempotency-Key`; exposed headers `Retry-After`, `X-Instance`, `Idempotent-Replayed`. Browsers hide `Retry-After` from JavaScript unless it is exposed.
- **Added fields:** `/me.serverTime`; `eventId` on /me items.
- **/health** needs no X-User-Id. It answers `200 { status: 'ok', instance, database: 'ok', redis: 'ok' }`, or 503 with the same shape and `'error'` for the part that is down.

---

## Testing strategy

**What runs where**
- `npm run test:unit`: Jest with the existing `jest.config.ts`, files `src/**/*.spec.ts`. Fast, no services needed. Today that's only `pick-offer-seats.spec.ts`; `--passWithNoTests` covers the parts before it exists.
- `npm run test:integration`: Jest with `test/jest-integration.json`, files `test/**/*.int-spec.ts`, **one file at a time** (`--runInBand`), timeout 120 s. These need `docker compose up` running.
- `npm test`: both.
- From the host: `cd api; npm ci; npm test` (Node 24).
- Without Node on the host: `docker compose run --rm tools` (runs `npm test` inside the network). `docker compose run --rm tools npm run load` runs the load script.

**Test isolation without wiping data.** Each test file calls `createTestEvent()`, which inserts a fresh event (`test-<uuid>`) with 500 seats using the same `insertEventWithSeats()` as the seed. Each test uses unique user ids (`t1-<runId>-<n>`). Tests never touch the demo event, rate-limit keys never collide, and tests can run again and again.

**The no-mocks rule.** Every request goes through nginx to the real API containers. PostgreSQL and Redis are the ones from docker compose. Tests use direct SQL only to (a) set up state that would otherwise take 10 minutes (moving `expires_at`), and (b) check results. T2 also calls the worker's own `expireOneHold()` function, so the expiry runs at the same moment as the confirm.

**Invariants** (`test/support/invariants.ts`) run at the end of T1–T5 and in the load script. Each query must return 0 rows:
- a seat listed in two bookings of the event (double booking)
- a seat whose `hold_id` points at a hold that is not active
- a seat whose `booking_id` points at a booking that does not list it
- a seat listed in two active holds
- an active hold whose seats don't all point back at it
- a waitlist entry with more than one offer

### T1: 200 users, one seat (Part 3)
Fresh event. Build 200 requests for `C-5-5` from users `t1-…-0..199` and send them all at once (`Promise.all` over `fetch`). Expect:
- exactly one 201 and 199 × 409, each with `code = SEAT_UNAVAILABLE` and `unavailable = ['C-5-5']`
- the `X-Instance` values include both `api-1` and `api-2`
- in the DB, the seat's `hold_id` = the winner's `holdId`, and only one active hold in the event
- invariants pass

### T2: confirm vs expiry, 50 runs (Part 4)
For each run:
1. A user holds one seat (via the API).
2. "Make the hold reach its expiry": `UPDATE holds SET expires_at = clock_timestamp() + <random 0–20 ms>`.
3. At once: (a) POST confirm through nginx, and (b) call `expireOneHold(pool, new HoldsRepository())` imported from `src/worker/expire-one-hold.ts` again and again for 100 ms. From Part 7 on, the call is `expireOneHold(pool, holdsRepository, redis, 't2-test')`. The two real workers are running too.
4. Wait (≤ 3 s) until the hold is no longer `active`, then assert exactly one consistent outcome:
   - **confirm won**: 200, hold `confirmed`, one booking with the seat, `seat.booking_id` = that booking
   - **expiry won**: 409 HOLD_EXPIRED, hold `expired`, no booking, seat has `hold_id` and `booking_id` both null (from Part 6, also exactly one `seat_releases` row for the hold)
   - anything else fails the test: both, neither, or a 500.

At the end it prints how many runs each side won. The random 0–20 ms puts the expiry time on both sides of the race, so both outcomes really happen.

### T3: worker crash during offers (Part 7)
1. Fresh event. Fill section B through the API, except B-1-1..B-1-4: 16 filler users hold and confirm 6 seats each.
2. User U0 holds B-1-1..B-1-4. Users W1, W2 and W3 join the waitlist for section B with counts 3, 2 and 1.
3. Arm the crash: `SET fault:crash-after-first-offer-write:<eventId> 1 EX 60` in Redis.
4. U0 cancels (DELETE through nginx). The seats are parked and one release job is created.
5. Whichever worker claims the job inserts W1's offer hold (its first write), reads and deletes the flag (`GETDEL`, so only one worker sees it), writes `fault:crashed:<eventId>` = its name and time, and calls `process.exit(1)` **inside the open transaction**. PostgreSQL sees the connection close and rolls back. Docker restarts the container. The other worker, or the restarted one, takes the job again.
6. The test waits for: the crash marker; the job's `processed_at`; and a new `worker:<name>:booted-at` for the crashed worker (proves the restart).
7. Assert:
   - W1 has exactly one offer, B-1-1..B-1-3 (three adjacent seats).
   - W2 has none and is still waiting at position 1: 2 seats don't fit in the 1 left.
   - W3 has exactly one offer, B-1-4.
   - No seat appears in two offers, no entry has two offers, and there is exactly one `seat_releases` row with `offers_made = 2`.
   - W1's `GET /me` shows `fromWaitlist: true`.
   - Invariants pass.

Workers only look at the flag when `FAULT_INJECTION=on` (set in docker-compose, with a comment: test-only, off in production). The flag key includes the event id, so a test can only crash the work of its own event.

### T4: rate limit across instances (Part 5)
One user sends 15 hold requests at once, each for a different seat. Expect exactly 10 responses that are not 429 (one 201, the rest 409 ACTIVE_HOLD_EXISTS) and 5 × 429. Each 429 has `code = RATE_LIMITED` and a `Retry-After` integer between 1 and 60 equal to `error.retryAfterSeconds`. Both instances answered. A second user in the same second is not limited.

### T5: idempotent hold (Part 8)
- Same body and same `Idempotency-Key`, sent twice in a row: both 201, **identical raw response text**, exactly one hold for the user.
- The same, sent twice *at the same moment* with a new user and key: identical responses, one hold.
- Same key with a different body: 422 IDEMPOTENCY_KEY_REUSED, nothing changed.
- A replayed error: the first request gets 409 SEAT_UNAVAILABLE. The seat is then freed. The replay with the same key still gets the identical 409.
- Confirm with a key, twice: identical 200, one booking.

---

## Parts

### Part 1: Skeleton (Docker, nginx, migrations, seed, /health)
**Status:** done

**Goal:** from a fresh clone, `docker compose up --build` starts postgres and redis, runs migrations and the seed once, starts api-1 and api-2 behind nginx on :8080, and `/health` answers. Workers and the web page come later.

**Files**
- Create: `docker-compose.yml` (postgres, redis, migrate, api-1, api-2, nginx, tools), `nginx/nginx.conf`, root `.gitattributes` and `.gitignore`, `api/Dockerfile`, `api/.dockerignore`, `api/src/config.ts`, `api/src/database/database.module.ts`, `api/src/redis/redis.module.ts`, `api/src/health/health.module.ts` + `health.controller.ts`, `api/src/db/venue.ts`, `api/src/db/seed.ts`, migration `<ts>_events-and-seats.sql`, `api/test/jest-integration.json`, `api/test/support/{env,http,db,redis,wait-for,global-setup}.ts`, `api/test/health.int-spec.ts`
- Change: `api/src/main.ts` (X-Instance header middleware, `enableShutdownHooks`, port from config), `api/src/app.module.ts`, `api/package.json`
  - dependencies: `pg`, `ioredis`, `node-pg-migrate`, `zod`
  - devDependencies: `@types/pg`
  - scripts: `migrate`, `migrate:create`, `seed`, `test`, `test:unit` (with `--passWithNoTests`), `test:integration`
- Delete: `api/src/app.controller.ts`, `app.controller.spec.ts`, `app.service.ts`, `api/test/app.e2e-spec.ts`, `api/test/jest-e2e.json`, and the `test:e2e` script

**Details**
- `nginx.conf`:
  - `upstream api { server api-1:3000 max_fails=1 fail_timeout=10s; server api-2:3000 max_fails=1 fail_timeout=10s; keepalive 64; }`
  - `proxy_http_version 1.1; proxy_set_header Connection "";`
  - `proxy_next_upstream off;` so a request is never sent twice (a resent POST could create a second hold)
  - `worker_connections 4096;` for the load script
- `seed.ts`: in one transaction, `INSERT INTO events … VALUES ('summer-concert-2027', 'Summer Concert', ('2027-06-20 20:00'::timestamp AT TIME ZONE 'Asia/Amman'), 'Asia/Amman') ON CONFLICT (id) DO NOTHING RETURNING id`. If no row comes back, log "already exists, skipping". Otherwise insert the 500 seats with `generate_series`. PostgreSQL's time zone data converts Amman time to UTC (`2027-06-20T17:00:00Z`).
- `database.module.ts`: `{ provide: PG_POOL, useFactory: () => new Pool({ connectionString: config.databaseUrl, max: config.dbPoolSize }) }`, ended in `onApplicationShutdown`. Pool sizes: 20 per API, 5 per worker.

**Migration:** 1 (events, seats)

**Tests:** `health.int-spec.ts`:
- `/health` answers 200 with `database: 'ok'` and `redis: 'ok'`, without X-User-Id.
- Calling it 4 times shows both `X-Instance` values.
- SQL check: the seeded event exists with 500 seats (5 sections × 10 rows × 10 seats).

**Verify** (the AI may be wrong here):
- node-pg-migrate's current version applies `.sql` files with `-- Up Migration` / `-- Down Migration` markers.
- ts-jest works with TypeScript 6 (the scaffold pairs them; run the unit script once).

**Done when**
1. `docker compose up --build -d`, then `docker compose ps`: postgres and redis healthy, `migrate` exited with code 0, api-1 and api-2 healthy, nginx up.
2. `curl.exe -s -i http://localhost:8080/health`, run twice: 200 with `"database":"ok","redis":"ok"`, and `X-Instance` changes between api-1 and api-2.
3. `docker compose exec postgres psql -U booking -d booking -c "SELECT count(*) FROM seats WHERE event_id = 'summer-concert-2027'"` → 500.
4. `docker compose run --rm migrate` → logs "already exists, skipping"; still 500 seats.
5. `cd api; npm ci; npm test` → green. `docker compose run --rm tools` → green.

---

### Part 2: Request basics (X-User-Id, error format, CORS, event and seat reads)
**Status:** done

**Goal:** every request follows the same rules. A missing or bad X-User-Id gets an error in TASK's format. Errors always look like `{ "error": { "code", "message" } }`. The browser page will be allowed to call the API. The two read endpoints work.

**Files**
- Create: `api/src/common/api-error.ts`, `api-error.filter.ts`, `user-id.guard.ts`; `api/src/database/queryable.ts`; `api/src/events/{events.module,events.controller,events.service,events.repository}.ts`; `api/test/support/test-event.ts`; `api/test/read-endpoints.int-spec.ts`
- Change: `api/src/main.ts` (`app.useGlobalFilters(new ApiErrorFilter())`, `app.enableCors(...)`), `api/src/app.module.ts`, `api/AGENTS.md` (Layout: the three layers from "Layers", so later sessions follow them)

**Details**
- This is the first part with the three layers (see "Layers"). `EventsModule` lists `EventsController`, `EventsService` and `EventsRepository`.
- `ApiErrorFilter` (`@Catch()`):
  - `ApiError` → its status, body and headers.
  - Nest's `HttpException` → mapped by status: 400 → INVALID_REQUEST, 404 → NOT_FOUND, others → a code from the status.
  - Anything else → log it, answer 500 INTERNAL_ERROR.
- `UserIdGuard` sits on each controller class with `@UseGuards(UserIdGuard)`, visible in every file. `HealthController` simply doesn't have it.
- `GET /events/:eventId` → `{ id, name, startsAt, timezone, sections }`.
  - Service: `eventsRepository.findEvent(this.pool, eventId)`; null → 404 EVENT_NOT_FOUND. Then `listSections(this.pool, eventId)`: `SELECT array_agg(DISTINCT section ORDER BY section) FROM seats WHERE event_id = $1`.
  - Controller: writes the body from the row and the sections.
- `GET /events/:eventId/seats` → the status query above (`listSeatsWithStatus`), after `eventExists` (404 if not). Until Part 3 it is just `'free'`, because the owner columns don't exist yet. The controller maps the rows.

**Verify:** both the `Pool` and a `PoolClient` are accepted where a `Queryable` is expected (`npm run build` passes with a repository method called both ways).

**Migration:** none

**Tests:** `read-endpoints.int-spec.ts`:
- Every endpoint without X-User-Id → 400 INVALID_REQUEST in the error format. 51 characters → 400. 50 characters → OK.
- Unknown event → 404 EVENT_NOT_FOUND.
- The event body exactly: `startsAt` `2027-06-20T17:00:00.000Z`, `timezone` `Asia/Amman`, `sections` A–E.
- On a fresh test event (`createTestEvent()`): 500 seats, all free. `B-4-7` has section B, row 4, number 7.
- Unknown route → 404 NOT_FOUND in the error format.
- CORS preflight (`OPTIONS` with `Origin: http://localhost:3000`) allowed, and `Access-Control-Expose-Headers` includes `Retry-After`.

**Done when**
1. `curl.exe -s http://localhost:8080/events/summer-concert-2027` → `{"error":{"code":"INVALID_REQUEST",...}}`
2. `curl.exe -s -H "X-User-Id: alice" http://localhost:8080/events/summer-concert-2027` → the event JSON
3. `curl.exe -s -H "X-User-Id: alice" http://localhost:8080/events/summer-concert-2027/seats` → 500 seats
4. `npm run test:integration` green (after `docker compose up -d --build`)

---

### Part 3: Holds (hold, confirm, cancel, GET /me) + T1
**Status:** done

**Goal:** R1–R6 through the API. Holds are all or nothing, one active hold per user, confirm makes a booking, cancel releases the seats. `/me` shows the active hold and bookings. T1 proves R1 under 200 simultaneous requests.

**Files**
- Create: `api/src/holds/{holds.module,holds.controller,holds.service,holds.repository,holds.schemas,holds.responses,release-hold-seats}.ts`, `api/src/database/pg-errors.ts`, `api/src/common/is-uuid.ts`, `api/src/me/{me.module,me.controller,me.service,me.repository}.ts`, `api/test/support/invariants.ts`, `api/test/holds.int-spec.ts`, `api/test/t1-same-seat.int-spec.ts`
- Change: `events.repository.ts` (real seat status in `listSeatsWithStatus`), `events.service.ts` and `events.controller.ts` (pass the viewer's user id through, needed for `mine`), `app.module.ts`, `api/AGENTS.md` (Layout: `src/holds/` and `src/me/`)

**Details:** the flows "POST holds", "confirm", "DELETE", "releaseHoldSeats (Part 3 version)" and "GET /me" (without waitlist) above, split by layer as labeled there.
- Controller: zod validation, `@HttpCode(201)` for create, `@HttpCode(200)` for confirm (a POST that creates a booking but answers 200 per TASK) and `@HttpCode(204)` for cancel. The 201 and 200 bodies come from `holds.responses.ts`.
- Service: the three transactions, the lock order and every business error. In this part, business errors are thrown as `ApiError` and formatted by the filter (Part 8 changes that for hold and confirm only). The non-UUID check (`is-uuid.ts`) runs before the transaction opens.
- Repositories: `holds.repository.ts` and `me.repository.ts` hold all the SQL. `HoldsModule` lists `HoldsRepository` and `EventsRepository` (for `eventExists`) in its providers.

**Migration:** 2 (holds, bookings, seats.hold_id / booking_id)

**Tests**
- `holds.int-spec.ts`:
  - 201 shape, and `expires_at - created_at = 10 minutes` exactly (read in SQL)
  - 400 for: no seats, 7 seats, duplicate ids, unknown id, `seatIds` not an array, malformed JSON
  - 404 unknown event
  - **R3**: request [free seat, taken seat] → 409 listing only the taken one, and the free seat is still free
  - 409 ACTIVE_HOLD_EXISTS
  - seat status `mine` for the owner and `held` for others
  - confirm → 200, seats `booked`, `/me.bookings` has them; confirm again → 409 HOLD_NOT_ACTIVE
  - confirm someone else's hold → 404; confirm a non-UUID id → 404
  - cancel → 204, seats free; cancel again → 409 HOLD_NOT_ACTIVE
  - after moving `expires_at` into the past in SQL: confirm → 409 HOLD_EXPIRED, cancel → 409 HOLD_NOT_ACTIVE
  - **deadlock check**: 100 users each request 2 random seats out of 8 at the same moment → no 500s, invariants pass
- `t1-same-seat.int-spec.ts`: as described in the T1 section.

**Verify:** malformed JSON is answered by our filter (400 INVALID_REQUEST in our format). If Nest's JSON body parser error never reaches the filter, turn the built-in parser off (`bodyParser: false`) and register `express.json()` plus a small Express error handler that writes our format.

**Done when**
1. `npm run test:integration -- holds t1` green; T1 reports 1 × 201 and 199 × 409 from both instances.
2. Manual: hold with `curl.exe` (Git Bash: `curl.exe -s -X POST -H "X-User-Id: alice" -H "Content-Type: application/json" -d '{"seatIds":["A-1-1","A-1-2"]}' http://localhost:8080/events/summer-concert-2027/holds`), see `mine` for alice and `held` for bob in the seat list, confirm, see `booked`.

---

### Part 4: Expiry workers + T2
**Status:** done

**Goal:** two worker processes expire holds at their expiry time and release the seats, each hold exactly once. T2 proves R5.

**Files**
- Create: `api/src/worker.ts`, `api/src/worker/{worker.module,expiry.loop,expire-one-hold}.ts`, `api/test/expiry.int-spec.ts`, `api/test/t2-confirm-vs-expiry.int-spec.ts`
- Change: `holds/holds.repository.ts` (`lockOneDueHold`, `markHoldExpired`), `docker-compose.yml` (worker-1, worker-2, `restart: unless-stopped`; `tools` also depends on both workers, because the expiry tests need them), `api/package.json` (`start:worker`), `config.ts` (`WORKER_NAME`), `api/AGENTS.md` (Layout: `src/worker.ts` and `src/worker/`)

**Details**
- `worker.ts`: `NestFactory.createApplicationContext(WorkerModule)` (no HTTP server), then `app.enableShutdownHooks()`.
- `WorkerModule` imports `DatabaseModule` and lists `HoldsRepository` and `ExpiryLoop` in its providers. It doesn't import `HoldsModule`: the worker needs the repository, not the controller or service.
- `ExpiryLoop` (gets `PG_POOL` and `HoldsRepository` injected):
  - `onApplicationBootstrap()` starts the loop **without awaiting it** (awaiting would block startup forever).
  - The loop runs `while (running) { while (await expireOneHold(this.pool, this.holdsRepository)) {} ; await sleep(500) }` and logs errors without stopping.
  - `beforeApplicationShutdown()` sets `running = false` and waits for the current round. `DatabaseModule` ends the pool afterwards, in `onApplicationShutdown`.
- `expireOneHold(pool, holdsRepository)` is a **plain exported function**. Like a service, it owns its transaction. It runs every statement through the repository, and the seats through `releaseHoldSeats()`. The loop calls it, and T2 can call the exact same code with `new HoldsRepository()`.

**Migration:** none

**Tests**
- `expiry.int-spec.ts`: two holds whose `expires_at` is moved into the past at the same moment become `expired` and their seats become `free` within 3 s, done by the real workers. Each has `ended_at` set, not before `expires_at`, and unchanged 1.5 s later (a second expiry would overwrite it; the real once-only count comes with `seat_releases` in Part 6). A third hold that isn't due stays `active`.
- `t2-confirm-vs-expiry.int-spec.ts`: as described in the T2 section.

**Done when**
1. `docker compose ps` shows worker-1 and worker-2 running. `docker compose logs worker-1` shows "expiry loop started".
2. Hold a seat with curl, then run `docker compose exec postgres psql -U booking -d booking -c "UPDATE holds SET expires_at = now() WHERE status = 'active'"`. Within about 1 s the seat is `free` again.
3. `npm run test:integration -- expiry t2` green; T2 prints something like "confirm won 22, expiry won 28".

---

### Part 5: Rate limit + T4
**Status:** done

**Goal:** R8: at most 10 hold requests per user per minute across both instances, otherwise 429 with `Retry-After`.

**Files**
- Create: `api/src/holds/hold-rate-limiter.ts`, `api/test/t4-rate-limit.int-spec.ts`
- Change: `holds.controller.ts` (the first line of `createHold` is `await this.rateLimiter.check(userId)`), `holds.module.ts` (imports `RedisModule`), `redis.module.ts` (`enableOfflineQueue: false`, `commandTimeout: 1000`, `maxRetriesPerRequest: 1`)

**Details:** the Lua script above, kept as a string constant in `hold-rate-limiter.ts` with comments on each line. Every hold request counts, even an invalid one, because the check runs before validation.

**Migration:** none

**Tests:** `t4-rate-limit.int-spec.ts`, as described in the T4 section.

**Done when**
1. `npm run test:integration -- t4` green.
2. Manual in Git Bash (uses a seat id that doesn't exist, so it changes no data and shows that invalid requests count too):
   `for i in $(seq 1 11); do curl.exe -s -o /dev/null -w "%{http_code} " -X POST -H "X-User-Id: rl-demo" -H "Content-Type: application/json" -d '{"seatIds":["Z-9-9"]}' http://localhost:8080/events/summer-concert-2027/holds; done` → ten `400` then `429`. Add `-i` to the last call to see `Retry-After`.

---

### Part 6: Waitlist and offers
**Status:** done

**Goal:** R7. Released seats go first to waitlisted users in join order, each seat to one entry and each entry at most one offer, otherwise back on sale. Users can join and leave the waitlist and see their position.

**Files**
- Create: `api/src/waitlist/{waitlist.module,waitlist.controller,waitlist.service,waitlist.repository,waitlist.schemas}.ts`, `api/src/worker/{waitlist.loop,process-one-release,pick-offer-seats,pick-offer-seats.spec}.ts`, `api/test/waitlist.int-spec.ts`
- Change:
  - `holds/holds.repository.ts`: `lockSeats` reads `release_id` and `assignSeatsToHold` requires it null; `insertHold` takes an optional `fromWaitlistEntryId`; `lockSeatsOfHold` also returns `event_id` and `section`; `insertSeatRelease` and `parkSeatsOfHold` replace `freeSeatsOfHold`
  - `holds/holds.service.ts`: the free check includes `release_id`
  - `holds/release-hold-seats.ts`: park the seats and create one release job per section (the Part 6 version above)
  - `events.repository.ts`: a parked seat shows as `held`
  - `me.repository.ts`: `listWaitlistEntries`, and `from_waitlist_entry_id` on the active hold; `me.service.ts` calls it; `me.controller.ts`: `waitlist` and `fromWaitlist` in the body
  - `database/pg-errors.ts`: the name `waitlist_one_waiting_per_user_section`
  - `worker/worker.module.ts` (also lists `WaitlistRepository` and `WaitlistLoop`), `app.module.ts`
  - `t2-confirm-vs-expiry.int-spec.ts`: also check exactly one `seat_releases` row when expiry wins (and none when confirm wins)
  - `holds.int-spec.ts`: the `/me` body has `fromWaitlist` and `waitlist`; after a cancel, the `seat_releases` row exists at once and the seats become `free` within 3 s (they are parked first)
  - `expiry.int-spec.ts`: the same for an expiry, plus exactly one processed `seat_releases` row per hold and section
  - `test/support/invariants.ts`: "a waitlist entry with more than one offer"
  - `api/AGENTS.md` (Layout: `src/waitlist/`, the new worker files, `/me`, parked seats); `docker-compose.yml` (comments only)

**Details**
- `POST /events/:eventId/waitlist`:
  - Controller: zod checks `section` (string) and `count` (integer 1–6).
  - Service: `eventsRepository.eventExists` → unknown event is 404. `eventsRepository.listSections` → a section not in the event is 400. `WaitlistModule` lists `EventsRepository` for this.
  - `waitlistRepository.insertEntry`: `INSERT … RETURNING id, seq`. Service: a 23505 violation on `waitlist_one_waiting_per_user_section` → 409 ALREADY_ON_WAITLIST.
  - `waitlistRepository.positionOf`: count of waiting entries in that section with `seq <=` this one.
  - Controller: response 201 `{ entryId, section, count, status: 'waiting', position }`.
- `DELETE /waitlist/:entryId`: the service checks the UUID (else 404), then `waitlistRepository.cancelWaitingEntry`: `UPDATE … SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'waiting'`.
  - No row: `waitlistRepository.findEntry`. Service: the entry doesn't exist for this user → 404 WAITLIST_ENTRY_NOT_FOUND; otherwise 204 with no change.
  - Otherwise 204.
- The waitlist worker: the `processOneRelease` flow above, with every statement in `waitlist.repository.ts` except the offer hold's insert (`holdsRepository.insertHold`). `WaitlistLoop` is shaped like `ExpiryLoop` and gets the pool and both repositories injected (Redis comes in Part 7, with the crash point).

**Migration:** 3 (waitlist_entries, holds.from_waitlist_entry_id, seat_releases, seats.release_id)

**Tests**
- `pick-offer-seats.spec.ts` (unit): prefers a run in one row; prefers the front row; falls back to scattered seats; count 1; count equal to all candidates.
- `waitlist.int-spec.ts`:
  - join → position 1; a second user → position 2; joining again → 409; bad section or count → 400; leaving moves the second user to position 1; leaving someone else's entry → 404
  - **offer flow**: A holds 2 seats, W joins for 2, A cancels → within 3 s W's `/me.activeHold.fromWaitlist` is true, the seats are adjacent, the entry is `offered`, and W confirms the offer → booking
  - **first-fit order**: entries for 3, 2, 1 and 4 free seats → offers to the 3 and the 1
  - **no fitting entry** → the seats become `free`
  - **user with an active hold is skipped** and keeps waiting
  - **offer expires** (move `expires_at`) → the seats go to the next entry, and the first entry stays `offered` with no second offer
  - invariants pass
  - Each offer test uses its own `createTestEvent()`, and the first-fit, no-fit and offer-expires tests first book the section through the API (filler users hold and confirm 6 seats each), because "free seats in that section" counts all 100 seats of a fresh section.

**Done when**
1. `npm test` green (unit and integration).
2. Manual (two users with curl): alice holds A-1-3..A-1-4 (A-1-1..A-1-2 were booked by Part 3's manual check); bob joins section A with count 2; alice cancels; within about 1 s `GET /me` for bob shows an `activeHold` with `"fromWaitlist":true`.
3. `docker compose exec postgres psql -U booking -d booking -c "SELECT id, section, reason, processed_at, offers_made FROM seat_releases ORDER BY id DESC LIMIT 5"` shows processed jobs.

---

### Part 7: Crash safety + T3
**Status:** not started

**Goal:** R10. Prove that a worker crashing in the middle of work leaves no half-done state, and that the work then happens exactly once, by the other worker or by the restarted one.

**Files**
- Create: `api/src/worker/fault-injection.ts`, `api/test/t3-worker-crash.int-spec.ts`, `api/test/expiry-crash.int-spec.ts`
- Change:
  - `process-one-release.ts` and `expire-one-hold.ts`: call `crashIfRequested(...)` right after the first write (`'after-first-offer-write'`, `'after-first-expiry-write'`). `expireOneHold` therefore changes from `(pool, holdsRepository)` to `(pool, holdsRepository, redis, workerName)`, and `processOneRelease` from `(pool, holdsRepository, waitlistRepository)` to `(pool, holdsRepository, waitlistRepository, redis, workerName)`. `expiry.loop.ts` and `waitlist.loop.ts` get `REDIS` injected and pass the new arguments; `worker/worker.module.ts` imports `RedisModule`.
  - `t2-confirm-vs-expiry.int-spec.ts`: calls `expireOneHold(pool, holdsRepository, redis, 't2-test')` with the test's Redis client, so T2 keeps compiling and passing in this same part. T2 never arms a crash flag, so its calls never crash.
  - `worker.ts`: on boot, `SET worker:<WORKER_NAME>:booted-at <ISO time>`
  - `config.ts`: `FAULT_INJECTION`
  - `docker-compose.yml`: `FAULT_INJECTION: "on"` on both workers, with a comment

**Details:** `crashIfRequested(redis, point, eventId, workerName)` returns at once unless `FAULT_INJECTION === 'on'`. Otherwise it runs `GETDEL fault:<point>:<eventId>`. If the flag was set, it writes `fault:crashed:<eventId>`, logs "Crashing on purpose at <point> (test fault injection)", and calls `process.exit(1)`. The flag is per event and deleted atomically, so exactly one worker crashes, and only for the test's own event.

**Migration:** none

**Tests**
- `t3-worker-crash.int-spec.ts`: as described in the T3 section.
- `expiry-crash.int-spec.ts`: the same idea for an expiry. Arm `after-first-expiry-write`, make a hold due, the claiming worker crashes. Then: the hold ends up `expired` once, there is exactly one release row per section, the seats are free, and the worker restarted.

**Done when**
1. `npm run test:integration -- t3 expiry-crash` green.
2. `docker compose logs worker-1 worker-2` shows "Crashing on purpose…" followed by a fresh start.
3. `docker inspect -f "{{.RestartCount}}" nest-task-worker-1-1` (or worker-2) has gone up. Check the exact container name with `docker compose ps`.

---

### Part 8: Idempotency + T5
**Status:** not started

**Goal:** R9 for creating and confirming holds.

**Files**
- Create: `api/src/holds/idempotency.ts` (`hashRequest()`), `api/test/t5-idempotency.int-spec.ts`
- Change:
  - `holds.repository.ts`: `claimIdempotencyKey`, `findIdempotencyKey`, `saveIdempotencyResponse`, `deleteOldIdempotencyKeys`
  - `holds.service.ts`: `createHold` and `confirmHold` get the claim, savepoint and save steps (`SAVEPOINT` and `ROLLBACK TO SAVEPOINT` stay in the service), and now return `{ status, body, replayed }` instead of throwing business errors. Success bodies come from `holds.responses.ts` and errors from `errorBody()`, the same functions the controller and the filter used, so a stored response looks exactly like a live one.
  - `holds.controller.ts`: read and check `Idempotency-Key` (1–200 characters, else 400), build the request hash with `hashRequest()`, write the status and body the service returns (it no longer calls `holds.responses.ts` itself), set `Idempotent-Replayed`.
  - `expiry.loop.ts`: once a minute, `holdsRepository.deleteOldIdempotencyKeys(this.pool)` (`DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'`). Housekeeping only; correctness doesn't depend on it.

**Details:** the idempotency flow above. Without a key, the same code runs without the claim and save statements, so there is one path for both cases.

**Migration:** 4 (idempotency_keys)

**Tests:** `t5-idempotency.int-spec.ts`, as described in the T5 section.

**Done when**
1. `npm run test:integration -- t5` green.
2. Manual (Git Bash): send the same hold request twice with `-H "Idempotency-Key: demo-1"`. Both print the same body; the second has `Idempotent-Replayed: true`. Change the seat and resend → 422.

---

### Part 9: Load script
**Status:** not started

**Goal:** prove R1 under load and produce the numbers TASK asks for: seats booked, double bookings (from the database), failed requests by error code, 95th percentile response time, total run time.

**Files**
- Create: `api/scripts/load-test.ts`
- Change: `api/package.json` (`"load": "tsx scripts/load-test.ts"`, devDependency `tsx`)

**Details**
1. Create a fresh event `load-<timestamp>` with 500 seats (same `insertEventWithSeats`). Print "watch it live: http://localhost:3000/?event=load-…". `LOAD_EVENT_ID=<id>` targets an existing event instead.
2. 1,000 users (`load-<run>-<n>`), each starting at a random moment within `LOAD_START_WINDOW_MS` (default 10,000; at most 60,000). Each user:
   - `GET /events/:id/seats`, picks 1–4 random free seats (none left → counted as "gave up: no free seats"), `POST` a hold with an `Idempotency-Key`
   - on 201, `POST` confirm
   - every request's duration and result is recorded
3. At the end, from the database: seats booked (`booking_id IS NOT NULL`), double bookings (a seat listed in more than one booking, plus the other invariant queries), and a cross-check that the seats in bookings equal the booked seats.
4. Print a plain report: users, seats booked / 500, double bookings found, holds and confirms that succeeded, failed requests by code (every non-2xx, so the expected 409s show too; network errors as `NETWORK_ERROR`), p95 over all requests (and per endpoint), total run time. The exit code is non-zero if double bookings > 0 or any INTERNAL_ERROR occurred.

**Verify:** `tsx` runs the script in this CommonJS project, including the import of `src/db/venue.ts`. If not, fall back to `ts-node --transpile-only`.

**Migration:** none · **Tests:** the script is the test.

**Done when**
1. `cd api; npm run load` prints all five required numbers; `Double bookings found: 0`; no `INTERNAL_ERROR`.
2. A second run works too (fresh event), and `docker compose run --rm tools npm run load` gives the same kind of report.
3. Save one report for the README and the application form.

---

### Part 10: Web page (Next.js)
**Status:** not started

**Goal:** everything in TASK section 5, plus the theater-style seat map you described.

**Files**
- Create the `web/` app with create-next-app (TypeScript, App Router, `src/`, ESLint, no Tailwind), then the files listed under `web/` in the structure, plus `web/Dockerfile`.
- Change: `docker-compose.yml` (web service; build arg `NEXT_PUBLIC_API_URL=http://localhost:8080`; runtime env `API_INTERNAL_URL=http://nginx`).

**Details**
- **Server vs client.** `page.tsx` is a server component. It reads `?event=` (default `summer-concert-2027`), fetches the event from `API_INTERNAL_URL` with `cache: 'no-store'` **and the header `X-User-Id: web-server`**, and renders `<BookingApp event={…}>`. `GET /events/:eventId` is behind `UserIdGuard`, so without that header this server fetch would get a 400. The fixed id is only for this server-side read; every browser request sends the user's own name. Everything that needs the user's name, live data or the browser's clock runs in client components.
  - The page is rendered per request, so `next build` never calls the API (the API isn't running during `docker build`).
  - `searchParams` is a Promise in current Next.js: `await` it.
- **Name:** text field saved in `localStorage` and sent as `X-User-Id`. Allowed characters: printable ASCII, 1–50, with a translated hint. Browsers can't send other characters in a header (`fetch` throws), so an Arabic name would fail.
- **Event header:** `formatEventTime(startsAt, timezone, lang)` builds "Sun 20 June, 21:00 (Asia/Amman 20:00)" from `Intl.DateTimeFormat(...).formatToParts`, so the exact format doesn't depend on browser defaults. Arabic uses `ar-u-nu-latn` (Arabic words, digits 0–9). Rendered only after mount, because the server doesn't know the viewer's time zone.
- **Seat map (theater, flat 2D):**
  - The stage is a bar at the top. Below it, sections A–E sit side by side with an aisle (gap) between them. Each section has its label, then rows 1 (nearest the stage) to 10, each row with its number at the side and seats 1–10 left to right as small circles.
  - Colors: free = white with green border, held = amber, booked = gray, mine = blue, selected = blue ring. A legend explains them.
  - The map container is `dir="ltr"` in both languages: it's a picture of the room, so it is not mirrored.
- **Seats in words:** hovering or focusing a seat shows a line under the map, "Section B, Row 4, Seat 7" / "القسم B، الصف 4، المقعد 7", with the id small after it in `<bdi dir="ltr">B-4-7</bdi>`. The same text goes in `aria-label` and `title`. The hold panel, offer banner, bookings list and SEAT_UNAVAILABLE message all use `seatInWords()`. Nobody has to read raw ids.
- **Live updates:** polling every 1 s (`GET seats` and `GET /me` together). The next poll starts only after the previous one finishes, so slow responses never pile up. A change shows within about 1–2 s, inside TASK's 2-second limit. The README explains why polling and not SSE: two API instances behind nginx, stateless, nothing to reconnect.
- **Holding:**
  - Click free seats to select up to 6, then press Hold. The button is disabled while the request runs. An `Idempotency-Key` is created per selection; a retry after a network error reuses it, so a lost response can't create a second hold.
  - The active hold shows its seats in words, a countdown, and Confirm / Cancel.
  - The countdown is `expiresAt − (Date.now() + offset)`, where `offset` comes from `/me.serverTime`, so a wrong computer clock doesn't break it.
- **Waitlist:** a section picker (A–E), a count (1–6) and a "Join waitlist" button. My entries are listed with their position or status and a Leave button. When `/me.activeHold.fromWaitlist` turns true with a new holdId, `OfferBanner` shows a clear notice with its own countdown and Confirm / Cancel.
- **Bookings:** a list of confirmed seats, in words.
- **Errors:** `ErrorBanner` has one translated message per code: INVALID_REQUEST, SEAT_UNAVAILABLE (lists the seats in words), ACTIVE_HOLD_EXISTS, IDEMPOTENCY_KEY_REUSED, RATE_LIMITED ("wait N seconds", counting down; Hold disabled until then), HOLD_NOT_FOUND, HOLD_EXPIRED, HOLD_NOT_ACTIVE, ALREADY_ON_WAITLIST, EVENT_NOT_FOUND, WAITLIST_ENTRY_NOT_FOUND, NOT_FOUND, SERVICE_UNAVAILABLE, INTERNAL_ERROR, NETWORK_ERROR.
- **Language:**
  - An EN / العربية switch, saved in `localStorage`. An effect sets `document.documentElement.lang` and `dir`.
  - CSS uses logical properties (`margin-inline-start`), so the layout flips by itself in RTL.
  - `i18n.ts` types the Arabic dictionary as `Record<keyof typeof en, string>`, so a missing translation fails the build.

**Migration:** none

**Tests:** `npm run build` and `npm run lint` pass in `web/`. The behavior is checked by hand with the list below.

**Done when** (two browsers: a normal window as "alice" and a private window as "bob"):
1. `docker compose up --build -d`, open http://localhost:3000, enter a name; the event shows as "Sun 20 June, …:00 (Asia/Amman 20:00)" in your local time.
2. The map shows the stage, A–E with aisles, rows 1–10 from the stage back; hovering shows "Section B, Row 4, Seat 7" with the small id.
3. alice selects 3 seats and holds them: they turn blue for alice and amber for bob within 2 s. The countdown runs. Confirm → gray for both, listed in alice's bookings.
4. bob tries one of alice's seats → SEAT_UNAVAILABLE with the seat in words. bob holds, then holds again → ACTIVE_HOLD_EXISTS. 11 quick hold clicks → RATE_LIMITED with the seconds to wait.
5. bob joins the waitlist for section A (count 2); alice holds 2 seats in A and cancels → bob sees the offer banner with its countdown and can confirm.
6. Switch to Arabic: every label is translated, the page reads right to left, seat ids stay `B-4-7`, the map is not mirrored. Reload: name and language are remembered.

---

### Part 11: README and DESIGN.md
**Status:** not started

**Goal:** the two documents reviewers read for "clear thinking about the limits of your own solution".

**README.md:**
- what it is
- **Run:** `docker compose up --build`; URLs; `docker compose down -v` to reset
- **Tests:** host and docker commands, what T1–T5 each prove, and the T3 crash mechanism with its `FAULT_INJECTION` switch
- **Load script:** command, options, and a real report from Part 9
- **Live updates:** polling every 1 s and why
- **Assumptions:** copied from the list below and updated
- **Skipped and why**
- **What I'd do next**
- **Where the AI was wrong:** from the log at the end of this plan
- **AI session:** a link to, or file of, the exported transcript

**DESIGN.md (≤ 2 pages):**
1. **Preventing double booking:** the seat row is the lock. There is one owner column per state plus a CHECK, rows are locked in a fixed order before conditional updates, and the hold row decides between confirm and expiry. Why: PostgreSQL is already the source of truth and row locks are exact. A Redis lock would be a second truth that can disagree with the database after a failover.
2. **50,000 seats and 200,000 people at once:**
   - What breaks first is the seat-map polling: 200k clients × 1/s × about 3 MB of JSON. Then come database connections, because every request waiting on a hot seat's row lock keeps a pooled connection.
   - Fixes: a waiting room or admission tokens; per-section maps served from a cached snapshot (Redis or CDN, about 500 ms) with versioned diffs or SSE fan-out; `lock_timeout` or `NOWAIT` on seat locks to fail fast with 409; PgBouncer; per-IP and real-account limits, since a per-user-id limit is easy to dodge.
3. **Monitoring and alerts:**
   - invariant query results: any double booking pages someone at once
   - 5xx rate; p95/p99 per endpoint; 409/429 rates
   - pool wait time, lock waits, deadlocks
   - expiry lag: holds still active more than 5 s after `expires_at`
   - age of the oldest unprocessed `seat_releases` row, and jobs with attempts > 3
   - worker heartbeats and restarts; Redis errors and latency
4. **Rejected approach:** BullMQ delayed jobs for expiry. A DB commit and a Redis enqueue can't be one transaction, BullMQ delivers at least once, and a sweeper would be needed anyway. Database job rows with `SKIP LOCKED` do the same job atomically.

**Done when:** a fresh clone (`git clone` into a new folder) followed by the README's commands works start to finish; DESIGN.md is no longer than 2 printed pages; every assumption below is in the README.

---

### Part 12 (optional): 3D "view from your seat"
**Status:** not started. **Start only when Parts 1–11 are done and `npm test` is green.**

**Goal:** a "View from seat" button next to a selected or held seat opens a modal with a simple 3D scene, seen from that seat.

**Files**
- Create: `web/src/components/SeatViewModal.tsx` (client; `const SeatView3D = dynamic(() => import('./SeatView3D'), { ssr: false })`), `web/src/components/SeatView3D.tsx`, `web/src/lib/venue-3d.ts`
- Change: `HoldPanel.tsx` (button), `web/package.json` (`three`, `@react-three/fiber`, `@react-three/drei`; check the fiber version supports the React version Next installed)

**Details**
- `venue-3d.ts` (pure functions, meters):
  - seat width 0.6, row depth 0.9, aisle 1.2, a 10-seat section is 6 m wide
  - `x = −totalWidth/2 + sectionIndex × (6 + 1.2) + (number − 0.5) × 0.6`
  - `z = 4 + (row − 1) × 0.9` (distance from the stage edge)
  - eye height `y = 1.2 + (row − 1) × 0.25`, so rows rise toward the back
  - the stage is a box in front, centered at `(0, 0.5, −3)`
- The scene: ambient and directional light, a floor plane, the stage box, and 500 small boxes as seats (gray). The camera is placed at the seat's position and looks at the stage center (`camera.lookAt` in a small `useThree` effect). There is no text in 3D: drei's `Text` downloads a font from the internet, and the task forbids third-party services. No controls, just the view.
- Because of `ssr: false` plus opening only on click, three.js is downloaded only when the modal opens. The server render and the 1-second polling are not affected.

**Done when**
1. The button opens a modal showing the stage straight ahead from a front-row seat, and from further back and higher for row 10. A seat in section A looks toward the stage from the left.
2. DevTools Network: the three.js chunk loads only when the modal opens. The page source (server HTML) has no three.js.
3. With the modal open, seat colors on the page still update every second. Closing the modal removes the canvas.

---

## Assumptions (these go into the README)

1. **Event ids are readable text.** The seeded event is `summer-concert-2027`. Tests and the load script create their own events (`test-…`, `load-…`). Holds, bookings and waitlist entries get UUIDs from PostgreSQL. A malformed UUID in a path gets the matching 404.
2. **X-User-Id:** missing, empty or longer than 50 characters → 400 INVALID_REQUEST. Used exactly as sent (case-sensitive, not trimmed). `/health` doesn't need it. The page only accepts printable ASCII names, because browsers can't send other characters in a header.
3. A hold may contain seats from different sections. `seatIds` in responses are in the order the client sent them. `unavailable` is listed inside the `error` object.
4. **Expiry:** a hold counts as expired from `expires_at` on (confirm and cancel check the database clock, and /me stops showing it). A worker releases its seats within about 1 second after that. In that short moment the seats still show as held, and the same user's next hold can get ACTIVE_HOLD_EXISTS.
5. **Cancel** works only on an active hold that hasn't passed its expiry; otherwise 409 HOLD_NOT_ACTIVE. TASK lists no HOLD_EXPIRED for DELETE.
6. **Released seats are kept back for the waitlist** (expiry or cancel). They show as `held` until the worker offers them or puts them back on sale, normally under a second.
7. **Waitlist offers:** when seats are released in a section, the worker goes through that section's waiting entries in the order people joined. **Every entry whose count still fits the free seats left gets an offer**, until no entry fits; leftover seats go back on sale. Example: 4 seats free, entries want 3, 2 and 1 → offers to the 3 and the 1. "Free seats in that section" means all free seats in the section, not only the ones just released.
8. An entry whose user already has an active hold for the event is skipped (it stays waiting and keeps its place), because R2 allows one active hold per user.
9. Offers are triggered only by released seats (R7). Joining the waitlist while seats are free creates no offer by itself.
10. **An offered entry stays `offered`**, even if the offer expires or is cancelled. It never gets a second offer (R7). The user can join the waitlist again.
11. `DELETE /waitlist/:entryId` works only on your own entry (otherwise 404 WAITLIST_ENTRY_NOT_FOUND). A waiting entry becomes `cancelled`. An entry that is already offered or cancelled answers 204 and nothing changes; it doesn't cancel the offer hold (use `DELETE /holds/:id`).
12. `position` counts waiting entries only (1 = next in line) and is `null` for offered entries. `/me` lists waiting and offered entries, not cancelled ones.
13. `GET /me` covers all events. `activeHold` is the user's most recent active, unexpired hold. Items carry `eventId`. `serverTime` is added for the countdown.
14. A seat booked by the viewer shows as `booked`: TASK defines `mine` as "held by me".
15. **Rate limit:** every hold request that reaches the hold handler counts, including invalid bodies (bad seat ids, an unknown event) and idempotent replays, in a sliding 60-second window; a malformed JSON body or a missing/invalid X-User-Id is rejected before that and doesn't count. Rejected (429) requests don't count. If Redis is down, hold requests fail with 503 instead of skipping the limit.
16. **T4:** "accepted" means "not rate limited"; the accepted requests may still answer 201 or 409.
17. **Idempotency:**
    - keys are per user and shared by both endpoints; the stored hash includes method and path, so reusing a key on the other endpoint gets 422
    - business errors (4xx) are stored and replayed like successes; validation 400s, 429s and 5xx are not stored
    - a second request with the same key while the first is still running waits for it, then gets its response
    - keys are 1–200 characters
18. `/health` answers 200 when PostgreSQL and Redis respond, and 503 (same body shape) when one doesn't.
19. **Layout:** row 1 is nearest the stage; seat 1 is on the left when facing the stage; sections A→E run left to right. In Arabic the page is right to left, but the seat map keeps the room's real left-to-right layout. Digits stay 0–9 in both languages.
20. **Tests and the load script** need the docker compose stack running. They never change the demo event and can run repeatedly. `docker compose down -v` wipes all data.
21. **Load script:** users start at random moments within 10 s (configurable up to 60 s; TASK only says "within the same minute"). "Failed requests" counts every non-2xx response by error code, including the expected 409s.
22. **Test-only switch:** `FAULT_INJECTION=on` is set for the workers in docker-compose so T3 can crash one on purpose. It would be off in production.

## Decisions confirmed

These were open questions; you confirmed all three defaults.

- **Event id** is readable text (`summer-concert-2027`), not a UUID: easier URLs and logs; tests create their own events.
- **A missing X-User-Id gets 400 INVALID_REQUEST**, not 401: TASK has no login, and INVALID_REQUEST is already in its list.
- **The load script's start window is 10 s**, not the full 60 s: more contention and a shorter run. It stays configurable up to 60 s.
- **Released seats are held back for the waitlist**, **every fitting entry gets an offer**, and **T3 uses a real process crash** (your answers during planning).
- **Controller / service / repository layers, like Laravel** (your decision before Part 2). This replaces the earlier rule "no repository layer: the SQL sits in the service method". See "Layers".

## End-to-end verification (after Part 11)

1. Fresh clone into a new folder → `docker compose up --build` → all services healthy within a minute or so; http://localhost:8080/health and http://localhost:3000 work.
2. `cd api; npm ci; npm test` → unit and all integration tests green (T1–T5 plus the others). The same via `docker compose run --rm tools`.
3. `npm run load` → report with `Double bookings found: 0` and no INTERNAL_ERROR.
4. The manual browser checklist from Part 10, in English and Arabic.
5. `docker compose down -v` and repeat step 1 once more, to prove the seed and migrations work from zero again.

## Log: where the AI was wrong

Add one line per mistake as we go: part, what the AI got wrong, how we noticed, what we changed. It feeds the README section.

| Part | What was wrong | How we found it | Fix |
|------|----------------|-----------------|-----|
| 1 | Done when #1 uses `docker compose ps`, which hides exited containers, so the `migrate` job (exit 0) doesn't show. | Running the check. | Use `docker compose ps -a`. |
| 1 | nginx.conf had no `zone` in the upstream. Without it every nginx worker process keeps its own round-robin turn, so two separate requests can both go to api-1 (Done when #2 could fail). | Reading nginx's upstream docs while preparing Part 1, before it failed. | Added `zone api 64k;`. 10 separate `curl.exe` calls now alternate api-1/api-2 strictly. |
| 1 | nginx keeps idle upstream connections for 60 s, but Node closes them after 5 s (`keepAliveTimeout` = 5000). Reusing one just as Node closes it gives a 502, and with `max_fails=1` that instance is skipped for 10 s. | Checking Node's default against nginx's while preparing Part 1. Not reproduced: it's a timing race. | Added `keepalive_timeout 4s;` to the upstream. |
| 1 | The plan didn't restart nginx when the API containers are recreated. I predicted nginx would keep their old IPs; in practice the IPs stayed the same. The real problem was different: nginx sent requests to the APIs while they were still starting, `max_fails=1` marked both down, and every request got 502 "no live upstreams" for 10 s. | Recreating api-1/api-2 by hand with `docker compose up -d --force-recreate api-1 api-2`. | `restart: true` on nginx's `depends_on`. With the normal `docker compose up -d --build`, compose now stops nginx, recreates the APIs, waits until healthy, then starts nginx: 200 right away. (It doesn't trigger when you name only `api-1 api-2` in the command.) |
| 2 | The plan checked "500 seats, all free" on the demo event. Part 3's manual check books seats in that event, so from then on the test would fail on every run. `createTestEvent()`, which the testing rules say every test file uses, was only planned for Part 3. | Reading Part 3's Done when while planning Part 2, before it failed. | `test/support/test-event.ts` moved from Part 3 to Part 2. The seat checks run on a fresh `test-<uuid>` event; the exact event body is still checked on the demo event, which never changes. |
| 3 | Part 3's file list only changed `events.repository.ts` for the real seat status. But `mine` needs the viewer's user id, and Part 2's `EventsController.listSeats` and `EventsService.listSeats` never passed it to the repository. | Reading Part 2's events code while planning Part 3, before writing any code. | `events.controller.ts` reads `X-User-Id` and `events.service.ts` passes it to `listSeatsWithStatus(db, eventId, userId)`. Both added to Part 3's file list. |
| 4 | The expiry test was to show "each hold is expired once (`ended_at` set once)". In Part 4 nothing records an expiry, and a second one would just overwrite `ended_at`, so "set once" can't be seen. | Reading the test while planning Part 4, before writing it. | The test checks that `ended_at` is set, not before `expires_at`, and unchanged 1.5 s (three worker rounds) later. The real once-only count comes with `seat_releases` (Part 6) and the crash test (Part 7). |
| 4 | Part 4's file list left out `api/AGENTS.md`, though Parts 2 and 3 added each new folder to its Layout. | Planning Part 4. | Added the worker lines to AGENTS.md and to the file list. |
| 4 | While planning Part 4, the AI said T2 needs `import 'reflect-metadata'` to load `HoldsRepository` outside Nest, because "only `@nestjs/core` loads it". Wrong: `@nestjs/common/index.js` loads it too. The AI's search used a file filter that skipped that file. | A one-line Node check during the Part 4 checks: `Reflect.defineMetadata` exists right after `require('@nestjs/common')`, and T2 passes without the import. | Import removed; T2 is as the plan wrote it. |
| 4 | Done when #3 predicted a roughly even T2 split ("confirm won 22, expiry won 28"). Real runs: confirm 41–45, expiry 5–9. The confirm reaches the database within a few ms, so most of the 0–20 ms window falls on its side. | Running T2 five times (host and `tools`). | Window kept at 0–20 ms (decided after Part 4): both outcomes happen in every run. |
| 5 | Part 5's file list left out `api/AGENTS.md` again (the same gap as Part 4). | Planning Part 5. | Added the rate limiter and the Redis fail-fast options to AGENTS.md. |
| 5 | Assumption 15 said every hold request that reaches the API counts toward the limit. A malformed JSON body never reaches the limiter: Express's JSON parser answers 400 before Nest's guard and controller run. A missing X-User-Id doesn't count either. | Reading the request order while planning Part 5; confirmed by sending 11 malformed requests, after which the same user still had 10 requests left. | Assumption 15 reworded: requests that reach the hold handler count; malformed JSON and a missing/invalid X-User-Id don't. |
| 6 | Part 6's tests didn't account for parked seats. `holds.int-spec.ts` ("cancel → seats free at once") and `expiry.int-spec.ts` ("once expired, seats are already free") break once released seats are kept back for the waitlist (Assumption 6). Asserting `held` right after a cancel would be flaky too, because the worker can be faster than the test. | Reading the existing tests while planning Part 6, before writing code. | Right after the cancel or expiry, the tests check in SQL that the `seat_releases` row exists (same transaction, so the release really was immediate), then wait up to 3 s for the seats to become `free`. |
| 6 | Part 6's file list missed `holds.int-spec.ts` (it compares the whole `/me` body, which gains `fromWaitlist` and `waitlist`), `me.service.ts`, `pg-errors.ts`, `test/support/invariants.ts` (the "more than one offer" check from the Testing strategy was never assigned to a part), and `api/AGENTS.md` for the third part in a row. | Planning Part 6. | All added to Part 6's file list and changed. |
| 6 | The plan passed `redis, workerName` to `processOneRelease` and injected Redis into `WaitlistLoop` in Part 6, but nothing uses them until Part 7's crash point. For `expireOneHold`, Part 4 had already put the same arguments off to Part 7. | Planning Part 6. | Put off to Part 7 for both functions; the flow heading and Parts 6 and 7 updated. |
| 6 | Done when #2 had alice hold A-1-1..A-1-2 on the demo event, but Part 3's manual check had already booked those seats for alice, so the check would get 409. | A SQL look at the demo event while planning Part 6. | The check uses A-1-3..A-1-4. |
| 6 | The first-fit, no-fit and offer-expires tests can't work on a fresh event as described: "free seats in that section" counts all 100 seats, so every entry always fits and every waiting entry gets an offer at once. | Planning the tests. | These tests first book the section through the API (filler users, 6 seats each), the way T3 is planned. Each offer test gets its own event. |
