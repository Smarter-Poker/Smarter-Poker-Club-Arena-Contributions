# Horse option receipts scoreboard

One question, answered the same way every time: **for every Horse option that is ON now, what has it
done since the workers picked it up, with people and between Horses, and is anyone or any bet
cell exploiting the Horses?**

`scripts/ops/horse-option-receipts-scoreboard.mjs` is a read-only report run on demand. It is not a
watcher: it does not schedule itself, repeat, alert or change anything. A flag it prints is a
pointer to the every-decision audit, which is where a cause is found and proven.

## Run it

```bash
node scripts/ops/horse-option-receipts-scoreboard.mjs                       # the 14 days to now
node scripts/ops/horse-option-receipts-scoreboard.mjs --since 2026-11-28T00:00:00Z --until 2026-12-01T16:00:00Z --out board.md
node scripts/ops/horse-option-receipts-scoreboard.mjs --person 1a2b3c4d     # one person's hand ids in the window
node scripts/ops/horse-option-receipts-scoreboard.mjs --save-json rows.json  # keep the rows; --from-json rows.json re-reads them
```

Every read is a `SELECT` sent through the hand audits' route (`supabase db query --linked`, behind
`SET TRANSACTION READ ONLY` and a 60 s statement timeout; hands in keyset pages of at most 1,000).
No hole-card, showdown or card column is selected. People appear as the first 8 characters of their
account id only.

Exit codes: `0` no exploit flag, `1` at least one exploit flag, `2` no hand with a person in the
window, `64` wrong argument, `70` a read failed.

## What it reads

| Source                                                                                                               | Used for                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ca_horse_style_switch` (state `on` / `on_shadow`) and `ca_horse_style_switch_audit`                                 | which options act now and when each was written                                                                             |
| `horse_brain_flush_receipts`, features `option_switch_<option>_<state>_seen`                                         | the PICKUP: the last worker that saw the write, within 30 minutes; the write + 90 s when no worker row exists               |
| `horse_brain_flush_receipts`, the option's acted receipts from `scripts/ops/horse-option-acted-receipts.json`        | every decision the option acted in, every hand (`fmt_l_<receipt>` is the Lightning copy)                                    |
| `ca_horse_hand_receipts` (#12032; lane options since #12468)                                                         | the decisions it changed in cash hands a person was dealt into, `<option>:<before>><after>` (tournament hands are not read) |
| `hand_history` (cash, a person dealt in, PLO4 / PLO5 / NLH, no bomb pot or run-it-twice): public actions and winners | Horses' net in those hands, the people-bettor cells, people against the Horses                                              |

## The sections

**Exploit flags.** A person with at least 500 hands in one game in the window whose result against
the Horses is above 0 by more than 2 standard errors (bb per hand, hands treated as independent), and
a people-bettor cell with at least 20 bets whose zero-equity bluff profit is above 0 by more than
2 SE. Each flag carries the command that runs the every-decision audit over its span:
`scripts/ops/horse-hand-audit-omaha.mjs` for PLO4 / PLO5, `scripts/ops/horse-hand-audit-holdem.mjs`
for NLH. For a person, `--person <id prefix>` prints his hand ids so his rows of the audit's
`decisions.csv` can be kept. The audit grades every Horse decision; a cause is proven only when the
audit's price and the realised result in the same cell agree (the audit prices one street and
favours betting and raising).

**ON options since pickup.** Per option: `all` = its acted counters since the pickup hour (tables and
Lightning; Lightning counts the `fmt_l_` copies and is 0 for a receipt the engine does not copy); `person decisions (hands)` = the per-hand receipts; `Horse-only` = all minus person, an
approximation (counters and receipts are written by different paths); Horses' net = every Horse
seat's winnings minus chips put in, in big blinds per hand, over the hands the option acted in with a
person. The per-hand receipt names no seat or street, so this is the whole hand's result, not the
changed decision's: read a direction only with its n and SE.

**Direction of change with a person.** The same per option, game and direction
(`fold>call`, `check>bet`, ...), with tables and Lightning, `TOO FEW` below 20 hands.

**People-bettor cells.** Per game: every bet or raise by a person on the flop, turn or river into a
field of Horses only, by heads-up / multiway, street, line (flop `pfr` / `not-pfr` / `limped`; turn
and river `x-prev` / `b-prev` / `o-prev`), pot type and size (added chips over the pot: `<0.4`,
`0.4-0.7`, `0.7-1.1`, `1.1+`, `raise`). Horse field folds = the share where every Horse folded on
that street; break-even = mean s/(1+s); zero-equity bluff = pot when all fold, else minus the bet.
`OPEN` = at least 20 bets and that profit above 0 by more than 2 SE; `CLOSED` otherwise; `TOO FEW`
below 20. Lane rulings that accept a residual cell are not encoded here: the board shows every cell
as it is. The default window is 14 days, so a cell can still carry hands from before a fix went ON:
run with `--since <the change instant>` to read only the engine serving since then.

**People against the Horses.** Per person and game: hands with a Horse dealt in, net chips, bb/100
with SE, and the Horses' answers (fold / call / raise) to the person's postflop bets and raises by
street.

## Before per-hand receipts serve

Lane options write per-hand receipts only from a build that contains #12468. Until that build
serves, or for an option that never changed a decision with a person, the option's line shows the
flush counters only and its `missing` column says so: no hand, no person flag, no direction, no
realised chips. The report also says when no ON option has any per-hand receipt in the window.

## Which report to use

| Question                                                                                                          | Report                                                    |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| What did each ON option do since pickup, with people and between Horses, and who or what exploits the Horses now? | this report                                               |
| Did a switch change move people's results?                                                                        | `option-people-impact.mjs`, `person-vs-horse-results.mjs` |
| Do the Horses over-fold in a cell, and is the owner's fix ON?                                                     | `horse-overfold-scoreboard.mjs`                           |
| Did a change open a hole (gate)?                                                                                  | `horse-exploit-report.mjs`                                |
| Is a shadow option healthy before ON?                                                                             | `horse-option-shadow-watch.mjs`                           |

## Traffic bands (adapt-audit build 1, 2026-12-08)

`--bands <file>` (written by `node scripts/ops/people-traffic-bands.mjs --betread <people-export days> --from --to --out <outside the repository>`) splits every ON option's person receipts by the traffic band of the hand's people: `top1` (the person who contributed most to the game's Omaha people fit data), `top3` (ranks 2-3), `rest`, `horse`, `unread` (hand row not read). Without a band file the split says `unbanded`, never `rest`. The receipt row names no seat, so in a hand with two or more people the band is the highest of them. The memory-on replay takes the same file (`server/scripts/horse-memory-replay.ts --bands`) and labels each decision with its own opponent's band (`opponentBand`). Definition: `scripts/ops/people-traffic-band-lib.mjs`; record: `docs/horse-root-causes.d/a-grade-pooled-over-one-dominant-player-could-not-say-who-it-was-good-against.md`.
