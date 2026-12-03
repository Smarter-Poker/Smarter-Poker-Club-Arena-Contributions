# tests/weekly-rakeback-receipts-show-only-what-the-player-received.law.test.ts

A player's weekly rakeback receipt shows only the rakeback they received, never the rake they paid or their rate (Dan, 2026-12-03: "DO NOT ADD A LINE FOR THE RAKE THEY PAID, ONLY WHAT THEY RECEIVED IN RAKE BACK"): the newest public.fn_my_weekly_rakeback_receipt returns neither rake_generated nor a rate, and WeeklyRakebackReceipt prints "Rakeback Received" and nothing about rake paid.
