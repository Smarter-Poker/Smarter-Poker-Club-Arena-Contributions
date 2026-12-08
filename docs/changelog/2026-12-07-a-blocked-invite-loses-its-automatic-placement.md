# Same-phone invite blocks release the automatic agent assignment

Phone verification previously removed invite credit while the automatic agent placement could remain in effect. Qualification now records the referring player, assigned agent and membership creation time when the database actually assigns a player. Verification uses that evidence to remove the refused source, then checks for a valid independent referral before applying the club-owner fallback. Existing membership, balances and staff assignments are preserved. Prior placements qualify only when the original join and assignment history identify the same database transaction.

The PostgreSQL integration suite exercises both orders of signup and verification, simultaneous transactions, inherited agents, retained staff choices, independent referrals, prior placements and retries.
