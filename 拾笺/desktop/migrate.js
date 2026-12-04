/**
 * 拾笺 · 从「解压即用」版迁移数据到安装版
 *
 * 背景：老版本是把文件夹解压出来，双击 启动.vbs 跑 `node server.js`，
 * 数据落在 `拾笺/data`。装成 exe 后 Electron 有自己固定的 userData
 * （%APPDATA%/拾笺/data），如果不迁移，用户装完看到的是一片空白，
 * 会被当成「数据全丢了」——这是本文件存在的唯一理由。
 *
 * 三条原则：
 *   1. 只复制，不移动。旧目录原样保留，用户想回退随时可以。
 *   2. 目标位置已有库就绝不覆盖（那是用户正在用的数据）。
 *   3. 判断「是不是拾笺的库」只看有没有 db.json 且能解析出 notes 数组，
 *      不信任目录名——用户可能把文件夹改名成「笔记」「backup」。
 */
'use strict';
const fs = require('fs');
const path = require('path');

/** 目标库是否已经就绪（有可解析的 db.json 就算） */
function hasLibrary(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
    return Array.isArray(d.notes) || Array.isArray(d.categories);
  } catch (_) {
    return false;
  }
}

/** 读笔记篇数，用于在对话框里给用户一个「值不值得迁」的判断依据 */
function countNotes(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
    return Array.isArray(d.notes) ? d.notes.length : 0;
  } catch (_) {
    return 0;
  }
}

/**
 * 按可能性从高到低列出旧库候选路径。
 * 只做「列出来」，不判断存在性——判断交给调用方，方便测试。
 * @param {{exeDir:string, appData:string, home:string}} p
 */
function legacyCandidates(p) {
  const out = [];
  if (p.exeDir) {
    /* 解压版常见形态：exe 就放在 拾笺/ 目录里，旁边就是 data */
    out.push(path.join(p.exeDir, 'data'));
    /* 也有人把 data 放在上一级 */
    out.push(path.join(p.exeDir, '..', 'data'));
    out.push(path.join(p.exeDir, '拾笺', 'data'));
  }
  if (p.appData) {
    /* 早期用 `electron .` 直接跑时，userData 是 app name（shijian-notes） */
    out.push(path.join(p.appData, 'shijian-notes', 'data'));
  }
  if (p.home) {
    out.push(path.join(p.home, '拾笺', 'data'));
    out.push(path.join(p.home, 'Desktop', '拾笺', 'data'));
    out.push(path.join(p.home, 'Documents', '拾笺', 'data'));
  }
  /* 去重，保留顺序 */
  return out.filter((v, i) => out.indexOf(v) === i);
}

/** 挑第一个真的有库的候选；都不行返回 null */
function pickLegacy(candidates) {
  for (const c of candidates) {
    if (hasLibrary(c)) return c;
  }
  return null;
}

/** 递归复制目录（Node 16+ 的 cpSync；失败时退回逐文件） */
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  if (typeof fs.cpSync === 'function') {
    fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
    return;
  }
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

/**
 * 执行迁移。返回 { ok, copied, skipped, error }。
 * skipped 用于告诉用户「附件目录不存在所以跳过了」这种非致命情况。
 */
function migrate(srcDir, dstDir) {
  const res = { ok: false, copied: [], skipped: [], error: null };
  try {
    if (!hasLibrary(srcDir)) {
      res.error = '源目录里没有可用的 db.json';
      return res;
    }
    /* 目标已有库：拒绝覆盖。这是最容易被忽略、后果最重的一条。 */
    if (hasLibrary(dstDir)) {
      res.error = '目标位置已有笔记库，为了不覆盖现有数据已停止';
      return res;
    }
    fs.mkdirSync(dstDir, { recursive: true });
    fs.copyFileSync(path.join(srcDir, 'db.json'), path.join(dstDir, 'db.json'));
    res.copied.push('db.json');
    for (const name of ['files', 'versions']) {
      const s = path.join(srcDir, name);
      if (!fs.existsSync(s)) { res.skipped.push(name); continue; }
      copyTree(s, path.join(dstDir, name));
      res.copied.push(name);
    }
    res.ok = true;
  } catch (e) {
    res.error = e.message || String(e);
  }
  return res;
}

module.exports = { hasLibrary, countNotes, legacyCandidates, pickLegacy, migrate, copyTree };
