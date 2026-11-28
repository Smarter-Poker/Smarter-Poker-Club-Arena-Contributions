# 2026-11-28 — Explicit Solid Borders on `#SmarterDesign` Pseudo-Element `border-image` Frames

## Summary

Added explicit `box-sizing: border-box`, `border-style: solid`, `border-width: 6px`, and `border-color: transparent` declarations ahead of `border-image` on the four pseudo-element frame rules introduced by `#SmarterDesign` Batches P5 and P7 so iOS Safari's GPU compositor always paints their chrome borders (enforced by `tests/border-image-declares-solid-border.law.test.ts`):

- `src/pages/ProfilePage.module.css`: `.vipBadge::after`
- `src/pages/PublicProfilePage.module.css`: `.publicProfilePage .vipBadge::after`
- `src/pages/SettingsPage.module.css`: `.toggleSlider::before` and `.page .section :global(.action-controller-settings) :global(.action-controller-tab)::after`
