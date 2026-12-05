# tests/a-settlement-chain-stays-on-its-page.law.test.ts

A hand's ca_settlements transitions are heap-only updates: no index on ca_settlements names state, totals or error_detail (the partial final index that blocked HOT was dropped in the 04:00 window), the table keeps fillfactor 50, and sp_prune_ca_settlements reads past a cursor so the kept failed rows are read once.
