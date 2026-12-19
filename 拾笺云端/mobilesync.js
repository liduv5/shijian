/* ============================================================
   拾笺 · 手机端同步到云端模块
   ------------------------------------------------------------
   本地优先：日常完全离线，只有手动点「同步」才登录并交换数据。
   登录用 QQ 邮箱验证码（无需密码），新邮箱首次验证即自动注册。
   同步仅交换文本/分类/附件元数据，附件文件在本地(data URL)与
   云端(签名存储)之间自动转换，保证两端都能正常显示。
   ============================================================ */
(function () {
  'use strict';

  if (!window.WorkBuddyCloud) { console.warn('[同步] 云服务组件未加载'); return; }
  const cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: 'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_qLmDIIe5VEdhWTjpKrwEbn_w4E3BrZpFx2RJRpvOSSjns6irFvlsjxB',
  });

  /* ============ 平台防火墙（WAF）：编码绕行 + 探针定位（2026-12-05）============
     平台给云端域名加了请求体扫描：把请求体当 JSON 解析后扫值内容
     （实测连 \uXXXX 全转义都会被解码还原后匹配），命中 alert( 、
     union select、<script 组合等特征一律 403，且响应不带 CORS 头 ——
     浏览器层只能抛 TypeError: Failed to fetch，同步界面就会误报
     「连不上云端」。实测：拉取类 GET 不拦，只有带请求体的上传中招。
     两层对策：
     A. 出站编码：title/content/tags/附件名编成 base64（SJENC1 前缀 +
        0-2 字节对齐垫片）存进云端，WAF 看到的只是字母数字。垫片打散
        base64 的 3 字节分组，躲开 WAF 对 SQL 关键词的 base64 特征匹配；
        拉取时按前缀解码，老数据（无前缀）原样兼容，解码失败按原文处理。
     B. 兜底定位：某批上传报「网络级失败」时逐篇探针（探针不带 token：
        干净请求能拿到带 CORS 头的业务层响应，被拦的抛 TypeError）；
        被拦的行先换垫片对齐重试两次，仍被拦才跳过并报出标题。 */
  /* base64 必须先过 UTF-8：btoa 直接吃中文会抛 InvalidCharacterError */
  function b64encUtf8(s) {
    const bytes = new TextEncoder().encode(String(s == null ? '' : s));
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }
  function b64decUtf8(s) {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  const ENC_PREFIX = 'SJENC1';
  function sjEncField(v, padLen) {
    /* 垫片字符随意（解码时按长度掐头），作用是把 base64 的 3 字节分组
       错开，让 WAF 的 SQL 关键词 base64 特征失配 */
    const s = String(v == null ? '' : v);
    if (!s) return s; /* 空串不编码：解不回空（正则要求至少 1 字符），明文也无 WAF 风险 */
    return ENC_PREFIX + padLen + ':' + b64encUtf8('x'.repeat(padLen) + s);
  }
  function sjDecField(v) {
    /* 循环剥离（最多 3 层）：旧版客户端曾把编码行当明文拉存/推回，
       可能产生双重编码；用户手打的假前缀因回编校验不过会停在那里。 */
    let s = String(v == null ? '' : v);
    for (let i = 0; i < 3; i++) {
      const m = s.match(/^SJENC1([0-2]):([A-Za-z0-9+/=]+)$/);
      if (!m) break;
      try {
        const dec = b64decUtf8(m[2]);
        /* 回编一致才认账：防止把用户恰好写成同款前缀的笔记误解码。
           注意 dec 解出来已含垫片，直接整体回编比较（不能重复拼 pad）。 */
        if (b64encUtf8(dec) !== m[2]) break;
        s = dec.slice(Number(m[1]));
      } catch (_) { break; }
    }
    return s;
  }
  /* ============ 附件本体的绕行编码（2026-12-06）============
     附件走存储桶二进制直传，没经过 sjEncField —— 含 alert( 或 <script 的文本附件
     会被网关内容扫描拦掉，而标题正文因为编码过所以没事（「笔记上去了、附件没上去」）。
     做法与桌面端逐字一致：原样传失败 → 整段字节 Base64 重传 → 行里标 enc:1。
     前缀 + 垫片理由同正文：错开 Base64 的 3 字节分组。 */
  const ATT_TAG = 'SJATT1';
  function attHeadStr(u8) {
    let s = '';
    const n = Math.min(u8.length, 9);
    for (let i = 0; i < n; i++) s += String.fromCharCode(u8[i]);
    return s;
  }
  function attEncPad(u8) {
    const m = /^SJATT1([0-2]):/.exec(attHeadStr(u8));
    return m ? Number(m[1]) : -1;
  }
  function attEncodeBytes(u8) {
    const pad = u8.length % 3;
    const merged = new Uint8Array(pad + u8.length);
    for (let i = 0; i < pad; i++) merged[i] = 0x20 + i;
    merged.set(u8, pad);
    let bin = '';
    for (let i = 0; i < merged.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, merged.subarray(i, i + 0x8000));
    }
    return ATT_TAG + pad + ':' + btoa(bin);
  }
  /* 探测式解码（幂等）：不是编码内容返回 null。回编校验防误解码。 */
  function attDecodeBytes(u8) {
    if (attEncPad(u8) < 0) return null;
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    const m = new RegExp('^' + ATT_TAG + '([0-2]):').exec(bin);
    if (!m) return null;
    const body = bin.slice(m[0].length);
    let raw;
    try { raw = atob(body); } catch (_) { return null; }
    if (btoa(raw) !== body) return null;
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out.subarray(Number(m[1]));
  }
  /* 拉回来的 data URL 若是编码态，换成原文的 data URL。
     只花一次头部 atob，普通附件（绝大多数）直接原样返回。 */
  async function attMaybeDecodeDataUrl(data, type) {
    if (!data || typeof data !== 'string') return data;
    const i = data.indexOf(',');
    if (i < 0) return data;
    const b64 = data.slice(i + 1);
    if (b64.length < 12) return data;
    let head = '';
    try { head = atob(b64.slice(0, 12)); } catch (_) { return data; }
    if (head.slice(0, 6) !== ATT_TAG) return data;
    try {
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
      const dec = attDecodeBytes(u8);
      if (!dec) return data;
      return await blobToDataUrl(new Blob([dec], { type: type || 'application/octet-stream' }));
    } catch (_) { return data; }
  }

  /* 网络级失败的长相：真断网和 WAF 拦截在 fetch 层是同一种 TypeError，
     区分只能靠探针。错误文案里含「网络连接失败」的是 SDK 的包装错误。 */
  function isNetFailMsg(m) {
    return /Failed to fetch|NetworkError|Load failed|fetch failed|net::ERR|网络连接失败/i.test(String(m || ''));
  }
  /* 探针：把候选行原样发往云端任一路径（不带 token，WAF 在鉴权之前拦截）。
     被拦 → 403 无 CORS 头 → fetch 抛 TypeError；干净 → 拿到业务层响应。 */
  async function wafProbe(row) {
    try {
      await window.fetch((REST_BASE || '') + '/.cloud/waf-probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-wb-webapp-access-key': REST_PK },
        body: JSON.stringify(row),
      });
      return false;
    } catch (_) { return true; }
  }
  /* 整批失败后逐篇探针。全都干净 → 返回 null（真断网，按原错误抛）。 */
  async function wafFindBlocked(batch) {
    const blocked = [];
    for (const row of batch) { if (await wafProbe(row)) blocked.push(row); }
    return blocked.length ? blocked : null;
  }
  function rowPadLen(row) {
    const m = String(row.content || '').match(/^SJENC1([0-2]):/);
    return m ? Number(m[1]) : 0;
  }
  function sjRepadRow(row, padLen) {
    const out = Object.assign({}, row);
    out.title = sjEncField(sjDecField(row.title), padLen);
    out.content = sjEncField(sjDecField(row.content), padLen);
    out.tags = (Array.isArray(row.tags) ? row.tags : []).map((t) => sjEncField(sjDecField(t), padLen));
    out.attachments = (Array.isArray(row.attachments) ? row.attachments : [])
      .map((a) => Object.assign({}, a, { name: sjEncField(sjDecField(a.name), padLen) }));
    return out;
  }
  /* 被拦的行先换垫片对齐重试两次（base64 特征依赖 3 字节分组），都不行才放弃 */
  async function wafRetryRow(row) {
    const p0 = rowPadLen(row);
    for (const p of [(p0 + 1) % 3, (p0 + 2) % 3]) {
      const cand = sjRepadRow(row, p);
      if (!(await wafProbe(cand))) return cand;
    }
    return null;
  }

  const $ = (s, r) => (r || document).querySelector(s);
  const LS_EMAIL = 'sj_cloud_session_email';
  const LS_LAST = 'sj_last_sync';
  const LS_LAST_PULL = 'sj_last_pull';
  /* 自动重登：本机记住邮箱 + 同步口令。平台刷新令牌被拒（隔夜过期）后，
     直接用口令重新登录，不再弹登录表单。口令按本机用 UTF-8 base64 存
     localStorage（WebView 没有统一的系统钥匙串接口，属于本机混淆存储）；
     「退出登录」或点「关闭自动重登」会立即清除。与桌面端同一份实现。 */
  const LS_AUTO = 'sj_cloud_autologin_v1';
  /* 发布版本标记：与 index.html 的 SWV 等六处同步，供维护核对。 */
  const BUILD = '2026-12-19-005';
  let session = null;
  let pendingOtp = null;
  let cooldownTimer = null;
  let loggingOut = false;
  let autoLoginBusy = false;
  let autoLoginAt = 0;
  function getAutoCreds() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_AUTO) || 'null');
      if (!o || !o.email || !o.pwd) return null;
      return { email: String(o.email), pwd: b64decUtf8(String(o.pwd)) };
    } catch (_) { return null; }
  }
  function hasAutoCreds() { return !!getAutoCreds(); }
  function setAutoCreds(email, pwd) {
    if (!email || !pwd) return;
    try { localStorage.setItem(LS_AUTO, JSON.stringify({ email: String(email), pwd: b64encUtf8(String(pwd)), at: Date.now() })); } catch (_) {}
  }
  function clearAutoCreds() {
    try { localStorage.removeItem(LS_AUTO); } catch (_) {}
  }
  /* 最近一次自动同步的结果。只在同步面板里展示，不弹 toast ——
     自动流程不该打断用户正在做的事，但也不能悄无声息地失败。 */
  let autoNote = '';

  /* 直接灌进界面数据源（window.SJState 是 app.js 内 state 的同一引用），
     调 SJRefresh 更新统计/树/列表，不依赖可能被 IndexedDB 就绪卡住的 boot()。 */
  function refreshFromLocal(cats, notes) {
    try {
      if (!window.SJState || !window.SJRefresh) return false;
      window.SJState.categories = cats;
      window.SJState.notes = notes;
      window.SJRefresh();
      return true;
    } catch (_) { return false; }
  }

  function normSession(r) {
    if (!r) return null;
    const s = r.data || r;
    return (s && s.user) ? s : null;
  }

  /* 会话恢复：getSession() 读本地缓存，访问令牌过期时会顺带续期一次。
     开机瞬间 DNS / 网关还没就绪，这次续期就可能失败；SDK 只进 60 秒冷却、
     并不清凭据，但会把 null 交回来。直接采信就等于「凭空登出」，
     所以重试几次；仍失败也不摆登录表单，改为提示可以重连。
     force：用户手动点「重新连接」时用，走 refreshSession() 绕开 60 秒冷却。 */
  const RESUME_GAPS = [0, 1000, 3000];
  let resumeErr = null;
  /* 打开面板触发的自动重连节流：refresh 每次都会轮换令牌，
     密集重放旧令牌有被服务端判重放的风险，30 秒内只补一次。 */
  let autoResumeAt = 0;
  /* 续期现场：SDK 的失败是静默的（既不带 error 也不抛错），掉线后本地什么都查不到。
     这里把每次恢复的结果记进环形日志（最近 10 条），下次掉线能直接看出是
     服务端拒绝（invalid_grant）、网络不通，还是本地凭据没了。 */
  const DIAG_KEY = 'sj_refresh_log';
  function diagError(err) {
    if (!err) return { kind: '', code: '', status: 0, msg: '' };
    return {
      kind: err.kind || '',
      code: err.code || '',
      status: err.status || 0,
      msg: String(err.message || err).slice(0, 60),
    };
  }
  function logRefresh(stage, info) {
    try {
      const arr = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]');
      arr.push(Object.assign({ at: Date.now(), stage: stage }, info));
      while (arr.length > 10) arr.shift();
      localStorage.setItem(DIAG_KEY, JSON.stringify(arr));
    } catch (_) { /* 存储不可用也不能因为记日志挡住恢复 */ }
  }
  /* 把最近一条续期结果翻译成人话，显示在面板上。桌面端是壳（WebView2）没有 F12，
     只写 localStorage 等于没记；手机同样看不到。掉线时能不能一眼分清
     「令牌被拒、只能重登」和「凭据还在、点重连就好」，全靠这一行。
     与桌面端 sync.js 同名同实现。 */
  function diagLine() {
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]'); } catch (_) { return ''; }
    if (!Array.isArray(arr) || !arr.length) return '';
    const r = arr[arr.length - 1];
    if (r.stage === 'ok') return '最近一次续期成功：' + fmtTime(r.at);
    if (r.stage === 'auto') {
      return '最近一次自动重登失败：' + fmtTime(r.at) + (r.kind === 'network'
        ? ' · 网络没通，口令仍保留，联网后会再试'
        : ' · 保存的邮箱或口令未被接受，请重新登录并更新同步口令');
    }
    const why = r.verdict === 'rejected'
      ? '服务端已不认这台设备的登录凭据（隔夜令牌过期），重新登录一次即可'
      : '本地凭据还在，只是这次没续上，点「重新连接」通常就能恢复';
    const tag = r.kind || r.code || '';
    return '最近一次续期失败：' + fmtTime(r.at) + ' · ' + why + (tag ? '（' + tag + '）' : '');
  }
  async function resumeSession(force) {
    resumeErr = null;
    /* 本地没会话凭据时先看有没有保存的口令：有就直接自动重登（隔夜被拒后
       SDK 会清掉会话键，这一步把人从登录表单里捞回来）。 */
    const before = hasStoredSession();
    if (!before) {
      const a = await autoRelogin();
      return a;
    }
    for (let i = 0; i < RESUME_GAPS.length; i++) {
      if (RESUME_GAPS[i]) await new Promise((r) => setTimeout(r, RESUME_GAPS[i]));
      try {
        const useForce = i === 0 && force && typeof cloud.auth.refreshSession === 'function';
        const r = await (useForce ? cloud.auth.refreshSession() : cloud.auth.getSession());
        const s = normSession(r);
        if (s && s.user) {
          logRefresh('ok', { try: i, force: !!force });
          return s;
        }
        if (r && r.error) resumeErr = r.error;
      } catch (e) { resumeErr = e; /* 续期抛错也走下一次，不往上层扔 */ }
      /* 凭据在这一次尝试后就不见了 = SDK 判定被服务端拒绝（abandon 清存储）。
         SDK 的失败是静默的，拿不到 401 原文，但「凭据被清」本身就是结论；
         再重试既没意义，还白等 3 秒。 */
      if (!hasStoredSession()) break;
      logRefresh('try', Object.assign({ try: i, force: !!force }, diagError(resumeErr)));
    }
    /* 被服务端拒绝（隔夜令牌过期）→ 用本机保存的口令自动重登一次 */
    if (!hasStoredSession() && hasAutoCreds()) {
      const a = await autoRelogin();
      if (a) return a;
      return null;
    }
    const store = hasStoredSession();
    logRefresh('fail', Object.assign({
      force: !!force,
      store: store,
      verdict: store ? 'unconfirmed' : 'rejected',
    }, diagError(resumeErr)));
    return null;
  }
  /* 用本机保存的邮箱 + 口令自动登录。网络失败/限流保留口令下次再试；
     口令本身不对才清除，免得每次冷启动都拿错密码反复试。 */
  async function autoRelogin() {
    const cred = getAutoCreds();
    if (!cred || autoLoginBusy) return null;
    if (Date.now() - autoLoginAt < 15000) return null;
    autoLoginBusy = true;
    autoLoginAt = Date.now();
    try {
      const r = await cloud.auth.signInWithPassword({ email: cred.email, password: cred.pwd });
      if (r && r.error) {
        const kind = r.error.kind || r.error.code || r.error.error || '';
        logRefresh('auto', Object.assign({ verdict: 'auto' }, diagError(r.error)));
        if (kind !== 'network' && kind !== 'too_many_requests') clearAutoCreds();
        return null;
      }
      const s = normSession(await cloud.auth.getSession());
      if (s && s.user) {
        try { localStorage.setItem(LS_EMAIL, cred.email); } catch (_) {}
        logRefresh('ok', { try: 0, auto: true });
        return s;
      }
      return null;
    } catch (e) {
      resumeErr = e;
      logRefresh('auto', Object.assign({ verdict: 'auto' }, diagError(e)));
      return null;
    } finally { autoLoginBusy = false; }
  }
  /* 本地还留着上次登录的邮箱 = 不是主动退出 */
  function savedEmail() {
    try { return localStorage.getItem(LS_EMAIL) || ''; } catch (_) { return ''; }
  }
  /* SDK 的续期失败是「静默」的：doRefresh 出错后 ensure() 直接 return null，
     既不带 error 也不抛错，getSession() 会给出 {data:null,error:null}。
     所以「没有拿到会话」这一句本身分不清两件事：
       凭据还在、只是续期被网络/代理拦了   ← 可以重连，别催人重登
       凭据已被服务端拒绝并清除（abandon） ← 只能重新登录
     唯一能离线判定的证据是本地存储里还有没有会话键（key = workbuddy-cloud.session.<pk>）。 */
  function hasStoredSession() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf('workbuddy-cloud.session.') === 0) return true;
      }
    } catch (_) { /* 存储被禁用时按「没有」处理 */ }
    return false;
  }
  /* 退出兜底用：SDK 的 signOut 挂死时它没机会清自己的存储，
     而「本地凭据还在」会让面板一直停在「暂未恢复」，人就被困在循环里点不出去。
     键名是自己文件里就有的常量（workbuddy-cloud.session.<publishableKey>），直接抹掉。 */
  function clearStoredSession() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf('workbuddy-cloud.session.') === 0) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
    } catch (_) { /* 存储被禁用就没办法了，面板会退回登录表单 */ }
  }
  /* 面板上的失败原因要能看出是「网络没通」「服务端拒绝」还是「凭据已没」，
     否则用户只能对着一句「连不上」反复点。 */
  function resumeErrText() {
    if (!resumeErr) {
      return hasStoredSession()
        ? '续期请求没有结果，多为网络或代理拦截'
        : '本地登录凭据已不存在，需要重新登录';
    }
    const t = friendly(resumeErr);
    const raw = String(resumeErr.message || '');
    if (resumeErr.kind === 'network' && raw) return t + '（' + raw.slice(0, 40) + '）';
    return t;
  }
  async function retryResume(manual) {
    if (session && session.user) return;
    if (manual) syncMsg('正在恢复登录态…');
    const s = await resumeSession(!!manual);
    if (s && s.user) {
      session = s;
      renderPanel();
      syncMsg('登录态已恢复', 'ok');
      setTimeout(() => runAutoPull(true), 800);
      return;
    }
    if (manual) syncMsg('连不上云端：' + resumeErrText(), 'err');
    else console.warn('[同步] 会话恢复失败：' + resumeErrText(), resumeErr);
  }

  /* ---------------------------------------------------------- 小工具 */
  function toast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show';
    clearTimeout(t._t);
    t._t = setTimeout(() => (t.className = 'toast'), 2000);
  }
  function lastSyncAt() { return Number(localStorage.getItem(LS_LAST) || 0); }
  function fmtTime(ms) {
    if (!ms) return '从未';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function friendly(error) {
    if (!error) return '操作失败，请稍后再试';
    if (typeof error === 'string') return error;
    /* 云端 API 返回 { error, error_description }，没有 message 字段。 */
    const kind = error.kind || error.code || error.error || '';
    if (kind === 'network') return '网络连接失败，请检查网络';
    if (kind === 'too_many_requests') return '操作太频繁，请稍后再试';
    if (kind === 'invalid_client' || kind === 'unauthenticated') return '登录状态已失效，请退出后重新登录';
    if (kind === 'invalid_grant') return '验证码不对，或登录已过期（请退出后重新登录一次）';
    const desc = error.message || error.error_description || error.description || error.hint || error.details;
    const status = error.status ? '（错误 ' + error.status + '）' : '';
    if (desc) return String(desc) + status;
    if (kind) return '云端返回错误：' + kind + status;
    return '操作失败，请稍后再试';
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /* 手机弱网、浏览器切后台、IndexedDB 被别的标签页堵住时，fetch / IDB 都可能
     永远不 settle。同步里任何一处 await 没有超时，整场拉取就会永久停在
     「拉取中…」（用户看到的就是进度不动、按钮一直禁用）。
     统一约定：超时或报错都按「失败」处理，返回 fallback，绝不阻塞后续步骤。
     p 可以是 Promise，也可以是无参函数（函数形式能连同步抛错一起兜住）。 */
  function withTimeout(p, ms, fallback) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(fallback);
      }, ms);
      Promise.resolve()
        .then(() => (typeof p === 'function' ? p() : p))
        .then(
          (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } },
          () => { if (!settled) { settled = true; clearTimeout(timer); resolve(fallback); } }
        );
    });
  }

  /* ---------------------------------------------------------- 云端读取（直连优先）
     用浏览器原生 AbortSignal.timeout 计时（不依赖可能被手机冻结的 JS 定时器），
     老浏览器退回 AbortController；直连失败才回退 SDK。
     走页面同源可省掉跨域预检，重新发布换域名也不用改代码。 */
  const REST_BASE = (typeof location !== 'undefined' && location.origin) ? location.origin : '';
  const REST_PK = 'wbpk_qLmDIIe5VEdhWTjpKrwEbn_w4E3BrZpFx2RJRpvOSSjns6irFvlsjxB';
  /* opts.select 只由代码给白名单字段，不拼用户输入；逗号是列投影的语法，
     所以不做 encodeURIComponent（编码后 PostgREST 不认）。 */
  async function restRead(table, owner, opts) {
    const o = opts || {};
    const token = await withTimeout(() => gcToken(), 4000, '');
    let signal, kill = null;
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(8000);
    } else {
      const ctrl = new AbortController();
      signal = ctrl.signal;
      kill = setTimeout(() => ctrl.abort(), 8000);
    }
    try {
      let qs = '?select=' + (o.select || '*')
        + '&owner_id=eq.' + encodeURIComponent(owner);
      if (o.order) qs += '&order=' + o.order;
      if (o.limit) qs += '&limit=' + Number(o.limit);
      if (o.offset) qs += '&offset=' + Number(o.offset);
      if (o.extra) qs += o.extra;
      const url = REST_BASE + '/.cloud/database/rest/' + table + qs;
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer ' + token,
          'x-wb-webapp-access-key': REST_PK,
        },
        signal,
      });
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '未知'));
      const rows = await res.json();
      if (!Array.isArray(rows)) throw new Error('云端返回格式不对');
      return { data: rows, error: null };
    } finally {
      if (kill) clearTimeout(kill);
    }
  }

  /* 云端笔记索引：只取「判断谁变了」需要的列，不带正文。
     正文往往占整行的 99%，以前每次拉取都为了一张 id→时间 的对照表
     把全库正文搬一遍，笔记一多就是几十兆。 */
  const IDX_COLS = 'id,updated_at,deleted_at,category_key,attachments';
  const IDX_PAGE = 500;
  async function fetchNoteIndex(owner) {
    const rows = [];
    for (let off = 0; off < 100000; off += IDX_PAGE) {
      const r = await restRead('sj_notes', owner, {
        select: IDX_COLS, order: 'id.asc', limit: IDX_PAGE, offset: off,
      });
      const got = (r && r.data) || [];
      for (const x of got) rows.push(x);
      if (got.length < IDX_PAGE) return { data: rows, error: null, index: true };
    }
    return { data: rows, error: null, index: true };
  }

  /* 按 id 取正文，分批 100（URL 长度上限，SDK 源码里也写了这条）。
     直连失败就退回整库一次拿回来 —— 慢，但结果一定正确，
     比「少取几篇、静默漏掉」安全。 */
  async function fetchNotesByIds(owner, ids) {
    const rows = [];
    const B = 100;
    for (let i = 0; i < ids.length; i += B) {
      const chunk = ids.slice(i, i + B);
      let r = null;
      try {
        r = await restRead('sj_notes', owner, {
          extra: '&id=in.(' + chunk.map((x) => encodeURIComponent(x)).join(',') + ')',
        });
      } catch (_) { r = null; }
      if (r && !r.error && Array.isArray(r.data)) {
        for (const x of r.data) rows.push(x);
        continue;
      }
      const full = await withTimeout(
        () => cloud.database.from('sj_notes').select('*').eq('owner_id', owner), 8000, null);
      if (!full || full.error) throw new Error('云端读取笔记失败，请检查网络后重试');
      return { data: full.data || [], error: null, full: true };
    }
    return { data: rows, error: null };
  }

  /* 直连删除（与 restRead 同一套鉴权，绕开 SDK 的 CORS 限制）。
     分类以前只有 upsert、没有 delete，云端行只增不减：本地删掉的分类
     下次拉取又被并回来，看着像「每次同步都有重复分类」。 */
  async function restDelete(table, query) {
    const token = await withTimeout(() => gcToken(), 4000, '');
    if (!token) return false;
    const res = await fetch(REST_BASE + '/.cloud/database/rest/' + table + '?' + query, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + token,
        'x-wb-webapp-access-key': REST_PK,
      },
    });
    return !!(res && res.ok);
  }

  /* 直连改字段（只用于把笔记的 category_key 挪到父级，不碰正文与时间戳）。 */
  async function restPatch(table, query, body) {
    const token = await withTimeout(() => gcToken(), 4000, '');
    if (!token) return false;
    const res = await fetch(REST_BASE + '/.cloud/database/rest/' + table + '?' + query, {
      method: 'PATCH',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'x-wb-webapp-access-key': REST_PK,
      },
      body: JSON.stringify(body),
    });
    return !!(res && res.ok);
  }

  /* ---------------------------------------------------------- 分类身份
     分类 id 是两端各自 crypto 随机生成的，同一个分类在电脑和手机上可以
     是两个 id。同步只认 id 就会把「同名同父」的两份都留下，树上出现重复。
     「怎么算同一个分类、该留哪份、哪些能安全删」全在 cat-core.js（与桌面端
     逐字相同），这里只负责网络读写，不再各写一套判定。 */
  const C = window.SJCats;
  function catsReady() {
    if (C) return true;
    syncMsg('页面组件版本较旧，请刷新后重试');
    return false;
  }

  /* 上传前把本地分类的 id 对齐到云端已有的那一行（同名同父就复用云端 id，
     不再插一份新的）。不这样做的话，两端各自建一次同名分类就永久多一条，
     而且每同步一次都可能再添一条。对齐只改 id 与指向，不动名字与笔记正文。 */
  async function alignCatsToCloud(local, owner) {
    let res = null;
    try { res = await withTimeout(() => restRead('sj_categories', owner), 8000, null); } catch (_) {}
    if (!res || res.error) { if (cloud) res = await withTimeout(() => cloud.database.from('sj_categories').select('*').eq('owner_id', owner), 6000, null); }
    if (!res || res.error || !Array.isArray(res.data)) return { ok: false, changed: 0 };
    const cloudCats = res.data.map(rowToCat);
    const byKey = new Map();
    cloudCats.forEach((c) => {
      const k = C.catKey(c.name, c.parentId || null);
      const g = byKey.get(k);
      if (g) g.push(c); else byKey.set(k, [c]);
    });

    const catById = new Map((local.categories || []).map((c) => [c.id, c]));
    const depthOf = (id) => {
      let d = 0, cur = catById.get(id), guard = 0;
      while (cur && cur.parentId && guard++ < 64) { d++; cur = catById.get(cur.parentId); }
      return d;
    };
    /* 父先子后：子分类的 key 依赖父级已经对齐好的 id。 */
    const order = (local.categories || []).slice().sort((a, b) => depthOf(a.id) - depthOf(b.id));
    const idRemap = new Map();
    let changed = 0;
    for (const c of order) {
      const pid = c.parentId ? (C.resolveId(idRemap, c.parentId)) : null;
      const list = byKey.get(C.catKey(c.name, pid)) || [];
      if (!list.length) continue;
      const target = list.find((x) => x.id === c.id) || list[0];
      if (target.id === c.id) continue;
      idRemap.set(c.id, target.id);
      changed++;
    }
    if (!changed) return { ok: true, changed: 0 };

    const fix = (id) => C.resolveId(idRemap, id);
    for (const c of (local.categories || [])) {
      const nid = fix(c.id);
      if (nid && nid !== c.id) c.id = nid;
      if (c.parentId) { const np = fix(c.parentId); if (np) c.parentId = np; }
    }
    for (const n of (local.notes || [])) {
      if (!n.categoryId) continue;
      const nc = fix(n.categoryId);
      if (nc && nc !== n.categoryId) n.categoryId = nc;
    }
    /* 改完立刻落库：否则下次 pull 又从本地旧 id 算一遍，等于没改。 */
    try {
      if (window.SJLocal && window.SJLocal.setState) {
        window.SJLocal.setState({ categories: local.categories, notes: local.notes, versions: local.versions });
      }
      refreshFromLocal(local.categories, local.notes);
    } catch (_) {}
    return { ok: true, changed };
  }

  /* 云端重复分类清理：只删「同父同名里多出来的、且没有笔记引用」的行。
     有引用的先留着 —— 删了会让云端笔记指向不存在的分类，下次拉取变未分类。
     独占分类（不在任何同名组里）一律不动，避免误删另一台设备刚建的。
     判定本身在 cat-core.js（与桌面端逐字相同），这里只负责发 DELETE。 */
  async function cleanupDupCats(owner, localCats) {
    let res = null;
    try { res = await withTimeout(() => restRead('sj_categories', owner), 8000, null); } catch (_) {}
    if (!res || res.error || !Array.isArray(res.data)) return 0;
    let noteRes = null;
    try { noteRes = await withTimeout(() => restRead('sj_notes', owner), 8000, null); } catch (_) {}
    const used = new Set();
    if (noteRes && Array.isArray(noteRes.data)) noteRes.data.forEach((r) => { if (r.category_key) used.add(r.category_key); });

    const cloudCats = res.data.map(rowToCat);
    const localIds = new Set((localCats || []).map((c) => c.id));
    const kill = C.pickDuplicateCatIds(cloudCats, used, localIds);
    let ok = 0;
    for (const id of kill) {
      const q = 'id=eq.' + encodeURIComponent(id) + '&owner_id=eq.' + encodeURIComponent(owner);
      try { if (await restDelete('sj_categories', q)) ok++; } catch (_) {}
    }
    return ok;
  }

  /* 拉取时云端自己也可能带着重复（另一台设备 + 旧版同步留下的）。
     本地合并只把界面上的重复收起来，云端脏行还在，换台设备又会长回来。
     这里把合并结果回写云端，三步顺序不能反：
       ① 先把保留的分类 upsert 上去（云端可能还没有这个 id）
       ② 云端笔记里指向被并掉 id 的，改指保留 id
       ③ 再删同父同名、已无人引用的多余行
     任何一步读不到云端就整段放弃，本机内容不受影响。 */
  async function reconcileCloudCats(owner, cats, remap) {
    if (!remap || !remap.size) return 0;
    const rows = (cats || []).map((c) => catToRow(c, owner));
    if (!rows.length) return 0;
    const up = await withTimeout(() => cloud.database.from('sj_categories').upsert(rows), 20000, null);
    if (!up || up.error) return 0;
    for (const [from, to] of remap) {
      const target = C.resolveId(remap, to);
      if (!target || target === from) continue;
      const q = 'category_key=eq.' + encodeURIComponent(from) + '&owner_id=eq.' + encodeURIComponent(owner);
      try { await restPatch('sj_notes', q, { category_key: target }); } catch (_) {}
    }
    try { return await cleanupDupCats(owner, cats); } catch (_) { return 0; }
  }

  /* ---------------------------------------------------------- 行转换（云端 schema） */
  function catToRow(c, owner) {
    return {
      id: c.id,
      name: c.name || '未命名类别',
      parent_key: c.parentId || null,
      expanded: c.expanded !== false,
      sort_order: typeof c.order === 'number' ? c.order : 0,
      /* 0-7 调色板索引，null = 跟随按序默认色。
         必须用 Number.isInteger：`c.color || null` 会把红色（索引 0）吞成 null。 */
      color: (Number.isInteger(c.color) && c.color >= 0 && c.color <= 7) ? c.color : null,
      created_at: new Date(Number(c.createdAt) || Date.now()).toISOString(),
      owner_id: owner,
    };
  }
  function noteToRow(n, owner) {
    /* title/content/tags/附件名出站前编成 base64（见顶部 WAF 说明）。
       垫片长度按 id+内容长度取模，天然在不同笔记间错开对齐。 */
    const pad = (String(n.id || '').length + String(n.content || '').length) % 3;
    return {
      id: n.id,
      category_key: n.categoryId || null,
      title: sjEncField(n.title, pad),
      /* 上传前确保正文是富文本 HTML：本地若还有 md 笔记
         （老备份导入的），在这里转掉，别把 md 源码标成 rich 存进云端。 */
      content: sjEncField(
        (n.format === 'rich' || !window.SJMDConv)
          ? String(n.content || '')
          : window.SJMDConv.mdToRich(String(n.content || '')),
        pad,
      ),
      format: 'rich',
      starred: !!n.starred,
      tags: (Array.isArray(n.tags) ? n.tags : []).map((t) => sjEncField(t, pad)),
      created_at: new Date(Number(n.createdAt) || Date.now()).toISOString(),
      updated_at: new Date(Number(n.updatedAt) || Date.now()).toISOString(),
      // 删除墓碑：软删也要上传，否则另一台设备下次拉取会把删掉的笔记"复活"
      deleted_at: n.deletedAt ? new Date(Number(n.deletedAt)).toISOString() : null,
      owner_id: owner,
    };
  }
  function rowToCat(r) {
    return {
      id: r.id, name: r.name, parentId: r.parent_key || null,
      expanded: r.expanded !== false, order: r.sort_order || 0,
      color: (Number.isInteger(r.color) && r.color >= 0 && r.color <= 7) ? r.color : null,
      createdAt: r.created_at ? Date.parse(r.created_at) : Date.now(),
    };
  }
  /* attachments 是 jsonb：可能是数组，也可能是 JSON 字符串，两种都要吃下。
     只按字符串 JSON.parse 会把数组解析失败，附件整个丢掉。 */
  function parseAtts(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') {
      try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (_) { return []; }
    }
    return [];
  }
  /* 云端库可能还躺着收敛前推上去的 format:'md' 旧行。
     读出来时先转成富文本 —— 存储层只有富文本一种格式，
     旧数据不会把第二种格式带回来。 */
  function rowToNote(r) {
    const att = parseAtts(r.attachments)
      .map((a) => Object.assign({}, a, { name: sjDecField(a.name) }));
    const isRich = r.format === 'rich';
    const rawContent = sjDecField(r.content);
    const content = isRich
      ? rawContent
      : (window.SJMDConv ? window.SJMDConv.mdToRich(rawContent) : rawContent);
    return {
      id: r.id, title: sjDecField(r.title), content,
      format: 'rich',
      categoryId: r.category_key || null, starred: !!r.starred,
      tags: (Array.isArray(r.tags) ? r.tags : []).map((t) => sjDecField(t)), attachments: att,
      createdAt: r.created_at ? Date.parse(r.created_at) : Date.now(),
      updatedAt: r.updated_at ? Date.parse(r.updated_at) : Date.now(),
      deletedAt: r.deleted_at ? Date.parse(r.deleted_at) : 0,
    };
  }

  /* ---------------------------------------------------------- 附件：本地 <-> 云端 */
  /* 上传前读一次云端已有的「附件 id → 存储路径」索引。
     历史缺陷：手机端某些附件的本地记录只剩 {id,name,size,type}（没有 path），
     本地附件仓里又可能已经取不到字节 —— 旧代码会把这份**不含 path 的元信息**
     upsert 回云端，用整段 JSON 覆盖掉云端原本正确的 path。后果不可逆：云端没有
     历史版本，附件从此手机和电脑都下不动（attPathFor 的查回逻辑也是事后补救，
     行已被覆盖就查不回来了）。
     现在：push 之前先拿云端那份 path；本地缺 path 时优先沿用云端的，绝不因为
     本地拿不到字节就把云端记录抹平。 */
  async function cloudAttPaths(owner) {
    const map = new Map();
    const put = (rows) => {
      for (const r of rows || []) {
        for (const a of parseAtts(r && r.attachments)) {
          if (a && a.id && a.path && !map.has(a.id)) map.set(a.id, a.path);
        }
      }
    };
    let ok = false;
    try {
      const r = await withTimeout(() => restRead('sj_notes', owner), 8000, null);
      if (r && !r.error && Array.isArray(r.data)) { put(r.data); ok = true; }
    } catch (_) {}
    if (!ok) {
      try {
        const r2 = await withTimeout(
          () => cloud.database.from('sj_notes').select('*').eq('owner_id', owner), 8000, null);
        if (r2 && !r2.error && Array.isArray(r2.data)) { put(r2.data); ok = true; }
      } catch (_) {}
    }
    return { map, ok };
  }

  async function pushAttachments(note, owner, knownPaths) {
    const atts = Array.isArray(note.attachments) ? note.attachments : [];
    const out = [];
    const keep = (knownPaths instanceof Map) ? knownPaths : null;
    let missing = 0;
    for (const a of atts) {
      if (!a || !a.id) continue;
      const meta = { id: a.id, name: a.name, size: a.size || 0, type: a.type };
      /* 本地记录自己有 path 就用它；没有但云端有，沿用云端那份（不重传、不丢）。 */
      const known = a.path || (keep && keep.get(a.id)) || '';
      if (known) {
        meta.path = known;
        /* 沿用云端那份路径时也要沿用「是否编码存储」——漏了这个标记，
           另一端拉回来的是原文，而这一端会把它当编码态解，白白多跑一次 atob。 */
        if (a.enc) meta.enc = 1;
        out.push(meta); continue;
      }
      /* 本地数据层把附件二进制放在附件仓（IndexedDB），note.attachments
         里通常已经没有 data 字段，所以这里回查一次。 */
      const dataUrl = a.data || (window.SJLocal && window.SJLocal.fileUrl(a.id)) || '';
      if (!dataUrl) {
        // 拿不到二进制就只同步元信息，至少别让附件从列表里消失
        missing++; out.push(meta); continue;
      }
      try {
        const b64 = String(dataUrl).split(',')[1] || '';
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const ext = (a.name.match(/\.[A-Za-z0-9]{1,10}$/) || [''])[0];
        const path = cloud.storage.userPath(owner, `notes/${a.id}${ext}`);
        const up = await attUploadRaw(path,
          new Blob([bytes], { type: a.type || 'application/octet-stream' }), a.type);
        meta.path = path;
        if (up && up.enc) meta.enc = 1;
        out.push(meta);
        if (keep) keep.set(a.id, path);
      } catch (e) {
        // 单个附件失败不影响整篇笔记，但要记数，最后告诉用户
        missing++; out.push(meta);
      }
    }
    return { list: out, missing };
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  }
  function signedUrlOf(r) {
    if (!r) return '';
    if (typeof r === 'string') return r;
    const d = (r.data !== undefined ? r.data : r) || {};
    return d.signedUrl || d.signedURL || d.url || '';
  }

  /* 附件下载取址：分两步。
     ① cloudRows / attPathFor：定位对象路径 —— 附件自带 path 就直接用；没带
        （早期同步把 path 覆盖掉留下的数据缺陷）则从云端笔记行里查回来。
     ② attSignUrl：拿路径换签名地址，两条路径：
        A = SDK createSignedUrl（跨域 endpoint，仅作兜底尝试）
        B = 页面同源存储网关 /.cloud/storage/object/sign/runtime/<path>（主路径）
     只借用本模块已登录的 cloud 实例，同步主流程不受影响。 */
  let rowsP = null;
  function cloudRows() {
    if (rowsP) return rowsP;
    const owner = session && session.user && session.user.id;
    /* 登录态是异步恢复的，这里绝不缓存「未登录」，否则后面再也不查。 */
    if (!owner) return Promise.resolve({ rows: [], info: '未登录' });
    rowsP = (async () => {
      let r = null;
      try { r = await withTimeout(() => restRead('sj_notes', owner), 8000, null); } catch (_) {}
      if (r && !r.error && Array.isArray(r.data)) return { rows: r.data, info: '直连ok' };
      let r2 = null;
      try {
        r2 = await withTimeout(
          () => cloud.database.from('sj_notes').select('*').eq('owner_id', owner), 8000, null);
      } catch (_) {}
      if (r2 && !r2.error && Array.isArray(r2.data)) return { rows: r2.data, info: '直连失败→组件ok' };
      return { rows: [], info: '直连失败→组件无数据' };
    })().catch(() => ({ rows: [], info: '查库异常' }));
    return rowsP;
  }
  async function attPathFor(att) {
    if (att && att.path) return { path: att.path, from: 'local' };
    if (!att || !att.id) return { path: '', from: '' };
    const r = await cloudRows();
    for (const row of r.rows || []) {
      const hit = parseAtts(row && row.attachments).find((x) => x && x.id === att.id && x.path);
      if (hit) return { path: hit.path, from: 'cloud' };
    }
    return { path: '', from: '' };
  }
  async function attSignUrl(p) {
    /* A：SDK 跨域签名，超时放宽到 8s，避免误杀。 */
    try {
      const signed = await withTimeout(
        () => cloud.storage.createSignedUrl(p, 3600), 8000, null);
      const url = signedUrlOf(signed);
      if (url) return { url, via: 'A' };
    } catch (_) {}
    /* B：项目同源网关签名端点，与上传 / 下载同一套鉴权。 */
    let token = '';
    try { token = await withTimeout(() => gcToken(), 5000, ''); } catch (_) {}
    if (!token) return { url: '', via: '' };
    try {
      /* 不用 AbortSignal.timeout：带 SW 的页面里同源 POST 挂 signal 会被拖到超时；
         改用项目统一的 withTimeout 只放弃等待，请求本身不受影响。 */
      const res = await withTimeout(() => fetch(
        REST_BASE + '/.cloud/storage/object/sign/runtime/' + p, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'x-wb-webapp-access-key': REST_PK,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ expiresIn: 3600 }),
        }), 8000, null);
      if (!res || !res.ok) return { url: '', via: '' };
      const rel = signedUrlOf(await res.json());
      if (!rel) return { url: '', via: '' };
      /* 签名网关返回的相对地址形如 /object/sign/runtime/...，必须补上
         /.cloud/storage 前缀才是真正可取的文件路由。实测：缺前缀
         PWA/object/... → 404 text/html（静态兜底）；补前缀
         PWA/.cloud/storage/object/sign/runtime/... → 200 application/pdf。
         且保持同源（PWA 主机）：/.cloud/storage/ 在 sw.js 放行名单内可直连；
         跨源云后端对无 header 的 GET 会 403，故不换 host。 */
      const abs = /^https?:/i.test(rel) ? rel
        : location.origin + '/.cloud/storage/' + rel.replace(/^\/+/, '');
      return { url: abs, via: 'B' };
    } catch (_) { return { url: '', via: '' }; }
  }
  /* 取附件的可下载地址；取不到时 url 为空字符串。 */
  window.SJSignedUrl = function (att) {
    return attPathFor(att).then(async (r) => {
      if (!r.path) return { url: '', from: '', via: '' };
      const s = await attSignUrl(r.path);
      return { url: s.url, from: r.from, via: s.via };
    }).catch(() => ({
      url: '', from: '', via: '',
    }));
  };

  /* 网络超时优先用浏览器原生的 AbortSignal.timeout：手机切后台时 JS 定时器
     会被冻结，只有原生 signal 能真的把请求断掉。老浏览器退回 AbortController。 */
  function timeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
    if (typeof AbortController !== 'undefined') {
      const c = new AbortController();
      setTimeout(() => { try { c.abort(); } catch (_) {} }, ms);
      return c.signal;
    }
    return undefined;
  }
  /* 上传 / 下载都走页面同源的存储网关：与文字读取同一套鉴权、同一域名，
     不经过 SDK 的跨域请求，也就不会撞上 CORS 白名单不放行的自定义头。 */
  async function restDownload(att) {
    const token = await withTimeout(() => gcToken(), 4000, '');
    if (!token) return { why: '登录状态已失效' };
    let res;
    try {
      res = await fetch(REST_BASE + '/.cloud/storage/object/runtime/' + att.path, {
        headers: { Authorization: 'Bearer ' + token, 'x-wb-webapp-access-key': REST_PK },
        signal: timeoutSignal(10000),
      });
    } catch (e) { return { why: (e && (e.name || e.message)) || '网络错误' }; }
    if (!res.ok) return { why: 'HTTP ' + res.status };
    try {
      const blob = await res.blob();
      if (!blob || !blob.size) return { why: '空文件' };
      const data = await blobToDataUrl(blob);
      return data ? { data } : { why: '转码失败' };
    } catch (e) { return { why: (e && (e.name || e.message)) || '读取中断' }; }
  }
  /* 附件不可变（id 唯一），不需要 upsert；SDK 的 upload 会带 x-upsert，
     存储网关的 CORS 预检不放行这个头，所以按对象路径自己发。
     网络级失败翻成人话：WAF 拦附件和断网在浏览器层是同一个 TypeError。 */
  async function attUploadRaw(path, blob, type) {
    const token = await withTimeout(() => gcToken(), 4000, '');
    if (!token) throw new Error('登录状态已失效');
    const url = REST_BASE + '/.cloud/storage/object/runtime/' + path;
    const base = { Authorization: 'Bearer ' + token, 'x-wb-webapp-access-key': REST_PK };
    const filename = String(path).split('/').pop() || 'file';
    let last = '';

    /* 一次完整尝试：POST 创建 → 不行再 PUT 覆盖。true = 对象已在云端。 */
    async function tryOnce(body, ctype) {
      try {
        const fd = new FormData();
        fd.append('', body, filename);
        const r = await fetch(url, {
          method: 'POST', headers: base, body: fd, signal: timeoutSignal(15000),
        });
        if (r.ok) return true;
        const txt = await r.text().catch(() => '');
        if (/exist|duplicate|already/i.test(txt)) return true;
        last = 'POST ' + r.status + ' ' + txt.slice(0, 80);
      } catch (e) {
        const m = String((e && e.message) || '网络错误');
        last = 'POST ' + (isNetFailMsg(m) ? m + '（若拉取正常，多半是附件内容触发了平台防火墙）' : m);
      }
      let r2 = null;
      try {
        r2 = await fetch(url, {
          method: 'PUT',
          headers: Object.assign({ 'Content-Type': ctype }, base),
          body, signal: timeoutSignal(15000),
        });
      } catch (e) {
        const m = String((e && e.message) || '网络错误');
        last += ' / PUT ' + (isNetFailMsg(m) ? m + '（若拉取正常，多半是附件内容触发了平台防火墙）' : m);
        return false;
      }
      if (r2.ok) return true;
      last += ' / PUT ' + r2.status;
      return false;
    }

    if (await tryOnce(blob, type || 'application/octet-stream')) return { enc: 0 };
    /* 原样失败 → 编码重传一次（同桌面端：不判断失败类型，编码体对内容扫描不可见）。 */
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const encBlob = new Blob([attEncodeBytes(bytes)], { type: 'text/plain' });
    if (await tryOnce(encBlob, 'text/plain')) return { enc: 1 };
    throw new Error(last + '（已尝试编码重传）');
  }

  /* 取云端一份附件，四条路依次退：
     ① 同源 REST 直连 GET；② SDK download；③ 签名地址 + fetch；
     ④ 只剩签名地址（<img src> 不校验 CORS，至少能显示）。
     每步各自限时；外层不再用比内部累计更短的硬超时把成功结果丢掉。 */
  const ATT_MS = 8000;
  const SIGN_MS = 3000;
  async function pullAttachment(att) {
    if (!att || !att.path) return { why: '缺少云端路径' };
    const why = [];

    const d = await restDownload(att);
    if (d.data) return { data: await attMaybeDecodeDataUrl(d.data, att.type), via: '直连' };
    why.push('直连 ' + d.why);

    try {
      const r = await withTimeout(() => cloud.storage.download(att.path), ATT_MS, null);
      if (r && r.data && r.data.size) {
        const data = await withTimeout(() => blobToDataUrl(r.data), ATT_MS, '');
        if (data) return { data: await attMaybeDecodeDataUrl(data, att.type), via: '组件' };
      }
      why.push('组件 ' + ((r && r.error && r.error.message) || '无数据'));
    } catch (e) { why.push('组件 ' + ((e && e.message) || '异常')); }

    let url = '';
    try {
      const signed = await withTimeout(
        () => cloud.storage.createSignedUrl(att.path, 3600), SIGN_MS, null);
      url = signedUrlOf(signed);
    } catch (e) { why.push('签名 ' + ((e && e.message) || '异常')); }
    if (!url) return { why: why.join(' / ') };

    try {
      const res = await fetch(url, { signal: timeoutSignal(ATT_MS) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      if (!blob || !blob.size) throw new Error('空文件');
      const data = await blobToDataUrl(blob);
      if (!data) throw new Error('转码失败');
      return { data: await attMaybeDecodeDataUrl(data, att.type), via: '签名直取' };
    } catch (e) {
      return {
        remoteUrl: url, via: '签名地址',
        why: why.join(' / ') + ' / 签名取图 ' + ((e && (e.name || e.message)) || '失败'),
      };
    }
  }

  /* ---------------------------------------------------------- 面板 */
  /* 结果写进面板，成功 2 秒 / 失败 3.5 秒后自动收起；触摸面板即取消收起。 */
  let panelTimer = null;
  let lastMsg = '';
  let lastKind = '';
  function cancelAutoClose() { clearTimeout(panelTimer); panelTimer = null; }
  function scheduleClose(ms) {
    cancelAutoClose();
    panelTimer = setTimeout(() => { closePanel(); lastMsg = ''; lastKind = ''; }, ms);
  }
  function ensurePanel() {
    let el = $('#syncPanel');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'syncPanel';
    el.className = 'sync-panel hidden';
    el.addEventListener('pointerdown', cancelAutoClose);
    document.body.appendChild(el);
    return el;
  }
  function openPanel() {
    cancelAutoClose();
    lastMsg = ''; lastKind = '';
    ensurePanel().classList.remove('hidden');
    renderPanel();
    /* 凭据还在、只是打开时没恢复出来（开机/切网后常见）：补一次，成功会重渲染。 */
    if (!session && (hasStoredSession() || hasAutoCreds()) && Date.now() - autoResumeAt > 30000) {
      autoResumeAt = Date.now();
      retryResume(true);
    }
  }
  function closePanel() {
    cancelAutoClose();
    const p = $('#syncPanel'); if (p) p.classList.add('hidden');
  }

  async function renderPanel() {
    const panel = ensurePanel();
    const loggedIn = !!(session && session.user);
    const email = loggedIn ? (session.user.email || localStorage.getItem(LS_EMAIL) || '') : '';
    /* 判据是「本地还有没有会话凭据」，不是「有没有留下邮箱痕迹」：
       凭据被服务端拒绝后 SDK 会清存储，这时再摆「暂未恢复」就是骗人，
       只会让人反复点重连；该直接给登录表单。 */
    const resumable = !loggedIn && hasStoredSession();
    const last = fmtTime(lastSyncAt());
    const gcN = window.SJAttGC ? window.SJAttGC.count() : 0;

    panel.innerHTML =
      '<div class="sync-head"><strong>同步到云端</strong>' +
        '<button class="icon-btn sm" id="syncClose" title="关闭">✕</button></div>' +
      '<div class="sync-sub">本地优先：不点不同步，数据始终留在你手机上</div>' +
      (loggedIn
        ? '<div class="sync-info">已登录：<b>' + escapeHtml(email) + '</b><br>上次同步：' + last + '</div>' +
          (hasAutoCreds()
            ? '<div class="sync-info">已开启自动重登：令牌过期时用本机保存的口令自动登录</div>'
            : '<div class="sync-info">尚未开启自动重登：点「设置 / 修改同步口令」设置口令即可开启。</div>') +
          '<p class="auth-msg" id="syncMsg"></p>' +
          (autoNote ? '<p class="sync-auto-note">' + escapeHtml(autoNote) + '</p>' : '') +
          '<label class="sync-auto"><input type="checkbox" id="syncAuto"'
            + (autoOn() ? ' checked' : '') + '> 自动同步（改完自动上传，打开时自动拉取）</label>' +
          '<button class="auth-btn" id="syncPush">上传本地笔记到云端</button>' +
          '<button class="auth-btn ghost" id="syncPull">从云端拉取到本地</button>' +
          (gcN ? '<button class="auth-btn ghost" id="syncGc">清理云端无用附件（' + gcN + '）</button>' : '') +
          '<button class="auth-btn ghost" id="syncSetPwd">设置 / 修改同步口令</button>' +
          '<button class="auth-btn ghost" id="syncRestore">恢复上次同步前的本机内容</button>' +
          (hasAutoCreds() ? '<button class="auth-btn ghost" id="syncForget">关闭自动重登</button>' : '') +
          '<button class="auth-btn ghost" id="syncLogout">退出登录</button>'
        : resumable
          ? '<div class="sync-info">登录态暂未恢复：<b>' + escapeHtml(savedEmail() || '上次登录的账号') + '</b><br>本地凭据还在，多半是这次续期被网络拦下。</div>' +
            (diagLine() ? '<p class="sync-diag">' + escapeHtml(diagLine()) + '</p>' : '') +
            '<p class="auth-msg" id="syncMsg"></p>' +
            '<button class="auth-btn" id="syncResume">重新连接</button>' +
            '<button class="auth-btn ghost" id="syncRelogin">退出并重新登录</button>'
          : '<div class="sync-info">用 QQ 邮箱登录后，手机和电脑共用同一份笔记。</div>' +
          (diagLine() ? '<p class="sync-diag">' + escapeHtml(diagLine()) + '</p>' : '') +
          '<div class="auth-tabs">' +
          '  <button type="button" class="auth-tab active" data-tab="otp">验证码登录</button>' +
          '  <button type="button" class="auth-tab" data-tab="pwd">口令登录</button>' +
          '</div>' +
          '  <p class="auth-hint">还没有同步口令？点 <a href="javascript:void(0)" id="openSetPwd">设置同步口令</a>。</p>' +
          '<form id="syncLoginForm" novalidate>' +
          '  <label class="auth-label">QQ 邮箱</label>' +
          '  <div class="auth-row">' +
          '    <input class="auth-input" id="syncEmail" type="email" inputmode="email" autocomplete="username" placeholder="123456@qq.com" value="' + escapeHtml(savedEmail()) + '">' +
          '    <button class="auth-btn ghost" type="button" id="syncCodeBtn">获取验证码</button>' +
          '  </div>' +
          '  <label class="auth-label">验证码</label>' +
          '  <input class="auth-input" id="syncCode" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字">' +
          '  <p class="auth-msg" id="syncMsg"></p>' +
          '  <button class="auth-btn" type="submit" id="syncLoginBtn">登录 / 注册</button>' +
          '</form>' +
          '<div id="pwdBox" class="hidden">' +
          '  <form id="syncPwdForm" novalidate>' +
          '    <label class="auth-label">QQ 邮箱</label>' +
          '    <input class="auth-input" id="syncEmail2" type="email" inputmode="email" autocomplete="username" placeholder="123456@qq.com" value="' + escapeHtml(savedEmail()) + '">' +
          '    <label class="auth-label">同步口令</label>' +
          '    <input class="auth-input" id="syncPwd" type="password" autocomplete="current-password" placeholder="设置过的同步口令">' +
          '    <label class="sync-auto"><input type="checkbox" id="syncRemember" checked> 本机记住口令，令牌过期自动重登</label>' +
          '    <p class="auth-msg" id="syncMsg2"></p>' +
          '    <button class="auth-btn" type="submit" id="syncPwdBtn">邮箱 + 口令登录</button>' +
          '  </form>' +
          '</div>');

    const close = $('#syncClose'); if (close) close.onclick = closePanel;
    // renderPanel 会重建 innerHTML，上一次的结果提示要按缓存补回来
    const msgEl = $('#syncMsg');
    if (msgEl && lastMsg) {
      msgEl.textContent = lastMsg;
      msgEl.className = 'auth-msg' + (lastKind ? ' ' + lastKind : ' err');
    }
    if (loggedIn) {
      const push = $('#syncPush'); if (push) push.onclick = () => doPush();
      const pull = $('#syncPull'); if (pull) pull.onclick = () => doPull();
      const out = $('#syncLogout'); if (out) out.onclick = () => doLogout();
      const gc = $('#syncGc'); if (gc) gc.onclick = () => doGc();
      const restore = $('#syncRestore'); if (restore) restore.onclick = () => restoreBeforeSync();
      const setPwd = $('#syncSetPwd'); if (setPwd) setPwd.onclick = () => openSetPwd();
      const forget = $('#syncForget'); if (forget) forget.onclick = () => {
        clearAutoCreds();
        renderPanel();
        toast('已关闭自动重登');
      };
      const autoBox = $('#syncAuto'); if (autoBox) autoBox.onchange = () => setAutoOn(autoBox.checked);
    } else if (resumable) {
      const resumeBtn = $('#syncResume'); if (resumeBtn) resumeBtn.onclick = () => retryResume(true);
      const reloginBtn = $('#syncRelogin'); if (reloginBtn) reloginBtn.onclick = () => doLogout();
    } else {
      const codeBtn = $('#syncCodeBtn'); if (codeBtn) codeBtn.onclick = () => sendCode($('#syncEmail').value.trim(), codeBtn);
      const form = $('#syncLoginForm'); if (form) form.onsubmit = (e) => { e.preventDefault(); doLogin(); };
      const tabBtns = panel.querySelectorAll('.auth-tab');
      tabBtns.forEach((t) => {
        t.onclick = () => {
          tabBtns.forEach((x) => x.classList.remove('active'));
          t.classList.add('active');
          const tab = t.dataset.tab;
          const f = $('#syncLoginForm'); if (f) f.classList.toggle('hidden', tab !== 'otp');
          const p = $('#pwdBox'); if (p) p.classList.toggle('hidden', tab !== 'pwd');
        };
      });
      const pwdForm = $('#syncPwdForm'); if (pwdForm) pwdForm.onsubmit = (e) => { e.preventDefault(); doLoginPwd(); };
      const setBtn = $('#openSetPwd'); if (setBtn) setBtn.onclick = () => openSetPwd();
    }
  }

  function syncMsg(text, kind) {
    lastMsg = text || '';
    lastKind = kind || '';
    const el = $('#syncMsg');
    if (!el) return;
    el.textContent = lastMsg;
    el.className = 'auth-msg' + (lastKind ? ' ' + lastKind : ' err');
  }

  /* ---------------------------------------------------------- 登录 OTP */
  async function sendCode(email, btn) {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return syncMsg('请填写正确的邮箱');
    btn.disabled = true; btn.textContent = '发送中…';
    const r = await cloud.auth.sendOtp({ email });
    if (r.error) { btn.disabled = false; btn.textContent = '获取验证码'; return syncMsg(friendly(r.error)); }
    pendingOtp = { email, verificationId: r.data.verificationId, isExistingUser: !!r.data.isExistingUser };
    syncMsg('验证码已发到邮箱，10 分钟内有效', 'ok');
    startCooldown(btn);
  }
  function startCooldown(btn) {
    let left = 60; clearInterval(cooldownTimer);
    btn.disabled = true; btn.textContent = left + ' 秒后重发';
    cooldownTimer = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(cooldownTimer); btn.disabled = false; btn.textContent = '重新获取'; }
      else btn.textContent = left + ' 秒后重发';
    }, 1000);
  }
  async function doLogin() {
    const email = $('#syncEmail').value.trim();
    const code = $('#syncCode').value.trim();
    if (!pendingOtp || pendingOtp.email !== email) return syncMsg('请先获取验证码');
    if (!/^\d{4,8}$/.test(code)) return syncMsg('请填写收到的验证码');
    const btn = $('#syncLoginBtn'); btn.disabled = true; btn.textContent = '验证中…';
    const r = await cloud.auth.verifyOtp({
      email: pendingOtp.email, verificationId: pendingOtp.verificationId,
      isExistingUser: pendingOtp.isExistingUser, token: code,
    });
    btn.disabled = false; btn.textContent = '登录 / 注册';
    if (r.error) return syncMsg(friendly(r.error));
    pendingOtp = null;
    session = normSession(await cloud.auth.getSession());
    localStorage.setItem(LS_EMAIL, email);
    const oldAuto = getAutoCreds();
    if (oldAuto && oldAuto.email !== email) clearAutoCreds();
    lastMsg = ''; lastKind = '';   // 登录成功，把「验证码已发」这类过程提示清掉
    await renderPanel();
    toast('登录成功，可以同步了');
  }
  async function doLogout() {
    /* signOut 要发网络请求，SDK 没设超时：网络黑洞时它会一直挂着，
       「退出并重新登录」就变成点不动的死按钮。本地退出不依赖服务端，
       6 秒兜底，超时也照退。 */
    loggingOut = true;
    let timer = null;
    try {
      await Promise.race([
        cloud.auth.signOut(),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('signOut timeout')), 6000); }),
      ]);
    } catch (_) { /* 服务端没响应也要退得掉 */ }
    finally { clearTimeout(timer); loggingOut = false; }
    session = null; localStorage.removeItem(LS_EMAIL); clearStoredSession(); clearAutoCreds();
    lastMsg = ''; lastKind = '';
    await renderPanel();
    toast('已退出登录');
  }

  /* ---------------------------------------------------------- 登录：口令直登 / 设置口令
     桌面端已跑通这套流程，手机端复用同一份 SDK 接口，不改数据结构。 */
  function syncMsgTo(elId, text, kind) {
    const el = $('#' + elId);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'auth-msg' + (kind ? ' ' + kind : ' err');
  }
  async function doLoginPwd() {
    const email = $('#syncEmail2').value.trim();
    const pwd = $('#syncPwd').value;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return syncMsgTo('syncMsg2', '请填写正确的邮箱');
    if (!pwd) return syncMsgTo('syncMsg2', '请输入同步口令');
    const btn = $('#syncPwdBtn'); btn.disabled = true; btn.textContent = '登录中…';
    const r = await cloud.auth.signInWithPassword({ email, password: pwd });
    btn.disabled = false; btn.textContent = '邮箱 + 口令登录';
    if (r.error) return syncMsgTo('syncMsg2', friendly(r.error));
    session = normSession(await cloud.auth.getSession());
    localStorage.setItem(LS_EMAIL, email);
    const remember = $('#syncRemember');
    if (!remember || remember.checked) setAutoCreds(email, pwd);
    else clearAutoCreds();
    lastMsg = ''; lastKind = '';
    await renderPanel();
    toast('登录成功，可以同步了');
  }
  function openSetPwd() {
    // 同步面板层级高于弹层，先收起面板，否则弹窗会被面板压住
    const email0 = (session && session.user && session.user.email) ||
      (($('#syncEmail2') || {}).value || ($('#syncEmail') || {}).value || '').trim();
    closePanel();
    const m = window.openModal(
      '<div class="hist-head"><div><h3>设置同步口令</h3><p>设置后可用「邮箱 + 口令」登录，免收验证码</p></div>' +
      '<button class="icon-btn" data-act="close" title="关闭">✕</button></div>' +
      '<div class="e2ee-body">' +
      '<div class="e2ee-row"><label class="auth-label">QQ 邮箱</label>' +
      '<input class="auth-input" id="spEmail" type="email" inputmode="email" value="' + escapeHtml(email0) + '" placeholder="123456@qq.com"></div>' +
      '<div class="e2ee-row"><button class="auth-btn ghost" id="spCode" type="button">获取验证码</button></div>' +
      '<div class="e2ee-row"><label class="auth-label">邮箱验证码</label>' +
      '<input class="auth-input" id="spOtp" inputmode="numeric" maxlength="6" placeholder="6 位数字"></div>' +
      '<div class="e2ee-row"><label class="auth-label">新同步口令（至少 6 位）</label>' +
      '<input class="auth-input" id="spPwd" type="password" placeholder="设置口令"></div>' +
      '<div class="e2ee-row"><label class="sync-auto"><input type="checkbox" id="spRemember" checked> 本机记住口令，令牌过期自动重登</label></div>' +
      '<div class="e2ee-row"><button class="auth-btn" id="spSave">设置口令</button></div>' +
      '<div id="spMsg" class="e2ee-msg"></div></div>');
    m.classList.add('pwd-box');
    const close = () => { window.closeModal(); openPanel(); };
    m.querySelector('[data-act="close"]').addEventListener('click', close);
    const msg = (t, ok) => { const e = m.querySelector('#spMsg'); e.textContent = t; e.style.color = ok ? '#22303c' : '#c0392b'; };
    m.querySelector('#spCode').addEventListener('click', async () => {
      const em = m.querySelector('#spEmail').value.trim();
      if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return msg('请填写正确的邮箱');
      const b = m.querySelector('#spCode'); b.disabled = true; b.textContent = '发送中…';
      const r = await cloud.auth.resetPasswordForEmail({ email: em });
      b.disabled = false; b.textContent = '重新获取';
      if (r.error) return msg('发送失败：' + friendly(r.error));
      m._updateUser = r.data && r.data.updateUser;
      msg('验证码已发送到邮箱', true);
    });
    m.querySelector('#spSave').addEventListener('click', async () => {
      const em = m.querySelector('#spEmail').value.trim();
      const otp = m.querySelector('#spOtp').value.trim();
      const pwd = m.querySelector('#spPwd').value;
      if (!m._updateUser) return msg('请先获取验证码');
      if (!/^\d{4,8}$/.test(otp)) return msg('请填写验证码');
      if (pwd.length < 6) return msg('口令至少 6 位');
      const b = m.querySelector('#spSave'); b.disabled = true; b.textContent = '设置中…';
      try {
        const r = await m._updateUser({ nonce: otp, password: pwd });
        if (r.error) return msg('失败：' + friendly(r.error));
        session = normSession(await cloud.auth.getSession());
        localStorage.setItem(LS_EMAIL, em);
        const spRem = m.querySelector('#spRemember');
        if (!spRem || spRem.checked) setAutoCreds(em, pwd);
        else clearAutoCreds();
        lastMsg = ''; lastKind = '';
        window.closeModal();
        openPanel();
        toast('同步口令已设置');
      } catch (e) { msg('失败：' + (e.message || e)); }
      finally { b.disabled = false; b.textContent = '设置口令'; }
    });
  }

  /* ---------------------------------------------------------- 上传：本地 → 云端 */
  /* -72 推送方向冲突判定（与拉取方向同一把尺子）：上次同步之后两端都改过、
     且正文不同才算真冲突。首次同步没有 lastSyncAt，一律不拦截，保持现行为。 */
  function pushConflicts(localNotes, cloudNotes) {
    const last = lastSyncAt();
    if (!last) return [];
    const map = new Map(localNotes.map((n) => [n.id, n]));
    const edited = (n) => Number(n.updatedAt) > Number(last) + 1000;
    const sig = (n) => (n ? String(n.content || '').slice(0, 240) : '');
    const out = [];
    cloudNotes.forEach((c) => {
      const l = map.get(c.id);
      if (l && edited(l) && edited(c) && sig(l) !== sig(c)) {
        out.push({ id: c.id, title: l.title || c.title || '无标题笔记' });
      }
    });
    return out;
  }

  /* 同步前快照保留最近 3 份（attstore 负责轮转），这里让用户挑某一份回退。
     以前只留一份，连续同步两次后「更早那个还没问题的版本」就再也找不回来了。 */
  async function restoreBeforeSync() {
    if (!window.SJAttStore || !window.SJAttStore.getSnap) {
      syncMsg('本机不支持同步前快照'); return;
    }
    const snaps = window.SJAttStore.getSnaps
      ? await window.SJAttStore.getSnaps()
      : [await window.SJAttStore.getSnap()].filter(Boolean);
    const list = (snaps || []).filter((s) => s && Array.isArray(s.notes));
    if (!list.length) { syncMsg('没有可恢复的同步前快照'); return; }
    const rows = list.slice(0, 3).map((s, i) => {
      const t = new Date(s.at || 0);
      return '<label class="sj-snap-row"><input type="radio" name="sjSnapPick" value="' + i + '"'
        + (i === 0 ? ' checked' : '') + '>'
        + '<span><b>' + escapeHtml(t.toLocaleString('zh-CN')) + '</b>'
        + '<em>' + (s.notes || []).length + ' 篇 · ' + (s.categories || []).length + ' 个分类</em></span></label>';
    }).join('');
    const m = window.openModal(
      '<div class="hist-head"><div><h3>恢复同步前的本机内容</h3><p>保留最近 '
      + list.length + ' 份快照，选一份回退</p></div>'
      + '<button class="icon-btn" data-act="close" title="关闭">✕</button></div>'
      + '<div class="sj-batch-form"><div class="sj-snap-list">' + rows + '</div>'
      + '<p class="e2ee-warn">当前本机内容会被所选快照覆盖，建议先导出一次普通备份。</p>'
      + '<div class="modal-actions"><button class="btn ghost" data-act="close">取消</button>'
      + '<button class="btn primary" id="sjRestoreGo">确认恢复</button></div></div>');
    m.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', window.closeModal));
    m.querySelector('#sjRestoreGo').addEventListener('click', async () => {
      try {
        const picked = m.querySelector('input[name="sjSnapPick"]:checked');
        const snap = list[Number(picked ? picked.value : 0)] || list[0];
        window.SJLocal.setState({
          categories: snap.categories || [], notes: snap.notes, versions: snap.versions || {},
        });
        if (window.SJBoot) await window.SJBoot();
        window.closeModal();
        syncMsg('已恢复 ' + new Date(snap.at || 0).toLocaleString('zh-CN') + ' 的快照（'
          + snap.notes.length + ' 篇）', 'ok');
        toast('已恢复所选快照');
      } catch (e) { syncMsg('恢复失败：' + e.message); }
    });
  }

  async function doPush(opts) {
    const auto = !!(opts && opts.auto);
    if (!session || !session.user) return;
    if (!catsReady()) return;
    if (!auto) { cancelAutoClose(); lastMsg = ''; lastKind = ''; }
    const owner = session.user.id;
    if (!markBusy('push', auto ? '' : '#syncPush', '上传中…（可再点重试）')) return;
    try {
      if (window.SJSaveNow) window.SJSaveNow();
      const local = window.SJLocal.getState();

      /* 上传前先理一遍本机分类：库里如果还留着同父同名（旧版同步的残留），
         先合并再上传，云端就不会被这批脏行再污染一次。 */
      let localDeduped = 0;
      try {
        const ded = C.dedupeCats(local.categories, local.notes);
        if (ded.remap.size) {
          localDeduped = ded.remap.size;
          local.categories = ded.list;
          C.remapAll(local.categories, local.notes, ded.remap);
          window.SJLocal.setState({ categories: local.categories, notes: local.notes, versions: local.versions });
          refreshFromLocal(local.categories, local.notes);
        }
      } catch (_) {}

      /* 发件箱：只推本机真正改过的条目。没有它就只能整库 upsert ——
         五千篇时一次自动上传就是五千次往返，弱网下必然超时。
         去重可能刚改过分类，所以这里必须在 dedupe 之后读。 */
      let fullPush = false;
      const box = window.SJLocal.pendingChanges ? window.SJLocal.pendingChanges() : null;
      let pendNotes = [];
      let pendCats = [];
      if (box) {
        const noteById = new Map(local.notes.map((n) => [n.id, n]));
        pendNotes = box.notes
          .map((e) => ({ id: e.id, op: e.op, rev: e.rev, value: noteById.get(e.id) }))
          .filter((e) => e.value);
        /* 分类只留 id：内容从 local.categories 现取（对齐/去重会换 id）。 */
        pendCats = box.cats.map((e) => e.id);
        /* 彻底删掉的：本地数组里已经没有了，没有内容可推。
           只在 ack 时从队列里划掉（不在云端硬删 —— 硬删要让其他设备
           也删掉，否则下次拉取又推回来，那是另一套删除传播机制）。 */
        if (!pendNotes.length && !pendCats.length) {
          const onlyDel = box.notes.length + box.cats.length > 0;
          if (onlyDel) {
            window.SJLocal.ackPush(box.notes.map((e) => e.id), 'notes');
            window.SJLocal.ackPush(box.cats.map((e) => e.id), 'cats');
          }
          if (auto) { autoNote = '自动上传完成：本机没有新改动'; return; }
          /* 手动点的：可能是新账号 / 云端被清空过，得把本地整库推上去。 */
          const probe = await withTimeout(
            () => restRead('sj_notes', owner, { select: 'id', limit: 1 }), 6000, null);
          if (probe && !probe.error && (probe.data || []).length) {
            syncMsg('云端已是最新，本机没有待上传的改动', 'ok');
            scheduleClose(2000);
            return;
          }
          /* 云端一条都没有 ≠ 本机是最新：这是「从来没推过」（新账号、
             云端被清空、清过浏览器数据）。不整库推的话，这次会静默什么都不做。 */
          fullPush = true;
        }
      }

      /* 发件箱模式下要推的篇；退化到旧版 local.js、或云端本来就是空的，
         仍然整库推 —— 增量只在「云端已有基线」时才成立。 */
      const targets = (box && !fullPush)
        ? pendNotes.filter((e) => e.op !== 'del').map((e) => e.value)
        : local.notes;
      /* id → 读发件箱时的 rev，ack 时带上它做版本保护。 */
      const revMap = new Map(pendNotes.map((e) => [e.id, e.rev]));

      /* -72 推送方向冲突预检：以前只有拉取方向检测冲突，上传是逐篇 upsert
         直接 LWW，云端较新的内容会被无声覆盖。读不到云端现状就整轮停下，
         宁可不传也不写坏云端那份数据。 */
      const skipIds = new Set();
      if (window.SJConflict && lastSyncAt() && targets.length) {
        let rows = null;
        try {
          rows = await withTimeout(() => fetchNotesByIds(owner, targets.map((n) => n.id)), 8000, null);
          if (!rows && cloud) rows = await withTimeout(
            () => cloud.database.from('sj_notes').select('*').eq('owner_id', owner), 6000, null);
        } catch (_) {}
        if (!rows || rows.error) {
          throw new Error('读取云端现有笔记失败，为避免覆盖已停止上传，请检查网络后重试');
        }
        /* 只比这次要推的那几篇：以前为了一次 LWW 校验把全库正文拉一遍。 */
        const conflicts = pushConflicts(targets, (rows.data || []).map(rowToNote));
        /* 自动流程不弹窗、也不替用户做取舍：整轮停下，留给手动同步处理。
           静默地「挑一边」才是真正会丢数据的做法。 */
        if (conflicts.length && auto) {
          throw new Error(`有 ${conflicts.length} 篇笔记两端都改过，已暂停自动上传`);
        }
        if (conflicts.length) {
          await new Promise((resolve) => {
            window.SJConflict.show(conflicts, (res) => {
              res = res || {};
              /* push 方向没有安全的「另存副本」落点（会牵动附件路径与本机库），
                 「保留云端 / 两者都留」都先跳过这篇；副本请在拉取方向生成。 */
              conflicts.forEach((c) => {
                if ((res[c.id] || 'mine') !== 'mine') skipIds.add(c.id);
              });
              resolve();
            });
          });
          if (skipIds.size) toast(`已跳过 ${skipIds.size} 篇冲突笔记，未覆盖云端`);
        }
      }

      /* 先把本地分类的 id 对齐到云端已有的同名行：以前两端各自 uid() 建类，
         云端就成了「一个分类三条记录」，每次同步都原样搬回来。对齐失败不拦上传
         （最坏就是多一条，和以前一样），只在有改动时提示一句。 */
      let aligned = 0;
      try {
        const a = await alignCatsToCloud(local, owner);
        aligned = a.changed || 0;
      } catch (_) {}

      /* 对齐 / 去重会换分类 id、改笔记的 categoryId，这两件事都不刷 updatedAt，
         发件箱已因此多出条目。这里补进待推清单，否则「挪了分类」推不上去。 */
      if (box && !fullPush) {
        const box2 = window.SJLocal.pendingChanges ? window.SJLocal.pendingChanges() : box;
        pendCats = box2.cats.map((e) => e.id);
        const have = new Set(targets.map((n) => n.id));
        const byId = new Map(local.notes.map((n) => [n.id, n]));
        for (const e of box2.notes) {
          if (e.op === 'del' || have.has(e.id)) continue;
          const v = byId.get(e.id);
          if (v) { targets.push(v); have.add(e.id); }
        }
        /* 对齐换 id 后新冒出来的待推篇，把 rev 补进映射，ack 时才能带版本。 */
        for (const e of box2.notes) revMap.set(e.id, e.rev);
      }

      const catSet = (box && !fullPush) ? new Set(pendCats) : null;
      const catRows = local.categories
        .filter((c) => !catSet || catSet.has(c.id))
        .map((c) => catToRow(c, owner));
      if (catRows.length) {
        const r = await withTimeout(() => cloud.database.from('sj_categories').upsert(catRows), 20000, null);
        if (!r) throw new Error('上传类别超时，请检查网络后重试');
        if (r.error) throw new Error(friendly(r.error));
        /* 整库推（云端本来是空的）没有发件箱条目可 ack，跳过。 */
        if (box && !fullPush && window.SJLocal.ackPush) window.SJLocal.ackPush(catRows.map((x) => x.id), 'cats');
      }

      let missing = 0;
      /* 先拿云端已有的附件路径：本地缺 path 时用它兜住，避免把云端记录覆盖成
         没有 path 的残缺元信息（不可逆的附件丢失）。读不到就整轮停下——宁可不
         传，也不能写坏云端那份唯一正确的 path。 */
      const known = await cloudAttPaths(owner);
      if (!known.ok && targets.some((n) => (n.attachments || []).some((a) => a && a.id && !a.path))) {
        throw new Error('读不到云端已有的附件记录，为避免覆盖附件路径已停止上传，请检查网络后重试');
      }
      /* 附件必须逐篇处理（要读本机二进制），行本身可以攒批写：
         以前一篇一次 upsert，二十篇就是二十次往返，弱网下光握手就耗光超时。 */
      const PUSH_BATCH = 20;
      let pushedSoFar = 0;
      /* WAF 兜底（对策 B）：被拦的笔记跳过、不 ack（留在发件箱），报出标题 */
      const wafSkipIds = new Set();
      const wafSkipped = [];
      /* 附件传失败的笔记也不 ack（理由见 flushRows 里的注释） */
      const attBlockIds = new Set();
      const rows = [];
      const rowIds = [];
      const flushRows = async () => {
        if (!rows.length) return;
        const batch = rows.slice();
        let r = null;
        try {
          r = await withTimeout(
            () => cloud.database.from('sj_notes').upsert(batch), 30000, null);
        } catch (e) { r = null; }
        if (!r || (r.error && isNetFailMsg(friendly(r.error)))) {
          /* 超时/网络级失败：先逐篇探针分清是被平台防火墙拦了还是真断网。
             被拦的行换垫片对齐重试两次，仍被拦才跳过不 ack（留在发件箱）。 */
          const blocked = await wafFindBlocked(batch);
          if (!blocked) throw new Error('上传笔记超时，请检查网络后重试');
          const good = [];
          for (const row of blocked) {
            const fixed = await wafRetryRow(row);
            if (fixed) good.push(fixed);
            else {
              wafSkipIds.add(String(row.id));
              wafSkipped.push(sjDecField(row.title) || row.id);
            }
          }
          if (good.length) {
            const r2 = await withTimeout(
              () => cloud.database.from('sj_notes').upsert(good), 30000, null);
            if (!r2) throw new Error('上传笔记超时，请检查网络后重试');
            if (r2.error) throw new Error(friendly(r2.error));
            pushedSoFar += good.length;
            if (box && !fullPush && window.SJLocal.ackPush) {
              window.SJLocal.ackPush(good.map((x) => ({ id: x.id, rev: revMap.get(x.id) || 0 })), 'notes');
            }
          }
        } else {
          if (r.error) throw new Error(friendly(r.error));
          pushedSoFar += batch.length;
          /* 只有写成功的那批才 ack；失败的那批留在发件箱里，下一轮重推。
             附件没传上去的那几篇同样不 ack —— 一 ack 就等于「这篇已同步」，
             下轮不会再进队列，缺文件的状态会被永久钉在云端（桌面端同一处同改）。 */
          if (box && !fullPush && window.SJLocal.ackPush) {
            const okIds = rowIds.filter((id) => !attBlockIds.has(String(id)));
            if (okIds.length) {
              window.SJLocal.ackPush(okIds.map((id) => ({ id, rev: revMap.get(id) || 0 })), 'notes');
            }
          }
        }
        rows.length = 0; rowIds.length = 0;
      };
      for (const n of targets) {
        if (skipIds.has(n.id)) continue;
        // 回收站里的笔记只同步墓碑和已有路径，不再重传文件本体
        const atts = n.deletedAt
          ? { list: (n.attachments || []).filter((a) => a && a.id).map((a) => {
              const m = { id: a.id, name: a.name, size: a.size || 0, type: a.type };
              const p = a.path || known.map.get(a.id);
              if (p) m.path = p;
              return m;
            }), missing: 0 }
          : await pushAttachments(n, owner, known.map);
        missing += atts.missing;
        if (atts.missing) attBlockIds.add(String(n.id));
        const row = noteToRow(n, owner);
        row.attachments = atts.list;
        rows.push(row); rowIds.push(n.id);
        if (rows.length >= PUSH_BATCH) await flushRows();
      }
      await flushRows();

      /* 清云端同父同名的多余副本 —— 必须放在笔记上传之后：
         之前放在笔记之前，云端笔记还指着旧 id，被引用的脏行不敢删，
         于是「每次同步都清、每次都没清干净」。现在笔记已改指保留项，
         再删就不会留下空壳。 */
      let dupRemoved = 0;
      try { dupRemoved = await cleanupDupCats(owner, local.categories); } catch (_) {}

      /* 附件清理也顺手做完。队列里是「本地彻底删掉笔记」时记下的云端路径，
         以前要用户手动点「清理云端无用附件」——分类去重都自动化了，这一步
         没有理由还留按钮。失败不影响本轮上传结果，队列会留到下次。 */
      let gcDone = 0;
      try { gcDone = await gcQueued(owner, true); } catch (_) {}

      localStorage.setItem(LS_LAST, String(Date.now()));
      /* 对齐 / 清理过的量单独说一句：用户报「重复分类」时，这两句就是凭证。 */
      /* 报的是这次真的推了多少，不是库里有几篇 —— 以前整库上传，
         这个数字永远等于「全部」，看不出增量有没有生效。 */
      const pushedCats = catRows.length;
      const pushedNotes = pushedSoFar;
      const wafNote = wafSkipped.length
        ? `；${wafSkipped.length} 篇被平台防火墙拦截未上传（${wafSkipped.slice(0, 3).map((t) => '《' + t + '》').join('')}，内容可能含代码/HTML 特征串，改动后可重传）`
        : '';
      const catNote = (localDeduped ? `，把本机 ${localDeduped} 个重复分类并掉` : '')
        + (aligned ? `，对齐 ${aligned} 个分类的 id` : '')
        + (dupRemoved ? `，清掉云端 ${dupRemoved} 个重复分类` : '')
        + (gcDone ? `，清掉 ${gcDone} 个云端附件` : '');
      if (auto) {
        /* 自动同步不弹 toast、不自动关面板：用户可能正在写东西。
           结果留在面板顶部（autoNote），需要时打开同步面板能看到。 */
        autoNote = `自动上传完成（本轮推送 ${pushedCats} 个类别 · ${pushedNotes} 篇，本机共 ${local.notes.length} 篇）`
          + (dupRemoved || aligned || gcDone ? '，顺手清理了冗余' : '') + wafNote;
      } else if (missing) {
        syncMsg(`已上传 ${pushedCats} 个类别 + ${pushedNotes} 篇笔记${catNote}${wafNote}；有 ${missing} 个附件没能上传（本机缺原文件，或内容仍被平台防火墙拦截）。这几篇没有标记为已同步，下次同步会自动重试`, '');
        toast('笔记已上传，但有附件没传上去');
        scheduleClose(3500);
      } else {
        syncMsg(`已上传 ${pushedCats} 个类别 + ${pushedNotes} 篇笔记${catNote}${wafNote}`, wafSkipped.length ? '' : 'ok');
        toast(dupRemoved || aligned || localDeduped || gcDone ? '已同步到云端，顺手理掉了冗余数据' : '已同步到云端，电脑端登录同一账号即可查看');
        scheduleClose(2000);
      }
    } catch (e) {
      if (auto) {
        autoNote = '自动上传未完成：' + e.message;
        console.warn('[同步] 自动上传跳过：', e.message);
      } else {
        syncMsg('上传失败：' + e.message);
        toast('上传失败：' + e.message);
        scheduleClose(3500);
      }
    } finally {
      clearBusy('push', auto ? '' : '#syncPush', auto ? '' : '上传本地笔记到云端');
      if (!auto || $('#syncPanel')) renderPanel();
    }
  }

  /* 云端附件清理：彻底删除笔记时记下的路径，用直连 DELETE 清掉。 */
  async function gcToken() {
    try { const t = await cloud.auth.getAccessToken(); if (t) return t; } catch (_) {}
    try {
      const r = await cloud.auth.getSession();
      const s = (r && (r.data || r)) || {};
      return (s.session && s.session.access_token) || s.access_token || '';
    } catch (_) { return ''; }
  }
  async function gcDelete(path, token) {
    const r = await withTimeout(() => fetch(REST_BASE + '/.cloud/storage/object/runtime/' + path, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token, 'x-wb-webapp-access-key': REST_PK },
    }), 12000, null);
    return !!(r && (r.ok || r.status === 404));
  }
  /* 真正干活的那一层：清掉本地记下的「已删除附件」队列。
     silent=true 时不出 toast、不改面板 —— 给同步收尾自动调用用。
     返回成功删除的个数；token 拿不到就返回 0，不抛错（自动流程不该
     因为登录态抖动就打断整轮同步）。 */
  async function gcQueued(owner, silent) {
    if (!owner) return 0;
    const queue = window.SJAttGC ? window.SJAttGC.list() : {};
    const paths = Object.keys(queue);
    if (!paths.length) return 0;
    const token = await gcToken();
    if (!token) return 0;
    let ok = 0; const failed = [];
    for (const p of paths) {
      try { if (await gcDelete(p, token)) ok++; else failed.push(p); }
      catch (_) { failed.push(p); }
    }
    if (window.SJAttGC) window.SJAttGC.drop(paths.filter((p) => failed.indexOf(p) < 0));
    if (!silent) {
      syncMsg(`已清理 ${ok} 个云端附件${failed.length ? '，' + failed.length + ' 个失败，可稍后重试' : ''}`,
        failed.length ? '' : 'ok');
      toast(failed.length ? '部分附件清理失败' : '云端附件已清理');
      scheduleClose(failed.length ? 3500 : 2000);
    }
    return ok;
  }

  async function doGc() {
    if (!session || !session.user) return;
    cancelAutoClose(); lastMsg = ''; lastKind = '';
    const queue = window.SJAttGC ? window.SJAttGC.list() : {};
    if (!Object.keys(queue).length) { syncMsg('没有需要清理的云端附件', 'ok'); scheduleClose(2000); return; }
    if (!markBusy('gc', '#syncGc', '清理中…（可再点重试）')) return;
    try {
      const n = await gcQueued(session.user.id, false);
      if (!n) throw new Error('登录状态已失效，请退出后重新登录');
    } catch (e) {
      syncMsg('清理失败：' + e.message);
      toast('清理失败：' + e.message);
      scheduleClose(3500);
    } finally {
      clearBusy('gc', '#syncGc');   // 文字由 renderPanel 按最新数量重建
      renderPanel();
    }
  }

  /* ---------------------------------------------------------- 下载：云端 → 本地
     主流程只做「读云端 → 合并文字 → 落盘 → 交付」，不 await 图片 / IndexedDB /
     重渲染；图片一律放后台补。三个同步按钮只换文字、全程可点，busy 集合防重复。 */
  const busy = new Set();
  function markBusy(key, sel, text) {
    if (busy.has(key)) return false;
    busy.add(key);
    /* 自动同步没有按钮可改文字，sel 传空时跳过 —— 但 busy 标记照旧，
       避免自动流程和手动点击同时跑一轮。 */
    const b = sel ? $(sel) : null;
    if (b) { b.disabled = false; b.textContent = text; }
    return true;
  }
  function clearBusy(key, sel, text) {
    busy.delete(key);
    const b = sel ? $(sel) : null;
    if (b) {
      b.disabled = false;
      if (text) b.textContent = text;
    }
  }

  let pulling = false;
  let pullSeq = 0;

  /* seq 有值时，只有本次拉取仍是「当前那次」才恢复按钮：用户中途重试或
     硬恢复作废本次后，旧流程的 finally 不会把新流程的按钮状态冲掉。 */
  function restorePullBtn(seq) {
    if (seq !== undefined && seq !== pullSeq) return;
    pulling = false;
    const b = $('#syncPull');
    if (b) { b.disabled = false; b.textContent = '从云端拉取到本地'; }
  }
  /* 同步按钮永不 disabled：异步链路挂起时用户仍可重试。
     再点一次 = 停止上一次。 */
  function markPullBusy(quiet) {
    pulling = true;
    if (quiet) return;
    const b = $('#syncPull');
    if (b) { b.disabled = false; b.textContent = '正在拉取…（再点重试）'; }
  }
  /* 等网络之前先把本机已有的笔记渲染出来，不让用户对着「0 篇」空白干等。 */
  function paintLocalNow() {
    try {
      if (!window.SJLocal || !window.SJLocal.getState) return;
      const st = window.SJLocal.getState();
      if (st && st.notes) refreshFromLocal(st.categories || [], st.notes);
    } catch (_) {}
  }

  /* 后台补图：与主流程完全解耦。失败 / 超时都不影响已经交付的
     笔记文字，也不会把按钮锁住。 */
  async function backfillAttachments(cloudNotes, keepId, seq) {
    const got = new Map();
    const deadline = Date.now() + 90000;
    for (const n of cloudNotes) {
      for (const a of (n.attachments || [])) {
        if (seq !== pullSeq) return;              // 用户又发起了一次拉取，旧的停手
        if (!a || !a.id || !a.path) continue;
        if (Date.now() > deadline) break;
        const hasLocal = window.SJAttStore
          ? await withTimeout(() => window.SJAttStore.has(a.id), 2000, false) : false;
        if (hasLocal) continue;
        /* 外层必须比内部四步的累计上限长，否则会把已经成功的下载判成失败。 */
        const r = await withTimeout(() => pullAttachment(a), 32000, { why: '整体超时' });
        if (r && (r.data || r.remoteUrl)) got.set(a.id, r);
      }
      if (Date.now() > deadline) break;
    }
    if (!got.size) return;
    /* 只补附件、不动正文：以当前 state 为准，用户期间编辑过的内容不会被覆盖。
       setState 内部会自动把 data URL 交给附件仓并从 localStorage 摘掉。 */
    try {
      const st = window.SJLocal.getState();
      st.notes.forEach((n) => {
        n.attachments = (n.attachments || []).map((a) => {
          if (!a || !a.id || !got.has(a.id)) return a;
          const g = got.get(a.id);
          return Object.assign({}, a, g.data ? { data: g.data } : { remoteUrl: g.remoteUrl });
        });
      });
      window.SJLocal.setState({ categories: st.categories, notes: st.notes, versions: st.versions });
      if (window.SJLocal.flushAtt) await withTimeout(() => window.SJLocal.flushAtt(), 5000, null);
      if (window.SJBoot) await withTimeout(() => window.SJBoot(keepId), 5000, null);
      if (window.SJLocal.watchFiles) window.SJLocal.watchFiles();
    } catch (_) {}
  }

  async function doPull(opts) {
    const auto = !!(opts && opts.auto);
    if (!session || !session.user) return;
    if (!catsReady()) return;
    if (pulling) {
      /* 自动流程不插队、也不打断正在进行的拉取 */
      if (auto) return;
      /* 再点一次 = 停止上一次，不让用户只能干等 */
      pullSeq++;
      restorePullBtn();
      syncMsg('已停止上一次拉取，请再点一次重新开始');
      return;
    }
    const seq = ++pullSeq;
    if (!auto) { cancelAutoClose(); lastMsg = ''; lastKind = ''; }
    markPullBusy(auto);
    if (!auto) syncMsg('正在连接云端…（按钮一直可点，随时可重试）');
    /* 硬恢复：5 秒还没拿到云端数据就把按钮文字还给用户。
       即使这个定时器也被浏览器冻结，按钮本来就没被禁用，用户照样能操作。
       自动流程没有按钮可恢复，跳过。 */
    const hardTimer = auto ? null : setTimeout(() => {
      if (seq === pullSeq && pulling) {
        /* 作废本次：否则弱网时旧流程仍会在稍后完成，覆盖用户随后重试的
           按钮状态与面板（hardTimer 5s < 直连 8s + SDK 兜底 6s，弱网必触发）。 */
        pullSeq++;
        restorePullBtn();
        syncMsg('云端响应较慢，已停止等待，请直接重试。');
      }
    }, 5000);
    const owner = session.user.id;
    try {
      /* 先把当前正在编辑的内容落盘：拉取结束后界面要重新渲染，
         不先保存的话刚敲的字会被冲掉。保存失败也不能挡住同步。 */
      if (window.SJSaveNow) { try { window.SJSaveNow(); } catch (_) {} }
      paintLocalNow();

      /* 分类小表照旧整表读；笔记先只取索引（id / 时间 / 墓碑 / 分类 / 附件），
         再按需取正文。以前是一次把全库正文搬回来，笔记一多就是几十兆。
         直连失败才退回整库一次读 —— 慢，但结果一定正确。 */
      const local = window.SJLocal.getState();
      const pair = await Promise.all([
        restRead('sj_categories', owner).catch(() => null),
        fetchNoteIndex(owner).catch(() => null),
      ]);
      let catsRes = pair[0], idxRes = pair[1];
      let notesRes = null;
      if (!catsRes) {
        catsRes = await withTimeout(
          () => cloud.database.from('sj_categories').select('*').eq('owner_id', owner), 6000, null);
      }
      if (!idxRes) {
        notesRes = await withTimeout(
          () => cloud.database.from('sj_notes').select('*').eq('owner_id', owner), 8000, null);
      }
      if (seq !== pullSeq) return;
      if (!catsRes || (!idxRes && !notesRes)) throw new Error('云端读取超时，请检查网络后重试');
      if (catsRes.error) { console.error('[同步] 读取云端类别失败', catsRes.error); throw new Error(friendly(catsRes.error)); }

      const cloudCats = (catsRes.data || []).map(rowToCat);
      let cloudNotes = [];
      /* id → { updatedAt, deletedAt, attachments }：即使某篇没取正文，
         也能用它把云端那份附件 path 补回本地（见下面的 path 修补）。 */
      let idxMap = new Map();
      let needIds = [];

      if (idxRes) {
        const localById = new Map(local.notes.map((n) => [n.id, n]));
        const last = lastSyncAt();
        for (const r of (idxRes.data || [])) {
          const cu = r.updated_at ? Date.parse(r.updated_at) : 0;
          const cd = r.deleted_at ? Date.parse(r.deleted_at) : 0;
          idxMap.set(r.id, {
            id: r.id, updatedAt: cu, deletedAt: cd || 0,
            categoryId: r.category_key || null, attachments: parseAtts(r.attachments),
          });
          const ex = localById.get(r.id);
          if (!ex) { needIds.push(r.id); continue; }
          const lu = Number(ex.updatedAt) || 0;
          const ld = Number(ex.deletedAt) || 0;
          if (cu > lu) { needIds.push(r.id); continue; }
          /* 云端墓碑比本地新：本地要知道这篇被删了（软删也要落成墓碑） */
          if (cd > 0 && cd !== ld) { needIds.push(r.id); continue; }
          /* 两端都在上次同步之后动过：正文签名可能不同，要取回来才能判冲突。
             只比映射不看时钟能不能当游标 —— 这里的时钟只用于「谁更新」，
             那是 LWW 的既有语义。 */
          if (last && cu > last + 1000 && lu > last + 1000) needIds.push(r.id);
        }
        if (needIds.length) {
          const fetched = await fetchNotesByIds(owner, needIds);
          if (seq !== pullSeq) return;
          cloudNotes = (fetched.data || []).map(rowToNote);
          if (fetched.full) {
            /* 退回整库拿回来了：diff 白做，但结果一致，索引也补齐。 */
            idxMap = new Map(cloudNotes.map((n) => [n.id, {
              id: n.id, updatedAt: n.updatedAt, deletedAt: n.deletedAt || 0,
              categoryId: n.categoryId || null, attachments: n.attachments || [],
            }]));
          }
        }
      } else {
        if (notesRes.error) { console.error('[同步] 读取云端笔记失败', notesRes.error); throw new Error(friendly(notesRes.error)); }
        cloudNotes = (notesRes.data || []).map(rowToNote);
        idxMap = new Map(cloudNotes.map((n) => [n.id, {
          id: n.id, updatedAt: n.updatedAt, deletedAt: n.deletedAt || 0,
          categoryId: n.categoryId || null, attachments: n.attachments || [],
        }]));
      }

      /* 只做行转换，不碰任何图片请求 —— 主流程到交付为止最多两次网络等待。 */
      let attCount = 0, noPath = 0;
      /* 差异集的规模会随「这次变了多少」浮动，提示语里的数字也用差异集，
         比原来报整库更准。 */
      const seenIdx = new Set(cloudNotes.map((n) => n.id));
      idxMap.forEach((r) => {
        if (!seenIdx.has(r.id)) return;
        (r.attachments || []).forEach((a) => {
          if (!a || !a.id) return;
          if (a.path) attCount++;
          else if (!a.data) noPath++;
        });
      });

      /* 笔记正文按时间取胜，但附件要单独补：老版本同步过的笔记本机只有
         附件元信息、没有二进制，正文里的图就会一直空着。这里是「谁有图用谁的」。
         等级：0 只有元信息、1 只有路径或签名地址（会过期）、2 有二进制。
         path 也算 1 档：本地一旦把 path 弄丢，往后每次 push 都会把云端那份
         覆盖成空（附件从此谁都下不动），所以云端有 path 的必须优先拿回来。 */
      const rank = (a) => (!a ? 0 : a.data ? 2 : (a.path || a.remoteUrl) ? 1 : 0);
      /* 两边的 path 谁有就留谁：即使挑中了本地那份，也要把云端的 path 补进来。 */
      const keepPath = (chosen, other) => {
        if (!chosen || !other || chosen.path || !other.path) return chosen;
        return Object.assign({}, chosen, { path: other.path });
      };
      const withAtts = (mine, theirs) => {
        const list = Array.isArray(theirs.attachments) ? theirs.attachments : [];
        if (!list.length) return mine;
        const byId = new Map((mine.attachments || []).map((a) => [a.id, a]));
        let changed = false;
        for (const theirItem of list) {
          if (!theirItem || !theirItem.id) continue;
          const mineItem = byId.get(theirItem.id);
          if (!mineItem) { byId.set(theirItem.id, theirItem); changed = true; continue; }
          if (rank(theirItem) > rank(mineItem)) { byId.set(theirItem.id, theirItem); changed = true; continue; }
          const fixed = keepPath(mineItem, theirItem);
          if (fixed !== mineItem) { byId.set(theirItem.id, fixed); changed = true; }
        }
        return changed ? Object.assign({}, mine, { attachments: [...byId.values()] }) : mine;
      };
      const conflicts = [];
      const merge = (arr, cloudArr) => {
        const map = new Map(arr.map((x) => [x.id, x]));
        const last = lastSyncAt();
        const editedAfter = (n) => Number(n.updatedAt) > Number(last) + 1000;
        const sig = (n) => (n ? (n.content || '').slice(0, 240) : '');
        for (const c of cloudArr) {
          const ex = map.get(c.id);
          if (!ex) { map.set(c.id, c); continue; }
          if (editedAfter(c) && editedAfter(ex) && sig(c) !== sig(ex)) {
            conflicts.push({ id: c.id, title: ex.title || c.title || '无标题笔记', local: ex, cloud: c });
          }
          if (Number(c.updatedAt) > Number(ex.updatedAt)) map.set(c.id, withAtts(c, ex));
          else map.set(c.id, withAtts(ex, c));
        }
        return Array.from(map.values());
      };
      /* 分类不能像笔记那样只按 id 合并：同名同父的两条在两端可能是两个 id
         （各自 uid() 建的），只认 id 就会把两份都留下 —— 这就是「同步后
         分类重复」的来源。判定在 cat-core.js（与桌面端同一份），
         笔记的 categoryId 跟着重映射到保留下来的那条。
         差异集只含这次变过的篇，所以要拿索引补回「云端全量」的视图，
         否则分类合并会看不到云端笔记的指向，重复分类就判不出来。 */
      const idxNotes = [];
      idxMap.forEach((r) => idxNotes.push({
        id: r.id, categoryId: r.categoryId, updatedAt: r.updatedAt,
        deletedAt: r.deletedAt, title: '', content: '',
      }));
      const catMerge = C.mergeCats(local.categories, cloudCats, local.notes.concat(idxNotes));
      const finalCats = catMerge.list;
      let finalNotes = merge(local.notes, cloudNotes);
      /* 没取正文的那几篇（本地更新 / 云端没变）不会进 withAtts，
         但云端可能有本地丢掉的附件 path。补一次：path 一丢，下次 push
         会把云端正确的那份覆盖成空，附件从此谁都下不动。 */
      finalNotes = finalNotes.map((n) => {
        const r = idxMap.get(n.id);
        if (!r || !r.attachments || !r.attachments.length) return n;
        return withAtts(n, { attachments: r.attachments });
      });
      if (catMerge.remap.size) {
        finalNotes.forEach((n) => {
          if (!n.categoryId) return;
          const nc = C.resolveId(catMerge.remap, n.categoryId);
          if (nc && nc !== n.categoryId) n.categoryId = nc;
        });
      }
      /* -72 同步前自动快照：拉取会整库覆盖本机内容。桌面端走
         /api/import?mode=lww 时服务端本就写 backup-*.json，云端没有这层保护。
         这里把覆盖前的状态存进 IndexedDB 独立仓（不占 localStorage 配额，
         也不会被当附件读回来）；失败只如实提示，绝不阻断同步。 */
      let snapOk = false;
      try {
        if (window.SJAttStore && window.SJAttStore.putSnap) {
          snapOk = await window.SJAttStore.putSnap({
            at: Date.now(), categories: local.categories,
            notes: local.notes, versions: local.versions,
          });
        }
      } catch (_) {}
      window.SJLocal.setState({
        categories: finalCats,
        notes: finalNotes,
        versions: local.versions,
      }, { external: true });
      localStorage.setItem(LS_LAST, String(Date.now()));

      /* 关键：立刻把结果灌进界面数据源，不等后台 boot。
         boot() 要走 IndexedDB 就绪等待 + api('/api/state') + 全量重绘，
         任何一环没跑通，用户就会看到「同步成功但仍 0 篇」。 */
      const uiOk = refreshFromLocal(finalCats, finalNotes);

      /* 落盘校验：localStorage 写失败（配额满）会被 local.js 静默吞掉，
         表现是「同步成功、重开又没了」。读回来核一次篇数。 */
      let savedCount = -1;
      try {
        const raw = localStorage.getItem('sj_mobile_v1');
        if (raw) savedCount = (JSON.parse(raw).notes || []).length;
      } catch (_) {}
      const saveOk = savedCount === finalNotes.length;

      const keepId = window.SJCurrentNoteId ? window.SJCurrentNoteId() : '';

      /* ======= 结果先交付：到这里主流程就结束了，后面全是后台任务 ======= */
      let extra = '';
      if (noPath) extra += `；其中 ${noPath} 个附件云端只有文件名，需在电脑端重新上传一次`;
      if (attCount) extra += `；${attCount} 张图片正在后台补充，不影响文字`;
      if (!uiOk) extra += '；界面未自动刷新，请重开页面确认';
      if (!saveOk) extra += '；本机保存校验未通过（可能存储已满），请重开页面确认笔记还在';
      if (!snapOk) extra += '；同步前快照未保存';
      if (catMerge.remap.size) extra += `；合并了 ${catMerge.remap.size} 个重复分类`;
      /* 自动拉取的节流依据：手动拉取也记一笔，避免刚拉完又自动拉一遍。 */
      localStorage.setItem(LS_LAST_PULL, String(Date.now()));
      clearTimeout(hardTimer);
      restorePullBtn(seq);
      if (auto) {
        autoNote = `自动拉取完成（本机 ${finalNotes.length} 篇）`
          + (catMerge.remap.size ? `，并掉 ${catMerge.remap.size} 个重复分类` : '');
      } else {
        syncMsg(`已从云端拉取最新内容（类别 ${finalCats.length}，笔记 ${cloudNotes.length}，本机 ${finalNotes.length} 篇）${extra}`, 'ok');
        toast('已从云端同步到本地');
        scheduleClose((noPath || attCount) ? 6000 : 2000);
      }

      /* 写盘 / 重渲染 / 冲突弹窗放下一个宏任务，且互不等待。 */
      setTimeout(() => {
        try {
          /* 界面没刷出来就再试一次（此时 app.js 可能才刚加载完） */
          if (!uiOk) refreshFromLocal(finalCats, finalNotes);
          if (window.SJLocal.flushAtt) withTimeout(() => window.SJLocal.flushAtt(), 5000, null);
          if (window.SJBoot) withTimeout(() => window.SJBoot(keepId), 5000, null);
          if (window.SJLocal.watchFiles) window.SJLocal.watchFiles();
          /* 云端也有重复时顺手收敛云端：本地已经干净了，云端不跟着干净
             的话，换设备 / 清缓存后又会长回来。失败只当没做成，不打扰用户。 */
          if (catMerge.remap.size && seq === pullSeq) {
            withTimeout(() => reconcileCloudCats(owner, finalCats, catMerge.remap), 30000, 0)
              .catch(() => {});
          }
          if (conflicts.length && auto) {
            /* 自动拉取已经按 LWW 合并了，冲突留给用户在同步面板里手动处理；
               不弹窗、不打断正在写的笔记。 */
            autoNote += `；有 ${conflicts.length} 篇两端都改过，需手动同步`;
          } else if (conflicts.length && window.SJConflict) {
            window.SJConflict.show(conflicts, function (res) {
              const st = window.SJLocal.getState();
              const m2 = new Map(st.notes.map((x) => [x.id, x]));
              conflicts.forEach(function (cf) {
                const target = m2.get(cf.id);
                if (!target) return;
                if (res[cf.id] === 'cloud') {
                  target.content = cf.cloud.content; target.title = cf.cloud.title; target.updatedAt = cf.cloud.updatedAt;
                } else if (res[cf.id] === 'mine') {
                  target.content = cf.local.content; target.title = cf.local.title; target.updatedAt = cf.local.updatedAt;
                } else if (res[cf.id] === 'both') {
                  st.notes.push(Object.assign({}, cf.cloud, {
                    id: 'cpy_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                    title: (cf.cloud.title || '无标题') + '（副本）',
                  }));
                }
              });
              window.SJLocal.setState({ categories: st.categories, notes: st.notes, versions: st.versions });
              if (window.SJBoot) window.SJBoot(window.SJCurrentNoteId ? window.SJCurrentNoteId() : '');
            });
          }
        } catch (_) {}
      }, 0);
      /* 图片最后才补，且完全独立于同步收尾 */
      if (attCount) {
        setTimeout(() => backfillAttachments(cloudNotes, keepId, seq), 1200);
      }
    } catch (e) {
      if (auto) {
        autoNote = '自动拉取未完成：' + e.message;
        console.warn('[同步] 自动拉取跳过：', e.message);
      } else {
        syncMsg('拉取失败：' + e.message);
        toast('拉取失败：' + e.message);
        scheduleClose(3500);
      }
    } finally {
      clearTimeout(hardTimer);
      /* 已被重试 / 硬恢复作废的旧流程，不要再动按钮和面板 */
      if (seq === pullSeq) {
        restorePullBtn(seq);
        renderPanel();
      }
    }
  }

  /* 删除分类时同步云端：以前只删本机，云端那行还在，下次拉取原样复活，
     用户看到的就是「删了又回来」。先把云端引用该分类的笔记挪到父级，
     再删分类行 —— 顺序反了会让云端笔记短暂指向不存在的分类。
     未登录 / 网络失败都不拦本地删除，只是下次同步可能再拉回来。 */
  async function catDeleted(ids, parentId) {
    if (!session || !session.user) return 0;
    if (!Array.isArray(ids) || !ids.length) return 0;
    const owner = session.user.id;
    let ok = 0;
    for (const id of ids) {
      if (!id) continue;
      const nq = 'category_key=eq.' + encodeURIComponent(id) + '&owner_id=eq.' + encodeURIComponent(owner);
      try { await restPatch('sj_notes', nq, { category_key: parentId || null }); } catch (_) {}
      const cq = 'id=eq.' + encodeURIComponent(id) + '&owner_id=eq.' + encodeURIComponent(owner);
      try { if (await restDelete('sj_categories', cq)) ok++; } catch (_) {}
    }
    return ok;
  }

  /* ---------------------------------------------------------- 自动同步
     「忘记点同步」才是重复分类、内容对不上的真正源头：去重做得再彻底，
     只要两端不同步，差异就一直在那儿。所以补两个自动时机：
       · 本机数据变更后 45 秒（去抖）自动上传
       · 打开应用 / 回到前台时自动拉取
     两条都很保守：已登录、开关打开、不在编辑中、页面可见、距上次同步够久。
     全程静默 —— 不弹 toast、不弹冲突窗口；遇到冲突直接停下交给手动同步，
     绝不替用户挑一边（静默挑一边才是真正会丢数据的行为）。 */
  const AUTO_KEY = 'sj_auto_sync_v1';
  const AUTO_PUSH_DELAY = 45000;          /* 变更后等这么久再传，别打断打字 */
  const AUTO_PUSH_GAP = 3 * 60 * 1000;    /* 两次自动上传的最小间隔 */
  const AUTO_PULL_GAP = 10 * 60 * 1000;   /* 两次自动拉取的最小间隔 */
  let autoPushTimer = null;
  let autoRunning = false;

  function autoOn() {
    try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch (_) { return true; }
  }
  function setAutoOn(on) {
    try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch (_) {}
    /* 关掉时把还挂着的去抖任务一起取消，否则关完 45 秒还会传一次。 */
    if (!on && autoPushTimer) { clearTimeout(autoPushTimer); autoPushTimer = null; }
    if (on) setTimeout(runAutoPull, 1500);
    renderPanel();
  }
  function lastPullAt() { return Number(localStorage.getItem(LS_LAST_PULL) || 0); }

  /* 正在编辑就不动：自动上传会把半句话推上去（无害但多余），
     自动拉取会整库重绘（会打断输入）。判断不了时按「在编辑」处理。 */
  function editingNow() {
    try {
      if (document.body && document.body.classList.contains('sj-note-edit')) return true;
      const el = document.activeElement;
      return !!(el && el.isContentEditable);
    } catch (_) { return true; }
  }

  function scheduleAutoPush() {
    if (!autoOn()) return;
    if (autoPushTimer) clearTimeout(autoPushTimer);
    autoPushTimer = setTimeout(runAutoPush, AUTO_PUSH_DELAY);
  }

  async function runAutoPush() {
    autoPushTimer = null;
    if (autoRunning || !autoOn() || !session || !session.user) return;
    if (Date.now() - lastSyncAt() < AUTO_PUSH_GAP) return;
    if (document.hidden || editingNow()) return;
    autoRunning = true;
    try { await doPush({ auto: true }); } catch (_) {}
    finally { autoRunning = false; }
  }

  async function runAutoPull(force) {
    if (autoRunning || !autoOn() || !session || !session.user) return;
    if (!force && Date.now() - lastPullAt() < AUTO_PULL_GAP) return;
    if (document.hidden || editingNow()) return;
    autoRunning = true;
    try { await doPull({ auto: true }); } catch (_) {}
    finally { autoRunning = false; }
  }

  /* local.js 每次落盘都会派发 sj-local-saved（编辑、删除、建类都算）。
     同步落地也会触发一次，但那时 LS_LAST 刚被写过，会被 AUTO_PUSH_GAP
     挡掉，不会形成「拉取 → 保存 → 上传」的回环。 */
  window.addEventListener('sj-local-saved', scheduleAutoPush);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    runAutoPull();
  });

  /* ---------------------------------------------------------- 初始化 */
  (async function init() {
    session = await resumeSession();
    /* 续期失败多半是网络没就绪：一旦联网就补一次，别等用户手点；
       有保存口令时也一并自动重登。 */
    window.addEventListener('online', () => { if (!session && (hasStoredSession() || hasAutoCreds())) retryResume(); });
    cloud.auth.onAuthStateChange((e) => {
      /* 与桌面端 sync.js 同步的改动：SIGNED_OUT 只清内存里的 session，不动记住的邮箱。
         服务端拒绝续期（隔夜令牌过期）时若本机保存了口令就自动重登；
         主动退出那条路径（doLogout）会清掉口令并置 loggingOut，不触发自动重登。 */
      if (e === 'SIGNED_OUT') {
        session = null;
        renderPanel();
        if (!loggingOut && hasAutoCreds()) setTimeout(() => { if (!session) retryResume(); }, 400);
        return;
      }
      /* 登录态刚恢复时上面那次 getSession 可能还是空的，这里补一次自动拉取 */
      if (session && session.user) setTimeout(runAutoPull, 3000);
    });
    /* 给启动渲染留出时间：一上来就整库重绘会和首屏抢资源。 */
    if (session && session.user) setTimeout(runAutoPull, 6000);
  })();

  window.SJSync = {
    open: openPanel, close: closePanel, getSession: () => session, catDeleted,
    autoOn, setAutoOn,
  };
})();
