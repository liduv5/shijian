/**
 * 留白 · 本地笔记库
 * 零依赖 Node 服务：静态资源 + JSON 持久化 + 附件存储
 * 启动：node server.js  然后访问 http://localhost:5173
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { mdToRich, toRichHtml } = require('./lib/mdconv.js');
/* 分类身份 / 去重判定与云端共用同一个内核（public/cat-core.js，逐字相同）。
   桌面端在服务端收口：所有增删改都过这一层，前端绕不过去。 */
const SJCats = require('./public/cat-core.js');
/* 两端接口契约：请求体里出现未约定的字段直接 400，不静默忽略。
   「两端恰好一致」不算约束，只有会报错的规则才算。 */
const SJContract = require('./public/api-contract.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.SHIJIAN_DATA_DIR || path.join(ROOT, 'data');
const FILES_DIR = path.join(DATA_DIR, 'files');
const VERSIONS_DIR = path.join(DATA_DIR, 'versions');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 5173);
/* 每次进程启动生成一次，写入 /api/state.meta.bootId。前端重启后轮询比对它，
   只有 bootId 变了才算「新进程真的起来了」——否则可能轮询到还没死透的旧进程，
   误报重启成功。 */
const BOOT_ID = crypto.randomBytes(6).toString('hex');
let restarting = false; // 防止连点重启按钮拉起多个进程
const HOST = process.env.SHIJIAN_HOST || '127.0.0.1';
// --lan / SHIJIAN_LAN=1：监听所有网卡，手机、平板可在同一 WiFi 下访问
const LAN = process.argv.includes('--lan') || process.env.SHIJIAN_LAN === '1' || HOST === '0.0.0.0';
const BIND_HOST = LAN ? '0.0.0.0' : HOST;
const MAX_BODY = 40 * 1024 * 1024; // 40MB

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/* 主应用页的 CSP。已核实 index.html 全部为外链脚本、无内联事件，故 script-src 只放 'self'。
   style-src 必须放 'unsafe-inline'：富文本与 Markdown 图片宽度靠内联 style 生效。
   img-src 放行 https: 是为了让笔记里的外链图片能显示（图片不能执行脚本，风险可控）。
   connect-src 是云同步用的域名，以后换云实例记得同步改这里。
   注意：vendor/docx.umd.js 有个 setImmediate polyfill，仅在「传字符串」时用 new Function，
   正常导出走函数分支不受影响，因此不放 'unsafe-eval'。
   手机端登录页（loginPage）是单文件内联 HTML，不走这里，不受此策略约束。 */
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob: https:",
  "connect-src 'self' https://*.workbuddy.host https://www.workbuddy.cn",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// ---------------------------------------------------------------- 数据层
/* journal 是「本机改了什么」的发件箱，跟笔记同住 db.json：
   同一次 writeFileSync 落盘，才不会出现「数据变了日志没变」导致漏推。
   形状 { seq, notes: {id:{op,rev,pushed,seen}}, cats: {...} }。 */
let db = { categories: [], notes: [], journal: null };

/* 最近一次数据体检的结果。只给前端做一次「刚合并了 N 篇重复笔记」的提示，
   不落盘、不参与同步 —— 提示完就该消失，不该变成库里的状态。 */
let healReport = null;
let saveTimer = null;
let saving = false;

function uid() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

function now() {
  return Date.now();
}

function seed() {
  const cStudy = { id: uid(), name: '学习素材', parentId: null, expanded: true, order: 0, createdAt: now() };
  const cFront = { id: uid(), name: '前端开发', parentId: cStudy.id, expanded: true, order: 0, createdAt: now() };
  const cAlgo = { id: uid(), name: '算法与数据结构', parentId: cStudy.id, expanded: false, order: 1, createdAt: now() };
  const cRead = { id: uid(), name: '读书笔记', parentId: null, expanded: true, order: 1, createdAt: now() };
  const cWork = { id: uid(), name: '工作记录', parentId: null, expanded: false, order: 2, createdAt: now() };

  const welcome = `这是一个跑在你自己电脑上的笔记库。数据都在 \`data/\` 目录里，不经过别人的服务器——只有你点「同步到云端」，内容才会传到自己的云端空间。

## 界面就两块

- **左边导航**：上面是搜索和「最近笔记」，下面是目录树。笔记直接挂在分类底下，点分类前的箭头收起或展开
- **右边正文**：读完点右上角的铅笔进编辑，编辑完点 ✓ 回到阅读

两件值得先知道的事：

- 鼠标移到左上角「留白」两个字上，会出现**收起侧栏**的按钮；收起后左缘留一条「展开导航」，点它就回来。键盘上按 Ctrl / Cmd 加反斜杠键也能开关
- 侧栏收起后，正文那一列会自动放宽一档，不会孤零零挤在窗口中间

## 写字用得上的

工具条在标题下方，从左到右大致是：

| 想做的事 | 怎么点 |
| --- | --- |
| 加粗 / 斜体 / 下划线 / 删除线 | B I U S，或 \`Ctrl+B\` \`Ctrl+I\` |
| 换标题级别 | 「正文 ▾」下拉里选 H1~H5，选「正文」回到普通段落 |
| 换字色 / 加底色 | 并排两个 A：左边改**文字颜色**，右边是**文字背景色**（半透明，深色主题下也不刺眼） |
| 行内代码 | 选中文字点 \`</>\`，或 \`Ctrl+E\` |
| 代码块 / 表格 / 分隔线 | 工具条靠右的三个图标 |
| 撤销 / 重做 | \`Ctrl+Z\` / \`Ctrl+Shift+Z\`，编辑态顶栏也有 |

字号和行距属于**本机显示偏好**，改的是你看着舒不舒服，不会改动笔记本身。

## 内容都放得住

- **附件**：PDF、图片直接拖进正文，或点回形针；截图粘贴也会自动存
- **历史版本**：右上角的时钟图标，能看到过去的版本并一键恢复
- **标签**：标题下方点 \`+\` 添加，左侧标签区点一下就筛出同一标签的笔记
- **回收站**：删除先进回收站，30 天内都能恢复
- **导出**：下载图标，Word / PDF / Markdown 任选
- **快速搜索**：\`Ctrl / Cmd + K\` 搜全部笔记

## 手机端

点图标栏的「同步到云端」，登录之后再在手机上打开留白云端，就能看到同一份笔记。不点同步，桌面上的内容不会自己跑出去。

---

看完就可以删掉。哪天想再翻一遍：\`Ctrl / Cmd + K\` 搜「欢迎」。
`;
  const codeNote = `## Flex 常用组合

\`\`\`css
.center {
  display: flex;
  align-items: center;
  justify-content: center;
}
\`\`\`

## Grid 三栏自适应

\`\`\`css
.layout {
  display: grid;
  grid-template-columns: 240px 1fr 320px;
  gap: 16px;
}
\`\`\`

## 易错点

- \`min-width: 0\` 解决 flex 子项溢出
- 绝对定位元素不会撑开父容器高度

\`\`\`js
// 防抖
const debounce = (fn, wait = 300) => {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
};
\`\`\`
`;
  const richNote = `<h2>本周例会</h2><p><strong>时间</strong>：2025-11-03 14:00<br><strong>参会</strong>：全体成员</p><h3>议题</h3><ul><li>本周进度同步</li><li>下周排期确认</li></ul><h3>待办</h3><ul><li>整理需求文档（负责人：张三）</li><li>输出接口设计（负责人：李四）</li></ul><blockquote>下次会议定于周五上午十点。</blockquote>`;

  const notes = [
    {
      id: uid(), categoryId: cStudy.id, title: '欢迎使用留白',
      content: mdToRich(welcome), format: 'rich', starred: true,
      tags: ['入门', '使用说明'],
      attachments: [], createdAt: now() - 3600_000, updatedAt: now() - 60_000,
    },
    {
      id: uid(), categoryId: cFront.id, title: 'CSS 布局速查',
      content: mdToRich(codeNote), format: 'rich', starred: false,
      tags: ['前端', 'CSS'],
      attachments: [], createdAt: now() - 7200_000, updatedAt: now() - 3600_000,
    },
    {
      id: uid(), categoryId: cWork.id, title: '会议纪要模板',
      content: richNote, format: 'rich', starred: false,
      tags: ['工作', '模板'],
      attachments: [], createdAt: now() - 9000_000, updatedAt: now() - 5000_000,
    },
  ];

  return { categories: [cStudy, cFront, cAlgo, cRead, cWork], notes };
}

/* 数据自愈：每次启动 / 导入 / 云端落库都跑一遍，用户不需要任何「修复」按钮。
   两层：
     1. 分类去重（同父同名留一条，笔记与子分类改指向）
     2. 体检（悬空父级提升为根、环断开、悬空分类归未分类、order 归零重排、标签归一）
   返回总变更条数，0 表示本来就干净。 */
function healCategories() {
  let changed = 0;
  const r = SJCats.dedupeCats(db.categories, db.notes);
  if (r.remap.size) {
    db.categories = r.list;
    SJCats.remapAll(db.categories, db.notes, r.remap);
    changed += r.remap.size;
  }
  const st = SJCats.healIntegrity(db.categories, db.notes);
  healReport = st;
  changed += st.orphanCats + st.cycleCats + st.orphanNotes + st.orderFixed + st.tagFixed + st.notesMerged;
  if (st.orphanCats || st.cycleCats || st.orphanNotes || st.orderFixed || st.tagFixed || st.notesMerged) {
    console.log('  数据体检：'
      + `悬空分类 ${st.orphanCats}，环 ${st.cycleCats}，悬空笔记 ${st.orphanNotes}，`
      + `order 重排 ${st.orderFixed}，标签归一 ${st.tagFixed} 篇，`
      + `重复笔记合并 ${st.notesMerged} 篇`);
  }
  return changed;
}

/* ---------------------------------------------------------------- 变更日志
   上传只需要知道「本机改了什么」，这个集合只有本机写者掌握，云端不可能知道。
   以前每次上传都整库 upsert，笔记一多就是全量重写。这里落一个发件箱：
     · 每次写盘前对比 updatedAt（笔记）/ 名称父级顺序（分类），变了就 rev++
     · push 只取 rev > pushed 的，传成功一批 ack 一批
     · 条目在 ack 到位后删除，日志长度被笔记数封顶，不需要定期压缩
   用整数 rev 而不是时间戳做游标：两台电脑时钟不同步，拿时间戳当水位必漏。

   为什么挂在 persistNow 上而不是每个路由里手动打点：
   写入点有十几个，靠人记着调 touch() 迟早漏一个，漏了就是「改了推不上去」。
   对比式记账漏不掉，代价只是每次写盘多扫一遍数组。 */
function emptyJournal() { return { seq: 0, notes: {}, cats: {} }; }

function normalizeJournal(raw) {
  const j = emptyJournal();
  if (!raw || typeof raw !== 'object') return j;
  j.seq = Number(raw.seq) || 0;
  const pick = (src) => {
    const out = {};
    if (src && typeof src === 'object') {
      for (const id of Object.keys(src)) {
        const e = src[id];
        if (!e || typeof e !== 'object') continue;
        out[id] = {
          op: e.op === 'del' ? 'del' : 'put',
          rev: Number(e.rev) || 0,
          pushed: Number(e.pushed) || 0,
          seen: e.seen === undefined ? null : e.seen,
        };
        if (out[id].rev > j.seq) j.seq = out[id].rev;
      }
    }
    return out;
  };
  j.notes = pick(raw.notes);
  j.cats = pick(raw.cats);
  return j;
}

/* 分类的变更签名：名字、父级、顺序、颜色都会同步到云端（sj_categories.color），
   任一项变了都要重推。expanded 是折叠状态，属于本机显示偏好，仍然排除。
   color 用 Number.isInteger 判定：索引 0 是红色，写成 `c.color || ''` 会把它吞掉。 */
function catSig(c) {
  return [
    c.name || '', c.parentId || '', Number(c.order) || 0,
    (Number.isInteger(c.color) && c.color >= 0 && c.color <= 7) ? c.color : '',
  ].join('\u0001');
}

function syncJournal() {
  if (!db.journal) db.journal = emptyJournal();
  const j = db.journal;
  const seenNotes = new Set();
  for (const n of (db.notes || [])) {
    if (!n || !n.id) continue;
    seenNotes.add(n.id);
    const sig = Number(n.updatedAt) || 0;
    const e = j.notes[n.id];
    if (!e) j.notes[n.id] = { op: 'put', rev: ++j.seq, pushed: 0, seen: sig };
    else if (e.seen !== sig) { e.op = 'put'; e.rev = ++j.seq; e.seen = sig; }
    else if (e.op !== 'put') { e.op = 'put'; e.rev = ++j.seq; }
  }
  /* 硬删除：条目还在、笔记没了，就是「本机彻底删了这篇」。
     seen 置成 'gone' 做标记，避免每次写盘都重复 rev++。 */
  for (const id of Object.keys(j.notes)) {
    if (seenNotes.has(id)) continue;
    const e = j.notes[id];
    if (e.op === 'del' && e.seen === 'gone') continue;
    e.op = 'del'; e.rev = ++j.seq; e.seen = 'gone';
  }
  const seenCats = new Set();
  for (const c of (db.categories || [])) {
    if (!c || !c.id) continue;
    seenCats.add(c.id);
    const sig = catSig(c);
    const e = j.cats[c.id];
    if (!e) j.cats[c.id] = { op: 'put', rev: ++j.seq, pushed: 0, seen: sig };
    else if (e.seen !== sig) { e.op = 'put'; e.rev = ++j.seq; e.seen = sig; }
    else if (e.op !== 'put') { e.op = 'put'; e.rev = ++j.seq; }
  }
  for (const id of Object.keys(j.cats)) {
    if (seenCats.has(id)) continue;
    const e = j.cats[id];
    if (e.op === 'del' && e.seen === 'gone') continue;
    e.op = 'del'; e.rev = ++j.seq; e.seen = 'gone';
  }
}

/* 待上传的条目：rev 比 pushed 新。put 带完整对象，del 只带 id。 */
function journalPending() {
  const j = db.journal || emptyJournal();
  const pend = (map, resolve) => {
    const out = [];
    for (const id of Object.keys(map)) {
      const e = map[id];
      if (e.rev <= e.pushed) continue;
      if (e.op === 'del') { out.push({ id, op: 'del', rev: e.rev }); continue; }
      const obj = resolve(id);
      if (obj) out.push({ id, op: 'put', rev: e.rev, value: obj });
    }
    return out;
  };
  return {
    seq: j.seq,
    notes: pend(j.notes, findNote),
    cats: pend(j.cats, findCategory),
  };
}

/* 上传成功后回执：只 ack 到本次真的传上去的那个 rev，
   期间又被改过的（rev 更大）留到下一轮。del 条目 ack 完即删除。 */
function journalAck(notes, cats) {
  const j = db.journal;
  if (!j) return 0;
  let n = 0;
  const ack = (map, list) => {
    for (const item of (Array.isArray(list) ? list : [])) {
      const id = item && item.id;
      if (!id || !map[id]) continue;
      const e = map[id];
      const rev = Number(item.rev) || 0;
      if (rev && rev > e.rev) continue;
      if (e.pushed < rev) { e.pushed = rev; n++; }
      if (e.op === 'del' && e.pushed >= e.rev) delete map[id];
    }
  };
  ack(j.notes, notes);
  ack(j.cats, cats);
  return n;
}

/* 从云端落地后，只把「这次真的写进本地的那些 id」ack 掉。
   不能整个清空：本地可能还有没推上去的改动，一起 ack 就等于永久漏推。 */
function journalAckIds(noteIds, catIds) {
  const j = db.journal;
  if (!j) return;
  const one = (map, id) => {
    const e = map[id];
    if (!e) return;
    if (e.op === 'del') delete map[id];
    else e.pushed = e.rev;
  };
  for (const id of (noteIds || [])) one(j.notes, id);
  for (const id of (catIds || [])) one(j.cats, id);
}

function loadDB() {
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    db = {
      categories: Array.isArray(parsed.categories) ? parsed.categories : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      journal: normalizeJournal(parsed.journal),
    };
    db.notes.forEach((n) => {
      if (!Array.isArray(n.tags)) n.tags = [];
      if (!Array.isArray(n.attachments)) n.attachments = [];
      if (n.deletedAt && !Number.isFinite(Number(n.deletedAt))) delete n.deletedAt;
    });
    /* 库里的重复分类在进程启动时顺手理掉，界面上从此不会出现两份同名。 */
    if (healCategories()) persistNow();
    runMaintenance();
  } catch (e) {
    /* 解析失败有两种情况，必须分开处理：
       - 文件根本不存在：首次启动，直接用样例数据，没什么可救的
       - 文件存在但读不出来：多半是断电 / 写盘中断导致尾部截断，
         这时前 90% 的内容其实还能人工抢救。以前这里直接 seed + 覆盖，
         等于把最后一点希望也抹掉了。现在先把残骸改名留档。 */
    let hasBrokenFile = false;
    try { hasBrokenFile = fs.existsSync(DB_PATH) && fs.statSync(DB_PATH).size > 0; } catch (_) {}
    if (hasBrokenFile) {
      const bak = path.join(DATA_DIR, `db.corrupt-${stampNow()}.json`);
      try {
        fs.renameSync(DB_PATH, bak);
        console.error('');
        console.error('  ⚠ 数据文件无法解析，已原样备份到：');
        console.error('    ' + bak);
        console.error('  当前用样例数据启动，原笔记没有被删除，可人工修复后换回来。');
        console.error('');
      } catch (_) { /* 备份失败也不能拦住启动 */ }
    }
    db = seed();
    db.journal = emptyJournal();
    persistNow();
  }
}

/* 回收站：软删除的笔记 30 天后自动真删，避免 db.json 无限变大。 */
const TRASH_TTL = 30 * 24 * 3600 * 1000;
function purgeExpiredTrash() {
  const cut = Date.now() - TRASH_TTL;
  const doomed = db.notes.filter((n) => n.deletedAt && Number(n.deletedAt) < cut);
  if (!doomed.length) return;
  doomed.forEach(removeNoteFiles);
  db.notes = db.notes.filter((n) => !doomed.includes(n));
  persistNow();
  console.log(`  回收站：已自动清理 ${doomed.length} 篇超过 30 天的笔记`);
}
/* 数据目录里的历史文件会一直长：导入留的 backup-*、每日自动备份 auto-*、
   换库留下的 db.json.bak-*。按类别各留最近几份，其余删掉。
   注意 db.corrupt-* 不在清理范围 —— 那是数据损坏时的救援证据，得留给用户。 */
const BACKUP_KEEP = 30;
const AUTO_KEEP = 7;
const BAK_KEEP = 5;
function pruneBackups() {
  try {
    const files = fs.readdirSync(DATA_DIR);
    const buckets = [
      { re: /^backup-\d{8}-\d{6}-\d{3}\.json$/, keep: BACKUP_KEEP },
      { re: /^auto-\d{8}\.json$/, keep: AUTO_KEEP },
      { re: /^db\.json\.bak-[\w-]+$/, keep: BAK_KEEP },
    ];
    for (const b of buckets) {
      const list = files.filter((f) => b.re.test(f))
        .map((f) => ({ f, t: fs.statSync(path.join(DATA_DIR, f)).mtimeMs }))
        .sort((a, b2) => b2.t - a.t);
      for (const x of list.slice(b.keep)) fs.unlink(path.join(DATA_DIR, x.f), () => {});
    }
  } catch (_) { /* 清理失败不影响主流程 */ }
}

/* 每日自动备份：一天最多一份，超过 7 天由 pruneBackups 清掉。
   以前只有「导入前自动备份」——日常误删、编辑写坏、程序出错都没有
   任何时间点可回，只能靠用户自己记得导出。备份的是整库快照，
   文件名带日期，找回时按日期挑即可。 */
function autoBackup() {
  if (!db || !Array.isArray(db.notes) || !Array.isArray(db.categories)) return;
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
  const file = path.join(DATA_DIR, `auto-${day}.json`);
  if (fs.existsSync(file)) return;
  try {
    fs.writeFileSync(file, JSON.stringify(db, null, 2));
  } catch (_) { /* 磁盘满等情况不阻断服务 */ }
}

/* 附件孤儿清扫：data/files 里的文件如果没有任何笔记引用（回收站里的也算），
   且落盘超过 24 小时，就是上传中断 / 导入失败留下的垃圾。
   留 24 小时是为了放过「刚上传、笔记还没保存」这个窗口。 */
function cleanOrphanFiles() {
  let names;
  try { names = fs.readdirSync(FILES_DIR); } catch (_) { return 0; }
  if (!names.length) return 0;
  const used = new Set();
  for (const n of db.notes) {
    for (const a of (n.attachments || [])) if (a && a.disk) used.add(a.disk);
  }
  const cut = Date.now() - 24 * 3600 * 1000;
  let removed = 0;
  for (const name of names) {
    if (used.has(name)) continue;
    const p = path.join(FILES_DIR, name);
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.mtimeMs > cut) continue;
      fs.unlinkSync(p);
      removed++;
    } catch (_) {}
  }
  if (removed) console.log(`  附件清扫：已删除 ${removed} 个无引用的孤立文件`);
  return removed;
}

/* 常驻进程不会天天重启，过期清理不能只挂在启动上（一台开机自启的机器
   可能连续跑几周）。6 小时一轮，顺手做当日备份。
   有未落盘的改动时跳过这一轮 —— 否则清理用的 persistNow 会和防抖写盘
   抢同一份文件，备份也可能只拍到半新半旧的状态。 */
const MAINT_MS = 6 * 3600 * 1000;
function runMaintenance() {
  if (saving || saveTimer) return;
  try { purgeExpiredTrash(); } catch (_) {}
  try { cleanOrphanFiles(); } catch (_) {}
  /* 先备份再裁剪：反过来的话，当天那份刚被裁掉、紧接着又被重建，
     看起来像是「保留了 N+1 份」，多跑几轮还会来回抖动。 */
  try { autoBackup(); } catch (_) {}
  try { pruneBackups(); } catch (_) {}
}

function persistNow() {
  /* 先记账再写盘：日志和数据在同一次写里落盘，中途断电也不会出现
     「数据变了日志没变」——那种漏推是找不回来的。算错了也只是多推一轮。 */
  try { syncJournal(); } catch (_) { /* 记账失败不能拦住保存 */ }
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_PATH);
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (saving) return scheduleSave();
    saving = true;
    try {
      persistNow();
    } catch (e) {
      console.error('保存失败', e);
    } finally {
      saving = false;
    }
  }, 120);
}

// ---------------------------------------------------------------- 工具
function sendJSON(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, code, message) {
  sendJSON(res, code, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const bad = SJContract.unknownFields(req.method, String(req.url || '').split('?')[0], parsed);
        if (bad.length) {
          const e = new Error('未知字段：' + bad.join('、'));
          e.status = 400;
          reject(e);
          return;
        }
        resolve(parsed);
      } catch (e) {
        reject(e.status ? e : new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

function safeJoin(base, target) {
  const p = path.normalize(path.join(base, target));
  /* 必须连分隔符一起比：只比 base 前缀的话，同级目录 public2/ 会被当成 public/ 放行 */
  if (p === base || p.startsWith(base + path.sep)) return p;
  return null;
}

// ---------------------------------------------------------------- 静态资源
/**
 * 会随开发改动的资源，用它们的 mtime 拼版本号写进 index.html 的引用里。
 * 不这么做的话：改完 app.js → 浏览器按 max-age 直接用旧副本 → 用户看到的还是旧界面
 * （踩过：修好富文本代码块回车，用户重开程序仍无效，实际加载的是缓存里的旧 app.js）。
 */
const VERSIONED = ['/app.js', '/style.css', '/export.js'];

function assetVersion(cb) {
  let latest = 0;
  let left = VERSIONED.length;
  VERSIONED.forEach((rel) => {
    const p = path.join(PUBLIC_DIR, rel);
    fs.stat(p, (e, st) => {
      if (!e && st.mtimeMs > latest) latest = st.mtimeMs;
      if (--left === 0) cb(Math.floor(latest).toString(36));
    });
  });
}

function sendHtml(res, filePath) {
  assetVersion((v) => {
    fs.readFile(filePath, 'utf8', (err, html) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 Not Found');
      }
      const out = html.replace(
        /(src|href)="(\/(?:app\.js|style\.css|export\.js))"/g,
        (m, attr, url) => `${attr}="${url}?v=${v}"`
      );
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': APP_CSP,
        'Content-Length': Buffer.byteLength(out),
      });
      res.end(out);
    });
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = safeJoin(PUBLIC_DIR, rel);
  if (!filePath) return sendError(res, 403, 'Forbidden');
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') return sendHtml(res, filePath);

    // 其余静态资源：允许缓存，但每次必须回源校验（no-cache + ETag），
    // 改了文件立刻生效，没改则走 304，不浪费带宽。
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': stat.size,
      ETag: etag,
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------------------------------------------------------------- 业务接口
/* ---------------- 历史版本 ---------------- */
const MAX_VERSIONS = 40;
const SNAPSHOT_GAP = Number(process.env.VERSION_GAP || 120000);

/* 笔记 id 只可能是 uid() 生成的 12 位十六进制，但导入的备份来自外部文件，
   必须自己校验一遍 —— 否则 `id: "../../x"` 会让版本文件名拼到数据目录外面去。 */
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
/* 附件磁盘文件名一律是 att_<12位hex>[.<ext>]（见 POST /attachments），
   不允许任何路径分隔符，堵住「导入恶意备份 → 读任意文件」。 */
const DISK_RE = /^att_[0-9a-f]{12}(?:\.[A-Za-z0-9]{1,10})?$/;

function versionsPath(noteId) {
  if (!ID_RE.test(String(noteId))) return path.join(VERSIONS_DIR, '_invalid.json');
  return path.join(VERSIONS_DIR, `${noteId}.json`);
}

function readVersions(noteId) {
  try {
    const raw = fs.readFileSync(versionsPath(noteId), 'utf8');
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function writeVersions(noteId, list) {
  const file = versionsPath(noteId);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list));
  fs.renameSync(tmp, file);
}

function snapshotVersion(note, reason) {
  if (!note.content && !note.title) return;
  const force = reason === 'format' || reason === 'restore' || reason === 'manual';
  const list = readVersions(note.id);
  const last = list[0];
  /* -72：同内容去重同样只对自动版本生效。用户点「存为版本」/恢复/转格式
     是明确动作，即使与上一版内容相同也要留一份可回退的锚点。 */
  if (!force && last && last.content === note.content && last.title === note.title) return;
  if (!force && last && Date.now() - last.ts < SNAPSHOT_GAP) return;
  list.unshift({
    id: uid(),
    ts: Date.now(),
    title: note.title,
    content: note.content,
    format: note.format,
    reason: reason || 'auto',
  });
  writeVersions(note.id, list.slice(0, MAX_VERSIONS));
}

function findNote(id) {
  return db.notes.find((n) => n.id === id) || null;
}

function findCategory(id) {
  return db.categories.find((c) => c.id === id) || null;
}

function collectDescendants(id, acc = []) {
  for (const c of db.categories) {
    if (c.parentId === id) {
      acc.push(c.id);
      collectDescendants(c.id, acc);
    }
  }
  return acc;
}

async function handleApi(req, res, pathname, query) {
  const seg = pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);

  // GET /api/state —— 只返回未删除的笔记，回收站里的走 /api/trash
  if (req.method === 'GET' && seg[0] === 'state') {
    const live = db.notes.filter((n) => !n.deletedAt);
    /* 合并提示只报一次：页面刷新 / 第二个标签页不该反复弹「已合并」。 */
    const hr = healReport;
    const heal = hr && hr.notesMerged && !hr.reported
      ? { notesMerged: hr.notesMerged, titles: (hr.mergedPairs || []).map((p) => p.title).slice(0, 3) }
      : { notesMerged: 0 };
    if (heal.notesMerged) hr.reported = true;
    return sendJSON(res, 200, {
      categories: db.categories,
      notes: live,
      meta: { version: 1, count: live.length, bootId: BOOT_ID, heal },
    });
  }

  /* GET /api/index —— 拉取方向做差分用的轻量索引。
     只含 id / 时间戳 / 附件 id，不含正文：本机读文件，5000 篇也就几百 KB，
     比每次都让前端 /api/export 整库序列化便宜两个数量级。
     pendingDel 是「本地已彻底删除、但还没推上去」的 id，拉取时要跳过，
     否则云端那份又会被拉回来，删了又活。 */
  if (req.method === 'GET' && seg[0] === 'index') {
    const j = db.journal || emptyJournal();
    return sendJSON(res, 200, {
      notes: db.notes.map((n) => ({
        id: n.id,
        updatedAt: Number(n.updatedAt) || 0,
        deletedAt: Number(n.deletedAt) || 0,
        attachments: (n.attachments || []).map((a) => ({
          id: a.id, name: a.name, size: a.size, type: a.type,
        })),
      })),
      categories: db.categories.map((c) => ({
        id: c.id, name: c.name, parentId: c.parentId || null, order: Number(c.order) || 0,
      })),
      pendingDel: Object.keys(j.notes).filter((id) => {
        const e = j.notes[id];
        return e.op === 'del' && e.rev > e.pushed;
      }),
    });
  }

  /* GET /api/journal —— 本机发件箱里还没传上去的条目。
     full=1 时带上完整对象，同步层就不用再拉一次整库导出。 */
  if (req.method === 'GET' && seg[0] === 'journal' && !seg[1]) {
    const p = journalPending();
    if (query.get('full') === '1') return sendJSON(res, 200, p);
    return sendJSON(res, 200, {
      seq: p.seq,
      notes: p.notes.map((x) => ({ id: x.id, op: x.op, rev: x.rev })),
      cats: p.cats.map((x) => ({ id: x.id, op: x.op, rev: x.rev })),
    });
  }

  /* POST /api/journal/ack —— 上传成功后回执。只 ack 到真的传上去的 rev，
     期间又改过的会留下来等下一轮（同一篇连点两次 ✅ 不会吞掉第二次）。 */
  if (req.method === 'POST' && seg[0] === 'journal' && seg[1] === 'ack') {
    const body = await readBody(req);
    const acked = journalAck(body.notes, body.cats);
    scheduleSave();
    return sendJSON(res, 200, { ok: true, acked });
  }

  /* 回收站：软删除的笔记仍在 db.json 里，deletedAt 是删除时刻。
     只有「永久删除 / 清空 / 超过 30 天」才真的删附件和记录。 */
  if (seg[0] === 'trash') {
    const id = seg[1];
    if (req.method === 'GET' && !id) {
      const list = db.notes.filter((n) => n.deletedAt)
        .sort((a, b) => Number(b.deletedAt) - Number(a.deletedAt));
      return sendJSON(res, 200, { notes: list });
    }
    if (req.method === 'DELETE' && !id) {
      const doomed = db.notes.filter((n) => n.deletedAt);
      doomed.forEach(removeNoteFiles);
      db.notes = db.notes.filter((n) => !n.deletedAt);
      scheduleSave();
      return sendJSON(res, 200, { ok: true, removed: doomed.length });
    }
    const note = id ? findNote(id) : null;
    if (!note || !note.deletedAt) return sendError(res, 404, '回收站里没有这篇笔记');
    if (req.method === 'POST' && seg[2] === 'restore') {
      delete note.deletedAt;
      note.updatedAt = now();
      scheduleSave();
      return sendJSON(res, 200, note);
    }
    if (req.method === 'DELETE') {
      removeNoteFiles(note);
      db.notes = db.notes.filter((x) => x.id !== id);
      scheduleSave();
      return sendJSON(res, 200, { ok: true });
    }
    return sendError(res, 404, '未知接口');
  }

  // 类别
  if (seg[0] === 'categories') {
    const id = seg[1];

    if (req.method === 'POST' && !id) {
      const body = await readBody(req);
      const parentId = body.parentId || null;
      if (parentId && !findCategory(parentId)) return sendError(res, 400, '父类别不存在');
      /* 没填名字时自动取一个没被占用的默认名；用户自己填的名字重名就直接拒绝，
         不偷偷改名 —— 否则用户会以为「创建成功」却找不到自己那条。 */
      const raw = SJCats.cleanName(body.name);
      const name = raw || SJCats.uniqueName(db.categories, '未命名类别', parentId);
      const dup = SJCats.siblingOf(db.categories, name, parentId);
      if (dup) return sendError(res, 409, `同一级下已有同名类别「${dup.name}」，换个名字吧`);
      const siblings = db.categories.filter((c) => c.parentId === parentId);
      const cat = {
        id: uid(),
        name,
        parentId,
        expanded: true,
        /* 用「同级最大 order + 1」而不是「同级数量」：删掉一个再建，
           数量会撞上已有 order，拖动排序的结果就取决于数组顺序。 */
        order: siblings.length ? Math.max(...siblings.map((c) => Number(c.order) || 0)) + 1 : 0,
        createdAt: now(),
      };
      db.categories.push(cat);
      const parent = cat.parentId ? findCategory(cat.parentId) : null;
      if (parent) parent.expanded = true;
      scheduleSave();
      return sendJSON(res, 200, cat);
    }

    if (!id) return sendError(res, 404, '未知接口');

    if (req.method === 'PATCH') {
      const cat = findCategory(id);
      if (!cat) return sendError(res, 404, '类别不存在');
      const body = await readBody(req);
      /* 先算出目标父级，再拿「目标位置 + 最终名字」查重：
         改名和移动同时发生时，只看当前父级会漏判。 */
      let targetParent = cat.parentId || null;
      if (body.parentId !== undefined) {
        if (body.parentId && !findCategory(body.parentId)) return sendError(res, 400, '目标类别不存在');
        if (body.parentId === id) return sendError(res, 400, '不能移动到自身');
        if (body.parentId && collectDescendants(id).includes(body.parentId)) {
          return sendError(res, 400, '不能移动到自己的子类别下');
        }
        targetParent = body.parentId || null;
      }
      const nextName = (typeof body.name === 'string' && SJCats.cleanName(body.name))
        ? SJCats.cleanName(body.name)
        : cat.name;
      const dup = SJCats.siblingOf(db.categories, nextName, targetParent, cat.id);
      if (dup) return sendError(res, 409, `目标位置已有同名类别「${dup.name}」，换个名字吧`);
      cat.name = nextName;
      cat.parentId = targetParent;
      if (typeof body.expanded === 'boolean') cat.expanded = body.expanded;
      if (typeof body.order === 'number') cat.order = body.order;
      /* 分类颜色：0-7 调色板索引，null 表示跟随按序默认色。 */
      if (body.color === null) delete cat.color;
      else if (Number.isInteger(body.color) && body.color >= 0 && body.color <= 7) cat.color = body.color;
      scheduleSave();
      return sendJSON(res, 200, cat);
    }

    if (req.method === 'DELETE') {
      const cat = findCategory(id);
      if (!cat) return sendError(res, 404, '类别不存在');
      const strategy = query.get('strategy') || 'delete';
      const ids = [id, ...collectDescendants(id)];
      const affected = db.notes.filter((n) => ids.includes(n.categoryId));

      if (strategy === 'move') {
        const parentId = cat.parentId || null;
        for (const n of affected) n.categoryId = parentId;
        for (const c of db.categories) {
          if (c.parentId === id) c.parentId = parentId;
        }
        db.categories = db.categories.filter((c) => c.id !== id);
      } else {
        // 删类别时笔记进回收站，而不是跟类别一起消失
        for (const n of affected) { n.deletedAt = now(); n.updatedAt = n.deletedAt; }
        db.categories = db.categories.filter((c) => !ids.includes(c.id));
      }
      scheduleSave();
      return sendJSON(res, 200, { ok: true, removedNotes: strategy === 'delete' ? affected.length : 0 });
    }
  }

  // 笔记
  if (seg[0] === 'notes' && seg.length <= 2) {
    const id = seg[1];

    if (req.method === 'POST' && !id) {
      const body = await readBody(req);
      const note = {
        id: uid(),
        categoryId: body.categoryId && findCategory(body.categoryId) ? body.categoryId : null,
        title: body.title || '',
        /* 存储层只有富文本一种格式。老客户端 / 随手记仍可能送来
           format:'md'（甚至纯文本），这里统一转成 HTML 再落库，
           库里就不会重新长出第二种格式。 */
        content: toRichHtml({ content: body.content || '', format: body.format }),
        format: 'rich',
        starred: !!body.starred,
        tags: Array.isArray(body.tags)
          ? [...new Set(body.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10)
          : [],
        attachments: [],
        createdAt: now(),
        updatedAt: now(),
      };
      db.notes.push(note);
      scheduleSave();
      return sendJSON(res, 200, note);
    }

    if (!id) return sendError(res, 404, '未知接口');

    const note = findNote(id);
    if (!note) return sendError(res, 404, '笔记不存在');

    if (req.method === 'GET') return sendJSON(res, 200, note);

    if (req.method === 'PATCH') {
      const body = await readBody(req);

      const contentChanged = typeof body.content === 'string' && body.content !== note.content;
      const titleChanged = typeof body.title === 'string' && body.title !== note.title;
      if (contentChanged || titleChanged) {
        /* -72：forceVersion 是前端从未发过的死参数，已移除。
           手动存版本改走 POST /api/notes/:id/versions 专门端点。 */
        snapshotVersion(note, 'auto');
      }

      if (typeof body.title === 'string') note.title = body.title;
      if (typeof body.content === 'string') {
        /* 客户端现在一律发富文本；若仍带 format:'md'（老客户端），
           在这里转成 HTML，格式收敛在服务端完成。 */
        note.content = toRichHtml({ content: body.content, format: body.format });
      }
      note.format = 'rich';
      if (body.categoryId !== undefined) {
        note.categoryId = body.categoryId && findCategory(body.categoryId) ? body.categoryId : null;
      }
      if (typeof body.starred === 'boolean') note.starred = body.starred;
      if (Array.isArray(body.tags)) {
        note.tags = [...new Set(body.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10);
      }
      note.updatedAt = now();
      scheduleSave();
      return sendJSON(res, 200, note);
    }

    if (req.method === 'DELETE') {
      // 软删除：附件与历史版本都留着，30 天后由 purgeExpiredTrash 真删
      note.deletedAt = now();
      note.updatedAt = note.deletedAt;
      scheduleSave();
      return sendJSON(res, 200, { ok: true, trashed: true });
    }
  }

  // 历史版本
  if (seg[0] === 'notes' && seg[2] === 'versions') {
    const note = findNote(seg[1]);
    if (!note) return sendError(res, 404, '笔记不存在');
    const vid = seg[3];

    /* -72「存为版本」：不借 PATCH（PATCH 会顶新 updatedAt、扰乱 LWW），
       也不覆盖正文；空笔记不留版本。与云端 local.js 同形。 */
    if (req.method === 'POST' && !vid) {
      snapshotVersion(note, 'manual');
      return sendJSON(res, 200, { ok: true, count: readVersions(note.id).length });
    }

    if (req.method === 'GET' && !vid) {
      const list = readVersions(note.id);
      return sendJSON(res, 200, {
        versions: list.map((v) => ({
          id: v.id, ts: v.ts, title: v.title, format: v.format,
          reason: v.reason, size: (v.content || '').length,
        })),
      });
    }

    if (req.method === 'GET' && vid) {
      const v = readVersions(note.id).find((x) => x.id === vid);
      if (!v) return sendError(res, 404, '版本不存在');
      return sendJSON(res, 200, v);
    }

    if (req.method === 'POST' && vid && seg[4] === 'restore') {
      const v = readVersions(note.id).find((x) => x.id === vid);
      if (!v) return sendError(res, 404, '版本不存在');
      snapshotVersion(note, 'restore');
      note.title = v.title;
      /* 历史版本可能存的是收敛前的 md 源码，还原时一并转成 HTML。 */
      note.content = toRichHtml({ content: v.content || '', format: v.format });
      note.format = 'rich';
      note.updatedAt = now();
      scheduleSave();
      return sendJSON(res, 200, note);
    }

    if (req.method === 'DELETE' && vid) {
      const list = readVersions(note.id).filter((x) => x.id !== vid);
      writeVersions(note.id, list);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // 附件
  if (seg[0] === 'notes' && seg[2] === 'attachments') {
    const note = findNote(seg[1]);
    if (!note) return sendError(res, 404, '笔记不存在');
    const attId = seg[3];

    if (req.method === 'POST' && !attId) {
      const body = await readBody(req);
      const name = String(body.name || 'file');
      const data = String(body.data || '');
      const b64 = data.includes(',') ? data.split(',').pop() : data;
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length) return sendError(res, 400, '空文件');
      const ext = path.extname(name).slice(0, 10).replace(/[^\w.]/g, '') || '';
      const id2 = uid();
      const diskName = `att_${id2}${ext}`;
      await fsp.writeFile(path.join(FILES_DIR, diskName), buf);
      const att = {
        id: id2,
        name,
        size: buf.length,
        type: body.type || 'application/octet-stream',
        disk: diskName,
        createdAt: now(),
      };
      note.attachments.push(att);
      note.updatedAt = now();
      scheduleSave();
      return sendJSON(res, 200, att);
    }

    if (req.method === 'DELETE' && attId) {
      const att = note.attachments.find((a) => a.id === attId);
      if (!att) return sendError(res, 404, '附件不存在');
      await fsp.unlink(path.join(FILES_DIR, att.disk)).catch(() => {});
      note.attachments = note.attachments.filter((a) => a.id !== attId);
      note.updatedAt = now();
      scheduleSave();
      return sendJSON(res, 200, { ok: true });
    }
  }

  return sendError(res, 404, '未知接口');
}

function removeNoteFiles(note) {
  for (const a of note.attachments || []) {
    fs.unlink(path.join(FILES_DIR, a.disk), () => {});
  }
  fs.unlink(versionsPath(note.id), () => {});
}

/* 只允许浏览器内联显示「真正是图片/PDF/纯文本」的类型。
   附件的 type 来自上传方（也可能来自导入的备份），如果直接写进 Content-Type，
   一份 type 为 text/html 的附件就成了同源可执行页面 —— 能读取全部笔记再外传。
   其余类型一律 application/octet-stream + 附件下载。 */
const SAFE_ATT_TYPE = /^(image\/(png|jpeg|gif|webp|bmp|x-icon|svg\+xml)|application\/pdf|text\/plain)$/;

function serveFile(req, res, attId) {
  let att = null;
  for (const n of db.notes) {
    const f = (n.attachments || []).find((a) => a.id === attId);
    if (f) { att = f; break; }
  }
  if (!att) return sendError(res, 404, '文件不存在');
  /* db.json 可能被手工编辑过，路径再校验一次，保证只能落在 data/files 里 */
  const filePath = safeJoin(FILES_DIR, String(att.disk || ''));
  if (!filePath) return sendError(res, 403, '附件路径非法');
  fs.stat(filePath, (err, stat) => {
    if (err) return sendError(res, 404, '文件已丢失');
    const rawType = String(att.type || '').split(';')[0].trim().toLowerCase();
    const known = SAFE_ATT_TYPE.test(rawType);
    /* SVG 保留 image/svg+xml（正文里的 <img> 才画得出来），但直接打开时强制下载 */
    const inline = known && rawType !== 'image/svg+xml';
    res.writeHead(200, {
      'Content-Type': known ? rawType : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': stat.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(att.name)}`,
      'Cache-Control': 'public, max-age=86400',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function exportAll(res) {
  /* journal 是本机发件箱，不属于用户数据：备份文件里带上它会让导入端多出
     一堆陌生字段，体积也翻倍。导出只给「看得见的内容」。 */
  const { journal, ...rest } = db;
  const body = JSON.stringify({ exportedAt: new Date().toISOString(), ...rest }, null, 2);
  const day = new Date().toISOString().slice(0, 10);
  /* 回退下载（没有 showSaveFilePicker 的浏览器）也要落到一个看得懂的文件名：
     filename* 按 RFC 5987 带中文，老浏览器读 filename 的 ASCII 版 */
  const cn = encodeURIComponent(`留白备份-${day}.json`);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="shijian-backup-${day}.json"; filename*=UTF-8''${cn}`,
  });
  res.end(body);
}


// ---------------------------------------------------------------- 导入
function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${ms}`;
}

async function importAll(req, res, query) {
  /* mode=lww 只给「从云端拉取」用：同 id 比 updatedAt，后写覆盖先写。
     手动导入备份不带这个参数，仍是「已存在即跳过」，不覆盖用户本机内容。 */
  const lww = !!query && query.get('mode') === 'lww';
  const body = await readBody(req);
  const cats = Array.isArray(body.categories) ? body.categories : [];
  const notes = Array.isArray(body.notes) ? body.notes : [];
  if (!cats.length && !notes.length) return sendError(res, 400, '这个文件里没有可导入的内容');

  const backupName = `backup-${stampNow()}.json`;
  fs.writeFileSync(path.join(DATA_DIR, backupName), JSON.stringify(db, null, 2));
  pruneBackups();

  const catIds = new Set(db.categories.map((c) => c.id));
  /* 云端 / 备份里的分类 id 和本地不一定相同（两端各自生成 id），只按 id 去重
     会让同名分类每次同步都被当成新类别追加，侧栏就出现好几份「学习素材」。
     这里先按「父链名称路径」建立映射：路径相同就复用本地 id，并把传入 id
     映射到本地 id，笔记的 categoryId 也一起换，避免笔记挂到空壳上。 */
  const normName = (s) => String(s || '').trim().toLowerCase();
  const incomingById = new Map(cats.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c]));
  const incomingPath = (c) => {
    const seg = []; let cur = c, guard = 0;
    while (cur && guard++ < 32) {
      seg.unshift(normName(cur.name));
      cur = cur.parentId ? (incomingById.get(cur.parentId) || findCategory(cur.parentId)) : null;
    }
    return seg.join('\u0000');
  };
  const localPath = (c) => {
    const seg = []; let cur = c, guard = 0;
    while (cur && guard++ < 32) {
      seg.unshift(normName(cur.name));
      cur = cur.parentId ? findCategory(cur.parentId) : null;
    }
    return seg.join('\u0000');
  };
  const localByPath = new Map();
  for (const c of db.categories) {
    const k = localPath(c);
    if (!localByPath.has(k)) localByPath.set(k, c);
  }
  const alias = new Map(); // 传入 id -> 实际落地的本地 id
  for (const c of cats) if (c && typeof c.id === 'string' && catIds.has(c.id)) alias.set(c.id, c.id);
  let catAdded = 0;

  // 先处理父级已就位的，循环几轮把多层结构补齐
  let pending = cats.filter((c) => c && typeof c.id === 'string' && ID_RE.test(c.id) && !catIds.has(c.id));
  for (let round = 0; round < 20 && pending.length; round++) {
    const rest = [];
    for (const c of pending) {
      if (catIds.has(c.id)) continue;
      if (c.parentId && !catIds.has(c.parentId) && !alias.has(c.parentId)) { rest.push(c); continue; }
      const k = incomingPath(c);
      const same = localByPath.get(k);
      if (same) { alias.set(c.id, same.id); continue; } // 同名同路径：复用，不再新增
      const parentId = c.parentId ? (alias.get(c.parentId) || c.parentId) : null;
      const cat = {
        id: c.id,
        name: String(c.name || '未命名类别').slice(0, 60),
        parentId: catIds.has(parentId) ? parentId : null,
        createdAt: c.createdAt || now(),
        ...(Number.isInteger(c.color) && c.color >= 0 && c.color <= 7 ? { color: c.color } : {}),
      };
      db.categories.push(cat);
      catIds.add(c.id);
      localByPath.set(k, cat);
      alias.set(c.id, c.id);
      catAdded++;
    }
    if (rest.length === pending.length) break;
    pending = rest;
  }
  // 父级彻底找不到的，挂到顶层而不是丢弃
  for (const c of pending) {
    if (catIds.has(c.id)) continue;
    const k = incomingPath(c);
    const same = localByPath.get(k);
    if (same) { alias.set(c.id, same.id); continue; }
    const cat = {
      id: c.id,
      name: String(c.name || '未命名类别').slice(0, 60),
      parentId: null,
      createdAt: c.createdAt || now(),
    };
    db.categories.push(cat);
    catIds.add(c.id);
    localByPath.set(k, cat);
    alias.set(c.id, c.id);
    catAdded++;
  }

  let noteAdded = 0;
  let updated = 0;
  let skipped = 0;
  let lostFiles = 0;
  /* 这次真的写进本地的 id：只有它们能在收尾时 ack 掉。
     本地没推上去的改动不能跟着一起 ack，否则等于永久漏推。 */
  const touchedNotes = [];

  for (const n of notes) {
    if (!n || typeof n.id !== 'string' || !ID_RE.test(n.id)) continue;
    const incomingUpdated = Number(n.updatedAt) || 0;
    const incomingDeleted = Number(n.deletedAt) || 0;
    const exist = db.notes.find((x) => x.id === n.id);
    if (exist && (!lww || incomingUpdated <= (Number(exist.updatedAt) || 0))) {
      skipped++;
      continue;
    }
    const rawAtt = Array.isArray(n.attachments) ? n.attachments : [];
    const attachments = rawAtt.filter((a) => a && typeof a.disk === 'string'
      && DISK_RE.test(a.disk) && fs.existsSync(path.join(FILES_DIR, a.disk)));
    lostFiles += rawAtt.length - attachments.length;
    /* 云端行里的附件只有 path、没有本地 disk；覆盖时保留本地已有附件，
       否则手机上改过的笔记拉回电脑会把电脑上的原图覆盖成空。 */
    const finalAtt = exist && !attachments.length ? (exist.attachments || []) : attachments;
    const fields = {
      title: String(n.title || '无标题笔记').slice(0, 200),
      /* 云端库里可能还躺着 format:'md' 的旧行（收敛前推上去的）。
         导入时统一转成 HTML，格式收敛在这里完成。 */
      content: toRichHtml({ content: String(n.content || ''), format: n.format }),
      format: 'rich',
      categoryId: alias.get(n.categoryId) || (catIds.has(n.categoryId) ? n.categoryId : null),
      starred: !!n.starred,
      tags: Array.isArray(n.tags) ? n.tags.map(String).slice(0, 10) : [],
      attachments: finalAtt,
      createdAt: n.createdAt || now(),
      updatedAt: incomingUpdated || now(),
    };
    if (incomingDeleted) fields.deletedAt = incomingDeleted;
    if (exist) {
      snapshotVersion(exist, 'auto'); // 覆盖前留一份旧内容，误同步还能找回
      Object.assign(exist, fields);
      if (!incomingDeleted) delete exist.deletedAt;
      updated++;
    } else {
      db.notes.push(Object.assign({ id: n.id }, fields));
      noteAdded++;
    }
    touchedNotes.push(n.id);
  }

  /* 导入的备份里可能自带同父同名（旧版本留下的），落库后统一理一次。 */
  const catFixed = healCategories();
  persistNow();
  /* 从云端落地（mode=lww）的内容，本地此刻就等于来源：把它们 ack 掉。
     不 ack 的话下一轮上传会把它们当成「本机改动」再推回云端，来回打乒乓。
     手动导入备份不走这条 —— 那是本机新内容，本来就该推上去。 */
  if (lww) {
    const touchedCats = cats.map((c) => alias.get(c.id) || c.id).filter(Boolean);
    journalAckIds(touchedNotes, touchedCats);
    persistNow();
  }
  sendJSON(res, 200, { catAdded, noteAdded, updated, skipped, lostFiles, catFixed, backup: backupName });
}

/* 从云端拉回附件文件本体（本地版专用，配合 sync.js 的 doPull）。
   背景：云端行的 attachments 只有 {id,name,size,type,path}，没有本地 disk；
   过去的 /api/import 只能把这些元数据过滤掉，导致换电脑后正文里的
   /api/files/<id> 全部裂图。这里接收浏览器下载好的 base64，写进
   data/files/ 并用「云端原始 id」挂回笔记 —— 正文引用的是 id 不是 disk，
   所以 id 必须原样保留，disk 由服务端现生成（绝不接受客户端传 disk，防路径穿越）。 */
async function importCloudAtt(req, res) {
  const body = await readBody(req);
  const noteId = String(body.noteId || '');
  const attId = String(body.id || '');
  if (!ID_RE.test(noteId)) return sendError(res, 400, '笔记 id 不合法');
  if (!ID_RE.test(attId)) return sendError(res, 400, '附件 id 不合法');

  const note = db.notes.find((x) => x.id === noteId);
  if (!note) return sendError(res, 404, '笔记不存在，无法挂回附件');

  if (!Array.isArray(note.attachments)) note.attachments = [];
  /* 幂等：同一 id 已挂回过就跳过，避免重复拉取时堆积磁盘文件。 */
  if (note.attachments.some((a) => a && a.id === attId)) {
    return sendJSON(res, 200, { ok: true, skipped: true, id: attId });
  }

  const data = String(body.data || '');
  const b64 = data.includes(',') ? data.split(',').pop() : data;
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return sendError(res, 400, '空附件');

  /* disk 名一律服务端生成，格式与 POST /api/notes/:id/attachments 一致，
     保证通过 DISK_RE，serveFile 的 safeJoin 才放行。 */
  const ext = path.extname(String(body.name || '')).slice(0, 10).replace(/[^\w.]/g, '') || '';
  const diskName = `att_${uid()}${ext}`;
  await fsp.writeFile(path.join(FILES_DIR, diskName), buf);

  note.attachments.push({
    id: attId,
    name: String(body.name || 'file').slice(0, 200),
    size: buf.length,
    type: String(body.type || 'application/octet-stream').slice(0, 100),
    disk: diskName,
    createdAt: Number(body.createdAt) || now(),
  });
  /* 不顶 updatedAt：附件补回是同步落地，不是用户编辑，避免污染 LWW 与历史版本。 */
  scheduleSave();
  return sendJSON(res, 200, { ok: true, id: attId, size: buf.length, disk: diskName });
}

// ---------------------------------------------------------------- 局域网访问
/**
 * 开启 --lan 后，非本机（非回环地址）的请求必须携带正确访问码。
 * 访问码是 6 位数字，首次启动自动生成并写入 data/access-code.txt；
 * 删掉该文件重启即可换新码。本机访问不受任何影响。
 */
const PIN_FILE = path.join(DATA_DIR, 'access-code.txt');
const COOKIE_NAME = 'sj_key';
const COOKIE_MAX_AGE = 30 * 24 * 3600; // 30 天，手机不用反复输入
const FAIL_LIMIT = 8;                  // 连续错 8 次
const FAIL_LOCK_MS = 5 * 60 * 1000;    // 锁 5 分钟
const loginFails = new Map();          // ip -> { n, until }

let accessPin = '';
let accessKey = '';

function initAccess() {
  if (!LAN) return;
  try {
    accessPin = fs.readFileSync(PIN_FILE, 'utf8').trim();
  } catch (e) {
    accessPin = '';
  }
  if (!/^\d{6}$/.test(accessPin)) {
    accessPin = String(crypto.randomInt(100000, 1000000));
    const tmp = PIN_FILE + '.tmp';
    fs.writeFileSync(tmp, accessPin + '\n');
    fs.renameSync(tmp, PIN_FILE);
  }
  accessKey = crypto.createHash('sha256').update('shijian-access:' + accessPin).digest('hex').slice(0, 40);
}

function isLocalRequest(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function getCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** 返回 true 表示请求已被拦截 */
function guardAccess(req, res, pathname) {
  if (!LAN || isLocalRequest(req)) return false;
  if (pathname === '/api/lan-login') return false;
  if (safeEqual(getCookie(req, COOKIE_NAME), accessKey)) return false;
  if (pathname.startsWith('/api/')) {
    sendError(res, 401, '需要访问码');
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(loginPage());
  }
  return true;
}

/** 手机登录页：单文件内联，不依赖 public 下的资源 */
/* 登录页品牌笔触：mark.png 的 data URI（12KB）。
   未登录时 guardAccess 会把任何路径都拦成登录页，所以 /icons/* 在这里不可用——
   外链会被截成 HTML，mask 拿不到图会让元素整体消失（不是「不遮罩」），必须内联。 */
const MARK_PNG = 'data:image/png;base64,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';
function loginPage(msg = '') {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>留白 · 输入访问码</title><style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
font:16px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
background:#f6f5f2;color:#2c2c2c}
.card{width:100%;max-width:340px;background:#fff;border-radius:18px;padding:32px 24px;
box-shadow:0 8px 32px rgba(0,0,0,.08);text-align:center}
/* 品牌区：与主程序/云端共用同一笔（mark.png 当 alpha 蒙版上色），
   不再用「圆角方块 + 衬线拾字」那一代画法。父元素描影、::before 承担 mask ——
   CSS 里 filter 先于 mask 生效，写在同一元素上会被自己的 mask 剪掉。 */
.logo{width:70px;height:34px;margin:0 auto 18px;position:relative;
filter:drop-shadow(0 1px 1px rgba(47,58,48,.26)) drop-shadow(0 2px 4px rgba(47,58,48,.18))}
.logo::before{content:"";position:absolute;inset:0;background:#6a8a6d;
-webkit-mask:url("${MARK_PNG}") center/contain no-repeat;
mask:url("${MARK_PNG}") center/contain no-repeat}
h1{font-size:19px;font-weight:600;margin-bottom:6px}
p{font-size:13.5px;color:#8a8a86;margin-bottom:22px;line-height:1.55}
input{width:100%;padding:14px 16px;font-size:24px;letter-spacing:10px;text-align:center;
border:1.5px solid #e2e0db;border-radius:12px;outline:none;background:#fbfaf8;
font-variant-numeric:tabular-nums;font-weight:600;color:#2c2c2c}
input:focus{border-color:#6a8a6d;background:#fff}
input::placeholder{font-size:15px;letter-spacing:1px;color:#b9b5ac;font-weight:400}
button{width:100%;margin-top:14px;padding:14px;font-size:16px;font-weight:600;color:#fff;
background:#6a8a6d;border:0;border-radius:12px;cursor:pointer}
button:active{background:#557258}
button:disabled{opacity:.55}
.err{min-height:20px;margin-top:12px;font-size:13px;color:#c0392b}
@media (prefers-color-scheme:dark){
body{background:#1c1c1a;color:#e8e6e1}.card{background:#262624;box-shadow:0 8px 32px rgba(0,0,0,.4)}
h1{color:#e8e6e1}input{background:#1f1f1d;border-color:#3a3a37;color:#e8e6e1}
.logo::before{background:#90b092}
}
</style></head><body>
<form class="card" onsubmit="return false">
  <div class="logo" aria-hidden="true"></div>
  <h1>留白 · 私有笔记库</h1>
  <p>请输入电脑上黑窗口里显示的 6 位访问码</p>
  <input id="pin" type="tel" inputmode="numeric" maxlength="6" autocomplete="one-time-code"
    placeholder="6 位数字" autofocus>
  <button id="go">进入</button>
  <div class="err" id="err">${msg}</div>
</form>
<script>
var pin = document.getElementById('pin'), go = document.getElementById('go'),
    err = document.getElementById('err');
pin.addEventListener('input', function () {
  this.value = this.value.replace(/\\D/g, '').slice(0, 6);
  if (this.value.length === 6) submit();
});
pin.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
function submit() {
  var v = pin.value;
  if (v.length !== 6) { err.textContent = '请输入 6 位数字'; return; }
  go.disabled = true; err.textContent = '';
  fetch('/api/lan-login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: v })
  }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (x) {
      if (x.ok) { location.replace('/'); return; }
      go.disabled = false; err.textContent = x.d.error || '访问码不对';
      pin.value = ''; pin.focus();
    })
    .catch(function () { go.disabled = false; err.textContent = '网络异常，请重试'; });
}
document.getElementById('go').onclick = submit;
</script></body></html>`;
}

async function handleLanLogin(req, res) {
  const ip = req.socket.remoteAddress || '?';
  const rec = loginFails.get(ip);
  if (rec && rec.until > Date.now()) {
    const min = Math.ceil((rec.until - Date.now()) / 60000);
    return sendError(res, 429, '尝试次数过多，请 ' + min + ' 分钟后再试');
  }
  const body = await readBody(req);
  const pin = String(body.pin || '').replace(/\D/g, '');
  if (!safeEqual(pin, accessPin)) {
    const n = (rec ? rec.n : 0) + 1;
    const lock = n >= FAIL_LIMIT;
    loginFails.set(ip, { n: lock ? 0 : n, until: lock ? Date.now() + FAIL_LOCK_MS : 0 });
    return sendError(res, 401, lock ? '错误次数过多，已锁定 5 分钟' : '访问码不对');
  }
  loginFails.delete(ip);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Set-Cookie': COOKIE_NAME + '=' + accessKey + '; Path=/; Max-Age=' + COOKIE_MAX_AGE + '; HttpOnly; SameSite=Lax',
  });
  res.end(JSON.stringify({ ok: true }));
}

// ---------------------------------------------------------------- 服务
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (guardAccess(req, res, pathname)) return;
    if (pathname === '/api/lan-login' && req.method === 'POST') return await handleLanLogin(req, res);
    if (pathname === '/api/export') return exportAll(res);
    if (pathname === '/api/import' && req.method === 'POST') return await importAll(req, res, url.searchParams);
    if (pathname === '/api/cloud-att' && req.method === 'POST') return await importCloudAtt(req, res);
    if (pathname === '/api/restart' && req.method === 'POST') return await restartService(req, res);
    if (pathname === '/api/shutdown' && req.method === 'POST') return await shutdownService(req, res);
    if (pathname.startsWith('/api/files/')) return serveFile(req, res, pathname.split('/').pop());
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, url.searchParams);
    return serveStatic(req, res, pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendError(res, e.status || 500, e.message || '服务器内部错误');
    else res.end();
  }
});

fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(VERSIONS_DIR, { recursive: true });
loadDB();
initAccess();

function openBrowser(url) {
  const { spawn } = require('child_process');
  try {
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) { /* 打不开浏览器也不影响服务 */ }
}

/**
 * 重启本地服务（设置面板的「重启服务」按钮调用）。
 *
 * 落盘 → 回包 → spawn 一个全新的 detached node server.js → 旧进程退出。
 * 因为 server.js 用同一个端口，新进程要带 --restarted 标记，
 * 启动时先等旧进程真正释放端口，否则会被 start() 的 ALREADY_RUNNING
 * 保护误判成「重复启动」而自杀，结果两边都没了。
 *
 * 只接受本机调用；LAN 模式还要访问码。整段不 await 外部 IO，回包后延时执行，
 * 保证 HTTP 响应先到前端，前端才能进入「等待新进程」的轮询。
 */
async function restartService(req, res) {
  if (!isLocalRequest(req)) return sendError(res, 403, '仅本机可以重启服务');
  if (restarting) return sendJSON(res, 409, { error: '正在重启中，请稍候' });
  restarting = true;

  // 重启前的最后一道保险：把还在防抖窗口里的改动立即写盘。
  try { persistNow(); } catch (e) { console.error('重启前保存失败', e); }
  sendJSON(res, 200, { ok: true, bootId: BOOT_ID, mode: 'process' });

  setTimeout(() => {
    const { spawn } = require('child_process');
    // 透传原始命令行参数（去掉 --open 避免又弹一个浏览器），
    // 加 --restarted 让新进程进入「等端口释放」分支。cwd 必须保留，
    // 否则 server.js 里所有相对 __dirname 的路径都会错。
    const rawArgs = process.argv.slice(2).filter((a) => a !== '--open' && a !== '--restarted');
    const args = [path.join(ROOT, 'server.js')].concat(rawArgs, ['--restarted']);
    try {
      const child = spawn(process.execPath, args, {
        cwd: process.cwd(),
        env: Object.assign({}, process.env, { SHIJIAN_OPEN: '0' }),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      console.log('  [重启] 新进程已拉起，PID ' + child.pid);
    } catch (e) {
      console.error('  [重启] 拉起新进程失败：', e);
      restarting = false;
      return;
    }
    // 先关监听再退出；新进程那边会等端口真正空闲。
    try { server.close(); } catch (e) { /* ignore */ }
    setTimeout(() => process.exit(0), 200);
  }, 250);
}

/* POST /api/shutdown —— 优雅停止，专供 停止.ps1 调用。
   为什么必须走 HTTP 而不是信号：
   Windows 上 Stop-Process -Force 走的是 TerminateProcess，进程被直接摘掉，
   SIGTERM / beforeExit 一个都不会触发；而 saveTimer 有 120ms 防抖，
   用户点完最后一个 ✅ 立刻关窗口，那 120ms 内的改动就永久丢了。
   只有「进程自己收到请求 → 先 persistNow() → 再退出」这条路真的能兜住。
   仅本机可调。 */
async function shutdownService(req, res) {
  if (!isLocalRequest(req)) return sendError(res, 403, '仅本机可以停止服务');
  let saved = false;
  try { persistNow(); saved = true; } catch (e) { console.error('停止前保存失败', e); }
  sendJSON(res, 200, { ok: true, saved });
  setTimeout(() => {
    try { server.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  }, 150);
}

/* 兜底：终端里 Ctrl+C（SIGINT）或别处发 SIGTERM 时也先落盘。
   注意这条路在 Stop-Process -Force 下不生效，真正的兜底是上面那个接口。 */
['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((sig) => {
  process.on(sig, () => {
    try { persistNow(); } catch (e) { /* 退出路径上不再抛 */ }
    process.exit(0);
  });
});

/** 等待端口空闲（供 --restarted 新进程用），返回 Promise<boolean>：true=已空闲 */
function waitPortFree(port, timeoutMs = 20000) {
  const net = require('net');
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const probe = () => {
      const s = net.connect({ host: '127.0.0.1', port });
      let done = false;
      const finish = (free) => {
        if (done) return;
        done = true;
        try { s.destroy(); } catch (_) {}
        if (free || Date.now() >= deadline) return resolve(free);
        setTimeout(probe, 250);
      };
      s.once('connect', () => finish(false)); // 还有人占着
      s.once('error', () => finish(true));    // 连不上 = 空闲了
      s.setTimeout(800, () => finish(false));
    };
    probe();
  });
}

/**
 * 端口上的服务是不是另一个「留白」实例？
 * 用来防止双击两次启动.bat 起两个进程 —— 两个进程各持一份内存数据，
 * 保存时整份写盘，后写的那个会把前一个的改动整片覆盖掉（实测会丢笔记）。
 * 只认「200 + application/json」两个特征，不读响应体，避免大库时被 1MB+ 的 state 拖住。
 */
function probeShijian(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/state', timeout: 900 },
      (res) => {
        const ct = String(res.headers['content-type'] || '');
        res.resume();
        resolve(res.statusCode === 200 && ct.indexOf('application/json') >= 0);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

/**
 * 启动服务；端口被占用时先判断是不是重复启动，是则报 ALREADY_RUNNING，
 * 是别的程序占用才向上顺延端口，最多试 12 次。
 * @returns {Promise<import('http').Server>} 已监听的 server 实例
 */
function start(port = PORT, host = BIND_HOST, tries = 12) {
  return new Promise((resolve, reject) => {
    const tryListen = (p, left) => {
      server.removeAllListeners('listening');
      const onError = (e) => {
        server.removeListener('error', onError);
        server.removeAllListeners('listening');
        if (e.code !== 'EADDRINUSE') return reject(e);
        probeShijian(p).then((isOurs) => {
          if (isOurs) {
            const err = new Error('留白已经在运行');
            err.code = 'ALREADY_RUNNING';
            err.port = p;
            return reject(err);
          }
          if (left > 0) tryListen(p + 1, left - 1);
          else reject(e);
        });
      };
      server.once('error', onError);
      server.once('listening', () => {
        server.removeListener('error', onError);
        const realPort = server.address().port;
        console.log('');
        console.log('  留白已启动');
        console.log('  http://localhost:' + realPort);
        console.log('  数据目录：' + DATA_DIR);
        if (LAN) {
          console.log('');
          console.log('  ────────────────────────────────────────');
          console.log('   手机访问（需与电脑连同一个 WiFi）');
          Object.values(require('os').networkInterfaces()).flat().forEach((n) => {
            if (n && n.family === 'IPv4' && !n.internal) {
              console.log('   地址：http://' + n.address + ':' + realPort);
            }
          });
          console.log('   访问码：' + accessPin);
          console.log('  ────────────────────────────────────────');
          console.log('   换访问码：删除 data/access-code.txt 后重启');
          console.log('   注意：别在公共 WiFi 下开启手机访问');
          console.log('');
        }
        console.log('  关闭这个窗口即可退出\n');
        /* 常驻进程的日常维护：回收站过期清理、备份裁剪、当日自动备份。
           unref 让定时器不拖住进程退出（停止脚本仍能立即关闭）。 */
        setInterval(runMaintenance, MAINT_MS).unref();
        resolve(server);
      });
      server.listen(p, host);
    };
    tryListen(port, tries);
  });
}

if (require.main === module) {
  const wantOpen = process.argv.includes('--open') || process.env.SHIJIAN_OPEN === '1';
  const isRestart = process.argv.includes('--restarted');
  /* 重启拉起的新进程：先等旧进程释放端口再监听。否则 start() 探测到端口上
     还是旧的留白自己，会判成 ALREADY_RUNNING 直接退出，造成「重启后服务没了」。 */
  const boot = isRestart ? waitPortFree(PORT).then(() => start(PORT)) : start(PORT);
  boot
    .then((srv) => {
      if (wantOpen) openBrowser(`http://localhost:${srv.address().port}`);
    })
    .catch((e) => {
      /* 重复启动：不新开进程，直接把已经跑着的那个窗口调到前面 */
      if (e.code === 'ALREADY_RUNNING') {
        const url = `http://localhost:${e.port}`;
        console.log('');
        console.log('  留白已经在运行了：' + url);
        console.log('  为避免两个窗口同时改同一份数据造成覆盖，这次不重复启动。');
        if (wantOpen) {
          console.log('  正在为你打开已经运行的那个窗口…');
          openBrowser(url);
        }
        console.log('');
        setTimeout(() => process.exit(0), wantOpen ? 1200 : 200);
        return;
      }
      console.error('\n  启动失败：' + e.message);
      if (e.code === 'EADDRINUSE') console.error('  端口被占用，请关闭占用程序或设置环境变量 PORT=8080 后重试。');
      console.error('');
      setTimeout(() => process.exit(1), 3000);
    });
}

module.exports = { start, server, PORT };
