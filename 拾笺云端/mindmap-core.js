/* ============================================================
   拾笺 · 思维导图内核（两端共用）
   ------------------------------------------------------------
   这个文件在桌面端和云端各存一份，内容必须逐字相同：
     · 同步：拾笺/scripts/sync-shared.js --write 一键复制
     · 守卫：两端回归测试用 md5 比对，漂移会直接报错

   为什么是「普通笔记 + 正文标记」而不是新数据类型：
     拾笺的列表、搜索、分类、标签、收藏、回收站、历史版本、导入导出、
     端到端加密、云端同步、手机本地缓存全部以 note.content 字符串为准。
     脑图笔记仍然是一篇 format:'rich' 的普通笔记，正文是一个带标记的
     <div class="sj-mm-note" data-sj-mm="1" data-mm-b64="...">：
       · data-mm-b64 存整棵树（UTF-8 JSON → Base64，不含引号/尖括号，能安全
         穿过服务端的 stripDangerous 与备份/加密链路）
       · 元素文本存大纲文本（outlineText），列表摘要、搜索、字数统计
         直接走 plainText 就能读到节点文字，不需要任何额外索引
     解析失败 / 标记缺失时一律退回普通笔记渲染，旧数据零影响。

   双形态笔记（2026-12-18）：同一篇笔记可以同时带文字版和导图版：
     <div class="sj-dual-note" data-sj-dual="1"><div class="sj-dual-text">富文本</div>导图标记块</div>
   只有文字版 = 普通富文本；只有导图版 = 上面原来的单块；两种都有 = 外层容器。
   容器仍只是一个 content 字符串，索引/同步/加密/历史版本都不用改。

   本文件不碰 DOM、不碰网络，Node 与浏览器共用（UMD）。
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SJMindMapCore = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MARK_CLASS = 'sj-mm-note';
  const MAX_NODES = 5000;
  const MAX_DEPTH = 40;
  const MAX_TEXT = 4000;

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ---------------- UTF-8 Base64（浏览器 / Node 都可用） ---------------- */
  function b64encode(str) {
    const s = String(str == null ? '' : str);
    if (typeof Buffer === 'function' && typeof Buffer.from === 'function') {
      try { return Buffer.from(s, 'utf8').toString('base64'); } catch (_) {}
    }
    if (typeof btoa === 'function') {
      let bin = '';
      if (typeof TextEncoder === 'function') {
        const bytes = new TextEncoder().encode(s);
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      } else {
        bin = unescape(encodeURIComponent(s));
      }
      return btoa(bin);
    }
    return encodeURIComponent(s);
  }

  function b64decode(b64) {
    const s = String(b64 || '');
    if (typeof Buffer === 'function' && typeof Buffer.from === 'function') {
      try { return Buffer.from(s, 'base64').toString('utf8'); } catch (_) {}
    }
    if (typeof atob === 'function') {
      const bin = atob(s);
      if (typeof TextDecoder === 'function') {
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder('utf-8').decode(bytes);
      }
      try { return decodeURIComponent(escape(bin)); } catch (_) { return bin; }
    }
    return decodeURIComponent(s);
  }

  /* ---------------- 树结构：只保留 text + children + 两个手动版式字段 ----------------
     界面库 getData() 会带 uid/style/expand 等一堆视图字段。存库时全部剥掉：
       · 内容体积小，同步 / 版本 / 加密备份都轻
       · 两台设备看到的是同一套主题渲染，不会被某台机器的临时样式污染
       · 旧的脏数据（缺 data、text 为对象、children 不是数组）顺手理干净
     例外：customTextWidth（节点自定义宽度）和 gapBefore（相对上一兄弟的额外间距）
     是用户手动拖出来的版式，必须跟着笔记走，见 normalizeTree 里的范围收敛。 */
  function cleanText(v) {
    if (v && typeof v === 'object') {
      /* 富文本节点：simple-mind-map 的 data.text 可能是 { content } 形态 */
      if (typeof v.content === 'string') v = v.content;
      else if (typeof v.text === 'string') v = v.text;
      else v = '';
    }
    return String(v == null ? '' : v)
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .trim()
      .slice(0, MAX_TEXT);
  }

  function normalizeTree(input) {
    let count = 0;
    function walk(node, depth) {
      if (!node || typeof node !== 'object') return null;
      /* 脏数据（没有 data / text / children 的对象）直接丢掉，不要变成一个空节点 */
      if (!(node.data && typeof node.data === 'object') && typeof node.text !== 'string'
        && !Array.isArray(node.children)) return null;
      const d = (node.data && typeof node.data === 'object') ? node.data : {};
      const raw = (d.text != null) ? d.text : (typeof node.text === 'string' ? node.text : '');
      const out = { data: { text: cleanText(raw) }, children: [] };
      /* 手动版式：宽度 40~800；间距为该节点与上一个兄弟之间的绝对像素（8~640），
         没设置 / 0 表示跟随工具栏「间距」统一调整 */
      const cw = Number(d.customTextWidth);
      if (isFinite(cw) && cw > 0) out.data.customTextWidth = Math.min(Math.max(Math.round(cw), 40), 800);
      const gb = Number(d.gapBefore);
      if (isFinite(gb) && Math.round(gb) !== 0) {
        out.data.gapBefore = Math.min(Math.max(Math.round(gb), 8), 640);
      }
      count++;
      const kids = Array.isArray(node.children) ? node.children : [];
      if (depth < MAX_DEPTH) {
        for (let i = 0; i < kids.length; i++) {
          if (count >= MAX_NODES) break;
          const c = walk(kids[i], depth + 1);
          if (c) out.children.push(c);
        }
      }
      return out;
    }
    const root = walk(input, 0);
    return root || blankTree('');
  }

  function blankTree(rootText) {
    return {
      data: { text: String(rootText == null ? '中心主题' : rootText) },
      children: [],
    };
  }

  function countNodes(tree) {
    let n = 0;
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      n++;
      (node.children || []).forEach(walk);
    })(tree);
    return n;
  }

  /* 大纲文本：正文元素的可见文本，供列表摘要 / 搜索 / 字数统计使用。
     深度优先，每层缩进两格；过长时截断，避免超长导图把列表摘要算慢。 */
  function outlineText(tree, maxChars) {
    const cap = Math.max(200, Number(maxChars) || 12000);
    const lines = [];
    let total = 0;
    (function walk(node, depth) {
      if (!node || typeof node !== 'object' || total >= cap) return;
      const text = (node.data && node.data.text) || '';
      if (text || depth === 0) {
        let line = new Array(depth + 1).join('  ') + text;
        if (line.length > 300) line = line.slice(0, 300) + '…';
        lines.push(line);
        total += line.length + 1;
      }
      (node.children || []).forEach((c) => walk(c, depth + 1));
    })(tree, 0);
    let out = lines.join('\n');
    if (out.length > cap) out = out.slice(0, cap) + '…';
    return out;
  }

  /* ---------------- 正文编解码 ---------------- */
  function buildContent(tree) {
    const t = normalizeTree(tree);
    const json = JSON.stringify(t);
    return '<div class="' + MARK_CLASS + '" data-sj-mm="1" data-mm-b64="' + b64encode(json) + '">'
      + escapeHtml(outlineText(t)) + '</div>';
  }

  /* ---------------- 双形态笔记 ---------------- */
  const DUAL_CLASS = 'sj-dual-note';
  const DUAL_TEXT_CLASS = 'sj-dual-text';

  function isDualContent(content) {
    return typeof content === 'string'
      && content.indexOf(DUAL_CLASS) >= 0
      && content.indexOf('data-sj-dual="1"') >= 0
      && /^<div class="sj-dual-note"/.test(content);
  }

  /* 只有导图版（不含双形态容器）：原来脑图笔记的判定保持这个口径 */
  function isMindmapContent(content) {
    return typeof content === 'string'
      && !isDualContent(content)
      && content.indexOf(MARK_CLASS) >= 0
      && /data-mm-b64="/.test(content);
  }

  /* 拆分双形态容器：文字块直接位于容器开头，导图块是最后一个标记块 */
  function splitDual(content) {
    if (!isDualContent(content)) return null;
    const m = /^<div class="sj-dual-note"[^>]*><div class="sj-dual-text">/.exec(content);
    if (!m) return null;
    const mmStart = content.lastIndexOf('<div class="sj-mm-note"');
    if (mmStart < m[0].length) return null;
    const mmClose = content.indexOf('</div>', mmStart);
    if (mmClose < 0) return null;
    if (content.slice(mmClose + 6) !== '</div>') return null;
    const mmContent = content.slice(mmStart, mmClose + 6);
    if (!/data-mm-b64="/.test(mmContent)) return null;
    const between = content.slice(m[0].length, mmStart);
    if (!between.endsWith('</div>')) return null;
    return { textHtml: between.slice(0, -6), mmContent };
  }

  function wrapDual(textHtml, mmContent) {
    const mm = String(mmContent || '');
    if (!isMindmapContent(mm)) return String(textHtml || '');
    return '<div class="' + DUAL_CLASS + '" data-sj-dual="1"><div class="' + DUAL_TEXT_CLASS + '">'
      + String(textHtml || '') + '</div>' + mm + '</div>';
  }

  /* 一篇笔记有哪几种形态：{ text, mm, dual } */
  function noteForm(content) {
    if (isDualContent(content)) {
      return splitDual(content)
        ? { text: true, mm: true, dual: true }
        : { text: true, mm: false, dual: false };
    }
    const mm = isMindmapContent(content);
    return { text: !mm, mm, dual: false };
  }

  function textHtmlOf(content) {
    if (isDualContent(content)) {
      const p = splitDual(content);
      return p ? p.textHtml : '';
    }
    if (isMindmapContent(content)) return '';
    return typeof content === 'string' ? content : '';
  }

  function mmContentOf(content) {
    if (isDualContent(content)) {
      const p = splitDual(content);
      return p ? p.mmContent : '';
    }
    return isMindmapContent(content) ? content : '';
  }

  /* 把新的文字 HTML 放回笔记：双形态保留导图块；纯文字直接替换 */
  function replaceTextHtml(content, textHtml) {
    if (isDualContent(content)) {
      const p = splitDual(content);
      if (p) return wrapDual(textHtml, p.mmContent);
    }
    if (isMindmapContent(content)) return content;
    return String(textHtml || '');
  }

  /* 把新的导图块放回笔记：双形态保留文字块；纯导图直接替换；纯文字则升级为双形态 */
  function replaceMmContent(content, mmContent) {
    if (isDualContent(content)) {
      const p = splitDual(content);
      if (p) return wrapDual(p.textHtml, mmContent);
    }
    if (isMindmapContent(content)) return String(mmContent || content);
    return wrapDual(String(content || ''), mmContent);
  }

  function isMindmapNote(note) {
    return !!(note && isMindmapContent(note.content));
  }

  function parseContent(content) {
    if (!isMindmapContent(content)) return null;
    const m = /data-mm-b64="([^"]+)"/.exec(content);
    if (!m) return null;
    try {
      const raw = b64decode(m[1]);
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      return { tree: normalizeTree(obj) };
    } catch (_) {
      return null;
    }
  }

  /* ---------------- Markdown 大纲 ⇄ 树 ----------------
     mdToTree 兼容两类常见写法，粘贴 / 导入都能直接用：
       ① 标题大纲：# / ## / ### …，标题下用 - * + 或 1. 缩进列子项
       ② 纯列表大纲：只有 - / * / + / 1. 缩进，没有标题
     代码围栏 ``` 内的行不当节点；frontmatter 跳过；空行忽略。
     顶层只有一个节点时它当根；有多个顶层节点时自动套一个「思维导图」根。 */
  function mdToTree(md, rootTitle) {
    let body = String(md || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (/^---\n[\s\S]*?\n---\n?/.test(body)) {
      body = body.replace(/^---\n[\s\S]*?\n---\n?/, '');
    }
    const lines = body.split('\n');
    const items = [];
    let inFence = false;
    let headingDepth = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\t/g, '    ');
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      if (!line.trim()) continue;
      let m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (m) {
        const level = m[1].length - 1;
        const text = m[2].trim();
        if (!text) continue;
        items.push({ depth: level, text });
        headingDepth = level;
        continue;
      }
      m = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (m) {
        const indent = m[1].length;
        const subs = Math.floor(indent / 2);
        const base = headingDepth >= 0 ? headingDepth + 1 : 0;
        const text = m[2].trim();
        if (text) items.push({ depth: base + subs, text });
        continue;
      }
      const text = line.trim();
      if (!text || /^([-*_]\s*){3,}$/.test(text)) continue;
      /* 普通段落：挂在当前标题下面当一条子节点，不丢内容 */
      items.push({ depth: headingDepth >= 0 ? headingDepth + 1 : 0, text });
    }
    if (!items.length) {
      const rt0 = rootTitle != null && String(rootTitle).trim() ? (cleanText(rootTitle) || '思维导图') : '思维导图';
      return blankTree(rt0);
    }

    const virtual = { data: { text: '' }, children: [] };
    const stack = [{ depth: -1, node: virtual }];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const depth = Math.max(0, it.depth);
      while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
      const node = { data: { text: it.text.slice(0, MAX_TEXT) }, children: [] };
      stack[stack.length - 1].node.children.push(node);
      stack.push({ depth, node });
    }
    /* 可选 rootTitle：文字转导图时用笔记标题当根，避免出现多个顶层节点时
       硬造一个「思维导图」根。不传该参数时保持原行为（导入 Markdown 用）。 */
    if (rootTitle != null && String(rootTitle).trim()) {
      const rt = cleanText(rootTitle) || '思维导图';
      if (virtual.children.length === 1 && virtual.children[0].data.text === rt) {
        return normalizeTree(virtual.children[0]);
      }
      return normalizeTree({ data: { text: rt }, children: virtual.children });
    }
    if (virtual.children.length === 1) return normalizeTree(virtual.children[0]);
    return normalizeTree({ data: { text: '思维导图' }, children: virtual.children });
  }

  /* 导出 Markdown：前 6 层用标题，更深的层用缩进列表，和 mdToTree 严格互逆。 */
  function treeToMarkdown(tree) {
    const out = [];
    (function walk(node, depth) {
      const text = String((node.data && node.data.text) || '').replace(/\n/g, ' ').trim();
      if (depth <= 5) out.push(new Array(depth + 2).join('#') + ' ' + text);
      else out.push(new Array(depth - 5).join('  ') + '- ' + text);
      (node.children || []).forEach((c) => walk(c, depth + 1));
    })(normalizeTree(tree), 0);
    return out.join('\n\n') + '\n';
  }

  /* 从第一行 Markdown 标题里取一个合适的默认标题（导入 .md 用）。 */
  function titleFromMarkdown(md) {
    const m = /^\s*#\s+(.+?)\s*#*\s*$/m.exec(String(md || ''));
    return m ? m[1].trim().slice(0, 120) : '';
  }

  return {
    MARK_CLASS,
    DUAL_CLASS,
    DUAL_TEXT_CLASS,
    isDualContent,
    splitDual,
    wrapDual,
    noteForm,
    textHtmlOf,
    mmContentOf,
    replaceTextHtml,
    replaceMmContent,
    MAX_NODES,
    MAX_DEPTH,
    MAX_TEXT,
    escapeHtml,
    b64encode,
    b64decode,
    normalizeTree,
    blankTree,
    countNodes,
    outlineText,
    buildContent,
    parseContent,
    isMindmapContent,
    isMindmapNote,
    mdToTree,
    treeToMarkdown,
    titleFromMarkdown,
  };
}));
