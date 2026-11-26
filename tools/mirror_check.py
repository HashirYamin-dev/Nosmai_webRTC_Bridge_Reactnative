#!/usr/bin/env python3
"""Compares a host-preview screenshot with the viewer's screenshot of the same live.

  tools/mirror_check.py host.png viewer.png

Both screens show the 9:16 frame centred; the script crops it, then reports how well the host image matches the
viewer image as it is ("same") and flipped left-right ("mirrored"). Needs a scene with some asymmetry.
"""
import sys
import numpy as np
from PIL import Image, ImageFilter


def frame(path):
    img = Image.open(path).convert("L")
    w, h = img.size
    fh = min(h, round(w * 16 / 9))
    top = (h - fh) // 2
    img = img.crop((0, top, w, top + fh))
    # Skip the overlays: stats at the top, filters/status/button at the bottom.
    img = img.crop((0, int(fh * 0.30), w, int(fh * 0.62))).resize((54, 36), Image.BILINEAR).filter(ImageFilter.GaussianBlur(1))
    a = np.asarray(img, dtype=float)
    return (a - a.mean()) / (a.std() or 1.0)


def corr(a, b):
    return float((a * b).mean())


host, viewer = frame(sys.argv[1]), frame(sys.argv[2])
same, mirrored = corr(host, viewer), corr(host[:, ::-1], viewer)
print(f"same={same:+.2f}  mirrored={mirrored:+.2f}  ->", "host is MIRRORED vs viewer" if mirrored > same else "host matches viewer (not mirrored)")
