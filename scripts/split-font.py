"""字体分片：把整片 2MB 的 CJK 字体切成 unicode-range 分片，按需下载
   ============================================================
   背景（2026-12-04）：首装要预缓存 400/700 两份共 3.9MB，而首屏真正
   用到的字只有几百个。分片后浏览器按 unicode-range 只下载命中的那几片。

   切法不是平均分，而是「高频优先」：
     片 0   = 非汉字符号 + UI 文案里出现频率最高的 400 个汉字
             （首屏列表中标题、分类名、按钮全落在这里）
     片 1..N = 剩余汉字按码点均匀切分，滚动阅读时才陆续命中

   产物：
     拾笺云端/SJText-{400,700}-p00..p19.woff2
     拾笺云端/fonts.css        ← index.html / quick.html 引入
   跑法（仓库根目录）：
     python scripts/split-font.py
     python scripts/split-font.py --parts 24 --head 500
   ============================================================
"""
import argparse
import io
import os
import re
import sys
from collections import Counter

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLOUD = os.path.join(ROOT, '拾笺云端')
# 整片源字体放在这里而不是部署目录：线上只留分片，仓库里保留源文件以便重切
FONT_SRC = os.path.join(ROOT, 'scripts', 'fonts')
WEIGHTS = (400, 700)
# UI 文案来源：这几处的字就是首屏会显示的字。
# 只管云端：桌面端**不用分片**（本地读盘，整片 2 个请求比 30+ 个请求更划算，
# 且分片合计 4.18MB 反而比整片 3.88MB 大）。见 拾笺/public/style.css 顶部注释。
UI_FILES = ['index.html', 'app.js', 'style.css', 'quick.html', 'sjplus.js', 'sjplus.css']

_COMMENT_RE = re.compile(r'/\*[\s\S]*?\*/|//[^\n]*')


def ui_freq():
    """统计 UI 源码里汉字的出现频次，用于挑出片 0 的高频字。

    注释里的字不会渲染，先剥掉再统计 —— 否则片 0 为注释白白变胖，
    每个用户首装都要多付这份流量（实测剥注释后片 0 从 285KB 降到 256KB）。
    """
    cnt = Counter()
    for name in UI_FILES:
        p = os.path.join(CLOUD, name)
        if not os.path.exists(p):
            continue
        txt = open(p, encoding='utf-8', errors='ignore').read()
        if name.endswith('.js'):
            txt = _COMMENT_RE.sub('', txt)
        for ch in txt:
            if '\u4e00' <= ch <= '\u9fff':
                cnt[ch] += 1
    return cnt


def ranges(cps):
    """把码点列表压成 unicode-range 字符串（连续区间合并）。"""
    cps = sorted(set(cps))
    out, start, prev = [], None, None
    for c in cps:
        if start is None:
            start = prev = c
        elif c == prev + 1:
            prev = c
        else:
            out.append((start, prev))
            start = prev = c
    if start is not None:
        out.append((start, prev))
    return ','.join('U+%X' % a if a == b else 'U+%X-%X' % (a, b) for a, b in out)


def make_subset(src_path, cps, out_path):
    f = TTFont(src_path)
    opt = subset.Options()
    opt.flavor = 'woff2'
    opt.desubroutinize = False
    opt.drop_tables += ['DSIG']
    s = subset.Subsetter(options=opt)
    s.populate(unicodes=cps)
    s.subset(f)
    f.flavor = 'woff2'
    f.save(out_path)
    return os.path.getsize(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--parts', type=int, default=20, help='分片总数（含片 0）')
    ap.add_argument("--head", type=int, default=0, help="片 0 收录的汉字数，0 表示 UI 文案全部用字")
    args = ap.parse_args()

    src_path = os.path.join(FONT_SRC, 'SJText-400.woff2')
    if not os.path.exists(src_path):
        sys.exit('找不到 %s（整片源字体应放在 scripts/fonts/）' % src_path)

    probe = TTFont(src_path)
    cmap = set(probe.getBestCmap().keys())
    han = sorted(c for c in cmap if 0x4e00 <= c <= 0x9fff or 0x3400 <= c <= 0x4dbf)
    other = sorted(c for c in cmap if c not in set(han))

    freq = ui_freq()
    ranked = [ord(ch) for ch, _ in freq.most_common() if ord(ch) in cmap and ord(ch) in set(han)]
    # 片 0 默认等于「UI 源码里出现过的全部汉字」：实测浏览器会为整个文档的
    # 文本节点加载字体（含隐藏的弹窗模板），首屏可见字只有 94 个但 DOM 里藏着
    # 上千字，只要有一个字不在片 0，就会额外拉一整片。--head 可手工截断。
    head_cps = ranked[:args.head] if args.head > 0 else ranked

    tail = [c for c in han if c not in set(head_cps)]
    n_tail = max(1, args.parts - 1)
    per = (len(tail) + n_tail - 1) // n_tail
    chunks = [head_cps] + [tail[i * per:(i + 1) * per] for i in range(n_tail)]
    chunks = [c for c in chunks if c]

    print('汉字 %d，其他符号 %d，片 0 收录 %d 字（UI 高频），其余 %d 片' %
          (len(han), len(other), len(head_cps), len(chunks) - 1))

    css = ['/* 由 scripts/split-font.py 生成，请勿手改 —— 改完重跑脚本。',
           '   分片加载：浏览器只下载 unicode-range 命中的片。',
           '   片 0 = 符号 + UI 高频字，首屏几乎只用它。 */']

    total = 0
    for w in WEIGHTS:
        src = os.path.join(FONT_SRC, 'SJText-%d.woff2' % w)
        if not os.path.exists(src):
            sys.exit('缺 %s' % src)
        for i, cps in enumerate(chunks):
            cps = sorted(set(cps) | (set(other) if i == 0 else set()))
            name = 'SJText-%d-p%02d.woff2' % (w, i)
            dst = os.path.join(CLOUD, name)
            size = make_subset(src, cps, dst)
            total += size
            if i == 0 or i % 5 == 0:
                print('  %s  %5.0f KB  %4d 字' % (name, size / 1024, len(cps)))
            css.append('@font-face{font-family:"SJText";src:url("%s") format("woff2");'
                       'font-style:normal;font-weight:%d;font-display:swap;unicode-range:%s}'
                       % (name, w, ranges(cps)))

    open(os.path.join(CLOUD, 'fonts.css'), 'w', encoding='utf-8').write('\n'.join(css) + '\n')
    print('\n合计 %.2f MB（整片两份是 3.88 MB），fonts.css %d 行' % (total / 1048576, len(css)))


if __name__ == '__main__':
    main()
