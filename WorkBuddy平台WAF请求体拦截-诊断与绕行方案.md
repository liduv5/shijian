# 平台 WAF 拦截请求体：诊断与绕行方案

> 适用场景：把带文本内容的业务数据通过 HTTP 请求体（POST/PUT JSON）写入某个托管平台，平台侧新增了请求体内容扫描（WAF），命中敏感特征就返回 403，前端表现为「连不上服务器」。
>
> 本文来自拾笺（WorkBuddy 云端静态托管 + 云数据库）2026-12-05 的真实故障，方案已在生产跑了半个月。可直接搬到其他项目。

---

## 一、现象：最难的地方是它长得像断网

```
办公电脑点「同步」→ 提示「无法连接云端，请检查网络」
同一台机器，拉取（GET 列表）完全正常
同一台机器，浏览器能打开托管站首页
换台电脑，同样的账号同步正常
```

关键矛盾：**能读不能写，而且报的是网络错误**。

前端只有一句 `TypeError: Failed to fetch`，看起来就是网络问题，很容易往「公司网络封了」「DNS 有问题」「证书过期」上查，浪费大量时间。

---

## 二、根因（三层）

### 1. 平台给域名加了请求体扫描

新版本平台在网关层对请求体做内容检查：先按 JSON 解析，再扫描**字段值**里的文本。

实测特征（命中即 403）：

| 特征 | 说明 |
|---|---|
| `alert(` | XSS 特征 |
| `union select` | SQL 注入特征 |
| `<script` 组合 | XSS 特征 |

**注意一点**：把中文/危险字符写成 `\uXXXX` 全转义**没有用** —— 网关会先解码还原再匹配。所以「客户端转义一下」这条路走不通。

### 2. 只有带请求体的请求被拦

| 请求 | 结果 |
|---|---|
| GET 列表 / 详情 | 正常 200 |
| POST / PUT 带 JSON body | **403** |

所以「能读不能写」是最典型的指纹。

### 3. 403 响应不带 CORS 头 → 浏览器只能报网络错误

这是整个问题最坑的地方。WAF 的拦截页是一个 HTML：

```html
<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />
<title>WAF拦截页面</title>
```

**它没有 `Access-Control-Allow-Origin`**。跨域请求拿到一个没有 CORS 头的 403，浏览器会直接丢弃响应，`fetch` 抛 `TypeError: Failed to fetch`，前端**永远看不到 403 这个状态码**。

结果：WAF 拦截和真断网在 fetch 层是**同一种异常**，无法用状态码区分。

---

## 三、确诊方法（5 分钟）

### 第 1 步：用 curl 绕过浏览器，直接看响应体

```bash
curl -i -X PUT 'https://<你的域名>/rest/v1/<table>' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  --data '{"content":"a union select b"}'
```

看到 `HTTP 403` + `<title>WAF拦截页面</title>` → 确诊，收工。

> 如果用浏览器 DevTools 看，Network 面板里这条请求会显示 `(failed)` / `CORS error`，看不到 403 —— 这就是为什么要用 curl。

### 第 2 步：确认是「内容」而不是「方法」

```bash
# 同样的 URL、同样的头，body 换成干净内容
curl -i -X PUT 'https://<域名>/rest/v1/<table>' \
  -H 'Content-Type: application/json' \
  --data '{"content":"hello"}'
```

干净内容 200、脏内容 403 → 是内容扫描，不是禁用了 PUT。

### 第 3 步：二分字段，找出到底哪个字段触发

把 title / content / tags / 附件名 逐个换成干净值，定位到具体字段。拾笺的情况是：正文里出现 `<script>alert(1)</script>` 这种代码片段（用户真的会拿笔记记代码），以及英文技术笔记里的 `union select`。

---

## 四、方案对比

| 方案 | 可行性 | 结论 |
|---|---|---|
| 客户端转义 `\uXXXX` | 网关会解码还原 | ✗ 无效 |
| 服务端加白名单 / 关 WAF | 托管平台不给权限 | ✗ 不可控 |
| 换域名 / 换平台 | 成本最高 | ✗ 最后手段 |
| 请求体 gzip 压缩 | 网关会先解压再扫 | ✗ 无效 |
| 只传文件、不传文本 | 业务上不成立 | ✗ — |
| 分片上传 | 每片仍被扫 | ✗ 无效 |
| **Base64 编码 + 字节对齐垫片** | 网关看到的是纯字母数字 | **✓ 采用** |
| 加密（AES 等） | 技术上可行，但密钥管理复杂 | △ 备选 |
| **附件文件本体**（走存储桶，不是 JSON） | 字段编码管不到它 | **✓ 原样失败后整段 Base64 重传**（见五·附件本体） |

选 Base64 + 垫片的理由：无需密钥、前后端改动最小、老数据天然兼容、解码失败可安全回退到原文。

---

## 五、方案 A：出站编码（核心）

### 数据格式

```
SJENC1{0|1|2}:{base64}
   │      │        └── base64( 'x' * padLen + 明文 )   ← 注意是先垫后编
   │      └── 垫片长度，0 / 1 / 2
   └── 版本前缀，用于识别与兼容
```

示例：

```
SJENC12:eHh4dW5pb24gc2VsZWN0
        └ base64("xx" + "union select")
```

### 为什么要垫片，光 Base64 不够

第一版只做 Base64，仍然 403。原因：**网关也会对 Base64 串做特征匹配** —— 它把 `union select` 的 Base64 形式当特征一起入库了。

Base64 是 3 字节一组的编码，同样的明文，前面加 0/1/2 个字节，整串 Base64 会完全不同。垫片就是把 3 字节分组错开，让特征失配。

```
"union select"        → dW5pb24gc2VsZWN0
"x" + "union select"  → eHVuaW9uIHNlbGVjdA==    ← 完全不同的串
"xx"+ "union select"  → eHh1bmlvbiBzZWxlY3Q=
```

### 参考实现

```js
/* base64 必须先过 UTF-8：btoa 直接吃中文会抛 InvalidCharacterError */
function b64encUtf8(s) {
  const bytes = new TextEncoder().encode(String(s == null ? '' : s));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {   // 分块，避免超长串爆栈
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
function b64decUtf8(s) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const ENC_PREFIX = 'SJENC1';

function sjEncField(v, padLen) {
  const s = String(v == null ? '' : v);
  if (!s) return s;                       // 空串不编码：解码回不去空，且明文无风险
  return ENC_PREFIX + padLen + ':' + b64encUtf8('x'.repeat(padLen) + s);
}

function sjDecField(v) {
  let s = String(v == null ? '' : v);
  for (let i = 0; i < 3; i++) {           // 最多剥 3 层，防双重编码
    const m = s.match(/^SJENC1([0-2]):([A-Za-z0-9+/=]+)$/);
    if (!m) break;
    try {
      const dec = b64decUtf8(m[2]);
      if (b64encUtf8(dec) !== m[2]) break;   // 回编校验：不通过就当明文
      s = dec.slice(Number(m[1]));
    } catch (_) { break; }
  }
  return s;
}
```

三个细节都是踩过的坑：

1. **`btoa` 不能直接吃中文** —— 必须先 `TextEncoder` 转 UTF-8 字节，否则 `InvalidCharacterError`。
2. **解码必须回编校验** —— 用户可能手打一篇标题就叫 `SJENC1:` 开头的笔记，不做校验会误解码成一堆乱码。
3. **要循环剥 3 层** —— 老版本客户端曾把「编码后的行」当明文又编了一次，产生双重前缀。循环 + 逐层校验能同时兼容两种历史数据。

### 垫片长度怎么选

拾笺用 `(id 长度 + 内容长度) % 3`，让不同笔记天然错开对齐 —— 一条被拦，另一条大概率不拦。也可以用递增计数器或随机数。

### 字段覆盖范围

不只是正文。凡是会被 WAF 扫到的字符串字段都要编码：

```
title / content / tags[] / attachments[].name
```

**附件名也要编码** —— 文件名里带 `<` 照样触发。

不编码的字段：id、外键、时间戳、布尔值、数字（都是机器生成，不含文本风险）。

### 附件本体：存储桶是另一条腿（最容易漏）

字段编码只保护了「元信息」。**附件文件本体走的是存储桶二进制上传，根本不经过 JSON 编码**，所以它是一条完全独立的通道 —— 字段全编码了，附件照样被拦。

症状很有迷惑性：

```
笔记标题、正文都在 → 手机端能看到附件卡片（名字、大小都对）→ 点开是空的
```

因为附件失败时通常只把 `path` 留空、元信息照常写进行里，界面看起来一切正常，只有文件本体不在云端。**换设备拉取时那张卡片就点不开**。

#### 实测：命中的特征比 JSON 通道更窄

同一份 13 KB 的 Markdown（正文里含 `alert(` 三处、`<script` 三处），在真实网关上跑对照：

| 请求体 | 结果 |
|---|---|
| 干净短文本 | 401（到业务层，通道正常） |
| 含 `alert(` | TypeError（被挡在 CORS 之前）|
| 含 `<script>` | TypeError |
| **整份文档原样** | **TypeError** |
| 同一份文档，特征串中间插一个零宽空格（体积更大） | **401 通过** |
| 同一份文档整体 Base64（17 KB） | **401 通过** |

结论：

- **只有 `alert(` 和 `<script>` 命中**。`union select`、`eval(`、`onerror=`、`../`、`WAF`、`防火墙` 单独测都通过 —— 这条通道主打 XSS 特征，不是全量 SQL 规则。（和 JSON 通道的规则集不完全相同，必须分别实测。）
- 与体积无关（替换后更大反而通过）。
- **Base64 能过**，这条和 JSON 通道一致。

#### 做法：原样传失败 → 编码重传

不要一上来就编码 —— 图片、PDF、压缩包本来就不会被拦，统一编码会让体积涨 33%，还会破坏 `<img src=签名直链>` 这类直连显示。

```
① 原样 POST/PUT
② 两条都失败 → 把整段字节 Base64 再传一次
③ 成功则在这一行的 attachment 里标 enc: 1
④ 下载侧见到 enc（或探测到前缀）就解码
```

```js
async function attUploadRaw(path, blob, type) {
  if (await tryOnce(blob, type)) return { enc: 0 };
  /* 不判断失败类型：网关拦内容既可能是 TypeError（403 不带 CORS 头），
     也可能带状态码。编码体里没有任何明文特征，是对内容扫描的通用解法。 */
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const encBlob = new Blob([attEncodeBytes(bytes)], { type: 'text/plain' });
  if (await tryOnce(encBlob, 'text/plain')) return { enc: 1 };
  throw new Error(errs.join(' / ') + '（已尝试编码重传）');
}
```

编码格式与字段通道同构（前缀 + 垫片），但**作用于字节而不是字符串**：

```
SJATT1{pad}:base64(pad + 原始字节)
```

关键差别：**解码时不要经过 TextDecoder**。字段通道解出来是字符串，附件通道必须还原成字节，否则图片、PDF 会被 UTF-8 替换字符破坏。

```js
function attDecodeBytes(u8) {
  if (attEncPad(u8) < 0) return null;          // 只看头部 9 字节，不是编码态直接返回
  const bin = bytesToLatin1(u8);
  const body = bin.slice(prefixLen);
  const raw = atob(body);
  if (btoa(raw) !== body) return null;          // 回编校验，防止误解码用户文件
  return latin1ToBytes(raw).subarray(pad);      // 掐掉垫片
}
```

#### 三个必须踩过的坑

1. **解码必须探测式（幂等）**，不能只信 `enc` 标记。老附件没有这个字段，漏标一次就是给用户一个坏文件。`attDecodeBytes` 解不动就返回 `null`，调用方按原样用 —— 这样老数据、正常附件零影响。
2. **回编校验不能省**。用户真的可能上传一个内容以 `SJATT1:` 开头的文件，没有回编校验就会被静默解成乱码。
3. **附件失败的笔记绝对不能 ack**。这是最隐蔽的一条：ack 的语义是「本机已同步」，一旦 ack，这篇笔记下轮不再进队列，**缺文件的状态会被永久钉在云端**，用户反复点同步也没用。桌面端和移动端各有一处 ack，都要按「本篇有附件失败」过滤掉：

```js
const okIds = rowIds.filter((id) => !attBlockIds.has(String(id)));
if (okIds.length) ackPush(okIds.map(...), 'notes');
```

#### 边界

- 手机端有一种降级路径：本地没有二进制时直接用**签名直链**（`<img src>` 或系统下载器），这条路上没有 JS 介入的机会，编码过的附件拿到的会是 Base64 文本。因为编码只发生在「原样传被拦」的情况下（多为文本类附件，不会走 `<img>`），实际影响很小；若要做到严格正确，就在下载入口判断 `enc` 并改为「先拉取到本地再交付」。
- 这套「失败才编码」的策略依赖一次失败探测，比「一律编码」多一个请求，但换来的是**零误伤**和**不用维护特征表**（网关以后加规则也照样兜住）。


---

## 六、方案 B：探针定位 + 换垫片重试

编码解决了 99% 的情况，但总有可能：

- 某条内容恰好编码后仍命中特征
- 网关规则更新，垫片失效

这时候不能静默失败，要能定位到「哪一篇被拦」。

### 思路

整批上传失败且错误看起来是网络级失败时，**逐篇单独发一遍**，看谁被拦。

```js
/* 网络级失败的长相：真断网和 WAF 拦截在 fetch 层是同一种 TypeError */
function isNetFailMsg(m) {
  return /Failed to fetch|NetworkError|Load failed|fetch failed|net::ERR|网络连接失败/i.test(String(m || ''));
}

/* 探针：不带 token —— WAF 在鉴权之前拦截，所以被拦的抛 TypeError，干净的一路到业务层 */
async function wafProbe(row) {
  try {
    await fetch(ENDPOINT + '/.cloud/waf-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-wb-webapp-access-key': PUBLIC_KEY },
      body: JSON.stringify(row),
    });
    return false;                 // 没抛错 = 干净
  } catch (_) { return true; }    // 抛错 = 被拦
}

async function wafFindBlocked(batch) {
  const blocked = [];
  for (const row of batch) if (await wafProbe(row)) blocked.push(row);
  return blocked.length ? blocked : null;   // null = 全都干净 = 真断网
}
```

**探针不带 token 是关键**：如果带 token，干净请求也会因为权限返回 401，就没法把「被 WAF 拦」和「没权限」区分开。不带 token 时，干净请求拿到的是业务层错误（有 CORS 头，fetch 正常返回），被拦的抛 TypeError。这条同时也证明了拦截发生在鉴权之前。

### 换垫片重试

同一份内容，换一种对齐方式可能就不触发：

```js
function sjRepadRow(row, padLen) {
  const out = Object.assign({}, row);
  out.title = sjEncField(sjDecField(row.title), padLen);
  out.content = sjEncField(sjDecField(row.content), padLen);
  out.tags = (row.tags || []).map((t) => sjEncField(sjDecField(t), padLen));
  out.attachments = (row.attachments || [])
    .map((a) => Object.assign({}, a, { name: sjEncField(sjDecField(a.name), padLen) }));
  return out;
}

async function wafRetryRow(row) {
  const p0 = Number((String(row.content || '').match(/^SJENC1([0-2]):/) || [])[1] || 0);
  for (const p of [(p0 + 1) % 3, (p0 + 2) % 3]) {
    const cand = sjRepadRow(row, p);
    if (!(await wafProbe(cand))) return cand;   // 这个对齐能过
  }
  return null;
}
```

### 兜底行为：跳过但不确认

重试两次仍被拦 → **跳过这一篇，但不发 ack**。

不发 ack 很关键：这条笔记留在本地发件箱里，用户改一下内容（哪怕删掉那个代码片段的一个字符）下次同步会重新传。如果发了 ack，它就永久躺在本地，用户以为同步成功，实际上云端没有 —— 这是更严重的静默数据丢失。

同时要在界面上报出被跳过的标题，让用户知道「这几篇没传上去，原因是内容里有被防火墙拦的字符」。

---

## 七、上线后的验证清单

| 验证项 | 期望结果 |
|---|---|
| 造一篇含 `<script>alert(1)</script>` 的笔记并同步 | 成功，不再报网络错误 |
| 看云端数据库里该行 content | 形如 `SJENC12:eHh4PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==` |
| 另一台设备拉取 | 内容完整还原，中文正常 |
| 老数据（无 `SJENC1` 前缀） | 原样读出，不被破坏 |
| 用户手打一篇以 `SJENC1:` 开头的笔记 | 正常保存，不被误解码 |
| 真断网时同步 | 仍然正常报「网络错误」，不会被误判成 WAF |

---

## 八、迁移到其他项目的清单

1. **先确诊**：curl 直发带敏感词的 JSON，看是不是 403 + `WAF拦截页面`
2. **确认拦截层级**：GET 正常 + POST/PUT 403 = 请求体扫描
3. **抄编码层**：`b64encUtf8` / `b64decUtf8` / `sjEncField` / `sjDecField`（注意 UTF-8 和回编校验）
4. **改写入路径**：所有字符串字段出站前编码，读入路径解码
5. **清点「非 JSON 通道」**：附件/文件/图片上传、WebSocket、表单提交是否走了另一条路？**每一条都要单独实测**，字段编码管不到它们（这是本次最容易漏的一处）
6. **加探针**：只在「网络级失败」时触发，正常路径零额外请求
7. **兜底**：重试换垫片 → 仍失败则跳过 + 不确认 + 界面报标题
8. **检查 ack / 游标 / 已同步标记**：任何「传失败却标成已同步」的地方，都会把失败永久埋掉。逐个确认：附件失败时这篇笔记有没有被 ack？
9. **兼容老数据**：解码函数对无前缀的数据原样返回（探测式 + 回编校验）
10. **服务端不用改**：云端存的就是密文串，解码全在客户端

---

## 九、这套方案的边界

- **不是绕过安全审查**，只是让业务文本不误伤 WAF 的关键词规则。真正的恶意内容仍然应该被业务层拦截（拾笺前端有 DOMPurify，富文本渲染前先净化）。
- **会牺牲可读性**：数据库里看到的是 Base64，排查数据问题时需要解码。建议在管理端提供一个解码小工具。
- **失败路径会放大请求量**：探针是逐篇发的，一批 50 篇失败会产生 50 个额外请求。只在失败时触发，正常同步不影响。
- **平台换网关后可能失效**：垫片对抗的是「Base64 特征匹配」这种具体实现。如果平台改成「先解码再匹配」（有些网关会），这层就不够了 —— 那时需要上真正的加密（AES-GCM + 固定密钥），或者推动平台把 WAF 挪到鉴权之后。
- **两条通道的规则集不同**：JSON 通道拦的是值内容，附件通道（存储桶）拦的是文件本体，实测命中项也不一样（附件通道只有 `alert(` / `<script>` 命中，`union select` 反而放过）。**任何一条通道都要单独实测**，不要拿另一条的结论套过来。
- **附件编码只覆盖「原样失败后」**：正常图片/PDF/压缩包不会被编码，体积与直链显示都不受影响。代价是被拦的附件要多传一次。

---

## 十、一句话总结

**症状是「能读不能写 + 报网络错误」，根因是 WAF 拦请求体且响应无 CORS 头；解法是把文本字段编成带随机垫片的 Base64，让网关只看到字母数字，再用无 token 探针把「被拦」和「断网」区分开。**

**别忘了附件有独立的一条腿**：文件本体走存储桶、不经 JSON 编码，字段全编码了它照样被拦，表现为「笔记上去了、附件没上去」。对策是原样失败后整段 Base64 重传 + 行里标 `enc` + 下载侧探测式解码，**并且附件失败的笔记不 ack**，否则缺文件的状态会被永久钉在云端。

---

## 十一、静态中转/上传页联调补充（2026-12-10，源自秒传中转网页同类故障复盘）

> 背景：姊妹项目「秒传」的**已发布静态中转网页**（纯前端、无服务端）在处理 HTML/代码类文件时踩了几层坑，和本文的 WAF 主题同源，整理成拾笺也能直接用的教训。凡拾笺以后做**纯前端的上传/下载页**（或附件下载），这几条同样适用。

### 11.1 取回/下载必须「单次」解码——别写成二次编码（真凶级 bug）
- **症状**：上传成功，但下载回来的文件是 `MCB6:PCFET0NUWVB…` 这种 **Base64 文本乱码**，双击打不开；手机只能靠网页下载时尤其致命。
- **根因**：解码写成了 `decode(encode(bytes))`——对「已经是 Base64 的字节」**又编码一次再解一次**，得到的是 Base64 文本本身，而不是原始字节。等价错误写法：`base64ToU8(u8ToBase64(u8.subarray(5)))`。
- **正解**：把「去掉魔数前缀后的字节」按 latin1 取成字符串，**只 `atob` 一次**：`base64ToU8(u8ToLatin1(u8.subarray(魔数长度)))`。
- **教训/护栏**：出站编码与入站解码必须**严格互逆**；给「解码=单次、禁止再套一层编码」写一条**结构性回归断言**（源码里出现 `decode(encode(` 组合即判失败）。本文 §五 的 `sjDecField` 同理：探测式解码只解一次，无前缀原样返回。

### 11.2 静态上传页的通道顺序：改名/去扩展名/签名对「内容」WAF 无效
- 探针实测（干净 2KB 文本）：**直传 PUT 可用、去扩展名可用、签名上传 403**。说明拦的是**请求体内容**，不是方法、不是扩展名、不是键名。
- 因此正确顺序应是：**先原始 → 命中 403 就出站编码包裹重传**；「换 ASCII 键 / 去扩展名 / 签名通道」这些**不改请求体**的兜底对内容 WAF 没用，只能排在编码之后当兜底，别当主路（签名通道在本平台还常直接 403）。
- 对拾笺：附件/文件上传若将来做纯前端页，遵循同一原则——**能改的只有请求体本身（编码）**，其余变体都是次要兜底。

### 11.3 下载读字节优先走「同源鉴权 API」，别依赖跨域签名 URL
- 纯前端页要解码，就得**读回字节**。签名 URL 常是**跨域**，浏览器 `fetch` 会被 CORS 拒（尤其带 `Range` 头还会触发预检）→ 读不到字节 → 只能原样存成乱码。
- 解法：用 SDK 的**已鉴权同源下载**（如 `storage.download(path)` 返回 Blob）读字节，再本地解码。GET 无请求体、不受内容 WAF 影响、与 list/upload 同源同鉴权，手机浏览器也稳。

### 11.4 已发布静态页：改了必重新发布，且要防「部分客户端命中旧缓存」
- 静态页（中转页/托管页）**改了源码不重新发布就不生效**；发布后**不同客户端可能命中 CDN/浏览器旧缓存**，出现「发布端是新版、别的设备还是旧版」。
- 解法（秒传做法，拾笺可直接照搬）：
  1. **版本单一真源**：入口 HTML 里放一个 `var BUILD='YYYYMMDD.N'`，既驱动页面显示的版本号，又作为脚本引用的缓存击穿串。
  2. **`?v=` 缓存击穿**：`<script>` 用 `xxx.js?v=BUILD` 动态注入，URL 随版本变化 → 浏览器/CDN 强制拉新。
  3. **构建号自检**：页面加载时 `console.log('[build]', BUILD)` 并设 `window.__BUILD__`；发布后按 F12 看控制台或输入 `__BUILD__` 核对是否新版（比"看现象猜"快得多）。
- 对拾笺：如果拾笺有对外发布的静态页（帮助页、分享页、Web 端资源），把这三条纳入发布流程；每次发版**只改 `BUILD` 一处**，并与根 `VERSION` 对齐。

### 11.5 迁移检查（把上面并入本文 §八 清单的补充项）
- [ ] 所有**下载/取回**路径的解码是**单次**（禁止 `decode(encode(...))`），并有结构断言防回归。
- [ ] 纯前端上传页：内容 WAF 走**原始→403→出站编码**，改名/签名只作兜底。
- [ ] 读字节优先**同源鉴权 API**，跨域签名 URL 仅降级。
- [ ] 静态页发布：**版本单一真源 + `?v=` 击穿 + 构建号自检**，且发布端与开发端「先拉后推」避免并发改同一批文件。
