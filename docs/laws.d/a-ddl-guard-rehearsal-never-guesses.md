# tests/a-ddl-guard-rehearsal-never-guesses.law.test.ts

2026-12-03 (#12603 / incident 7a93c2e4, found in the 838c2142 sweep): the pre-merge DDL-guard rehearsal printed "ok (decided by the static half)" for a file that production's wall-clock freeze trigger refused on the copy, so the hand-path guard never ran; every event trigger a migration creates must be classified (NOT_REHEARSED, REFUSING_GUARDS or NON_REFUSING_EVENT_FUNCTIONS) in the same PR, clock/session/state guards are never armed on the copy, and a refusal from an armed unclassified guard fails the file instead of reading as ok.
