# tests/a-lightning-pool-is-sized-to-its-people.law.test.ts

2026-12-05 (Dan's Supabase cost order, round 2): a Lightning pool seats at most one six-max ring per person plus two (12 with nobody, 18 with one person, 24 with two). The Horse seat trigger refuses a Horse at a full pool (LIGHTNING_ADMISSION_DEMAND), Horse buyers open no table for it, and the fleet is not offered its chairs. A person is never refused, nothing is taken from a seated Horse, the paced door keeps its exact bytes. Native proof: scripts/ci/test-a-lightning-pool-is-sized-to-its-people-postgres.py.
