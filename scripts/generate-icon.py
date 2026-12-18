import os
import re

from PIL import Image, ImageDraw

SCRIPT = os.path.dirname(os.path.abspath(__file__))
SVG = os.path.join(SCRIPT, "..", "favicon.svg")
PNG_DIR = os.path.join(SCRIPT, "..")
PNG_SIZES = (192, 512)

VIEWBOX = 32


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


def render(rects, size):
    def scale(v):
        return v / VIEWBOX * size

    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for r in rects:
        draw.rounded_rectangle(
            [scale(r["x"]), scale(r["y"]), scale(r["x"] + r["w"]), scale(r["y"] + r["h"])],
            radius=scale(r["rx"]),
            fill=r["fill"],
        )
    return img


def build():
    with open(SVG, encoding="utf-8") as fh:
        rects = parse_rects(fh.read())

    for size in PNG_SIZES:
        path = os.path.join(PNG_DIR, "icon-%d.png" % size)
        render(rects, size).save(path, format="PNG")
        print("Wrote %s" % path)


if __name__ == "__main__":
    build()
