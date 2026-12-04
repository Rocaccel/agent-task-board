#!/usr/bin/env python3
"""Генерирует web/favicon.ico из web/favicon.svg.

Рисует тот же дизайн, что описывает SVG (тёмный скруглённый фон и три
цветных колонки), чтобы оба файла оставались в синхроне. Выход —
многоразмерный Windows-ikon: 256, 128, 64, 48, 32, 24, 16 px.
"""
import os
import re
from PIL import Image, ImageDraw

SCRIPT = os.path.dirname(os.path.abspath(__file__))
SVG = os.path.join(SCRIPT, "..", "web", "favicon.svg")
ICO = os.path.join(SCRIPT, "..", "web", "favicon.ico")

BASE = 256      # размер отрисовки, затем downscaling до целевых размеров
VIEWBOX = 32    # совпадает с viewBox="0 0 32 32" из web/favicon.svg

# Поддерживаются только теги <rect> с атрибутами x, y, width, height, rx, fill
# в двойных кавычках (как в текущем web/favicon.svg).


def parse_rects(text):
    rects = []
    for m in re.finditer(r"<rect\b([^>]*)>", text):
        attrs = dict(re.findall(r'([\w-]+)\s*=\s*"([^"]*)"', m.group(1)))
        rects.append({
            "x": float(attrs.get("x", 0)),
            "y": float(attrs.get("y", 0)),
            "w": float(attrs.get("width", 0)),
            "h": float(attrs.get("height", 0)),
            "rx": float(attrs.get("rx", 0)),
            "fill": attrs.get("fill", "#000000"),
        })
    return rects


def scale(v):
    return v / VIEWBOX * BASE


def build():
    with open(SVG, encoding="utf-8") as fh:
        text = fh.read()
    rects = parse_rects(text)

    img = Image.new("RGBA", (BASE, BASE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for r in rects:
        draw.rounded_rectangle(
            [scale(r["x"]), scale(r["y"]), scale(r["x"] + r["w"]), scale(r["y"] + r["h"])],
            radius=scale(r["rx"]),
            fill=r["fill"],
        )

    sizes = [256, 128, 64, 48, 32, 24, 16]
    images = [img.resize((s, s), Image.LANCZOS) for s in sizes]
    images[0].save(
        ICO,
        format="ICO",
        sizes=[(s, s) for s in sizes],
        append_images=images[1:],
    )
    print(f"Wrote {ICO}")


if __name__ == "__main__":
    build()
