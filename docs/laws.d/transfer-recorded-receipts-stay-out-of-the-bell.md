# tests/transfer-recorded-receipts-stay-out-of-the-bell.law.test.ts

"Transfer Recorded" receipts (accounting_invoice_detail copies, written already read) are transaction history only, never push or the bell (Dan's rule): the push mirror skips them, a restrictive notifications policy hides them from every list read (asserted at install and by live-proof in the close-check migration), and the bell's live INSERT handler drops history-only, chat and already-read rows through isKeptOutOfTheBell.
