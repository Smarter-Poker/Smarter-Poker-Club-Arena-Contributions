# server/src/lightning/aHandFromAnAnonymousTableIsStoredAnonymous.law.test.ts

Every hand-row writer (cash, tournament and Lightning) routes its stored roster through anonymousHandRoster, so a hand dealt at an anonymous table stores `Player <seat>` for every player with the anonymous stamp and unchanged user ids, and an ordinary table hand is untouched.
