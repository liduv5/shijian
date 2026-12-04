# -*- coding: utf-8 -*-
"""生成标题栏用的铅印体「留白」字标（mask 图：白 + alpha，颜色交给 CSS）。

字体选思源宋体 Black（900）：横细竖粗、字面饱满，最接近老式活字铅印。
不用自嵌字体 —— 项目早已定稿系统字体栈，而且标题栏本来也管不到 CSS 字体。
渲染成 PNG 后只有 alpha 有意义，CSS 用 mask-image 上色：
浅色主题是深墨色，深色主题自动变浅，不必出第二份图。

用法：python scripts/make-wordmark.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = "C:/Windows/Fonts/NotoSerifSC-VF.ttf"
OUT = os.path.join(ROOT, "拾笺", "public", "icons", "brand-word.png")
TEXT = "留白"


def font():
    f = ImageFont.truetype(FONT, 96)
    f.set_variation_by_name("Black")  # 900，字面最饱满
    return f


def render():
    f = font()
    box = f.getbbox(TEXT)
    w = box[2] - box[0] + 28
    h = box[3] - box[1] + 24
    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    d.text((w // 2 - (box[0] + box[2]) / 2, h // 2 - (box[1] + box[3]) / 2),
           TEXT, font=f, fill=255)

    a = np.asarray(img, dtype=np.float32) / 255.0
    yy, xx = np.mgrid[0:h, 0:w]

    # 铅印不是纯黑块：墨色有细微深浅、笔画边缘有油墨洇开的毛边、纸面偶有缺墨。
    # 这些变化全部做进 alpha，颜色始终由 CSS 给，深浅主题都能用同一张图。
    blur = np.asarray(filter_blur(img), dtype=np.float32) / 255.0
    a = np.clip(a + np.clip(blur - a, 0, 1) * 0.28, 0, 1)       # 1px 墨晕
    a *= 1 + 0.045 * np.sin(xx * 0.7 + yy * 0.23)                # 墨色深浅
    rnd = np.random.default_rng(12)                              # 固定种子，可复现
    a *= np.where(rnd.random((h, w)) < 0.009, 0.60, 1.0)         # 零星缺墨

    out = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    out.putalpha(Image.fromarray((a * 255).clip(0, 255).astype("uint8")))
    return out


def filter_blur(im):
    return im.filter(ImageFilter.GaussianBlur(1.0))


if __name__ == "__main__":
    im = render()
    im.save(OUT, optimize=True)
    print("wrote", OUT, im.size)
