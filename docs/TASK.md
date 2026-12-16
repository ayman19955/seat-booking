# Practical task: Event Seat Booking Service

Shlenpower Group, Full-Stack Engineer application. Read the whole file before you start.

## 1. The task in short

Expected time: 6 to 8 hours. Use AI coding tools (Claude Code, Codex, Cursor or others). We expect you to.

Everything runs on your own computer with Docker. No paid services, accounts, API keys or third-party APIs are needed.

**The situation**

A venue sells seats for one popular event. When sales open, many people try to get the same seats at the same moment.

- A person first HOLDS seats. A hold reserves the seats for 10 minutes while the person decides.
- The person then CONFIRMS the hold, which turns it into a BOOKING.
- If the person does not confirm in time, the hold EXPIRES and the seats are released: first to people on the WAITLIST, otherwise back on sale.

**Your job**

Build the backend service, the background workers and one web page for this, then prove that the system stays correct when many requests arrive at the same moment.

**Out of scope**

Payments, emails, real accounts and login, and cloud deployment.

Depth matters more than finishing everything. If something is unclear, make a reasonable assumption and write it in your README. If you skip something, say what and why. Both are part of the test.

## 2. Words we use

- User: there is no login. Every API request names the user in an X-User-Id header (any non-empty string up to 50 characters). The web page asks for a name and sends it as X-User-Id.
- Event: one event, created by the seed script (see "Setup"). It has a name, a start time and a timezone.
- Seat: one place in the venue. There are 500 seats: sections A to E, rows 1 to 10 in each section, seats 1 to 10 in each row. A seat id looks like B-4-7 (section B, row 4, seat 7).
- Seat status, as users see it: free, held (by someone), booked, or mine (held by me).
- Hold: 1 to 6 seats reserved by one user for 10 minutes. Hold statuses: active, confirmed, expired, cancelled.
- Booking: seats that belong to a user after a confirm. A booking never expires.
- Waitlist entry: a user asks for N seats (1 to 6) in one section. Entry statuses: waiting, offered, cancelled.
- Offer: a hold that a worker creates for a waitlisted user when seats are released. It works like any other hold, with its own 10 minutes.

## 3. Rules the system must follow

- **R1.** A seat belongs to at most one active hold or booking at any moment. No exceptions, under any load.
- **R2.** A user has at most one active hold for the event at a time.
- **R3.** A hold is all or nothing. If any requested seat is not free, nothing is held and the API answers 409 with the list of unavailable seats.
- **R4.** A hold expires exactly 10 minutes after it is created. Use the database clock, not the clock of the API server.
- **R5.** A confirm succeeds only if the hold is active and has not passed its expiry time. If a confirm and an expiry happen at the same moment, exactly one of them wins, and the result is consistent: either the user has the booking or the seats are released. Never both, never neither.
- **R6.** A user can cancel their own active hold. The seats are released at once.
- **R7.** When seats are released (expiry or cancel), a worker checks the waitlist for that section, in the order people joined. The first waiting entry whose count fits the free seats in that section gets an offer: a new 10-minute hold on specific seats (next to each other in one row when possible, otherwise any free seats in the section). Each released seat goes to at most one entry, and each entry gets at most one offer. If no entry fits, the seats go back on sale.
- **R8.** Rate limit: each user can send at most 10 hold requests per minute, counted across all API instances together. Over the limit, answer 429 with a Retry-After header in seconds.
- **R9.** Idempotency: creating a hold and confirming a hold both accept an Idempotency-Key header. The same key from the same user within 24 hours returns the first response again, with the same status code, and changes nothing. The same key with a different request body answers 422.
- **R10.** Background work runs on at least 2 worker processes at the same time. Each piece of work (an expiry, an offer) happens exactly once, including when a worker crashes in the middle of it.

## 4. API you must provide

All requests and responses are JSON. Every request needs the X-User-Id header. You may add endpoints and fields, but keep these as written.

Errors always look like this:

```json
{ "error": { "code": "SEAT_UNAVAILABLE", "message": "Seats B-4-7 and B-4-8 are not free" } }
```

```text
GET /events/:eventId
→ 200 { "id", "name", "startsAt" (UTC, ISO 8601), "timezone" (IANA, for example "Asia/Amman"), "sections": ["A","B","C","D","E"] }

GET /events/:eventId/seats
→ 200 [ { "seatId": "B-4-7", "section": "B", "row": 4, "number": 7, "status": "free" | "held" | "booked" | "mine" } ]

POST /events/:eventId/holds
Headers: X-User-Id, Idempotency-Key (optional)
Body: { "seatIds": ["B-4-7", "B-4-8"] }
→ 201 { "holdId", "seatIds", "status": "active", "expiresAt" }
→ 400 INVALID_REQUEST (no seats, more than 6, unknown seat id, duplicates)
→ 409 SEAT_UNAVAILABLE (also lists "unavailable": [seat ids])
→ 409 ACTIVE_HOLD_EXISTS
→ 422 IDEMPOTENCY_KEY_REUSED
→ 429 RATE_LIMITED (with a Retry-After header)

POST /holds/:holdId/confirm
Headers: X-User-Id, Idempotency-Key (optional)
→ 200 { "bookingId", "seatIds" }
→ 404 HOLD_NOT_FOUND (also when the hold belongs to someone else)
→ 409 HOLD_EXPIRED
→ 409 HOLD_NOT_ACTIVE (already confirmed or cancelled)

DELETE /holds/:holdId
→ 204, or 404 HOLD_NOT_FOUND, or 409 HOLD_NOT_ACTIVE

POST /events/:eventId/waitlist
Body: { "section": "B", "count": 2 }
→ 201 { "entryId", "section", "count", "status": "waiting", "position" }
→ 400 INVALID_REQUEST, 409 ALREADY_ON_WAITLIST (one waiting entry per user per section)

DELETE /waitlist/:entryId
→ 204

GET /me
→ 200 { "activeHold": { "holdId", "seatIds", "expiresAt", "fromWaitlist": true | false } or null, "bookings": [...], "waitlist": [ { "entryId", "section", "count", "status", "position" } ] }

GET /health
→ 200 with the status of the database and Redis connections
```

## 5. The web page

One page in Next.js and React. Plain styling is fine. We do not grade visual design.

- Name: a field for the user's name, kept in local storage and sent as X-User-Id.
- Event: the event name and start time, shown in the viewer's own timezone, with the event's timezone in brackets. For example: "Sun 20 June, 21:00 (Asia/Amman 20:00)".
- Seat map: sections, rows and seats in a grid, with a different look for free, held, booked and mine. Seat statuses update within 2 seconds without reloading the page. Polling, server-sent events or websockets: your choice, explain it in your README.
- Holding: select up to 6 free seats, press Hold. Show a live countdown to the expiry time, with Confirm and Cancel buttons.
- Errors: a clear message for every error code in the API section, including how long to wait after a 429.
- Waitlist: a "Join waitlist" button for a section, the user's position, and a clear notice when an offer arrives, with its own countdown.
- Bookings: a list of the user's confirmed seats.
- Language: an English and Arabic switch. Every label is translated. In Arabic the whole layout reads right to left (dir="rtl"); seat ids such as B-4-7 stay left to right.

## 6. Tech and setup

Required: TypeScript, NestJS, PostgreSQL, Redis, Next.js and React.

Your choice: queue library (BullMQ suggested), ORM or query builder, test framework, how the page gets live updates.

Migrations are required. Do not let the ORM create or change tables automatically.

From a fresh clone, one command must start everything: docker compose up

It must start:

- PostgreSQL and Redis
- 2 API instances behind a reverse proxy (nginx or similar), reachable at http://localhost:8080
- 2 worker processes
- the web page at http://localhost:3000
- the migrations and the seed, run automatically

The seed creates one event: "Summer Concert", starting on 20 June 2027 at 20:00 Asia/Amman time, with the 500 seats described above, all free.

Provide a command for the tests (for example npm test) and one for the load script (for example npm run load). Both run against the services that docker compose started.

## 7. What you must prove

Integration tests, against the real PostgreSQL and Redis from docker compose (no mocks for these five):

- **T1.** 200 different users send a hold request for the same seat at the same moment, spread over both API instances. Exactly one gets 201; the other 199 get 409.
- **T2.** A confirm and an expiry race: make a hold reach its expiry time, then run the confirm and the expiry worker at the same moment. Repeat 50 times. Every run ends with exactly one consistent result (see R5).
- **T3.** A worker crashes in the middle of giving released seats to the waitlist (for example, make it throw after its first database write), then restarts. No seat is offered to two entries and no entry gets two offers.
- **T4.** One user sends 15 hold requests within one minute, spread over both API instances. Exactly 10 are accepted; the rest get 429.
- **T5.** The same hold request is sent twice with the same Idempotency-Key. One hold exists, and both responses are identical.

Load script: 1,000 simulated users start within the same minute. Each one tries to hold 1 to 4 random free seats, and confirms if the hold succeeds. At the end it prints:

- seats booked
- double bookings found (check this in the database, not from the responses)
- failed requests, by error code
- 95th percentile response time
- total run time

DESIGN.md, at most 2 pages:

- how you prevent double booking, and why you chose that approach
- what breaks first when a 50,000-seat event goes on sale with 200,000 people at the same moment, and how you would fix it
- what you would monitor and alert on in production
- one approach you considered and rejected, and why

README:

- how to run the app, the tests and the load script
- the assumptions you made
- what you skipped and why
- what you would do next with more time
- a section called "Where the AI was wrong": specific mistakes your AI tool made and how you found them

## 8. How to submit and how we review

1. Put your work in a public GitHub repository. Commit as you go; we read the commit history.
2. Include your AI coding session for this task: an exported log or transcript, in the repository or as a link.
3. Fill in the application form, the same form where you downloaded this file. Its last page asks for the repository link, the AI session link and your load script output.

**How we review**

- We clone your repository on a clean machine and run docker compose up, your tests and your load script.
- We check rules R1, R5, R7, R8 and R10 first. They matter most.
- We read DESIGN.md and the README for clear thinking about the limits of your own solution.
- We read the AI session and "Where the AI was wrong" to see how you direct and check AI tools.

If you are shortlisted, the interview starts from your repository: you walk us through it, then change one rule live with your AI tool.
