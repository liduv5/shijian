/* 一键重编桌面壳：cargo build --release → 同步到 bin\shijian.exe
   ============================================================
   为什么要有这一步：
     cargo 的产物在 shell/src-tauri/target/release（约 1.5GB 缓存目录），
     不适合当"成品位置"；bin\shijian.exe 是稳定入口，启动.vbs 优先用它。

   用法：
     node scripts/build-shell.js            编译 + 同步 bin
     node scripts/build-shell.js --no-copy  只编译，不动 bin
     node scripts/build-shell.js --force    先结束正在运行的 shijian.exe 再编译
   ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SHELL_DIR = path.join(ROOT, 'shell', 'src-tauri');
const MANIFEST = path.join(SHELL_DIR, 'Cargo.toml');
const BUILT = path.join(SHELL_DIR, 'target', 'release', 'shijian.exe');
const BIN_DIR = path.join(ROOT, 'bin');
const BIN = path.join(BIN_DIR, 'shijian.exe');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const noCopy = flag('--no-copy');
const force = flag('--force');

const mb = (n) => (n / 1024 / 1024).toFixed(2) + ' MB';

function runningPids() {
  if (process.platform !== 'win32') return [];
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq shijian.exe', '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
  });
  return (r.stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /shijian\.exe/i.test(l))
    .map((l) => l.split('","')[1] || '?');
}

function fail(msg) {
  console.error('\n失败：' + msg);
  process.exit(1);
}

/* 1. 运行中的壳会锁住 exe，先处理 */
let pids = runningPids();
if (pids.length) {
  if (!force) {
    fail(
      'shijian.exe 正在运行（PID ' + pids.join(', ') + '）。\n' +
      '请先在托盘右键「退出」，或加 --force 让脚本结束它后重编。'
    );
  }
  console.log('[0/2] 结束运行中的 shijian.exe：' + pids.join(', '));
  spawnSync('taskkill', ['/IM', 'shijian.exe', '/F'], { stdio: 'ignore' });
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const deadline = Date.now() + 8000;
  while (runningPids().length && Date.now() < deadline) sleep(200);
  pids = runningPids();
  if (pids.length) fail('进程仍未退出（PID ' + pids.join(', ') + '），请手动退出托盘后重试。');
}

if (!fs.existsSync(MANIFEST)) fail('找不到壳工程：' + MANIFEST);

/* 2. 编译 */
console.log('[1/2] cargo build --release');
let cargo = 'cargo';
let r = spawnSync(cargo, ['build', '--release', '--manifest-path', MANIFEST], {
  stdio: 'inherit',
  cwd: SHELL_DIR,
});
if (r.error && r.error.code === 'ENOENT') {
  const fallback = path.join(process.env.USERPROFILE || '', '.cargo', 'bin', 'cargo.exe');
  if (!fs.existsSync(fallback)) fail('找不到 cargo（PATH 与 ' + fallback + ' 都没有）。');
  cargo = fallback;
  r = spawnSync(cargo, ['build', '--release', '--manifest-path', MANIFEST], {
    stdio: 'inherit',
    cwd: SHELL_DIR,
  });
}
if (r.status !== 0) {
  fail(
    'cargo 编译失败（退出码 ' + r.status + '）。\n' +
    '常见原因：壳仍在运行导致 os error 5；或 BuildTools/SDK 组件缺失。'
  );
}
if (!fs.existsSync(BUILT)) fail('编译完成但没找到产物：' + BUILT);

/* 3. 同步成品 */
if (noCopy) {
  console.log('\n完成（--no-copy）：' + BUILT + '  ' + mb(fs.statSync(BUILT).size));
  process.exit(0);
}
console.log('[2/2] 同步 bin\\shijian.exe');
fs.mkdirSync(BIN_DIR, { recursive: true });
fs.copyFileSync(BUILT, BIN);
if (fs.statSync(BIN).size < 1024 * 1024) fail('复制后的 exe 异常，检查 ' + BIN);

console.log('\n完成：' + BIN + '  ' + mb(fs.statSync(BIN).size));
console.log('bin/shijian.exe 已纳入 git 同步：提交壳改动时一并 git add bin/shijian.exe。');
console.log('启动入口仍是 拾笺\\启动.vbs（优先 bin，缺失时回退 target\\release）。');
