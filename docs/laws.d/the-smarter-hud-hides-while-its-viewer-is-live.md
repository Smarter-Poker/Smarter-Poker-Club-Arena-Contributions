# tests/the-smarter-hud-hides-while-its-viewer-is-live.law.test.tsx

While the signed-in player's own row in public.live_streams is 'live', the Smarter HUD draws nothing (no seat plate, no sheet, no number) whatever the on/off switch says; it comes back when the stream ends, a failed read never turns a hidden HUD back on, and the decision lives once in usePlayerHud (showPlates and seatFor) and the player sheet.
