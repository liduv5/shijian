# -*- coding: utf-8 -*-
"""生成「留白」铅印字标（mask 图：白 + alpha，颜色交给 CSS）。

字体：汇文明朝体 —— 扫描《文汇报》旧铅字重制的印刷宋体，古风怀旧。
原字体 24MB，仓库只留「留」「白」两字所在的子集（各 ~80KB），
来源 @chinese-fonts/hwmct（npm，作者声明可免费商用）。只要这两个字，
存全字库只会拖慢仓库；子集缺的字不影响这里。

输出 PNG 只有 alpha 有意义，CSS 用 mask-image 上色：浅色主题深墨、
深色主题浅墨，共用一张图，不往页面里塞字库（项目早已定稿系统字体栈）。

用法：python scripts/make-wordmark.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
OUT = os.path.join(ROOT, "拾笺", "public", "icons", "brand-word.png")
SIZE = 112
GAP = 10


def render():
    f1 = ImageFont.truetype(os.path.join(FONTDIR, "huiwen-liu.ttf"), SIZE)
    f2 = ImageFont.truetype(os.path.join(FONTDIR, "huiwen-bai.ttf"), SIZE)
    # 两个子集各自的 bbox 才是真实字面；直接按字体高度排版会留一大片空白。
    b1, b2 = f1.getbbox("留"), f2.getbbox("白")
    cw1, cw2 = b1[2] - b1[0], b2[2] - b2[0]
    ch = max(b1[3] - b1[1], b2[3] - b2[1])
    w = cw1 + GAP + cw2 + 28
    h = ch + 24

    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    d.text((14 - b1[0], (h - ch) // 2 - b1[1]), "留", font=f1, fill=255)
    d.text((14 + cw1 + GAP - b2[0], (h - ch) // 2 - b2[1]), "白", font=f2, fill=255)

    a = np.asarray(img, dtype=np.float32) / 255.0
    yy, xx = np.mgrid[0:h, 0:w]

    # 汇文明朝体本身就是扫描旧铅字，字形自带毛边与断墨；这里只补一点
    # 油墨洇开的柔和边缘和零星缺墨，别再叠颗粒把它糊掉。
    blur = np.asarray(img.filter(ImageFilter.GaussianBlur(0.8)), dtype=np.float32) / 255.0
    a = np.clip(a + np.clip(blur - a, 0, 1) * 0.18, 0, 1)
    rnd = np.random.default_rng(12)
    a *= np.where(rnd.random((h, w)) < 0.006, 0.65, 1.0)

    out = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    out.putalpha(Image.fromarray((a * 255).clip(0, 255).astype("uint8")))
    return out


if __name__ == "__main__":
    im = render()
    im.save(OUT, optimize=True)
    print("wrote", OUT, im.size)
