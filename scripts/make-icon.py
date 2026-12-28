#!/usr/bin/env python3
"""咔咔创客应用图标（原创矢量风格位图）：紫蓝渐变圆角方块 + 白色 K + 金色灵感点。
用法：python3 scripts/make-icon.py  → desktop/build/icon.icns 与 icon.png
"""
from pathlib import Path
import subprocess, sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "desktop" / "build"
BUILD.mkdir(parents=True, exist_ok=True)
S = 1024
# 紫蓝渐变背景
bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
grad = Image.new("RGB", (S, S))
px = grad.load()
for y in range(S):
    for x in range(S):
        t = (x * 0.42 + y * 0.58) / S
        # 从左上 #7C5CFF 到右下 #3D4BE8，右下角带一点青蓝
        r = int(124 * (1 - t) + 52 * t)
        g = int(92 * (1 - t) + 82 * t)
        b = int(255 * (1 - t) + 238 * t)
        px[x, y] = (r, g, b)
grad = grad.convert("RGBA")
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=232, fill=255)
bg.paste(grad, (0, 0), mask)
# 左上高光
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(glow).ellipse([-180, -220, 620, 520], fill=(255, 255, 255, 40))
glow = glow.filter(ImageFilter.GaussianBlur(80))
bg = Image.alpha_composite(bg, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))
# 白色 K
ink = (255, 255, 255, 255)
d = ImageDraw.Draw(bg)
d.rounded_rectangle([268, 286, 366, 748], radius=30, fill=ink)
d.line([(350, 530), (668, 280)], fill=ink, width=104)
d.ellipse([316, 478, 420, 582], fill=ink)   # 圆润上臂根部
d.line([(410, 470), (686, 740)], fill=ink, width=104)
d.ellipse([356, 444, 464, 552], fill=ink)   # 圆润下臂根部
# 金色灵感点
d.ellipse([660, 246, 760, 346], fill=(255, 214, 102, 255))
d.ellipse([681, 261, 711, 291], fill=(255, 247, 214, 190))
# 保存 1024 PNG
out_png = BUILD / "icon.png"
bg.save(out_png)
# 生成 iconset
iconset = BUILD / "icon.iconset"
iconset.mkdir(exist_ok=True)
for name in iconset.iterdir():
    name.unlink()
for size in (16, 32, 128, 256, 512):
    im = bg.resize((size, size), Image.LANCZOS)
    im.save(iconset / f"icon_{size}x{size}.png")
    im2 = bg.resize((size * 2, size * 2), Image.LANCZOS)
    im2.save(iconset / f"icon_{size}x{size}@2x.png")
out_icns = BUILD / "icon.icns"
subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(out_icns)], check=True)
print("icon ok:", out_icns, out_icns.stat().st_size, "bytes")
