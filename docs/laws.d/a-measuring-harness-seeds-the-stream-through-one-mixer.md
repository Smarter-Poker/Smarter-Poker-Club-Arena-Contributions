# tests/a-measuring-harness-seeds-the-stream-through-one-mixer.law.test.ts

Every replay, benchmark and script seeds the Horse strategy stream through harnessStreamSeed(node, seed index), never a raw small seed reused at every node (raw 1/7/42 first-draw 0.00006/0.00044/0.00264 and fired every roll in every replayed node, 2026-12-05); the first draw is uniform over 10,000 nodes, the scripts' copy equals the engine's, and only test files may pin the raw stream.
