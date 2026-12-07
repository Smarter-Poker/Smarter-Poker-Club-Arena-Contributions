# 2026-12-06 A slow phone is never timed out for time it was not shown

## What happened

Coachtim68 played the Satellite Into Sunday Funday Mini Main Event on an
Android 10 phone whose table display ran 3 to 7 seconds behind the engine.
After the 11:55 break he was timed out on 25 of 54 decisions. His pocket kings
all-in on the flop reached the engine 7.5 seconds after it had already checked
for him, he was sat out after two missed clocks and folded at machine speed
for twelve hands while he was still at the table.

No test anywhere played a slow phone. Every engine test acted on time from an
in-process seat, and every browser test answered the page instantly, so the
two halves of the turn clock (the ring the phone draws and the deadline the
engine enforces) were never measured against each other over a slow link.

## The test

`tests/a-slow-phone-is-never-timed-out-unearned.law.test.ts` runs the real
engine (ServerTableEngine, HandController, TableStateHub) in process and puts
the real client clock (`src/utils/serverClock.ts`) on the far side of a link
that delays every frame down to the phone by five seconds and every tap,
heartbeat and keep-alive answer back up by five seconds. The engine socket's
own 25-second PING/PONG is simulated, so the engine measures the phone's lag
through the same call the WebSocket server makes. The phone acts like a person:
it reads the ring the page would draw and taps while it still shows time.

It fails if

1. a tap made while the ring showed time (three seconds left, including an
   all-in) is refused or replaced by a server-made check or fold;
2. a tap made at the ring's last quarter second is not applied, on any street;
3. the player is sat out or carries a timeout strike afterwards;
4. the ring disagrees with the engine's published deadline by more than a
   second once the link has been measured;

and it proves it is not a switched-off clock: a player who never acts is still
timed out. Timers are faked, so a ninety-second table plays in a fraction of a
second. It runs in the client unit suite (`npx vitest run tests/`), which is a
required check and the publish gate, so it guards every engine and client
change.

## What it caught

On `main` before the 2026-12-06 fixes it fails exactly the way the table did:
the tap is refused as `STALE_ACTION`, "The turn has changed".

Run against the first drafts of the engine lag-compensation and client clock
fixes it caught one more defect: the client's turn ring overstated the time
left by one whole one-way latency (its clock offset comes from the best
one-way sample, and on a link that is always five seconds slow every sample is
five seconds slow), while the engine's lag grace covered only one latency.
A tap at three seconds on the ring arrived seven seconds late and was refused.
The ring and the grace have to account for the same latency twice: once for
the frame coming down, once for the tap going up. The engine's grace now
covers both.

It then caught two more, both fixed before either branch merged:

- The page measured its round trip from the table heartbeat, but that request
  is abandoned at four seconds (`ENGINE_CLOCKED_CALL_TIMEOUT_MS`), so on
  exactly the phones the correction is for it never got a sample; the same
  four-second abandonment is why Coachtim68 saw "Your Action Could Not Be
  Confirmed" for actions still in flight.
- Even with an abandoned beat counted as a lower bound, the client could
  correct at most two seconds, so on a five-second link the ring still showed
  18 seconds with 15 really left. The engine already measures each seat's
  true round trip from its socket keep-alive; it now tells that player alone
  (`USER_EVENT seat_lag`), and the client clock uses the larger estimate.

The fourth case in the test pins that: the ring may disagree with the deadline
the engine published by at most one second.
