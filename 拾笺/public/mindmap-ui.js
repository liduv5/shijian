/* ============================================================
   拾笺 · 思维导图阅读视图（两端共用，纯只读）
   ------------------------------------------------------------
   这个文件在桌面端和云端各存一份，内容必须逐字相同：
     · 同步：拾笺/scripts/sync-shared.js --write 一键复制
     · 守卫：两端回归测试用 md5 比对，漂移会直接报错

   职责边界（2026-12-19 起笔记内容统一为一份，导图降为只读视图）：
     · 只负责「导图画布 + 横屏旋转 + 导出」；不提供任何画布编辑能力
       （无工具条、无拖拽手柄、无节点改字、无导入、无间距调节）；
     · 不改笔记内容：笔记数据、保存、脏标记全部在 app.js；
     · 离线库 simple-mind-map 打包在 /vendor/sj-mindmap.js（约 590KB），
       只有真正打开脑图时才按需注入，不拖慢普通笔记启动。

   打开 / 关闭由 app.js 在 openNote / toggleMindmapRead / saveNow 里调用：
     SJMindMap.open(note, { toast }) / close() / reload(note, opts)
     SJMindMap.flush() / exportXMind() / exportMarkdown()
   ============================================================ */
(function () {
  'use strict';
  const Core = window.SJMindMapCore;
  if (!Core) return;

  const VENDOR_JS = '/vendor/sj-mindmap.js';
  const VENDOR_CSS = '/vendor/sj-mindmap.css';
  /* 分支颜色：冷蓝主色 + 与拾笺分类淡色同调的几种点缀 */
  const PALETTE = ['#3d7fc4', '#e07a5f', '#3fa66b', '#9a7bd1', '#d9a02b', '#3aa6b9', '#d16a9a'];
  /* 分支间距：只读视图固定用标准值 40（旧版本机可调偏好不再生效） */
  const GAP_DEF = 40;

  let loading = null;
  let mm = null;
  let pane = null;
  let stage = null;
  let curNote = null;
  let hostOpts = {};
  let ro = null;
  let resizeRaf = 0;
  let openToken = 0;
  let landscape = false;

  const ICON = {
    rotate: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 9a8 8 0 0 1 13.7-4.6"/><path d="M18 3v3h-3"/><path d="M20 15a8 8 0 0 1-13.7 4.6"/><path d="M6 21v-3h3"/></svg>',
  };

  function scSuffix() {
    let sc = '';
    try { sc = new URLSearchParams(location.search).get('sharecode') || ''; } catch (_) {}
    try { sc = sc || localStorage.getItem('sj_sharecode') || ''; } catch (_) {}
    return sc ? '?sharecode=' + encodeURIComponent(sc) : '';
  }

  function toast(msg) {
    if (!msg) return;
    if (typeof hostOpts.toast === 'function') { hostOpts.toast(msg); return; }
    if (typeof window.toast === 'function') { window.toast(msg); return; }
    try { console.log('[mindmap]', msg); } catch (_) {}
  }

  /* ---------------- 离线库按需注入 ---------------- */
  function ensureAssets() {
    if (window.SJMindMapKit && window.SJMindMapKit.MindMap) return Promise.resolve(window.SJMindMapKit);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const q = scSuffix();
      if (!document.getElementById('sjMindmapCss')) {
        const link = document.createElement('link');
        link.id = 'sjMindmapCss';
        link.rel = 'stylesheet';
        link.href = VENDOR_CSS + q;
        document.head.appendChild(link);
      }
      const s = document.createElement('script');
      s.src = VENDOR_JS + q;
      s.async = true;
      s.onload = () => {
        if (window.SJMindMapKit && window.SJMindMapKit.MindMap) resolve(window.SJMindMapKit);
        else { loading = null; reject(new Error('脑图组件不可用')); }
      };
      s.onerror = () => {
        loading = null;
        reject(new Error(navigator.onLine === false
          ? '离线且还没缓存脑图组件，联网后再打开一次脑图即可'
          : '脑图组件加载失败，请检查网络后重试'));
      };
      document.head.appendChild(s);
    });
    return loading;
  }

  /* 手机导图临时横屏：鸿蒙壳走 SJShell 桥接，普通浏览器尝试 screen.orientation。
      只作用于导图，退出导图时 restoreOrientation() 复位竖屏。 */
  function setOrientation(mode, onFail) {
    if (window.SJShell && typeof window.SJShell.setOrientation === 'function') {
      window.SJShell.setOrientation(mode);
      return;
    }
    const so = window.screen && window.screen.orientation;
    if (so && typeof so.lock === 'function') {
      try { Promise.resolve(so.lock(mode)).catch(() => { if (onFail) onFail(); }); return; } catch (_) {}
    }
    if (onFail) onFail();
  }
  function syncRotateButton() {
    const rb = pane && pane.querySelector('#mmRotateBtn');
    if (!rb) return;
    const next = landscape ? '切回竖屏' : '切到横屏';
    rb.setAttribute('aria-label', next);
    rb.setAttribute('title', next);
    rb.setAttribute('aria-pressed', landscape ? 'true' : 'false');
    /* 横屏标志给 app.js / CSS 用：横屏阅读导图时隐藏形态条，把高度让给画布 */
    document.body.classList.toggle('sj-mm-landscape', !!landscape);
  }
  /* 进入导图默认横屏：桌面宽窗不触发，手机壳 / 窄屏才调用。
     已打开同一篇时（切阅读/编辑态）不重设，保留用户上一次的方向。 */
  function enterLandscape() {
    const narrow = !!(window.matchMedia && window.matchMedia('(max-width: 980px)').matches);
    if (!window.SJShell && !narrow) return;
    landscape = true;
    setOrientation('landscape');
    syncRotateButton();
  }
  function toggleRotate() {
    const want = landscape ? 'portrait' : 'landscape';
    setOrientation(want, () => { toast('当前环境不支持自动旋转，请手动旋转设备'); });
    landscape = want === 'landscape';
    syncRotateButton();
  }
  function restoreOrientation() {
    if (!landscape) return;
    setOrientation('portrait');
    landscape = false;
    syncRotateButton();
  }

  /* ---------------- 画布 DOM（首次打开时建一次；只留画布 + 横屏按钮） ---------------- */
  function buildPane() {
    if (pane) return pane;
    const hostEl = document.getElementById('editorBody')
      || document.querySelector('.editor-body')
      || document.body;
    pane = document.createElement('div');
    pane.id = 'mmPane';
    pane.className = 'mm-pane';
    pane.innerHTML = ''
      + '<button type="button" class="mm-rotate-btn" id="mmRotateBtn" aria-label="切回竖屏" title="切回竖屏" aria-pressed="true">' + ICON.rotate + '</button>'
      + '<div class="mm-stage" id="mmStage"><div class="mm-loading">正在加载脑图…</div></div>';
    hostEl.appendChild(pane);
    stage = pane.querySelector('#mmStage');
    const rb = pane.querySelector('#mmRotateBtn');
    if (rb) rb.addEventListener('click', toggleRotate);
    return pane;
  }

  /* 只读视图没有数据写回：flush 保留空壳，供 app.js 保存前统一调用 */
  function flush() {}

  /* ---------------- 画布主题（贴合拾笺浅/深色） ---------------- */
  function themeConfig() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      backgroundColor: 'transparent',
      lineColor: dark ? '#5f7890' : '#8aa2b8',
      lineWidth: 1.6,
      lineStyle: 'curve',
      paddingX: 12,
      paddingY: 6,
      root: {
        fillColor: '#3d7fc4', color: '#ffffff', fontSize: 17, fontWeight: 'bold',
        borderRadius: 8, borderWidth: 0, borderColor: 'transparent',
      },
      second: {
        fillColor: dark ? '#263442' : '#ffffff',
        color: dark ? '#dce7f2' : '#2a3b4a',
        borderColor: dark ? '#3d5468' : '#cfdae5',
        borderWidth: 1, borderRadius: 8, fontSize: 15,
        marginY: GAP_DEF,
      },
      node: {
        fillColor: 'transparent',
        color: dark ? '#c7d4e0' : '#3c4a57',
        fontSize: 14,
        marginY: 0,
      },
    };
  }

  function waitLayout() {
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (done) return; done = true; resolve(); };
      let tries = 30;
      const check = () => {
        if (!stage || (stage.clientWidth > 0 && stage.clientHeight > 0) || tries <= 0) return fin();
        tries--;
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
      setTimeout(fin, 320);
    });
  }

  function mount(kit, tree) {
    if (mm) { try { mm.destroy(); } catch (_) {} mm = null; }
    if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
    if (!stage) return;
    stage.innerHTML = '';
    mm = new kit.MindMap({
      el: stage,
      data: tree,
      layout: 'logicalStructure',
      theme: 'default',
      themeConfig: themeConfig(),
      rainbowLinesConfig: { open: true, colorsList: PALETTE },
      fit: true,
      readonly: true,
      selectTextOnEnterEditText: false,
      textAutoWrapWidth: 360,
      addHistoryTime: 120,
      errorHandler: (code, err) => { try { console.warn('[mindmap]', code, err); } catch (_) {} },
    });
    if (window.ResizeObserver) {
      ro = new ResizeObserver(() => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          if (mm && stage && stage.clientWidth > 0 && stage.clientHeight > 0) {
            try { mm.resize(); } catch (_) {}
          }
        });
      });
      ro.observe(stage);
    }
  }

  /* 打开脑图时顶栏标题要直接可见：普通笔记阅读态靠正文大标题滚过顶栏才淡入，
     脑图没有大标题（.sj-read-hero 隐藏），把上一条笔记留在标题上的内联透明度清掉。 */
  function clearTitleDim() {
    const ti = document.getElementById('titleInput');
    if (ti) ti.style.opacity = '';
    document.body.classList.remove('sj-head-solid');
  }

  /* ---------------- 打开 / 关闭 ---------------- */
  function open(note, opts) {
    if (!note) return Promise.resolve();
    hostOpts = opts || hostOpts || {};
    if (curNote === note && mm) {
      document.body.classList.add('sj-mm-note');
      clearTitleDim();
      if (pane) pane.classList.remove('hidden');
      return Promise.resolve();
    }
    close();
    curNote = note;
    const my = ++openToken;
    document.body.classList.add('sj-mm-note');
    clearTitleDim();
    const el = buildPane();
    el.classList.remove('hidden');
    enterLandscape();
    if (stage) stage.innerHTML = '<div class="mm-loading">正在加载脑图…</div>';
    const content = Core.mmContentOf ? Core.mmContentOf(String(note.content || '')) : String(note.content || '');
    const parsed = Core.parseContent(content);
    const tree = parsed ? parsed.tree : Core.blankTree('中心主题');
    return ensureAssets()
      .then((kit) => waitLayout().then(() => {
        if (my !== openToken || curNote !== note) return;
        mount(kit, tree);
      }))
      .catch((e) => {
        if (my !== openToken || curNote !== note) return;
        if (stage) stage.innerHTML = '<div class="mm-error">' + Core.escapeHtml(e && e.message || String(e)) + '</div>';
        toast('脑图加载失败：' + (e && e.message || e));
      });
  }

  function close() {
    restoreOrientation();
    openToken++;
    if (resizeRaf) { try { cancelAnimationFrame(resizeRaf); } catch (_) {} resizeRaf = 0; }
    if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
    if (mm) { try { mm.destroy(); } catch (_) {} mm = null; }
    curNote = null;
    document.body.classList.remove('sj-mm-note');
    if (pane) {
      pane.classList.add('hidden');
      if (stage) stage.innerHTML = '';
    }
  }

  function reload(note, opts) {
    close();
    return open(note, opts);
  }

  /* ---------------- 导出（阅读产物） ---------------- */
  function safeName(name, ext) {
    const base = (String(name || '').trim() || '思维导图').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
    return base + '.' + ext;
  }

  async function saveBlobFile(blob, filename) {
    if (typeof window.SJSaveBlobFile === 'function') {
      try { return await window.SJSaveBlobFile(blob, filename); } catch (_) {}
    }
    const NE = window.NoteExport;
    if (NE && typeof NE.saveBlob === 'function') {
      try { return await NE.saveBlob(blob, filename); } catch (_) {}
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(url); a.remove(); } catch (_) {} }, 6000);
    return 'ok';
  }

  async function exportXMind() {
    if (!mm || !curNote) return;
    try {
      const kit = await ensureAssets();
      const base = safeName(curNote.title, 'xmind').replace(/\.xmind$/i, '');
      const data = mm.getData();
      const blob = await kit.xmind.transformToXmind(data, base);
      const r = await saveBlobFile(blob, base + '.xmind');
      if (r === 'canceled' || r === 'cancel') return;
      toast('已导出 XMind 文件');
    } catch (e) {
      toast('导出失败：' + (e && e.message || e));
    }
  }

  async function exportMarkdown() {
    if (!mm || !curNote) return;
    try {
      const tree = Core.normalizeTree(mm.getData());
      const md = Core.treeToMarkdown(tree);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const r = await saveBlobFile(blob, safeName(curNote.title, 'md'));
      if (r === 'canceled' || r === 'cancel') return;
      toast('已导出 Markdown 大纲');
    } catch (e) {
      toast('导出失败：' + (e && e.message || e));
    }
  }

  window.SJMindMap = {
    isNote: function (note) { return Core.isMindmapNote(note); },
    open,
    close,
    reload,
    flush,
    exportXMind,
    exportMarkdown,
    get active() { return !!mm; },
  };
})();
