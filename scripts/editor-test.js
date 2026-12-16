/* 拾笺 · 编辑器真实行为回归（不是源码正则，是真跑函数看 DOM 结果）
   ------------------------------------------------------------
   从 app.js 抽出目标函数源码，注入 scripts/dom-shim.js 的轻量 DOM 后执行，
   断言 DOM 结构 / 选区 / 光标路径的实际结果。两端 app.js 的这几个函数逐字一致，
   故桌面、云端用同一套用例、各自喂自己的源码路径。

   覆盖：嵌套 p 拆平 / 连排（含选区范围）/ 双键位回车 / 撤销光标恢复。
   直接跑：node scripts/editor-test.js
   被回归调用：require('./editor-test').run(srcPath, ok) */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeEnv, serialize } = require('./dom-shim');

const DEFAULT_SRC = path.join(__dirname, '..', '拾笺', 'public', 'app.js');

function makeGrab(src) {
  return function grab(name) {
    const re = new RegExp('function\\s+' + name + '\\s*\\(([^)]*)\\)\\s*\\{');
    const m = re.exec(src);
    if (!m) throw new Error('找不到函数 ' + name);
    let i = m.index + m[0].length, dep = 1;
    while (i < src.length && dep) {
      if (src[i] === '{') dep++;
      else if (src[i] === '}') dep--;
      i++;
    }
    return src.slice(m.index, i);
  };
}

function run(srcPath, ok) {
  const src = fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');
  const grab = makeGrab(src);
  const load = (names, env) => {
    const code = names.map(grab).join('\n') + '\n;({' + names.join(',') + '})';
    const sandbox = {
      document: env.doc, window: env.win, $: env.$,
      console, Math, Array, Object, String, Number, Boolean, RegExp, JSON,
      NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    };
    return vm.runInNewContext(code, sandbox);
  };

  /* 1. 嵌套 p 拆平 */
  {
    const env = makeEnv('');
    const fn = load(['flattenNestedParagraphs'], env);
    const box = env.parseHTML('<p>A<p>B</p>C</p><p><p>D</p></p><blockquote><p>E</p></blockquote>');
    const n = fn.flattenNestedParagraphs(box);
    const out = serialize(box);
    ok('拆平嵌套 p 返回数量', n === 2, 'n=' + n + ' ' + out);
    ok('拆平后无 p p', !box.querySelector('p p'), out);
    ok('拆平处补 <br>、段首不补', /A<br>B/.test(out) && /<p>D<\/p>/.test(out), out);
    ok('blockquote 里的 p 不动', /<blockquote><p>E<\/p><\/blockquote>/.test(out), out);
  }

  /* 2. 连排：整篇 / 指定范围 / 空段落 */
  {
    const env = makeEnv('');
    const fn = load(['flattenNestedParagraphs', 'mergeParagraphsToBreaks'], env);
    const pane = env.parseHTML('<p>A</p><p>B</p><h2>标题</h2><p>C</p><p></p><p>D</p>');
    const n = fn.mergeParagraphsToBreaks(pane);
    const out = serialize(pane);
    ok('连排相邻 p 合成一段、段间 <br>', /<p>A<br>B<\/p>/.test(out), out);
    ok('遇标题重新起组、标题原样保留', /<h2>标题<\/h2>/.test(out), out);
    ok('空段落只贡献一个 <br>', /<p>C<br><br>D<\/p>/.test(out), out);
    ok('连排返回合并次数', n === 3, 'n=' + n);
  }
  {
    const env = makeEnv('');
    const fn = load(['flattenNestedParagraphs', 'mergeParagraphsToBreaks'], env);
    const pane = env.parseHTML('<p>A</p><p>B</p><p>C</p><p>D</p>');
    fn.mergeParagraphsToBreaks(pane, 1, 2);
    const out = serialize(pane);
    ok('指定范围只合并选区内段，范围外不动',
      /<p>A<\/p><p>B<br>C<\/p><p>D<\/p>/.test(out), out);
  }

  /* 2b. 正文模式：连排拆回独立段落 / 标题降段落 / 选区范围 */
  {
    const env = makeEnv('');
    const fn = load(['flattenNestedParagraphs', 'isMergedParagraph', 'splitParagraphLines', 'normalizeParagraphs'], env);
    const mk = (h) => env.parseHTML(h).children[0];
    ok('连排识别：段内 <br> 算、<p><br></p> 占位不算',
      fn.isMergedParagraph(mk('<p>A<br>B</p>')) === true
      && fn.isMergedParagraph(mk('<p><br></p>')) === false
      && fn.isMergedParagraph(mk('<p>正文</p>')) === false);
    const box = env.parseHTML('<p>A<br>B</p><h2>H</h2><ul><li>L</li></ul><p><br></p><p><strong>X<br>Y</strong></p>');
    const res = fn.normalizeParagraphs(box);
    const out = serialize(box);
    ok('正文模式把连排拆回独立段落', /<p>A<\/p><p>B<\/p>/.test(out), out);
    ok('正文模式拆行保留行内格式', /<p><strong>X<\/strong><\/p><p><strong>Y<\/strong><\/p>/.test(out), out);
    ok('正文模式标题降回段落、列表与空占位不动',
      /<p>H<\/p><ul><li>L<\/li><\/ul><p><br><\/p>/.test(out), out);
    ok('正文模式计数 split / converted', res.split === 2 && res.converted === 1, JSON.stringify(res));
  }
  {
    const env = makeEnv('');
    const fn = load(['flattenNestedParagraphs', 'isMergedParagraph', 'splitParagraphLines', 'normalizeParagraphs'], env);
    const box = env.parseHTML('<p>A<br>B</p><p>C<br>D</p><h2>H</h2>');
    const res = fn.normalizeParagraphs(box, 1, 1);
    const out = serialize(box);
    ok('正文模式按范围只处理选区内块', out === '<div><p>A<br>B</p><p>C</p><p>D</p><h2>H</h2></div>', out);
    ok('正文模式范围计数只算选区块', res.split === 1 && res.converted === 0, JSON.stringify(res));
  }
  {
    const env = makeEnv('');
    const pan = env.parseHTML('<p>A<br>B</p>');
    const fn = load(['flattenNestedParagraphs', 'isMergedParagraph', 'splitParagraphLines', 'normalizeParagraphs'], env);
    const text = pan.children[0].childNodes[0];
    const r = env.doc.createRange();
    r.setStart(text, 1); r.collapse(true);
    env.win.getSelection().removeAllRanges();
    env.win.getSelection().addRange(r);
    fn.splitParagraphLines(pan.children[0]);
    ok('正文拆行后光标仍在原文本节点里', env.win.getSelection().getRangeAt(0).startContainer === text
      && env.win.getSelection().getRangeAt(0).startContainer.parentNode.parentNode === pan,
      serialize(pan));
  }

  /* 3. 双键位回车 */
  {
    const env = makeEnv('<p>甲</p>');
    const sandbox = {
      document: env.doc, window: env.win, $: env.$,
      closestBlock: () => null, softBreak: () => {}, onRichInput: () => {},
      console, Math, Array, Object, String, Number, Boolean, RegExp,
    };
    const fn = vm.runInNewContext(grab('handleSoftEnter') + '\n;handleSoftEnter', sandbox);
    ok('普通 Enter 不接管', fn({ shiftKey: false, target: env.pane }) === false);
    ok('Shift+Enter 无折叠光标不接管',
      fn({ shiftKey: true, target: env.pane, preventDefault() {} }) === false);
  }

  /* 4. 撤销：光标路径 */
  {
    const env = makeEnv('<p>甲乙丙</p><p>丁戊</p>');
    const fn = load(['caretPath', 'restoreCaret'], env);
    const text = env.pane.children[1].firstChild;
    env.win.getSelection().removeAllRanges();
    const r = env.doc.createRange();
    r.setStart(text, 1); r.collapse(true);
    env.win.getSelection().addRange(r);
    const info = fn.caretPath(env.pane);
    ok('caretPath 记下索引链与偏移',
      info && info.offset === 1 && Array.isArray(info.path), JSON.stringify(info));
    env.win.getSelection().removeAllRanges();
    const okRestore = fn.restoreCaret(env.pane, info);
    const after = env.win.getSelection().getRangeAt(0);
    ok('restoreCaret 撤销后放回原处',
      okRestore && after.startContainer === text && after.startOffset === 1,
      okRestore ? after.startContainer.nodeName + ':' + after.startOffset : 'restore=false');
    ok('路径失效返回 false（走 caretToEnd 兜底）',
      fn.restoreCaret(env.pane, { path: [99, 0], offset: 0 }) === false);
  }

  /* 5. 块格式标签：列表/引用/代码块报真实块名（桌面端专有，云端无此下拉） */
  if (/function\s+blockTagAtCaret\s*\(/.test(src)) {
    const env = makeEnv('');
    env.savedRange = null;
    const sandbox = {
      document: env.doc, window: env.win, $: env.$, savedRange: null,
      console, Math, Array, Object, String, Number, Boolean, RegExp,
    };
    const fn = vm.runInNewContext(grab('blockTagAtCaret') + '\n;blockTagAtCaret', sandbox);
    const tagOf = (html) => {
      const box = env.parseHTML(html);
      const deepest = box.children[0];
      const leaf = deepest.nodeType === 3 ? deepest : deepest.firstChild || deepest;
      env.win.getSelection().removeAllRanges();
      const r = env.doc.createRange();
      r.setStart(leaf, 0); r.collapse(true);
      env.win.getSelection().addRange(r);
      // pane 需包含该节点：把 box 当 pane，选区起点在 box 里
      return fn.call(null);
    };
    // 直接构造 pane 内容并让 $ 返回它
    const setPane = (html) => {
      const pane = env.parseHTML(html);
      sandbox.$ = () => pane;
      const leaf = pane.children[0].firstChild || pane.children[0];
      env.win.getSelection().removeAllRanges();
      const r = env.doc.createRange();
      r.setStart(leaf, 0); r.collapse(true);
      env.win.getSelection().addRange(r);
      return fn();
    };
    ok('标题报真实 h 级', setPane('<h3>标题</h3>') === 'h3');
    ok('列表项报 li（不再误标正文）', setPane('<ul><li>项</li></ul>') === 'li');
    ok('引用报 blockquote', setPane('<blockquote><p>引</p></blockquote>') === 'blockquote');
    ok('代码块报 pre', setPane('<pre>码</pre>') === 'pre');
    ok('普通段落仍报 p', setPane('<p>正文</p>') === 'p');
    if (/function\s+caretIsMerged\s*\(/.test(src)) {
      const loadCM = () => {
        const sandbox2 = {
          document: env.doc, window: env.win, $: (s) => sandbox.$(s), savedRange: null,
          console, Math, Array, Object, String, Number, Boolean, RegExp,
        };
        return vm.runInNewContext(grab('isMergedParagraph') + '\n' + grab('caretIsMerged') + '\n;caretIsMerged', sandbox2);
      };
      const cm = loadCM();
      setPane('<p>甲<br>乙</p>');
      ok('光标在连排段落上报连排', cm() === true);
      setPane('<p>甲</p>');
      ok('光标在普通段落上不报连排', cm() === false);
      setPane('<p><br></p>');
      ok('空占位段不报连排', cm() === false);
    }
  }

  /* 6. execCommand 降级：两档高亮都失败时用 Range 包 span（桌面端专有） */
  if (/function\s+applyBgColor\s*\(/.test(src)) {
    const env = makeEnv('<p>甲乙丙</p>');
    let madeSpan = null;
    const doc = env.doc;
    doc.execCommand = (cmd) => {
      if (cmd === 'hiliteColor' || cmd === 'backColor') return false; // 模拟两档都不认
      return true;
    };
    // 给 shim 的 TElement 支持 style 属性对象
    const sandbox = {
      document: doc, window: env.win, $: env.$,
      prepareRange: () => {}, selectBlockAtCaret: () => null,
      stripCharStyles: () => {}, dropBareSpans: () => {},
      caretToBlockEnd: () => {}, syncUI: () => {}, onRichInput: () => {},
      savedRange: null, console, Math, Array, Object, String, Number, Boolean, RegExp,
    };
    const fn = vm.runInNewContext(grab('applyBgColor') + '\n;applyBgColor', sandbox);
    const text = env.pane.children[0].firstChild;
    const r = doc.createRange();
    r.setStart(text, 0); r.setEnd(text, 2);
    env.win.getSelection().removeAllRanges();
    env.win.getSelection().addRange(r);
    fn('rgba(255,0,0,.3)');
    madeSpan = env.pane.children[0].querySelector('span');
    ok('execCommand 高亮全失败时 Range 兜底包 span', !!madeSpan,
      madeSpan ? serialize(env.pane) : serialize(env.pane));
    // 默认色走 stripCharStyles，不产生 execCommand 高亮
    ok('默认色走 stripCharStyles 而非 execCommand',
      /stripCharStyles\(range/.test(grab('applyBgColor')));
  }
}

if (require.main === module) {
  console.log('\n编辑器真实行为（DOM shim）');
  let pass = 0, fail = 0;
  run(DEFAULT_SRC, (name, cond, extra) => {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
  });
  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

module.exports = { run };
