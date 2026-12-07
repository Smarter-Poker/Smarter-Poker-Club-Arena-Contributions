# Daily missions and login streaks reach the wallet

Found on 2026-12-07 while sweeping the database log for refused writes.

- **Daily Missions could not be completed by anyone.** The route that pays the
  4 diamonds was not on the profile guard's list, so the second correct answer
  failed and was rolled back: 19 refusals in the first day.
- **30-day login streak rewards were refused for 3 players.** Same guard, same
  write, but the error was caught and logged as a warning.
- **The magazine's Hand Of The Month read nothing.** The server had no right to
  read `ca_shared_hands`.

Migration `20261207164130` names the two routes in the guard, with every function
on them pinned by hash, and grants the server the six columns the magazine reads.
No amount, cap or rule changes. A refused streak reward stayed unearned, so it is
paid at that player's next counted login.

Guard: `tests/daily-missions-and-login-streaks-reach-the-wallet.law.test.ts`. Its
last test fails any later migration that adds a private route to
`award_diamonds_v2` without naming it.
