# -*- coding: utf-8 -*-
"""留白「一笔」图标：从库内 icon-512.png 母版派生全套尺寸（含桌面快捷方式 ICO）。

为什么不再用 brand.svg：新图标是磨砂玻璃位图，SVG 复刻不出玻璃质感与笔触渐变。
所以唯一真源换成 拾笺/public/icons/icon-512.png，其余尺寸全部由它缩出来。

跑法（仓库根目录）：python scripts/make-icons.py
  --only-mark  只重出品牌蒙版 mark.png
  --only-ico   只重出桌面快捷方式的 留白.ico

三种版式（测试有 format / color type 断言，存错格式会直接红）：
- any / favicon / brand  → RGBA（color type 6），保留圆角透明
- maskable / apple-touch → RGB （color type 2），满版不透明
- 快捷方式 .ico          → RGBA 整块玻璃砖，圆角外透明（见 plate_icon）

maskable 用淡薄荷满版垫底再把玻璃砖铺满：
Android 的圆形／方形遮罩会裁掉砖自己的圆角，垫底色与砖边缘同族，裁完看不出接缝。
"""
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

# 母版现在就在库里：Downloads 那份原件已被系统清掉，
# 而 icon-512.png 本身就是「原图 → 512」的恒等缩放，直接当源用，重跑不再依赖外部文件。
SRC = os.path.join(DESK, "icon-512.png")

# 垫底色取母版边缘实测值，比 --bg(#f5f7f3) 略深一档，遮罩裁切后不留白圈
PLATE = (238, 242, 236)


def load():
    im = Image.open(SRC).convert("RGBA")
    assert im.size == (512, 512), im.size
    return im


def any_size(im, n):
    return im.resize((n, n), Image.LANCZOS)


def opaque_size(im, n, plate=PLATE):
    """满版不透明版。

    母版是「带斜切玻璃边的圆角砖」：砖本身就是满版画布，只有圆角外那 4.4% 透明。
    所以只需垫一层同族淡薄荷，把圆角补实即可 —— 不做任何放大。
    试过裁 3%/6%/10% 想把玻璃斜边推出画布：斜边是砖自身的高光（不是接缝），
    放大只会让斜边更抢眼，还把笔尖往安全圈外推，所以最终选 0 缩放。
    """
    bg = Image.new("RGBA", (n, n), plate + (255,))
    bg.alpha_composite(any_size(im, n))
    return bg.convert("RGB")


def rose(im, deg=170):
    """随手记版：把玻璃砖整块色相转到玫瑰色系。

    上一轮用「同一枚笔 + 淡粉满版底」区分两个应用；新图标的底就是玻璃砖本身，
    所以改成把砖（连同笔触）一起转到玫瑰色 —— 同一支笔、不同玻璃，一眼分得开。
    """
    hsv = im.convert("RGB").convert("HSV")
    h, s, v = hsv.split()
    h = h.point(lambda x: (x + deg) % 256)
    out = Image.merge("HSV", (h, s, v)).convert("RGBA")
    out.putalpha(im.getchannel("A"))
    return out


def brand_mark(im, size=256):
    """品牌区专用：只留「那一笔」，去掉整块玻璃砖。

    为什么不用砖本身：磨砂玻璃砖是近白色的板，贴在同为近白的侧栏上，
    砖边、内阴影、反光全在和底色打架 —— 看起来就是一块白斑，还不如图标本身立体。
    应用图标（桌面/任务栏/PWA）仍用满版砖，那里需要不透明方形。

    做法：从砖里把笔触「反解」出来。
      ① 玻璃砖是中性近白（饱和度 ≤0.05），笔触是偏绿的（≥0.09），先用饱和度当门，
         砖的褶皱／内阴影／高光会被整片滤掉，不会在深色主题下变成一层灰绿雾；
      ② 覆盖度用亮度反解 alpha = (238-luma)/(238-128)，保留笔触本身的浓淡（笔头实、尾淡）；
      ③ 连通域只保留含最暗点的那一坨 —— 砖的圆角描边/高光会单独成一个环，必须踢掉；
      ④ 裁紧 + 3% 呼吸边，输出「白 + alpha」的蒙版图，颜色交给 CSS 的 --accent。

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


ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)


def _rounded_mask(size, ratio, ss=4):
    rad = max(2, int(round(size * ratio)))
    big = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(big).rounded_rectangle(
        [0, 0, size * ss - 1, size * ss - 1], radius=rad * ss, fill=255)
    return big.resize((size, size), Image.LANCZOS)


def _premult_resize(rgba, out):
    """预乘 alpha 再缩放。

    母版的 alpha 是硬边（只有 0/255），直接缩 RGBA 会让轮廓外的透明像素取到边缘的亮色，
    结果就是图标外圈多一道白晕、内圈压出一道暗环 —— 桌面上看起来像「一块板下压着阴影」。
    预乘之后轮廓外 alpha=0，亮色漏不出去。
    """
    arr = np.asarray(rgba, dtype=np.float32)
    al = arr[..., 3:4] / 255.0
    pre = np.concatenate([arr[..., :3] * al, arr[..., 3:4]], axis=2)
    small = np.asarray(Image.fromarray(pre.astype(np.uint8)).resize((out, out), Image.LANCZOS),
                       dtype=np.float32)
    a2 = small[..., 3:4] / 255.0
    rgb = np.where(a2 > 1e-4, small[..., :3] / np.maximum(a2, 1e-4), 0)
    return Image.fromarray(np.concatenate([np.clip(rgb, 0, 255), small[..., 3:4]], axis=2)
                           .astype(np.uint8), "RGBA")


def pen_mask(im):
    """笔触的二值蒙版（同尺寸 L 图），只保留含最暗点的那一坨。

    门控照抄 brand_mark 的思路，但**不做亮度反解**：重建砖面时笔触要直接沿用母版原色
    （反解成 alpha 再叠到新砖面上会把笔触「洗淡」，缩到 48px 几乎看不见 —— 踩过）。
    连通域是必须的：砖自身的右下暗角也偏绿，不筛掉会在砖里留一道弧线。
    """
    w, h = im.size
    px = im.load()
    raw = Image.new("L", (w, h), 0)
    rp = raw.load()
    darkest, darkest_l = None, 999.0
    for y in range(h):
        for x in range(w):
            p = px[x, y]
            mx, mn = max(p[:3]), min(p[:3])
            sat = 0.0 if mx == 0 else (mx - mn) / mx
            gate = (sat - 0.052) / (0.105 - 0.052)
            if gate <= 0.15:
                continue
            lum = 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            cover = max(0.0, min(1.0, (238 - lum) / (238 - 128)))
            if cover <= 0:
                continue
            rp[x, y] = 255
            if lum < darkest_l:
                darkest, darkest_l = (x, y), lum
    blob = raw.filter(ImageFilter.MaxFilter(9))
    ImageDraw.floodfill(blob, darkest, 128)
    keep = Image.composite(raw, Image.new("L", (w, h), 0),
                           blob.point(lambda v: 255 if v == 128 else 0))
    return keep.filter(ImageFilter.GaussianBlur(0.8))     # 轻微柔化边缘，缩小时不锯齿


def flat_brick(im, size=512, radius=0.225):
    """重建一块「干净的水晶砖」：砖面渐变 + 原位笔触。

    为什么要重建，而不是直接拿母版缩：
      母版是一块带厚斜边的玻璃砖 —— 外圈一道亮边、紧接着一道更暗的厚边，
      桌面小尺寸看就是「一块白板下面压着阴影」，内侧那道暗环还会被读成第二层板。
      2026-12-04 用户要求「1（外圈亮边）和 2（内侧暗影）都去掉」，只保留砖体。
      试过按接缝裁切、按行延展、扩散填补：要么把笔触切掉，要么出现十字/阶梯伪影 ——
      因为构图本来就依赖那圈边。最后改成按母版实测的颜色重建：
        · 砖面：内部区域中位色按 y 线性拟合（顶 255,253,253 → 底 227,236,224）
        · 笔触：直接用母版的 RGB，只换蒙版 —— 保证浓淡粗细和原来一致
        · 不加描边、不加边缘压暗：那两条在 48px 下都会重新变成「一圈影子」
    这样构图、笔触大小都和原来一致，砖外面干干净净、圆角外全透明。
    """
    w = im.size[0]
    rgb = np.asarray(im.convert("RGB"), dtype=np.float32)
    yy, xx = np.mgrid[0:w, 0:w]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]

    # 砖面底色：中间区域、排除笔触，按 y 拟合线性渐变
    core = (xx > w * 0.24) & (xx < w * 0.74) & (yy > w * 0.24) & (yy < w * 0.74) & (lum > 215)
    A = np.c_[yy[core], np.ones(int(core.sum()))]
    coef = [np.linalg.lstsq(A, rgb[core][:, i], rcond=None)[0] for i in range(3)]
    plate = np.stack([c[0] * yy + c[1] for c in coef], axis=2)

    m = np.asarray(_rounded_mask(w, radius), dtype=np.float32) / 255.0
    a = (np.asarray(pen_mask(im), dtype=np.float32) / 255.0)[..., None]
    out = plate * m[..., None]
    out = out * (1 - a) + rgb * a

    img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    img.putalpha(Image.fromarray((m * 255).astype(np.uint8)))
    return img.resize((size, size), Image.LANCZOS) if size != w else img


def ico_frame(im, size):
    """桌面图标的一档：重建后的整块玻璃砖，圆角外全透明。

    缩放必须走预乘：母版 alpha 是硬边（0/255），直接缩 RGBA 会让轮廓外的透明像素
    取到边缘的亮色，缩完在砖外面留一圈比壁纸更亮的白晕 —— 那正是「砖外面的阴影」的来源之一。
    """
    return _premult_resize(im, size)


def save_ico(im, path=ICO):
    """手写 ICO 容器：每档尺寸都从 512 单独预乘缩放。

    PIL 的 ICO 写入器只收一张基准图、内部自己 resize，那一步是直缩 alpha，
    又会把光晕缩回来（正是这次要修的东西）。所以自己拼容器的头和数据。
    """
    brick = flat_brick(im)
    frames = [(n, ico_frame(brick, n)) for n in ICO_SIZES]
    blobs = []
    for n, fr in frames:
        buf = io.BytesIO()
        fr.save(buf, "PNG", optimize=True)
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
    r = rose(im)

    mark = brand_mark(im)

    # --only-mark：只重出品牌蒙版。改的是 mask 的裁剪比例，图标本体没动，
    # 全量重跑会把其余尺寸一并覆盖，白白制造一堆二进制 diff。
    only_mark = "--only-mark" in sys.argv
    if only_mark:
        for folder in (DESK, CLOUD):
            save(mark, folder, "mark.png")
        return

    # --only-ico：只重出桌面快捷方式的透明底 ICO（母版没动时用，避免覆盖其余图标）
    if "--only-ico" in sys.argv:
        save_ico(im)
        return

    for folder in (DESK, CLOUD):
        save(im.copy(), folder, "icon-512.png")
        save(any_size(im, 192), folder, "icon-192.png")
        save(opaque_size(im, 512), folder, "icon-maskable-512.png")
        save(opaque_size(im, 192), folder, "icon-maskable-192.png")
        save(opaque_size(im, 180), folder, "apple-touch-icon.png")
        save(any_size(im, 32), folder, "favicon-32.png")
        save(any_size(im, 16), folder, "favicon-16.png")
        # 品牌区的 alpha 蒙版（白 + alpha，CSS mask 上色）；不是可直接显示的图标
        save(mark, folder, "mark.png")

    # 随手记：同族玫瑰砖
    save(any_size(r, 512), CLOUD, "icon-quick-512.png")
    save(any_size(r, 192), CLOUD, "icon-quick-192.png")
    save(opaque_size(r, 512), CLOUD, "icon-quick-maskable-512.png")
    save(opaque_size(r, 192), CLOUD, "icon-quick-maskable-192.png")

    # 放大镜专用：16px 只有 16 个像素，整块砖铺进去笔触只剩几个灰点。
    # 裁掉 16% 让笔触占满画布（实测比裁 10% 干净、比裁 62% 完整——62% 会把笔尾切掉）。
    d = int(512 * 0.16)
    zoom = im.crop((d, d, 512 - d, 512 - d)).resize((16, 16), Image.LANCZOS)
    save(zoom, DESK, "favicon-16.png")
    save(zoom, CLOUD, "favicon-16.png")

    # 桌面快捷方式：透明底笔触（全量重跑时一并更新）
    save_ico(im)


if __name__ == "__main__":
    main()
