/* ============================================================
   拾笺 · 本地版 —— 本地服务（重启 / 数据目录 / 版本号）
   ------------------------------------------------------------
   独立文件，不并入 app.js / sjplus.js：
   - app.js 是分叉文件（云端版没有本地服务），重启只对本地版有意义；
   - sjplus.js 会被 sync-shared.ps1 同步到手机端，带上重启按钮会误导用户。

   为什么叫「本地服务」而不是「设置」（2026-12-05 用户提出）：
   这个面板里只有跟「跑在这台电脑上的 Node 进程」有关的三件事，没有主题、字号、
   同步那些真正的设置（它们各有入口）。挂一个「设置」齿轮却只有一条运维动作，
   点开的人会以为还有别的东西。改叫本地服务、换个服务器图标，名实就对上了。

   自动发现「代码已更新」（2026-12-05）：后端 /api/service-info 比对「运行中的
   构建号 / 启动时刻」和「磁盘上现在是什么」，不一致就在底部弹一条提示，点一下
   直接重启 —— 不用记得去点图标。只改前端文件（app.js / style.css）刷新就够，
   那边不报，免得每次改样式都来烦。
   ============================================================ */
(function () {
  'use strict';
  if (!document.querySelector('.sb-rail, .sidebar-foot')) return;

  /* 服务器图标：两层机箱 + 两颗指示灯 */
  const ICON = '<svg viewBox="0 0 24 24" class="ico">'
    + '<rect x="3" y="4" width="18" height="6.5" rx="2"/>'
    + '<rect x="3" y="13.5" width="18" height="6.5" rx="2"/>'
    + '<circle cx="7" cy="7.25" r="1"/><circle cx="7" cy="16.75" r="1"/>'
    + '</svg>';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SKIP_KEY = 'sj_svc_stale_skip';   // 本会话里「稍后再说」过的签名

  function mount() {
    if (document.getElementById('settingsBtn')) return;
    const rail = document.querySelector('.sb-rail');
    const foot = document.querySelector('.sidebar-foot');
    const btn = document.createElement('button');
    btn.id = 'settingsBtn';
    btn.setAttribute('aria-label', '本地服务');
    if (rail) {
      btn.className = 'rail-btn';
      btn.dataset.tip = '本地服务';
      btn.innerHTML = ICON + '<span class="rail-label">设置</span>';
      // 排在主题按钮之前（与「更多工具」同一组，主题永远是最后一个）
      rail.insertBefore(btn, rail.querySelector('#themeBtn') || null);
    } else {
      btn.className = 'foot-tool';
      btn.innerHTML = ICON + '<span>本地服务</span>';
      foot.insertBefore(btn, foot.querySelector('#importInput') || null);
    }
    btn.addEventListener('click', openSettings);
  }

  /** 取当前进程 bootId；失败返回空串（此时重启后用「能连通」作为成功判据） */
  async function currentBootId() {
    try {
      const r = await fetch('/api/state?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return '';
      const j = await r.json();
      return (j.meta && j.meta.bootId) || '';
    } catch (_) { return ''; }
  }

  /** 服务信息：运行中构建号 / 启动时刻 / 数据目录 / 磁盘上是否已有新代码 */
  async function fetchInfo() {
    try {
      const r = await fetch('/api/service-info?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return null;
      return await r.json();
    } catch (_) { return null; }
  }

  function fmtTime(ts) {
    const d = new Date(Number(ts) || 0);
    if (!d.getTime()) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text;
    el.classList.remove('ok', 'err');
    if (kind) el.classList.add(kind);
  }

  /* ---------------- 面板 ---------------- */

  function openSettings() {
    if (typeof window.openModal !== 'function') return;
    const m = window.openModal(
      '<h3>本地服务</h3>'
      + '<div class="settings-body">'
      + '  <p class="settings-hint">本地笔记库运行在这台电脑上。重启服务用于更新代码后让改动生效——'
      + '  重启期间笔记库会短暂不可用（约几秒），已保存的内容不会丢失。</p>'
      + '  <div class="settings-info" id="svcInfo">正在读取运行状态…</div>'
      + '  <div class="settings-row" id="restartRow">'
      + '    <div class="settings-row-text"><b>重启本地服务</b><small>应用新代码 · 不影响笔记数据</small></div>'
      + '    <button class="btn primary sm" id="restartBtn">重启服务</button>'
      + '  </div>'
      + '  <div class="settings-row" id="dirRow">'
      + '    <div class="settings-row-text"><b>数据目录</b><small id="svcDir">笔记与附件都存这里</small></div>'
      + '    <button class="btn ghost sm" id="openDirBtn">打开</button>'
      + '  </div>'
      + '  <div class="settings-status" id="restartStatus" aria-live="polite"></div>'
      + '</div>'
      + '<div class="modal-actions"><button class="btn ghost" id="settingsClose">关闭</button></div>'
    );
    const close = m.querySelector('#settingsClose');
    if (close) close.onclick = () => window.closeModal();
    const btn = m.querySelector('#restartBtn');
    const status = m.querySelector('#restartStatus');
    const row = m.querySelector('#restartRow');
    if (btn) btn.onclick = () => confirmRestart(btn, status, row);
    const openDir = m.querySelector('#openDirBtn');
    if (openDir) openDir.onclick = async () => {
      openDir.disabled = true;
      try {
        const r = await fetch('/api/open-data-dir', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        setStatus(status, '已在文件管理器中打开数据目录', 'ok');
      } catch (e) {
        setStatus(status, '打开失败：' + (e.message || e), 'err');
      }
      openDir.disabled = false;
    };
    fillInfo(m);
  }

  async function fillInfo(m) {
    const el = m.querySelector('#svcInfo');
    const dirEl = m.querySelector('#svcDir');
    const info = await fetchInfo();
    if (!el) return;
    if (!info) { el.textContent = '读取运行状态失败，重启按钮仍可用。'; return; }
    const at = fmtTime(info.bootAt);
    el.textContent = `运行中 ${info.build || '未知版本'}${at ? ' · 启动于 ' + at : ''}`;
    /* 端口是 origin 的一部分：端口一顺延，localStorage / Service Worker 缓存就是另一份，
       同步登录态会「凭空消失」。以前这事只在启动窗口里滚一行日志，没人看见，
       所以把它放到面板上 —— 一眼能确认「我现在连的是哪个端口」。 */
    if (info.port) {
      const p = document.createElement('small');
      p.className = 'svc-port';
      p.textContent = ` · 端口 ${info.port}`;
      el.appendChild(p);
      if (info.defaultPort && info.port !== info.defaultPort) {
        const w = document.createElement('small');
        w.className = 'svc-new';
        w.textContent = `端口不是默认的 ${info.defaultPort}（被占用后顺延）。`
          + `如果你在 ${info.defaultPort} 上登录过同步，这里需要重新登录一次——`
          + `浏览器按端口区分存储，两个端口的登录态不互通。`;
        el.appendChild(w);
        el.classList.add('stale');
      }
    }
    if (info.stale) {
      const s = document.createElement('small');
      s.className = 'svc-new';
      /* 构建号变了就说变了多少；只改了后端文件（git pull 不一定进号）也得说清楚，
         否则面板上「运行中 / 磁盘上」两个号一样，用户会以为没事。 */
      s.textContent = (info.diskBuild && info.diskBuild !== info.build)
        ? `磁盘上已是 ${info.diskBuild}，重启后生效`
        : '后端代码有更新，重启后生效';
      el.appendChild(s);
      el.classList.add('stale');
    }
    if (dirEl && info.dir) dirEl.textContent = info.dir;
  }

  function confirmRestart(btn, status, row) {
    // 二次确认，避免误触把正在编辑的窗口重启掉
    row.innerHTML = '<div class="settings-row-text"><b>确认重启本地服务？</b>'
      + '<small>会先保存当前笔记，窗口随即刷新</small></div>'
      + '<div class="settings-confirm">'
      + '<button class="btn ghost sm" id="restartCancel">取消</button>'
      + '<button class="btn primary sm" id="restartGo">确认重启</button></div>';
    row.querySelector('#restartCancel').onclick = () => {
      const back = document.createElement('div');
      back.className = 'settings-row-text';
      back.innerHTML = '<b>重启本地服务</b><small>应用新代码 · 不影响笔记数据</small>';
      row.innerHTML = '';
      row.appendChild(back);
      const b = document.createElement('button');
      b.className = 'btn primary sm';
      b.id = 'restartBtn';
      b.textContent = '重启服务';
      row.appendChild(b);
      b.onclick = () => confirmRestart(b, status, row);
      setStatus(status, '');
    };
    row.querySelector('#restartGo').onclick = () => doRestart(status, row);
  }

  /* ---------------- 重启 ---------------- */

  let restarting = false;

  async function doRestart(status, row) {
    if (restarting) return;
    restarting = true;
    const go = row && row.querySelector('#restartGo');
    if (go) go.disabled = true;
    setStatus(status, '正在保存当前笔记…');

    // 先把编辑器里防抖窗口中的内容落盘；服务端重启时还会再 persistNow() 一次兜底。
    try { if (window.SJLocal && window.SJLocal.saveNow) window.SJLocal.saveNow(); } catch (_) {}
    await sleep(450); // 留给 saveNow 的 PATCH 到达服务端

    const oldBoot = await currentBootId();
    setStatus(status, '正在重启服务，请稍候…');
    let res;
    try {
      res = await fetch('/api/restart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    } catch (e) {
      restarting = false;
      return setStatus(status, '重启请求发送失败：' + (e.message || e), 'err');
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      restarting = false;
      return setStatus(status, '重启失败：' + (j.error || ('HTTP ' + res.status)), 'err');
    }

    // 轮询新进程：期间 fetch 失败（旧进程已退、新进程未起）是正常的，继续重试。
    const deadline = Date.now() + 75000;
    let n = 0;
    while (Date.now() < deadline) {
      await sleep(700);
      n++;
      setStatus(status, '正在等待新服务就绪…（' + n + '）');
      const boot = await currentBootId();
      const up = await (async () => {
        try { const r = await fetch('/api/state?t=' + Date.now(), { cache: 'no-store' }); return r.ok; }
        catch (_) { return false; }
      })();
      if (!up) continue;
      // oldBoot 为空说明重启前取不到，只要能连通就算起来；否则必须 bootId 变化
      if (!oldBoot || (boot && boot !== oldBoot)) {
        setStatus(status, '服务已重启成功，正在刷新页面…', 'ok');
        await sleep(700);
        location.reload();
        return;
      }
    }
    restarting = false;
    setStatus(status, '等待超时：服务可能未正常重启，请双击「停止.bat」后再双击「启动.bat」', 'err');
    if (go) go.disabled = false;
  }

  /* ---------------- 底部提示：代码已更新 ---------------- */

  let banner = null;

  function ensureBanner() {
    if (banner) return banner;
    banner = document.createElement('div');
    banner.className = 'svc-stale';
    banner.id = 'svcStale';
    banner.hidden = true;
    banner.innerHTML = '<span class="settings-status svc-stale-text" id="svcStaleText">代码已更新，重启后生效</span>'
      + '<button class="btn sm" id="svcStaleGo">立即重启</button>'
      + '<button class="svc-stale-x" id="svcStaleX" aria-label="稍后再说" data-tip="这次先不重启">✕</button>';
    document.body.appendChild(banner);
    const text = banner.querySelector('#svcStaleText');
    const go = banner.querySelector('#svcStaleGo');
    go.onclick = () => doRestart(text, null);
    go.disabled = false;
    banner.querySelector('#svcStaleX').onclick = () => {
      hideBanner();
      try { sessionStorage.setItem(SKIP_KEY, banner.dataset.sig || '1'); } catch (_) {}
    };
    return banner;
  }

  function hideBanner() { if (banner) banner.hidden = true; }

  async function checkStale() {
    const info = await fetchInfo();
    if (!info || !info.stale) return hideBanner();
    const sig = (info.diskBuild || '') + '|' + info.bootAt;
    let skipped = '';
    try { skipped = sessionStorage.getItem(SKIP_KEY) || ''; } catch (_) {}
    if (skipped && skipped === sig) return;      // 这次已经说过「稍后」，别再烦
    const b = ensureBanner();
    b.dataset.sig = sig;
    const text = b.querySelector('#svcStaleText');
    if (!restarting) setStatus(text, '代码已更新，重启后生效');
    b.querySelector('#svcStaleGo').disabled = restarting;
    b.hidden = false;
  }

  function boot() {
    mount();
    // 起来先看一眼；之后每分钟一次，窗口重新获得焦点也补一次（刚从编辑器/终端回来）
    setTimeout(checkStale, 1200);
    setInterval(checkStale, 60000);
    window.addEventListener('focus', checkStale);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkStale();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
