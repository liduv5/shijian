# -*- coding: utf-8 -*-
"""留白「一笔」图标：全套尺寸都只画那支笔，不铺砖（2026-12-04 定稿）。

玻璃砖退场的原因：母版那块砖是「外层亮玻璃罩 + 内层砖 + 两者之间一圈投影」的三层结构，
右/下厚边深达 ~80px。裁接缝会切掉笔触，行列延展会出十字/阶梯，重建砖面又只能靠拟合渐变，
每条新路径都留一个新的毛病（白晕、暗环、笔被洗淡）。既然用户要的是「所有地方都只放个笔触」，
就从源头统一成一种版式，不再往砖上打补丁。

唯一真源是 scripts/brush-source.png —— 原始那张「玻璃砖 + 笔触」的 512 位图，
那支笔的形状与浓淡只存在于它里面（brand.svg 复刻不出笔触的渐隐）。
发布出去的 icon-512.png 已经是纯笔触成品，不能再当母版用（理由见 SRC 处注释）。

两张共有同一份 alpha：mark.png 是「白 + alpha」蒙版（颜色交给 CSS --accent），
其余尺寸是「笔触实色 + alpha」的成品图。

跑法（仓库根目录）：python scripts/make-icons.py
  --only-mark  只重出品牌蒙版 mark.png
  --only-ico   只重出桌面快捷方式的 留白.ico

版式（测试有 color type 断言，存错格式会直接红）：
- any / favicon / quick  → RGBA（color type 6），透明底
- maskable / apple-touch → RGB （color type 2），实色底 + 白笔
  （安卓按 maskable 裁形、iOS 透明填黑，这两处必须有底；笔触限在 80% 安全圆内。
   底用淡薄荷试过，256px 看就是「一块白板压着一支笔」，正是这一轮要消灭的观感 ——
   换成 --accent 实底 + 白笔，裁成圆形正好是一枚图标，也还是同一支笔的负相。）
- 快捷方式 .ico          → RGBA，透明底，每档单独调比例（16px 那档放大到 96% 才看得见）
"""
import colorsys
import io
import os
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

DESK = r"D:\Program Files\shijian\拾笺\public\icons"
CLOUD = r"D:\Program Files\shijian\拾笺云端\icons"
# 桌面快捷方式用的多尺寸 ICO（不在 public 下，由 安装快捷方式.vbs 引用）
ICO = r"D:\Program Files\shijian\拾笺\留白.ico"

# 母版：原始那张「玻璃砖 + 笔触」。它只用来提取笔触的形状与浓淡，本身不再对外发布。
# 2026-12-04 图标改成纯笔触后，原来「母版 = 成品 icon-512.png」的写法就塌了 ——
# 第一次重跑会把母版覆盖成笔触图，第二次再跑就是从笔触里提取笔触：
# 实色 + alpha 的笔触饱和度/亮度都顶到上限，反解出来 alpha≈1，笔尾的渐隐直接丢掉。
# 所以母版移出 public，单独存一份（--only-mark 等仍从它出发）。
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "brush-source.png")

# 垫底色只有 maskable / apple-touch 用（这两处必须有底），直接取笔触自己的实色。
# 之前垫的 #eef2ec 淡薄荷贴近白色，256px 下读成「一块白板 + 一支笔」，已弃用。
WHITE = (255, 255, 255)

# 笔触实色 = 两端 style.css 的 --accent #6a8a6d。
# 为什么不从母版采样：笔触是「隔着磨砂玻璃看到的」，采出来是 (145,167,143) 的灰绿，
# 比侧栏 logo（CSS 直接涂 --accent）浅一大截，同一个应用会长出两种绿。
# 这里写死同一个值，测试有断言盯着它别和 --accent 漂开。
INK = (106, 138, 109)


def hue_shift(rgb, deg):
    """同族换色（随手记）。只转色相，明度/饱和不动，两支笔的粗细浓淡才一致。"""
    r, g, b = [c / 255.0 for c in rgb]
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    r, g, b = colorsys.hsv_to_rgb((h + deg / 360.0) % 1.0, s, v)
    return tuple(int(round(c * 255)) for c in (r, g, b))


QUICK_INK = hue_shift(INK, 170)

# 笔触占画布宽度的比例
ANY_R = 0.88     # 透明底图标：左右各留 6%，缩到 32px 也不贴边
SAFE_R = 0.68    # maskable / apple-touch：半对角 193px < 安全圆半径 205px（512 画布）
ICO_R = {16: 0.92, 24: 0.94, 32: 0.92, 48: 0.90, 64: 0.90, 128: 0.88, 256: 0.88}
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)


def load():
    im = Image.open(SRC).convert("RGBA")
    assert im.size == (512, 512), im.size
    return im


def brand_mark(im, size=256):
    """品牌区/图标共用的 alpha 蒙版：只留「那一笔」，去掉整块玻璃砖。

    磨砂玻璃砖是近白色的板，贴在近白侧栏上，砖边、内阴影、反光全在和底色打架 ——
    看起来就是一块白斑。所以从砖里把笔触「反解」出来：
      ① 玻璃砖是中性近白（饱和度 ≤0.05），笔触是偏绿的（≥0.09），先用饱和度当门，
         砖的褶皱／内阴影／高光会被整片滤掉，不会在深色主题下变成一层灰绿雾；
      ② 覆盖度用亮度反解 alpha = (238-luma)/(238-128)，保留笔触本身的浓淡（笔头实、尾淡）；
      ③ 连通域只保留含最暗点的那一坨 —— 砖的圆角描边/高光会单独成一个环，必须踢掉；
      ④ 裁紧 + 3% 呼吸边，输出「白 + alpha」的蒙版图。

    输出画布必须保持笔触自身的横长比例，不能补成正方形：
    补方会让 mask-size:contain 按正方形算，笔触永远只画到框高的 0.43 倍宽
    （实测 50×40 的框只画出 38px 宽的笔，右侧全是空气），每个新落点都要重调尺寸。
    现在长边锁 256、短边按 bbox 比例走，contain 自动铺满任意等比方框。
    """
    w, h = im.size
    px = im.load()

    def sat(p):
        mx, mn = max(p[:3]), min(p[:3])
        return 0.0 if mx == 0 else (mx - mn) / mx

    A = Image.new("L", (w, h), 0)
    ap = A.load()
    darkest, darkest_l = None, 999.0
    BG, INK_L, S_LO, S_HI = 238.0, 128.0, 0.052, 0.105
    for y in range(h):
        for x in range(w):
            p = px[x, y]
            if p[3] < 8:
                continue
            s0 = sat(p)
            gate = (s0 - S_LO) / (S_HI - S_LO)
            if gate <= 0:
                continue
            luma = 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            if luma < darkest_l:
                darkest, darkest_l = (x, y), luma
            cover = max(0.0, min(1.0, (BG - luma) / (BG - INK_L)))
            a = min(1.0, gate) * cover
            if a > 0.004:
                ap[x, y] = int(round(a * 255))

    blob = A.point(lambda v: 255 if v > 8 else 0).filter(ImageFilter.MaxFilter(11))
    ImageDraw.floodfill(blob, darkest, 128)          # 起点不能写死：母版换位就错
    A = Image.composite(A, Image.new("L", (w, h), 0), blob.point(lambda v: 255 if v == 128 else 0))

    x0, y0, x1, y1 = A.getbbox()
    bw, bh = x1 - x0, y1 - y0
    # 呼吸边按长边 3% 算，四边等宽；短边因此会相对多一点留白，不会把笔尖顶到边
    m = max(1, int(round(max(bw, bh) * 0.03)))
    cw, ch = bw + 2 * m, bh + 2 * m
    sc = float(size) / max(cw, ch)                  # 长边锁 size，短边等比
    nw, nh = max(1, int(round(cw * sc))), max(1, int(round(ch * sc)))
    out = Image.new("RGBA", (nw, nh), (255, 255, 255, 0))
    out.putalpha(A.crop((x0 - m, y0 - m, x1 + m, y1 + m)).resize((nw, nh), Image.LANCZOS))
    return out


_MARK = {}


def mark_of(im):
    """brand_mark 是 262k 次 Python 循环（约 0.6s），全套图标要调十几次，必须缓存。"""
    k = id(im)
    if k not in _MARK:
        _MARK[k] = brand_mark(im)
    return _MARK[k]


def refine(a, size):
    """小尺寸救一笔。

    16/24px 的笔画只有 13×6 像素，LANCZOS 是「采样」：细于一个像素的笔尾直接被丢掉，
    缩完断成三截（笔头一块、笔身一点、笔尾没了）。所以 32px 以下改用 BOX 面积平均 ——
    细线变成半透明但连续，再用 gamma 0.5 把半透明压回实心，只留两头渐隐。
    放大看略硬，缩到实际尺寸正好。
    """
    if size > 32:
        return a
    lut = [0 if v < 10 else min(255, int(round((v / 255.0) ** 0.5 * 255))) for v in range(256)]
    return a.point(lut)


def pen_plate(mark, size, ratio=ANY_R, bg=None, ink=INK):
    """一张图标：笔触居中，宽度占画布 ratio，透明底（或垫 bg）。

    缩放对象是灰度蒙版（L 图），不是 RGBA，所以没有「透明像素带出边缘亮色」的白晕问题，
    不需要预乘。颜色是铺一层实色再 putalpha，笔触浓淡完全由 alpha 给。
    """
    a = mark.getchannel("A")
    mw, mh = mark.size
    bw = max(1, int(round(size * ratio)))
    bh = max(1, int(round(bw * mh / mw)))
    if bh > size:                                    # 极端比例兜底，别让笔超出画布
        bh = size
        bw = max(1, int(round(bh * mw / mh)))
    a = refine(a.resize((bw, bh), Image.BOX if size <= 32 else Image.LANCZOS), size)
    body = Image.new("RGBA", (bw, bh), ink + (255,))
    body.putalpha(a)
    canvas = Image.new("RGBA", (size, size), (bg + (255,)) if bg else (0, 0, 0, 0))
    canvas.alpha_composite(body, ((size - bw) // 2, (size - bh) // 2))
    return canvas.convert("RGB") if bg else canvas


def pwa_icon(im, size, maskable=False):
    """Edge 图标缓存刷新脚本（Local/Temp/refresh-pwa-icons.py）用的入口。"""
    mark = mark_of(im)
    if maskable:
        return pen_plate(mark, size, SAFE_R, INK, WHITE)
    return pen_plate(mark, size, ANY_R)


def save_ico(im, path=ICO):
    """手写 ICO 容器：每档尺寸都从蒙版单独缩放。

    PIL 的 ICO 写入器只收一张基准图、内部自己 resize，16px 那一档会糊成一片。
    每档按自己的比例单独出图（小尺寸放大占宽），再自己拼容器的头和数据。
    """
    mark = mark_of(im)
    blobs = []
    for n in ICO_SIZES:
        buf = io.BytesIO()
        pen_plate(mark, n, ICO_R[n]).save(buf, "PNG", optimize=True)
        blobs.append((n, buf.getvalue()))

    head = struct.pack("<HHH", 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    entries, data = b"", b""
    for n, png in blobs:
        entries += struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(png), offset)
        offset += len(png)
        data += png
    with open(path, "wb") as f:
        f.write(head + entries + data)
    print("%-28s %s %d KB" % (os.path.basename(path), ICO_SIZES,
                              os.path.getsize(path) // 1024))


def save(img, folder, name):
    p = os.path.join(folder, name)
    img.save(p, "PNG", optimize=True)
    print("%-28s %s" % (name, img.size), os.path.getsize(p) // 1024, "KB")


def main():
    im = load()

    # --only-mark：只重出品牌蒙版。改的是 mask 的裁剪比例，图标本体没动，
    # 全量重跑会把其余尺寸一并覆盖，白白制造一堆二进制 diff。
    if "--only-mark" in sys.argv:
        for folder in (DESK, CLOUD):
            save(mark_of(im), folder, "mark.png")
        return

    # --only-ico：只重出桌面快捷方式（母版没动时用，避免覆盖其余图标）
    if "--only-ico" in sys.argv:
        save_ico(im)
        return

    mark = mark_of(im)

    for folder in (DESK, CLOUD):
        save(pen_plate(mark, 512, ANY_R), folder, "icon-512.png")
        save(pen_plate(mark, 192, ANY_R), folder, "icon-192.png")
        save(pen_plate(mark, 512, SAFE_R, INK, WHITE), folder, "icon-maskable-512.png")
        save(pen_plate(mark, 192, SAFE_R, INK, WHITE), folder, "icon-maskable-192.png")
        save(pen_plate(mark, 180, SAFE_R, INK, WHITE), folder, "apple-touch-icon.png")
        save(pen_plate(mark, 32, 0.94), folder, "favicon-32.png")
        save(pen_plate(mark, 16, 0.94), folder, "favicon-16.png")
        # 品牌区的 alpha 蒙版（白 + alpha，CSS mask 上色），仍是同一份
        save(mark, folder, "mark.png")

    # 随手记：同一支笔，色相转 170° 区分（与旧的紫砖图标同一色系）
    save(pen_plate(mark, 512, ANY_R, ink=QUICK_INK), CLOUD, "icon-quick-512.png")
    save(pen_plate(mark, 192, ANY_R, ink=QUICK_INK), CLOUD, "icon-quick-192.png")
    save(pen_plate(mark, 512, SAFE_R, QUICK_INK, WHITE), CLOUD, "icon-quick-maskable-512.png")
    save(pen_plate(mark, 192, SAFE_R, QUICK_INK, WHITE), CLOUD, "icon-quick-maskable-192.png")

    # 桌面快捷方式
    save_ico(im)


if __name__ == "__main__":
    main()
