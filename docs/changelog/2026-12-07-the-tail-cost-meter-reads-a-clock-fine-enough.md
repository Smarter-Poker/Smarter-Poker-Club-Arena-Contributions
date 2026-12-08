# The tail-cost meter reads a clock fine enough for a 3 ms decide

2026-12-07

## What went wrong

`aStagedOmahaOptionHasNoSlowTail.law.test.ts` failed Server Engine shard 4 on
a pull request that touched nothing in the Horse code:
`omahaMultiwayValueBetIsPriced` read a tail of 2.05 against its bar of 2. On
the Mac the same option reads 1.28-1.51.

The meter (`server/src/testing/tailCost.ts`) times each decide on the
thread's CPU clock. On the hosted runners that clock moves in steps of about
a millisecond: the shard's readings were whole numbers ("max ms on 10.0 off
5.0"; "5.0 off 5.0" 25 times). A decide takes 3 to 6 ms, so a single reading
could be off by up to a third of its own size, and a quotient of two such
readings jumped across the bar by rounding alone.

## What changed

The meter now measures, once per process, how finely the CPU clock moves.
When it moves in steps above 0.05 ms, each decide is timed on the nanosecond
monotonic clock instead. A reading during which the thread was descheduled
(wall time above CPU time by more than one CPU step plus half a millisecond)
is taken again, up to three times, keeping the least disturbed reading, so a
descheduled thread still costs nothing. On a fine CPU clock (the Mac) nothing
changes. The bars are unchanged.

## How it was checked

`server/src/testing/tailCost.test.ts` pins the clock choice with a stepping
clock (whole-millisecond and microsecond), the descheduled rule, and a real
decide of equal work reading near one. The law itself passes locally on a
fine clock; the hosted Server Engine shards exercise the coarse path.
