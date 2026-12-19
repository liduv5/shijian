/* 本地桌面版（拾笺/public）回归测试
   ------------------------------------------------------------
   只测「结构与关键约定」这一层：DOM 节点在不在、关键 class 有没有、
   关键函数在不在。交互行为靠 CDP 实拍验证，不在这里模拟。

   跑法：node 拾笺/tests/run.js */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const html = read('index.html');
const js = read('app.js');
/* 图片与 Markdown 渲染按功能拆到了 app-media.js；跨文件断言用合并源。 */
const mediaJs = read('app-media.js');
const uiJs = js + '\n' + mediaJs;
const css = read('style.css');
const exportJs = read('export.js');
const e2eeJs = read('e2ee.js');
const syncJs = read('sync.js');
const sjplusJs = read('sjplus.js');
/* 「本地服务」面板（重启 / 数据目录 / 版本）只在桌面端挂载 */
const settingsJs = read('settings.js');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

/* ---------- 1. 阅读态 / 编辑态双形态的 DOM 骨架 ---------- */
console.log('\n双形态 DOM 骨架');
ok('阅读态大标题容器存在', /id="sjReadHero"/.test(html));
ok('大标题文本节点存在', /id="sjReadTitle"/.test(html));
ok('大标题下的元信息容器存在', /id="sjRhMeta"/.test(html));
/* 编辑功能菜单改为「标题 + 分类下面常驻一条」，不再有底部胶囊和右侧弹出面板 */
ok('编辑工具条常驻（不再有底部胶囊 sjEditBar）', !/id="sjEditBar"/.test(html));
ok('不再有右侧格式面板（sjStylePanel / sjStyleBody / sjStyleMask 全移除）',
  !/id="sjStylePanel"/.test(html) && !/id="sjStyleBody"/.test(html) && !/id="sjStyleMask"/.test(html));
ok('常驻工具条位于标题、分类、标签全都下方、正文之前', (() => {
  const meta = html.indexOf('class="meta-row"');
  const tag = html.indexOf('class="tag-row"');
  const bar = html.indexOf('id="toolbar"');
  const body = html.indexOf('id="editorBody"');
  return meta > 0 && tag > meta && bar > tag && body > bar;
})());
ok('顶栏撤销 / 重做 / 完成三个按钮存在',
  /id="sjUndoBtn"/.test(html) && /id="sjRedoBtn"/.test(html) && /id="sjDoneBtn"/.test(html));

/* ---------- 2. 形态切换的 JS 逻辑 ---------- */
console.log('\n形态切换逻辑');
ok('定义了阅读态 class 常量', /const NOTE_READ = 'sj-note-read'/.test(js));
ok('定义了编辑态 class 常量', /const NOTE_EDIT = 'sj-note-edit'/.test(js));
ok('有 setNoteMode 切换函数', /function setNoteMode\(/.test(js));
ok('有 syncNoteMode 同步函数', /function syncNoteMode\(/.test(js));
ok('阅读态把富文本设为不可编辑', /setAttribute\('contenteditable', 'false'\)/.test(js));
ok('编辑态把富文本设为可编辑', /setAttribute\('contenteditable', 'true'\)/.test(js));
ok('标题框在阅读态只读、编辑态可写', /ti\.readOnly = true/.test(js) && /ti\.readOnly = false/.test(js));
ok('打开笔记时会同步形态', /syncNoteMode\(note\)/.test(js));
ok('新建草稿直接进编辑态', /setNoteMode\(true, \{ focus: false \}\)/.test(js));
/* 进编辑态只走顶栏那颗铅笔（2026-11-22：阅读就只是阅读）。
   原来「点正文 → 进编辑」配了位移 4px / 有选区 / 点链接三道守卫，
   改成显式入口后整条拆掉：阅读态点正文只剩原生行为（拖选、复制、点链接）。 */
ok('阅读态顶栏有「编辑」按钮，点了进编辑态',
  /id="readEditBtn"/.test(html) && /READ_EDIT_BTN[\s\S]{0,220}setNoteMode\(true\)/.test(js)
  && /body\.sj-note-read #readEditBtn \{ display: grid;/.test(css));
ok('点正文不再进编辑态（enterEditAt / downPoint / enterTimer 全拆）',
  !/function enterEditAt\(/.test(js) && !/downPoint/.test(js)
  && !/enterTimer/.test(js) && !/hasRealSelection\(\)/.test(js)
  && !/cancelEnterEdit/.test(js));
ok('完成按钮回阅读态', /sjDoneBtn[\s\S]{0,400}setNoteMode\(false\)/.test(js));
/* 2026-11-29：点「编辑」进已有笔记，光标落正文末尾而非顶格。
   浏览器 focus() 无选区默认落开头，与「接着写」相反；用折叠选区到末尾修。
   草稿 focus:false 不受影响，仍由 openNote 聚焦标题栏。 */
ok('点编辑进编辑态：光标落正文末尾（focus:false 的草稿不受影响）',
  /function caretToEnd\(el\) \{[\s\S]{0,320}createTreeWalker\(el, NodeFilter\.SHOW_TEXT\)[\s\S]{0,260}r\.setStart\(last, last\.nodeValue\.length\);/.test(js)
  && /t\.focus\(\{ preventScroll: true \}\);[\s\S]{0,220}caretToEnd\(t\);/.test(js)
  && /setNoteMode\(true, \{ focus: false \}\)/.test(js));

/* 编辑区第二行只有分类名是热区，日期不可点 */
ok('分类名是独立按钮（带 data-meta-cat）', /metaInfoHTML\(/.test(js) && /data-meta-cat="1"/.test(js));
ok('点这行时只认分类按钮（点日期不弹分类框）',
  /#metaInfo'\)\.addEventListener\('click', \(e\) => \{[\s\S]{0,220}closest\('\[data-meta-cat\]'\)/.test(js));
ok('整行不再直接绑 openCategoryPicker',
  !/\$\('#metaInfo'\)\.addEventListener\('click', \(\) => openCategoryPicker/.test(js));

/* ---------- 3. 顶栏小标题接管 ---------- */
console.log('\n顶栏小标题接管');
ok('有 placeReadTitle 函数', /function placeReadTitle\(/.test(js));
ok('按滚动位置算接管进度', /const prog = headBottom - hero\.bottom;/.test(js));
ok('滚动时重新计算', /addEventListener\('scroll'[\s\S]{0,120}placeReadTitle\(\)/.test(js));

/* ---------- 4. 常驻编辑工具条（取代原弹出式格式面板） ---------- */
console.log('\n常驻编辑工具条');
ok('弹出式面板的整套函数已下线',
  !/function renderStylePanel\(/.test(js) && !/function openStylePanel\(/.test(js)
  && !/function closeStylePanel\(/.test(js) && !/function toggleStylePanel\(/.test(js));
ok('面板专用的选区暂存已下线（工具条常驻不抢焦点）',
  !/panelRange/.test(js) && !/function capturePanelRange\(/.test(js));
ok('工具条渲染函数仍在，换笔记收起小菜单',
  /function renderToolbar\(/.test(js)
  && /function renderToolbar\(\)[\s\S]{0,240}closeTbMenu\(\);/.test(js));
ok('工具条只有一套（不再按格式分叉）', !/if \(viewFormat === 'md'\)/.test(js));
ok('工具条有下划线', /btn\(I\.underline, '下划线'/.test(js));
ok('对齐收成一个下拉（左/右/居中/两端），按钮挂 tb-align',
  /tbAlignBtn = btn\([\s\S]{0,200}'对齐方式', \(\) => toggleAlignPop\(tbAlignBtn\), 'tb-align'/.test(js)
  && /'justifyFull'/.test(js));
ok('「插入」下拉能插入表格',
  /function toggleInsertPop\([\s\S]{0,700}\{ icon: I\.table, label: '表格', run: insertRichTable \}/.test(js));
ok('大纲按钮 + 扫 H1~H5 浮层 + 点击跳转（只读不改正文）',
  /tbOutlineBtn = btn\([\s\S]{0,120}'大纲', \(\) => toggleOutlinePop\(tbOutlineBtn\), 'tb-outline'/.test(js)
  && /function toggleOutlinePop\([\s\S]{0,600}querySelectorAll\('h1,h2,h3,h4,h5'\)/.test(js)
  && /scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/.test(js)
  && /\.tb-outline-pop \{/.test(css));
ok('跨应用粘贴读富文本：readClipboardRich 优先 text/html、退 readText',
  /async function readClipboardRich\([\s\S]{0,700}text\/html[\s\S]{0,400}readText/.test(js)
  && /async function pasteClipboardText\([\s\S]{0,1200}readClipboardRich\(\)/.test(js));
ok('代码块复制按钮同步内存副本：右键粘贴拿到刚复制的代码，不再粘出旧文字',
  /btn\.addEventListener\('click',[\s\S]{0,900}window\.__SJ_CLIP_MEMO = \{ html: '', text: txt \}/.test(mediaJs)
  && /execCommand\('copy'\)[\s\S]{0,200}if \(ok\) \{ done\(\); return; \}/.test(mediaJs));
ok('右键粘贴不无条件吃旧内存副本：已授权先读系统剪贴板，未授权才退内存副本',
  /async function pasteClipboardText\([\s\S]{0,900}permissions\.query\(\{ name: 'clipboard-read' \}\)[\s\S]{0,500}trustedRead[\s\S]{0,300}const memo = window\.__SJ_CLIP_MEMO/.test(js));
ok('对齐类命令用 styleWithCSS=true（否则净化会把样式抹掉）',
  /function cssCmd\([\s\S]{0,300}styleWithCSS', false, true/.test(js));

/* ---------- 4b. 文字颜色 / 清除格式 ---------- */
console.log('\n文字颜色与清除格式');
ok('工具条有文字颜色按钮', /'文字颜色', \(\) => toggleColorPop\(colorBtn\)/.test(js));
ok('色板和手机端同一套 6 色 + 默认',
  /const TEXT_COLORS = \[/.test(js) && /#d13b32/.test(js) && /#a554cd/.test(js)
  && /data-color="default"/.test(js));
ok('上色走 foreColor（styleWithCSS=true 才留得住内联 color）',
  /execCommand\('foreColor', false, color\)/.test(js)
  && /function applyTextColor[\s\S]{0,600}styleWithCSS', false, true/.test(js));
ok('只有光标时先选中整段再上色（和手机端一个规矩）',
  /const block = collapsed \? selectBlockAtCaret\(\) : null;/.test(js)
  && /function selectBlockAtCaret\(/.test(js));
ok('「默认颜色」是抹掉内联 color，不是写死一个色值',
  /stripCharStyles\(range, \['color'\]\)/.test(js) && !/color === 'default' \? getComputedStyle/.test(js));
ok('颜色横线读的是光标前一个字符的颜色（不是上次用过的颜色）',
  /function caretTextColor\(\)[\s\S]{0,260}getComputedStyle\(el\)\.color/.test(js)
  && /function paintColorMark\(\)[\s\S]{0,320}caretTextColor\(\)/.test(js)
  && !/lastTextColor/.test(js));
ok('光标一动颜色横线就跟着刷（和字体/字号下拉同一趟）',
  /function syncFontPickers\(\) \{[\s\S]{0,200}?syncUI\(\);/.test(js)
  && /function syncUI\(\) \{[\s\S]{0,200}?paintColorMark\(\);/.test(js));
ok('光标同步不吊死在 rAF 上（后台标签页一帧都不给也有 setTimeout 兜底）',
  /fontPickTimer = setTimeout\(run, 32\)/.test(js)
  && /cancelAnimationFrame\(fontPickTick\)/.test(js));
ok('清除格式有自己的实现（不再是一句 exec(removeFormat)）',
  /function clearFormat\(\)/.test(js) && !/'清除格式', \(\) => exec\('removeFormat'\)/.test(js));
ok('清除格式会自己扫内联 style（removeFormat 只管它认识的那几个命令）',
  /stripCharStyles\(after\)/.test(js) && /'caret-color'/.test(js));
ok('清除格式后把光标放回段末（不会留着整段选中被覆盖）',
  /function caretToBlockEnd\(block\)/.test(js) && /if \(collapsed\) caretToBlockEnd\(block\);/.test(js));
ok('色板挂在 body 上（工具条换行也裁不到）',
  /document\.body\.appendChild\(pop\)/.test(js) && /\.tb-color-pop \{[\s\S]{0,80}position: fixed/.test(css));

/* ---------- 4c. 字体 / 字号下拉回显当前值 ---------- */
console.log('\n字体 / 字号下拉回显当前值');
ok('下拉选完不再复位到占位文字', !/s\.value = ''; if \(v\) onChange\(v\);/.test(js));
ok('有回显函数，并挂在 selectionchange / onRichInput 上',
  /function syncFontPickers\(/.test(js) && /scheduleSyncFontPickers\(\);/.test(js)
  && (js.match(/scheduleSyncFontPickers\(\);/g) || []).length >= 2);
ok('字号不在预设档里就临时补一档（21px 也能选中）',
  /option\[data-temp\]/.test(js) && /insertBefore\(opt, next \|\| null\)/.test(js));
ok('字体只认正文里写过的 font-family（不拿兜底字体栈误报）',
  /function inlineFontFamily\(/.test(js) && /matchFontOption\(inlineFontFamily\(el\)\)/.test(js));
ok('只有光标时选字体/字号先整段选中（否则浏览器只记一笔 typing style）',
  /function blockAwareRange\(/.test(js)
  && /const \{ collapsed, block \} = blockAwareRange\(\);/.test(js));
ok('下拉宽度跟内容走（默认按「默认」量、选微软雅黑按「微软雅黑」量）',
  !/\.tb-select \{[\s\S]{0,400}field-sizing/.test(css)
  && /宽度跟内容走/.test(js)
  && /s\.options\[s\.selectedIndex >= 0 \? s\.selectedIndex : 0\]/.test(js)
  && !/fitSelPair/.test(js)
  && !/\.tb-select \{[\s\S]{0,400}min-width: 58px/.test(css));
ok('下拉吞掉原生箭头留白，改自绘小箭头（箭头紧贴文字）',
  (function () {
    // 行首要锚住：`.tb-pick .tb-select { ... }` 里也含 `.tb-select {`
    const a = css.search(/^\.tb-select \{/m);
    const b = a >= 0 ? css.indexOf('}', a) : -1;
    const block = a >= 0 && b > a ? css.slice(a, b) : '';
    return /appearance: none/.test(block) && /-webkit-appearance: none/.test(block)
      && /background-image: url\("data:image\/svg\+xml/.test(block)
      && /padding: 0 18px 0 8px/.test(block);
  })());
ok('下拉有保底宽度，不至于窄成一行裸文字',
  /\.tb-select \{[\s\S]{0,300}min-width: 52px/.test(css)
  && /\.tb-select\.is-size \{ min-width: 40px; \}/.test(css)
  && /s\.className = 'tb-select' \+ \(cls \? ' ' \+ cls : ''\)/.test(js)
  && /execFontSize\(v\), 'is-size', 'Z'\)/.test(js));
/* 字号和行距都只显示一个数字，光看「28 + 箭头」分不出谁是谁 → 前面挂字母标。 */
ok('字体/字号/行距各自带标签 T / Z / 行',
  /execFont\('fontName', v\), '', 'T'\)/.test(js)
  && /'is-size', 'Z'\)/.test(js) && /'is-lh', '行'\)/.test(js)
  && /\.tb-pick-tag \{[\s\S]{0,300}font-size: 11\.5px/.test(css)
  /* 悬停高亮画在 select 上：块宽 = 框宽，不再把 T 字母和内边距包进去 */
  && /\.tb-pick:hover \.tb-select,/.test(css)
  && /\.tb-pick:focus-within \.tb-select \{ background-color: var\(--surface-2\); color: var\(--text\); \}/.test(css)
  && !/\.tb-pick:hover \{ background-color/.test(css));
ok('点开下拉不描黑框（键盘聚焦改用底色提示）',
  /\.tb-select:focus \{ outline: none; \}/.test(css)
  && /\.tb-select:focus-visible \{ outline: none;/.test(css)
  && !/\.tb-select:focus-visible \{ outline: 2px solid/.test(css));

/* 行距原来是「标准/适中/紧凑」三档点击循环，实际不够用（用户反馈），
   改成和字号一样的像素下拉。老值存的是倍数，载入时按 16px 正文字号换算。 */
ok('行距是像素下拉，档位按正文基准字号生成',
  /const LH_PX = lhSteps\(\);/.test(js)
  && /function lhSteps\(\) \{[\s\S]{0,200}v \+= 2/.test(js)
  && /function clampLh\(v\)/.test(js)
  && /setState\(\{ richLh: clampLh\(state\.richLh\) \}\);/.test(js)
  && /setState\(\{ richLh: px \}\);/.test(js)
  && !/LH_STEPS/.test(js) && !/LH_LABELS/.test(js));
ok('行距写进 CSS 变量时带 px，老倍数自动换算成像素',
  /setProperty\('--sj-rich-lh', state\.richLh \+ 'px'\)/.test(js)
  && /if \(v < 3\) return Math\.min\(64, Math\.max\(14, Math\.round\(v \* 16 \/ 2\) \* 2\)\)/.test(js)
  && /line-height: max\(var\(--sj-rich-lh, 28px\), 1\.1em\)/.test(css));
/* 阅读态原来固定 1.85 不吃这个设置，用户要求跟着走。
   1.1em 只防「正文里被放大到 28–32px 的段落」叠字；原来 1.2em 会把
   16–20 三档在 17px 正文下整体吃掉，看着像选了没反应。 */
ok('阅读态正文也吃同一套像素行距',
  /body\.sj-note-read \.rich-pane \{[\s\S]{0,200}line-height: max\(var\(--sj-rich-lh, 28px\), 1\.1em\)/.test(css)
  && !/body\.sj-note-read \.rich-pane \{[\s\S]{0,160}line-height: 1\.85/.test(css));
ok('行距下拉回显当前值（不在预设档就临时补一档）',
  /function syncLhPicker\(\)[\s\S]{0,700}data-temp/.test(js)
  && /tbLhSel\.value = v;/.test(js));

/* ---------- 4d. 正文载入体检 ---------- */
console.log('\n正文载入体检（caret-color / 列表野段落）');
ok('noteHtml 先净化再过体检', /return normalizeRich\(DOMPurify\.sanitize\(/.test(js));
ok('抹掉内联 caret-color（手机端上色留下的透明光标）',
  /function normalizeRich[\s\S]{0,700}caret-color/.test(js));
ok('列表里混进来的段落会被清理', /querySelectorAll\('ol, ul'\)/.test(js));
/* 历史笔记第一行直接以文字开头时是匿名块，不吃 p 的 margin。
   载入时把顶层连续裸文本/行内节点收进 <p>，和后面的段落用同一套段距。 */
ok('顶层裸文本会被包成 <p>（首两行与后续段落行距一致）',
  /function fixTopLevel\(root\)/.test(js)
  && /node\.nodeType === 3 \|\| \(node\.nodeType === 1 && !RICH_BLOCKS\.test\(node\.tagName\)\)/.test(js)
  && /run\.forEach\(\(n\) => p\.appendChild\(n\)\)/.test(js)
  && /function normalizeRich[\s\S]{0,1800}fixTopLevel\(box\)/.test(js));
/* 回归守住：包裹用的锚点必须由调用方在「搬运之前」传进去。
   若写成 run[run.length - 1].nextSibling，appendChild 已经把节点搬进 <p>，
   那时 nextSibling 是 null，整段会被追加到正文末尾 ——
   表现就是「保存后重新进入，首行跑到最后一行」（2026-12-03 用户实测）。 */
ok('包裹锚点在搬运前取，不会把首行挪到正文末尾',
  /const flushRun = \(anchor\) =>/.test(js)
  && /root\.insertBefore\(p, anchor \|\| null\)/.test(js)
  && /else flushRun\(node\);/.test(js)
  && /flushRun\(null\);/.test(js)
  && !/insertBefore\(p, run\[/.test(js));
/* 上面那条只管「已经存在的裸文本」。新建笔记从空开始，第一行必然先成为裸文本，
   所以编辑面初始内容要直接给一个空段落，输入从第一笔就落在 <p> 里。 */
ok('空笔记给一个空段落：第一行从 <p> 里开始，不会变成裸文本',
  /function richHtml\(note\) \{\s*return noteHtml\(note\) \|\| '<p><br><\/p>';/.test(js)
  && /\$\('#richPane'\)\.innerHTML = richHtml\(/.test(js));
ok('输入过程中也守顶层结构（新建第一行 / 粘贴 / 全选删除）',
  /function ensureRichTopLevel\(\)/.test(js)
  && /ensureRichTopLevel\(\);\s*syncEmptyHint\(\);/.test(js)
  && /function syncEmptyHint\(\)/.test(js));
ok('空正文占位符改用 data-empty（<p><br></p> 不再命中 :empty）',
  /\.rich-pane\[data-empty\] > p:first-child::before/.test(css));
/* 段距 0：顶层虽然统一成 <p>，但视觉上必须等同裸文本换行。
   叠 1em 段距会让相邻两行出现 28px 行高 + 16px 空隙 ≈ 44px（2026-12-03 实测）。 */
/* 2026-12-06：段距从 0 回调到 .5em —— 归零后多段正文黏成一块，反倒是列表项
   有 .3em、同屏两套规则打架。这里同时守住「不要回到 1em」那一端。 */
ok('正文段距 .5em：段落边界靠它，行距仍只由 --sj-rich-lh 决定',
  /\.markdown-body p \{ margin: 0 0 \.5em; \}/.test(css)
  && !/\.markdown-body p \{[^}]*0 1em/.test(css));

/* 代码框底是深色，正文那套 --sel 叠上去看不出选中。 */
console.log('\n代码框选中高亮');
ok('代码框选中色独立于正文 --sel，浅/深主题都看得清',
  /\.markdown-body pre::selection,\s*\.markdown-body pre \*::selection \{[\s\S]{0,140}background: rgba\(120, 170, 255, \.42\);[\s\S]{0,60}color: #fff;/.test(css)
  && /\.markdown-body pre \{[\s\S]{0,120}background: var\(--code-bg\)/.test(css));

/* 排版基线：字号下限、字重档位、标题层级、列表卡片间距。
   2026-12-03 用户要求「全量评估并改掉」时定的，防止以后又冒出 9.5px / 600 字重。 */
console.log('\n排版基线');
ok('正文字号不小于 11px（中文 10px 在 100% 缩放下发虚）',
  !/font-size:\s*(?:[0-9]|10)(?:\.\d+)?px/.test(css));
ok('字重只用字体实际提供的 400/500/700（550/600/650 浏览器会凑成 700，代码与渲染脱节）',
  !/font-weight:\s*(?:550|600|650)/.test(css));
ok('编辑态标题 26px，明显高于正文 16px，且与阅读态 30px 不跳档',
  /body\.sj-note-edit \.title-input \{ font-size: 26px; \}/.test(css));
ok('文档内 H1 收在页面大标题之下（1.5em × 17px ≈ 25.5px < 30px）',
  /\.markdown-body h1 \{ font-size: 1\.5em; \}/.test(css));
ok('列表卡片之间留 4px，圆角卡片不视觉粘连',
  /\.note-card \{[\s\S]{0,420}margin-bottom: 4px/.test(css));
ok('行距默认值按当前字号算，不写死 28',
  /function defaultRichLh\(\)/.test(js) && /return defaultRichLh\(\);/.test(js));

/* ---------- 5. 两种形态的 CSS ---------- */
console.log('\n两种形态的样式');
ok('阅读态隐藏常驻格式工具条', /body\.sj-note-read \.toolbar \{ display: none; \}/.test(css));
ok('阅读态隐藏标签行', /body\.sj-note-read \.tag-row \{ display: none; \}/.test(css));
ok('阅读态隐藏顶栏元信息行（分类已在正文大标题下）', /body\.sj-note-read \.meta-row \{ display: none; \}/.test(css));
ok('阅读态正文区整块滚动（大标题才跟得动）',
  /body\.sj-note-read \.editor-body \{[\s\S]{0,220}display: block;[\s\S]{0,220}overflow-y: auto;/.test(css));
ok('编辑态把布局还给 flex（否则源码和预览会上下叠一起）',
  /body\.sj-note-edit \.editor-body \{[\s\S]{0,120}display: flex;/.test(css));
ok('编辑态照常显示工具条（不再隐藏）', !/body\.sj-note-edit \.toolbar \{ display: none; \}/.test(css));
ok('编辑态顶栏的插图/附件/收藏不再被收起',
  !/body\.sj-note-edit #imgBtn,[\s\S]{0,120}#attachBtn,[\s\S]{0,120}#starBtn \{ display: none; \}/.test(css));
/* 阅读态正文 contenteditable=false，插入图片/添加附件属于「写」，点了没意义 */
ok('阅读态隐藏插入图片与添加附件',
  /body\.sj-note-read #imgBtn,\s*body\.sj-note-read #attachBtn \{ display: none; \}/.test(css)
  && !/body\.sj-note-edit #imgBtn/.test(css));
ok('阅读态仍留着收藏、历史版本、导出、删除',
  !/body\.sj-note-read #starBtn/.test(css)
  && !/body\.sj-note-read #historyBtn/.test(css)
  && !/body\.sj-note-read #exportBtn2/.test(css)
  && !/body\.sj-note-read #deleteNoteBtn/.test(css));
ok('顶栏小标题默认透明', /body\.sj-note-read \.title-input \{[\s\S]{0,160}opacity: 0;/.test(css));
ok('接管后恢复不透明', /body\.sj-note-read\.sj-head-solid \.title-input \{ opacity: 1;/.test(css));
ok('阅读态正文保持适眼行宽', /body\.sj-note-read \.rich-pane \{[\s\S]{0,120}max-width: 760px;/.test(css));
ok('底部胶囊与右侧面板的样式已清除',
  !/\.sj-edit-bar \{/.test(css) && !/\.sj-style-panel \{/.test(css) && !/\.sj-sp-btn \{/.test(css));

/* ---------- 5.5 阅读态只读：分类当标签、标签只展示 ---------- */
console.log('\n阅读态只读（电脑端）');
ok('阅读态分类是纯标签：span 而非按钮，不绑点击',
  /const catEl = document\.createElement\('span'\);/.test(js)
  && /catEl\.className = 'sj-rh-cat is-label'/.test(js)
  && !/catBtn\.addEventListener\('click'/.test(js));
ok('阅读态在大标题下渲染只读标签胶囊（不带 ×）',
  /\(note\.tags \|\| \[\]\)\.forEach\(\(t\) => \{[\s\S]{0,220}chip\.className = 'tag-chip is-ro'/.test(js));
ok('只有编辑态才响应点分类改名',
  /#metaInfo'\)\.addEventListener\('click', \(e\) => \{[\s\S]{0,240}classList\.contains\(NOTE_EDIT\)\) return;/.test(js));
ok('阅读态分类不回手型、不给 ▾',
  /body\.sj-note-read \.meta-cat \{ cursor: default; pointer-events: none; \}/.test(css)
  && /body\.sj-note-read \.meta-cat \.meta-caret \{ display: none; \}/.test(css)
  && /\.sj-rh-cat\.is-label \{ background: transparent;/.test(css)
  && !/\.sj-rh-cat::after \{/.test(css));

/* ---------- 6. 数据格式没被动过（回归保护） ---------- */
console.log('\n数据格式与保存链路未受影响');
ok('富文本仍存 innerHTML（经 serializeRich 剔除界面装饰后写回；双形态只替换文字块）',
  /const html = serializeRich\(\);[\s\S]{0,160}replaceTextHtml\(note\.content, html\)/.test(js));
ok('存储层单一化：正文恒为富文本，无 md 渲染分支',
  /function noteHtml\(/.test(js)
  && /textHtmlOf/.test(js)
  && /DOMPurify\.sanitize\(/.test(js)
  && !/note\.format === 'rich'/.test(js));
ok('富文本仍经 DOMPurify 净化', /return normalizeRich\(DOMPurify\.sanitize\(/.test(js));
ok('标脏 / 落盘链路没变', /function markDirty\(\)/.test(js) && /function saveNow\(\)/.test(js));
ok('顶栏不再有格式分段开关', !/data-format="md"/.test(html) && !/id="formatSwitch"/.test(html));
ok('源码降级为二级入口', /function showMarkdownSource\(/.test(js) && /Markdown 源码/.test(js));
ok('历史版本按钮仍在', /id="historyBtn"/.test(html));
ok('导出按钮仍在', /id="exportBtn2"/.test(html));
ok('删除按钮仍在', /id="deleteNoteBtn"/.test(html));

/* ---------- 6b. 编辑面收敛：正文只有富文本一个编辑面 ---------- */
console.log('\n编辑面收敛（Markdown / 富文本双模式已下线）');
ok('Markdown 源码框已从 DOM 移除', !/id="mdPane"/.test(html) && !/id="mdInput"/.test(html));
ok('编辑面只有 richPane 一个', !/id="mdPane"/.test(html) && !/id="previewPane"/.test(html)
  && /id="richPane"/.test(html) && !/\$\('#mdPane'\)/.test(js));
ok('Markdown 笔记一被编辑即升级为富文本', /const html = serializeRich\(\);[\s\S]{0,180}note\.format = 'rich';/.test(js));
ok('新建笔记默认富文本', /categoryId: target, title: '', content: '', format: 'rich'/.test(js));
ok('旧的 textarea 事件已摘掉', !/addEventListener\('input', onMdInput\)/.test(js)
  && !/function onMdInput\(/.test(js));
ok('旧的格式切换函数已摘掉', !/function switchFormat\(/.test(js));
ok('md 专属的插入助手已摘掉', !/function prefixLine\(/.test(js) && !/function wrapSel\(/.test(js));
ok('富文本补上了表格插入', /function insertRichTable\(/.test(js));
ok('正文只经富文本容器写回', !/note\.content = \$\('#mdInput'\)\.value;/.test(js)
  && /const html = serializeRich\(\);/.test(js));

/* ---------- 7. 与手机端同源的视觉约定 ---------- */
console.log('\n与手机端一致的约定');
ok('编辑态有撤销 / 重做（与手机端同一套）', /id="sjUndoBtn"/.test(html) && /id="sjRedoBtn"/.test(html));
ok('撤销走自建 HTML 快照栈，无可撤销时置灰禁用',
  /richUndo\(\)/.test(js) && /b\.disabled = !canU/.test(js)
  && /id="sjUndoBtn"[^>]*\sdisabled/.test(html)
  && /\.sj-ea-btn:disabled\s*\{[^}]*opacity:\s*\.32/.test(css));
ok('重做走自建 HTML 快照栈，无可重做时置灰禁用',
  /richRedo\(\)/.test(js) && /b\.disabled = !canR/.test(js)
  && /id="sjRedoBtn"[^>]*\sdisabled/.test(html)
  && /\.sj-ea-btn:disabled:hover[^{]*\{[^}]*transparent/.test(css));
ok('常驻工具条样式在（横排、可换行、有最小高度）',
  /\.toolbar \{[\s\S]{0,300}display: flex;[\s\S]{0,300}flex-wrap: wrap;/.test(css));

/* ---------- 7b. 收藏星标：铅笔粉（2026-12-05 配色对齐图标：全站唯一暖色） ---------- */
console.log('\n收藏星标用铅笔粉');
ok('两个主题都定义了 --star-gold',
  /--star-gold: #a84d7d;/.test(css) && /--star-gold: #eaa7c6;/.test(css));
ok('收藏按钮 on 态用金色（填充 + 描边）',
  /#starBtn\.on \{ color: var\(--star-gold\); \}/.test(css)
  && /#starBtn\.on svg \{ fill: var\(--star-gold\); stroke: var\(--star-gold\); \}/.test(css));
ok('列表卡 / 侧栏树 / 首页卡三处星标都跟着变金',
  /\.note-card-title svg \{[\s\S]{0,160}var\(--star-gold\)/.test(css)
  && /\.tree-note-title svg \{[\s\S]{0,160}var\(--star-gold\)/.test(css)
  && /\.home-card-title svg\.star \{[\s\S]{0,120}var\(--star-gold\)/.test(css)
  && /<svg class="ico star"/.test(js));
ok('保存状态的小圆点仍是中性色（没被染成金）',
  /\.save-state\.saving::before \{ background: var\(--star\); opacity: 1; \}/.test(css));

/* ---------- 8. 存储层单一化（格式收敛） ---------- */
console.log('\n存储层收敛为单一富文本');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const mdconvJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'mdconv.js'), 'utf8');
/* 转换与净化逻辑已搬到两端共用的内核里，lib/mdconv.js 只是 Node 侧适配层。
   这里读内核，同时校验它和云端那份逐字相同。 */
const mdconvCore = read('mdconv-core.js');
const rtCore = read('richtext-core.js');
ok('客户端不再有 format 分支',
  !/format === 'rich'/.test(js) && !/format === 'md'/.test(js)
  && !/format !== 'rich'/.test(js) && !/format !== 'md'/.test(js));
ok('viewFormat 状态变量已删除', !/viewFormat/.test(js));
ok('格式嗅探函数已删除', !/looksRichContent/.test(js));
ok('服务端有 md→rich 转换层', /require\('.\/lib\/mdconv\.js'\)/.test(serverJs)
  && /function mdToRich\(/.test(mdconvCore) && /function toRichHtml\(/.test(mdconvCore));
ok('适配层只做装配，不再自带一份转换逻辑',
  /require\('\.\.\/public\/mdconv-core\.js'\)/.test(mdconvJs)
  && !/function stripDangerous/.test(mdconvJs));
ok('服务端写入路径一律转成富文本',
  /content: toRichHtml\(\{ content: body\.content/.test(serverJs)
  && /note\.content = toRichHtml\(\{ content: body\.content/.test(serverJs)
  && /content: toRichHtml\(\{ content: String\(n\.content/.test(serverJs));
ok('服务端落库格式恒为 rich',
  /format: 'rich',/.test(serverJs) && !/format: body\.format === 'rich' \? 'rich' : 'md'/.test(serverJs));
ok('服务端种子笔记已是富文本',
  /content: mdToRich\(welcome\), format: 'rich'/.test(serverJs)
  && /content: mdToRich\(codeNote\), format: 'rich'/.test(serverJs));
ok('服务端转换层拦住了危险协议',
  /isDangerousUrl/.test(mdconvCore) && /javascript:/.test(mdconvCore)
  && /DANGEROUS_ATTR/.test(mdconvCore));
ok('客户端保留 Markdown 出口：源码查看', /function showMarkdownSource\(/.test(js)
  && /td\.turndown/.test(js));
ok('客户端保留 Markdown 出口：导出 .md', /NoteExport\.toMarkdown/.test(js));
ok('Markdown 文件导入：入口接受 .md 且走富文本落库',
  /accept="[^"]*\.md[^"]*\.markdown/.test(html)
  && /function importMarkdownFile\(file\)/.test(js)
  && /format: 'rich', tags: \[\], starred: false/.test(js)
  && /md\|markdown\)\$\/i\.test\(file\.name\)/.test(js));
ok('Markdown 导入先剥 frontmatter / H1 标题再用 renderMarkdown 渲染',
  /\^---\\n\(\[\\s\\S\]\*\?\)\\n---/.test(js)
  && /\^#\\s\+\(\.\+\?\)/.test(js)
  && /content: renderMarkdown\(body\)/.test(js));
ok('单篇 Markdown 导出仍在（NoteExport），sjplus 只留回收站入口',
  /NoteExport\.toMarkdown/.test(js)
  && /SJPlusTrash = openTrash/.test(sjplusJs)
  && !/function exportMd\(/.test(sjplusJs) && !/function openReview\(/.test(sjplusJs));
ok('粘贴 Markdown 会自动识别成排版', /function looksLikeMarkdown\(/.test(js)
  && /renderMarkdown\(text\)/.test(js));
ok('云端旧 md 行拉回本地时转成富文本', /SJRenderMarkdown/.test(uiJs) && /SJRenderMarkdown/.test(syncJs));
ok('renderMarkdown 已导出到全局供 sync.js 用',
  /window\.SJRenderMarkdown = renderMarkdown/.test(mediaJs));
ok('迁移脚本存在且可执行', fs.existsSync(path.join(__dirname, '..', 'scripts', 'migrate-to-rich.js')));

console.log('\n阅读态舒适度（P1：Aa 浮层 / 看大图 / 下拉量宽）');
/* 字号、行距都是本机显示偏好：只改 CSS 变量，不动笔记内容。 */
ok('阅读态顶栏有 Aa，只在阅读态出现',
  /id="readAaBtn"/.test(html)
  && /body\.sj-note-read \.read-aa-btn \{ display: grid;/.test(css)
  && /\.read-aa-btn \{ display: none; \}/.test(css));
ok('Aa 浮层只有字号、行距两行滑杆 + 恢复默认',
  /id="readAaFs"/.test(html) && /id="readAaLh"/.test(html) && /id="readAaReset"/.test(html)
  && /function aaSync\(\)/.test(js) && /function aaToggle\(\)/.test(js));
ok('Aa 只改显示偏好：写 --sj-rich-fs、存本机、不标脏',
  /setState\(\{ richFs: clampFs\(AA_FS\.value\) \}\)/.test(js)
  && /setProperty\('--sj-rich-fs', state\.richFs \+ 'px'\)/.test(js)
  && /localStorage\.setItem\('sj_rich_fs'/.test(js)
  && !/state\.richFs[\s\S]{0,120}markDirty\(\)/.test(js));
ok('正文字号吃 --sj-rich-fs（编辑面 16 / 阅读态 17 兜底）',
  /\.rich-pane\.markdown-body \{[\s\S]{0,120}font-size: var\(--sj-rich-fs, 16px\)/.test(css)
  && /body\.sj-note-read \.rich-pane \{[\s\S]{0,120}font-size: var\(--sj-rich-fs, 17px\)/.test(css));
ok('行距下界跟着字号走（24px 正文配 22px 行距会叠字）',
  /function lhMin\(\) \{ return Math\.ceil\(lhBasePx\(\) \* 1\.2 \/ 2\) \* 2; \}/.test(js)
  && /for \(let v = lhMin\(\); v <= 48; v \+= 2\)/.test(js)
  && /Math\.max\(lhMin\(\), n\)/.test(js)
  && /function rebuildLhOptions\(\)/.test(js));
ok('阅读态点图片开大图，复用附件查看器；编辑态不受影响',
  /function openSrcLightbox|openAttLightbox\(\{ type: 'image\/png', data:/.test(js)
  && /if \(noteMode !== 'read'\) return;/.test(js)
  && /function openAttLightbox\(a\)/.test(js));
/* 点图只该发生一件事：阅读态看大图，编辑态调宽度。
   两边同时触发时，尺寸条会被遮在预览层后面露半截（2026-11-22 用户报的）。 */
ok('阅读态点图不再弹出图片宽度条（尺寸条是写操作）',
  /if \(noteMode === 'read'\) return;\s*\n\s*const img = e\.target\.closest/.test(uiJs));
ok('切回阅读态时自动收起图片宽度条',
  /closeImgSizer\(\);/.test(js)
  && /placeReadTitle\(\);/.test(js)
  /* 查找条也在阅读态收起：它带替换按钮，留着能改只读正文 */
  && /querySelector\('\.find-bar'\)/.test(js));
/* noteMode 之前是个「声明了但从不赋值」的死变量，永远停在 'read'：
   结果编辑态点图也会开大图，⌘B 加粗也永远进不了分支。 */
ok('形态变量 noteMode 跟着 setNoteMode 走',
  /noteMode = edit \? 'edit' : 'read';/.test(js)
  && /noteMode = 'read';/.test(js));
ok('下拉宽度自己量（不依赖 field-sizing）',
  /function fitSel\(s\)/.test(js) && /function measureSel\(s\)/.test(js)
  && /white-space:pre/.test(js)
  && /fitSel\(tbLhSel\)/.test(js));

console.log('\n导出、标题与平台提示（2026-11-22）');
ok('窗口标题就是「拾笺」', /<title>拾笺<\/title>/.test(html));
/* 图片在 Word 里丢掉的两个原因：data: 图 fetch 不出来、<div> 里单独一张图
   走了 paragraphFrom（只吐一行「［图片］」文字）。 */
ok('导出 Word：data: 图片自己解 base64，不走 fetch',
  /function dataUrlToBytes\(/.test(exportJs) && /\/\^data:\/i\.test\(src\)/.test(exportJs)
  && /img\.__docx = \{ data: bytes/.test(exportJs));
ok('导出 Word：<div> 里单独一张图也插进正文',
  /const imgs = Array\.from\(child\.querySelectorAll\('img'\)\);[\s\S]{0,220}imgs\.forEach\(\(img\) => out\.push\(imageParagraph\(img\)\)\)/.test(exportJs));
/* 内联 base64 图跟着正文进出库最费云端：每存一次就多一份 TOAST 副本，
   云库越用越胖。落盘前统一挪成附件，正文只留 /api/files/<id>。 */
ok('保存前把内联 base64 图挪成附件，正文只留 /api/files/<id>',
  /async function externalizeInlineImgs\(html, note\)/.test(js)
  && /querySelectorAll\('img\[src\^="data:image"\]'\)/.test(js)
  && /note\.content = await externalizeInlineImgs\(note\.content, note\)/.test(js)
  && /const url = '\/api\/files\/' \+ att\.id;/.test(js)
  && /img\.setAttribute\('src', url\)/.test(js));
/* 撤销栈存的是保存前的 HTML，那张图还是 base64。不同步改掉，用户一撤销正文就
   退回 base64，下次保存又外迁出一份新附件——省下的空间被吃回去还多一个孤儿。 */
ok('外迁后同步改写撤销栈，撤销不会把 base64 带回正文',
  /richHist\[h\] = richHist\[h\]\.split\(src\)\.join\(url\)/.test(js)
  && /if \(richHist && richHist\.length\)/.test(js));
ok('导出备份先问保存位置，没有 showSaveFilePicker 才回退下载',
  /function pickSaveHandle\(/.test(exportJs) && /showSaveFilePicker/.test(exportJs)
  && /pickSaveHandle\(name, \{ types: \[\{ description: '拾笺备份'/.test(js)
  && /if \(!handle\) \{ window\.location\.href = '\/api\/export'; return; \}/.test(js));
ok('加密备份也走同一套「先问位置」', /NoteExport\.saveBlob\(blob, name/.test(e2eeJs));
ok('快捷键提示按平台显示（非 Mac 写 Ctrl K）',
  /function applyPlatformKeyLabels\(/.test(js) && /'Ctrl K'/.test(js) && /id="searchKbd"/.test(html));
ok('分类名旁的小三角改成 12px SVG 箭头（原来是 9px 的 ▾ 字符）',
  /<svg class="meta-caret"/.test(js)
  && /\.meta-caret \{[\s\S]{0,120}width: 12px; height: 12px/.test(css)
  && !/\.meta-caret \{ font-style: normal; font-size: 9px/.test(css));
ok('侧栏分类树的展开箭头放大到 13px',
  /\.caret svg \{ width: 13px; height: 13px; \}/.test(css));

ok('收起侧栏/列表用面板图标，与编辑器返回箭头区分（2026-11-23）',
  /function svgCollapse\(\)/.test(js)
  && /<rect x="3\.5" y="4\.5"/.test(js)
  && !/svgChevron/.test(js)
  && /sbBtn\.innerHTML = svgCollapse\(\)/.test(js)
  && /listBtn\.innerHTML = svgCollapse\(\)/.test(js)
  && /id="editorBack"[\s\S]{0,220}M20 12H5[\s\S]{0,80}M11 6l-6 6 6 6/.test(html));

console.log('\n附件面板三态折叠（电脑端，与手机端一致 2026-11-23）');
ok('附件面板三态（open / collapsed / hidden）有统一读写函数',
  /function attachStateOf\(\) \{/.test(js) && /function setAttachState\(state\) \{/.test(js)
  && /function attachHasAny\(\) \{/.test(js));
ok('阅读态点 ⌄ 压成窄条、箭头翻上来；编辑态仍是整块收起',
  /noteMode === 'read'[\s\S]{0,160}classList\.toggle\('is-collapsed'\)/.test(js)
  && /body\.sj-note-read \.attach-panel\.is-collapsed \{/.test(css)
  && /\.attach-panel\.is-collapsed #closeAttachBtn \.ico \{[\s\S]{0,120}rotate\(180deg\)/.test(css));
ok('窄条整条是抓手（按钮铺满 + 点面板也能展开）',
  /#closeAttachBtn \{\s+(?:flex: 1 1 auto; )?width: 100%; height: 26px/.test(css)
  && /\$\('#attachPanel'\)\.addEventListener\('click'/.test(js));
ok('换笔记重置为摊开、上传附件后展开、切形态同步附件态',
  /setAttachState\(note\.attachments && note\.attachments\.length \? 'open' : 'hidden'\)/.test(js)
  && /setAttachState\('open'\);[\s\S]{0,60}toast\(`已添加/.test(js)
  && /if \(edit\) \{[\s\S]{0,160}attachStateOf\(\) === 'collapsed'[\s\S]{0,120}setAttachState\(attachHasAny\(\)/.test(js));


console.log('\n目录悬停信息改成跟随行的浮层（2026-11-23）');
ok('浮层是不透明卡片，不再用底部渐变条压在目录文字上',
  /\.tree-meta \{[\s\S]{0,120}position: fixed/.test(css)
  && /\.tree-meta \{[\s\S]{0,600}background: var\(--surface\)/.test(css)
  && !/\.tree-meta \{[\s\S]{0,300}linear-gradient\(to bottom, transparent/.test(css));
ok('浮层贴着被悬停那一行定位，并夹在目录滚动区内',
  /const r = row\.getBoundingClientRect\(\);/.test(js)
  && /meta\.offsetWidth/.test(js)
  && /r\.top - h - 5/.test(js)
  && /c\.right - w - 8/.test(js));
ok('扫过目录不闪卡片，也不再叠一层原生 title',
  /setTimeout\(\(\) => showTreeMeta\(row\), 120\)/.test(js)
  && !/row\.title = n\.title/.test(js)
  && /tree-meta-title/.test(js));

/* ---------- 4d. 段落格式合并 + 文字背景色（2026-11-25） ---------- */
console.log('\n段落格式下拉与文字背景色');
ok('H1/H2/H3/正文 不再各占一个按钮，合成一个下拉',
  !/'<span class="tb-text">H1<\/span>'/.test(js)
  && /'<span class="tb-block-label">正文<\/span><span class="tb-caret"><\/span>'/.test(js)
  && /function toggleBlockPop\(/.test(js));
ok('菜单里有 H1~H5、代码块和正文，并且只标当前那一条',
  /const BLOCK_OPTS = \[\['h1', 'H1'\], \['h2', 'H2'\], \['h3', 'H3'\], \['h4', 'H4'\], \['h5', 'H5'\], \['pre', '代码块'\], \['p', '正文'\]\]/.test(js)
  && /if \(tag === 'pre'\) \{[\s\S]{0,160}richCodeBlock\(\);/.test(js)
  && /tb-block-chk/.test(js)
  && /function blockTagAtCaret\(/.test(js));
ok('按钮上写的是光标所在的块名，光标一动就跟着换',
  /function paintBlockLabel\(\)[\s\S]{0,320}blockTagAtCaret\(\)/.test(js)
  && /function syncUI\(\) \{[\s\S]{0,200}?paintBlockLabel\(\);/.test(js));
ok('换块后光标落到新块末尾（旧节点换掉后 caretToBlockEnd 会空转）',
  /* 2026-12-11：applyBlockTag 多了「已是正文就跳过」的判定，源码距离涨到
     ~970，窗口放宽到 1200；断言本身（换块后落到新块末尾）没变。 */
  /function applyBlockTag\([\s\S]{0,1200}const now = window\.getSelection\(\);[\s\S]{0,260}caretToBlockEnd\(closestBlock\(r\.startContainer\)\)/.test(js));

/* 2026-12-16：正文 / 连排统一成段落模式。下拉里「正文」「连排」互斥显示，
   光标在连排行上回显连排；正文有选区只处理选区、没选区处理全文；
   连排仍是没选区全文、有选区只处理选区。 */
ok('正文模式：有选区扫选区块、没选区扫全文；拆连排并降标题',
  /function applyNormalMode\(\) \{[\s\S]{0,420}const scope = mergeRangeOf\(pane\);[\s\S]{0,160}normalizeParagraphs\(pane, scope\.from, scope\.to\)[\s\S]{0,100}normalizeParagraphs\(pane\)/.test(js)
  && /if \(tag === 'p'\) \{ applyNormalMode\(\); return; \}/.test(js)
  && /const merged = cur === 'p' && caretIsMerged\(\);/.test(js)
  && /if \(tag === 'p' && caretIsMerged\(\)\) text = '连排';/.test(js)
  && /data-block-action="merge">[\s\S]{0,120}连排<\/span>/.test(js));
ok('代码块结构收敛：code 内只有一段纯文本，脏块/复制按钮被拆平，两端逐字一致',
  /function codeTextOf\(root\) \{[\s\S]{0,1400}lines\.join\('\\n'\)/.test(js)
  && /function normalizeCodeBlocks\(root\) \{[\s\S]{0,800}pre\.appendChild\(code\);/.test(js)
  && /normalizeCodeBlocks\(root\);/.test(js)
  && /const prePaste = caretInPre\(\);[\s\S]{0,900}document\.createTextNode\(plain\)/.test(js));
ok('复制按钮不参与文字选择（避免「复制」两字混进代码）',
  /\.copy-code \{[\s\S]{0,600}user-select: none;/.test(css)
  && /user-select: none;/.test(css));
ok('代码块高亮：载入重建 code 重算高亮，终端会话误标 ini 纠正为 shell-session',
  /function codeLangOf\(code, text\) \{[\s\S]{0,1600}shell-session/.test(mediaJs)
  && /function rebuildHighlightedCode\(pre\) \{[\s\S]{0,900}hljs\.highlightElement\(code\)/.test(mediaJs)
  && /function decorate\(container\) \{[\s\S]{0,200}rebuildHighlightedCode\(pre\)/.test(mediaJs));
ok('编辑代码块时防抖重算高亮并恢复光标，输入法合成中不动 DOM',
  /scheduleCodeHighlight\(\);/.test(js)
  && /function rehighlightAtCaret\(\) \{[\s\S]{0,1600}restoreCodeRange\(code, start, end\)/.test(mediaJs)
  && /compositionstart[\s\S]{0,300}compositionend[\s\S]{0,200}scheduleCodeHighlight/.test(mediaJs));
ok('代码块底色用青墨色呼应拾笺冷色系（浅色主题不再近黑，带低对比内描边）',
  /--code-bg: #37494e;/.test(css) && /--code-bg: #1d2b2e;/.test(css)
  && /--inline-code-bg: #d5dee8;/.test(css) && /--inline-code-bg: #313d49;/.test(css)
  && /\.markdown-body pre \{[\s\S]{0,460}box-shadow: inset 0 0 0 1px rgba\(255, 255, 255, \.055\)/.test(css));
ok('行内代码用独立浅底变量（比 surface-2 深一档），不跟代码块变深',
  /\.markdown-body code \{[\s\S]{0,160}background: var\(--inline-code-bg\);/.test(css)
  && !/\.markdown-body code \{[\s\S]{0,160}background: var\(--code-bg\);/.test(css));
ok('换块／落盘都会拆平嵌套 p，且该函数两端逐字一致',
  /function flattenNestedParagraphs\(root\) \{[\s\S]{0,200}root\.querySelector\('p p'\)/.test(js)
  && /document\.execCommand\('formatBlock'[\s\S]{0,200}flattenNestedParagraphs\(pane\)/.test(js)
  && /const box = el\.cloneNode\(true\);[\s\S]{0,200}flattenNestedParagraphs\(box\)/.test(js)
  && /\{ label: '设为正文', onClick: \(\) => applyBlockTag\('p'\) \}/.test(js));
ok('菜单里的正文与工具栏走同一个入口，不再直接 exec formatBlock',
  !/label: '设为正文', onClick: \(\) => exec\('formatBlock', '<p>'\)/.test(js));

/* 2026-12-11 用户选 B：主流双键位 —— Enter 新开段落（段距由 CSS 给），
   Shift+Enter 才是段内换行（<br>，零间距）。诗句、清单这种一行一句用后者。
   标题 / 引用 / 列表 / 代码块各有自己的回车语义，不能被这条抢走。 */
ok('回车双键位：Enter 新开段落，Shift+Enter 才软换行',
  /function handleSoftEnter\(e\) \{[\s\S]{0,400}if \(!e\.shiftKey\) return false;[\s\S]{0,1200}if \(!range\.collapsed\) return false;[\s\S]{0,400}block\.nodeName !== 'P'[\s\S]{0,600}insertLineBreak[\s\S]{0,200}softBreak\(range\)/.test(js)
  && /if \(handleInQuote\(e\)\) return;\s*\r?\n\s*handleSoftEnter\(e\);/.test(js)
  && /function handleInHeading\(e\) \{[\s\S]{0,160}if \(e\.shiftKey\) return false;/.test(js));
ok('有文字背景色按钮，走 hiliteColor（styleWithCSS=true）',
  /'文字背景色', \(\) => toggleColorPop\(bgBtn, 'bg'\)/.test(js)
  && /execCommand\('hiliteColor', false, color\)/.test(js)
  && /function applyBgColor\(/.test(js));
ok('背景色是半透明调子（深色主题下不会浅底浅字）',
  /const BG_COLORS = \[/.test(js) && /rgba\(209,59,50,\.20\)/.test(js)
  && !/const BG_COLORS = \[[\s\S]{0,400}#f/i.test(js));
ok('「无背景」是抹掉内联 background，不是盖一块白底',
  /stripCharStyles\(range, \['background-color', 'background'\]\)/.test(js));
ok('方框里的 A 回显光标处的背景色',
  /function paintBgMark\(\)[\s\S]{0,300}caretBgColor\(\)/.test(js)
  && /function syncUI\(\) \{[\s\S]{0,200}?paintBgMark\(\);/.test(js));
ok('色板和段落菜单都不吃点击焦点（mousedown 被拦）',
  // CRLF 会让这段函数体的字符数多出一百多，撑爆 {0,900} 的上限；先归一。
  // 2026-12-11：段落菜单多了「连排」一项，距离从 ~880 涨到 ~1030，窗口 900→1300。
  /function toggleBlockPop\([\s\S]{0,1300}pop\.addEventListener\('mousedown', \(e\) => e\.preventDefault\(\)\)/.test(js.replace(/\r\n/g, '\n'))
  && /\.tb-block-pop \{[\s\S]{0,60}position: fixed/.test(css));

ok('段落下拉与右键菜单都有「连排」，把相邻顶层段落压成段内换行；有选区只处理选区',
  /function mergeParagraphsToBreaks\(pane, fromIdx, toIdx\) \{[\s\S]{0,700}if \(i < from \|\| i > to\)[\s\S]{0,300}el\.nodeName !== 'P'[\s\S]{0,300}flattenNestedParagraphs\(el\)[\s\S]{0,600}lead\.appendChild\(document\.createElement\('br'\)\)[\s\S]{0,300}el\.remove\(\)/.test(js)
  && /data-block-action="merge"/.test(js)
  && /label: '连排（相邻段落并成一段）', onClick: \(\) => mergeSelectionParagraphs\(\)/.test(js)
  && /function mergeRangeOf\(pane\) \{[\s\S]{0,900}return \{ from: a, to: b \};/.test(js)
  && /function mergeSelectionParagraphs\(\) \{[\s\S]{0,400}mergeParagraphsToBreaks\(pane, scope\.from, scope\.to\)[\s\S]{0,300}onRichInput\(\)/.test(js));

console.log('行内代码（2026-11-25）');
ok('「插入」下拉有行内代码，图标与代码块不重样',
  /\{ icon: I\.codeInline, label: '行内代码 \(Ctrl\+E\)', act: 'inline-code', run: toggleInlineCode \}/.test(js)
  && /function paintInlineCodeMark\(\)[\s\S]{0,220}document\.querySelector\('\[data-act="inline-code"\]'\)/.test(js)
  && /codeInline: '<svg viewBox="0 0 24 24" class="ico"><rect/.test(js)
  && /code: '<svg viewBox="0 0 24 24" class="ico"><path d="M9 8l-4 4 4 4M15 8l4 4-4 4"\/><\/svg>'/.test(js));
ok('按文本节点逐个包 code，不用 surroundContents 硬套整段',
  /function wrapInlineCode\([\s\S]{0,900}r\.extractContents\(\)/.test(js)
  && !/\.surroundContents\(/.test(js)
  && /if \(t === range\.startContainer\) r\.setStart\(t, range\.startOffset\)/.test(js));
ok('光标已在行内代码里再按一次就脱掉（不是又包一层）；贴着 </code> 边界也认',
  /function toggleInlineCode\(\)[\s\S]{0,700}const code = inlineCodeAt\(caretTextNodeOf\(range\)\)/.test(js)
  && /unwrapInlineCode\(code\)/.test(js)
  && /function unwrapInlineCode\([\s\S]{0,320}parent\.replaceChild\(frag, code\)/.test(js));
ok('行内代码里回车跳出：尾巴脱掉 code 壳进新段，不再生出 <code><br></code> 新段',
  /function handleInInlineCode\(e\)/.test(js)
  && /frag\.querySelectorAll\('code'\)\).forEach/.test(js)
  && /if \(handleInInlineCode\(e\)\) return;/.test(js)
  && /if \(e\.key === 'ArrowRight'\) \{ stepOutOfInlineCode\(e\); return; \}/.test(js));
ok('胶囊末尾 → 跨出：零宽空格当落脚点，序列化时剥掉不入库',
  /function stepOutOfInlineCode\(e\)/.test(js)
  && /createTextNode\('\\u200b'\)/.test(js)
  && /stripRichDecor\(box\)\.innerHTML\.replace\(\/\\u200b\/g, ''\)/.test(js));
ok('点最后一块下方空白能落到新行；点胶囊外侧挪出胶囊',
  /function fixClickCaret\(e\)/.test(js)
  /* 点在最后一块下方 → 新起一行，光标进这一行 */
  && /last\.getBoundingClientRect\(\)\.bottom \+ 2\)[\s\S]{0,400}placeCaret\(line\)/.test(js)
  /* 点出来的空行只作落脚点，没写字不入库 */
  && /setAttribute\('data-sj-temp', '1'\)/.test(js)
  && /querySelectorAll\('p\[data-sj-temp\]'\)/.test(js)
  /* 光标在胶囊里、鼠标在胶囊右边 → 挪到胶囊后 */
  && /e\.clientX <= code\.getBoundingClientRect\(\)\.right \+ 2\) return false;/.test(js)
  && /addEventListener\('click', fixClickCaret\)/.test(js));
ok('代码块里的 code 不算行内代码（不参与切换）',
  /function inlineCodeAt\([\s\S]{0,300}el\.closest\('pre'\) \? null : el/.test(js));
ok('没选中时插一对占位并全选，可直接打字替换',
  /fresh\.textContent = '代码'[\s\S]{0,260}r\.selectNodeContents\(fresh\)/.test(js));
ok('Ctrl / ⌘ + E 是行内代码快捷键，只在编辑态接管',
  /if \(mod && e\.key\.toLowerCase\(\) === 'e' && !e\.shiftKey\)[\s\S]{0,220}toggleInlineCode\(\)/.test(js));
ok('光标在行内代码里按钮亮着',
  /function paintInlineCodeMark\(\)[\s\S]{0,320}\[data-act="inline-code"\]/.test(js)
  && /function syncUI\(\) \{[\s\S]{0,200}?paintInlineCodeMark\(\);/.test(js));

console.log('标题层级（2026-11-25）');
ok('H5/H6 有自己的样式，不会掉回浏览器默认的 0.83em / 1.67em',
  /\.markdown-body h5 \{ font-size: \.92em; color: var\(--text-3\); \}/.test(css)
  && /\.markdown-body h6 \{ font-size: \.9em; color: var\(--text-3\); font-weight: 500; \}/.test(css));
ok('H1~H6 共用同一套行高与上下留白',
  /\.markdown-body h1,\s*\.markdown-body h2,\s*\.markdown-body h3,\s*\.markdown-body h4,\s*\.markdown-body h5,\s*\.markdown-body h6 \{[\s\S]{0,260}margin: 1\.6em 0 \.6em/.test(css));
ok('打印样式跟着覆盖到 H5/H6',
  /\.print-area \.markdown-body h4,\s*\.print-area \.markdown-body h5,\s*\.print-area \.markdown-body h6 \{/.test(css));

console.log('换块时摘掉内联字号（2026-11-25）');
ok('换标题会清掉块内的内联 font-size，级别才看得出变化',
  /function dropBlockFontSize\(range\) \{/.test(js)
  && /el\.style\.removeProperty\('font-size'\)/.test(js)
  && /el\.removeAttribute\('style'\);/.test(js));
ok('formatBlock 之后立刻清，清理范围跟着当前选区',
  /document\.execCommand\('formatBlock', false, '<' \+ tag \+ '>'\);[\s\S]{0,420}dropBlockFontSize\(r\);/.test(js)
  && /range\.intersectsNode\(el\)/.test(js));

console.log('收起侧栏后放宽正文列宽（2026-11-25）');
ok('编辑列宽走 --doc-col：展开 880、收起 980，只在 ≥981px 生效',
  /@media \(min-width: 981px\) \{[\s\S]{0,600}body\.sj-note-edit \{ --doc-col: 880px; \}[\s\S]{0,200}body\.sj-note-edit\.nav-sb-collapse \{ --doc-col: 980px; \}/.test(css));
ok('标题行/meta/标签/工具条与正文同列同宽，不再各有各的左边界',
  /body\.sj-note-edit \.editor-head,\s*body\.sj-note-edit \.meta-row,\s*body\.sj-note-edit \.tag-row,\s*body\.sj-note-edit \.toolbar \{[\s\S]{0,200}max-width: var\(--doc-col\)/.test(css)
  && /body\.sj-note-edit \.rich-pane \{ max-width: var\(--doc-col\); \}/.test(css));
ok('工具条与标题行补到 32px 内边距，文字左界跟正文齐；间距收紧避免折行',
  /body\.sj-note-edit \.toolbar \{ padding-left: 32px; padding-right: 32px; \}/.test(css)
  && /body\.sj-note-edit \.editor-head \{ padding-right: 32px; \}/.test(css)
  && /body\.sj-note-edit \.toolbar \{ column-gap: 1px; \}/.test(css)
  && /body\.sj-note-edit \.tb-sep \{ margin: 0 3px; \}/.test(css));
ok('阅读收起后正文与大标题一起放到 860',
  /body\.nav-sb-collapse\.sj-note-read \.rich-pane,\s*body\.nav-sb-collapse\.sj-note-read \.sj-read-hero \{ max-width: 860px; \}/.test(css));
ok('没收起时仍是原来的 760 / 880，默认视图不受影响',
  /body\.sj-note-read \.rich-pane \{\s*overflow: visible;\s*max-width: 760px;/.test(css)
  && /^\.rich-pane \{[\s\S]{0,120}max-width: 880px;/m.test(css));

console.log('对齐合并 + 缩进（2026-11-25）');
ok('三个平铺的对齐按钮已收成一个下拉',
  !/btn\(I\.alignLeft, '左对齐'/.test(js)
  && !/btn\(I\.alignCenter, '居中'/.test(js)
  && !/btn\(I\.alignRight, '右对齐'/.test(js));
ok('下拉里有左/右/居中/两端四种，两端走 justifyFull',
  /const ALIGN_OPTS = \[[\s\S]{0,320}'justifyFull'/.test(js)
  && /'左对齐', 'justifyLeft'/.test(js) && /'右对齐', 'justifyRight'/.test(js) && /'居中', 'justifyCenter'/.test(js));
ok('按钮图标跟着光标所在块的对齐方式换',
  /function paintAlignIcon\(\)/.test(js) && /paintAlignIcon\(\);/.test(js)
  && /function alignAtCaret\(\)/.test(js) && /getComputedStyle\(blk\)\.textAlign/.test(js));
ok('缩进是块级 margin-left，不用 execCommand(indent)，免得变成引用',
  /function stepIndent\(dir\)/.test(js) && /el\.style\.marginLeft = \(lv \* INDENT_STEP_EM\) \+ 'em'/.test(js)
  && !/execCommand\('indent', false/.test(js));
ok('缩进有上下限，不会一路缩到底',
  /INDENT_STEP_EM = 2/.test(js) && /INDENT_MAX_EM = 8/.test(js)
  && /Math\.min\(INDENT_MAX_EM \/ INDENT_STEP_EM, lv\)/.test(js));
ok('选中多段时每段都缩，嵌套块不叠加两份',
  /function blocksForRange\(range\)/.test(js) && /el\.contains\(o\)/.test(js));
ok('缩进改完主动走一遍 onRichInput，否则不标脏、自动保存不跑',
  /if \(blocks\.length\) onRichInput\(\);/.test(js));

console.log('首次启动的欢迎笔记（2026-11-25）');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
/* Windows checkout 是 CRLF，`;` 和 `\n` 之间会多一个 `\r`，用 \r?\n 兼容两端。 */
const welcomeSrc = (serverSrc.match(/const welcome = `([\s\S]*?)`;\r?\n/) || [])[1] || '';
ok('欢迎笔记还在种子里，且没被拆成多段', welcomeSrc.length > 400);
ok('不再写「三个区域 / 底部工具条」那套老布局',
  !/三个区域/.test(welcomeSrc) && !/底部工具条/.test(welcomeSrc));
ok('改成现在的两栏：左边导航 + 右边正文',
  /## 界面就两块/.test(welcomeSrc) && /左边导航/.test(welcomeSrc) && /右边正文/.test(welcomeSrc));
ok('带上侧栏收起 / 展开导航', /收起侧栏/.test(welcomeSrc) && /展开导航/.test(welcomeSrc));
ok('带上标题级别下拉与行内代码 Ctrl+E',
  /H1~H5/.test(welcomeSrc) && /Ctrl\+E/.test(welcomeSrc));
ok('带上同步到云端与手机端', /同步到云端/.test(welcomeSrc) && /拾笺云端/.test(welcomeSrc));

console.log('两端共享内核（2026-11-26）');
/* 真源在桌面 public/，同步脚本推到云端；这里用 md5 卡住漂移。
   以前 mdconv 两边各抄一份，已经漂成 44/84 行相同。 */
const CLOUD_DIR = path.join(__dirname, '..', '..', '拾笺云端');
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
for (const f of ['mdconv-core.js', 'richtext-core.js', 'cat-core.js', 'mindmap-core.js', 'mindmap-ui.js']) {
  const a = path.join(ROOT, f);
  const b = path.join(CLOUD_DIR, f);
  ok('共享内核两端逐字相同：' + f,
    fs.existsSync(a) && fs.existsSync(b) && md5(a) === md5(b));
}
ok('桌面页面在内核之后才加载 app.js',
  html.indexOf('/richtext-core.js') > 0
  && html.indexOf('/richtext-core.js') < html.indexOf('/app.js'));
ok('app.js 不再内联一份 turndown 配置',
  !/new TurndownService\(/.test(js) && /SJRTCore\.createTurndown/.test(js));
ok('内核支持 Node 与浏览器两种加载方式',
  /module\.exports = factory\(\)/.test(rtCore) && /root\.SJRTCore = factory\(\)/.test(rtCore)
  && /root\.SJMDConvCore = factory\(\)/.test(mdconvCore)
  && /root\.SJCats = factory\(\)/.test(read('cat-core.js')));

console.log('有内容的分类：删除时给出明确出口（2026-11-28）');
/* 186 定的是「不能静默删」，不是「只能拒绝」。28 日补了两条明确的路：
   整枝进回收站、或只拆这一层把内容并到上级。两条都由用户点选。 */
ok('非空分类不再只弹一句「无法删除」，而是列出两条路让用户选',
  /function openChoice\(/.test(js)
  && /openChoice\(\{\s*\n\s*title: `删除类别/.test(js)
  && /onClick: \(\) => applyDeleteCat\(cat, 'delete'/.test(js)
  && /onClick: \(\) => applyDeleteCat\(cat, 'move'/.test(js));
ok('整枝删除走 strategy=delete，笔记进回收站而不是硬删',
  /api\(`\/api\/categories\/\$\{cat\.id\}\?strategy=\$\{strategy\}`/.test(js)
  && /toast\(strategy === 'delete'/.test(js));
ok('只拆一层走 strategy=move，笔记并入父级（根分类则并入未分类）',
  /const destName = parent \? parent\.name : '未分类'/.test(js));
ok('空叶子仍然直接删，不再多问一遍',
  /if \(!affected\.length && !subs\) \{/.test(js) && /toast\('类别已删除'\)/.test(js));
/* 树上的数字拆成「本层 + 子分类」：父分类允许直接放笔记，只给总数会被当成算错。 */
ok('树上计数显示「本层 + 子分类」，悬停带明细提示',
  /const countText = subCnt > 0 \? `\$\{ownCnt\} \+ \$\{subCnt\}` : String\(total\)/.test(js)
  && /data-tip="\$\{countTip\}"/.test(js));
/* 用户 2026-11-28 定：加号前后都是「篇数」，不是「子分类个数」，顺序固定本层在前。 */
ok('帮助里写死口径：加号前后都是篇数，不是子分类个数',
  js.indexOf('加号前后都是笔记篇数，不是子分类个数') >= 0 &&
  js.indexOf('本层篇数 + 子分类篇数') >= 0);
ok('删除范围按整棵子树算，提示里的数字和实际动作同一份',
  /state\.notes\.filter\(\(n\) => ids\.has\(n\.categoryId\)\)/.test(js)
  && /本层 \$\{own\} 篇、子分类 \$\{subNotes\} 篇/.test(js));
/* 分类建错层以前无法改父级：后端早支持 parentId，界面只差一个入口。 */
ok('分类可以「移动到…」：候选里排除自身与后代，避免成环',
  /function moveCategory\(cat\)/.test(js)
  && /const block = SJCats\.subtreeIds\(state\.categories, cat\.id\)/.test(js)
  && /parentId = sel\.value \|\| null/.test(js));
ok('移动后在树上就地更新，并把新父级展开',
  /if \(p\) p\.expanded = true;/.test(js) && /toast\(parentId \? `已移到/.test(js));
/* 分类顺序以前只能在手机上拖，电脑端完全没有入口（2026-12-04 用户提出补上）。
   order 会进 catSig 随同步上云，所以补完两端看到的是同一个顺序。 */
ok('分类支持同级上移/下移，且只动同级（不跨层换父级）',
  /async function shiftCategory\(cat, dir\)/.test(js)
  && /function catSiblings\(cat\)[\s\S]{0,200}\(c\.parentId \|\| null\) === pid/.test(js));
ok('排序写回同级全量 order（同级撞值也能排正），不是只换两个值',
  /sibs\.forEach\(\(c, k\) => \{[\s\S]{0,180}body: \{ order: k \}/.test(js)
  && /c\.order = k;/.test(js));
ok('到顶/到底时对应项置灰，不是点了没反应',
  /function canShiftCategory\(cat, dir\)[\s\S]{0,180}j < sibs\.length/.test(js)
  && /disabled: !canShiftCategory\(cat, -1\)/.test(js)
  && /disabled: !canShiftCategory\(cat, 1\)/.test(js));
ok('右键菜单与行内 ⋯ 菜单共用同一组排序项，位置不会分叉',
  (js.match(/\.\.\.catOrderItems\(cat\)/g) || []).length === 2);
ok('右键菜单支持置灰项：点了不关菜单、也不触发动作',
  /\+ \(it\.disabled \? ' disabled' : ''\)/.test(js)
  && /if \(it\.disabled\) return;/.test(js));
ok('置灰项不给 hover 反馈、光标不变手型',
  /\.ctx-item\.disabled,[\s\S]{0,140}cursor: default/.test(css));
/* 分类颜色（2026-12-04）：以前 color 只存在本机，电脑端连改色入口都没有。
   现在 color 随 sj_categories.color 上云，两端都能改。
   索引 0 是红色 —— 必须用 Number.isInteger 判定，写 `c.color || null`
   会把 0 吞成 null，这条断言同时守住两端。 */
ok('分类行映射带 color 上传与还原（0-7，未设为 null）',
  /color: \(Number\.isInteger\(c\.color\) && c\.color >= 0 && c\.color <= 7\) \? c\.color : null/.test(syncJs)
  && /color: \(Number\.isInteger\(r\.color\) && r\.color >= 0 && r\.color <= 7\) \? r\.color : null/.test(syncJs));
ok('改色会进分类签名，否则调完色不触发上传',
  /function catSig\(c\)[\s\S]{0,300}Number\.isInteger\(c\.color\)/.test(serverJs)
  && !/颜色没同步到云端/.test(serverJs));
ok('右键与行内菜单都有色板，点色块直接 PATCH color',
  (js.match(/swatches: true, catId: cat\.id/g) || []).length === 2
  && /async function setCategoryColor\(cat, idx\)/.test(js)
  && /body: \{ color: idx \}/.test(js)
  && /SJCats\.CAT_PALETTE\.forEach\(\(hex, i\)/.test(js));
ok('侧栏文件夹图标按分类色染色（改色在菜单外也有反馈）',
  /const catColor = SJCats\.catColorIndex\(state\.categories, cat\.id\)/.test(js)
  && /class="ico tree-folder"[\s\S]{0,120}style="color:\$\{SJCats\.CAT_PALETTE\[catColor\]\}"/.test(js));
ok('色板有当前色外圈，不是一排看不出选中的圆点',
  /\.ctx-swatches \{/.test(css) && /\.ctx-sw\.on \{/.test(css));
/* 口径不写出来，用户只能靠试：目录标题旁放一个「?」，把归属规则讲清楚。 */
ok('目录旁有「分类与归属说明」入口，讲清单归属与汇总视图',
  /id="helpBtn"/.test(html) && /function openHelp\(/.test(js)
  && /一篇笔记只属于一个分类/.test(js) && /想让同一份内容出现在多个地方，用标签/.test(js)
  && /\.help-list \{/.test(css));
/* 真机复盘：父分类的列表本来就会汇总子分类的笔记，同一篇在两层各出现一次。
   2026-11-27 用户定：一份列表里要么都标、要么都不标 —— 直接属于当前分类的
   那篇也要标，否则同一屏里有的带路径有的不带，看不出这篇到底在哪一层。 */
ok('平铺列表每篇都标出所属分类（含当前分类直属的笔记）',
  /const fromCat = \(n\) => \{[\s\S]{0,220}?catPath\(n\.categoryId\)/.test(js)
  && /\$\{fromCat\(n\)\}/.test(js)
  && js.indexOf('const scopeCat') < 0);
ok('没有分类的笔记写「未分类」，不再按视图挑着标',
  /escapeHtml\(path\) \|\| '未分类'/.test(js));
/* 用户 2026-11-27 定：平铺状态下的分类要写成层级路径，
   和首页卡片同一套（学习素材 / 前端开发 / 页面布局），不只写父级名字。 */
ok('归属标注用完整层级路径（复用首页卡片的 catPath）',
  /const path = catPath\(n\.categoryId\)/.test(js) && /\$\{escapeHtml\(path\)\}/.test(js));
ok('标注样式是纯文字：不加底色 / 描边，太长省略',
  /\.note-card-foot \.sj-from \{/.test(css) && /text-overflow: ellipsis/.test(css)
  && !/\.note-card-foot \.sj-from \{[^}]*border-radius/.test(css));

console.log('分类自动去重（2026-11-26）');
/* 重复分类的根治：建类时就不许重名 + 启动 / 导入 / 同步时自动合并。
   判定逻辑在 public/cat-core.js（与云端逐字相同），这里直接 require 真跑。 */
const SJCats = require('../public/cat-core.js');

const dupCats = [
  { id: 'a', name: '工作记录', parentId: null, createdAt: 1 },
  { id: 'b', name: ' 工作记录 ', parentId: null, createdAt: 2 },
  { id: 'c', name: '工作记录', parentId: 'p1', createdAt: 3 },
];
ok('同一父级下同名（空格 / 大小写不敏感）判为重复，不同父级不算',
  !!SJCats.siblingOf(dupCats, '工作记录', null, 'a')
  && !SJCats.siblingOf(dupCats, '工作记录', 'p1', 'c'));
ok('没填名字时自动取没被占用的默认名，不偷偷改用户填的名字',
  SJCats.uniqueName([{ id: 'x', name: '未命名类别', parentId: null }], '未命名类别', null) === '未命名类别 2');

const dupNotes = [{ id: 'n1', categoryId: 'a' }, { id: 'n2', categoryId: 'a' }];
const healed = SJCats.dedupeCats(dupCats.filter((c) => c.parentId === null), dupNotes);
const healedNotes = dupNotes.map((n) => Object.assign({}, n));
SJCats.remapAll(healed.list, healedNotes, healed.remap);
ok('本地自愈只留内容最多的一份，笔记跟着改指向',
  healed.list.length === 1 && healed.list[0].id === 'a'
  && healedNotes.every((n) => n.categoryId === 'a'));

ok('服务端启动时自愈一次，库里的旧重复不会露到界面上',
  /function healCategories\(\)/.test(serverSrc) && /if \(healCategories\(\)\) persistNow\(\);/.test(serverSrc));
ok('建类接口拒绝同级重名（返回 409，不是静默改名）',
  /const dup = SJCats\.siblingOf\(db\.categories, name, parentId\)/.test(serverSrc)
  && /sendError\(res, 409, `同一级下已有同名类别/.test(serverSrc));
ok('改名 / 移动接口按「目标父级 + 最终名字」判重',
  /let targetParent = cat\.parentId \|\| null;/.test(serverSrc)
  && /SJCats\.siblingOf\(db\.categories, nextName, targetParent, cat\.id\)/.test(serverSrc));
ok('导入备份后也去一次重（备份里可能自带同名）',
  /const catFixed = healCategories\(\);/.test(serverSrc));
ok('界面提交前先判重名，反馈不用等一次请求（重名不关弹窗）',
  /function dupCatError\(name, parentId, excludeId\)/.test(js)
  && /validate: \(v\) => dupCatError\(v, parentId, null\)/.test(js)
  && /validate: \(v\) => dupCatError\(v, cat\.parentId, cat\.id\)/.test(js)
  && /if \(bad\) \{ toast\(bad\.message \|\| String\(bad\)\)/.test(js));
ok('分类内核在 app.js 之前加载',
  html.indexOf('src="/cat-core.js"') > 0
  && html.indexOf('src="/cat-core.js"') < html.indexOf('src="/app.js"'));


console.log('计数与路径收进内核（2026-11-28）');
/* 前情：同一条「本层 + 子分类」口径，桌面树、手机抽屉树、手机分类面板、
   删除确认提示各算一遍，193 那次就漏了第四处。现在算法只有 SJCats.catCounts
   一处，界面只负责把 { total, own, sub } 变成字。 */
const cntCats = [
  { id: 'root', name: '学习素材', parentId: null },
  { id: 'fe', name: '前端开发', parentId: 'root' },
  { id: 'css', name: '页面布局', parentId: 'fe' },
  { id: 'other', name: '工作', parentId: null },
];
const cntNotes = [
  { id: 'n1', categoryId: 'root' },
  { id: 'n2', categoryId: 'fe' },
  { id: 'n3', categoryId: 'css' },
  { id: 'n4', categoryId: 'css' },
  { id: 'n5', categoryId: 'other' },
  { id: 'n6', categoryId: null },
];
ok('口径只有一处：子树汇总、本层、差值三个数一起给',
  JSON.stringify(SJCats.catCounts(cntCats, cntNotes, 'root')) === JSON.stringify({ total: 4, own: 1, sub: 3 })
  && JSON.stringify(SJCats.catCounts(cntCats, cntNotes, 'css')) === JSON.stringify({ total: 2, own: 2, sub: 0 })
  && SJCats.catCounts(cntCats, cntNotes, 'other').total === 1);
ok('加号两边加得回总数（total 恒等于 own + sub）',
  ['root', 'fe', 'css', 'other'].every((id) => {
    const c = SJCats.catCounts(cntCats, cntNotes, id);
    return c.total === c.own + c.sub;
  }));
ok('全路径从根往下拼，找不到的 id 返回空串（调用方回退「未分类」）',
  SJCats.catPathOf(cntCats, 'css') === '学习素材 / 前端开发 / 页面布局'
  && SJCats.catPathOf(cntCats, 'root') === '学习素材'
  && SJCats.catPathOf(cntCats, 'nope') === '');
ok('子树只有一份算法：自身 + 全部后代，兄弟不串门，且带深度上限防环',
  (() => {
    const ids = SJCats.subtreeIds(cntCats, 'root');
    if (ids.size !== 3 || !ids.has('css') || ids.has('other')) return false;
    const ring = [{ id: 'x', parentId: 'y' }, { id: 'y', parentId: 'x' }];
    return SJCats.subtreeIds(ring, 'x').size === 2;
  })());
ok('界面不再各写一份子树遍历（ids.has(c.parentId) 这种循环已清零）',
  !/ids\.has\(c\.parentId\)/.test(js) && !/block\.has\(c\.parentId\)/.test(js));
ok('目录树的计数直接取内核，不再自己 filter 一遍',
  /const \{ total, own: ownCnt, sub: subCnt \} = SJCats\.catCounts\(state\.categories, state\.notes, cat\.id\)/.test(js));
ok('全路径只剩一层壳：catPath 直接转调内核',
  /function catPath\(id\) \{\s*return SJCats\.catPathOf\(state\.categories, id\);/.test(js));


console.log('笔记层纯逻辑进内核（2026-11-28）');
/* 两端 app.js 有 122 个函数逐字相同，转义 / 空判定 / 排序 / 高亮是最危险的几类。
   收进 notes-core.js 后内核一份，界面只留同名壳。 */
const SJNotesCore = require('../public/notes-core.js');
const nSample = [
  { id: 'a', title: 'B', updatedAt: 300, createdAt: 100 },
  { id: 'b', title: 'A', updatedAt: 200, createdAt: 300 },
  { id: 'c', title: 'C', updatedAt: 100, createdAt: 200 },
];
const nIds = (list) => list.map((n) => n.id).join('');
ok('排序口径在核心里：更新时间 / 创建时间 / 标题三种模式',
  nIds(SJNotesCore.sortNotes(nSample, 'updated')) === 'abc'
  && nIds(SJNotesCore.sortNotes(nSample, 'created')) === 'bca'
  && nIds(SJNotesCore.sortNotes(nSample, 'title')) === 'bac'
  && nIds(SJNotesCore.sortNotes(nSample, 'nonsense')) === 'abc');
ok('置顶恒在最前，且不就地改动传入数组',
  nIds(SJNotesCore.sortNotes(nSample, 'updated', new Set(['c']))) === 'cab' && nIds(nSample) === 'abc');
ok('空判定：只有 <br> / &nbsp; 算空，有标题 / 标签 / 收藏都不算',
  SJNotesCore.blankContent('<p><br></p>') === true
  && SJNotesCore.blankContent('<p>&nbsp;</p>') === true
  && SJNotesCore.blankContent('<p>字</p>') === false
  && SJNotesCore.isBlankNote({ content: '<p><br></p>' }) === true
  && SJNotesCore.isBlankNote({ content: '<p><br></p>', tags: ['a'] }) === false
  && SJNotesCore.isBlankNote({ content: '<p><br></p>', starred: true }) === false);
ok('高亮先转义再包 <mark>（搜索词带尖括号不会打断标签）',
  SJNotesCore.escapeHtml('<img src=x onerror=1>') === '&lt;img src=x onerror=1&gt;'
  && SJNotesCore.highlightText('a<b', '<b') === 'a<mark>&lt;b</mark>');
ok('app.js 里不再留自己的转义表与排序比较函数',
  !/'&': '&amp;'/.test(js) && !/return list\.slice\(\)\.sort\(/.test(js)
  && /function escapeHtml\(s\) \{\s*return SJNotesCore\.escapeHtml\(s\);/.test(js)
  && /return SJNotesCore\.sortNotes\(list, mode, new Set\(pinnedIds\(\)\)\)/.test(js));
/* 目录树的折叠箭头不能只看子分类（2026-12-04 真机反馈「唐诗宋词展开后无法收回」）。
   分类里只放笔记、没有子分类时，leaf 判据若只看 kids.length 就不给箭头；
   而点一次分类行会 openOnly(id, true) 把 expanded 置真、笔记铺开 ——
   于是这行永远展开、永远收不起来，因为唯一能折叠的地方被 visibility:hidden 藏掉了。
   箭头表达的是「这行下面有没有东西」，笔记也算东西。 */
ok('目录树：只有笔记、没有子分类的分类也有折叠箭头',
  /const own = notesUnder\(cat\.id\);/.test(js) &&
  /caret\$\{kids\.length \|\| own\.length \? '' : ' leaf'\}/.test(js) &&
  /own\.forEach\(\(n\) => box\.appendChild\(noteRow/.test(js));
ok('notes-core 在 app.js 之前加载',
  html.indexOf('src="/notes-core.js"') > 0
  && html.indexOf('src="/notes-core.js"') < html.indexOf('src="/app.js"'));

/* 2026-11-29：点父分类看整棵子树，置顶全局最前，其余本级 → 子 → 孙，
   同级按 order，组内按排序模式；和树上的「1+3」口径一致。 */
const GCATS = [
  { id: 'root', name: '学习素材', order: 0 },
  { id: 'a', name: '前端开发', parentId: 'root', order: 0 },
  { id: 'b', name: '后端', parentId: 'root', order: 1 },
  { id: 'aa', name: '页面布局', parentId: 'a', order: 0 },
];
const GNOTES = [
  { id: 'n1', categoryId: 'aa', title: '孙', updatedAt: 100 },
  { id: 'n2', categoryId: 'root', title: '本级', updatedAt: 50 },
  { id: 'n3', categoryId: 'b', title: '子B', updatedAt: 90 },
  { id: 'n4', categoryId: 'a', title: '子A', updatedAt: 80 },
  { id: 'n5', categoryId: 'root', title: '置顶', updatedAt: 10 },
];
const gsort = (list, pin) => SJNotesCore.sortNotes(list, 'updated', pin);
const grouped = SJCats.orderedCatNotes(GCATS, GNOTES, 'root', gsort, new Set(['n5']));
ok('分类视图排序：置顶 → 本级 → 子 → 孙，孙不插到兄弟子分类前面',
  nIds(grouped.list) === 'n5n2n4n3n1'
  && grouped.groups.map((g) => g.label).join('|') === '置顶|学习素材|前端开发|后端|页面布局'
  && grouped.groups.map((g) => g.start + ':' + g.count).join('|') === '0:1|1:1|2:1|3:1|4:1');
ok('分组纯函数不改传入数组、不吞子树外的笔记',
  GNOTES.map((n) => n.id).join('') === 'n1n2n3n4n5'
  && nIds(SJCats.orderedCatNotes(GCATS, GNOTES.concat([{ id: 'out', categoryId: 'other', updatedAt: 999 }]),
    'root', gsort, new Set()).list) === 'n2n5n4n3n1');
ok('桌面 app.js 的分类分支走分组内核，分类视图插分组小标题',
  /SJCats\.orderedCatNotes\(state\.categories, list, state\.selCat,/.test(js)
  && /scopeGroups = r\.groups;/.test(js)
  && /const groupAt = new Map\(\(scopeGroups \|\| \[\]\)\.map\(\(g\) => \[g\.start, g\]\)\)/.test(js)
  && /head\.className = 'sj-group-head'/.test(js)
  && /\.sj-group-head \{/.test(css));

console.log('状态与刷新收口（2026-11-26）');
/* 以前 state 有 50 处直接赋值、工具条高亮有 8 处零散调用，
   「缩进改完没标脏」「换了块对齐图标不动」都是这么来的。 */
const stateAssign = (js.match(/(?:^|[^.\w])state\.[a-zA-Z]+\s*=(?!=)[^\n;]*/gm) || [])
  .filter((s) => !/!!on/.test(s));
ok('state 只有一个赋值入口：全文件没有裸赋值（helper 内部除外）',
  stateAssign.length === 0 && /function setState\(patch\)/.test(js));
ok('setState 返回真正变化的字段，便于调用方决定要不要重绘',
  /if \(state\[k\] !== patch\[k\]\) changed\.push\(k\)/.test(js));
ok('dirty 开关收进 setDirty，业务 markDirty 仍是那套快照判定',
  /function setDirty\(on = true\)/.test(js) && /function markDirty\(\)/.test(js)
  && /if \(snapshot\(note\) === savedSnapshot\)/.test(js));
ok('工具条高亮有唯一刷新入口 syncUI',
  /function syncUI\(\) \{[\s\S]{0,220}paintInlineCodeMark\(\);/.test(js));
for (const fn of ['paintColorMark', 'paintBgMark', 'paintBlockLabel', 'paintAlignIcon', 'paintInlineCodeMark']) {
  const hits = js.split(fn + '();').length - 1;
  ok('只有 syncUI 调用 ' + fn + '（其余调用点都已合并）', hits === 1);
}

console.log('数据体检、自动维护与自动同步（2026-11-27）');
/* 删文件夹留下悬空父级、同步只留 id 留下悬空分类、order 撞号、标签大小写
   重复 —— 这些以前都要等用户发现「笔记不见了」才暴露。现在统一在进库时修。 */

/* 内核是真跑一遍，不是只匹配源码文字：这里判断错会动到用户数据。 */
const hCats = [
  { id: 'r', name: '根', parentId: null, order: 7 },
  { id: 'o', name: '父已删', parentId: 'gone', order: 0 },
  { id: 'k1', name: '子甲', parentId: 'r', order: 3 },
  { id: 'k2', name: '子乙', parentId: 'r', order: 3 },
  { id: 'cy1', name: '环一', parentId: 'cy2', order: 0 },
  { id: 'cy2', name: '环二', parentId: 'cy1', order: 0 },
];
const hNotes = [
  { id: 'hn1', categoryId: 'gone', tags: ['工作', '工作 ', 'Work'] },
  { id: 'hn2', tags: ['work', ''] },
];
const hStat = SJCats.healIntegrity(hCats, hNotes);
ok('悬空的父级提升为根，而不是删掉分类（删了会连带丢笔记）',
  hStat.orphanCats === 1 && hCats.find((c) => c.id === 'o').parentId === null);
ok('分类成环时断开一处（断一个环就没了），树渲染不会无限递归',
  hStat.cycleCats === 1 && hCats.find((c) => c.id === 'cy1').parentId === null
  && hCats.find((c) => c.id === 'cy2').parentId === 'cy1');
ok('挂在已删分类上的笔记归到未分类',
  hStat.orphanNotes === 1 && hNotes[0].categoryId === null);
ok('同一父级下 order 重排成 0..n-1，不再撞号',
  hStat.orderFixed > 0
  && hCats.filter((c) => c.parentId === 'r').map((c) => c.order).sort().join(',') === '0,1');
ok('标签按「忽略大小写与空白」归一：篇内去重、去空、跨篇统一写法',
  hNotes[0].tags.length === 2 && hNotes[0].tags[0] === '工作'
  && hNotes[1].tags.length === 1 && hNotes[1].tags[0] === hNotes[0].tags[1]);
const hAgain = SJCats.healIntegrity(hCats, hNotes);
ok('体检是幂等的：再跑一次没有任何改动',
  hAgain.orphanCats === 0 && hAgain.cycleCats === 0 && hAgain.orphanNotes === 0
  && hAgain.orderFixed === 0 && hAgain.tagFixed === 0 && hAgain.notesMerged === 0);

/* 重复笔记：同一篇在两台设备 / 老备份里各存一份，id 不同标题一样。
   以前只能人工比对删一条；现在进库自动合并，旧稿进回收站（可恢复）。 */
const dNotes = [
  {
    id: 'keep1', title: 'CSS 布局速查', categoryId: 'c1', starred: false, tags: ['前端', 'CSS'],
    content: '<h2>Flex 常用组合</h2><p>display:flex 居中</p><p>min-width:0 解决溢出</p>',
    createdAt: 100, updatedAt: 900,
  },
  {
    id: 'drop1', title: ' CSS   布局速查 ', categoryId: 'c1', starred: true, tags: ['前端', 'CSS', '速查'],
    content: '<h2>Flex 常用组合</h2><p>display:flex 居中</p><p>min-width: 0 解决溢出</p><p>旧稿多一段</p>',
    attachments: [{ id: 'a1', disk: 'f1.png' }],
    createdAt: 50, updatedAt: 400,
  },
  {
    id: 'other1', title: '会议纪要模板', categoryId: 'c1', tags: ['工作'],
    content: '<p>本周例会：进度同步、排期确认</p>', createdAt: 10, updatedAt: 20,
  },
  {
    id: 'other2', title: '会议纪要模板', categoryId: 'c1', tags: ['工作'],
    content: '<p>完全不同的另一份内容：预算评审、采购流程、人员调动</p>', createdAt: 30, updatedAt: 40,
  },
  {
    /* 无标题笔记没有名字可认，只能按正文判：同一个文件夹里两篇正文完全一样
       就是同一篇（同一份草稿被两台设备各存一次）。 */
    id: 'un1', title: '无标题笔记', categoryId: 'c1', tags: [], content: '<p>同样的字</p>', createdAt: 1, updatedAt: 20,
  },
  {
    id: 'un2', title: '', categoryId: 'c1', tags: [], content: '<p>同样的字</p>', createdAt: 3, updatedAt: 10,
  },
  {
    /* 文本一样但落在另一个文件夹：父分类列表里本来就看得见子分类那篇，
       这不是重复，绝不能合。 */
    id: 'un4', title: '', categoryId: 'c2', tags: [], content: '<p>同样的字</p>', createdAt: 4, updatedAt: 8,
  },
  {
    id: 'un3', title: '无标题笔记', categoryId: 'c1', tags: [], content: '<p>另外一段完全不同的字</p>', createdAt: 5, updatedAt: 30,
  },
  {
    /* 空稿（正文为空、没有附件）：彼此等价，旧版本「点了新建没写」的残留 */
    id: 'bl1', title: '无标题笔记', categoryId: 'c1', tags: [], content: '<p><br></p>', createdAt: 7, updatedAt: 40,
  },
  {
    id: 'bl2', title: '', categoryId: 'c1', tags: [], content: '', createdAt: 8, updatedAt: 50,
  },
  {
    /* 有附件没正文：附件就是内容 —— 附件清单一不一样决定合不合 */
    id: 'bl3', title: '无标题笔记', categoryId: 'c2', tags: [], content: '',
    attachments: [{ id: 'p1' }], createdAt: 9, updatedAt: 60,
  },
  {
    id: 'bl4', title: '', categoryId: 'c2', tags: [], content: '',
    attachments: [{ id: 'p1' }], createdAt: 11, updatedAt: 30,
  },
  {
    id: 'bl5', title: '无标题笔记', categoryId: 'c2', tags: [], content: '',
    attachments: [{ id: 'q9' }], createdAt: 12, updatedAt: 25,
  },
  {
    /* 同一张图被两台设备各存一份：id / 磁盘名都换了，文件名和大小一样 */
    id: 'bl6', title: '无标题笔记', categoryId: 'c7', tags: [], content: '',
    attachments: [{ id: 'x1', disk: 'att_aaa.jpg', name: 'img1.jpg', size: 100 }],
    createdAt: 13, updatedAt: 70,
  },
  {
    id: 'bl7', title: '', categoryId: 'c7', tags: [], content: '',
    attachments: [{ id: 'y2', disk: 'att_bbb.jpg', name: 'img1.jpg', size: 100 }],
    createdAt: 14, updatedAt: 65,
  },
  {
    /* 同一个附件、但放在另一个文件夹：跨文件夹不判 */
    id: 'bl8', title: '', categoryId: 'c8', tags: [], content: '',
    attachments: [{ id: 'z3', disk: 'att_ccc.jpg', name: 'img1.jpg', size: 100 }],
    createdAt: 15, updatedAt: 66,
  },
  {
    /* 同一个文件夹里、标题正文一字不差：老备份留下的复制品 */
    id: 'copy2', title: 'CSS 布局速查', categoryId: 'c1', tags: [],
    content: '<h2>Flex 常用组合</h2><p>display:flex 居中</p><p>min-width:0 解决溢出</p>',
    createdAt: 60, updatedAt: 200,
  },
  {
    /* 同一篇出现在另一个文件夹：那是层级汇总，不动 */
    id: 'copy4', title: 'CSS 布局速查', categoryId: 'c3', tags: [],
    content: '<h2>Flex 常用组合</h2><p>display:flex 居中</p><p>min-width:0 解决溢出</p>',
    createdAt: 62, updatedAt: 210,
  },
  {
    /* 同题不同文件夹、内容有差别：可能真是两份要分开维护的，不动 */
    id: 'copy3', title: '会议纪要模板', categoryId: 'c3', tags: ['工作'],
    content: '<p>本周例会：进度同步、排期确认、下周安排</p>', createdAt: 61, updatedAt: 45,
  },
];
const dStat = SJCats.dedupeNotes(dNotes, 1000);
const keepNote = dNotes.find((n) => n.id === 'keep1');
const dropNote = dNotes.find((n) => n.id === 'drop1');
ok('同标题 + 同分类 + 正文几乎一样的两份合并成一份（留最新那份）',
  dStat.count === 6
  && !!dStat.pairs.find((p) => p.keep === 'keep1' && p.drop === 'drop1'));
ok('被合并的那份软删进回收站，不硬删；并留下 mergedInto 指向保留项',
  Number(dropNote.deletedAt) === 1000 && dropNote.mergedInto === 'keep1');
ok('合并时标签取并集、星标取或、附件跟着过来、创建时间取更早',
  keepNote.tags.join(',') === '前端,CSS,速查' && keepNote.starred === true
  && keepNote.attachments.length === 1 && keepNote.createdAt === 50);
ok('标题只差空格 / 大小写也认作同一篇',
  (dStat.pairs.find((p) => p.keep === 'keep1') || {}).title === 'CSS 布局速查');
ok('同标题但内容不同（相似度低）不合并，避免误删另一篇同题笔记',
  !dNotes.find((n) => n.id === 'other2').deletedAt);
/* 真机现场（2026-11-27 复盘）：那篇「无标题笔记」只在「页面布局」里一份，
   「前端开发」列表里看到的第 3 篇是子分类汇总上来的，本来就同一篇。
   所以判重必须限定同一个分类：跨文件夹的一律不动。 */
ok('同一个文件夹里标题正文一字不差的复制品 → 合并',
  !!dNotes.find((n) => n.id === 'copy2').deletedAt
  && dNotes.find((n) => n.id === 'copy2').mergedInto === 'keep1');
ok('同一篇出现在另一个文件夹（层级汇总看得见）→ 不合并',
  !dNotes.find((n) => n.id === 'copy4').deletedAt);
ok('同题不同文件夹但内容有差别 → 不合并（可能真是两份要分开维护的）',
  !dNotes.find((n) => n.id === 'copy3').deletedAt);
/* 无标题笔记没有名字可认，只能按正文判；同样限定同文件夹。 */
ok('无标题笔记按正文判重：同一文件夹内文字相同才合并成一篇',
  !!dNotes.find((n) => n.id === 'un2').deletedAt
  && dNotes.find((n) => n.id === 'un2').mergedInto === 'un1'
  && !dNotes.find((n) => n.id === 'un1').deletedAt
  && !dNotes.find((n) => n.id === 'un3').deletedAt);
ok('无标题笔记跨文件夹即使文字相同也不合并',
  !dNotes.find((n) => n.id === 'un4').deletedAt);
ok('空稿（无正文无附件）只留最新一份；附件清单不同则不合并、绝不丢图',
  dNotes.filter((n) => n.id === 'bl1' || n.id === 'bl2').filter((n) => n.deletedAt).length === 1
  && !dNotes.find((n) => n.id === 'bl3').deletedAt
  && dNotes.filter((n) => n.id === 'bl3' || n.id === 'bl4').filter((n) => n.deletedAt).length === 1
  && !dNotes.find((n) => n.id === 'bl5').deletedAt);
/* 真机那两篇空稿：同一张图，两台设备各自存了一次 —— id 不同，文件名和大小相同。
   以前拿 id 判身份，就永远认不出是同一份。 */
ok('附件按「文件名 + 大小」认身份：id 不同也能认出是同一张图，合并后不留重复附件',
  !!dNotes.find((n) => n.id === 'bl7').deletedAt
  && dNotes.find((n) => n.id === 'bl7').mergedInto === 'bl6'
  && dNotes.find((n) => n.id === 'bl6').attachments.length === 1);
ok('同一张图放在另一个文件夹 → 不合并（跨文件夹一律不动）',
  !dNotes.find((n) => n.id === 'bl8').deletedAt);
ok('合并是幂等的：再跑一次不会重复处理',
  SJCats.dedupeNotes(dNotes, 2000).count === 0 && Number(dropNote.deletedAt) === 1000);
ok('体检入口也带上了重复笔记合并（一个入口管所有脏数据）',
  /const dd = dedupeNotes\(notes\);/.test(fs.readFileSync(path.join(ROOT, 'cat-core.js'), 'utf8')));
ok('桌面端把合并结果告诉前端，且只提示一次（meta.heal + reported 标记）',
  /const heal = hr && hr\.notesMerged && !hr\.reported/.test(serverSrc)
  && /if \(heal\.notesMerged\) hr\.reported = true;/.test(serverSrc)
  && /已自动合并 \$\{heal\.notesMerged\} 篇重复笔记/.test(js));
ok('服务端启动 / 导入都走同一套体检（去重 + 体检合并在 healCategories 里）',
  /const st = SJCats\.healIntegrity\(db\.categories, db\.notes\)/.test(serverSrc)
  && /changed \+= st\.orphanCats \+ st\.cycleCats \+ st\.orphanNotes \+ st\.orderFixed \+ st\.tagFixed \+ st\.notesMerged/.test(serverSrc));

/* 维护不再只挂在启动上：开机自启的机器可能连跑几周 */
ok('常驻进程每 6 小时跑一次维护（回收站 / 孤儿附件 / 备份裁剪 / 当日备份）',
  /const MAINT_MS = 6 \* 3600 \* 1000/.test(serverSrc)
  && /setInterval\(runMaintenance, MAINT_MS\)\.unref\(\)/.test(serverSrc)
  && /try \{ cleanOrphanFiles\(\); \} catch \(_\) \{\}/.test(serverSrc)
  && /try \{ autoBackup\(\); \} catch \(_\) \{\}/.test(serverSrc));
ok('有未落盘改动时跳过本轮维护，避免和防抖写盘抢同一份文件',
  /if \(saving \|\| saveTimer\) return;/.test(serverSrc));
ok('备份裁剪覆盖 db.json.bak-* 与每日 auto-*（不只 backup-*）',
  /\^db\\\.json\\\.bak-\[\\w-\]\+\$/.test(serverSrc)
  && /\^auto-\\d\{8\}\\\.json\$/.test(serverSrc));
ok('孤儿附件清扫放过「刚上传、笔记还没保存」的 24 小时窗口',
  /const cut = Date\.now\(\) - 24 \* 3600 \* 1000;/.test(serverSrc)
  && /if \(!st\.isFile\(\) \|\| st\.mtimeMs > cut\) continue;/.test(serverSrc));
ok('新建分类用「同级最大 order + 1」，删一个再建不会撞号',
  /order: siblings\.length \? Math\.max\(\.\.\.siblings\.map\(\(c\) => Number\(c\.order\) \|\| 0\)\) \+ 1 : 0/.test(serverSrc));

/* 标签：所有写入口共用内核的归一规则 */
ok('加标签时先按内核判重，已有同名（大小写 / 空格不同）就直接提示',
  /const dup = tags\.find\(\(t\) => norm\(t\) === norm\(value\)\)/.test(js)
  && /已经有标签「/.test(js));
ok('批量写标签（含合并）也走同一套归一：去空、忽略大小写去重、最多 10 个',
  /const k = window\.SJCats \? window\.SJCats\.normTag\(t\) : t\.toLowerCase\(\)/.test(js)
  && /note\.tags = next\.slice\(0, 10\);/.test(js));

/* 自动同步：桌面只自动「收」，不自动「传」 */
ok('桌面拉取支持静默模式（自动流程不动按钮、不弹 toast）',
  /async function doPull\(opts\)/.test(syncJs) && /const auto = !!\(opts && opts\.auto\)/.test(syncJs)
  && /if \(!auto && btn\) \{ btn\.disabled = true;/.test(syncJs));
ok('自动拉取遇到冲突整轮放弃，绝不静默替用户挑一边',
  /if \(conflicts\.length && auto\) \{\s*throw new Error/.test(syncJs));
ok('打开页面与回到前台时自动拉取，且距上次拉取 10 分钟内不重复拉',
  /const AUTO_PULL_GAP = 10 \* 60 \* 1000/.test(syncJs)
  && /addEventListener\('visibilitychange'/.test(syncJs)
  && /Date\.now\(\) - lastPullAt\(\) < AUTO_PULL_GAP/.test(syncJs));
ok('自动拉取有开关，默认开启（存 localStorage）',
  /localStorage\.getItem\('sj_auto_pull_v1'\) !== '0'/.test(syncJs)
  && /id="syncAuto"/.test(syncJs));
ok('上传收尾自动清理云端无用附件，不用再点按钮',
  /let gcDone = 0;\s*try \{ gcDone = await gcQueued\(true\); \} catch \(_\) \{\}/.test(syncJs));

/* 附件重复下载（2026-12-02）：服务端 /api/cloud-att 的幂等判断发生在文件下载
   之后，所以只靠它挡不住「每次都把云端全量附件重下一遍」。客户端必须先过滤。 */
ok('拉取前先收集本地已有附件 id，只认落过盘的（有 disk）',
  /async function localAttIds\(\)/.test(syncJs)
  && /fetch\('\/api\/state'\)/.test(syncJs)
  && /if \(a && a\.id && a\.disk\) s\.add\(a\.id\)/.test(syncJs));
ok('已存在的附件不进补回队列，单独计入 already',
  /async function restoreAttachments\(notes, haveIds\)/.test(syncJs)
  && /if \(haveIds && haveIds\.has\(a\.id\)\) \{ already\+\+; continue; \}/.test(syncJs));
ok('拉取时先取本地 id 集合，再补附件',
  /const haveIds = await localAttIds\(\);\s*const att = await restoreAttachments\(notes, haveIds\);/.test(syncJs));
ok('附件全已存在时说「无需补回」，不再谎报已补回',
  /att\.already\) msg \+= `，另 \$\{att\.already\} 个已存在`/.test(syncJs)
  && /附件已是最新（\$\{att\.already\} 个无需补回）/.test(syncJs));

/* ---------- 变更日志 / 增量同步（2026-12-03） ----------
   上传只推「本机改过、云端还没有」的；拉取只按索引差异取正文。
   两端都不再整库搬运。 */
console.log('\n增量同步');
const srvJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
ok('发件箱跟笔记同住一份文件（一次原子落盘，不会数据变了日志没变）',
  /journal: normalizeJournal\(parsed\.journal\)/.test(srvJs)
  && /db = seed\(\);\s*db\.journal = emptyJournal\(\);/.test(srvJs)
  && /try \{ syncJournal\(\); \} catch/.test(srvJs)
  && /JSON\.stringify\(db, null, 2\)/.test(srvJs));
ok('发件箱用整数 rev 记账，不用时间戳当游标',
  /rev: \+\+j\.seq/.test(srvJs) && /pushed: 0, seen: sig/.test(srvJs)
  && !/lastPushAt/.test(syncJs));
ok('导出备份不带 journal（不属于用户数据）',
  /const \{ journal, \.\.\.rest \} = db;/.test(srvJs)
  && /JSON\.stringify\(\{ exportedAt: new Date\(\)\.toISOString\(\), \.\.\.rest \}/.test(srvJs));
ok('只切展开/收起不算分类改动',
  /function catSig\(c\)[\s\S]{0,320}Number\.isInteger\(c\.color\)/.test(srvJs)
  && !/function catSig\(c\)[\s\S]{0,320}expanded/.test(srvJs));
ok('ack 只认本轮真的推上去的 rev，不吞掉期间的新改动',
  /if \(rev && rev > e\.rev\) continue;/.test(srvJs)
  && /if \(e\.pushed < rev\) \{ e\.pushed = rev; n\+\+; \}/.test(srvJs));
ok('从云端落地的导入只 ack 本次写入的 id（本地未推的不能被一起吞）',
  /function journalAckIds\(noteIds, catIds\)/.test(srvJs)
  && /if \(lww\) \{\s*const touchedCats = cats\.map/.test(srvJs)
  && /journalAckIds\(touchedNotes, touchedCats\)/.test(srvJs));
ok('拉取索引只取 id/时间戳，不拉正文',
  /select\('id,updated_at,deleted_at'\)/.test(syncJs)
  && /\.order\('id'\)\.range\(from, from \+ PAGE - 1\)/.test(syncJs));
ok('拉取按「索引差异」取正文，不再整库 select(\'*\')',
  /if \(Math\.abs\(\(Number\(l\.updatedAt\) \|\| 0\) - ts\) > 1\)/.test(syncJs)
  && /\.select\('\*'\)\.eq\('owner_id', owner\)\.in\('id', changed\.slice/.test(syncJs));
ok('本地刚彻底删、还没推上去的笔记不会被拉回来',
  /const pendingDel = new Set\(\(localIdx\.pendingDel \|\| \[\]\)\.map\(String\)\)/.test(syncJs)
  && /if \(pendingDel\.has\(id\)\) continue;/.test(syncJs));
ok('上传只取发件箱里的待推条目',
  /fetch\('\/api\/journal\?full=1'\)/.test(syncJs)
  && /for \(const entry of pendNotes\)/.test(syncJs)
  /* 整库导出只在「云端一条都没有」的兜底分支里出现，主路径不碰它 */
  && (syncJs.match(/fetch\('\/api\/export'\)/g) || []).length === 1
  && /云端一条都没有[\s\S]{0,900}fetch\('\/api\/export'\)/.test(syncJs));
ok('冲突预检只查这次要推的 id，不再全量 select',
  /\.select\('\*'\)\.eq\('owner_id', owner\)\.in\('id', ids\.slice\(i, i \+ 100\)\)/.test(syncJs));
ok('彻底删除会把云端行也删掉（否则另一端会把它拉回来复活）',
  /\.delete\(\)\.eq\('owner_id', owner\)\.in\('id', delIds\.slice/.test(syncJs)
  && /\.delete\(\)\.eq\('owner_id', owner\)\.in\('id', delCats\.slice/.test(syncJs));
ok('附件命中缓存不再算「新上传」',
  /if \(known\) attReused\+\+; else attOk\+\+;/.test(syncJs));
ok('编辑态 ✅：先等本地落盘，再静默推这一篇',
  /savedId = await saveNow\(\);[\s\S]{0,220}window\.SJSync\.pushOne\(savedId\)/.test(js)
  && /saveNow\(\) \{ return typeof saveNow === 'function' \? saveNow\(\) : Promise\.resolve\(\); \}/.test(js));
/* 新建草稿保存前 id 是 __sj_draft__，落库后才有真实 id。
   保存前抓 id 会让 pushOne 的 only 过滤掉整篇，别的设备永远看不到。 */
ok('saveNow 返回真实落库 id，✅ 用返回值推（新建笔记不漏推）',
  /return await settleDraft\(false\);/.test(js)
  && /if \(!note\) return null;[\s\S]{0,80}if \(!state\.dirty\) return note\.id;/.test(js)
  && /renderList\(\);[\s\S]{0,60}return note\.id;/.test(js)
  /* 保存失败只在仍是当前笔记时标脏，切走了就把那篇的草稿写住 —— 否则「未保存」
     会被按到新笔记头上，失败那篇的改动再没有落盘机会。 */
  && /catch \(e\) \{[\s\S]{0,260}if \(state\.selNote === savingId\) \{[\s\S]{0,120}writeEditDraft\(note\);/.test(js)
  && !/const saveId = cur \? cur\.id : null;/.test(js));
ok('自动推送不弹冲突窗，云端更新过的那篇跳过留给手动同步',
  /if \(ct > \(localTs\.get\(id\) \|\| 0\) \+ 1000\) skipIds\.add\(id\);/.test(syncJs)
  && /if \(silent\) \{[\s\S]{0,400}skipIds\.add\(id\)/.test(syncJs));
ok('开机那次自动拉取不受 10 分钟间隔限制',
  /async function runAutoPull\(force\)/.test(syncJs)
  && /if \(!force && Date\.now\(\) - lastPullAt\(\) < AUTO_PULL_GAP\) return;/.test(syncJs)
  && /setTimeout\(\(\) => runAutoPull\(true\), 2500\)/.test(syncJs));

/* 2026-12-11：隔夜冷启动续期被服务端拒绝后，SDK 静默清凭据，面板直接退登录表单，
   事后什么都查不到。续期现场入环形日志；凭据已被清就别再空转重试 2 次。 */
ok('续期失败留现场：环形日志记结论（rejected / unconfirmed），凭据没了立即停',
  /const DIAG_KEY = 'sj_refresh_log'/.test(syncJs)
  && /while \(arr\.length > 10\) arr\.shift\(\);/.test(syncJs)
  && /verdict: store \? 'unconfirmed' : 'rejected'/.test(syncJs)
  && /if \(!hasStoredSession\(\)\) break;/.test(syncJs)
  && /const before = hasStoredSession\(\);\s*if \(!before\) return null;/.test(syncJs));
ok('打开同步面板会自动补一次重连（30 秒节流，避免密集重放旧令牌）',
  /if \(!session && hasStoredSession\(\) && Date\.now\(\) - autoResumeAt > 30000\)/.test(syncJs)
  && /autoResumeAt = Date\.now\(\);\s*retryResume\(true\);/.test(syncJs));
ok('常开机保活：每 30 分钟碰一次会话，快到期由 SDK 自己续',
  /setInterval\(\(\) => \{ if \(session && session\.user\) cloud\.auth\.getSession\(\); \}, 30 \* 60 \* 1000\)/.test(syncJs));

/* 10 分钟门槛只看上次拉取：上传不能再刷新它，否则点 ✅ 推一篇后
   10 分钟内切回前台的自动拉取会被挡掉，别的设备改的笔记看不到。
   手机端 mobilesync.js 早就把 sj_last_pull 与 sj_last_sync 分开了。 */
ok('自动拉取门槛只看 sj_last_pull，上传不写它',
  /const LS_LAST_PULL = 'sj_last_pull'/.test(syncJs)
  && /function lastPullAt\(\) \{ return Number\(localStorage\.getItem\(LS_LAST_PULL\) \|\| 0\); \}/.test(syncJs)
  && /Date\.now\(\) - lastPullAt\(\) < AUTO_PULL_GAP/.test(syncJs)
  /* 拉取的两个成功出口（无改动 / 有改动）都要记，漏一个就会反复自动拉 */
  && (syncJs.match(/localStorage\.setItem\(LS_LAST_PULL, String\(Date\.now\(\)\)\)/g) || []).length === 2
  /* 上传成功那处只写 sj_last_sync，不碰 lastPullAt */
  && /localStorage\.setItem\('sj_last_sync', String\(Date\.now\(\)\)\);\s*const gcNote/.test(syncJs));


/* ---------- 接口契约：约定必须能被机器执行，不能只活在注释里 ---------- */
console.log('\n接口契约');
const contract = require(path.join(ROOT, 'api-contract.js'));
ok('契约覆盖共享端点，PATCH notes 的字段白名单逐项列出',
  contract.ENDPOINTS.length >= 20
  && contract.unknownFields('PATCH', '/api/notes/abc', { title: '', oops: 1 })[0] === 'oops'
  && contract.unknownFields('PATCH', '/api/notes/abc',
    { categoryId: null, title: '', content: '', format: 'rich', starred: false, tags: [] }).length === 0);
ok(':id 只吃一段，不会把 /api/notes/a/versions 错配成 /api/notes/:id',
  contract.find('GET', '/api/notes/a/versions').p === '/api/notes/:id/versions'
  && contract.find('GET', '/api/notes/a').p === '/api/notes/:id');
ok('整包导入不设字段白名单（备份格式本来就是自由的）',
  contract.unknownFields('POST', '/api/import', { anything: 1 }).length === 0);
ok('桌面 server.js 用契约校验请求体，未知字段回 400 而不是 500',
  /require\('\.\/public\/api-contract\.js'\)/.test(serverSrc)
  && /SJContract\.unknownFields\(req\.method/.test(serverSrc)
  && /e\.status \|\| 500/.test(serverSrc));
ok('契约两端逐字相同，入口页在 app.js 之前加载它',
  fs.readFileSync(path.join(ROOT, 'api-contract.js'), 'utf8')
    === fs.readFileSync(path.join(ROOT, '..', '..', '拾笺云端', 'api-contract.js'), 'utf8')
  && html.indexOf('/api-contract.js') > 0 && html.indexOf('/api-contract.js') < html.indexOf('/app.js'));
ok('图片与 Markdown 渲染已按功能拆到 app-media.js，主文件只注入依赖取回函数',
  /const media = window\.SJAppMedia\(\{ \$, \$\$, I, toast, onRichInput, exec \}\)/.test(js)
  && !/function renderMarkdown\(/.test(js) && /function renderMarkdown\(/.test(mediaJs)
  && /window\.SJAppMedia = function \(ctx\)/.test(mediaJs));
ok('媒体模块在 app.js 之前加载，且离线预缓存里有它',
  html.indexOf('/app-media.js') > 0 && html.indexOf('/app-media.js') < html.indexOf('/app.js')
  && fs.readFileSync(path.join(ROOT, '..', '..', '拾笺云端', 'sw.js'), 'utf8').indexOf("'/app-media.js'") > 0);
const diffSrc = fs.readFileSync(path.join(ROOT, '..', '..', 'scripts', 'contract-diff.js'), 'utf8');
ok('差分脚本真起桌面服务 + vm 跑云端 local.js，且每一步都要求在契约表里',
  /cp\.spawn\(process\.execPath, \['server\.js'\]/.test(diffSrc)
  && /vm\.runInContext\(fs\.readFileSync\(path\.join\(CLOUD, 'local\.js'\)/.test(diffSrc)
  && /if \(!CONTRACT\.find\(method, p\)\)/.test(diffSrc)
  && /makeShape\(/.test(diffSrc));

/* 2026-11-28：最近删除直达回收站；「翻旧笔记 / 整库 Markdown 包」按用户确认移除。 */
ok('手机「最近删除」直达回收站，不再借工具按钮中转',
  /if \(a === 'trash' && window\.SJPlusTrash\) window\.SJPlusTrash\(\)/
    .test(fs.readFileSync(path.join(ROOT, '..', '..', '拾笺云端', 'app.js'), 'utf8'))
  && !/const b = \$('#sjPlusToolsBtn'); if \(b\) b\.click\(\)/
    .test(fs.readFileSync(path.join(ROOT, '..', '..', '拾笺云端', 'app.js'), 'utf8')));
ok('工具按钮自身就是回收站，不再弹「更多工具」三项菜单',
  /btn\.onclick = openTrash;/.test(sjplusJs)
  && !/function openMenu\(/.test(sjplusJs)
  && !/更多工具/.test(sjplusJs.replace(/2026-11-28[\s\S]*?\*\//, '').replace(/\/\*[\s\S]*?\*\//g, '')));
ok('翻旧笔记与整库 Markdown 导出的代码与样式已彻底移除',
  !/function openReview\(|function exportMd\(|function zipStore\(|function crc32\(|function noteMd\(|function htmlToMd\(/.test(sjplusJs)
  && !/sjplus-menu|sjplus-review|sjplus-rew/.test(read('sjplus.css').replace(/\/\*[\s\S]*?\*\//g, ''))
  && !/翻一条旧笔记|导出 Markdown 包/.test(sjplusJs.replace(/\/\*[\s\S]*?\*\//g, '')));
ok('两端 sjplus 逐字相同（真源在 public，手工同步）',
  sjplusJs === fs.readFileSync(path.join(ROOT, '..', '..', '拾笺云端', 'sjplus.js'), 'utf8'));

/* 2026-11-28：永久删除改走应用内确认弹层。原生 confirm 在手机上把域名当标题，
   字号、按钮都跟拾笺自己的弹层不搭；确认层必须压在回收站弹层之上。 */
const modalZ = Number((/\.modal-root \{[^}]*?z-index:\s*(\d+)/.exec(css) || [])[1] || 0);
const plusZ = Number((/\.sjplus-mask \{[^}]*?z-index:\s*(\d+)/.exec(read('sjplus.css')) || [])[1] || 0);
ok('回收站永久删除走应用内确认弹层，不再用浏览器原生 confirm',
  /window\.SJConfirm = openConfirm;/.test(js)
  && !/window\.confirm\(/.test(sjplusJs)
  && /window\.SJConfirm\(\{/.test(sjplusJs)
  && /title: isEmpty \? '清空回收站' : '彻底删除笔记'/.test(sjplusJs)
  && /confirmText: '永久删除'/.test(sjplusJs)
  && /danger: true/.test(sjplusJs)
  && modalZ > plusZ);

/* 2026-11-28 实跑抓到的拆分遗留：imgSizer 留在 app-media.js 作用域，
   app.js 的点击监听却直接引用它 —— 每次点击都抛 ReferenceError。 */
ok('媒体模块的模块内状态不泄漏到 app.js：点空白收起尺寸条走导出函数',
  /media\.hideImgSizerOnOutside\(e\)/.test(js)
  && !/if \(!imgSizer \|\| imgSizer\.classList/.test(js)
  && /function hideImgSizerOnOutside\(e\)/.test(mediaJs)
  && /hideImgSizerOnOutside,/.test(mediaJs));

/* 同一类拆分遗留的桌面侧防线：媒体块不碰 app.js 私有作用域的 NARROW，
   正文的图片尺寸监听只绑一次。 */
ok('桌面媒体块不引用 app.js 私有 NARROW，正文图片尺寸只绑一次',
  !/\bNARROW\s*\(/.test(mediaJs)
  && (js.match(/bindImgResize\(\$\('#richPane'\), 'rich'\)/g) || []).length === 1);

/* 同名不同实现函数登记制（2026-11-29）：
   双端是分层设计，同名函数允许不同实现，但必须登记在 function-registry.json。
   清单与实际不一致 → 红：新增同名不同实现忘了登记，或登记项已收编/改名。 */
const REG_PATH = path.join(__dirname, '..', '..', 'function-registry.json');
ok('同名不同实现函数登记表存在', fs.existsSync(REG_PATH));
if (fs.existsSync(REG_PATH)) {
  const reg = JSON.parse(fs.readFileSync(REG_PATH, 'utf8'));
  const grabFns = (src) => {
    const out = new Map();
    const re = /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index;
      let i = re.lastIndex, dep = 1;
      while (i < src.length && dep) {
        if (src[i] === '{') dep++;
        else if (src[i] === '}') dep--;
        i++;
      }
      out.set(m[1], src.slice(start, i));
    }
    return out;
  };
  const cloudJs = fs.readFileSync(path.join(CLOUD_DIR, 'app.js'), 'utf8');
  // 桌面 checkout 是 CRLF、云端是 LF，函数体逐字符比对前必须归一，
  // 否则所有同名函数都被当成「不同实现」，登记表断言恒红。
  const dFns = grabFns(js.replace(/\r\n/g, '\n')), cFns = grabFns(cloudJs.replace(/\r\n/g, '\n'));
  const realDiff = [...dFns.keys()].filter((n) => cFns.has(n) && dFns.get(n) !== cFns.get(n)).sort();
  const listed = reg.functions.map((f) => f.name).sort();
  ok('登记表与实际同名不同实现函数一致（无遗漏、无幽灵项）',
    reg.count === listed.length && JSON.stringify(realDiff) === JSON.stringify(listed));
  ok('登记表每项分类合法且两端确实都有该函数',
    reg.functions.every((f) => ['screen', 'platform', 'state', 'ui'].includes(f.cause)
      && dFns.has(f.name) && cFns.has(f.name)));
}

/* 分类颜色 → 卡片背景（2026-11-29） */
ok('分类淡色映射收在内核：显式色 / 回退色 / 未分类口径正确',
  SJCats.CAT_PALETTE.length === 8
  && SJCats.catColorIndex([{ id: 'a', name: '甲', order: 0, color: 5 }], 'a') === 5
  && SJCats.catColorIndex([{ id: 'a', name: '甲', order: 0 }], 'a') === 2
  && SJCats.catTintIndex([{ id: 'a', name: '甲', order: 0 }], { categoryId: '不存在' }) === null
  && SJCats.catTintIndex([], { categoryId: null }) === null);
ok('桌面三处卡片都注入分类淡色，未分类不注入',
  (js.match(/catTintIndex/g) || []).length === 3
  && /card\.style\.setProperty\('--card-tint', `var\(--ct\$\{tint\}\)`\)/.test(js)
  && (js.match(/const tintStyle = tint === null \? '' : ` style="--card-tint: var\(--ct\$\{tint\}\)"`/g) || []).length === 2);
ok('两端 CSS 有浅/深淡色，卡片背景走变量、选中与打开态不被压掉',
  (css.match(/--ct[0-7]: #[0-9a-f]{6};/g) || []).length === 16   // 浅 8 + 深 8
  && /html\[data-theme="dark"\] \{[\s\S]{0,400}--ct0: #[0-9a-f]{6};/.test(css)
  && /\.note-card \{[\s\S]{0,300}background: var\(--card-tint, var\(--surface\)\);/.test(css)
  && /\.note-card\.active \{[\s\S]{0,120}background: var\(--accent-soft\);/.test(css)
  && /\.home-card \{[\s\S]{0,300}background: var\(--card-tint, var\(--surface\)\);/.test(css)
  && /\.recent-item \{[\s\S]{0,300}background: var\(--card-tint, transparent\);/.test(css));
ok('桌面列表卡与网格卡正文只显示一行',
  /\.note-card-snippet \{[\s\S]{0,200}-webkit-line-clamp: 1;/.test(css)
  && /\.home-card-snippet \{[\s\S]{0,200}-webkit-line-clamp: 1;/.test(css)
  && !/-webkit-line-clamp: [23];/.test(css));
ok('悬停提示统一走 data-tip，不再用原生 title',
  !/\stitle="/.test(html)
  && !/\stitle="/.test(js.replace(/<select[^>]*>/g, ''))
  && (js.match(/data-tip=/g) || []).length >= 12);
/* 宽屏（≥1440）：面板与阅读列各放宽一档；<1440 完全不受影响。
   列宽用「百分比 + 上下限」，收起态的特异性必须压过 981 那档的 860/980。
   配套守卫：navLoad 不再无条件写内联默认宽度，否则 CSS 断点被内联样式盖死。 */
ok('宽屏断点放宽面板与阅读列，且不再被内联默认宽度盖住',
  /@media \(min-width: 1440px\) \{[\s\S]{0,400}--sidebar-w: 368px; --list-w: 344px;/.test(css)
  && /@media \(min-width: 1440px\) \{[\s\S]{0,900}body\.sj-note-read \.rich-pane,[\s\S]{0,120}max-width: clamp\(860px, 68%, 1120px\);/.test(css)
  && /body\.sj-note-edit \{ --doc-col: clamp\(940px, 68%, 1180px\); \}/.test(css)
  && /body\.nav-sb-collapse\.sj-note-read \.rich-pane,[\s\S]{0,120}max-width: clamp\(860px, 68%, 1120px\);/.test(css)
  && /if \(sbW\) app\.style\.setProperty\('--sidebar-w', sbW \+ 'px'\);/.test(js)
  && !/parseInt\(localStorage\.getItem\(W_SB_K\)\) \|\| 320/.test(js));

/* 宽屏下正文列靠左（不再左右等分）：1920 时编辑区 1552、列 1055，居中会让
   左右各留 248，正文悬在正中。左留白 clamp(104, 6.5vw, 168)。
   编辑态的标题行 / meta / 标签 / 工具条与正文共用一条左边线，必须同步左移，
   否则会出现「标题居中、正文靠左」的错位。 */
ok('宽屏正文列左靠交界，编辑态各行同步左移',
  /@media \(min-width: 1440px\) \{[\s\S]{0,1400}body\.sj-note-read \.sj-read-hero \{[\s\S]{0,200}margin-left: clamp\(104px, 6\.5vw, 168px\);/.test(css)
  && /body\.sj-note-edit \.rich-pane,[\s\S]{0,300}\.toolbar \{[\s\S]{0,200}margin-left: clamp\(104px, 6\.5vw, 168px\);/.test(css));

/* 阅读态只读（2026-12-01 用户要求）：附件卡片上的插入/下载/删除、面板的
   「添加附件」全部收掉；大图的「下载原图」按用户补充要求保留（只存图不改数据）。
   函数层再守一道，防止残留 DOM 或快捷键绕过界面把内容写进去。 */
/* 2026-12-05 用户要求：阅读态把「下载」放回来。下载只是把已有文件交给浏览器
   存盘，不改笔记数据；2026-12-01 连同插入/删除一起收掉属于划宽了。
   现在只藏插入/删除/添加附件，且不整条隐藏 .att-acts（否则下载跟着没）。 */
ok('阅读态只收写操作：插入/删除/添加附件收掉，下载与大图「下载原图」保留',
  /body\.sj-note-read \.att-act\[data-act="insert"\],[\s\S]{0,160}\.att-act\[data-act="del"\],[\s\S]{0,90}#attachAddBtn \{ display: none; \}/.test(css)
  && !/body\.sj-note-read \.att-acts \{ display: none/.test(css)
  && /<a class="att-act" data-act="dl"/.test(js)
  && !/body\.sj-note-read[^{}]*\.att-lightbox-dl[^{}]*\{[^}]*display: none/.test(css)
  && /function insertAttachment\(a\) \{[\s\S]{0,240}if \(!document\.body\.classList\.contains\('sj-note-edit'\)\) return;/.test(js)
  && /async function deleteAttachment\(a\) \{[\s\S]{0,240}if \(!document\.body\.classList\.contains\('sj-note-edit'\)\) return;/.test(js)
  && /addEventListener\('paste', async \(e\) => \{[\s\S]{0,260}if \(!document\.body\.classList\.contains\('sj-note-edit'\)\) return;/.test(js));

/* 粘贴白名单清洗（2026-12-05）：Word/网页复制的内容带颜色字体字号，
   原样入库就成了蓝字绿标题且难清回默认。粘贴必须走 sjPasteSanitize
   白名单（保留结构语义、剥内联样式），旧的 FORBID_TAGS 放行式清洗作废。 */
ok('粘贴走白名单清洗（保留结构、剥颜色字体字号）',
  /function sjPasteSanitize\(html\) \{[\s\S]{0,400}ALLOWED_TAGS:/.test(js)
  && /ALLOWED_URI_REGEXP: [^\n]*https\?/.test(js)
  && !/FORBID_TAGS: \['style', 'script', 'meta', 'link'\]/.test(js));

/* 粘贴分流二版（2026-12-05）：按剪贴板私有标记认来源，不再靠「清洗前后
   是否等价」猜。一版实测三处错判：自家表格/代码块/任务列表被判脏降级成
   纯文本、外部内联样式被判干净放进来、Chrome 的 meta 壳让自家内容也判脏。 */
ok('粘贴分流：自家内容带标记还原结构，外部内容一律纯文本分段',
  /const SJ_CLIP_MARK = '<!--sj-note-frag-->';/.test(js)
  && /addEventListener\('copy', onRichClipboard\)/.test(js)
  && /addEventListener\('cut', onRichClipboard\)/.test(js)
  && /clipboardData\.setData\('text\/html', SJ_CLIP_MARK \+ box\.innerHTML\)/.test(js)
  && /if \(html\.indexOf\(SJ_CLIP_MARK\) >= 0\) \{[\s\S]{0,220}insertHTML', false, sjPasteSanitize\(frag\)\)/.test(js)
  && /function insertPlainBlocks\(text\)/.test(js)
  && !/sjNormRichHtml/.test(js));

/* 白名单必须放行本软件自己产出的结构：表格类名、代码高亮类名、任务勾选框。
   一版正是漏了 class 与 input，导致「符合本软件标准的内容」反而被判脏。 */
ok('粘贴白名单放行 class 与任务勾选框（自家结构不被判脏）',
  /ALLOWED_ATTR: \[[^\]]*'class'[^\]]*\]/.test(js)
  && /ALLOWED_TAGS: \[[^\]]*'input'/.test(js)
  && /'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'/.test(js));

/* 装饰物不入库：代码块「复制」按钮与 data-img-idx 只属于界面。
   序列化统一走 serializeRich（克隆后剔除），载入 normalizeRich 时也剔一遍，
   历史脏数据在下一次保存时自愈。 */
ok('序列化剔除装饰物（复制按钮 / data-img-idx），载入自愈',
  /function stripRichDecor\(root\) \{[\s\S]{0,260}copy-code[\s\S]{0,160}data-img-idx/.test(js)
  && /function serializeRich\(rootEl\) \{[\s\S]{0,520}stripRichDecor\(box\)\.innerHTML/.test(js)
  && /box\.innerHTML = html;[\s\S]{0,260}stripRichDecor\(box\);/.test(js)
  && /const html = serializeRich\(\);/.test(js));

/* 收起态左留白单独一档（2026-12-01 用户：展开态合适、收起态太小，两者不必一致）：
   收起后编辑区从窗口左缘起算，沿用展开态的 6.5vw 会贴边，改 12.5vw 起。 */
ok('宽屏收起态左留白单独放大，不沿用展开态的 6.5vw',
  /body\.nav-sb-collapse\.sj-note-read \.rich-pane,[\s\S]{0,900}margin-left: clamp\(180px, 12\.5vw, 300px\);/.test(css)
  && !/body\.nav-sb-collapse[\s\S]{0,120}margin-left: clamp\(104px, 6\.5vw, 168px\);/.test(css));

/* 收起态编辑区左右对称、宽度有度（2026-12-01 用户先要对称、再说太宽）：
   上限 = min(容器 - 两侧保底留白, 1180)，超出的宽度左右平分。
   必须是 max-width —— .rich-pane 是 flex 子项，写 width 会被拉伸盖掉。 */
ok('宽屏收起态编辑区左右对称且宽度封顶 1180',
  /body\.sj-note-edit\.nav-sb-collapse \.rich-pane \{[\s\S]{0,200}max-width: min\(calc\(100% - 2 \* clamp\(180px, 12\.5vw, 300px\)\), 1180px\);[\s\S]{0,120}margin-left: auto;/.test(css)
  && !/body\.sj-note-edit\.nav-sb-collapse \.rich-pane \{[^}]*[;{]\s*width: min\(/.test(css)
  && /body\.sj-note-edit\.nav-sb-collapse \.toolbar \{[\s\S]{0,120}width: 100%;[\s\S]{0,120}max-width: min\(/.test(css));

/* 编辑态纸面（2026-12-01 用户选 B）：编辑区压成 --bg 画布，正文列是 --surface 的纸，
   圆角 + 极浅投影、不画线；列边界靠底色差体现。只在 ≥981，阅读态不动。 */
ok('编辑态纸面：编辑区压成画布色，正文列为 surface 纸且不再画线',
  /@media \(min-width: 981px\) \{\s*body\.sj-note-edit \.editor-pane \{ background: var\(--bg\); \}[\s\S]{0,240}body\.sj-note-edit \.rich-pane \{\s*background: var\(--surface\);\s*border-radius: var\(--r-md\);\s*box-shadow: var\(--shadow-sm\);/.test(css)
  && !/body\.sj-note-edit \.rich-pane \{[^}]*border-(left|right):/.test(css)
  && !/body\.sj-note-read[^{}]*\.editor-pane[^{}]*\{[^}]*background: var\(--bg\)/.test(css));

/* 短正文滚到底，顶栏标题必须走到实色（2026-12-01 用户：正文不够长时标题停在灰色）。
   过渡窗口按「已走 + 还能滚」收紧，滚到底剩下 0 → 分母等于已走距离 → p 正好 1；
   长正文还能滚很远，窗口仍是 heroH，行为不变。 */
ok('短正文滚到底时顶栏标题走到实色（窗口按剩余可滚收紧）',
  /const prog = headBottom - hero\.bottom;[\s\S]{0,400}Math\.min\(win, Math\.max\(1, prog \+ remain\)\)/.test(js)
  && !/const p = Math\.min\(1, Math\.max\(0, \(headBottom - hero\.bottom\) \/ Math\.max\(40, heroH\)\)\);/.test(js));

/* 第二道缺口：正文太短时 gap 降不到 4，prog 恒 <= 0，上面的收紧窗口不生效，
   顶栏一直空白 —— 需「最后一段滚动收尾」兜底。 */
ok('正文太短、gap 降不到 4 时，滚到底标题也要走满（收尾兜底）',
  /const maxS = box \? \(box\.scrollHeight - box\.clientHeight\) : 0;[\s\S]{0,600}const TAIL = Math\.min\(56, maxS\);[\s\S]{0,200}p = Math\.max\(p, 1 - remain \/ TAIL\)/.test(js));


/* ---------------- 静态资源与数据目录的定位方式 ----------------
   server.js 用 __dirname 定位 public。cwd 在从快捷方式启动时可能是任意目录，
   用 cwd 会 404；数据目录允许环境变量覆盖，测试和临时库靠它隔离。
   复用文件上方已读好的 serverSrc，不重复声明。 */
ok('静态目录基于 __dirname，不依赖启动时的工作目录',
  /const ROOT = __dirname;/.test(serverSrc) && /const PUBLIC_DIR = path\.join\(ROOT, 'public'\)/.test(serverSrc));
ok('数据目录可被 SHIJIAN_DATA_DIR 覆盖',
  /const DATA_DIR = process\.env\.SHIJIAN_DATA_DIR \|\|/.test(serverSrc));


/* ---------------- 停止服务必须先把防抖窗口里的改动落盘 ----------------
   背景：scheduleSave 有 120ms 防抖，而 Windows 的 Stop-Process -Force 是
   TerminateProcess —— 进程被直接摘掉，SIGTERM / beforeExit 都不会触发。
   所以「点完最后一个 ✅ 立刻关窗口」会丢掉最后 120ms 的改动。
   唯一的解是让服务自己收到 HTTP 请求后先 persistNow 再退。
   下面的断言就是防止以后有人把它「简化」掉。 */
(function testGracefulShutdown() {
  ok('停止服务：有 /api/shutdown 路由且要求本机来源',
    /pathname === '\/api\/shutdown'/.test(serverSrc) &&
    /function shutdownService[\s\S]{0,200}isLocalRequest/.test(serverSrc));
  ok('停止服务：先 persistNow 落盘再退出',
    /function shutdownService[\s\S]{0,400}persistNow[\s\S]{0,400}process\.exit/.test(serverSrc));
  ok('停止服务：不再残留 Electron 分支（打包已下线）',
    !/process\.versions\.electron/.test(serverSrc));

  let stopPs1 = '';
  try { stopPs1 = fs.readFileSync(path.join(__dirname, '..', '停止.ps1'), 'utf8'); } catch (_) {}
  ok('停止脚本：先请求 /api/shutdown，再兜底强杀',
    /api\/shutdown/.test(stopPs1) && /Stop-Process -Id/.test(stopPs1) &&
    stopPs1.indexOf('api/shutdown') < stopPs1.indexOf('Stop-Process -Id'));
})();

/* 图标：maskable 必须用满版不透明的那一套 ----------------
   曾经 manifest 把透明的 icon-192/512 同时声明成 any 和 maskable，
   Android 会先按 maskable 裁形再补底，透明图容易被裁出白边或糊掉。
   现在 any 与 maskable 分开成两组文件，这条钉住别再合并回去。 */
(function testManifestIcons() {
  const pub = path.join(__dirname, '..', 'public');
  let mf = null;
  try { mf = JSON.parse(fs.readFileSync(path.join(pub, 'manifest.webmanifest'), 'utf8')); } catch (_) {}
  ok('manifest：能解析且声明了 any / maskable 两组图标',
    !!mf && Array.isArray(mf.icons) && mf.icons.length >= 4 &&
    mf.icons.some((i) => i.purpose === 'any') && mf.icons.some((i) => i.purpose === 'maskable'));

  const any = (mf?.icons || []).filter((i) => i.purpose === 'any').map((i) => i.src).sort();
  const mask = (mf?.icons || []).filter((i) => i.purpose === 'maskable').map((i) => i.src).sort();
  ok('manifest：maskable 不复用 any 的透明图，且文件真实存在',
    mask.length > 0 && mask.every((s) => /maskable/.test(s)) &&
    !mask.some((s) => any.includes(s)) &&
    [...any, ...mask].every((s) => fs.existsSync(path.join(pub, s.replace(/^\//, '')))));

  /* 品牌区、favicon、apple-touch-icon 全部由同一张 brand-nobg 派生，
     SVG 源文件必须在库里，否则以后没人能重新生成 512 */
  ok('图标：brand.svg 源文件在库，brand-nobg.png 与它同尺寸可重生成',
    fs.existsSync(path.join(pub, 'icons', 'brand.svg')) &&
    fs.statSync(path.join(pub, 'icons', 'brand.svg')).size > 500);
})();

/* —— 编辑系统体检整改（2026-12-05 A/B/C 批）——
   A 批：粘贴分流按标记认来源、装饰物不入库（见上方粘贴段）；
   B 批：撤销统一 + 粒度上界 + 光标还原，块级按键（标题回车 / Tab），
         表格增删行列，笔记内查找替换；
   C 批：待办列表、草稿兜底、保存失败的归属。
   这一组钉的是「按键与栈的行为边界」，别在后续重构里悄悄退化。 */
ok('撤销/重做快捷键收进自建栈（Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y）',
  /e\.key\.toLowerCase\(\) === 'z' \|\| e\.key\.toLowerCase\(\) === 'y'/.test(js)
  && /if \(e\.key\.toLowerCase\(\) === 'y' \|\| e\.shiftKey\) richRedo\(\); else richUndo\(\);/.test(js)
  && /pane === document\.activeElement \|\| pane\.contains\(sel && sel\.anchorNode\)/.test(js));

ok('撤销粒度有上界：打字段累计 40 次强制另起一步',
  /const RICH_HIST_RUN_MAX = 40;/.test(js)
  && /if \(richHistRunChars > RICH_HIST_RUN_MAX\) \{ richHistActive = false; richHistRunChars = 0; \}/.test(js));

ok('撤销/重做还原光标与滚动位置',
  /function caretPath\(root\)/.test(js)
  && /function restoreCaret\(root, info\)/.test(js)
  && /const caret = caretPath\(pane\);[\s\S]{0,600}pane\.scrollTop = scroll;/.test(js));

ok('标题里回车降级成普通段落（不再生出空 h1）',
  /function handleInHeading\(e\)/.test(js)
  && /if \(isEmptyBlock\(el\)\) \{[\s\S]{0,160}el\.replaceWith\(p\);/.test(js)
  && /if \(handleInHeading\(e\)\) return;/.test(js));

ok('Tab 接管：表格跳格（末格补一行）与列表缩进',
  /function handleInTableTab\(e\)/.test(js)
  && /function handleInListTab\(e\)/.test(js)
  && /document\.execCommand\(e\.shiftKey \? 'outdent' : 'indent'\)/.test(js)
  && /if \(i < cells\.length - 1\) \{ placeCaret\(cells\[i \+ 1\]\); return true; \}/.test(js));

ok('表格操作条：增删行列与删表',
  /function tableOp\(op\)/.test(js)
  && /data-t="row-add"/.test(js)
  && /data-t="col-del"/.test(js)
  && /function positionTblBar\(\)/.test(js)
  && /\.tbl-bar \{/.test(css));

ok('笔记内查找替换：Ctrl+F 只在正文里找，可逐个跳与全部替换',
  /function openFind\(\)/.test(js)
  && /function findScan\(keepIdx\)/.test(js)
  && /function findReplaceAll\(\)/.test(js)
  && /if \(mod && e\.key\.toLowerCase\(\) === 'f'\)/.test(js)
  && /\.find-bar \{/.test(css));

ok('桌面端补上待办列表：按钮 + 点方框打勾，状态存 li 的 class',
  /btn\(I\.check, '待办列表', \(\) => toggleTaskList\(/.test(js)
  && /function toggleTaskList\(\)/.test(js)
  && /closest\('#richPane ul\.sj-task > li'\)/.test(js)
  && /ul\.sj-task li::before/.test(css));

ok('草稿兜底：上限 1MB、写入去抖、关页前 flush',
  /const EDIT_DRAFT_MAX = 1024 \* 1024;/.test(js)
  && /function flushEditDraft\(\)/.test(js)
  && /setTimeout\(flushEditDraft, 400\)/.test(js)
  && /flushEditDraft\(\);/.test(js));

/* —— 正文右键菜单（2026-12-05）——
   原生菜单的「撤销」走浏览器 undo，和自建快照栈不是一套；「检查」「网页另存为」
   对笔记场景是噪音。这里钉住接管规则：编辑/阅读两套项、图片与附件专属菜单、
   Shift+右键放行原生（拼写检查/翻译的逃生口）。 */
ok('正文右键菜单：编辑/阅读两套项，Shift+右键放行原生', 
  /function bodyCtxMenu\(x, y, tgt\)/.test(js)
  && /if \(!edit\) \{[\s\S]{0,900}'复制全文'/.test(js)
  && /'复制为 Markdown'/.test(js)
  && /onClick: \(\) => richUndo\(\)/.test(js)
  && /if \(e\.shiftKey\) return;/.test(js)
  && /\.ctx-menu \{/.test(css));

/* 2026-12-05：首页卡片（.home-card）与侧栏「最近笔记」（.recent-item）当初没进
   右键接管清单，右键弹出的还是浏览器原生菜单（另存为/打印/检查）。目标判定收进
   ctxTargetOf 后在这里钉住：各类卡片与树节点都命中、文件夹卡走分类菜单、
   contextmenu 本身不再自己 closest、Shift+右键 继续放行原生。 */
ok('卡片右键：首页卡/最近笔记/列表卡/树节点统一归 ctxTargetOf',
  /function ctxTargetOf\(el\)/.test(js)
  && /\.note-card\[data-id\], \.home-card\[data-nid\], \.recent-item\[data-nid\], \.tree-note\[data-nid\]/.test(js)
  && /\.home-card\[data-cid\], \.tree-row\[data-id\]/.test(js)
  && /function catMenu\(x, y, cat\)/.test(js)
  && /document\.addEventListener\('contextmenu', \(e\) => \{\s*if \(e\.shiftKey\) return;[\s\S]{0,120}?ctxTargetOf\(e\.target\)/.test(js)
  && !/document\.addEventListener\('contextmenu', \(e\) => \{[\s\S]{0,240}?closest\(/.test(js)
  && /if \(tgt\.kind === 'note'\) return noteMenu\(e\.clientX, e\.clientY, tgt\.note\);/.test(js));

/* 2026-12-05：首页「文件夹」标签的数量以前只在「文件夹」视图的分支里写，而默认
   视图是「全部笔记」→ 刷新后标签一直是 HTML 里的裸「文件夹」，点一下才出现数字，
   再刷新又没了。现在两个视图都写一次。同时补「返回上一级」：进子文件夹后侧栏树
   可能已收起或滚走，首页没有向上的出口就只能去树里翻父级。 */
ok('首页文件夹标签常驻数量，进子文件夹后出现返回上一级',
  /tf\.textContent = `文件夹 \$\{folds\.length\}`;/.test(js)
  && js.indexOf('tf.textContent = `文件夹 ${folds.length}`') < js.indexOf("if (homeTab === 'folders') {")
  && /const folds = state\.categories[\s\S]{0,140}?\(curFolder \? scope : null\)/.test(js)
  && /id="homeUpBtn"/.test(html)
  && /upBtn\.classList\.toggle\('hidden', !curFolder\)/.test(js)
  && /upBtn\.dataset\.up = upId;/.test(js)
  && /\$\('#homeUpBtn'\)\.addEventListener\('click'/.test(js)
  && /\.home-up \{/.test(css));
/* 2026-12-05：刷新回首页的根因是 selNote 只在内存、boot 只恢复分类。
   现在 URL #n=<id> 记当前笔记，滚动位置走 sessionStorage。这里钉住四件事：
   写/清 hash、boot 读 hash 的优先级、滚动容器按「谁能滚」取、切笔记前先存滚动。 */
ok('刷新回到原笔记：URL #n= 记当前笔记，滚动位置随刷新恢复',
  /const SJ_NOTE_HASH = '#n=';/.test(js)
  && /const SJ_SCROLL_K = 'sj_scroll_';/.test(js)
  && /function noteIdFromHash\(\)/.test(js)
  && /function writeNoteHash\(id\)/.test(js)
  && /history\.replaceState\(history\.state, ''/.test(js)
  && /function paneScrollEl\(\)/.test(js)
  && /function memoScrollNow\(\)/.test(js)
  && /function restoreScrollFor\(id\)/.test(js)
  && /memoScrollNow\(\);/.test(js)
  && /writeNoteHash\(id\);[\s\S]{0,60}restoreScrollFor\(id\);/.test(js)
  && /writeNoteHash\(''\);/.test(js)
  && /window\.addEventListener\('hashchange'/.test(js)
  && /const wantId = deepId \|\| noteIdFromHash\(\) \|\| state\.selNote \|\| '';/.test(js));


ok('正文右键：图片与附件行有专属菜单，删除只在编辑态', 
  /tgt\.closest\('img'\)/.test(js)
  && /'查看大图'/.test(js)
  && /if \(edit\) \{[\s\S]{0,220}'删除图片'/.test(js)
  && /#attachList \.att/.test(js)
  && /'插入到正文'/.test(js));

ok('格式操作不并入打字撤销步（exec 与清除格式先关合并窗口）', 
  /function exec\(cmd, value\) \{[\s\S]{0,400}richHistActive = false;\s*richHistRunChars = 0;/.test(js)
  && /function clearFormat\(\) \{[\s\S]{0,600}richHistActive = false;/.test(js));


/* 2026-12-05：左侧齿轮点开只有「重启本地服务」一条，名不副实（用户提出）。
   改为「本地服务」：面板补运行版本 / 启动时间 / 数据目录，并让后端自己发现
   「磁盘上的代码比运行中的新」，在底部提示一键重启 —— 不用记得去点图标。 */
ok('侧栏入口是「本地服务」，面板给出运行版本、数据目录与重启',
  /data-tip = '本地服务'|dataset\.tip = '本地服务'/.test(settingsJs)
  && /'<h3>本地服务<\/h3>'/.test(settingsJs)
  && /fetch\('\/api\/service-info/.test(settingsJs)
  && /fetch\('\/api\/open-data-dir'/.test(settingsJs)
  && /重启本地服务/.test(settingsJs)
  && /已在文件管理器中打开数据目录/.test(settingsJs));
ok('后端能判断「代码已更新」，前端底部一键重启',
  /pathname === '\/api\/service-info'/.test(serverJs)
  && /pathname === '\/api\/open-data-dir'/.test(serverJs)
  && /function serviceInfo\(\)/.test(serverJs)
  && /disk !== RUN_BUILD/.test(serverJs)
  && /backendTouchedAt\(\) > CODE_START \+ 250/.test(serverJs)
  && /仅本机可以打开数据目录/.test(serverJs)
  && /class = 'svc-stale'|className = 'svc-stale'/.test(settingsJs)
  && /'代码已更新，重启后生效'/.test(settingsJs)
  && /id="svcStaleGo">立即重启</.test(settingsJs)
  && /setInterval\(checkStale, 60000\)/.test(settingsJs)
  && /\.svc-stale \{/.test(css)
  && /\.settings-info \{/.test(css));
/* ---------- 全文检索：索引必须随数据变化重建 ----------
   老实现里 ready 只置一次，索引建完就永不更新：新建或编辑笔记后，
   新写进去的词搜不到，刷新页面也未必修好。这里跑真实行为，不再只断言源码里
   有没有某个字符串 —— 那条 bug 就是因为只测字符串才活到现在的。 */
console.log('\n全文检索索引');
{
  const fts = require(path.join(ROOT, 'fts.js'));
  const notes = [
    { id: 'n1', title: '苹果', content: '<p>香蕉</p>', tags: [], updatedAt: 1 },
    { id: 'n2', title: '橘子', content: '<p>西瓜</p>', tags: [], updatedAt: 1 },
  ];
  ok('初次搜索不存在的词返回空', fts.rank('葡萄', notes).length === 0);
  notes.push({ id: 'n3', title: '葡萄', content: '<p>紫葡萄</p>', tags: [], updatedAt: 2 });
  ok('新增笔记后立刻能搜到新词', fts.rank('葡萄', notes).join(',') === 'n3');
  notes[0].content = '<p>香蕉 菠萝</p>';
  notes[0].updatedAt = 3;
  ok('编辑笔记后立刻能搜到新词', fts.rank('菠萝', notes).join(',') === 'n1');
  ok('数据未变时仍命中旧词', fts.rank('西瓜', notes).join(',') === 'n2');
  ok('invalidate() 之后重建仍正确', (() => { fts.invalidate(); return fts.rank('西瓜', notes).join(',') === 'n2'; })());
}

console.log('\n附件被内容扫描拦截后的编码重传（2026-12-06）');
{
  /* 背景：附件走存储桶二进制直传，没经过 sjEncField。含 alert( 或 <script 的
     文本附件会被网关 403（实测同尺寸只插零宽空格就通过），表现是「笔记上去了、
     附件没上去」。对策：原样失败 → Base64 重传 → 行里标 enc，下载侧解码。 */
  ok('附件编码前缀与垫片（SJATT1）存在，二进制不经 TextDecoder 以免破坏字节',
    /const ATT_TAG = 'SJATT1';/.test(syncJs)
    && /function attEncodeBytes\(u8\)/.test(syncJs)
    && /merged\[i\] = 0x20 \+ i;/.test(syncJs));
  ok('解码是探测式 + 回编校验：不是编码态返回 null，绝不误解码用户文件',
    /function attDecodeBytes\(u8\)/.test(syncJs)
    && /if \(btoa\(raw\) !== body\) return null;/.test(syncJs)
    && /if \(attEncPad\(u8\) < 0\) return null;/.test(syncJs));
  ok('原样上传失败后自动编码重传一次',
    /if \(await tryOnce\(blob, type\)\) return \{ enc: 0 \};/.test(syncJs)
    && /if \(await tryOnce\(encBlob, 'text\/plain'\)\) return \{ enc: 1 \};/.test(syncJs));
  ok('上传成功且是编码态时，行里标 enc:1 供下载侧识别',
    /if \(enc\) item\.enc = 1;/.test(syncJs));
  ok('下载落盘前探测式解码（老附件与正常附件原样通过）',
    /const blob = await attMaybeDecodeBlob\(got, att\.type \|\| got\.type\);/.test(syncJs));
  ok('附件没传上去的笔记不 ack，否则下轮不再进队列、附件永久缺失',
    /const attBlockIds = new Set\(\);/.test(syncJs)
    && /if \(noteAttFail\) attBlockIds\.add\(n\.id\);/.test(syncJs)
    && /&& !attBlockIds\.has\(x\.id\)\)/.test(syncJs));
}

console.log('\nAcrylic 背板与专用配色（2026-12-06）');
{
  /* 背景：2026-12-06 晚用户改回 Mica（阅读为主的应用，Mica 底亮且中性更省眼）。
     亚克力那一套配色不删，作为 DWM 落到 3 时的休眠分支。 */
  const shellInitJs = read('shell-init.js');
  const mainRs = fs.readFileSync(
    path.join(__dirname, '..', '..', 'shell', 'src-tauri', 'src', 'main.rs'), 'utf8');

  /* 窗口初始尺寸不能写死逻辑像素：本机 150% 缩放下 1088×620 折成物理 1632×930
     占工作区 85%，同一份值到 100% 缩放的大屏只有 56%，显小（办公电脑 2026-12-06）。
     改成「主显示器工作区逻辑尺寸 × 本机实测占比」。 */
  ok('初始窗口尺寸按主显示器工作区比例算（85% × 92.3%），不写死 1088×620',
    /INIT_W_RATIO: f64 = 0\.85/.test(mainRs)
    && /INIT_H_RATIO: f64 = 0\.923/.test(mainRs)
    && /primary_monitor\(\)[\s\S]{0,500}work_area\(\)/.test(mainRs)
    && /\.inner_size\(init_w, init_h\)/.test(mainRs));
  ok('最小尺寸跟着初始值下调，极窄屏不把窗口硬撑到超屏',
    /let \(min_w, min_h\) = \(init_w\.min\(1000\.0\), init_h\.min\(560\.0\)\);/.test(mainRs)
    && /\.min_inner_size\(min_w, min_h\)/.test(mainRs));
  ok('DWM 背板顺序是 Mica 优先 [2, 3]（亚克力只作兜底）',
    /for kind in \[2i32, 3i32\]/.test(mainRs));
  ok('壳把实际背板类型暴露给前端（win_backdrop 已注册进 handler）',
    /fn win_backdrop/.test(mainRs) && /win_backdrop\]/.test(mainRs));
  ok('前端只在 kind === 3 时加 bd-acrylic，Mica 与 Win10 不套这套值（默认不开）',
    /kind === 3/.test(shellInitJs)
    && /classList\.add\('bd-acrylic'\)/.test(shellInitJs));
  ok('Mica 默认值仍是亮底那套（.10/.14/.24）；系统对话框失焦时临时换实色',
    /html\.shell\.frost \{\r?\n[\s\S]*?--frost-chrome: rgba\(255, 255, 255, \.10\)[\s\S]*?--frost-main: rgba\(255, 255, 255, \.14\)[\s\S]*?--frost-card: rgba\(255, 255, 255, \.24\)/.test(css)
    && /html\.shell\.frost\.sj-inactive \{[\s\S]*?--frost-chrome: #eef7fa/.test(css)
    && /classList\.add\('sj-inactive'\)/.test(shellInitJs)
    && /classList\.remove\('sj-inactive'\)/.test(shellInitJs));
  /* Win10 没有 Mica：窗口是不透明白底，套这套 10%~24% 白会白叠白、整屏发白
     （2026-12-06 办公电脑实测：内容区纯 #FFFFFF、卡片只剩描边）。
     所以磨砂段整体挂在 .frost 上，拿不到背板时直接走浏览器版的实色纸面。 */
  ok('磨砂样式全部挂在 html.shell.frost 上，没有漏掉的无门版选择器',
    /html\.shell\.frost \.sidebar,/.test(css)
    && /html\.shell\.frost \.editor-pane \{/.test(css)
    && /html\.shell\.frost, html\.shell\.frost body \{ background: transparent !important; \}/.test(css)
    && !/html\.shell \.sidebar,/.test(css)
    && !/^html\.shell \{/m.test(css));
  ok('壳按 frosted 决定 URL 里的 frost=1/0（建窗前定，前端同步上类不闪）',
    /if frosted \{ 1 \} else \{ 0 \}/.test(mainRs)
    && /shell=1&frost=\{\}/.test(mainRs));
  ok('前端同步加 .frost，且背板返回 0 时把 frost 摘掉退回实色纸面',
    /indexOf\('frost=0'\) < 0/.test(shellInitJs)
    && /classList\.add\('frost'\)/.test(shellInitJs)
    && /el\.classList\.remove\('frost'\)/.test(shellInitJs));
  /* 那圈线是 DWM 在客户区外侧画的一列 1px 边框，不是阴影、也不是我们 CSS。
     实测因果：DEFAULT→灰(179,179,179)、红→纯红(255,0,0)、NONE→消失且内容像素不动。
     Win11 直接用 BORDER_COLOR(34) 关掉；Win10 不认这个属性，那条路仍走 SetWindowRgn。 */
  ok('Win11 用 DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE 关掉窗口那圈 1px 边线',
    /DWMWA_BORDER_COLOR as u32/.test(mainRs)
    && /let no_border = DWMWA_COLOR_NONE;/.test(mainRs));
  ok('关边框色必须排在背板循环之前（循环命中就 return，放后面永远走不到）',
    mainRs.indexOf('DWMWA_BORDER_COLOR as u32') > 0
    && mainRs.indexOf('DWMWA_BORDER_COLOR as u32') < mainRs.indexOf('for kind in [2i32, 3i32]'));
  ok('Win10 用 SetWindowRgn 裁边，区域精确等于客户区（只在 !frosted 分支里）',
    /SetWindowRgn/.test(mainRs)
    && /ClientToScreen/.test(mainRs)
    && /CreateRectRgn\(left, top, left \+ cw, top \+ ch\)/.test(mainRs)
    && /if frosted \{\s*apply_backdrop\(&win\);\s*\} else \{[\s\S]{0,80}clip_win_border\(&win, "create"\);/.test(mainRs));
  /* 不能按 (外框-客户区)/2 四边均分：Win10 无 caption 窗口是 top=0 / left=1 /
     right=1 / bottom=2，均分会把区域起点压到 y=1，底部那行线正好留在区域内
     （办公电脑实测：左右干净了、下方还有边线），顶部还白切 1px 内容。 */
  ok('四边各算各的（ClientToScreen 取客户区真实左上角，不假设对称）',
    !/saturating_sub\(client\.0\) \/ 2/.test(mainRs)
    && /let left = origin\.x - wr\.left;/.test(mainRs)
    && /let top = origin\.y - wr\.top;/.test(mainRs));
  ok('尺寸/位置/DPI/焦点变化都重算（四类事件都在 match 里）',
    /WindowEvent::Resized\(_\)[\s\S]{0,400}clip_system_border\(raw/.test(mainRs)
    && /WindowEvent::Moved\(_\)[\s\S]{0,400}clip_system_border\(raw/.test(mainRs)
    && /WindowEvent::Focused\(true\) \| tauri::WindowEvent::ScaleFactorChanged[\s\S]{0,400}clip_system_border\(raw/.test(mainRs));
  /* 首帧的客户区还是「标准可缩放窗口」的值（Win10 四边各 8px = 合计 16），照它裁
     会把窗口削掉一圈。之前靠"某个时机"兜，几轮都没兜住（办公电脑最新一轮：只有
     右侧一条白、刷新页面无效、拖一下窗口才好 = 区域压根没重算）。 */
  /* 判据必须跟着 DPI 走：100% 下真实非客户区就是 16x8（可缩放窗口的不可见边框），
     写死 6 会把办公电脑那台的真实值也废掉 —— 结果是白边没了、黑线全回来。
     上限取 2×(SM_CXSIZEFRAME+SM_CXPADDEDBORDER)+4：100% → 20，150% → 28。 */
  ok('幻影测量闸的门槛按系统边框宽度算（写死数值会误杀真实值）',
    /let limit = frame \* 2 \+ 4;/.test(mainRs)
    && /SM_CXSIZEFRAME/.test(mainRs)
    && /SM_CXPADDEDBORDER/.test(mainRs)
    && /if \(ncx > limit \|\| ncy > limit\) && !clip_gate_disabled\(\)/.test(mainRs)
    && /LAST_BAD/.test(mainRs)
    && /弃用未稳定客户区/.test(mainRs));
  /* 兜底：万一区域比内容小，露出来的那条缝至少是页面底色而不是纯白。 */
  ok('Win10 把窗口背景设成页面底色 #EEF2F6（缝也不刺眼）',
    /background_color\(tauri::window::Color\(238, 242, 246, 255\)\)/.test(mainRs));
  ok('看门狗自愈：前 20 秒 250ms、之后 2s 轮询，不依赖任何事件时机',
    /std::thread::spawn\(move \|\| \{[\s\S]{0,500}elapsed\(\)\.as_secs\(\) < 20 \{ 250 \} else \{ 2000 \}/
      .test(mainRs)
    && /clip_win_border\(&w, "watchdog"\)/.test(mainRs));
  ok('每次页面加载完也重算（WebView2 首帧呈现 = 样式与 DPI 一定已落地）',
    /on_page_load\(\|_webview, _payload\|/.test(mainRs)
    && /on_page_load[\s\S]{0,700}clip_system_border\(raw, "page-load"\)/.test(mainRs));
  /* 办公电脑那轮"只有右侧一条白、刷新无效、拖一下就好"就是典型的"区域换了但 DWM
     只重画了一部分"—— 拖窗口会触发系统整窗重绘。这里主动做掉。 */
  ok('区域一变就强制整窗连框重画（RedrawWindow + RDW_FRAME/UPDATENOW）',
    /RedrawWindow\([\s\S]{0,200}RDW_FRAME \| RDW_INVALIDATE \| RDW_ALLCHILDREN \| RDW_UPDATENOW/
      .test(mainRs));
  ok('把每次裁边结果写进 bin/shell.log（下轮出问题不必再猜时机）',
    /fn clip_log\(msg: &str\)/.test(mainRs)
    && /join\("shell\.log"\)/.test(mainRs));
  ok('区域没变就不重设（SetWindowRgn 每次都整窗重绘，会闪）',
    /LAST_RGN/.test(mainRs) && /if \*last == Some\(key\) \{\s*return;/.test(mainRs));
  /* 无 frost（Win10 壳内）不能直接沿用浏览器版：那是「侧栏 var(--bg) + 内容区
     var(--surface) 纯白」，在壳里就是"左边浅灰、右边一整片白"；本机 Mica 下三栏
     同色（实测侧栏与列表都 237,247,250、卡片 238,246,250）。这里按本机压平。 */
  ok('壳内无 frost 时三栏统一 --bg、卡片只浮一档白（不再右半边纯白）',
    /html\.shell:not\(\.frost\) \.sidebar,[\s\S]{0,220}html\.shell:not\(\.frost\) \.editor-pane \{ background: var\(--bg\); \}/.test(css)
    && /html\.shell:not\(\.frost\) \.note-card \{ background: #fbfcfd; \}/.test(css)
    && /html\.shell:not\(\.frost\) body \{ background: var\(--bg\); \}/.test(css));
  ok('bd-acrylic 下卡片降到 7% 白 + 一道白边（玻璃片而非白纸）',
    /html\.shell\.bd-acrylic \{[\s\S]*?--frost-card: rgba\(255, 255, 255, \.07\)/.test(css)
    && /html\.shell\.bd-acrylic \.note-card \{[\s\S]*?border: 1px solid rgba\(255, 255, 255, \.58\)/.test(css));
  ok('bd-acrylic 下计数胶囊改半透明白，不再是实色 --surface-2',
    /html\.shell\.bd-acrylic \.tree-count \{[\s\S]*?background: rgba\(255, 255, 255, \.32\)/.test(css));
  ok('bd-acrylic 下次要文字同步加深（底色压暗后原色只剩 1.7:1）',
    /html\.shell\.bd-acrylic \{[\s\S]*?--text-3: #6b7885/.test(css));
}


console.log('\n思维导图笔记（2026-12-16）');
{
  const mmCorePath = path.join(ROOT, 'mindmap-core.js');
  ok('脑图内核与画布组件落在桌面 public/，离线库在 vendor/',
    fs.existsSync(mmCorePath) && fs.existsSync(path.join(ROOT, 'mindmap-ui.js'))
    && fs.existsSync(path.join(ROOT, 'vendor', 'sj-mindmap.js'))
    && fs.existsSync(path.join(ROOT, 'vendor', 'sj-mindmap.css'))
    && fs.statSync(path.join(ROOT, 'vendor', 'sj-mindmap.js')).size > 100000);
  const C = require(mmCorePath);
  let t = C.blankTree('中心主题');
  let content = C.buildContent(t);
  ok('空白脑图正文可被识别为脑图笔记',
    C.isMindmapNote({ content, format: 'rich' })
    && !C.isMindmapNote({ content: '<p>普通笔记</p>', format: 'rich' }));
  ok('正文标记里含纯文本大纲（列表摘要 / 搜索可读）',
    /class="sj-mm-note"/.test(content) && content.indexOf('中心主题') >= 0);
  const parsed = C.parseContent(content);
  ok('正文往返：解析回来的树与写出去的树一致',
    !!parsed && parsed.tree.data.text === '中心主题' && parsed.tree.children.length === 0);
  t = { data: { text: '根' }, children: [
    { data: { text: '甲' }, children: [{ data: { text: '甲一' }, children: [] }] },
    { data: { text: '乙<script>alert(1)</script>' }, children: [] },
  ] };
  content = C.buildContent(t);
  const p2 = C.parseContent(content);
  ok('节点文字转义：<script> 不会以标签形式写回正文',
    content.indexOf('<script>') < 0 && p2 && p2.tree.children[1].data.text.indexOf('<script>') > 0);
  ok('大纲文本按两层缩进，节点文字逐行可读',
    C.outlineText(t).split('\n').length >= 4 && / 甲一/.test(C.outlineText(t)));
  const norm = C.normalizeTree({ data: { text: ' 根 ', uid: 'x', style: { color: 'red' } }, children: [
    { data: { text: '子', uid: 'y' }, children: [] }, { bad: 1 },
  ] });
  ok('normalizeTree 只留文字与 children，剥离 uid/style 视图字段',
    norm.data.uid === undefined && norm.data.text === '根' && norm.children.length === 1
    && norm.children[0].data.uid === undefined && norm.children[0].children.length === 0);
  const md = '# Git 管理\n\n## 基础\n\n- 工作区\n- 暂存区\n\n## 分支\n\n- 合并\n  - rebase\n';
  const fromMd = C.mdToTree(md);
  const round = C.treeToMarkdown(fromMd);
  const again = C.mdToTree(round);
  ok('Markdown 大纲 → 树 → Markdown 往返节点数一致',
    C.countNodes(fromMd) === C.countNodes(again) && C.countNodes(fromMd) >= 7
    && C.titleFromMarkdown(md) === 'Git 管理');
  ok('缩进列表（无标题）也能成为脑图',
    C.mdToTree('- 一\n  - 二\n- 三').children.length === 2);
  ok('非法正文 / 坏 Base64 不被误判为脑图',
    C.parseContent('<div class="sj-mm-note" data-sj-mm="1" data-mm-b64="!!!">x</div>') === null
    && C.parseContent('<p>x</p>') === null);
  ok('页面在 app.js 之前加载脑图内核、之后加载画布组件',
    html.indexOf('/mindmap-core.js') > 0
    && html.indexOf('/mindmap-core.js') < html.indexOf('/app.js')
    && html.indexOf('/mindmap-ui.js') > html.indexOf('/app.js'));
  ok('新建脑图先走内存草稿：未改标题/导图离开即丢弃，改动后才落库',
    /function createMindmapNote[\s\S]{0,2000}id: DRAFT_ID,[\s\S]{0,400}_mmInit: \{ title: '未命名脑图', content: fresh \}/.test(js)
    && !/function createMindmapNote[\s\S]{0,1200}await api\(\x27\/api\/notes\x27/.test(js)
    && /n\._mmInit[\s\S]{0,300}n\._mmInit\.content/.test(js));
  ok('新建脑图未命名时用中心主题自动当标题（默认中心主题不算），手动改标题后不再覆盖',
    /function createMindmapNote[\s\S]{0,2000}_mmAutoTitle: true/.test(js)
    && /function onMindmapChange[\s\S]{0,1600}note\._mmAutoTitle && tree[\s\S]{0,600}tree\.data[\s\S]{0,600}root !== '中心主题'[\s\S]{0,400}note\.title = nextTitle/.test(js)
    && /\$\('#titleInput'\)\.addEventListener\('input'[\s\S]{0,300}note\._mmAutoTitle = false/.test(js)
    && /delete d\._mmAutoTitle/.test(js));
  ok('桌面侧栏有新建脑图入口，导入接受 .xmind',
    /id="newMindBtn"/.test(html)
    && /id="importInput"[^>]*accept="[^"]*\.xmind/.test(html));
  ok('桌面 app.js 接入脑图打开 / 保存 / 草稿恢复 / 导入 / 导出',
    /function isMindmapNote\(/.test(js)
    && /createMindmapNote/.test(js) && /importMindmapFile/.test(js)
    && /SJMindMap\.open\(/.test(js) && /SJMindMap\.flush\(\)/.test(js)
    && /SJMindMap\.reload\(/.test(js) && /exportXMind/.test(js) && /exportMarkdown/.test(js));
  ok('脑图样式：画布铺满编辑区，脑图态隐藏正文与格式工具条',
    /\.mm-pane \{[\s\S]{0,200}display: flex; flex-direction: column;/.test(css)
    && /body\.sj-mm-note #richPane[\s\S]{0,120}display: none/.test(css)
    && /\.mm-bar \{[\s\S]{0,200}overflow-x: auto/.test(css));
  ok('脑图编辑栏与正文列同宽对齐（沿用 .toolbar 的 --doc-col 规则）',
    /\.mm-bar \{[\s\S]{0,160}max-width: var\(--doc-col, 880px\)/.test(css)
    && /body\.sj-note-edit\.nav-sb-collapse \.mm-bar \{[\s\S]{0,160}max-width: min\(calc\(100% - 2 \* clamp\(180px, 12\.5vw, 300px\)\), 1180px\)/.test(css));
  const mmUi = fs.readFileSync(path.join(ROOT, 'mindmap-ui.js'), 'utf8');
  ok('手机导图横屏按钮：桥接优先、退出导图复位、桌面隐藏',
    /id="mmRotateBtn"/.test(mmUi)
    && /function setOrientation\(mode, onFail\)/.test(mmUi)
    && /window\.SJShell\.setOrientation\(mode\)/.test(mmUi)
    && /function restoreOrientation\(\)/.test(mmUi)
    && /function close\(\) \{\n    restoreOrientation\(\);/.test(mmUi)
    && /\.mm-rotate-btn \{[\s\S]{0,200}position: absolute/.test(css)
    && /\.mm-rotate-btn \{ display: none; \}/.test(css));
  ok('导图旋转按钮改用图标、进入默认横屏点一下回竖屏',
    /rotate: '<svg viewBox="0 0 24 24" class="ico"/.test(mmUi)
    && /id="mmRotateBtn" aria-label="切回竖屏" title="切回竖屏" aria-pressed="true">' \+ ICON\.rotate/.test(mmUi)
    && /function enterLandscape\(\)/.test(mmUi)
    && /enterLandscape\(\);/.test(mmUi)
    && /landscape \? '切回竖屏' : '切到横屏'/.test(mmUi)
    && !/rb\.textContent/.test(mmUi)
    && /\.mm-rotate-btn \.ico \{ width: 17px; height: 17px; \}/.test(css)
    && /const barH = bar && !bar\.classList\.contains\('hidden'\) \? bar\.offsetHeight : 0;/.test(mmUi)
    && /rb\.style\.top = \(barH \+ 8\) \+ 'px';/.test(mmUi)
    && /body\.sj-note-edit \.mm-rotate-btn \{ top: 59px; \}/.test(css));
  ok('横屏编辑导图隐藏形态条，转回竖屏恢复',
    /document\.body\.classList\.toggle\('sj-mm-landscape', !!landscape\)/.test(mmUi)
    && /body\.sj-mm-landscape\.sj-mm-note\.sj-note-edit #noteFormBar \{ display: none; \}/.test(css));
  ok('鸿蒙壳已注册 setOrientation 旋转桥接',
    /setOrientation\(mode: string\): void/.test(fs.readFileSync(path.join(ROOT, '..', '..', 'shijian-harmony-shell', 'entry', 'src', 'main', 'ets', 'pages', 'Index.ets'), 'utf8'))
    && /'saveBlob', 'setOrientation'/.test(fs.readFileSync(path.join(ROOT, '..', '..', 'shijian-harmony-shell', 'entry', 'src', 'main', 'ets', 'pages', 'Index.ets'), 'utf8')));
  ok('脑图分支间距可调：滑杆 + 预设 + 本机记忆 + 动态 setThemeConfig',
    /data-mm="gap"/.test(mmUi)
    && /\.mm-gap-pop \{[\s\S]{0,160}position: absolute/.test(css)
    && /sj_mm_gap_v1/.test(mmUi)
    && /setThemeConfig\(/.test(mmUi));
  ok('脑图支持拖拽改节点宽度 / 拖分支间圆点调间距：手柄层与样式齐全',
    /id="mmOverlay"/.test(mmUi) && /id="mmResizeH"/.test(mmUi)
    && /id="mmGapLayer"/.test(mmUi) && /data-gap-grip="1"/.test(mmUi)
    && /function onResizeDown\(/.test(mmUi) && /function onGapDown\(/.test(mmUi)
    && /function onDragMove\(/.test(mmUi) && /function onDragEnd\(/.test(mmUi)
    && /function clearAllGapOverrides\(/.test(mmUi)
    && /\.mm-overlay \{[\s\S]{0,120}pointer-events: none/.test(css)
    && /\.mm-resize-h \{[\s\S]{0,200}cursor: ew-resize/.test(css)
    && /\.mm-gap-h-pill \{[\s\S]{0,320}cursor: ns-resize/.test(css)
    && /\.mm-gap-reset \{/.test(css));
  ok('离线脑图库已带补丁：普通节点自定义宽度 + 布局按节点 gapBefore',
    /getChildGapBefore/.test(fs.readFileSync(path.join(ROOT, 'vendor', 'sj-mindmap.js'), 'utf8'))
    && /gapBefore/.test(fs.readFileSync(path.join(ROOT, 'vendor', 'sj-mindmap.js'), 'utf8'))
    && /customTextWidth/.test(fs.readFileSync(path.join(ROOT, 'vendor', 'sj-mindmap.js'), 'utf8')));
  ok('手动版式字段随笔记保存：normalizeTree 保留并收敛宽度 / 绝对间距',
    (() => {
      const r = C.normalizeTree({ data: { text: '根', uid: 'u', customTextWidth: '9999', gapBefore: -3.6 }, children: [
        { data: { text: '子', customTextWidth: 5, gapBefore: 0 }, children: [] },
        { data: { text: '远', gapBefore: '9999' }, children: [] },
        { data: { text: '脏', customTextWidth: 'x', gapBefore: 'y' }, children: [] },
      ] });
      return r.data.uid === undefined && r.data.customTextWidth === 800 && r.data.gapBefore === 8
        && r.children[0].data.customTextWidth === 40 && r.children[0].data.gapBefore === undefined
        && r.children[1].data.gapBefore === 640
        && r.children[2].data.customTextWidth === undefined && r.children[2].data.gapBefore === undefined;
    })());
  /* 2026-12-16：手动拖拽 = 单独固定某一组节点的间距（绝对像素），与工具栏「间距」
     的统一调整互相独立：每个有 ≥2 个子节点的父节点都出自己的手柄，所有层级都能直接拖。 */
  ok('脑图每个节点的间距都能单独拖：全层级手柄 + 绝对间距独立于统一滑杆',
    /function collect\(n\) \{[\s\S]{0,200}list\.length >= 2[\s\S]{0,160}list\.forEach\(collect\)/.test(mmUi)
    && /function clampGapAbs\(/.test(mmUi)
    && /clampGapAbs\(gapBaseOf\(child\)\)/.test(mmUi)
    && /clampGapAbs\(drag\.startVal \+ dy\)/.test(mmUi)
    && /Math\.abs\(d\.value - baseEnd\) <= 1 \? undefined : d\.value/.test(mmUi)
    && !/clampGapExtra/.test(mmUi)
    && /统一调整所有间距；拖画布上节点之间的圆点可单独固定某一组/.test(mmUi));
  /* 2026-12-16：脑图也按「先读后写」——打开是只读画布，点铅笔进编辑，
     保存（完成）回阅读态，再进来仍是阅读态；编辑区铺满不滚动，退出不位移。 */
  ok('脑图先读后写：打开已有脑图进阅读态，新建 / 导入 / 草稿才直接进编辑',
    /function openNote\(id, \{ focusTitle = false, startEdit = false \} = \{\}\)/.test(js)
    && /if \(id === DRAFT_ID \|\| startEdit\) \{\s*setNoteMode\(true, \{ focus: false \}\);\s*\} else \{\s*setNoteMode\(false\);/.test(js)
    && /openNote\(note\.id, \{ startEdit: true \}\)/.test(js)
    && /setNoteMode\(true, \{ focus: false \}\)/.test(js));
  ok('脑图编辑 / 阅读形态联动画布：setNoteMode 通知 setEditing，画布切只读 / 可编辑',
    /if \(window\.SJMindMap && window\.SJMindMap\.setEditing\) window\.SJMindMap\.setEditing\(!!edit\);/.test(js)
    && /function setEditing\(on\) \{/.test(mmUi)
    && /mm\.setMode\(editing \? 'edit' : 'readonly'\)/.test(mmUi)
    && /readonly: !editing/.test(mmUi)
    && /setEditing,/.test(mmUi)
    && /if \(!editing\) \{[\s\S]{0,220}resizeHandle\.classList\.add\('hidden'\)[\s\S]{0,220}overlay\.classList\.add\('hidden'\)/.test(mmUi));
  ok('脑图阅读态隐藏工具条 / 提示 / 手柄；编辑区在阅读态仍 flex 铺满不滚动',
    /body\.sj-mm-note:not\(\.sj-note-edit\) \.mm-bar,\s*body\.sj-mm-note:not\(\.sj-note-edit\) \.mm-tip \{ display: none; \}/.test(css)
    && /body\.sj-mm-note:not\(\.sj-note-edit\) \.mm-overlay \{ display: none; \}/.test(css)
    && /body\.sj-mm-note \.editor-body,\s*body\.sj-note-open\.sj-mm-note \.editor-body \{ display: flex; overflow: hidden; \}/.test(css)
    && /body\.sj-mm-note\.sj-note-read \.title-input \{ opacity: 1; pointer-events: auto; \}/.test(css)
    && /body\.sj-mm-note \.read-aa-btn \{ display: none; \}/.test(css));
}


/* 双形态笔记（2026-12-18）：一篇笔记同时带文字版和导图版，可只有其一或两者都有。
   存储仍是同一个 note.content（format:'rich'）；双版本 = sj-dual-note 容器
   [文字 HTML][导图标记块]；当前形态偏好只存本机 localStorage，不进正文。 */
console.log('\n双形态笔记（2026-12-18）');
{
  const C = require(path.join(ROOT, 'mindmap-core.js'));
  const textHtml = '<h1>Git基础命令</h1><p>初始化仓库</p><ul><li>git init</li></ul>';
  const tree = { data: { text: 'Git基础命令' }, children: [{ data: { text: '常用命令' }, children: [{ data: { text: 'git status' }, children: [] }] }] };
  const mm = C.buildContent(tree);
  const dual = C.wrapDual(textHtml, mm);
  const fText = C.noteForm(textHtml);
  const fMm = C.noteForm(mm);
  const fDual = C.noteForm(dual);
  ok('noteForm 区分纯文字 / 纯导图 / 双版本',
    fText.text && !fText.mm && !fText.dual
    && !fMm.text && fMm.mm && !fMm.dual
    && fDual.text && fDual.mm && fDual.dual);
  ok('双版本正文以 sj-dual-note 容器开头，含 data-sj-dual="1" 标记',
    dual.indexOf('<div class="sj-dual-note" data-sj-dual="1">') === 0);
  const sp = C.splitDual(dual);
  ok('splitDual / textHtmlOf / mmContentOf 拆分双版本与原文一致',
    !!sp && sp.textHtml === textHtml && sp.mmContent === mm
    && C.textHtmlOf(dual) === textHtml && C.mmContentOf(dual) === mm);
  ok('纯文字笔记 wrapDual 不升级：没拿到导图块就原样返回',
    C.wrapDual(textHtml, '') === textHtml && C.wrapDual(textHtml, '<p>不是导图</p>') === textHtml);
  ok('isMindmapContent 排除双版本容器，内核 isMindmapNote 只认纯导图',
    C.isMindmapContent(mm) && !C.isMindmapContent(dual)
    && C.isMindmapNote({ content: mm, format: 'rich' })
    && !C.isMindmapNote({ content: dual, format: 'rich' })
    && !C.isMindmapNote({ content: textHtml, format: 'rich' }));
  const text2 = '<p>改过的文字</p>';
  const mm2 = C.buildContent({ data: { text: '新根' }, children: [] });
  const r1 = C.replaceTextHtml(dual, text2);
  const r2 = C.replaceMmContent(dual, mm2);
  ok('replaceTextHtml / replaceMmContent 只替换各自那一块',
    C.textHtmlOf(r1) === text2 && C.mmContentOf(r1) === mm
    && C.textHtmlOf(r2) === textHtml && C.mmContentOf(r2) === mm2);
  const titled = C.mdToTree('# Git基础命令\n\n## 常用命令\n\n- git status\n', 'Git基础命令');
  ok('mdToTree 传根标题：单根同名直接提为根，不再套「思维导图」虚拟根',
    titled.data.text === 'Git基础命令' && titled.children[0].data.text === '常用命令'
    && C.mdToTree('# 另一标题\n\n- 子项\n', 'Git基础命令').data.text === 'Git基础命令');
  ok('桌面 app.js：形态判定 / 当前形态 / 视图切换函数齐全',
    /function isMindmapNote\(/.test(js) && /function isDualNote/.test(js)
    && /function formOf/.test(js) && /function resolveActiveForm/.test(js)
    && /function switchActiveForm/.test(js) && /function applyActiveFormView/.test(js));
  ok('桌面编辑区有形态切换条 DOM 与样式（标签 / 加形态 / ⋯ / 导入选择器）',
    /id="noteFormBar"/.test(html)
    && /\.note-form-bar \{/.test(css) && /\.nf-tab\.on \{/.test(css)
    && /\.nf-more \{/.test(css) && /\.nf-pick-item \{/.test(css));
  ok('桌面新建入口：+ 直接新建文字版，脑图按钮仍新建仅导图（不在入口摆形态菜单）',
    /\$\('#newNoteBtn'\)\.addEventListener\('click', \(\) => createNote\(\)\)/.test(js)
    && /NEW_MIND_BTN\.addEventListener\('click', \(\) => createMindmapNote\(\)\)/.test(js)
    && /id="newMindBtn"/.test(html) && !/新建双版本/.test(js));
  ok('从另一篇导入形态后：仅纯单形态原笔记询问是否移到回收站（可保留）',
    /function offerTrashImportSource\(kind, srcNote\)/.test(js)
    && /onlyOne = kind === 'mm' \? \(ff\.mm && !ff\.text\) : \(ff\.text && !ff\.mm\)/.test(js)
    && /offerTrashImportSource\('mm', srcNote\)/.test(js)
    && /cancelText = '取消'/.test(js)
    && /cancelText: '保留原笔记'/.test(js));
  ok('双版本操作：文内加形态、两向手动重建、移除与确认框',
    /function addMindmapForm/.test(js) && /function addTextForm/.test(js)
    && /function rebuildMapFromText/.test(js) && /function rebuildTextFromMap/.test(js)
    && /function removeForm/.test(js) && /function pickFormSource/.test(js)
    && /用文字版重建导图版/.test(js) && /用导图版重建文字版/.test(js));
  ok('双版本首次打开默认文字版、之后记住上次看的版本（形态不写入笔记正文）',
    /function resolveActiveForm\(note\) \{[\s\S]{0,300}formPrefRead\(\)\[String\(note\.id\)\] === 'mm' \? 'mm' : 'text'/.test(js)
    && /function switchActiveForm[\s\S]{0,600}setFormPref\(cur\.id, activeForm\)/.test(js)
    && /function addMindmapForm[\s\S]{0,1800}setFormPref\(cur\.id, 'mm'\)/.test(js)
    && /function addTextForm[\s\S]{0,1800}setFormPref\(cur\.id, 'text'\)/.test(js)
    && !/localStorage/.test(C.wrapDual.toString()));
  ok('阅读模式形态条：单形态不显示，双版本只留文字版/导图版切换',
    /function renderFormBar\(note\) \{[\s\S]{0,700}if \(!editing && !f\.dual\)/.test(js)
    && /if \(editing && f\.dual\)/.test(js));
  ok('阅读态双版本：切换条挪到大标题下方（正文上方），导图/编辑态放回顶栏下',
    /function placeFormBar\(note\) \{[\s\S]{0,600}hero\.insertAdjacentElement\('afterend', bar\)/.test(js)
    && /body\.sj-note-read #editorBody > \.note-form-bar \{/.test(css));
  ok('顶栏删除按钮区分双版本当前形态：文字版删文字版、导图版删导图版，单形态才删整篇',
    /if \(formOf\(note\)\.dual\) \{ confirmRemoveForm\(activeForm === 'mm' \? 'mm' : 'text'\); return; \}/.test(js)
    && /dtip = f\.dual \? \(activeForm === 'mm' \? '删除导图版' : '删除文字版'\) : '删除笔记'/.test(js));
  ok('列表与卡片形态标识：纯图文不标，纯导图、双版本用彩色图标（树行/最近/卡片/首页）',
    /function noteKindBadge\(n\) \{[\s\S]{0,300}if \(!f\.mm\) return ''/.test(js)
    && /aria-label="双版本：文字版 \+ 导图版"/.test(js)
    && /aria-label="纯导图笔记"/.test(js)
    && /class="note-kind dual"[\s\S]{0,160}KIND_DUAL_SVG/.test(js)
    && /class="note-kind mm"[\s\S]{0,160}KIND_MM_SVG/.test(js)
    && /\$\{noteKindBadge\(n\)\}<\/span>`;/.test(js)
    && /<span class="recent-title">[\s\S]{0,180}\$\{noteKindBadge\(n\)\}/.test(js)
    && /<span>\$\{escapeHtml\(n\.title \|\| '无标题笔记'\)\}<\/span>\s*\$\{noteKindBadge\(n\)\}\s*<\/div>/.test(js)
    && /<span>\$\{escapeHtml\(n\.title \|\| '无标题笔记'\)\}<\/span>\$\{noteKindBadge\(n\)\}<\/div>/.test(js)
    && /\.note-kind \{/.test(css) && /\.note-kind\.mm \{ color: #2f6ee0; \}/.test(css)
    && /\.note-kind \.k-blue \{ fill: #2f6ee0;/.test(css));
  ok('导出菜单只列当前所看形态：双版本不同时摆两套导出项',
    /f\.text && \(!f\.dual \|\| !isMindmapNote\(note\)\)/.test(js));
  ok('按钮点开的右键菜单不被同一次 click 的「点外面收起」立刻关掉（ctxJustOpened 守卫）',
    /let ctxJustOpened = false;/.test(js)
    && /ctxJustOpened = true;\s*setTimeout\(\(\) => \{ ctxJustOpened = false; \}, 0\);/.test(js)
    && /document\.addEventListener\('click', \(e\) => \{\s*if \(ctxJustOpened\) return;/.test(js));
}
/* 编辑器真实行为（DOM shim）：从 app.js 抽函数真跑，补静态断言测不到的
   拆平 / 连排 / 双键位 / 撤销光标。两端共用 scripts/editor-test.js。 */
console.log('\n编辑器真实行为（DOM shim）');
require('../../scripts/editor-test').run(path.join(__dirname, '..', 'public', 'app.js'), ok);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
