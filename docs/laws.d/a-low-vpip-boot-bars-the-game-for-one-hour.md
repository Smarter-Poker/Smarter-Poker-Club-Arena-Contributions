# tests/a-low-vpip-boot-bars-the-game-for-one-hour.law.test.ts

Dan, 2026-12-02: a player booted from a cash game for low VPIP sits out one hour before coming back in, not two. The law reads the migration that gives fn_cash_session_close a separate one-hour bar window (v_bar_window = 3600000 ms), requires that the no-rathole window stays two hours, that running bars were shortened without touching the exit-stack floor, that no later migration puts the bar back on the two-hour window or changes the hour, and that the native PostgreSQL proof executes the hour.
