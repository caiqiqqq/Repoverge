from __future__ import annotations

import math
import subprocess
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "src-tauri" / "icons"


def rounded_rect_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def lerp_color(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(int(lerp(a, b, t)) for a, b in zip(c1, c2))


def make_background(size: int) -> Image.Image:
    top = (13, 20, 38)
    bottom = (29, 46, 92)
    bg = Image.new("RGBA", (size, size))
    px = bg.load()
    for y in range(size):
        t = y / max(size - 1, 1)
        color = lerp_color(top, bottom, t)
        for x in range(size):
            px[x, y] = (*color, 255)

    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(glow)
    draw.ellipse((size * 0.46, size * 0.04, size * 1.02, size * 0.62), fill=(251, 191, 36, 110))
    draw.ellipse((size * -0.1, size * 0.58, size * 0.55, size * 1.08), fill=(56, 189, 248, 46))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=size * 0.08))
    bg = Image.alpha_composite(bg, glow)

    mask = rounded_rect_mask(size, int(size * 0.23))
    rounded = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    rounded.paste(bg, (0, 0), mask)

    return rounded


def add_shadow(layer: Image.Image, alpha: int = 120, blur: int = 40, offset: tuple[int, int] = (0, 18)) -> Image.Image:
    shadow = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    alpha_mask = layer.getchannel("A")
    shadow.paste((0, 0, 0, alpha), offset, alpha_mask)
    return shadow.filter(ImageFilter.GaussianBlur(blur))


def make_monogram(size: int) -> Image.Image:
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(fg)
    cream = (248, 250, 252, 255)
    amber = (245, 158, 11, 255)
    amber_soft = (251, 191, 36, 255)

    stem = (260, 220, 358, 804)
    draw.rounded_rectangle(stem, radius=52, fill=cream)

    bowl = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bowl_draw = ImageDraw.Draw(bowl)
    bowl_draw.rounded_rectangle((320, 220, 720, 536), radius=158, fill=cream)

    cutout = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    cutout_draw = ImageDraw.Draw(cutout)
    cutout_draw.rounded_rectangle((396, 292, 638, 458), radius=88, fill=(0, 0, 0, 255))
    cutout_draw.rectangle((316, 458, 526, 618), fill=(0, 0, 0, 255))

    alpha = bowl.getchannel("A")
    alpha = ImageChops.subtract(alpha, cutout.getchannel("A"))
    bowl.putalpha(alpha)
    fg = Image.alpha_composite(fg, bowl)

    shadow_line = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow_draw = ImageDraw.Draw(shadow_line)
    shadow_draw.line((450, 540, 726, 802), fill=(0, 0, 0, 170), width=108, joint="curve")
    shadow_draw.ellipse((418, 508, 494, 584), fill=(0, 0, 0, 150))
    shadow_line = shadow_line.filter(ImageFilter.GaussianBlur(20))
    fg = Image.alpha_composite(fg, shadow_line)

    draw = ImageDraw.Draw(fg)
    draw.line((446, 540, 718, 800), fill=amber, width=92, joint="curve")
    draw.ellipse((412, 506, 492, 586), fill=amber_soft)

    accent = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    accent_draw = ImageDraw.Draw(accent)
    accent_draw.line((446, 540, 718, 800), fill=(255, 228, 160, 90), width=26, joint="curve")
    accent = accent.filter(ImageFilter.GaussianBlur(4))
    fg = Image.alpha_composite(fg, accent)

    return fg


def make_master_icon(size: int = 1024) -> Image.Image:
    outer_canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    base_scale = 0.844
    base_size = int(size * base_scale)
    inset_base = make_background(base_size)
    base_offset = ((size - base_size) // 2, (size - base_size) // 2)
    outer_canvas.alpha_composite(inset_base, base_offset)

    monogram = make_monogram(size)
    monogram_scale = 0.68
    scaled_size = int(size * monogram_scale)
    scaled_monogram = monogram.resize((scaled_size, scaled_size), Image.Resampling.LANCZOS)
    monogram = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    offset_x = (size - scaled_size) // 2
    offset_y = int((size - scaled_size) * 0.46)
    monogram.alpha_composite(scaled_monogram, (offset_x, offset_y))
    shadow = add_shadow(monogram, alpha=75, blur=30, offset=(0, 12))
    icon = Image.alpha_composite(outer_canvas, shadow)
    icon = Image.alpha_composite(icon, monogram)
    return icon


def save_resized(image: Image.Image, path: Path, size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    resized = image.resize((size, size), Image.Resampling.LANCZOS)
    resized.save(path)


def main() -> None:
    master = make_master_icon(1024)
    source_path = ICONS_DIR / "app-icon.png"
    save_resized(master, source_path, 1024)
    subprocess.run(
        ["pnpm", "tauri", "icon", str(source_path), "-o", str(ICONS_DIR)],
        cwd=ROOT,
        check=True,
    )


if __name__ == "__main__":
    main()
