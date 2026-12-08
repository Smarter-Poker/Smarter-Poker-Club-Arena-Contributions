# server/src/engine/opponentRecord/aRecordStyleIsReadFromTheOneRecord.law.test.ts

With opponentRecordIsOnePerPlayer on (default OFF), a covered opponent's postflop style (aggression by street, river first-bet size buckets shown / shown-strong) is read from his ONE record at every table size, speed, game and worker, never from the worker's per-size style maps; his record's style cell is a function of the set of hands (order-free). The HorseMind read sites are scanned: a bare per-size map read for a covered opponent fails (mutation-checked).
