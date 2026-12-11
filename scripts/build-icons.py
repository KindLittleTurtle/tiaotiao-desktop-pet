#!/usr/bin/env python3
"""Generate the app/tray icons from ui/assets/avatar.webp.

The avatar is the approved artwork. It is 128x128, so it is upscaled once to
1024 for the icon master and mildly sharpened; the tray copy stays 128x128.
Run from anywhere: python scripts/build-icons.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
AVATAR = ROOT / "ui" / "assets" / "avatar.webp"
BUILD = ROOT / "build"
CANVAS = 1024


def main() -> int:
    avatar = Image.open(AVATAR).convert("RGBA")
    master = avatar.resize((CANVAS, CANVAS), Image.Resampling.LANCZOS)
    master = master.filter(ImageFilter.UnsharpMask(radius=1.6, percent=55, threshold=2))

    BUILD.mkdir(parents=True, exist_ok=True)
    master.save(BUILD / "icon.png", optimize=True)
    master.save(
        BUILD / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    avatar.resize((128, 128), Image.Resampling.LANCZOS).save(BUILD / "tray.png", optimize=True)
    print(f"wrote app/tray icons from {AVATAR.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
