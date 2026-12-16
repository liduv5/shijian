/* 一键发布：把「改完代码 → 上线」之间所有能自动化的环节收进一条命令
   ============================================================
   以前每次发布要手工按顺序做这些事，漏一步就出事故：
     跑两端测试 → 跑契约差分 → 判断要不要进位 → bump 构建号
     → 校验 8 处版本位 → commit → push → 部署 → 线上核验 16 个文件 md5

   现在：
     node scripts/publish.js            全流程（校验 → 测试 → 契约 → 进位 → 提交 → 推送 → 给出部署待办）
     node scripts/publish.js --check    只体检，不写文件、不提交（改动提交前先看一遍用这个）
     node scripts/publish.js --verify   发布后线上核验（16 文件 md5 + 版本位 + 旧版残留）

   可选参数：
     --skip-tests   跳过两端测试（仅紧急时用，不推荐）
     --no-bump      不移位构建号（版本位已手工确认时用）
     -m "说明"      自定义提交说明，默认「发布 <构建号>」

   为什么云端部署那一步不在这里：部署走的是宿主提供的应用发布能力，
   本地没有对应的命令行入口，只能由助手的发布工具执行。
   所以脚本跑到最后会打印「待部署」，然后由助手调用发布工具，
   发布完再跑 --verify 收尾。一条命令能到的地方都到了。
   ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLOUD_REL = '拾笺云端';
const BUILD_FILE = path.join(ROOT, 'build.json');

/* 线上要核验的文件：与 index.html 直接加载的资源保持一致 */
const ONLINE_FILES = [
  'index.html', 'app.js', 'style.css', 'local.js', 'cat-core.js', 'notes-core.js',
  'api-contract.js', 'app-media.js', 'sjplus.js', 'sjplus.css', 'pwa.js', 'sw.js',
  'mobilesync.js', 'manifest.webmanifest', 'dl.html', 'quick.html',
  'mindmap-core.js', 'mindmap-ui.js', 'vendor/sj-mindmap.js', 'vendor/sj-mindmap.css',
];

/* 分享口令（不是密钥，本身就在分享链接里） */
const SHARECODE = 'X4WPKTHLIN';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};

const OPT = {
  check: flag('--check'),
  verify: flag('--verify'),
  skipTests: flag('--skip-tests'),
  noBump: flag('--no-bump'),
  message: argOf('-m'),
};

/* ---------- 小工具 ---------- */

let failures = 0;
const t0 = Date.now();

function step(title) {
  console.log('\n\x1b[1m▶ ' + title + '\x1b[0m');
}
function ok(msg) { console.log('  \x1b[32m✓\x1b[0m ' + msg); }
function bad(msg) { console.log('  \x1b[31m✗\x1b[0m ' + msg); failures++; }
function info(msg) { console.log('  · ' + msg); }
function warn(msg) { console.log('  \x1b[33m!\x1b[0m ' + msg); }

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts,
  });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const node = (args) => run(process.execPath, args);
/* core.quotepath=false 是必须的：默认 git 会把中文路径转义成 "\346\213\276..."，
   那样 startsWith('拾笺云端/') 永远不成立，脚本会误判「没有云端改动」。 */
const git = (args, opts = {}) => run('git', ['-c', 'core.quotepath=false', ...args], opts);

function readBuild() {
  return JSON.parse(fs.readFileSync(BUILD_FILE, 'utf8')).build;
}

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

/* 从 .genie 标记文件推出线上域名，避免把域名写死 */
function onlineBase() {
  const marker = fs.readdirSync(ROOT).find((f) => /^\.wbapp_.*\.genie$/.test(f));
  if (!marker) return null;
  const txt = fs.readFileSync(path.join(ROOT, marker), 'utf8');
  const id = (txt.match(/^appId:\s*(\S+)/m) || [])[1];
  if (!id) return null;
  return 'https://wbapp-' + id.replace(/^wbapp_/, '').toLowerCase() + '.app.workbuddy.host/';
}

/* ---------- 步骤：工作区与改动面 ---------- */

function inspectWorkspace() {
  step('1/6  工作区状态');
  const st = git(['status', '--porcelain']);
  if (st.code !== 0) {
    bad('git 不可用：' + (st.err || '未知错误'));
    return null;
  }
  const lines = st.out ? st.out.split('\n') : [];
  const cloud = lines.filter((l) => l.slice(3).startsWith(CLOUD_REL + '/'));
  const desk = lines.filter((l) => l.slice(3).startsWith('拾笺/') && !l.slice(3).startsWith(CLOUD_REL + '/'));
  const other = lines.filter((l) => !cloud.includes(l) && !desk.includes(l));

  if (!lines.length) {
    ok('工作区干净，没有待提交改动');
  } else {
    info('待提交 ' + lines.length + ' 个文件' + (cloud.length ? '，其中云端 ' + cloud.length + ' 个' : ''));
    for (const l of lines.slice(0, 20)) info('    ' + l);
    if (lines.length > 20) info('    …还有 ' + (lines.length - 20) + ' 个');
  }

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).out || 'master';
  const head = git(['rev-parse', '--short', 'HEAD']).out;
  info('分支 ' + branch + '，HEAD ' + head);

  return { dirty: lines.length > 0, cloudDirty: cloud.length > 0, deskDirty: desk.length > 0, lines, branch, head };
}

/* ---------- 步骤：构建号 ---------- */

function handleBuild(ws) {
  step('2/6  构建号');

  if (OPT.check) {
    const r = node(['scripts/bump-build.js', '--check']);
    if (r.code === 0) ok(r.out || '版本位一致');
    else bad('版本位漂移：' + (r.out || r.err));
    if (ws.dirty && ws.cloudDirty) info('（体检模式，不自动进位；真正发布会进位到下一号）');
    return readBuild();
  }

  /* 只有云端代码有改动才需要进位：只动电脑端时发布手机端没有意义 */
  if (!ws.cloudDirty) {
    info('本次没有 ' + CLOUD_REL + '/ 的改动，跳过进位');
    const r = node(['scripts/bump-build.js', '--check']);
    if (r.code === 0) ok('版本位一致：' + readBuild());
    else warn('版本位有漂移，但本次不发布云端，不影响');
    return readBuild();
  }

  if (OPT.noBump) {
    info('按 --no-bump 跳过进位');
  } else {
    const r = node(['scripts/bump-build.js', '--next']);
    if (r.code !== 0) {
      bad('进位失败：' + (r.out || r.err));
      return readBuild();
    }
    ok('进位到 ' + readBuild());
  }

  const chk = node(['scripts/bump-build.js', '--check']);
  if (chk.code === 0) ok(chk.out || '版本位一致');
  else bad('版本位漂移：' + (chk.out || chk.err));

  return readBuild();
}

/* ---------- 步骤：测试与契约 ---------- */

function runTests() {
  step('3/6  回归测试');
  if (OPT.skipTests) {
    warn('按 --skip-tests 跳过（本次没有测试兜底）');
    return;
  }
  const suites = [
    ['电脑端', ['拾笺/tests/run.js']],
    ['云端', ['拾笺云端/tests/run.js']],
  ];
  for (const [name, args] of suites) {
    const r = node(args);
    const tail = (r.out || '').split('\n').filter(Boolean).slice(-1)[0] || '';
    if (r.code === 0) ok(name + '：' + tail);
    else bad(name + ' 失败：' + (tail || r.err || '退出码 ' + r.code));
  }
}

function runContract() {
  step('4/6  契约差分');
  const r = node(['scripts/contract-diff.js']);
  const tail = (r.out || '').split('\n').filter(Boolean).slice(-1)[0] || '';
  if (r.code === 0) ok(tail || '无漂移');
  else bad('契约漂移：' + (tail || r.err));
}

/* ---------- 步骤：提交与推送 ---------- */

function commitAndPush(ws, build) {
  step('5/6  提交与推送');

  if (!ws.dirty) {
    /* 干净工作区：确认本地与远端是否一致；有未推送提交就补推 */
    git(['fetch', 'origin', ws.branch], { timeout: 60000 });
    const ahead = Number(git(['rev-list', '--count', 'origin/' + ws.branch + '..HEAD']).out || 0);
    const behind = Number(git(['rev-list', '--count', 'HEAD..origin/' + ws.branch]).out || 0);
    if (ahead === 0 && behind === 0) { ok('本地与远端一致（' + ws.head + '），无需推送'); return true; }
    if (behind > 0) {
      bad('落后远端 ' + behind + ' 个提交，先 git pull 再发布');
      return false;
    }
    if (OPT.check) { info('体检模式：有 ' + ahead + ' 个提交未推送（不代你推）'); return true; }
    info('工作区干净，但有 ' + ahead + ' 个提交未推送，补推');
    const ps = git(['push', 'origin', ws.branch], { timeout: 120000 });
    if (ps.code !== 0) {
      bad('推送失败：' + (ps.err || ps.out));
      warn('GitHub 443 偶尔会被切断，可稍后重试；或检查 SSH 22 是否可用（git@github.com:liduv5/shijian.git）');
      return false;
    }
    ok('已推送到 origin/' + ws.branch);
    git(['fetch', 'origin', ws.branch], { timeout: 60000 });
    const a2 = git(['rev-list', '--count', 'origin/' + ws.branch + '..HEAD']).out || '?';
    const b2 = git(['rev-list', '--count', 'HEAD..origin/' + ws.branch]).out || '?';
    if (a2 === '0' && b2 === '0') ok('本地与远端一致');
    else warn('本地与远端不完全一致：领先 ' + a2 + '，落后 ' + b2);
    return true;
  }

  if (OPT.check) {
    info('体检模式，不提交');
    return true;
  }

  const add = git(['add', '-A']);
  if (add.code !== 0) { bad('git add 失败：' + add.err); return false; }

  const msg = OPT.message || ('发布 ' + build);
  const ci = git(['commit', '-m', msg]);
  if (ci.code !== 0) { bad('git commit 失败：' + (ci.err || ci.out)); return false; }
  const head = git(['rev-parse', '--short', 'HEAD']).out;
  ok('提交 ' + head + '：' + msg);

  const ps = git(['push', 'origin', ws.branch], { timeout: 120000 });
  if (ps.code !== 0) {
    bad('推送失败：' + (ps.err || ps.out));
    warn('GitHub 443 偶尔会被切断，可稍后重试；或检查 SSH 22 是否可用（git@github.com:liduv5/shijian.git）');
    return false;
  }
  ok('已推送到 origin/' + ws.branch);

  git(['fetch', 'origin', ws.branch], { timeout: 60000 });
  const ahead = git(['rev-list', '--count', 'origin/' + ws.branch + '..HEAD']).out || '?';
  const behind = git(['rev-list', '--count', 'HEAD..origin/' + ws.branch]).out || '?';
  if (ahead === '0' && behind === '0') ok('本地与远端一致');
  else warn('本地与远端不完全一致：领先 ' + ahead + '，落后 ' + behind);
  return true;
}

/* ---------- 步骤：发布待办 ---------- */

function reportDeploy(ws, build) {
  step('6/6  下一步');
  if (OPT.check) {
    console.log('\n  体检模式：没有提交、没有推送，改动仍在本地。');
    if (ws.dirty && ws.cloudDirty) console.log('  正式发布时会把构建号进位后一起提交。');
    return;
  }
  if (!ws.cloudDirty) {
    console.log('\n  本次没有云端改动，不需要发布手机端。');
    console.log('  改动已同步到 GitHub，\x1b[1m办公电脑下次用之前先 git pull\x1b[0m。');
    return;
  }
  console.log('\n  本地环节全部完成，构建号 ' + build + '。');
  console.log('  剩下云端部署需要助手执行：说一声「发布」即可。');
  console.log('  部署完成后跑核验收尾：\x1b[1mnode scripts/publish.js --verify\x1b[0m');
}

/* ---------- 线上核验 ---------- */

async function verifyOnline() {
  const base = onlineBase();
  if (!base) { bad('找不到 .wbapp_*.genie，无法确定线上域名'); return; }
  const build = readBuild();
  step('线上核验  ' + base);
  info('期望构建号 ' + build);

  let md5Bad = 0, verBad = 0, residual = 0;

  for (const f of ONLINE_FILES) {
    const localPath = path.join(ROOT, CLOUD_REL, f);
    let local;
    try { local = fs.readFileSync(localPath); }
    catch { bad(f + ' 本地不存在'); md5Bad++; continue; }

    let res, online;
    try {
      res = await fetch(base + f + '?sharecode=' + SHARECODE + '&v=' + Date.now());
      online = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      bad(f + ' 拉取失败：' + e.message);
      md5Bad++;
      continue;
    }
    const same = res.ok && md5(online) === md5(local);
    if (!same) md5Bad++;
    const line = (same ? '  \x1b[32m✓\x1b[0m ' : '  \x1b[31m✗\x1b[0m ') + f +
      '  ' + res.status + '  local=' + md5(local).slice(0, 10) + ' online=' + md5(online).slice(0, 10);
    console.log(line);
  }

  console.log('');
  for (const f of ONLINE_FILES) {
    let txt;
    try {
      const res = await fetch(base + f + '?sharecode=' + SHARECODE + '&v=' + Date.now());
      txt = await res.text();
    } catch { continue; }
    const hits = [...new Set(txt.match(/20\d{2}-\d{2}-\d{2}-\d{3}/g) || [])];
    if (!hits.length) continue;
    const good = hits.length === 1 && hits[0] === build;
    if (!good) verBad++;
    console.log('  ' + (good ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m') + ' ' + f + '  ' + hits.join(','));
    const old = hits.filter((v) => v !== build);
    if (old.length) { residual++; console.log('  \x1b[31m✗\x1b[0m 残留 ' + f + ' ' + old.join(',')); }
  }

  console.log('\n结果：md5 不一致 ' + md5Bad + ' / 版本位异常 ' + verBad + ' / 旧版残留 ' + residual);
  if (md5Bad || verBad || residual) failures++;
  else ok('线上与本地完全一致');
}

/* ---------- 用法 ---------- */

if (flag('--help') || flag('-h')) {
  console.log(`拾笺 · 一键发布

  node scripts/publish.js             全流程：检查 → 测试 → 契约 → 进位 → 提交 → 推送
  node scripts/publish.js --check     只体检，不改文件、不提交、不推送
  node scripts/publish.js --verify    发布后线上核验（16 文件 md5 + 版本位 + 旧版残留）

  --skip-tests   跳过两端测试（仅紧急时用）
  --no-bump      不进位构建号
  -m "说明"      自定义提交说明，默认「发布 <构建号>」

  部署本身没有本地 CLI，脚本跑完会打印「待部署」，由助手调用发布工具完成。`);
  process.exit(0);
}

/* ---------- 主流程 ---------- */

(async () => {
  if (OPT.verify) {
    await verifyOnline();
    return finish();
  }

  console.log('\x1b[1m拾笺 · ' + (OPT.check ? '发布体检' : '一键发布') + '\x1b[0m');

  const ws = inspectWorkspace();
  if (!ws) return finish();

  const build = handleBuild(ws);
  runTests();
  runContract();

  if (failures) {
    console.log('\n\x1b[31m有检查未通过，已停止，未提交也未推送。\x1b[0m');
    return finish();
  }

  if (!commitAndPush(ws, build)) return finish();

  reportDeploy(ws, build);
  finish();
})();

function finish() {
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('\n' + (failures ? '\x1b[31m失败 ' + failures + ' 项\x1b[0m' : '\x1b[32m全部通过\x1b[0m') + '  用时 ' + sec + 's');
  process.exit(failures ? 1 : 0);
}
