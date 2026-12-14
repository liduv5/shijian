/* 拾笺 · 编辑器行为测试的轻量 DOM / Selection shim（零依赖）
   ------------------------------------------------------------
   只实现 app.js 编辑器纯函数用到的那部分 DOM 语义：节点树、p 查询、
   insertBefore/remove、textContent、Range/Selection 边界。
   目标是让「拆平 / 连排 / 选区范围 / 光标路径」按真实结构跑一遍，
   而不是靠源码正则猜。浏览器级交互（execCommand、真实键盘）仍靠真机验证。

   node_modules 里没有 jsdom，且项目约定 pull 即可跑测试，故不引外部依赖。 */
'use strict';

const NodeTypes = { ELEMENT: 1, TEXT: 3 };

class TNode {
  constructor(type) {
    this.nodeType = type;
    this.childNodes = [];
    this.parentNode = null;
  }
  get nodeName() { return this.nodeType === 3 ? '#text' : this._tag.toUpperCase(); }
  get tagName() { return this.nodeType === 1 ? this._tag.toUpperCase() : undefined; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get previousSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? this.parentNode.childNodes[i - 1] : null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    const n = this.parentNode.childNodes[i + 1];
    return n || null;
  }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(node);
    else this.childNodes.splice(i, 0, node);
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) this.childNodes.splice(i, 1);
    node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) {
    if (node === this) return true;
    return this.childNodes.some((c) => c.contains(node));
  }
  get textContent() {
    return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
  }
}

class TElement extends TNode {
  constructor(tag) { super(NodeTypes.ELEMENT); this._tag = tag.toLowerCase(); this.attrs = {}; this.style = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const groups = String(sel).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const out = [];
    const walk = (n) => {
      n.childNodes.forEach((c) => {
        if (c.nodeType === 1) {
          if (groups.some((g) => matchSimple(c, g))) out.push(c);
          walk(c);
        }
      });
    };
    walk(this);
    return out;
  }
  cloneNode(deep) {
    const el = new TElement(this._tag);
    Object.assign(el.attrs, this.attrs);
    if (deep) el.childNodes = this.childNodes.map((c) => c.cloneNode(true));
    el.childNodes.forEach((c) => { c.parentNode = el; });
    return el;
  }
}

class TText extends TNode {
  constructor(value) { super(NodeTypes.TEXT); this.nodeValue = String(value); }
  get length() { return this.nodeValue.length; }
  cloneNode() { return new TText(this.nodeValue); }
}

/* 只支持本测试用到的简单选择器：标签名、标签名 标签名（后代）、逗号分组。 */
function matchSimple(el, sel) {
  const parts = sel.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return el._tag === parts[0];
  if (parts.length === 2) {
    if (el._tag !== parts[1]) return false;
    let p = el.parentNode;
    while (p) {
      if (p.nodeType === 1 && p._tag === parts[0]) return true;
      p = p.parentNode;
    }
    return false;
  }
  return false;
}

/* 极简 HTML 解析：只处理成对标签、<br>、文本；够跑编辑器结构函数。 */
function parseHTML(html) {
  const root = new TElement('div');
  const stack = [root];
  let i = 0;
  while (i < html.length) {
    if (html[i] !== '<') {
      let j = html.indexOf('<', i);
      if (j < 0) j = html.length;
      const txt = html.slice(i, j);
      if (txt && (txt.trim() || /\u00a0|\u200b/.test(txt))) {
        stack[stack.length - 1].appendChild(new TText(txt));
      }
      i = j;
      continue;
    }
    const end = html.indexOf('>', i);
    if (end < 0) break;
    const raw = html.slice(i + 1, end);
    i = end + 1;
    if (!raw || raw[0] === '!') continue;
    const closing = raw[0] === '/';
    const body = closing ? raw.slice(1) : raw;
    const sp = body.search(/[\s/>]/);
    const tag = (sp < 0 ? body : body.slice(0, sp)).toLowerCase();
    if (!tag) continue;
    if (closing) {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k]._tag === tag) { stack.length = k; break; }
      }
    } else if (/^(br|img|hr|input)$/.test(tag)) {
      stack[stack.length - 1].appendChild(new TElement(tag));
    } else {
      const el = new TElement(tag);
      const am = /data-([\w-]+)="([^"]*)"/g;
      let a;
      while ((a = am.exec(body))) el.setAttribute('data-' + a[1], a[2]);
      stack[stack.length - 1].appendChild(el);
      stack.push(el);
    }
  }
  return root;
}

function serialize(el) {
  if (el.nodeType === 3) return el.nodeValue.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = el.childNodes.map(serialize).join('');
  if (el._tag === 'br' || el._tag === 'img' || el._tag === 'hr') return '<' + el._tag + '>';
  const attrs = Object.keys(el.attrs).map((k) => ' ' + k + '="' + el.attrs[k] + '"').join('');
  return '<' + el._tag + attrs + '>' + body + '</' + el._tag + '>';
}

class TRange {
  constructor(doc) {
    this._doc = doc;
    this.startContainer = doc; this.startOffset = 0;
    this.endContainer = doc; this.endOffset = 0;
  }
  get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
  setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
  setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
  collapse(toStart) {
    const n = toStart ? this.startContainer : this.endContainer;
    const o = toStart ? this.startOffset : this.endOffset;
    this.startContainer = this.endContainer = n;
    this.startOffset = this.endOffset = o;
  }
  selectNodeContents(node) {
    this.startContainer = this.endContainer = node;
    this.startOffset = 0;
    this.endOffset = node.nodeType === 3 ? node.nodeValue.length : node.childNodes.length;
  }
  cloneContents() {
    const box = new TElement('div');
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const t = new TText(this.startContainer.nodeValue.slice(this.startOffset, this.endOffset));
      box.appendChild(t);
    }
    return box;
  }
  extractContents() {
    const box = this.cloneContents();
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const n = this.startContainer;
      const before = n.nodeValue.slice(0, this.startOffset);
      const after = n.nodeValue.slice(this.endOffset);
      n.nodeValue = before + after;
      this.startOffset = this.endOffset = before.length;
    }
    return box;
  }
  insertNode(node) {
    const n = this.startContainer;
    if (n.nodeType === 3 && n.parentNode) {
      const before = n.nodeValue.slice(0, this.startOffset);
      const after = n.nodeValue.slice(this.startOffset);
      const frag = n.parentNode;
      const idx = frag.childNodes.indexOf(n);
      if (before) frag.childNodes.splice(idx, 0, new TText(before));
      node.parentNode = frag;
      frag.childNodes.splice(idx + (before ? 1 : 0), 0, node);
      if (after) frag.childNodes.splice(idx + (before ? 1 : 0) + 1, 0, new TText(after));
      if (!before) n.remove();
      else if (!after) n.remove();
    } else if (n.appendChild) {
      n.appendChild(node);
    }
    return node;
  }
}

class TSelection {
  constructor(doc) { this._doc = doc; this._ranges = []; }
  get rangeCount() { return this._ranges.length; }
  getRangeAt(i) { return this._ranges[i]; }
  removeAllRanges() { this._ranges = []; }
  addRange(r) { this._ranges.push(r); }
  toString() { return this._ranges.map((r) => r.cloneContents().textContent).join(''); }
}

function makeEnv(html) {
  const pane = parseHTML(html || '');
  const doc = {
    _pane: pane,
    createElement(tag) { return new TElement(tag); },
    createTextNode(t) { return new TText(t); },
    createRange() { return new TRange(doc); },
    getElementById(id) { return id === 'richPane' ? pane : null; },
    body: new TElement('body'),
  };
  const sel = new TSelection(doc);
  const win = { getSelection() { return sel; } };
  const $ = (s) => (s === '#richPane' ? pane : null);
  return { doc, win, sel, pane, $, parseHTML, serialize, TElement, TText };
}

module.exports = { makeEnv, parseHTML, serialize, TElement, TText, TRange };
