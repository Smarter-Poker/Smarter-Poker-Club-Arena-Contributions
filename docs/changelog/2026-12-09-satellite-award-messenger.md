# Satellite Award Messages

The seat and remainder writers recorded tournament notifications. A player could receive that notification while their direct conversation with Smarter.Poker Official contained no record of the award.

Migration `20261209054119_satellite_award_messenger_receipts.sql` enqueues new seat, ticket, cash substitute and remainder receipts in a private table alongside the award. The financial transaction only inserts the receipt identifier and award fields. The existing World Hub push dispatcher invokes `fn_ca_dispatch_satellite_award_messages` in a separate request after a committed award becomes visible. Installation can precede the worker release. Awards accumulate until the worker calls the new RPC. Historical awards are excluded.

Each invocation takes at most 16 eligible awards, skipping locked work. Smarter.Poker Official sends each award through the existing private Messenger writer with the payout UUID as its idempotency key. Registrations, redemption tickets and cash substitutes have distinct wording. The writer honors social restrictions and blocks. A failed delivery retains its error, attempt count and next attempt time. Retries back off to 32 minutes. A cancelled RPC leaves the jobs available to later invocations.

Run the same-named SQL verification in `scripts/dev/rehearsals` on an empty schema copy. It covers trigger bindings and execution grants, the queue boundary, private thread membership, all delivery types, duplicate receipts before and after dispatch, user blocks, deferred retries and recovery from a sender outage. After installation and publication of the worker, match a new satellite payout UUID to its Messenger send receipt and verify the thread includes only the configured sender and the winner.
