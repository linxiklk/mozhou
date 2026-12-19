"""生成墨舟 PWA 图标（无外部素材，只依赖 Pillow）。

用法：python scripts/make_icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"
ACCENT = (179, 71, 47, 255)
CREAM = (251, 244, 231, 255)
CREAM_SOFT = (251, 244, 231, 64)
SCALE = 4


def draw_icon(size: int, maskable: bool) -> Image.Image:
    """Draw at 4x then downsample for smooth edges."""
    canvas = size * SCALE
    image = Image.new("RGBA", (canvas, canvas), ACCENT)
    draw = ImageDraw.Draw(image)

    # inset border
    margin = round(canvas * (0.118 if maskable else 0.085))
    radius = round(canvas * 0.16)
    draw.rounded_rectangle(
        (margin, margin, canvas - margin, canvas - margin),
        radius=radius,
        outline=CREAM_SOFT,
        width=max(2, round(canvas * 0.014)),
    )

    # glyph metrics (keeps full glyph inside maskable safe zone)
    glyph = 0.72 if maskable else 0.84
    unit = canvas * glyph / 64.0
    ox = (canvas - unit * 64) / 2
    oy = (canvas - unit * 64) / 2

    def p(x: float, y: float) -> tuple[int, int]:
        return (round(ox + x * unit), round(oy + y * unit))

    stroke = max(2, round(3.1 * unit))

    # top rule + dot (mirrors favicon.svg)
    draw.line([p(21, 16), p(40, 16)], fill=CREAM, width=stroke)
    cx, cy = p(47, 18)
    r = unit * 3.4
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=CREAM)

    # open book: two page blocks + spine
    left = [p(14, 44), p(14, 26), p(20, 28.5), p(27, 30), p(32, 28)]
    right = [p(50, 44), p(50, 26), p(44, 28.5), p(37, 30), p(32, 28)]
    draw.line(left, fill=CREAM, width=stroke, joint="curve")
    draw.line(right, fill=CREAM, width=stroke, joint="curve")
    draw.line([p(14, 44), p(32, 46), p(50, 44)], fill=CREAM, width=stroke, joint="curve")
    draw.line([p(32, 28), p(32, 46)], fill=CREAM, width=stroke)

    return image.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    targets = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("maskable-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
        ("favicon-32.png", 32, False),
    ]
    for name, size, maskable in targets:
        draw_icon(size, maskable).save(OUT / name, optimize=True)
        print(f"wrote {OUT / name}")


if __name__ == "__main__":
    main()
