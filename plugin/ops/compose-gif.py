#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Compose the captured view screenshots into one animated GIF.

Evidence has to be reviewable without launching anything, so the eight PNGs
from ``capture-evidence.mjs`` become one looping animation. Pillow is not a
project dependency: pass ``--pillow-path`` to a directory where it was
installed with ``pip install --target``.

Run:
    python ops/compose-gif.py --dir <evidence dir> [--pillow-path <dir>]
                              [--width 1200] [--duration 1200]
"""
import argparse
import sys
from pathlib import Path


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True, help="directory holding NN-*.png")
    ap.add_argument("--out", default="", help="output gif (default <dir>/panel-views.gif)")
    ap.add_argument("--pillow-path", default="", help="pip --target dir containing PIL")
    ap.add_argument("--width", type=int, default=1200)
    ap.add_argument("--duration", type=int, default=1200, help="ms per frame")
    args = ap.parse_args(argv)

    if args.pillow_path:
        sys.path.insert(0, args.pillow_path)
    try:
        from PIL import Image
    except ImportError:
        print("Pillow is required: pip install --target <dir> pillow, then --pillow-path <dir>")
        return 2

    folder = Path(args.dir).resolve()
    frames = sorted(folder.glob("[0-9][0-9]-*.png"))
    if not frames:
        print(f"no NN-*.png found in {folder}")
        return 1

    images = []
    for path in frames:
        image = Image.open(path).convert("RGB")
        ratio = args.width / image.width
        image = image.resize((args.width, max(1, round(image.height * ratio))), Image.LANCZOS)
        images.append(image.convert("P", palette=Image.ADAPTIVE, colors=256))

    out = Path(args.out) if args.out else folder / "panel-views.gif"
    images[0].save(
        out,
        save_all=True,
        append_images=images[1:],
        duration=args.duration,
        loop=0,
        optimize=True,
        disposal=2,
    )
    print(f"{out} ({out.stat().st_size} bytes, {len(images)} frames)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
