#!/usr/bin/env python3
"""The Docket icon: three stacked bars on ink, the top one in the accent. It is the mark
from the page's rail, as it looks in dark mode.

Writes
  icon-art-1024.png   the art, full bleed
  AppIcon.icns        macOS, cut to the system's rounded-square outline so it shows full size
                      instead of shrunk onto a gray tile
  icon-1024.png       the cut icon, for checking
  ../app/public/icon-512.png and apple-touch-icon.png
                      the phone's icons, full bleed: a phone rounds the corners itself

The outline is drawn here as a rounded square, which is within about a pixel of the macOS 26
shape. To cut with an exact outline instead, put a 1024 x 1024 grayscale mask (white = keep)
at ../local/icon-mask.png.

The browser tab's icon is app/public/icon.svg: the same three bars, without the tile.

Run:  python3 icon.py
"""
import os
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
INK, ACCENT, LIGHT = '#1A1A1B', '#F0531C', '#EFEFEC'
S = 4  # draw at 4x, then shrink, for clean edges


def blend(a, b, t):
    """Color a at strength t over color b."""
    ca, cb = (tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in (a, b))
    return '#%02X%02X%02X' % tuple(round(x * t + y * (1 - t)) for x, y in zip(ca, cb))


def art():
    W = 1024 * S
    im = Image.new('RGB', (W, W), INK)
    d = ImageDraw.Draw(im)
    # icon.svg is a 64-unit square; at 10 px a unit it is 640 px, centered, which keeps
    # the bars well inside the macOS outline the mask cuts (about 100 px in from each edge)
    unit, pad = 10 * S, 192 * S
    for x, y, color in ((5, 8, ACCENT), (15, 25, LIGHT), (5, 42, blend(LIGHT, INK, .3))):
        box = [pad + x * unit, pad + y * unit, pad + (x + 44) * unit, pad + (y + 14) * unit]
        d.rounded_rectangle(box, radius=5 * unit, fill=color)
    return im.resize((1024, 1024), Image.LANCZOS)


def outline():
    own = os.path.join(HERE, '..', 'local', 'icon-mask.png')
    if os.path.exists(own):
        return Image.open(own).convert('L')
    im = Image.new('L', (1024 * S, 1024 * S), 0)
    ImageDraw.Draw(im).rounded_rectangle([100 * S, 100 * S, 924 * S, 924 * S], radius=220 * S, fill=255)
    return im.resize((1024, 1024), Image.LANCZOS)


def main():
    art_path = os.path.join(HERE, 'icon-art-1024.png')
    art().save(art_path)
    full = Image.open(art_path).convert('RGBA')
    mask = outline()
    big = full.copy()
    big.putalpha(mask)
    big.save(os.path.join(HERE, 'icon-1024.png'))
    tmp = tempfile.mkdtemp()
    iconset = os.path.join(tmp, 'AppIcon.iconset')
    os.makedirs(iconset)
    # no 16 or 32 px pictures: macOS puts the gray tile behind them, and shrinks a bigger one itself
    for base in (128, 256, 512):
        for scale in (1, 2):
            px = base * scale
            big.resize((px, px), Image.LANCZOS).save(os.path.join(iconset, f"icon_{base}x{base}{'@2x' if scale == 2 else ''}.png"))
    subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(HERE, 'AppIcon.icns')], check=True)
    shutil.rmtree(tmp)
    public = os.path.join(HERE, '..', 'app', 'public')
    for name, px in (('icon-512.png', 512), ('apple-touch-icon.png', 180)):
        full.convert('RGB').resize((px, px), Image.LANCZOS).save(os.path.join(public, name), optimize=True)
    print('wrote AppIcon.icns, icon-1024.png and icon-art-1024.png in', HERE, 'and the phone icons in app/public')


if __name__ == '__main__':
    main()
