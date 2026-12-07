# A cancelled or rejected club ad is refunded (2026-12-07)

Cancelling or rejecting a paid club advert refunds the buyer's diamonds from a
browser session, and the profile guard did not name either door, so the refund
would have been refused and the advert left stuck. No advert has been bought yet.

`20261207192637_a_cancelled_or_rejected_club_ad_is_refunded.sql` names both doors, with every function
on the route pinned. The refund is capped at the original charge and cannot repeat.

Two older referral functions have the same gap and stay blocked on purpose:
referrals are paid by `fn_settle_signup_referral`, and admitting them could pay a
referral twice.
