/* ============================================================
   拾笺 · 图片与 Markdown 渲染（按功能从 app.js 拆出）
   ------------------------------------------------------------
   这一块有独立的模块级状态（imgSizer / imgEl / imgIdx / imgMode），
   对外的依赖只有 $、$$、I、toast、onRichInput、exec 六个，
   所以在 app.js 顶部用工厂注入即可，调用点一行都不用改。

   两端各存一份：图片尺寸工具条在桌面和手机上不是同一套 UI，
   这属于平台差异，不进 sync-shared.js 的共享清单。
   ============================================================ */
window.SJAppMedia = function (ctx) {
  'use strict';
  const { $, $$, I, toast, onRichInput, exec } = ctx;

  /* 代码块里的终端会话（`$ git reflog`、`PS C:////...>` 这类转录）hljs 自带
     bash 基本不着色，ini 更是一个 token 都不出；这里补一套轻量语法，
     让提示符、命令、哈希、HEAD@{}、冒号后的说明各有颜色。 */
  if (window.hljs && !hljs.getLanguage('shell-session')) {
    hljs.registerLanguage('shell-session', function () {
      return {
        name: 'Shell Session',
        contains: [
          { className: 'meta', begin: /^\s*(?:\$|P[S]\s+[^>\n]+>|>)\s/ },
          { className: 'comment', begin: /^\s*#.*$/ },
          { className: 'number', begin: /^\s*[0-9a-f]{7,40}\b/ },
          { className: 'literal', begin: /\bHEAD@\{\d+\}/ },
          { className: 'title', begin: /\b(?:HEAD|master|main|origin)(?:\s*->\s*[\w./-]+)?\b/ },
          { className: 'string', begin: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/ },
          { className: 'attr', begin: /(?:^|\s)--?[A-Za-z][\w-]*/ },
          { className: 'built_in', begin: /\b(?:git|cd|ls|pwd|ssh|scp|cat|echo|npm|npx|node|python3?|docker|curl|wget|grep|sed|awk|chmod|chown|mkdir|rm|cp|mv|export|source|bash|sh|zsh|timeout|tar)\b/ },
          { className: 'comment', begin: /:\s+[A-Za-z][^\n]*$/ },
        ],
      };
    });
  }

  function renderMarkdown(md) {
    let html = marked.parse(md || '');
    html = DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'rel'] });
    return html;
  }
  /* sync.js 在本文件之后加载，需要用到 Markdown 渲染（云端旧 md 行
     拉回本地时要转成富文本），这里挂到全局供它调用。 */
  window.SJRenderMarkdown = renderMarkdown;

  /* 代码块右上角的「复制」按钮挂在可编辑的 pre 里，必须声明成非编辑岛。
     否则在代码末尾按 Delete，浏览器会把它拆成带内联样式的纯文本塞进代码行。 */
  function addCopyButton(pre) {
    if (pre.querySelector('.copy-code')) return;
    const btn = document.createElement('button');
    btn.className = 'copy-code';
    btn.textContent = '复制';
    btn.setAttribute('contenteditable', 'false');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const code = pre.querySelector('code');
      const txt = code ? (code.textContent || '') : '';
      const done = () => {
        /* 同步内存副本：右键「粘贴」优先拿它，不会再粘出上一次复制的旧文字 */
        window.__SJ_CLIP_MEMO = { html: '', text: txt };
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = '复制'; }, 1200);
      };
      /* 先走同步 execCommand('copy')：不弹剪贴板权限询问，写完顺手更新内存副本 */
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      ta.remove();
      if (ok) { done(); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(() => {});
      }
    });
    pre.appendChild(btn);
  }

  /* ---- 编辑时重算高亮 ----------------------------------------
     光在载入时高亮不够：在代码块里敲字不会自动补色，新起的代码块也一直
     是白字。输入停 350ms（且不在输入法合成中）后只重算光标所在的那一个
     代码块，按纯文本偏移把光标/选区放回原处，不打断连续输入。 */
  let codeHlTimer = null;
  let codeComposing = false;
  document.addEventListener('compositionstart', () => { codeComposing = true; });
  document.addEventListener('compositionend', () => {
    codeComposing = false;
    scheduleCodeHighlight();
  });

  function codeTextOffset(code, container, off) {
    let total = 0;
    let found = -1;
    const walk = (n) => {
      if (found >= 0) return;
      if (n === container) {
        if (n.nodeType === 3) { found = total + Math.min(off, n.nodeValue.length); return; }
        let sum = 0;
        const kids = Array.from(n.childNodes);
        for (let i = 0; i < off && i < kids.length; i++) sum += kids[i].textContent.length;
        found = total + sum;
        return;
      }
      if (n.nodeType === 3) { total += n.nodeValue.length; return; }
      for (const c of Array.from(n.childNodes)) { walk(c); if (found >= 0) return; }
    };
    walk(code);
    return found;
  }

  function restoreCodeRange(code, start, end) {
    const sel = window.getSelection();
    if (!sel) return;
    const nodes = [];
    let total = 0;
    const walk = (n) => {
      if (n.nodeType === 3) {
        if (n.nodeValue.length) { nodes.push({ node: n, start: total, len: n.nodeValue.length }); total += n.nodeValue.length; }
        return;
      }
      Array.from(n.childNodes).forEach(walk);
    };
    walk(code);
    if (!nodes.length) return;
    const locate = (o) => {
      for (const it of nodes) {
        if (o <= it.start + it.len) return { node: it.node, offset: Math.max(0, o - it.start) };
      }
      const last = nodes[nodes.length - 1];
      return { node: last.node, offset: last.len };
    };
    const a = locate(start);
    const b = locate(Math.max(start, end));
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function rehighlightAtCaret() {
    const pane = document.getElementById('richPane');
    const sel = window.getSelection();
    if (!pane || !sel || !sel.rangeCount || codeComposing || !window.hljs) return;
    const range = sel.getRangeAt(0);
    let el = range.startContainer;
    if (el.nodeType !== 1) el = el.parentElement;
    while (el && el !== pane && el.tagName !== 'PRE') el = el.parentElement;
    if (!el || el.tagName !== 'PRE' || !pane.contains(el)) return;
    const old = el.querySelector('code');
    if (!old || !old.contains(range.startContainer) || !old.contains(range.endContainer)) return;
    const start = codeTextOffset(old, range.startContainer, range.startOffset);
    const end = codeTextOffset(old, range.endContainer, range.endOffset);
    const code = rebuildHighlightedCode(el);
    if (!code || start < 0 || end < 0) return;
    restoreCodeRange(code, start, end);
  }

  function scheduleCodeHighlight() {
    if (codeComposing) return;
    clearTimeout(codeHlTimer);
    codeHlTimer = setTimeout(() => {
      codeHlTimer = null;
      if (codeComposing) return;
      try { rehighlightAtCaret(); } catch (_) {}
    }, 350);
  }

  /* 选区删除 / 整块替换可能把按钮一起带走，输入后按需补回。 */
  function syncCopyButtons(container) {
    if (!container || !container.querySelectorAll) return;
    container.querySelectorAll('pre').forEach(addCopyButton);
  }

  /* code 内纯文本（含 <br> 换行），用于重建高亮时保留原有内容。 */
  function codePlainText(el) {
    let out = '';
    Array.from(el.childNodes).forEach((n) => {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeName === 'BR') out += '\n';
      else if (n.nodeType === 1) out += codePlainText(n);
    });
    return out;
  }

  /* 代码块语言判定：历史数据里有块被自动检测误标成 ini/text（把 `$ git
     reflog` 会话认成 ini，ini 高亮一个 token 都不出，看着像没高亮）；
     无语言类的块直接交给 highlightAuto 会把命令行会话/git 输出猜成 perl。
     这里按内容特征把明显的 shell 会话/命令改成 bash，显式标纯文本的保持
     plaintext，其余沿用原语言（未知语言交回自动检测）。 */
  function codeLangOf(code, text) {
    const raw = /(?:^|\s)language-([\w-]+)/.exec((code && code.className) || '');
    const lang = raw ? raw[1].toLowerCase() : '';
    const registered = (l) => !!(window.hljs && hljs.getLanguage && hljs.getLanguage(l));
    if (lang === 'text' || lang === 'txt') return 'plaintext';
    if (lang && lang !== 'ini' && registered(lang)) return lang;
    const SH = '(?:cd|ls|pwd|git|ssh|scp|curl|wget|npm|npx|yarn|pnpm|node|python3?|pip|docker|cat|echo|mkdir|rm|cp|mv|grep|sed|awk|chmod|chown|export|source|bash|sh|zsh|timeout|tar|systemctl|brew)';
    const shellLike = new RegExp('^\\s*(?:\\$|>)\\s+\\S|^\\s*P[S] [^>\\n]+>|^\\s*' + SH + '\\s+\\S', 'm').test(text);
    if (shellLike) return registered('shell-session') ? 'shell-session' : 'bash';
    if (lang === 'ini') return 'ini';
    if (lang && registered(lang)) return lang;
    return '';
  }

  /* 按当前内容重建 code 并重算高亮。高亮 span 只是界面装饰，落盘时
     stripRichDecor 会按纯文本收回去，所以这里只动屏幕不动笔记内容。 */
  function rebuildHighlightedCode(pre) {
    const old = pre.querySelector('code');
    if (!old) return null;
    const text = codePlainText(old);
    const lang = codeLangOf(old, text);
    const code = document.createElement('code');
    if (lang) code.className = 'language-' + lang;
    code.textContent = text;
    old.parentNode.replaceChild(code, old);
    if (window.hljs && text.trim()) {
      try { hljs.highlightElement(code); } catch (_) {}
    }
    return code;
  }

  function decorate(container) {
    container.querySelectorAll('pre').forEach((pre) => {
      rebuildHighlightedCode(pre);
      addCopyButton(pre);
    });
    container.querySelectorAll('a').forEach((a) => {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    });
    container.querySelectorAll('img').forEach((im, i) => { im.dataset.imgIdx = i; });
  }

  /* ---------------------------------------------------------- 图片尺寸
     两模式共用一条底部工具条：
       · 富文本：改 #richPane 内 img 的 style.width，随 onRichInput 落盘
       · Markdown：定位 md 源里第 N 个图片 token，把 ![](url) 换成
         <img src="url" style="width:50%">（marked 原样输出，DOMPurify 保留 style）
     宽度统一存 style.width，导出也能带上。 */
  let imgSizer = null, imgEl = null, imgIdx = -1, imgMode = '';

  function ensureImgSizer() {
    if (imgSizer) return imgSizer;
    const el = document.createElement('div');
    el.className = 'img-sizer hidden';
    el.innerHTML = `
      <span class="img-sizer-label">图片宽度</span>
      <button type="button" data-w="25">25%</button>
      <button type="button" data-w="50">50%</button>
      <button type="button" data-w="75">75%</button>
      <button type="button" data-w="100">100%</button>
      <button type="button" data-w="reset" class="is-ghost">原始</button>
      <button type="button" data-w="crop" class="is-ghost" title="裁剪图片">裁剪</button>
      <input type="range" min="10" max="100" step="5" value="100" aria-label="图片宽度">
      <span class="img-sizer-pct">100%</span>
      <button type="button" data-w="close" class="is-ghost is-close" aria-label="关闭">×</button>`;
    document.body.appendChild(el);
    imgSizer = el;

    const range = el.querySelector('input[type=range]');
    const pctText = el.querySelector('.img-sizer-pct');
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-w]');
      if (!btn) return;
      const v = btn.dataset.w;
      if (v === 'close') return closeImgSizer();
      if (v === 'crop') return openImgCrop();
      if (v === 'reset') { applyImgWidth(null); range.value = 100; pctText.textContent = '100%'; return; }
      const n = parseInt(v, 10);
      range.value = n; pctText.textContent = n + '%';
      applyImgWidth(n);
    });
    range.addEventListener('input', () => {
      pctText.textContent = range.value + '%';
      liveImgWidth(parseInt(range.value, 10));   // 拖动时只改视觉
    });
    range.addEventListener('change', () => {
      applyImgWidth(parseInt(range.value, 10));  // 松手才落盘
    });
    return el;
  }

  function readImgPct(img) {
    const w = img.style.width || img.getAttribute('width') || '';
    const pm = /([\d.]+)\s*%/.exec(w);
    if (pm) return Math.round(parseFloat(pm[1]));
    const px = /([\d.]+)\s*px/.exec(w);
    if (px) {
      const host = img.parentElement;
      const base = host ? host.clientWidth : 0;
      if (base) return Math.min(100, Math.max(10, Math.round(parseFloat(px[1]) / base * 100)));
    }
    return 100;
  }

  function liveImgWidth(pct) {
    if (!imgEl) return;
    imgEl.style.width = pct + '%';
  }

  function applyImgWidth(pct) {
    if (!imgEl) return;
    if (pct == null) {
      imgEl.style.removeProperty('width');
      imgEl.removeAttribute('width');
    } else {
      imgEl.style.width = pct + '%';
      imgEl.setAttribute('width', pct + '%');
    }
    if (imgMode === 'rich') {
      onRichInput();
    }
  }

  function openImgSizer(img, mode, idx) {
    ensureImgSizer();
    $$('img.sj-img-picked').forEach((x) => x.classList.remove('sj-img-picked'));
    imgEl = img;
    imgMode = mode;
    imgIdx = idx;
    img.classList.add('sj-img-picked');
    const pct = readImgPct(img);
    imgSizer.querySelector('input[type=range]').value = pct;
    imgSizer.querySelector('.img-sizer-pct').textContent = pct + '%';
    imgSizer.classList.remove('hidden');
  }

  function closeImgSizer() {
    if (imgSizer) imgSizer.classList.add('hidden');
    $$('img.sj-img-picked').forEach((x) => x.classList.remove('sj-img-picked'));
    imgEl = null; imgIdx = -1; imgMode = '';
  }

  /* ---------------------------------------------------------- 图片裁剪
     从宽度条的「裁剪」进入：拖选区 → canvas 重绘 → 新 data URL 替换 <img src>，
     再按当前模式落盘。选区坐标按「显示矩形」存，导出时乘 natural/display 换回原始像素；
     跨域图 fetch 不到就明确提示，绝不把污染画布导出成坏图。 */
  let cropUI = null, cropSt = null;
  const CROP_RATIOS = [
    { key: 'free', label: '自由', r: 0 },
    { key: 'origin', label: '原图', r: 0 },
    { key: '1', label: '1:1', r: 1 },
    { key: '43', label: '4:3', r: 4 / 3 },
    { key: '169', label: '16:9', r: 16 / 9 },
  ];

  function cropEnsureUI() {
    if (cropUI) return cropUI;
    const el = document.createElement('div');
    el.className = 'crop-ui hidden';
    el.innerHTML = `
      <div class="crop-mask"></div>
      <div class="crop-dialog">
        <div class="crop-head"><span>裁剪图片</span><button type="button" class="crop-x" data-act="cancel" aria-label="关闭">×</button></div>
        <div class="crop-stage"><img class="crop-img" alt=""><div class="crop-sel">
          <i class="crop-third crop-third-v" style="left:33.333%"></i><i class="crop-third crop-third-h" style="top:33.333%"></i>
          <i class="crop-third crop-third-v" style="left:66.666%"></i><i class="crop-third crop-third-h" style="top:66.666%"></i>
          <i class="crop-h" data-h="nw"></i><i class="crop-h" data-h="n"></i><i class="crop-h" data-h="ne"></i>
          <i class="crop-h" data-h="e"></i><i class="crop-h" data-h="se"></i><i class="crop-h" data-h="s"></i>
          <i class="crop-h" data-h="sw"></i><i class="crop-h" data-h="w"></i>
        </div></div>
        <div class="crop-bar">
          <div class="crop-ratios">${CROP_RATIOS.map((x) => `<button type="button" data-ratio="${x.key}"${x.key === 'free' ? ' class="on"' : ''}>${x.label}</button>`).join('')}</div>
          <span class="crop-size"></span>
        </div>
        <div class="crop-foot">
          <button type="button" data-act="reset">重置</button>
          <button type="button" data-act="cancel">取消</button>
          <button type="button" class="primary" data-act="done">完成</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    cropUI = el;

    /* 裁剪层内的点击不冒泡到 document —— 否则会触发「点空白关宽度条」，
       把 imgEl/imgMode 清空，完成时就没法按原模式落盘。 */
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = e.target.closest('[data-ratio]');
      if (r) { cropApplyRatio(r.dataset.ratio); return; }
      const a = e.target.closest('[data-act]');
      if (!a) return;
      if (a.dataset.act === 'cancel') cropClose();
      else if (a.dataset.act === 'reset') cropReset();
      else if (a.dataset.act === 'done') cropDone();
    });
    el.querySelector('.crop-mask').addEventListener('click', cropClose);
    const sel = el.querySelector('.crop-sel');
    sel.addEventListener('pointerdown', (e) => {
      if (!cropSt) return;
      const h = e.target.closest('.crop-h');
      cropSt.drag = { dir: h ? h.dataset.h : 'move', sx: e.clientX, sy: e.clientY, orig: { ...cropSt.sel } };
      try { sel.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      e.stopPropagation();
    });
    sel.addEventListener('pointermove', (e) => {
      if (!cropSt || !cropSt.drag) return;
      cropDrag(e);
      e.preventDefault();
    });
    sel.addEventListener('pointerup', () => { if (cropSt) cropSt.drag = null; });
    sel.addEventListener('pointercancel', () => { if (cropSt) cropSt.drag = null; });
    document.addEventListener('keydown', (e) => {
      if (cropUI && !cropUI.classList.contains('hidden') && e.key === 'Escape') { e.stopPropagation(); cropClose(); }
    }, true);
    return el;
  }

  async function cropFetchDataUrl(src) {
    if (/^(data|blob):/i.test(src)) return src;
    try {
      const r = await fetch(src, { credentials: 'include' });
      if (!r.ok) return '';
      const b = await r.blob();
      return await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = rej;
        fr.readAsDataURL(b);
      });
    } catch (_) { return ''; }
  }

  function cropClose() {
    if (cropUI) cropUI.classList.add('hidden');
    document.body.classList.remove('crop-open');
    cropSt = null;
  }

  function cropPaint() {
    if (!cropSt) return;
    const s = cropSt, el = cropUI.querySelector('.crop-sel');
    el.style.left = s.sel.x + 'px'; el.style.top = s.sel.y + 'px';
    el.style.width = s.sel.w + 'px'; el.style.height = s.sel.h + 'px';
    const f = s.nat.w / s.disp.w;
    cropUI.querySelector('.crop-size').textContent =
      Math.max(1, Math.round(s.sel.w * f)) + ' × ' + Math.max(1, Math.round(s.sel.h * f)) + ' px';
  }

  function cropClamp() {
    if (!cropSt) return;
    const d = cropSt.disp, s = cropSt.sel;
    s.w = Math.max(24, Math.min(d.w, s.w));
    s.h = Math.max(24, Math.min(d.h, s.h));
    s.x = Math.max(0, Math.min(d.w - s.w, s.x));
    s.y = Math.max(0, Math.min(d.h - s.h, s.y));
  }

  function cropRatioOf(key) {
    if (key === 'free') return 0;
    if (key === 'origin') return cropSt.nat.w / cropSt.nat.h || 0;
    const hit = CROP_RATIOS.find((x) => x.key === key);
    return hit ? hit.r : 0;
  }

  function cropApplyRatio(key) {
    if (!cropSt) return;
    cropSt.ratioKey = key;
    cropSt.ratio = cropRatioOf(key);
    cropUI.querySelectorAll('[data-ratio]').forEach((b) => b.classList.toggle('on', b.dataset.ratio === key));
    if (cropSt.ratio) {
      const c = { x: cropSt.sel.x + cropSt.sel.w / 2, y: cropSt.sel.y + cropSt.sel.h / 2 };
      let w = cropSt.sel.w, h = w / cropSt.ratio;
      if (h > cropSt.disp.h) { h = cropSt.disp.h; w = h * cropSt.ratio; }
      if (w > cropSt.disp.w) { w = cropSt.disp.w; h = w / cropSt.ratio; }
      cropSt.sel = { x: c.x - w / 2, y: c.y - h / 2, w, h };
      cropClamp();
    }
    cropPaint();
  }

  function cropReset() {
    if (!cropSt) return;
    const d = cropSt.disp;
    cropSt.sel = { x: d.w * 0.1, y: d.h * 0.1, w: d.w * 0.8, h: d.h * 0.8 };
    cropSt.ratio = 0; cropSt.ratioKey = 'free';
    cropUI.querySelectorAll('[data-ratio]').forEach((b) => b.classList.toggle('on', b.dataset.ratio === 'free'));
    cropPaint();
  }

  function cropDrag(e) {
    const t = cropSt.drag, o = t.orig, dir = t.dir;
    const dx = e.clientX - t.sx, dy = e.clientY - t.sy;
    let { x, y, w, h } = o;
    const min = 24;
    if (dir === 'move') {
      x = o.x + dx; y = o.y + dy;
    } else {
      if (dir.includes('w')) { x = o.x + dx; w = o.w - dx; }
      if (dir.includes('e')) { w = o.w + dx; }
      if (dir.includes('n')) { y = o.y + dy; h = o.h - dy; }
      if (dir.includes('s')) { h = o.h + dy; }
      if (w < min) { if (dir.includes('w')) x = o.x + o.w - min; w = min; }
      if (h < min) { if (dir.includes('n')) y = o.y + o.h - min; h = min; }
      if (cropSt.ratio) {
        if (dir.length === 2) {
          h = w / cropSt.ratio;
          if (dir.includes('n')) y = o.y + o.h - h;
        } else if (dir === 'e' || dir === 'w') {
          const cy = o.y + o.h / 2; h = w / cropSt.ratio; y = cy - h / 2;
        } else {
          const cx = o.x + o.w / 2; w = h * cropSt.ratio; x = cx - w / 2;
        }
      }
    }
    cropSt.sel = { x, y, w, h };
    cropClamp(); cropPaint();
  }

  function cropDone() {
    if (!cropSt) return;
    try {
      const s = cropSt, f = s.nat.w / s.disp.w;
      const sx = s.sel.x * f, sy = s.sel.y * f, sw = s.sel.w * f, sh = s.sel.h * f;
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(sw)); cv.height = Math.max(1, Math.round(sh));
      const ctx = cv.getContext('2d');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(s.img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
      const keepPng = /^data:image\/(png|webp)/i.test(s.src);
      const out = cv.toDataURL(keepPng ? 'image/png' : 'image/jpeg', 0.92);
      const target = s.target;
      target.src = out;
      if (s.mode === 'rich') onRichInput();
      cropClose();
      closeImgSizer();
      toast('图片已裁剪');
    } catch (err) {
      cropClose();
      toast('裁剪失败：' + (err && err.message ? err.message : '这张图不允许裁剪'));
    }
  }

  async function openImgCrop() {
    if (!imgEl) return;
    const src = imgEl.currentSrc || imgEl.src || imgEl.getAttribute('src') || '';
    if (!src) { toast('这张图还没有可用的地址'); return; }
    const ui = cropEnsureUI();
    cropClose();
    ui.classList.remove('hidden');
    document.body.classList.add('crop-open');
    const img = ui.querySelector('.crop-img');
    const usable = await cropFetchDataUrl(src);
    if (!usable && !/^(data|blob):/i.test(src)) {
      cropClose();
      toast('这张图来自外部站点，无法裁剪（可先下载到本地再插入）');
      return;
    }
    const finalSrc = usable || src;
    await new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; img.src = finalSrc; });
    if (!img.naturalWidth) { cropClose(); toast('图片加载失败，无法裁剪'); return; }
    const dw = img.clientWidth || img.naturalWidth, dh = img.clientHeight || img.naturalHeight;
    cropSt = {
      target: imgEl, mode: imgMode, src: finalSrc, img,
      nat: { w: img.naturalWidth, h: img.naturalHeight },
      disp: { w: dw, h: dh }, sel: { x: dw * 0.1, y: dh * 0.1, w: dw * 0.8, h: dh * 0.8 },
      ratio: 0, ratioKey: 'free', drag: null,
    };
    ui.querySelectorAll('[data-ratio]').forEach((b) => b.classList.toggle('on', b.dataset.ratio === 'free'));
    cropPaint();
  }

  function bindImgResize(container, mode) {
    if (!container) return;
    container.addEventListener('click', (e) => {
      /* 阅读态点图是「看大图」，尺寸条是写操作（改 width 百分比）：
         这里直接放行，交给下面那条阅读态监听去开预览层。
         不这么分，一张图会同时弹出尺寸条和预览层，尺寸条被压在预览层下面
         只露半截（用户 2026-11-22 报的问题）。 */
      if (noteMode === 'read') return;
      const img = e.target.closest ? e.target.closest('img') : null;
      if (!img || !container.contains(img)) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = mode === 'md'
        ? Array.prototype.indexOf.call(container.querySelectorAll('img'), img)
        : parseInt(img.dataset.imgIdx || '0', 10);
      openImgSizer(img, mode, idx);
    });
  }

  /* 点空白处收起尺寸条：imgSizer 是模块内状态，不能让 app.js 直接摸。
     2026-11-28 修：拆分时 app.js 的解构里没有 imgSizer，那段监听每次点击
     都抛 ReferenceError，顺带让「点别处关闭」彻底失效。 */
  function hideImgSizerOnOutside(e) {
    if (!imgSizer || imgSizer.classList.contains('hidden')) return;
    if (imgSizer.contains(e.target)) return;
    if (e.target.closest && e.target.closest('img')) return;
    closeImgSizer();
  }

  return { renderMarkdown, decorate, syncCopyButtons, scheduleCodeHighlight, ensureImgSizer, readImgPct, liveImgWidth, applyImgWidth, openImgSizer, closeImgSizer, hideImgSizerOnOutside, cropEnsureUI, cropFetchDataUrl, cropClose, cropPaint, cropClamp, cropRatioOf, cropApplyRatio, cropReset, cropDrag, cropDone, openImgCrop, bindImgResize };
};
