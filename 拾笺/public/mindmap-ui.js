/* ============================================================
   拾笺 · 思维导图编辑器（两端共用）
   ------------------------------------------------------------
   这个文件在桌面端和云端各存一份，内容必须逐字相同：
     · 同步：拾笺/scripts/sync-shared.js --write 一键复制
     · 守卫：两端回归测试用 md5 比对，漂移会直接报错

   职责边界：
     · 只负责「脑图画布 + 工具条 + 导入导出」这一块界面；
     · 笔记数据怎么存、怎么标脏、怎么保存全部还给 app.js —— 这里
       只通过 opts.onChange(content, tree, note) 回调把最新正文交回去；
     · 离线库 simple-mind-map 打包在 /vendor/sj-mindmap.js（约 590KB），
       只有真正打开或创建脑图时才按需注入，不拖慢普通笔记启动。

   打开 / 关闭由 app.js 在 openNote / closeEditor / saveNow 里调用：
     SJMindMap.open(note, { onChange, toast })
     SJMindMap.close() / flush() / readFile(file) / reload(note, opts)
   ============================================================ */
(function () {
  'use strict';
  const Core = window.SJMindMapCore;
  if (!Core) return;

  const VENDOR_JS = '/vendor/sj-mindmap.js';
  const VENDOR_CSS = '/vendor/sj-mindmap.css';
  /* 分支颜色：冷蓝主色 + 与拾笺分类淡色同调的几种点缀 */
  const PALETTE = ['#3d7fc4', '#e07a5f', '#3fa66b', '#9a7bd1', '#d9a02b', '#3aa6b9', '#d16a9a'];
  /* 分支间距（second.marginY）：本机显示偏好，存 localStorage，不写进笔记数据 */
  const GAP_KEY = 'sj_mm_gap_v1';
  const GAP_DEF = 40;
  const GAP_MIN = 16;
  const GAP_MAX = 96;

  let loading = null;
  let mm = null;
  let pane = null;
  let stage = null;
  let fileInput = null;
  let curNote = null;
  let hostOpts = {};
  let dirty = false;
  let flushTimer = 0;
  let lastContent = '';
  let ro = null;
  let resizeRaf = 0;
  let openToken = 0;
  let btnUndo = null;
  let btnRedo = null;
  let gapPop = null;
  let gapRange = null;
  let gapVal = null;
  let gapTimer = 0;

  const ICON = {
    child: '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="9" width="7" height="6" rx="1.5"/><path d="M10 12h4M14 12l3 5M14 12l3-5"/><rect x="17" y="4" width="4" height="4" rx="1"/><rect x="17" y="16" width="4" height="4" rx="1"/></svg>',
    sibling: '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="9" width="7" height="6" rx="1.5"/><path d="M10 12h11M17 8v8"/></svg>',
    text: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 20h4L18.5 9.5l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>',
    del: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
    undo: '<svg viewBox="0 0 24 24" class="ico"><path d="M9 7L4 12l5 5"/><path d="M4 12h9a5 5 0 0 1 0 10h-2"/></svg>',
    redo: '<svg viewBox="0 0 24 24" class="ico"><path d="M15 7l5 5-5 5"/><path d="M20 12h-9a5 5 0 0 0 0 10h2"/></svg>',
    fit: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><circle cx="12" cy="12" r="2.2"/></svg>',
    gap: '<svg viewBox="0 0 24 24" class="ico"><rect x="4" y="3" width="16" height="4" rx="1"/><rect x="4" y="17" width="16" height="4" rx="1"/><path d="M12 9v6M9.6 11.4 12 9l2.4 2.4M9.6 14.6 12 17l2.4-2.4"/></svg>',
    imp: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3v10M8.5 9.5 12 13l3.5-3.5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    xmind: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 13V3M8.5 6.5 12 3l3.5 3.5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    md: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12v5M9 12l2 2.2L13 12v5"/></svg>',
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

  /* ---------------- 画布 DOM（首次打开时建一次） ---------------- */
  function buildPane() {
    if (pane) return pane;
    const hostEl = document.getElementById('editorBody')
      || document.querySelector('.editor-body')
      || document.body;
    pane = document.createElement('div');
    pane.id = 'mmPane';
    pane.className = 'mm-pane';
    pane.innerHTML = ''
      + '<div class="mm-bar" role="toolbar" aria-label="思维导图工具">'
      + '<button type="button" class="mm-btn mm-primary" data-mm="child" aria-label="添加子节点">' + ICON.child + '<span>子节点</span></button>'
      + '<button type="button" class="mm-btn mm-primary" data-mm="sibling" aria-label="添加同级节点">' + ICON.sibling + '<span>同级</span></button>'
      + '<button type="button" class="mm-btn" data-mm="text" aria-label="编辑节点文字">' + ICON.text + '<span>改字</span></button>'
      + '<button type="button" class="mm-btn" data-mm="del" aria-label="删除节点">' + ICON.del + '<span>删除</span></button>'
      + '<span class="mm-bar-sep" aria-hidden="true"></span>'
      + '<button type="button" class="mm-btn mm-ico" data-mm="undo" aria-label="撤销" disabled>' + ICON.undo + '</button>'
      + '<button type="button" class="mm-btn mm-ico" data-mm="redo" aria-label="重做" disabled>' + ICON.redo + '</button>'
      + '<button type="button" class="mm-btn mm-ico" data-mm="fit" aria-label="适应画布">' + ICON.fit + '</button>'
      + '<button type="button" class="mm-btn" data-mm="gap" aria-label="调整分支间距" aria-expanded="false">' + ICON.gap + '<span>间距</span></button>'
      + '<span class="mm-bar-sep" aria-hidden="true"></span>'
      + '<button type="button" class="mm-btn" data-mm="import" aria-label="导入 XMind 或 Markdown 大纲">' + ICON.imp + '<span>导入</span></button>'
      + '<button type="button" class="mm-btn" data-mm="xmind" aria-label="导出 XMind">' + ICON.xmind + '<span>XMind</span></button>'
      + '<button type="button" class="mm-btn" data-mm="md" aria-label="导出 Markdown 大纲">' + ICON.md + '<span>Markdown</span></button>'
      + '</div>'
      + '<div class="mm-gap-pop hidden" id="mmGapPop" role="dialog" aria-label="分支间距">'
      + '<div class="mm-gap-head"><span>分支间距</span><span class="mm-gap-val" id="mmGapVal">40</span></div>'
      + '<input type="range" class="mm-gap-range" id="mmGapRange" min="16" max="96" step="4" value="40" aria-label="分支间距数值">'
      + '<div class="mm-gap-presets">'
      + '<button type="button" data-gap="24">紧凑</button>'
      + '<button type="button" data-gap="40">标准</button>'
      + '<button type="button" data-gap="72">宽松</button>'
      + '</div></div>'
      + '<div class="mm-stage" id="mmStage"><div class="mm-loading">正在加载脑图…</div></div>'
      + '<div class="mm-tip">双击节点改字 · 拖动空白平移 · 双指或 Ctrl+滚轮缩放 · 点空白再点节点可选中</div>'
      + '<input type="file" class="mm-file" accept=".xmind,.md,.markdown,text/markdown" hidden>';
    hostEl.appendChild(pane);
    stage = pane.querySelector('#mmStage');
    fileInput = pane.querySelector('.mm-file');
    btnUndo = pane.querySelector('[data-mm="undo"]');
    btnRedo = pane.querySelector('[data-mm="redo"]');
    gapPop = pane.querySelector('#mmGapPop');
    gapRange = pane.querySelector('#mmGapRange');
    gapVal = pane.querySelector('#mmGapVal');
    pane.addEventListener('click', onBarClick);
    fileInput.addEventListener('change', onPickFile);
    if (gapRange) {
      gapRange.addEventListener('input', () => {
        const v = clampGap(gapRange.value);
        if (gapVal) gapVal.textContent = String(v);
        if (gapTimer) clearTimeout(gapTimer);
        gapTimer = setTimeout(() => { gapTimer = 0; applyGap(v, false); }, 90);
      });
      gapRange.addEventListener('change', () => applyGap(gapRange.value, true));
    }
    if (gapPop) gapPop.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-gap]') : null;
      if (!b) return;
      applyGap(Number(b.dataset.gap), true);
    });
    /* 点画布/空白处收起间距浮层；点「间距」按钮本身交给工具条逻辑切换 */
    document.addEventListener('pointerdown', (e) => {
      if (!gapPop || gapPop.classList.contains('hidden')) return;
      if (gapPop.contains(e.target)) return;
      const btn = pane && pane.querySelector('[data-mm="gap"]');
      if (btn && btn.contains(e.target)) return;
      toggleGapPop(false);
    });
    const v0 = readGap();
    if (gapRange) gapRange.value = String(v0);
    if (gapVal) gapVal.textContent = String(v0);
    return pane;
  }

  function onBarClick(e) {
    const b = e.target && e.target.closest ? e.target.closest('[data-mm]') : null;
    if (!b || b.disabled) return;
    const act = b.dataset.mm;
    if (act === 'import') { if (fileInput) fileInput.click(); return; }
    if (act === 'gap') { toggleGapPop(); return; }
    if (!mm) return;
    try {
      if (act === 'child') {
        ensureActive();
        mm.execCommand('INSERT_CHILD_NODE');
      } else if (act === 'sibling') {
        ensureActive();
        mm.execCommand('INSERT_NODE');
      } else if (act === 'text') {
        editActiveText();
      } else if (act === 'del') {
        ensureActive();
        mm.execCommand('REMOVE_NODE');
      } else if (act === 'undo') {
        mm.execCommand('BACK');
      } else if (act === 'redo') {
        mm.execCommand('FORWARD');
      } else if (act === 'fit') {
        mm.view.fit();
      } else if (act === 'xmind') {
        void exportXMind();
      } else if (act === 'md') {
        void exportMarkdown();
      }
    } catch (err) {
      toast('操作失败：' + (err && err.message || err));
    }
  }

  function ensureActive() {
    if (!mm) return null;
    const list = (mm.renderer && mm.renderer.activeNodeList) || [];
    if (list.length) return list[0];
    const root = mm.renderer && mm.renderer.root;
    if (!root) return null;
    try { if (typeof root.active === 'function') root.active(); } catch (_) {}
    return root;
  }

  function editActiveText() {
    if (!mm) return;
    const node = ensureActive();
    if (!node) return;
    try { mm.renderer.textEdit.show({ node }); } catch (_) {}
  }

  /* ---------------- 数据保存回调（去抖 + 关窗必 flush） ---------------- */
  function flush() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (!mm || !curNote || !dirty) return;
    let tree;
    try { tree = Core.normalizeTree(mm.getData()); } catch (_) { return; }
    const content = Core.buildContent(tree);
    if (content === lastContent) { dirty = false; return; }
    lastContent = content;
    dirty = false;
    const note = curNote;
    if (typeof hostOpts.onChange === 'function') hostOpts.onChange(content, tree, note);
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flush, 260);
  }

  /* ---------------- 分支间距（视图偏好，存本机） ---------------- */
  function clampGap(v) {
    const n = Math.round(Number(v));
    if (!isFinite(n)) return GAP_DEF;
    return Math.max(GAP_MIN, Math.min(GAP_MAX, n));
  }
  function readGap() {
    try {
      const raw = localStorage.getItem(GAP_KEY);
      return raw == null || raw === '' ? GAP_DEF : clampGap(raw);
    } catch (_) { return GAP_DEF; }
  }
  /* 深层节点跟着微调：标准 40 时保持原来的 0，拉宽才一起呼吸，收紧时不小于 0 */
  function nodeGapOf(v) {
    return Math.max(0, Math.round((v - GAP_DEF) * 0.35));
  }
  function applyGapToMm(v) {
    if (!mm) return;
    try {
      const cur = typeof mm.getThemeConfig === 'function' ? mm.getThemeConfig() : themeConfig();
      const next = Object.assign({}, cur, {
        second: Object.assign({}, cur.second, { marginY: v }),
        node: Object.assign({}, cur.node, { marginY: nodeGapOf(v) }),
      });
      mm.setThemeConfig(next);
    } catch (_) {}
  }
  function applyGap(raw, fit) {
    const v = clampGap(raw);
    if (gapTimer) { clearTimeout(gapTimer); gapTimer = 0; }
    if (gapRange) gapRange.value = String(v);
    if (gapVal) gapVal.textContent = String(v);
    try { localStorage.setItem(GAP_KEY, String(v)); } catch (_) {}
    applyGapToMm(v);
    if (fit !== false) setTimeout(() => { if (mm) { try { mm.view.fit(); } catch (_) {} } }, 120);
  }
  function toggleGapPop(force) {
    if (!gapPop) return;
    const show = force === undefined ? gapPop.classList.contains('hidden') : !!force;
    gapPop.classList.toggle('hidden', !show);
    const btn = pane && pane.querySelector('[data-mm="gap"]');
    if (btn) btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) {
      const v = readGap();
      if (gapRange) gapRange.value = String(v);
      if (gapVal) gapVal.textContent = String(v);
    }
  }

  function updateUndoState(idx, len) {
    const canUndo = idx > 0;
    const canRedo = len > 0 && idx < len - 1;
    if (btnUndo) btnUndo.disabled = !canUndo;
    if (btnRedo) btnRedo.disabled = !canRedo;
  }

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
        marginY: readGap(),
      },
      node: {
        fillColor: 'transparent',
        color: dark ? '#c7d4e0' : '#3c4a57',
        fontSize: 14,
        marginY: nodeGapOf(readGap()),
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
      selectTextOnEnterEditText: true,
      textAutoWrapWidth: 360,
      defaultInsertSecondLevelNodeText: '分支主题',
      defaultInsertBelowSecondLevelNodeText: '子主题',
      addHistoryTime: 120,
      errorHandler: (code, err) => { try { console.warn('[mindmap]', code, err); } catch (_) {} },
    });
    mm.on('data_change', () => {
      if (!mm) return;
      dirty = true;
      scheduleFlush();
    });
    mm.on('back_forward', updateUndoState);
    updateUndoState(0, 1);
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

  /* ---------------- 打开 / 关闭 ---------------- */
  function open(note, opts) {
    if (!note) return Promise.resolve();
    hostOpts = opts || hostOpts || {};
    if (curNote === note && mm) {
      document.body.classList.add('sj-mm-note');
      if (pane) pane.classList.remove('hidden');
      toggleGapPop(false);
      return Promise.resolve();
    }
    close();
    curNote = note;
    lastContent = String(note.content || '');
    dirty = false;
    const my = ++openToken;
    document.body.classList.add('sj-mm-note');
    const el = buildPane();
    el.classList.remove('hidden');
    toggleGapPop(false);
    if (stage) stage.innerHTML = '<div class="mm-loading">正在加载脑图…</div>';
    const parsed = Core.parseContent(note.content);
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
    flush();
    openToken++;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (resizeRaf) { try { cancelAnimationFrame(resizeRaf); } catch (_) {} resizeRaf = 0; }
    if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
    if (mm) { try { mm.destroy(); } catch (_) {} mm = null; }
    curNote = null;
    dirty = false;
    document.body.classList.remove('sj-mm-note');
    toggleGapPop(false);
    if (pane) {
      pane.classList.add('hidden');
      if (stage) stage.innerHTML = '';
    }
  }

  function reload(note, opts) {
    close();
    return open(note, opts);
  }

  /* ---------------- 导入导出 ---------------- */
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

  async function readFile(file) {
    if (!file) throw new Error('没有选择文件');
    const name = String(file.name || '');
    const kit = await ensureAssets();
    if (/\.xmind$/i.test(name)) {
      const raw = await kit.xmind.parseXmindFile(file);
      return { tree: Core.normalizeTree(raw), title: '' };
    }
    if (!/\.(md|markdown|txt)$/i.test(name)) throw new Error('只支持 .xmind 或 .md 大纲文件');
    const text = await file.text();
    if (!String(text || '').trim()) throw new Error('文件是空的');
    const tree = Core.mdToTree(text);
    return { tree, title: Core.titleFromMarkdown(text) || name.replace(/\.(md|markdown|txt)$/i, '') };
  }

  function replaceTree(tree) {
    if (!mm) return;
    const t = Core.normalizeTree(tree);
    try { mm.setData(t); } catch (_) {}
    setTimeout(() => { if (mm) { try { mm.view.fit(); } catch (_) {} } }, 80);
    dirty = true;
    flush();
  }

  async function onPickFile(e) {
    const file = e && e.target && e.target.files && e.target.files[0];
    if (e && e.target) e.target.value = '';
    if (!file) return;
    if (!mm) { toast('请先打开一篇脑图笔记'); return; }
    if (file.size > 60 * 1024 * 1024) { toast('文件超过 60MB，无法导入'); return; }
    try {
      toast('正在解析脑图文件…');
      const parsed = await readFile(file);
      if (!mm) return;
      replaceTree(parsed.tree);
      toast('已导入「' + file.name + '」');
    } catch (err) {
      toast('导入失败：' + (err && err.message || err));
    }
  }

  async function exportXMind() {
    if (!mm || !curNote) return;
    flush();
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
    flush();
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

  function importIntoCurrent(file) {
    if (!stage) return Promise.reject(new Error('脑图画布未打开'));
    return readFile(file).then((parsed) => {
      replaceTree(parsed.tree);
      return parsed;
    });
  }

  window.SJMindMap = {
    isNote: function (note) { return Core.isMindmapNote(note); },
    open,
    close,
    reload,
    flush,
    readFile,
    importIntoCurrent,
    exportXMind,
    exportMarkdown,
    get active() { return !!mm; },
  };
})();
