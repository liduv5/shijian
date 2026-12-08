/* 壳内标记：只有 Tauri 壳以 ?shell=1 打开时才加 html.shell。
   必须在 <head> 里、样式表之前同步加载，先上类再首绘，避免磨砂背景闪一下。
   Edge PWA 路径不带该参数，视觉完全不变。

   .frost 只在拿得到系统背板时才加（壳在 Win11 带 frost=1、Win10 带 frost=0）：
   Win10 没有 Mica，窗口是不透明白底，再套那套 10%~24% 白会白叠白、整屏糊成一片。
   不加 .frost 时整段磨砂样式跳过，直接走浏览器版的实色纸面。 */
if (location.search.indexOf('shell=1') >= 0) {
  document.documentElement.classList.add('shell');
  if (location.search.indexOf('frost=0') < 0) {
    document.documentElement.classList.add('frost');
  }
  document.addEventListener('DOMContentLoaded', initTitlebar);
  initNativeDialogGuard();
}

/* 原生文件对话框（导入/导出备份、附件、加密备份）打开时窗口失焦，
   Mica 会切成失活配色（偏灰/偏蓝）。壳内三栏只盖 10%~14% 白，
   背板一变整屏颜色就跟着变（2026-12-08 用户截图）。
   失焦期间给 html 加 .sj-inactive，让 CSS 换成实色；回焦恢复磨砂。
   浏览器 / PWA / 手机端没有 html.shell，这段完全不跑。 */
function initNativeDialogGuard() {
  var timer;
  window.addEventListener('blur', function () {
    clearTimeout(timer);
    document.documentElement.classList.add('sj-inactive');
  });
  window.addEventListener('focus', function () {
    clearTimeout(timer);
    /* 等 DWM 先把 Mica 切回活动色，再摘实色，避免闪一下。 */
    timer = setTimeout(function () {
      document.documentElement.classList.remove('sj-inactive');
    }, 80);
  });
  /* focus 事件万一没回来（某些 WebView2 版本），点回窗口时兜底恢复。 */
  document.addEventListener('pointerdown', function () {
    clearTimeout(timer);
    document.documentElement.classList.remove('sj-inactive');
  }, true);
}

/* 自绘标题栏（壳 decorations(false)）：拖拽 / 最小化 / 最大化 / 关闭。
   四个动作都走 Rust 侧自定义 command（main.rs 的 win_min / win_toggle_max /
   win_close / win_drag）。命令要在 capabilities 里放行，而且页面来自
   http://127.0.0.1:5173 属于远程域 —— 少了 capability 的 "remote.urls"，
   所有命令都会以 "not allowed by ACL" 被拒。
   __TAURI_INTERNALS__ 是 Tauri 必定注入的内部对象，拿不到就静默降级
   （浏览器里开 ?shell=1 时按钮无效，但不报错）。 */
function initTitlebar() {
  var internals = window.__TAURI_INTERNALS__;
  var invoke = internals && internals.invoke;
  if (!invoke) return;

  function send(cmd) {
    try {
      invoke(cmd, {}).catch(function () {});
    } catch (_) {}
  }

  var min = document.getElementById('winMin');
  var max = document.getElementById('winMax');
  var close = document.getElementById('winClose');

  /* 最大化状态以 Rust 的返回值为主（自己铺工作区，不是系统 maximize），
     不用视口宽度猜——任务栏高度、DPI 都不可靠。 */
  function toggleMax() {
    try {
      invoke('win_toggle_max', {}).then(function (maxed) {
        document.body.classList.toggle('win-max', !!maxed);
      }).catch(function () {});
    } catch (_) {}
  }

  if (min) min.addEventListener('click', function () { send('win_min'); });
  if (max) max.addEventListener('click', toggleMax);
  if (close) close.addEventListener('click', function () { send('win_close'); });

  /* 刷新 / 重开后恢复最大化图标：只靠 win_toggle_max 的返回值不够，
     页面一刷新 body 上的 win-max 就丢了，图标会退回单框；
     用户用 Win+↑ 最大化也不经过那个返回值。以 Rust 侧状态为准问一次。 */
  try {
    invoke('win_is_max', {}).then(function (maxed) {
      document.body.classList.toggle('win-max', !!maxed);
    }).catch(function () {});
  } catch (_) {}

  var drag = document.querySelector('.titlebar-drag');
  if (drag) {
    drag.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      send('win_drag');
    });
    drag.addEventListener('dblclick', toggleMax);
  }

  /* 背板类型决定配色（2026-12-06 晚起默认 Mica）：
     Acrylic(3) 的底是壁纸原色、比 Mica 暗约 40 级，纯白叠上去会往蓝紫漂，
     卡片和胶囊要另算一套值（见 style.css 的 bd-acrylic 段）。
     Mica(2) 与 Win10 无背板(0) 用原值 —— 底色亮且中性，降低卡片白度会糊成一片。
     壳里现在 Mica 优先，这段只在个别没有 Mica 的机器上才会真的加类。
     返回 0 = 这台机器根本拿不到背板（Win10，或被系统关掉透明效果）：把 .frost
     摘掉退回实色纸面，否则那套低白度值叠在不透明白底上会整屏发白。 */
  try {
    invoke('win_backdrop', {}).then(function (kind) {
      var el = document.documentElement;
      if (kind === 3) {
        el.classList.add('bd-acrylic');
      } else if (!kind) {
        el.classList.remove('frost');
        el.classList.remove('bd-acrylic');
      }
    }).catch(function () {});
  } catch (_) {}
}
