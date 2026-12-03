# Player Notes Remember When The Noted Player Was Last Seen (2026-12-02)

The Notes Library could not sort by "recently played against". Reading that
from `ca_hand_player_idx` measured 5 seconds cold on production for one
player, so it was not built that way.

This adds one nullable column, `player_notes.last_seen_at`. The note owner's
client stamps it when the noted player is seated at the owner's table, under
the existing owner-only UPDATE policy. There is no backfill; a NULL sorts
last. The client that writes and reads the column ships in a following pull
request, after this migration is installed.
