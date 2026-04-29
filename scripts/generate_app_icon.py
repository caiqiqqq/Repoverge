#!/usr/bin/env python3

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "src-tauri" / "icons"

CANVAS = 1024
# Keep a fixed transparent inset for macOS packaging.
RECT_MARGIN = 96
RECT_RADIUS = 180

BACKGROUND = (49, 69, 193, 255)
FOREGROUND = (255, 255, 255, 255)
SECONDARY = (186, 198, 255, 235)

VC_FONT_SIZE = 248
VC_CENTER_Y = 382
CODE_FONT_SIZE = 97
CODE_CENTER_Y = 748

FONT_MAIN = "/System/Library/Fonts/HelveticaNeue.ttc"
FONT_CODE = "/System/Library/Fonts/SFNSMono.ttf"


def draw_centered_text(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, center_y: int, fill: tuple[int, int, int, int]) -> None:
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    width = right - left
    height = bottom - top
    draw.text(((CANVAS - width) / 2, center_y - height / 2), text, fill=fill, font=font)


def render_master_icon(output_path: Path) -> None:
    image = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(
        (RECT_MARGIN, RECT_MARGIN, CANVAS - RECT_MARGIN - 1, CANVAS - RECT_MARGIN - 1),
        radius=RECT_RADIUS,
        fill=BACKGROUND,
    )

    vc_font = ImageFont.truetype(FONT_MAIN, VC_FONT_SIZE)
    code_font = ImageFont.truetype(FONT_CODE, CODE_FONT_SIZE)
    draw_centered_text(draw, "VC", vc_font, VC_CENTER_Y, FOREGROUND)
    draw_centered_text(draw, "</>", code_font, CODE_CENTER_Y, SECONDARY)
    image.save(output_path)


def run(command: list[str]) -> None:
    subprocess.run(command, check=True)


def main() -> None:
    master_path = ICONS_DIR / "app-icon.png"
    render_master_icon(master_path)

    run(["sips", "-z", "512", "512", str(master_path), "--out", str(ICONS_DIR / "icon.png")])
    run(["sips", "-z", "128", "128", str(master_path), "--out", str(ICONS_DIR / "128x128.png")])
    run(["sips", "-z", "256", "256", str(master_path), "--out", str(ICONS_DIR / "128x128@2x.png")])
    run(["sips", "-z", "64", "64", str(master_path), "--out", str(ICONS_DIR / "64x64.png")])
    run(["sips", "-z", "32", "32", str(master_path), "--out", str(ICONS_DIR / "32x32.png")])

    with tempfile.TemporaryDirectory(prefix="vibe-iconset-") as temp_dir:
        iconset_dir = Path(temp_dir) / "icon.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)

        sizes = {
            "icon_16x16.png": 16,
            "icon_16x16@2x.png": 32,
            "icon_32x32.png": 32,
            "icon_32x32@2x.png": 64,
            "icon_128x128.png": 128,
            "icon_128x128@2x.png": 256,
            "icon_256x256.png": 256,
            "icon_256x256@2x.png": 512,
            "icon_512x512.png": 512,
        }

        for filename, size in sizes.items():
            run(["sips", "-z", str(size), str(size), str(master_path), "--out", str(iconset_dir / filename)])

        shutil.copy2(master_path, iconset_dir / "icon_512x512@2x.png")
        run(["iconutil", "-c", "icns", str(iconset_dir), "-o", str(ICONS_DIR / "icon.icns")])


if __name__ == "__main__":
    main()
