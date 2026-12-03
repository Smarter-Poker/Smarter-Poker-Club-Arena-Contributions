# tests/dock-invoice-mark-paid-needs-two-taps.law.test.ts

The Messenger dock invoice card (`DockInvoiceCard.jsx`) never sends `mark_paid` on the first tap of Mark As Paid, only on the inline Confirm, and sends exactly one item whose `expected_remaining` is the live invoice row's own `remaining`, passed through untouched by `markPaidItem`; the dock never computes the amount it confirms.
