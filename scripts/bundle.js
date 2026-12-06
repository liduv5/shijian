#!/usr/bin/env node
/* ============================================================
   拾笺 · 前端脚本合并（只为「发到手机 / 局域网」省请求数）
   ------------------------------------------------------------
   应用有 22 个 <script defer>，gzip 之后体积已经不是问题（866KB → 306KB），
   但 HTTP/1.1 每域 6 并发，22 个文件要 4 轮往返；手机 4G 上这是几百毫秒。
   合并成一个文件后只剩 1 轮。

   **开发链路完全不经过这里**：改 public/** 刷新即生效，不需要打包、不需要
   重编译壳。这个脚本只在「要发布/要在弱网下用」时手动跑一次。

   用法：
     node scripts/bundle.js            生成 拾笺/public/bundle.js 与 _bundle.html
     验证：打开 http://127.0.0.1:5173/_bundle.html 看一眼，没问题再考虑用它替换
     清理：rm 拾笺/public/bundle.js 拾笺/public/_bundle.html

   为什么不接进 publish.js：合并会掩盖「某个文件忘了加载」这类错误，
   而目前发布流程还没到需要它的程度。等真的要上 CDN / 弱网设备再加。
   ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, '拾笺', 'public');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');

/* 顺序即 index.html 里的顺序：内核在前、使用者在后，合并不能重排。
   shell-init.js 不在这个列表里 —— 它必须留在 <head> 且同步执行，
   否则 html.shell 类会晚于首绘加上、磨砂会闪一下。 */
const list = [...html.matchAll(/<script defer src="([^"]+)"><\/script>/g)].map((m) => m[1]);
if (!list.length) {
  console.error('没找到 defer 脚本：index.html 的结构变了？');
  process.exit(1);
}

const parts = [];
for (const src of list) {
  const file = path.join(PUB, src.replace(/^\//, ''));
  if (!fs.existsSync(file)) {
    console.error('缺文件：' + src);
    process.exit(1);
  }
  const code = fs.readFileSync(file, 'utf8');
  /* 非 vendor 的脚本各包一层 IIFE：app-media.js 是以 'use strict' 开头的
     裸脚本，拼到中间之后那条指令序言会失效（函数外的 'use strict' 只是
     普通字符串），严格模式会悄悄丢掉。包一层就能保住，文件内部的 window
     暴露照旧（它本来就写 window.SJAppMedia = ...）。 */
  const wrapped = src.startsWith('/vendor/')
    ? code
    : ";(function () {\n" + code + "\n})();\n";
  parts.push('/* ---- ' + src + ' ---- */\n' + wrapped);
}

const bundle = parts.join('\n');
fs.writeFileSync(path.join(PUB, 'bundle.js'), bundle);

/* 验证页：所有 defer 脚本换成一个 bundle，其余（head 的 shell-init、
   CSS、图片路径）保持不变，这样两份页面可以直接对比。 */
const stripped = html.replace(/<script defer src="[^"]+"><\/script>\n?/g, '');
const one = stripped.replace(
  '</body>',
  '<script defer src="/bundle.js"></script>\n</body>'
);
fs.writeFileSync(path.join(PUB, '_bundle.html'), one);

console.log('bundle.js 已生成：' + (bundle.length / 1024).toFixed(0) + 'KB ← ' + list.length + ' 个脚本');
console.log('验证页：http://127.0.0.1:5173/_bundle.html');
console.log('（这两个文件是临时产物，验证完请删除；它们不进 git）');
