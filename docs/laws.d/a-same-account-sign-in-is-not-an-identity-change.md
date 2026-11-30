# tests/a-same-account-sign-in-is-not-an-identity-change.law.test.ts

Dan, 2026-11-29 (Player Management "KEEPS RESETTING"): a SIGNED_IN or TOKEN_REFRESHED for the account this tab already holds, which auth-js sends on every hidden-to-visible switch and relays to every open tab, announces no AUTH_STATE_CHANGED, records no login and does not restart the account's sync channel; a first sign-in and a different account still do, and the set of files that announce AUTH_STATE_CHANGED stays closed.
