"""
Smarter HUD walkthrough sheets (2026-12-03): three phone-size composites for the owner's review, built
from the screenshots shoot.mjs wrote.

    python3 tests/harness/player-hud/walkthrough.py /home/claude/hud-screens

  walkthrough-1-table.png    six-max, full ring, and the one-time line beside the key
  walkthrough-2-sheet.png    the player sheet: Preflop, Postflop, Showdown, Notes
  walkthrough-3-locked.png   the locked key, the panel it opens, My Stats, the membership sheet

Needs Pillow. Captions use Inter when it is installed and Pillow's built-in face otherwise.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/home/claude/hud-screens")
PAD, GAP, CAPTION = 48, 36, 86
INK, SOFT, GROUND = (241, 245, 252), (159, 186, 204), (5, 13, 23)


def face(size, bold=True):
    for path in (
        "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf" if bold else "/usr/share/fonts/opentype/inter/Inter-Regular.otf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def sheet(name, title, panels):
    shots = []
    for file, caption in panels:
        path = OUT / file
        if not path.exists():
            raise SystemExit(f"missing screenshot: {path} (run shoot.mjs first)")
        shots.append((Image.open(path).convert("RGB"), caption))
    height = max(shot.height for shot, _ in shots)
    width = PAD * 2 + sum(shot.width for shot, _ in shots) + GAP * (len(shots) - 1)
    canvas = Image.new("RGB", (width, PAD + 70 + CAPTION + height + PAD), GROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text((PAD, PAD - 8), title, font=face(44), fill=INK)
    x = PAD
    top = PAD + 70
    for index, (shot, caption) in enumerate(shots):
        draw.text((x, top + 8), f"{index + 1}", font=face(40), fill=(116, 223, 255))
        draw.text((x + 44, top + 16), caption, font=face(30, bold=False), fill=SOFT)
        canvas.paste(shot, (x, top + CAPTION))
        draw.rectangle(
            (x - 1, top + CAPTION - 1, x + shot.width, top + CAPTION + shot.height),
            outline=(37, 62, 87),
        )
        x += shot.width + GAP
    target = OUT / name
    canvas.save(target, optimize=True)
    print(f"wrote {target} ({canvas.width}x{canvas.height})")


sheet(
    "walkthrough-1-table.png",
    "Smarter HUD: The Table",
    [
        ("375x812-6max-01-plates.png", "Six Handed"),
        ("375x812-9max-01-plates.png", "Full Ring"),
        ("375x812-6max-01b-plates-first-hint.png", "First Time: One Line, Once"),
        ("375x812-6max-12-plate-picker.png", "HUD Key: Choose Plate Stats"),
    ],
)
sheet(
    "walkthrough-2-sheet.png",
    "Smarter HUD: Tap A Player's Numbers",
    [
        ("375x812-6max-02-sheet-preflop.png", "Preflop"),
        ("375x812-6max-03-sheet-postflop.png", "Postflop"),
        ("375x812-6max-04-sheet-showdown.png", "Showdown"),
        ("375x812-6max-05-sheet-notes.png", "Notes"),
    ],
)
sheet(
    "walkthrough-3-locked.png",
    "Smarter HUD: Without VIP",
    [
        ("375x812-6max-08-locked-key.png", "The Key Says VIP"),
        ("375x812-6max-09a-locked-panel.png", "It Opens This"),
        ("375x812-6max-09b-locked-my-stats.png", "My Stats: Free"),
        ("375x812-6max-09c-locked-vip-membership.png", "See VIP Membership"),
    ],
)
