# Satellite Award Messages

The seat and remainder writers recorded tournament notifications. A player could receive that notification while their direct conversation with Smarter.Poker Official contained no record of the award.

Migration `20261209054119_satellite_award_messenger_receipts.sql` attaches Messenger delivery to new seat, ticket, cash substitution and remainder receipts. A registration, a ticket that can be redeemed and a cash substitute each get distinct wording. The message uses the configured official sender and the payout UUID as its idempotency key. Delivery uses a private two-person thread and the existing Messenger send function. A blocked recipient or a Messenger failure leaves the financial receipt intact. Historical awards are excluded.

Run the same-named SQL verification in `scripts/dev/rehearsals` against an empty schema copy. It checks the trigger bindings and grants, private thread membership, each delivery type, duplicate suppression, a user block and preservation of the award during a Messenger failure. For live verification after installation, match a new satellite payout UUID to the official sender's Messenger send receipt and confirm its thread contains exactly the sender and the winner.
