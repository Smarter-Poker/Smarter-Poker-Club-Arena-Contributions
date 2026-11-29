# tests/lightning-pending-addons-wait-for-live-hands-and-never-double-fund.law.test.ts

Lightning pending add-ons never double-fund over an unresolved add-on or top-up intent, hold their anchor out of new Lightning deals until resolved, are never frozen into a hand envelope or resolved while their player is in another live Lightning hand (preventing PLT01 post-commit stalls), and finish unbound rows on any cluster anchor at the terminal hand boundary in seat-before-addon lock order.
