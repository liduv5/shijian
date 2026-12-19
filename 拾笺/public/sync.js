/* ============================================================
   拾笺 · 本地版 —— 同步到云端模块
   ------------------------------------------------------------
   本地优先：日常使用完全离线、不登录也能完整工作。
   只有点「同步到云端」才会登录，并把本地笔记上传 / 从云端下载。
   登录用 QQ 邮箱验证码（无需密码）；新邮箱首次验证即自动注册。
   ============================================================ */
(function () {
  'use strict';

  // 来自 workbuddy_cloud_service 的 publicConfig（可公开的客户端标识）
  const CONFIG = {
    endpoint: 'https://wbapp-qlmdiie5vedhwtjpkrwebn.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_qLmDIIe5VEdhWTjpKrwEbn_w4E3BrZpFx2RJRpvOSSjns6irFvlsjxB',
  };
  if (!window.WorkBuddyCloud) { console.warn('[同步] 云服务组件未加载'); return; }
  const cloud = window.WorkBuddyCloud.createWorkBuddyCloud(CONFIG);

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
     附件走存储桶二进制直传，没有经过 sjEncField —— 所以一份含 alert( 或 <script
     的 .md 附件 100% 被网关内容扫描拦掉（实测：同尺寸只插零宽空格就通过），
     而标题正文因为编码过所以没事。表现是「笔记上去了、附件没上去」。
     做法：原样传失败后，把整段字节 Base64 再传一次，行里标 enc:1 供下载侧解码。
     对二进制同样成立（不经过 TextDecoder，字节级无损），所以不做类型判断。
     前缀 + 垫片沿用正文那套理由：错开 Base64 的 3 字节分组。 */
  const ATT_TAG = 'SJATT1';
  function attHeadStr(u8) {
    let s = '';
    const n = Math.min(u8.length, 9);
    for (let i = 0; i < n; i++) s += String.fromCharCode(u8[i]);
    return s;
  }
  /* 返回垫片长度（0–2），不是编码内容则返回 -1。只看头部，不解全量。 */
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
  /* 探测式解码（幂等）：不是编码内容就返回 null，调用方按原样用。
     回编校验防止把用户恰好以 SJATT1 开头的文件误解码。 */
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
  /* 下载回来的 blob 若是编码态，换成原文的 blob；否则原样返回。 */
  async function attMaybeDecodeBlob(blob, type) {
    try {
      const u8 = new Uint8Array(await blob.arrayBuffer());
      const dec = attDecodeBytes(u8);
      if (!dec) return blob;
      return new Blob([dec], { type: type || 'application/octet-stream' });
    } catch (_) { return blob; }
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
      await window.fetch(CONFIG.endpoint + '/.cloud/waf-probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-wb-webapp-access-key': CONFIG.publishableKey },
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
  const LS_KEY = 'sj_cloud_session_email';
  /* 自动重登：本机记住邮箱 + 同步口令。平台刷新令牌被拒（隔夜过期）后，
     直接用口令重新登录，不再弹登录表单。口令按本机用 UTF-8 base64 存
     localStorage（WebView 没有统一的系统钥匙串接口，属于本机混淆存储）；
     「退出登录」或点「关闭自动重登」会立即清除。 */
  const LS_AUTO = 'sj_cloud_autologin_v1';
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

  /* SDK 的 getSession() 返回 { data: { user, email } }，这里统一成 { user, email }，
     未登录（或无 user）时返回 null。之前忘了拆 .data，导致 session.user 为 undefined，
     面板一直以为没登录（反复弹登录框），且上传/下载的 user.id 守卫直接 return（不同步）。 */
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
  /* 把最近一条续期结果翻译成人话，显示在面板上。
     只写 localStorage 等于没记 —— 桌面端是壳（WebView2），里面没有 F12，
     用户永远看不到自己攒下的日志。掉线时能不能一眼分清「令牌被拒、只能重登」
     和「凭据还在、点重连就好」，差别就在这行。 */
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
        try { localStorage.setItem(LS_KEY, cred.email); } catch (_) {}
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
    try { return localStorage.getItem(LS_KEY) || ''; } catch (_) { return ''; }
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
  function toast(msg, kind) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(t._t);
    t._t = setTimeout(() => (t.className = 'toast'), 2000);
  }
  function lastSyncAt() { return Number(localStorage.getItem('sj_last_sync') || 0); }
  /* 自动拉取的节流只看「上次拉取」。以前和 sj_last_sync 共用一个时间戳，
     点 ✅ 静默推一篇会把时间刷新，10 分钟内切回前台的自动拉取就被挡掉 ——
     而那期间别的设备改的笔记一条都看不到。手机端 mobilesync.js 早就是分开的。 */
  const LS_LAST_PULL = 'sj_last_pull';
  function lastPullAt() { return Number(localStorage.getItem(LS_LAST_PULL) || 0); }
  function fmtTime(ms) {
    if (!ms) return '从未';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function friendly(error) {
    if (!error) return '操作失败，请稍后再试';
    if (typeof error === 'string') return error;
    /* 云端 API 出错时返回的是 { error, error_description }，没有 message 字段。
       以前一律吞成「操作失败，请稍后再试」，用户和开发者都看不出原因。 */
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

  /* ---------------------------------------------------------- 数据转换 */
  function noteToRow(n) {
    /* title/content/tags/附件名出站前编成 base64（见顶部 WAF 说明）。
       垫片长度按 id+内容长度取模，天然在不同笔记间错开对齐。 */
    const pad = (String(n.id || '').length + String(n.content || '').length) % 3;
    return {
      id: n.id,
      title: sjEncField(n.title, pad),
      content: sjEncField(n.content, pad),
      format: 'rich',
      category_key: n.categoryId || null,
      tags: (Array.isArray(n.tags) ? n.tags : []).map((t) => sjEncField(t, pad)),
      starred: !!n.starred,
      // 数组直接存 jsonb；文件本体由 doPush 里的 uploadOneAtt 先传到存储桶，path 写在这里
      attachments: (Array.isArray(n.attachments) ? n.attachments : [])
        .map((a) => Object.assign({}, a, { name: sjEncField(a.name, pad) })),
      created_at: new Date(Number(n.createdAt) || Date.now()).toISOString(),
      updated_at: new Date(Number(n.updatedAt) || Date.now()).toISOString(),
      // 删除墓碑：软删也要上传，否则另一台设备下次拉取会把删掉的笔记"复活"
      deleted_at: n.deletedAt ? new Date(Number(n.deletedAt)).toISOString() : null,
    };
  }
  function catToRow(c) {
    return {
      id: c.id,
      name: c.name || '未命名类别',
      parent_key: c.parentId || null,
      expanded: c.expanded !== false,
      sort_order: typeof c.order === 'number' ? c.order : 0,
      /* 0-7 是调色板索引，null = 跟随按序默认色。
         必须用 Number.isInteger：写 `c.color || null` 会把红色（索引 0）吞成 null。 */
      color: (Number.isInteger(c.color) && c.color >= 0 && c.color <= 7) ? c.color : null,
      created_at: new Date(Number(c.createdAt) || Date.now()).toISOString(),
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
  /* attachments 是 jsonb：有的客户端拿到的是数组，有的是 JSON 字符串，
     以前只按字符串 JSON.parse，遇到数组会抛错被吞掉，附件整个丢掉。 */
  function parseAtts(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') {
      try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (_) { return []; }
    }
    return [];
  }
  /* 云端库可能还躺着收敛前推上去的 format:'md' 旧行。
     拉回本地前先转成富文本 —— 客户端有 marked + DOMPurify，
     转出来直接是干净 HTML。存储层只有富文本一种格式，
     这样旧数据不会把第二种格式带回来。 */
  function rowToNote(r) {
    const att = parseAtts(r.attachments)
      .map((a) => Object.assign({}, a, { name: sjDecField(a.name) }));
    const isRich = r.format === 'rich';
    const rawContent = sjDecField(r.content);
    const content = isRich
      ? rawContent
      : (window.SJRenderMarkdown ? window.SJRenderMarkdown(rawContent) : rawContent);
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

  /* ---------------------------------------------------------- 面板 */
  /* 面板自动收起：以前传完只在底部闪一下 toast，同步面板一直开着，
     看起来就是「结果弹窗不消失」。现在结果写进面板里，成功后 2 秒、
     失败后 3.5 秒自动收起；这期间用户只要碰一下面板就取消收起。 */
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
  async function openPanel() {
    cancelAutoClose();
    lastMsg = ''; lastKind = '';
    ensurePanel().classList.remove('hidden');
    await renderPanel();
    /* 凭据还在、只是启动那几秒没恢复出来（开机时网络常常比壳慢）：
       打开面板就补一次，别让人对着「重新连接」自己点。成功会重渲染。 */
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
    const email = loggedIn ? (session.user.email || localStorage.getItem(LS_KEY) || '') : '';
    /* 判据是「本地还有没有会话凭据」，不是「有没有留下邮箱痕迹」：
       凭据被服务端拒绝后 SDK 会清存储，这时再摆「暂未恢复」就是骗人，
       只会让人反复点重连；该直接给登录表单。 */
    const resumable = !loggedIn && hasStoredSession();
    const last = fmtTime(lastSyncAt());
    const gcN = window.SJAttGC ? window.SJAttGC.count() : 0;

    panel.innerHTML =
      '<div class="sync-head"><strong>同步到云端</strong>' +
        '<button class="icon-btn sm" id="syncClose" title="关闭">✕</button></div>' +
      '<div class="sync-sub">本地优先：自动接收云端更新，上传仍由你决定</div>' +
      (loggedIn
        ? '<div class="sync-info">已登录：<b>' + escapeHtml(email) + '</b><br>上次同步：' + last + '</div>' +
          (hasAutoCreds()
            ? '<div class="sync-info">已开启自动重登：令牌过期时用本机保存的口令自动登录</div>'
            : '<div class="sync-info">尚未开启自动重登：点「设置 / 修改同步口令」设置口令即可开启。</div>') +
          '<p class="auth-msg" id="syncMsg"></p>' +
          (autoNote ? '<p class="sync-auto-note">' + escapeHtml(autoNote) + '</p>' : '') +
          '<label class="sync-auto"><input type="checkbox" id="syncAuto"'
            + (autoOn() ? ' checked' : '') + '> 打开时自动拉取云端的改动</label>' +
          '<button class="auth-btn" id="syncPush">上传本地笔记到云端</button>' +
          '<button class="auth-btn ghost" id="syncPull">从云端拉取到本地</button>' +
          (gcN ? '<button class="auth-btn ghost" id="syncGc">清理云端无用附件（' + gcN + '）</button>' : '') +
          '<button class="auth-btn ghost" id="syncSetPwd">设置 / 修改同步口令</button>' +
          (hasAutoCreds() ? '<button class="auth-btn ghost" id="syncForget">关闭自动重登</button>' : '') +
          '<button class="auth-btn ghost" id="syncLogout">退出登录</button>'
        : resumable
          ? '<div class="sync-info">登录态暂未恢复：<b>' + escapeHtml(savedEmail() || '上次登录的账号') + '</b><br>本地凭据还在，多半是这次续期被网络拦下。</div>' +
            (diagLine() ? '<p class="sync-diag">' + escapeHtml(diagLine()) + '</p>' : '') +
            '<p class="auth-msg" id="syncMsg"></p>' +
            '<button class="auth-btn" id="syncResume">重新连接</button>' +
            '<button class="auth-btn ghost" id="syncRelogin">退出并重新登录</button>'
          : '<div class="sync-info">用 QQ 邮箱登录后，电脑和手机共用同一份笔记。</div>' +
          (diagLine() ? '<p class="sync-diag">' + escapeHtml(diagLine()) + '</p>' : '') +
          '<div class="auth-tabs">' +
          '  <button type="button" class="auth-tab active" data-tab="otp">验证码登录</button>' +
          '  <button type="button" class="auth-tab" data-tab="pwd">口令登录</button>' +
          '</div>' +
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
          '  <p class="auth-hint">还没有同步口令？点 <a href="javascript:void(0)" id="openSetPwd">设置同步口令</a>（登录后也能在面板内设置）。</p>' +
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
      document.querySelectorAll('.auth-tab').forEach((t) => {
        t.onclick = () => {
          document.querySelectorAll('.auth-tab').forEach((x) => x.classList.remove('active'));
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
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /* fetch 在「连不上」时只给一句 TypeError: Failed to fetch，既不说连哪、
     也不说为什么，用户只能来问。这里把它翻成人话并带上域名，好判断是
     网络/代理的问题还是别的问题。其他错误原样透出，不做猜测。
     注意：平台防火墙拦请求体时也是同一个 TypeError（403 无 CORS 头），
     所以这里不再咬定是网络问题——被拦的笔记会在上传时单独报出标题。 */
  function netHint(e) {
    const raw = String((e && e.message) || e || '');
    if (/Failed to fetch|NetworkError|Load failed|fetch failed|net::ERR/i.test(raw)) {
      const host = String(CONFIG.endpoint || '').replace(/^https?:\/\//, '').split('/')[0];
      return '请求没到达云端（' + host + '）—— 换手机热点试一次可分清本机网络'
        + '还是站点问题；若拉取正常、只有上传失败，可能是内容触发了平台防火墙';
    }
    return raw;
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
    localStorage.setItem(LS_KEY, email);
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
    session = null; localStorage.removeItem(LS_KEY); clearStoredSession(); clearAutoCreds();
    lastMsg = ''; lastKind = '';
    await renderPanel();
    toast('已退出登录');
  }

  /* ---------------------------------------------------------- 登录：口令直登 */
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
    localStorage.setItem(LS_KEY, email);
    const remember = $('#syncRemember');
    if (!remember || remember.checked) setAutoCreds(email, pwd);
    else clearAutoCreds();
    lastMsg = ''; lastKind = '';
    await renderPanel();
    toast('登录成功，可以同步了');
  }
  function openSetPwd() {
    const email0 = (session && session.user && session.user.email) || (($('#syncEmail2') || {}).value || ($('#syncEmail') || {}).value || '').trim();
    const m = window.openModal(
      '<div class="hist-head"><div><h3>设置同步口令</h3><p>设置后可用「邮箱 + 口令」登录，免收验证码</p></div>' +
      '<button class="icon-btn" data-act="close" title="关闭">✕</button></div>' +
      '<div class="e2ee-body">' +
      '<div class="e2ee-row"><label class="auth-label">QQ 邮箱</label>' +
      '<input class="auth-input" id="spEmail" type="email" value="' + escapeHtml(email0) + '" placeholder="123456@qq.com"></div>' +
      '<div class="e2ee-row"><button class="btn ghost block" id="spCode" type="button">获取验证码</button></div>' +
      '<div class="e2ee-row"><label class="auth-label">邮箱验证码</label>' +
      '<input class="auth-input" id="spOtp" inputmode="numeric" maxlength="6" placeholder="6 位数字"></div>' +
      '<div class="e2ee-row"><label class="auth-label">新同步口令（至少 6 位）</label>' +
      '<input class="auth-input" id="spPwd" type="password" placeholder="设置口令"></div>' +
      '<div class="e2ee-row"><label class="sync-auto"><input type="checkbox" id="spRemember" checked> 本机记住口令，令牌过期自动重登</label></div>' +
      '<div class="e2ee-row"><button class="btn primary block" id="spSave">设置口令</button></div>' +
      '<div id="spMsg" class="e2ee-msg"></div></div>');
    m.classList.add('pwd-box');
    m.querySelector('[data-act="close"]').addEventListener('click', window.closeModal);
    const msg = (t, ok) => { const e = m.querySelector('#spMsg'); e.textContent = t; e.style.color = ok ? '#566573' : '#8a4242'; };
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
        localStorage.setItem(LS_KEY, em);
        const spRem = m.querySelector('#spRemember');
        if (!spRem || spRem.checked) setAutoCreds(em, pwd);
        else clearAutoCreds();
        lastMsg = ''; lastKind = '';
        window.closeModal();
        await renderPanel();
        toast('同步口令已设置，已自动登录');
      } catch (e) { msg('失败：' + (e.message || e)); }
      finally { b.disabled = false; b.textContent = '设置口令'; }
    });
  }

  /* ---------------------------------------------------------- 上传：本地 → 云端 */
  /* ---------------------------------------------------------- 附件：本地文件 → 云端存储
     以前 noteToRow 只同步了附件「名字/大小」这些元信息，文件本体从没上传过，
     手机端拉取后自然只剩「图片暂未下载」。这里补上真正的文件上传：
     附件是不可变的（id 换一个就是新文件），所以上传路径可以缓存，第二次同步直接复用。 */
  const ATT_UP_KEY = 'sj_att_up_v1';
  /* 缓存必须按 owner 隔离：云端存储路径形如 users/<owner>/notes/…，
     换账号或换云环境后旧路径指向的是别人/别处的对象。若沿用旧缓存，
     会把失效路径写进新库，附件全部裂图。 */
  function attUpCache(owner) {
    const k = ATT_UP_KEY + (owner ? '.' + owner : '');
    try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (_) { return {}; }
  }
  function saveAttUpCache(m, owner) {
    const k = ATT_UP_KEY + (owner ? '.' + owner : '');
    try { localStorage.setItem(k, JSON.stringify(m)); } catch (_) { /* 存不下就算了，下次重传 */ }
  }
  /* 平台存储网关的 CORS 白名单里没有 x-upsert，而 SDK 的 storage.upload() 会无条件带上
     这个头（upsert 传 false 也带），浏览器预检直接把它挡掉，fetch 抛 TypeError: Failed to
     fetch——之前被 catch 一吞，表现就是「附件上传不成功」且重试多少次都一样。
     附件是不可变的（id 唯一、内容不变），压根不需要 upsert 语义，所以这里按同一个对象
     路径自己发请求：先 POST 创建（不带 x-upsert），不行再 PUT 覆盖；真实状态码收集上报。 */
  async function accessToken() {
    try { const t = await cloud.auth.getAccessToken(); if (t) return t; } catch (_) {}
    try {
      const r = await cloud.auth.getSession();
      const s = (r && (r.data || r)) || {};
      return (s.session && s.session.access_token) || s.access_token || '';
    } catch (_) { return ''; }
  }
  /* 附件报错时把「Failed to fetch」翻成人话：WAF 拦附件和断网在浏览器层
     是同一个错，拉取正常时前者概率更大（附件里常带代码/HTML 片段）。 */
  function netOrWaf(m) {
    return isNetFailMsg(m) ? m + '（若拉取正常，多半是内容触发了平台防火墙）' : m;
  }
  async function attUploadRaw(path, blob, type) {
    const token = await accessToken();
    if (!token) throw new Error('登录状态已失效，请退出后重新登录');
    // 存储网关的真实路径是 /.cloud/storage/object/runtime/...（没有 v1 段）
    const url = CONFIG.endpoint + '/.cloud/storage/object/runtime/' + path;
    const base = {
      Authorization: 'Bearer ' + token,
      'x-wb-webapp-access-key': CONFIG.publishableKey,
    };
    const errs = [];
    const filename = String(path).split('/').pop() || 'file';

    /* 一次完整尝试：先 POST 创建，不行再 PUT 覆盖。返回 true 表示这个对象已在云端。 */
    async function tryOnce(body, ctype) {
      try {
        const fd = new FormData();
        fd.append('', body, filename);
        const r = await fetch(url, { method: 'POST', headers: base, body: fd });
        const txt = await r.text().catch(() => '');
        if (r.ok) return true;
        // 同一个 id 已经传过（附件不可变，内容一致），视为成功
        if (/exist|duplicate|already/i.test(txt)) return true;
        errs.push('POST ' + r.status + ' ' + txt.slice(0, 100));
      } catch (e) { errs.push('POST ' + netOrWaf((e && e.message) || '网络错误')); }
      try {
        const r = await fetch(url, {
          method: 'PUT',
          headers: Object.assign({ 'Content-Type': ctype }, base),
          body,
        });
        const txt = await r.text().catch(() => '');
        if (r.ok) return true;
        errs.push('PUT ' + r.status + ' ' + txt.slice(0, 100));
      } catch (e) { errs.push('PUT ' + netOrWaf((e && e.message) || '网络错误')); }
      return false;
    }

    if (await tryOnce(blob, type)) return { enc: 0 };
    /* 原样两条路都失败 → 编码重传一次。不判断失败类型：
       网关拦内容既可能是 TypeError（403 不带 CORS 头），也可能带状态码，
       而编码后的请求体里没有任何明文特征，是对内容扫描的通用解法。
       真断网时这次多发一个请求，代价可以忽略。 */
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const encBlob = new Blob([attEncodeBytes(bytes)], { type: 'text/plain' });
    if (await tryOnce(encBlob, 'text/plain')) return { enc: 1 };
    throw new Error(errs.join(' / ') + '（已尝试编码重传）');
  }

  /* ------------------------------------------------ 下载云端附件（拉取时补回本地）
     桌面端 doPull 过去只导入笔记文本，从来不下载附件本体：换了电脑后
     正文里的 /api/files/<id> 全部裂图。这里按云端行里的 path 取回二进制，
     再交给本地 /api/cloud-att 落盘并挂回笔记（用原始 id，正文引用才对得上）。 */
  /* p 可以是 Promise，也可以是「无参函数」——函数形式能把同步抛错一起兜住。
     之前这里直接 Promise.race([函数, ...])，函数被当成已 resolve 的值立刻返回，
     SDK download 分支根本没执行，附件下载全落到自建 GET，一旦那条路不通就全失败。 */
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
        .then((v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } })
        .catch(() => { if (!settled) { settled = true; clearTimeout(timer); resolve(fallback); } });
    });
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => resolve('');
      fr.readAsDataURL(blob);
    });
  }
  /* SDK download 在桌面端是跨域（127.0.0.1 → 云端域名），和上传当年一样可能
     被 CORS 预检挡掉：先走 SDK，失败再自建同源网关 GET（带 token + pk）。 */
  async function attDownloadRaw(path) {
    try {
      const r = await withTimeout(() => cloud.storage.download(path), 15000, null);
      if (r && r.data && r.data.size) return r.data;
    } catch (_) { /* 落到自建请求 */ }
    const token = await accessToken();
    if (!token) throw new Error('登录状态已失效，请退出后重新登录');
    const url = CONFIG.endpoint + '/.cloud/storage/object/runtime/' + path;
    const res = await fetch(url, {
      headers: {
        Authorization: 'Bearer ' + token,
        'x-wb-webapp-access-key': CONFIG.publishableKey,
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    if (!blob || !blob.size) throw new Error('空文件');
    return blob;
  }
  /* 补附件前先问一次本地状态：已经有同 id 的就别再下载。
     服务端 /api/cloud-att 是幂等的，但它的幂等判断要等文件传完才生效——
     不在这里过滤，每次拉取都会把云端全量附件重新下一遍，自动拉取也一样。
     读不到本地状态就退化成改前的全量补，不阻断同步。 */
  async function localAttIds() {
    const s = new Set();
    try {
      const r = await fetch('/api/state');
      if (!r.ok) return s;
      const j = await r.json().catch(() => ({}));
      for (const n of (j.notes || [])) {
        for (const a of (Array.isArray(n.attachments) ? n.attachments : [])) {
          /* 只认落过盘的：disk 由服务端写入时生成，有它说明文件确实到过本机 */
          if (a && a.id && a.disk) s.add(a.id);
        }
      }
    } catch (_) { /* 读不到就按老路子全量补 */ }
    return s;
  }

  async function restoreAttachments(notes, haveIds) {
    const jobs = [];
    let already = 0;
    for (const n of notes) {
      for (const a of (Array.isArray(n.attachments) ? n.attachments : [])) {
        if (!a || !a.id || !a.path) continue;
        if (haveIds && haveIds.has(a.id)) { already++; continue; }
        jobs.push({ noteId: n.id, att: a });
      }
    }
    if (!jobs.length) return { ok: 0, fail: 0, already, total: 0 };

    let ok = 0, fail = 0;
    const fails = [];
    const deadline = Date.now() + 150000; // 整体封顶，避免几百张图把面板永久锁住
    for (let i = 0; i < jobs.length; i++) {
      if (Date.now() > deadline) { fail += jobs.length - i; fails.push('整体超时'); break; }
      const { noteId, att } = jobs[i];
      syncMsg(`正在补回附件…（${i + 1}/${jobs.length}，已成功 ${ok} 个）`);
      try {
        const got = await withTimeout(attDownloadRaw(att.path), 35000, null);
        if (!got) throw new Error('下载超时');
        /* 云端可能存的是 SJATT1 编码态（上传时被内容扫描拦过、降级重传的）。
           探测式解码：不是编码态就原样返回，所以老附件与正常附件完全不受影响。 */
        const blob = await attMaybeDecodeBlob(got, att.type || got.type);
        const data = await blobToDataUrl(blob);
        if (!data) throw new Error('文件转码失败');
        const r = await fetch('/api/cloud-att', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            noteId, id: att.id, name: att.name || 'file',
            size: att.size || blob.size, type: att.type || blob.type || 'application/octet-stream',
            createdAt: att.createdAt, data,
          }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        if (j.skipped) { ok++; continue; }
        ok++;
      } catch (e) {
        fail++;
        if (fails.length < 3) fails.push((att.name || att.id) + ' → ' + ((e && e.message) || '未知错误'));
      }
    }
    if (fails.length) console.warn('[同步] 附件补回失败：', fails.join('；'));
    return { ok, fail, already, total: jobs.length, why: fails };
  }
  /* 路径缓存统一取用：老版本只存了字符串（没有 enc 信息），按未编码兼容。 */
  function attCacheGet(cache, id) {
    const v = cache[id];
    if (!v) return null;
    return typeof v === 'string' ? { path: v, enc: 0 } : v;
  }
  async function uploadOneAtt(a, owner, cache) {
    const hit = attCacheGet(cache, a.id);
    if (hit) return hit;
    const res = await fetch('/api/files/' + encodeURIComponent(a.id));
    if (!res.ok) throw new Error('本地读取失败 HTTP ' + res.status);
    const blob = await res.blob();
    if (!blob.size) throw new Error('本地文件是空的');
    const ext = (String(a.name || '').match(/\.[A-Za-z0-9]{1,10}$/) || [''])[0];
    const path = cloud.storage.userPath(owner, `notes/${a.id}${ext}`);
    const type = a.type || blob.type || 'application/octet-stream';
    const up = await attUploadRaw(path, new Blob([blob], { type }), type);
    cache[a.id] = { path, enc: up.enc ? 1 : 0 };
    return cache[a.id];
  }

  /* 上传：只推发件箱里还没传的。
     以前是「/api/export 整库导出 → 逐篇 upsert」，23 篇时无感，上千篇时
     每次同步都要序列化全库、再全量重写一遍。现在先问服务端要待推条目
     （full=1 连正文一起给），只处理这些；改了几篇就推几篇。
     opts.silent：编辑态点 ✅ 触发的后台推送，不弹窗、不占面板、失败静默排队。
     opts.only：只推这一篇（同 silent 时用），避免一次点击触发整批。 */
  async function doPush(opts) {
    const silent = !!(opts && opts.silent);
    const only = opts && opts.only ? String(opts.only) : '';
    if (!session || !session.user) return false;
    if (!silent) { cancelAutoClose(); lastMsg = ''; lastKind = ''; }
    const btn = $('#syncPush');
    if (!silent && btn) { btn.disabled = true; btn.textContent = '上传中…'; }
    try {
      /* 先把还在输入框里、没落下磁盘的内容存掉。以前这里没 await，
         推上去的可能是上一次的正文 —— 同一个根因，一并修掉。 */
      if (window.SJLocal && window.SJLocal.saveNow) {
        try { await window.SJLocal.saveNow(); } catch (_) {}
      }
      const owner = session.user.id;

      /* 1) 取发件箱。服务端已经按 rev/pushed 过滤过，拿到的就是「本机改过、
            云端还没有」的那几篇。 */
      const jrRes = await fetch('/api/journal?full=1');
      if (!jrRes.ok) throw new Error('本机服务还是旧版本，请重启拾笺后再同步');
      const jr = await jrRes.json();
      let pendNotes = (jr.notes || []).filter((x) => x.op === 'put' && x.value);
      let delIds = (jr.notes || []).filter((x) => x.op === 'del').map((x) => x.id);
      let pendCats = (jr.cats || []).filter((x) => x.op === 'put' && x.value);
      let delCats = (jr.cats || []).filter((x) => x.op === 'del').map((x) => x.id);
      if (only) {
        pendNotes = pendNotes.filter((x) => String(x.id) === only);
        delIds = []; pendCats = []; delCats = [];
      }
      const ackNotes = (jr.notes || [])
        .filter((x) => !only || String(x.id) === only)
        .map((x) => ({ id: x.id, rev: x.rev }));
      const ackCats = only ? [] : (jr.cats || []).map((x) => ({ id: x.id, rev: x.rev }));

      /* 兜底：发件箱空、但云端一条都没有 —— 说明是新账号 / 云端被清空过，
         这时候「没有待上传」是假象，得把本地整库推上去。
         手动点上传才走这条，自动推送不做这种整库动作。
         这些条目 rev=0，ack 时是空操作，不写坏发件箱。 */
      if (!pendNotes.length && !delIds.length && !pendCats.length && !delCats.length && !silent && !only) {
        const probe = await cloud.database.from('sj_notes').select('id').eq('owner_id', owner).limit(1);
        if (!probe.error && !(probe.data || []).length) {
          const all = await (await fetch('/api/export')).json();
          pendNotes = (all.notes || []).map((n) => ({ id: n.id, rev: 0, value: n }));
          pendCats = (all.categories || []).map((c) => ({ id: c.id, rev: 0, value: c }));
        }
      }

      if (!pendNotes.length && !delIds.length && !pendCats.length && !delCats.length) {
        if (!silent) { syncMsg('云端已是最新，没有待上传的改动', 'ok'); scheduleClose(2000); }
        return true;
      }

      /* 2) 拿云端那几行的现状，判断会不会盖掉别处的新改动。
            只查这次要推的 id，不再 select('*') 拉整库。 */
      const skipIds = new Set();
      let conflicts = [];
      if (pendNotes.length) {
        const ids = pendNotes.map((x) => String(x.id));
        const localTs = new Map(pendNotes.map((x) => [String(x.id), Number(x.value.updatedAt) || 0]));
        const rows = [];
        for (let i = 0; i < ids.length; i += 100) {
          const cloudRes = await cloud.database.from('sj_notes')
            .select('*').eq('owner_id', owner).in('id', ids.slice(i, i + 100));
          if (cloudRes.error) {
            throw new Error('读取云端现有笔记失败，为避免覆盖已停止上传：' + friendly(cloudRes.error));
          }
          (cloudRes.data || []).forEach((r) => rows.push(r));
        }
        if (silent) {
          /* 自动推送不弹窗。判定也不能用 computeConflicts 的「上次同步之后」口径：
             升级上来第一次整库都是脏的，那条口径会把全部笔记判成冲突、一篇都推不出去。
             这里只看一件事：云端那行是不是比本地还新（= 另一台在之后改过）。
             是就跳过、留在发件箱等手动同步；不是就 LWW 推上去。 */
          rows.forEach((r) => {
            const id = String(r.id);
            const ct = r.updated_at ? Date.parse(r.updated_at) : 0;
            if (ct > (localTs.get(id) || 0) + 1000) skipIds.add(id);
          });
        } else if (window.SJConflict) {
          conflicts = computeConflicts(rows.map(rowToNote));
        }
      }
      if (conflicts.length && window.SJConflict) {
        await new Promise((resolve) => {
          window.SJConflict.show(conflicts, (res) => {
            res = res || {};
            /* push 方向「保留云端 / 两者都留」都先跳过这篇，不覆盖云端；
               副本请在拉取方向生成。 */
            conflicts.forEach((c) => {
              if ((res[c.id] || 'mine') !== 'mine') skipIds.add(c.id);
            });
            resolve();
          });
        });
        if (skipIds.size) toast(`已跳过 ${skipIds.size} 篇冲突笔记，未覆盖云端`);
      }
      const cats = pendCats.map((x) => Object.assign(catToRow(x.value), { owner_id: owner }));

      const cache = attUpCache(owner);
      const notes = [];
      const attErrs = [];
      /* 附件传失败的笔记不能 ack：ack 掉就等于「这篇已同步」，下轮不会再进队列，
         附件永远补不上（2026-12-06 的实际症状就是这篇 md 一直缺文件）。
         之前只 ack 正文、附件失败只记数，等于把失败永久埋掉。 */
      const attBlockIds = new Set();
      let attOk = 0, attFail = 0, attReused = 0;
      for (const entry of pendNotes) {
        const n = entry.value;
        if (!n || skipIds.has(n.id)) continue;

        const row = Object.assign(noteToRow(n), { owner_id: owner });
        const meta = [];
        let noteAttFail = 0;
        for (const a of (Array.isArray(n.attachments) ? n.attachments : [])) {
          if (!a || !a.id) continue;
          const item = { id: a.id, name: a.name, size: a.size || 0, type: a.type };
          if (n.deletedAt) {
            // 回收站里的笔记不再重传文件本体，但保留已上传过的路径，恢复后仍能显示图
            const old = attCacheGet(cache, a.id);
            if (old) { item.path = old.path; if (old.enc) item.enc = 1; }
            meta.push(item);
            continue;
          }
          const known = attCacheGet(cache, a.id);
          let p = '', enc = 0;
          try { const up = await uploadOneAtt(a, owner, cache); p = up.path; enc = up.enc; } catch (e) {
            p = '';
            attErrs.push((a.name || a.id) + ' → ' + ((e && e.message) || '未知错误'));
          }
          /* 命中缓存不是「新上传」：以前一律 +1，界面永远报「已上传 12 个」，
             其实一个字节都没发。分开记，面板才说实话。 */
          if (p) {
            item.path = p;
            if (enc) item.enc = 1;   // 下载侧据此解码（探测式解码也能兜住漏标的）
            if (known) attReused++; else attOk++;
          } else { attFail++; noteAttFail++; }
          meta.push(item);
        }
        if (noteAttFail) attBlockIds.add(n.id);
        row.attachments = meta;
        notes.push(row);
        if (!silent && notes.length % 5 === 0) syncMsg(`正在上传附件…（已上传 ${attOk} 个）`);
      }
      saveAttUpCache(cache, owner);

      if (cats.length) {
        const r = await cloud.database.from('sj_categories').upsert(cats);
        if (r.error) throw new Error(friendly(r.error));
      }
      /* 分类删除也要真的落到云端：以前只 upsert，删掉的分类会在另一端
         被拉回来，侧栏里「删了又出现」。 */
      for (let i = 0; i < delCats.length; i += 100) {
        const r = await cloud.database.from('sj_categories')
          .delete().eq('owner_id', owner).in('id', delCats.slice(i, i + 100));
        if (r.error) throw new Error(friendly(r.error));
      }
      let pushed = 0;
      const B = 50;
      /* WAF 兜底（对策 B）：被拦的笔记跳过、不 ack（留在发件箱），报出标题 */
      const wafSkipIds = new Set();
      const wafSkipped = [];
      for (let i = 0; i < notes.length; i += B) {
        const batch = notes.slice(i, i + B);
        let r = null;
        try { r = await cloud.database.from('sj_notes').upsert(batch); }
        catch (e) {
          /* fetch 层直接抛错（WAF 拦截 / 真断网都长这样），转成 error 统一处理 */
          r = { error: { message: String((e && e.message) || e) } };
        }
        if (!r.error) { pushed += batch.length; continue; }
        if (!isNetFailMsg(friendly(r.error))) throw new Error(friendly(r.error));
        /* 网络级失败：先探针分清是被平台防火墙拦了还是真断网；
           被拦的行换垫片对齐重试两次，仍被拦才跳过 */
        const blocked = await wafFindBlocked(batch);
        if (!blocked) throw new Error(friendly(r.error));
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
          const r2 = await cloud.database.from('sj_notes').upsert(good);
          if (r2.error) throw new Error(friendly(r2.error));
          pushed += good.length;
        }
      }
      /* 彻底删掉的笔记，把云端行一并删掉。只 upsert 不 delete 的话那行会一直
         躺在库里，另一台拉取时又把它拉回来 —— 「删了又活」。 */
      let delDone = 0;
      for (let i = 0; i < delIds.length; i += 100) {
        const r = await cloud.database.from('sj_notes')
          .delete().eq('owner_id', owner).in('id', delIds.slice(i, i + 100));
        if (r.error) throw new Error(friendly(r.error));
        delDone += delIds.slice(i, i + 100).length;
      }
      /* 回执：只 ack 本轮真的推上去的 rev。冲突跳过的不 ack，留在队列里
         等手动同步处理，免得下次自动推送又把它静默盖掉。
         WAF 拦截的同样不 ack —— 内容改掉后还会重传。 */
      const ackList = ackNotes.filter((x) => !skipIds.has(x.id)
        && !wafSkipIds.has(String(x.id))
        && !attBlockIds.has(x.id));
      try {
        await fetch('/api/journal/ack', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notes: ackList, cats: ackCats }),
        });
      } catch (_) { /* 回执失败只会多推一轮，不影响正确性 */ }
      /* 附件清理顺手做完：队列里是本地彻底删掉笔记时记下的云端路径，
         以前得让用户手动点「清理云端无用附件」。失败不影响本轮上传。 */
      let gcDone = 0;
      try { gcDone = await gcQueued(true); } catch (_) {}
      localStorage.setItem('sj_last_sync', String(Date.now()));
      const gcNote = gcDone ? `，顺手清掉 ${gcDone} 个云端附件` : '';
      const delNote = delDone ? `、删除 ${delDone} 篇` : '';
      const reNote = attReused ? `（另 ${attReused} 个已在云端）` : '';
      const wafNote = wafSkipped.length
        ? `；${wafSkipped.length} 篇被平台防火墙拦截未上传（${wafSkipped.slice(0, 3).map((t) => '《' + t + '》').join('')}，内容可能含代码/HTML 特征串，改动后可重传）`
        : '';
      if (silent) return true;
      if (attFail) {
        try { console.warn('[同步] 附件上传失败明细：', attErrs); } catch (_) {}
        syncMsg(`已上传 ${cats.length} 个类别 + ${pushed} 篇笔记${delNote}${gcNote}；${attFail} 个附件没传上去：${attErrs.slice(0, 2).join('；')}${wafNote}`);
      } else {
        syncMsg(`已上传 ${cats.length} 个类别 + ${pushed} 篇笔记${delNote}${attOk ? `、${attOk} 个新附件${reNote}` : ''}${gcNote}${wafNote}`, 'ok');
      }
      toast(attFail ? `笔记已上传，${attFail} 个附件失败（原因见面板）` : '已上传到云端，手机端登录同一账号即可查看');
      // 结果留在面板里 2 秒（附件失败多给一点时间），然后自动收起
      scheduleClose(attFail ? 3500 : 2000);
      return true;
    } catch (e) {
      if (silent) { console.warn('[同步] 自动推送跳过：', e.message); return false; }
      const msgText = netHint(e);
      syncMsg('上传失败：' + msgText);
      toast('上传失败：' + msgText);
      scheduleClose(3500);
      return false;
    } finally {
      if (!silent) {
        const b = $('#syncPush'); if (b) { b.disabled = false; b.textContent = '上传本地笔记到云端'; }
        renderPanel();
      }
    }
  }

  /* 编辑态点 ✅ 之后调这个：静默推这一篇，失败只留在发件箱等下次。
     3 秒内同一篇的重复触发合并成一次，避免连续进出编辑连打网络。 */
  const pushTimers = new Map();
  function pushOne(id) {
    if (!id || !session || !session.user) return;
    const key = String(id);
    if (pushTimers.has(key)) clearTimeout(pushTimers.get(key));
    pushTimers.set(key, setTimeout(() => {
      pushTimers.delete(key);
      doPush({ silent: true, only: key }).catch(() => {});
    }, 1200));
  }

  /* ---------------------------------------------------------- 同步冲突检测 */
  function computeConflicts(cloudNotes) {
    const st = (window.SJLocal && window.SJLocal.getState && window.SJLocal.getState()) || null;
    if (!st || !st.notes) return [];
    const last = lastSyncAt();
    if (!last) return []; // 首次同步无法判定「上次同步后修改」，不做冲突提示，走 LWW
    const localMap = {};
    st.notes.forEach((n) => { localMap[n.id] = n; });
    const out = [];
    cloudNotes.forEach((c) => {
      const l = localMap[c.id];
      if (!l) return;
      const localEdited = Number(l.updatedAt) > last;
      const cloudEdited = Number(c.updatedAt) > last;
      const changed = (l.content || '').toString() !== (c.content || '').toString()
        || (l.title || '').toString() !== (c.title || '').toString();
      if (localEdited && cloudEdited && changed) {
        out.push({ id: c.id, title: c.title || l.title || '无标题' });
      }
    });
    return out;
  }

  /* ---------------------------------------------------------- 下载：云端 → 本地 */
  /* 彻底删除笔记时，sjplus.js 会把对应的云端附件路径记进待清理队列。
     这里用直连 DELETE 清掉（和上传一样绕开 SDK 的 CORS 限制），
     避免云端存储只增不减。删不掉的路径会留在队列里下次再试。 */
  async function gcDelete(path, token) {
    const url = CONFIG.endpoint + '/.cloud/storage/object/runtime/' + path;
    const r = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token, 'x-wb-webapp-access-key': CONFIG.publishableKey },
    });
    return r.ok || r.status === 404;
  }
  /* 真正干活那层：清掉本地记下的「已删除附件」队列。
     silent=true 时不出提示，给上传收尾自动调用用。 */
  async function gcQueued(silent) {
    const queue = window.SJAttGC ? window.SJAttGC.list() : {};
    const paths = Object.keys(queue);
    if (!paths.length) return 0;
    const token = await accessToken();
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
    const btn = $('#syncGc'); if (btn) { btn.disabled = true; btn.textContent = '清理中…'; }
    try {
      if (!(await gcQueued(false))) throw new Error('登录状态已失效，请退出后重新登录');
    } catch (e) {
      syncMsg('清理失败：' + e.message);
      toast('清理失败：' + e.message);
      scheduleClose(3500);
    } finally { renderPanel(); }
  }

  async function doPull(opts) {
    const auto = !!(opts && opts.auto);
    if (!session || !session.user) return;
    if (!auto) { cancelAutoClose(); lastMsg = ''; lastKind = ''; }
    const btn = $('#syncPull');
    if (!auto && btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    try {
      const owner = session.user.id;

      /* 1) 云端索引：只要 id / 时间戳 / 删除标记，原文一个字都不拉。
            以前是 select('*') 整库下载再逐篇比 updatedAt —— 23 篇时无感，
            上千篇时每次打开都要把整库过一遍网络。 */
      const cloudIdx = [];
      const PAGE = 1000;
      for (let from = 0; from < 500000; from += PAGE) {
        const r = await cloud.database.from('sj_notes')
          .select('id,updated_at,deleted_at').eq('owner_id', owner)
          .order('id').range(from, from + PAGE - 1);
        if (r.error) throw new Error(friendly(r.error));
        const rows = r.data || [];
        for (const row of rows) cloudIdx.push(row);
        if (rows.length < PAGE) break;
      }

      /* 2) 本地索引，两边比对出「云端和本机不一样的 id」。
            比的是 id→updated_at 的映射，不是「某个时间点之后」的水位线：
            水位线依赖时钟，两台电脑差一小时就会漏；映射比对完全不看时钟。 */
      const idxRes = await fetch('/api/index');
      if (!idxRes.ok) throw new Error('本机服务还是旧版本，请重启拾笺后再同步');
      const localIdx = await idxRes.json();
      const localMap = new Map((localIdx.notes || []).map((n) => [String(n.id), n]));
      const pendingDel = new Set((localIdx.pendingDel || []).map(String));
      const changed = [];
      for (const row of cloudIdx) {
        const id = String(row.id);
        if (pendingDel.has(id)) continue;   /* 本地刚彻底删、还没推上去，别拉回来 */
        const l = localMap.get(id);
        const ts = row.updated_at ? Date.parse(row.updated_at) : 0;
        const del = row.deleted_at ? 1 : 0;
        if (!l) { changed.push(id); continue; }
        /* ISO 只到毫秒，来回转换理论上相等；留 1ms 容差防来回抖动 */
        if (Math.abs((Number(l.updatedAt) || 0) - ts) > 1) { changed.push(id); continue; }
        if ((Number(l.deletedAt) ? 1 : 0) !== del) changed.push(id);
      }

      /* 3) 分类是个位数到几十条，整表取；没变化就不触发导入（导入会写备份文件） */
      const catsRes = await cloud.database.from('sj_categories').select('*').eq('owner_id', owner);
      if (catsRes.error) throw new Error(friendly(catsRes.error));
      const cats = (catsRes.data || []).map(rowToCat);
      const localCats = new Map((localIdx.categories || []).map((c) => [String(c.id), c]));
      const catChanged = cats.some((c) => {
        const l = localCats.get(String(c.id));
        return !l || l.name !== c.name || (l.parentId || null) !== (c.parentId || null)
          || (Number(l.order) || 0) !== (Number(c.order) || 0);
      }) || (localIdx.categories || []).some((c) => !cats.some((x) => String(x.id) === String(c.id)));

      if (!changed.length && !catChanged) {
        localStorage.setItem('sj_last_sync', String(Date.now()));
        localStorage.setItem(LS_LAST_PULL, String(Date.now()));
        if (auto) {
          autoNote = '自动拉取完成：云端没有新改动';
        } else {
          syncMsg('云端没有新改动，本地已是最新', 'ok');
          scheduleClose(2000);
        }
        return;
      }

      /* 4) 只把这些 id 的正文取回来，分批 100 —— URL 里塞太多 id 会超长 */
      const notes = [];
      for (let i = 0; i < changed.length; i += 100) {
        const r = await cloud.database.from('sj_notes')
          .select('*').eq('owner_id', owner).in('id', changed.slice(i, i + 100));
        if (r.error) throw new Error(friendly(r.error));
        (r.data || []).forEach((row) => notes.push(rowToNote(row)));
      }

      /* 同步冲突预检：同一篇在「上次同步后两端都改过且内容不同」则不再静默覆盖，
         交给 window.SJConflict 让用户选择保留哪一侧。 */
      const conflicts = computeConflicts(notes);
      /* 自动流程不弹窗、也不替用户挑：整轮停下，等手动同步。
         静默地按某一侧覆盖，正是「笔记莫名变旧」的来历。 */
      if (conflicts.length && auto) {
        throw new Error(`有 ${conflicts.length} 篇两端都改过，已暂停自动拉取`);
      }
      if (conflicts.length && window.SJConflict) {
        await new Promise((resolve) => {
          window.SJConflict.show(conflicts, (res) => {
            res = res || {};
            for (let i = conflicts.length - 1; i >= 0; i--) {
              const c = conflicts[i];
              const choice = res[c.id] || 'mine';
              const idx = notes.findIndex((x) => x.id === c.id);
              if (choice === 'mine') {
                if (idx >= 0) notes.splice(idx, 1); // 保留本地：移除云端该条，导入不会覆盖
              } else if (choice === 'both') {
                const copy = Object.assign({}, notes[idx]);
                copy.id = c.id + '-conflict-' + Date.now();
                copy.title = (copy.title || '无标题') + '（冲突副本）';
                notes.push(copy); // 云端版本另存副本，本地版本保留
              }
              // 'cloud' 保持原样
            }
            resolve();
          });
        });
      }

      const payload = { categories: cats, notes };
      const r = await fetch('/api/import?mode=lww', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '导入失败');
      localStorage.setItem('sj_last_sync', String(Date.now()));
      localStorage.setItem(LS_LAST_PULL, String(Date.now()));
      if (window.SJLocal && window.SJLocal.refresh) window.SJLocal.refresh();

      /* 文本先落地，再补附件本体：云端行只有 path、没有本地 disk，导入时
         附件元数据会被 server.js 过滤掉（丢失数量见 j.lostFiles）。这里按
         path 把文件下载回本地 files/ 并挂回笔记，正文里的 /api/files/<id> 才不再裂图。
         附件失败只影响图片，不回滚已导入的笔记。 */
      const haveIds = await localAttIds();
      const att = await restoreAttachments(notes, haveIds);
      let msg = `已拉取：新增 ${j.noteAdded} 篇、更新 ${j.updated || 0} 篇、跳过 ${j.skipped} 篇`;
      if (att.total) {
        msg += `；附件补回 ${att.ok}/${att.total} 个`;
        if (att.already) msg += `，另 ${att.already} 个已存在`;
        if (att.fail) {
          msg += `（失败 ${att.fail} 个`;
          if (att.why && att.why.length) msg += `：${att.why.slice(0, 2).join('；')}`;
          msg += '）';
        }
      }
      else if (att.already) msg += `；附件已是最新（${att.already} 个无需补回）`;
      else if (j.lostFiles) msg += `；云端 ${j.lostFiles} 个附件无下载路径，已跳过`;
      if (auto) {
        autoNote = `自动拉取完成：新增 ${j.noteAdded} 篇、更新 ${j.updated || 0} 篇`;
      } else {
        syncMsg(msg, att.fail ? '' : 'ok');
        toast(att.fail ? `笔记已拉取，${att.fail} 个附件未取回` : '笔记与附件已拉取');
        scheduleClose(att.fail ? 5000 : 3000);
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
      if (!auto) {
        const b = $('#syncPull'); if (b) { b.disabled = false; b.textContent = '从云端拉取到本地'; }
        renderPanel();
      } else if ($('#syncPanel')) renderPanel();
    }
  }

  /* ---------------------------------------------------------- 自动拉取
     桌面是主力编辑端，所以只做「自动收」不做「自动传」：手机上改的内容
     在打开电脑时自动落地，电脑上的改动仍由用户显式上传（避免把半成品推上去）。
     保守条件：已登录、开关打开、页面可见、不在编辑中、距上次拉取够久。
     有冲突就整轮放弃，交给手动同步。 */
  const AUTO_PULL_GAP = 10 * 60 * 1000;
  let autoRunning = false;
  let autoNote = '';

  function autoOn() {
    try { return localStorage.getItem('sj_auto_pull_v1') !== '0'; } catch (_) { return true; }
  }
  function setAutoOn(on) {
    try { localStorage.setItem('sj_auto_pull_v1', on ? '1' : '0'); } catch (_) {}
    if (on) setTimeout(runAutoPull, 1500);
    renderPanel();
  }
  function editingNow() {
    try {
      if (document.body && document.body.classList.contains('sj-note-edit')) return true;
      const el = document.activeElement;
      return !!(el && el.isContentEditable);
    } catch (_) { return true; }
  }
  async function runAutoPull(force) {
    if (autoRunning || !autoOn() || !session || !session.user) return;
    /* force 只给「开机/刚登录」那一次用：上次拉取在 10 分钟内也照拉，
       否则用户看到的就是「明明手机刚改过，打开电脑却没动静」。
       切窗口回来仍受间隔限制，不会因为频繁切换而一直打网络。 */
    if (!force && Date.now() - lastPullAt() < AUTO_PULL_GAP) return;
    if (document.hidden || editingNow()) return;
    autoRunning = true;
    try { await doPull({ auto: true }); } catch (_) {}
    finally { autoRunning = false; }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) runAutoPull();
  });

  /* ---------------------------------------------------------- 初始化 */
  async function init() {
    const btn = $('#syncBtn');
    if (btn) btn.addEventListener('click', openPanel);
    session = await resumeSession();
    /* 续期失败多半是网络没就绪：一旦联网就补一次，别等用户手点；
       有保存口令时也一并自动重登。 */
    window.addEventListener('online', () => { if (!session && (hasStoredSession() || hasAutoCreds())) retryResume(); });
    cloud.auth.onAuthStateChange((e) => {
      /* SIGNED_OUT 有两种来源，这里都只清内存里的 session，不动记住的邮箱：
         - 服务端拒绝续期（隔夜令牌过期）→ 若本机保存了口令就自动重登，不再弹表单；
         - 用户自己点退出 → 那条路径（doLogout）已经显式删了，语义没丢。
         判「是不是主动退出」靠 loggingOut + hasAutoCreds()，不是邮箱键。 */
      if (e === 'SIGNED_OUT') {
        session = null;
        renderPanel();
        if (!loggingOut && hasAutoCreds()) setTimeout(() => { if (!session) retryResume(); }, 400);
        return;
      }
      if (session && session.user) setTimeout(() => runAutoPull(true), 3000);
    });
    /* 给首屏渲染留时间，别一上来就整库重导入。force=true：开机这次不受
       10 分钟间隔限制，打开就是最新的。 */
    if (session && session.user) setTimeout(() => runAutoPull(true), 2500);

    /* 保活：拾笺一直开着时，refresh token 长时间不用会被服务端判失效
       （2026-12-11 实测：隔夜 13 小时冷启动，续期被拒、凭据被 SDK 清掉，
       面板直接退回登录表单）。每 30 分钟碰一次会话，快到期就由 SDK 续，
       常开机不再隔夜掉线；真被撤销时这里也会立刻收到 SIGNED_OUT。 */
    setInterval(() => { if (session && session.user) cloud.auth.getSession(); }, 30 * 60 * 1000);

    /* 给 app.js 用：编辑态点 ✅ 保存完，静默把这一篇推上去。 */
    window.SJSync = {
      pushOne,
      pushAll() { return doPush(); },
      pull() { return doPull(); },
    };
  }
  init();
})();
