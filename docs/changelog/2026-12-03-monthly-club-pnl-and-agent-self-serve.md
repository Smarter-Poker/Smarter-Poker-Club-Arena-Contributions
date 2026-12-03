# Monthly club P&L on the 1st, and agents read their own statements

Club owners had weekly statements but nothing that said how the month went,
and agents had to ask an owner for their balance and past statements.

**Monthly club P&L.** On the 1st (from 6 AM Chicago), every club with weekly
statements in the past month gets a one-page P&L in its private accounting
conversation in Messenger, sent to the owner, co-owners and admins, with a
notification. It shows rake, rakeback paid, union fees (the union's share of
rake plus ECO, or "Standalone Club") and net, with a line per week. The month
is the sum of the club's certified weekly closes, never recomputed: a week
belongs to the month of its last Pacific accounting day (November 2026 is play
from Oct 26 through Nov 29). Rakeback includes what the club funded through
its owner wallet. A club whose last week has not closed is held, and the
hourly job on days 1 to 7 sends it once it closes. Each club gets one
statement per month, ever. The same figures are on Club Financials as
"Monthly P&L" for the last six months (owners, co-owners and admins only).

**Agent self-serve.** An agent opening their own back office now sees their
prepaid agent wallet balance, their last weekly statement (commission earned,
rakeback received, sent to players and sub-agents, kept) and their statement
history with a link to each statement in Messenger. It reads only the signed-in
agent's delivered weekly statements. The "Credit Outstanding" line is gone:
agents are prepaid.

Verified in a scratch Postgres 16 with the delivery window, idempotence, a
club waiting for its last week, standalone and union clubs, and the access
rules, and against production November data read-only.
