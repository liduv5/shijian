/* ============================================================
   拾笺 · 思维导图画布（两端共用）
   ------------------------------------------------------------
   这个文件在桌面端和云端各存一份，内容必须逐字相同：
     · 同步：拾笺/scripts/sync-shared.ps1 或手工复制
     · 守卫：两端回归测试用 md5 比对，漂移会直接报错

   两种用途（2026-12-21 起重新带回导图编辑）：
     · 独立导图笔记（formOf.text===false）：可编辑画布，工具条出现，
       改动经 opts.onChange(content, tree, note) 写回正文（sj-mm-note 标记块）；
     · 文字笔记的「导图模式阅读」：opts.editable 缺省为 false，只读画布，
       onChange 丢弃，正文一个字节都不改。存量双形态同样只读兼容。
   节点间距 / 文本框宽度（与 2026-12-16 版一致）：
     · 工具条「间距」浮层统一调所有间距（本机偏好 sj_mm_gap_v1，不写进笔记）；
     · 画布上拖节点右侧竖条改该节点文本框宽度（customTextWidth）；
     · 拖节点间圆点单独固定某组兄弟间距（gapBefore），双击复位；
     · 手动宽度 / 绝对间距随树一起存进笔记。
   离线库 simple-mind-map 打包在 /vendor/sj-mindmap.js（约 590KB），
   只有真正打开脑图时才按需注入，不拖慢普通笔记启动。

   打开 / 关闭由 app.js 在 openNote / closeEditor / saveNow 里调用：
     SJMindMap.open(note, { editable, onChange, toast })
     SJMindMap.close() / flush() / reload(note, opts)
     SJMindMap.setEditing(on) / readFile(file) / importIntoCurrent(file)
     SJMindMap.exportXMind() / exportMarkdown()
   ============================================================ */
/* ============================================================
   拾笺 · 思维导图画布（两端共用）
   ------------------------------------------------------------
   这个文件在桌面端和云端各存一份，内容必须逐字相同：
     · 同步：拾笺/scripts/sync-shared.ps1 或手工复制
     · 守卫：两端回归测试用 md5 比对，漂移会直接报错

   两种用途（2026-12-21 起重新带回导图编辑）：
     · 独立导图笔记（formOf.text===false）：可编辑画布，工具条出现，
       改动经 opts.onChange(content, tree, note) 写回正文（sj-mm-note 标记块）；
     · 文字笔记的「导图模式阅读」：opts.editable 缺省为 false，只读画布，
       onChange 丢弃，正文一个字节都不改。存量双形态同样只读兼容。
   节点间距固定 GAP_DEF=40，不恢复旧版拖拽手柄 / 间距浮层。
   离线库 simple-mind-map 打包在 /vendor/sj-mindmap.js（约 590KB），
   只有真正打开脑图时才按需注入，不拖慢普通笔记启动。

   打开 / 关闭由 app.js 在 openNote / closeEditor / saveNow 里调用：
     SJMindMap.open(note, { editable, onChange, toast })
     SJMindMap.close() / flush() / reload(note, opts)
     SJMindMap.setEditing(on) / readFile(file) / importIntoCurrent(file)
     SJMindMap.exportXMind() / exportMarkdown()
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
  /* 节点自定义宽度（拖右侧竖条）与单组间距（拖节点间圆点，绝对像素）的范围 */
  const WIDTH_MIN = 64;
  const WIDTH_MAX = 720;
  const GAP_TOTAL_MIN = 8;
  const GAP_TOTAL_MAX = 640;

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
  let landscape = false;
  let editing = false;
  let btnUndo = null;
  let btnRedo = null;
  let gapPop = null;
  let gapRange = null;
  let gapVal = null;
  let gapTimer = 0;
  let gapReset = null;
  let overlay = null;
  let resizeHandle = null;
  let gapLayer = null;
  let drag = null;
  let dragRaf = 0;
  let syncRaf = 0;
  let resetBtn = null;
  let fitBase = null;
  let fitBaseTimer = 0;

  const ICON = {
    child: '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="9" width="7" height="6" rx="1.5"/><path d="M10 12h4M14 12l3 5M14 12l3-5"/><rect x="17" y="4" width="4" height="4" rx="1"/><rect x="17" y="16" width="4" height="4" rx="1"/></svg>',
    sibling: '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="9" width="7" height="6" rx="1.5"/><path d="M10 12h11M17 8v8"/></svg>',
    text: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 20h4L18.5 9.5l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>',
    del: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
    undo: '<svg viewBox="0 0 24 24" class="ico"><path d="M9 7L4 12l5 5"/><path d="M4 12h9a5 5 0 0 1 0 10h-2"/></svg>',
    redo: '<svg viewBox="0 0 24 24" class="ico"><path d="M15 7l5 5-5 5"/><path d="M20 12h-9a5 5 0 0 0 0 10h2"/></svg>',
    fit: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><circle cx="12" cy="12" r="2.2"/></svg>',
    gap: '<svg viewBox="0 0 24 24" class="ico"><rect x="4" y="3" width="16" height="4" rx="1"/><rect x="4" y="17" width="16" height="4" rx="1"/><path d="M12 9v6M9.6 11.4 12 9l2.4 2.4M9.6 14.6 12 17l2.4-2.4"/></svg>',
    gapPill: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 5v14M8.4 8.6 12 5l3.6 3.6M8.4 15.4 12 19l3.6-3.6"/></svg>',
    imp: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3v10M8.5 9.5 12 13l3.5-3.5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    xmind: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 13V3M8.5 6.5 12 3l3.5 3.5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    md: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12v5M9 12l2 2.2L13 12v5"/></svg>',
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
    /* 编辑态工具栏出现后按钮下移到画布顶部，避免压住横滚工具条右侧的按钮；
       直接量工具栏实际高度，字体/主题变化也不会错位。 */
    const bar = pane.querySelector('.mm-bar');
    const barH = bar && !bar.classList.contains('hidden') ? bar.offsetHeight : 0;
    rb.style.top = (barH + 8) + 'px';
    const next = landscape ? '切回竖屏' : '切到横屏';
    rb.setAttribute('aria-label', next);
    rb.setAttribute('title', next);
    rb.setAttribute('aria-pressed', landscape ? 'true' : 'false');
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
      + '</div>'
      + '<button type="button" class="mm-gap-reset hidden" id="mmGapReset">清除手动拖拽间距</button>'
      + '<div class="mm-gap-tip">这里统一调整所有间距；拖画布上节点之间的圆点可单独固定某一组，不受滑杆影响（双击圆点恢复跟随）</div>'
      + '</div>'
      + '<button type="button" class="mm-rotate-btn" id="mmRotateBtn" aria-label="切回竖屏" title="切回竖屏" aria-pressed="true">' + ICON.rotate + '</button>'
      + '<button type="button" class="mm-reset-btn hidden" id="mmResetBtn" aria-label="复位画布" title="复位画布">' + ICON.fit + '</button>'
      + '<div class="mm-stage" id="mmStage"><div class="mm-loading">正在加载脑图…</div></div>'
      + '<div class="mm-overlay hidden" id="mmOverlay" aria-hidden="true">'
      + '<div class="mm-resize-h hidden" id="mmResizeH" title="左右拖动调整节点宽度（双击恢复自适应）"><span class="mm-resize-grip"></span></div>'
      + '<div class="mm-gap-layer" id="mmGapLayer"></div>'
      + '</div>'
      + '<div class="mm-tip">双击节点改字 · 拖右侧竖条改宽 · 拖节点间圆点单独固定间距 · 空白平移 · 双指缩放</div>'
      + '<input type="file" class="mm-file" accept=".xmind,.md,.markdown,text/markdown" hidden>';
    hostEl.appendChild(pane);
    stage = pane.querySelector('#mmStage');
    fileInput = pane.querySelector('.mm-file');
    const rb = pane.querySelector('#mmRotateBtn');
    if (rb) rb.addEventListener('click', toggleRotate);
    resetBtn = pane.querySelector('#mmResetBtn');
    if (resetBtn) resetBtn.addEventListener('click', onResetView);
    btnUndo = pane.querySelector('[data-mm="undo"]');
    btnRedo = pane.querySelector('[data-mm="redo"]');
    gapPop = pane.querySelector('#mmGapPop');
    gapRange = pane.querySelector('#mmGapRange');
    gapVal = pane.querySelector('#mmGapVal');
    gapReset = pane.querySelector('#mmGapReset');
    overlay = pane.querySelector('#mmOverlay');
    resizeHandle = pane.querySelector('#mmResizeH');
    gapLayer = pane.querySelector('#mmGapLayer');
    pane.addEventListener('click', onBarClick);
    fileInput.addEventListener('change', onPickFile);
    if (gapReset) gapReset.addEventListener('click', clearAllGapOverrides);
    if (resizeHandle) {
      resizeHandle.addEventListener('pointerdown', onResizeDown);
      resizeHandle.addEventListener('dblclick', onResizeReset);
    }
    if (gapLayer) {
      gapLayer.addEventListener('pointerdown', onGapDown);
      gapLayer.addEventListener('dblclick', onGapDblClick);
    }
    document.addEventListener('pointermove', onDragMove, { passive: false });
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', onDragEnd);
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

  function setEditing(on) {
    const wasEditing = editing;
    editing = !!on;
    if (!editing) {
      drag = null;
      if (dragRaf) { try { cancelAnimationFrame(dragRaf); } catch (_) {} dragRaf = 0; }
      toggleGapPop(false);
      if (gapLayer) gapLayer.innerHTML = '';
      if (resizeHandle) resizeHandle.classList.add('hidden');
      const eb = document.getElementById('editorBody');
      if (eb) eb.scrollTop = 0;
    }
    if (mm) {
      try { mm.setMode(editing ? 'edit' : 'readonly'); } catch (_) {}
    }
    /* 从编辑态切回阅读态：以此刻视图为新基准，进入阅读态先不弹复位（编辑期间布局自动平移不算用户跑偏） */
    if (wasEditing && !editing && mm) captureFitBase();
    scheduleSyncOverlay();
    syncRotateButton();
    syncResetBtn();
  }

  /* ---------------- 阅读态复位（视图偏离适应画布后右下角浮现） ---------------- */
  function viewState() {
    try {
      const d = mm && mm.view && mm.view.getTransformData ? mm.view.getTransformData() : null;
      const st = (d && d.state) || {};
      return { s: Number(st.scale) || 1, x: Number(st.x) || 0, y: Number(st.y) || 0 };
    } catch (_) { return null; }
  }
  function captureFitBase() {
    if (fitBaseTimer) { clearTimeout(fitBaseTimer); fitBaseTimer = 0; }
    fitBase = mm ? viewState() : null;
    syncResetBtn();
  }
  function syncResetBtn() {
    if (!resetBtn) return;
    let show = false;
    if (mm && !editing && fitBase) {
      const v = viewState();
      show = !!v && (Math.abs(v.s - fitBase.s) > Math.max(0.02, fitBase.s * 0.02)
        || Math.abs(v.x - fitBase.x) > 3 || Math.abs(v.y - fitBase.y) > 3);
    }
    resetBtn.classList.toggle('hidden', !show);
  }
  function fitMap() {
    if (!mm) return;
    try { mm.view.fit(); } catch (_) {}
    captureFitBase();
  }
  function onResetView() {
    if (editing) return;
    fitMap();
  }

  function onBarClick(e) {
    if (!editing) return;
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
        fitMap();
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

  /* ---------------- 数据写回（去抖 + 关窗必 flush） ---------------- */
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
    if (fit !== false) setTimeout(() => { if (mm) fitMap(); }, 120);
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
      if (gapReset) gapReset.classList.toggle('hidden', !anyGapOverride());
    }
  }

  /* ---------------- 画布交互手柄：节点加宽 / 分支间距手动拖拽 ---------------- */
  function mmScaleInfo() {
    try {
      const t = mm && mm.draw && mm.draw.transform();
      return {
        sx: (t && t.scaleX) || 1,
        sy: (t && t.scaleY) || 1,
        tx: (t && t.translateX) || 0,
        ty: (t && t.translateY) || 0,
      };
    } catch (_) {
      return { sx: 1, sy: 1, tx: 0, ty: 0 };
    }
  }
  /* 画布坐标 → 相对 #mmPane 的像素坐标（overlay 以 pane 为定位基准） */
  function overlayOrigin() {
    const pr = pane.getBoundingClientRect();
    const svgEl = mm && mm.svg && mm.svg.node ? mm.svg.node : stage;
    const sr = svgEl.getBoundingClientRect();
    const t = mmScaleInfo();
    return { ox: sr.left - pr.left + t.tx, oy: sr.top - pr.top + t.ty, sx: t.sx, sy: t.sy };
  }
  function boxToScreen(b, o) {
    return {
      left: o.ox + b.left * o.sx,
      top: o.oy + b.top * o.sy,
      right: o.ox + b.right * o.sx,
      bottom: o.oy + b.bottom * o.sy,
    };
  }
  function nodeBox(node, o) {
    return boxToScreen({
      left: node.left, top: node.top,
      right: node.left + node.width, bottom: node.top + node.height,
    }, o);
  }
  function subtreeBounds(node) {
    const b = {
      left: node.left, top: node.top,
      right: node.left + node.width, bottom: node.top + node.height,
    };
    const kids = node.children || [];
    for (let i = 0; i < kids.length; i++) {
      const k = subtreeBounds(kids[i]);
      if (k.left < b.left) b.left = k.left;
      if (k.top < b.top) b.top = k.top;
      if (k.right > b.right) b.right = k.right;
      if (k.bottom > b.bottom) b.bottom = k.bottom;
    }
    return b;
  }
  function activeOneNode() {
    const list = (mm && mm.renderer && mm.renderer.activeNodeList) || [];
    return list.length === 1 ? list[0] : null;
  }
  function isTextEditing() {
    const te = mm && mm.renderer && mm.renderer.textEdit;
    return !!(te && typeof te.isShowTextEdit === 'function' && te.isShowTextEdit());
  }
  function gapBaseOf(node) {
    let tc = null;
    try { tc = typeof mm.getThemeConfig === 'function' ? mm.getThemeConfig() : null; } catch (_) {}
    const fallback = themeConfig();
    const layer = node && node.layerIndex ? node.layerIndex : 1;
    const margin = layer <= 1
      ? ((tc && tc.second && tc.second.marginY != null) ? tc.second.marginY : fallback.second.marginY)
      : ((tc && tc.node && tc.node.marginY != null) ? tc.node.marginY : fallback.node.marginY);
    const p = Number(mm && mm.opt && mm.opt.hoverRectPadding);
    return Number(margin) + (isFinite(p) ? p : 5) * 2;
  }
  /* 手动拖拽的间距是「这一组兄弟之间的绝对间距」，和统一间距（主题 marginY）互相独立：
     统一滑杆只动没被手动固定的间距，手动固定的保持原值，直到双击圆点或在浮层里清除。 */
  function clampGapAbs(v) {
    const n = Math.round(Number(v));
    if (!isFinite(n)) return GAP_TOTAL_MIN;
    return Math.max(GAP_TOTAL_MIN, Math.min(GAP_TOTAL_MAX, n));
  }
  function anyGapOverride() {
    let found = false;
    const root = mm && mm.renderer && mm.renderer.root;
    if (!root) return false;
    (function walk(n) {
      if (found || !n) return;
      const v = Number(n.getData('gapBefore'));
      if (isFinite(v) && Math.round(v) !== 0) { found = true; return; }
      (n.children || []).forEach(walk);
    })(root);
    return found;
  }
  function scheduleSyncOverlay() {
    if (syncRaf || !pane || !overlay) return;
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      syncOverlay();
    });
  }
  function syncOverlay() {
    if (!overlay || !pane) return;
    if (!editing) {
      if (resizeHandle) resizeHandle.classList.add('hidden');
      if (gapLayer) gapLayer.innerHTML = '';
      overlay.classList.add('hidden');
      return;
    }
    if (!mm || !stage || stage.clientWidth === 0) {
      overlay.classList.add('hidden');
      return;
    }
    overlay.classList.remove('hidden');
    const o = overlayOrigin();
    /* 节点宽度手柄：只在单选一个节点、且不在改字时出现 */
    const active = activeOneNode();
    const showResize = !!(active && !active.isGeneralization && !isTextEditing()
      && !(drag && drag.kind === 'gap'));
    if (resizeHandle) {
      resizeHandle.classList.toggle('hidden', !showResize);
      if (showResize) {
        const b = nodeBox(active, o);
        resizeHandle.style.left = b.right + 'px';
        resizeHandle.style.top = ((b.top + b.bottom) / 2) + 'px';
        resizeHandle.style.height = Math.max(22, Math.min((b.bottom - b.top) - 4, 56)) + 'px';
        const cw = Number(active.getData('customTextWidth'));
        resizeHandle.classList.toggle('is-custom', isFinite(cw) && cw > 0);
      }
    }
    if (gapReset) gapReset.classList.toggle('hidden', !anyGapOverride());
    if (!gapLayer) return;
    if (drag && drag.kind === 'gap') return;
    gapLayer.innerHTML = '';
    const root = mm.renderer && mm.renderer.root;
    if (!root) return;
    /* 每个有 ≥2 个子节点的父节点都单独出一组间距手柄：任意一层兄弟之间都能直接拖，
       不需要先选中父节点——每个节点的位置都能独立调整。 */
    const parents = [];
    (function collect(n) {
      if (!n) return;
      const list = n.children || [];
      if (list.length >= 2) parents.push(n);
      list.forEach(collect);
    })(root);
    parents.forEach((parent) => {
      const kids = parent.children || [];
      if (kids.length < 2) return;
      for (let i = 1; i < kids.length; i++) {
        const prev = kids[i - 1];
        const cur = kids[i];
        const a = boxToScreen(subtreeBounds(prev), o);
        const b = boxToScreen(subtreeBounds(cur), o);
        const left = Math.min(a.left, b.left);
        const right = Math.max(a.right, b.right);
        const midY = (a.bottom + b.top) / 2;
        const extra = Number(cur.getData('gapBefore'));
        /* 根级分支之间空隙大，圆点居中放在两组分支中间；深层节点默认间距很窄，
           圆点居中会盖住节点文字，贴着这组子树的右侧空白放，连线仍然横跨整组。 */
        const isEdge = parent !== root;
        const host = document.createElement('div');
        host.className = 'mm-gap-h' + (isEdge ? ' is-edge' : '')
          + (isFinite(extra) && Math.round(extra) !== 0 ? ' is-custom' : '');
        host.style.left = left + 'px';
        host.style.width = (isEdge ? Math.max(30, right - left) : Math.max(80, right - left)) + 'px';
        host.style.top = midY + 'px';
        host.title = '上下拖动单独固定这组节点间距（双击恢复跟随统一间距）';
        host.innerHTML = '<span class="mm-gap-h-line"></span>'
          + '<span class="mm-gap-h-pill" data-gap-grip="1">' + ICON.gapPill + '</span>';
        host.__mmParent = parent;
        host.__mmChild = cur;
        gapLayer.appendChild(host);
      }
    });
  }
  function onResizeDown(e) {
    if (!editing || !mm || !pane) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const node = activeOneNode();
    if (!node || node.isGeneralization || isTextEditing()) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = Number(node.getData('customTextWidth'));
    let curW = isFinite(raw) && raw > 0 ? raw : (node._textData ? node._textData.width : node.width - 24);
    if (!isFinite(curW) || curW <= 0) curW = WIDTH_MIN;
    const t = mmScaleInfo();
    drag = {
      kind: 'width', node,
      startX: e.clientX, startY: e.clientY,
      sx: t.sx || 1,
      startVal: curW,
      factor: 1,
      value: Math.round(curW),
    };
    drag.initVal = drag.value;
    drag.moved = false;
    if (resizeHandle) resizeHandle.classList.add('is-drag');
    try {
      if (resizeHandle && resizeHandle.setPointerCapture) resizeHandle.setPointerCapture(e.pointerId);
    } catch (_) {}
  }
  function onGapDown(e) {
    if (!editing || !mm) return;
    const pill = e.target && e.target.closest ? e.target.closest('.mm-gap-h-pill') : null;
    const host = pill && pill.closest ? pill.closest('.mm-gap-h') : null;
    if (!host || !host.__mmChild) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const child = host.__mmChild;
    const raw = Number(child.getData('gapBefore'));
    const hasCustom = isFinite(raw) && Math.round(raw) !== 0;
    /* 从当前实际间距起拖：已手动固定过就从固定值起，否则从统一间距起 */
    const start = hasCustom ? clampGapAbs(raw) : clampGapAbs(gapBaseOf(child));
    const t = mmScaleInfo();
    drag = {
      kind: 'gap', node: child, parent: host.__mmParent, el: host,
      startX: e.clientX, startY: e.clientY,
      sy: t.sy || 1,
      baseGap: gapBaseOf(child),
      startVal: start,
      value: Math.round(start),
    };
    drag.initVal = drag.value;
    drag.moved = false;
    host.classList.add('is-drag');
    try { if (pill.setPointerCapture) pill.setPointerCapture(e.pointerId); } catch (_) {}
  }
  function scheduleDragApply() {
    if (dragRaf || !drag || !mm) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (!drag || !mm) return;
      try {
        if (drag.kind === 'width') {
          drag.node.nodeData.data.customTextWidth = drag.value;
          drag.node.reRender();
          mm.render();
        } else {
          /* 拖到正好等于统一间距时不留覆盖，继续跟随统一滑杆 */
          const baseNow = Math.round(drag.baseGap);
          const pv = Math.abs(drag.value - baseNow) <= 1 ? undefined : drag.value;
          drag.node.nodeData.data.gapBefore = pv;
          mm.render();
        }
      } catch (_) {}
    });
  }
  function onDragMove(e) {
    if (!drag || !mm) return;
    e.preventDefault();
    if (drag.kind === 'width') {
      const dx = (e.clientX - drag.startX) / drag.sx;
      drag.value = Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, Math.round(drag.startVal + dx * drag.factor)));
    } else {
      const dy = (e.clientY - drag.startY) / drag.sy;
      drag.value = clampGapAbs(drag.startVal + dy);
    }
    if (drag.value !== drag.initVal) drag.moved = true;
    scheduleDragApply();
  }
  function onDragEnd() {
    if (!drag || !mm) return;
    const d = drag;
    drag = null;
    if (dragRaf) { try { cancelAnimationFrame(dragRaf); } catch (_) {} dragRaf = 0; }
    if (d.el) d.el.classList.remove('is-drag');
    if (resizeHandle) resizeHandle.classList.remove('is-drag');
    if (d.moved) {
      try {
        if (d.kind === 'width') {
          d.node.nodeData.data.customTextWidth = d.value;
          d.node.reRender();
          d.node.setData({ customTextWidth: d.value });
          mm.render();
        } else {
          const baseEnd = Math.round(d.baseGap);
          const val = Math.abs(d.value - baseEnd) <= 1 ? undefined : d.value;
          d.node.nodeData.data.gapBefore = val;
          d.node.setData({ gapBefore: val });
          mm.render();
        }
      } catch (_) {}
      scheduleFlush();
    }
    scheduleSyncOverlay();
  }
  function onResizeReset(e) {
    if (!editing || !mm) return;
    const node = activeOneNode();
    if (!node) return;
    e.preventDefault();
    e.stopPropagation();
    const cw = Number(node.getData('customTextWidth'));
    if (!(isFinite(cw) && cw > 0)) return;
    node.nodeData.data.customTextWidth = undefined;
    node.reRender();
    node.setData({ customTextWidth: undefined });
    mm.render();
    scheduleFlush();
    scheduleSyncOverlay();
    toast('已恢复节点自动宽度');
  }
  function onGapDblClick(e) {
    if (!editing || !mm) return;
    const host = e.target && e.target.closest ? e.target.closest('.mm-gap-h') : null;
    if (!host || !host.__mmChild) return;
    const child = host.__mmChild;
    const raw = Number(child.getData('gapBefore'));
    if (!isFinite(raw) || Math.round(raw) === 0) return;
    e.preventDefault();
    e.stopPropagation();
    child.nodeData.data.gapBefore = undefined;
    child.setData({ gapBefore: undefined });
    mm.render();
    scheduleFlush();
    scheduleSyncOverlay();
    toast('已恢复该处跟随统一间距');
  }
  function clearAllGapOverrides() {
    if (!editing || !mm || !mm.renderer || !mm.renderer.root) return;
    let count = 0;
    (function walk(n) {
      if (!n) return;
      const v = Number(n.getData('gapBefore'));
      if (isFinite(v) && Math.round(v) !== 0) {
        n.nodeData.data.gapBefore = undefined;
        n.setData({ gapBefore: undefined });
        count++;
      }
      (n.children || []).forEach(walk);
    })(mm.renderer.root);
    if (!count) return;
    mm.render();
    scheduleFlush();
    scheduleSyncOverlay();
    toggleGapPop(false);
    toast('已清除手动拖拽间距');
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
      readonly: !editing,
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
      scheduleSyncOverlay();
    });
    mm.on('back_forward', updateUndoState);
    let initFitDone = false;
    mm.on('node_tree_render_end', () => {
      scheduleSyncOverlay();
      if (!initFitDone) {
        initFitDone = true;
        /* 首帧渲染完成后库自己会 fit 一次；延后一拍到它之后，再 fit 并记下基准视图 */
        setTimeout(() => { if (mm && !fitBase) fitMap(); }, 0);
      }
    });
    mm.on('node_active', scheduleSyncOverlay);
    mm.on('view_data_change', () => {
      scheduleSyncOverlay();
      syncResetBtn();
    });
    mm.on('scale', scheduleSyncOverlay);
    mm.on('translate', scheduleSyncOverlay);
    fitBase = null;
    if (fitBaseTimer) { clearTimeout(fitBaseTimer); fitBaseTimer = 0; }
    fitBaseTimer = setTimeout(() => {
      fitBaseTimer = 0;
      if (mm && !fitBase) fitMap();
    }, 600);
    syncResetBtn();
    mm.on('before_show_text_edit', scheduleSyncOverlay);
    mm.on('node_dragend', scheduleSyncOverlay);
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

  function clearTitleDim() {
    const ti = document.getElementById('titleInput');
    if (ti) ti.style.opacity = '';
    document.body.classList.remove('sj-head-solid');
  }

  /* ---------------- 打开 / 关闭 ---------------- */
  function open(note, opts) {
    if (!note) return Promise.resolve();
    hostOpts = opts || hostOpts || {};
    const wantEdit = !!hostOpts.editable;
    if (curNote === note && mm) {
      document.body.classList.add('sj-mm-note');
      clearTitleDim();
      if (pane) pane.classList.remove('hidden');
      setEditing(wantEdit);
      toggleGapPop(false);
      scheduleSyncOverlay();
      return Promise.resolve();
    }
    close();
    curNote = note;
    editing = wantEdit;
    /* 导图笔记只读写导图块，文字块（双形态）留在原位由 app.js 拼回去 */
    lastContent = Core.mmContentOf ? Core.mmContentOf(String(note.content || '')) : String(note.content || '');
    dirty = false;
    const my = ++openToken;
    document.body.classList.add('sj-mm-note');
    clearTitleDim();
    const el = buildPane();
    el.classList.remove('hidden');
    toggleGapPop(false);
    enterLandscape();
    if (stage) stage.innerHTML = '<div class="mm-loading">正在加载脑图…</div>';
    const parsed = Core.parseContent(lastContent);
    const tree = parsed ? parsed.tree : Core.blankTree('中心主题');
    return ensureAssets()
      .then((kit) => waitLayout().then(() => {
        if (my !== openToken || curNote !== note) return;
        mount(kit, tree);
        syncRotateButton();
        scheduleSyncOverlay();
      }))
      .catch((e) => {
        if (my !== openToken || curNote !== note) return;
        if (stage) stage.innerHTML = '<div class="mm-error">' + Core.escapeHtml(e && e.message || String(e)) + '</div>';
        toast('脑图加载失败：' + (e && e.message || e));
      });
  }

  function close() {
    restoreOrientation();
    flush();
    openToken++;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (resizeRaf) { try { cancelAnimationFrame(resizeRaf); } catch (_) {} resizeRaf = 0; }
    drag = null;
    if (dragRaf) { try { cancelAnimationFrame(dragRaf); } catch (_) {} dragRaf = 0; }
    if (syncRaf) { try { cancelAnimationFrame(syncRaf); } catch (_) {} syncRaf = 0; }
    if (fitBaseTimer) { clearTimeout(fitBaseTimer); fitBaseTimer = 0; }
    fitBase = null;
    if (resetBtn) resetBtn.classList.add('hidden');
    if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
    if (mm) { try { mm.destroy(); } catch (_) {} mm = null; }
    curNote = null;
    dirty = false;
    editing = false;
    document.body.classList.remove('sj-mm-note');
    toggleGapPop(false);
    if (gapLayer) gapLayer.innerHTML = '';
    if (resizeHandle) resizeHandle.classList.add('hidden');
    if (overlay) overlay.classList.add('hidden');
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
    setTimeout(() => { if (mm) fitMap(); }, 80);
    dirty = true;
    flush();
  }

  async function onPickFile(e) {
    const file = e && e.target && e.target.files && e.target.files[0];
    if (e && e.target) e.target.value = '';
    if (!file) return;
    if (!editing) { toast('只读视图不能导入'); return; }
    if (!mm) { toast('请先打开一篇导图笔记'); return; }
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
    setEditing,
    readFile,
    importIntoCurrent,
    exportXMind,
    exportMarkdown,
    get active() { return !!mm; },
    get editing() { return !!editing; },
  };
})();
