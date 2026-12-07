# tests/a-cash-seat-request-ends-exactly-once.law.test.ts

Every cash seat request (Join Game queue, Join Game hold, table list) is measured under one request id from request to offer, delivery, display, buy-in and a seat, and ends exactly once with one named reason (seated, expired unoffered, expired unseen, expired seen not accepted, declined, insufficient funds, cancelled by player or platform, superseded, table closed); the recorder never changes who is seated, a browser can write receipts only for its own offer, and the report shows people and horses side by side.
