/* 把 拾笺云端 的运行时静态资源同步进鸿蒙壳的 rawfile/web。
   用途：断网时由壳的 onInterceptRequest 直接从安装包返回页面，不再依赖云端
   可达或 Service Worker 缓存是否还在；在线时仍加载云端最新页面。
   由 build-hap.bat 在每次构建前自动执行；生成的 rawfile/web 不提交（见 .gitignore）。 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = __dirname;
/* 源目录优先取参数 / 环境变量，其次仓库内相对路径，最后兼容 D://sj-harmony 构建目录。 */
const src = [
  process.argv[2],
  process.env.SJ_CLOUD_DIR,
  path.resolve(root, '..', '拾笺云端'),
  path.resolve(root, '..', '..', 'Program Files', 'shijian', '拾笺云端'),
].filter(Boolean).find((p) => fs.existsSync(path.join(p, 'index.html'))) || '';
const dest = path.resolve(root, 'entry', 'src', 'main', 'resources', 'rawfile', 'web');
const SKIP = new Set(['tests', '.workbuddy', 'node_modules']);

function walk(from, to) {
  fs.mkdirSync(to, { recursive: true });
  let files = 0;
  let bytes = 0;
  for (const name of fs.readdirSync(from)) {
    if (SKIP.has(name)) continue;
    const a = path.join(from, name);
    const b = path.join(to, name);
    const st = fs.statSync(a);
    if (st.isDirectory()) {
      const sub = walk(a, b);
      files += sub.files;
      bytes += sub.bytes;
    } else if (st.isFile()) {
      fs.copyFileSync(a, b);
      files += 1;
      bytes += st.size;
    }
  }
  return { files, bytes };
}

if (!src) {
  console.error('[sync-web] 找不到 拾笺云端 源目录');
  process.exit(1);
}
fs.rmSync(dest, { recursive: true, force: true });
const out = walk(src, dest);
console.log('[sync-web] 已同步 ' + out.files + ' 个文件, ' + (out.bytes / 1024).toFixed(0) + ' KB -> ' + path.relative(root, dest));
