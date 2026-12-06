# 拾笺桌面壳（Tauri，B 结构）

壳不含任何业务代码，只做三件事：起 node 服务（127.0.0.1:5173）、开 WebView2 窗口、托盘+单实例。
`app.js` / `style.css` / `server.js` 全部运行时从磁盘读——**改业务代码不需要重新打包本壳**。

## 一次性环境

1. Rust（stable-x86_64-pc-windows-msvc）：https://rustup.rs
2. VS 2022 Build Tools +「使用 C++ 的桌面开发」工作负载（含 Windows SDK）
3. WebView2 运行时（Win11 自带）、Node 18+

## 重新打包（只有改壳时才需要）

改 `拾笺/public/**`、`拾笺/server.js` 都**不需要**重打包，刷新窗口或托盘「重启服务」即可。
需要重打包的：`src/main.rs`、`Cargo.toml`、`tauri.conf.json`、`capabilities/`、exe 图标。

```bash
# 推荐：一键编译 + 同步成品到 bin\shijian.exe
node scripts/build-shell.js

# 壳在运行时会先报错退出；确定要自动结束它再加 --force
node scripts/build-shell.js --force
```

只编译、不动 `bin/`：

```bash
cargo build --release --manifest-path "D:/Program Files/shijian/shell/src-tauri/Cargo.toml"
# 或 cd shell/src-tauri && cargo build --release
```

前置条件：

1. **先退出正在运行的 `shijian.exe`**（托盘右键「退出」）。exe 被占用时链接会报 `os error 5 / Access is denied`；`build-shell.js` 会检测并提示。
2. 不需要管理员权限；不要用 VS 图形界面，命令行就是官方路径。
3. 只在主力机打包：办公电脑没有 Rust/MSVC，exe 也不随 git 分发。

产物位置：

- 编译原始产物：`shell/src-tauri/target/release/shijian.exe`（Cargo 缓存目录，1.5GB，不适合当成品区）
- 成品副本：`bin\shijian.exe`（`build-shell.js` 自动同步，`/bin/` 已 gitignore）
- 启动入口：`拾笺\启动.vbs` 优先 `bin\shijian.exe`，缺失时回退 `target\release\shijian.exe`，都没有才走 Edge PWA

验收：

- 双击桌面「拾笺」或运行 `bin\shijian.exe`：三栏渲染正常、单实例、托盘可用、`5173` 监听
- 回归三件套：`node 拾笺/tests/run.js`、`node 拾笺云端/tests/run.js`、`node scripts/contract-diff.js`

工具链（2026-12-06 主力机实测）：

| 组件 | 版本 | 位置 |
|---|---|---|
| rustup / cargo | 1.100.1 | `C:\Users\liduv\.cargo\bin` |
| MSVC | 14.44.35207 | `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools` |
| Windows SDK | 10.0.26100.0 | `C:\Program Files (x86)\Windows Kits\10` |
| WebView2 运行时 | 158.0.4370.61 | `C:\Program Files (x86)\Microsoft\EdgeWebView\Application` |
| Node.js | 22.23.4 | PATH |

常见报错：

| 现象 | 原因 / 处理 |
|---|---|
| `os error 5`、`cannot open ... shijian.exe` | 壳还在运行，先退出 |
| 找不到 `link.exe` | BuildTools 缺「使用 C++ 的桌面开发」；补装后用 VS 开发者命令提示符 |
| 启动后白屏 | 代码建窗 + `.additional_browser_args("--no-sandbox")` 被改动，恢复即可 |
| 首次编译特别久 | 依赖全量编译；之后增量约 1–2 分钟 |
| `cargo: command not found` | 当前终端未加载 `%USERPROFILE%\.cargo\bin`，用绝对路径 `C:\Users\liduv\.cargo\bin\cargo.exe` |

GUI 说明：Tauri 没有官方图形打包按钮。想要「双击打包」，可在仓库根放一个 `.bat` 调上面的命令；本质仍是命令行，只是省去输入。

## 使用

- 把 exe 的桌面快捷方式建好即可；exe 必须留在仓库目录树内（向上查找 `拾笺/server.js`，最多 8 层）。
- 改业务代码：刷新窗口生效；改 `server.js`：托盘「重启服务」。
- 关窗 = 缩到托盘；托盘「退出」才会结束后台 node 服务。
- node 查找顺序（与 `拾笺/启动.vbs` 一致）：`拾笺/runtime/win/node.exe` → PATH →
  `%ProgramFiles%\nodejs` → `%LOCALAPPDATA%\Programs\nodejs` → WorkBuddy 内置 node。

## 磨砂（Win11，2026-12-06）

- 壳以 `http://127.0.0.1:5173/?shell=1` 打开；`拾笺/public/shell-init.js` 在样式表前同步加 `html.shell`。
  用外部脚本而不是内联：`server.js` 的 CSP 是 `script-src 'self'`，内联会被拦。
- 背板只认 DWM 属性：`apply_backdrop()` 用 `DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, n)`，
  **2 = Mica 优先、3 = 亚克力兜底**。Tauri 自带的 `Effect::Mica/Acrylic`（旧 ACCENT 接口）在 Win11 24H2+ 会退化。
- **本机实测（build 26300）**：3（亚克力）只有均匀灰 `233,233,233`，无壁纸色；2（Mica）才是 `241,249,251` 的青色调。
  所以不要为了"更强模糊"切回 3，它更灰更死。
- 强度只能靠 CSS 的白色占比调：`拾笺/public/style.css` 末尾 `--frost-chrome` / `--frost-main` / `--frost-card`。
  现值 `.10 / .14 / .24`（浅色）。数值越小越透；低于 `.10` 文字对比开始掉。
- 编辑态的"纸"`\.rich-pane` 单独设 `rgba(255,255,255,.46)`，比栏底高一档才像一张纸。
- `.sync-panel` / `.modal` 另加 `backdrop-filter: blur(20px) saturate(1.25)`，模糊的是应用自身内容。
- Edge PWA 不带 `?shell=1`，视觉与旧版完全一致。
- 天花板：Mica 不模糊桌面、只取色调。壁纸是平滑渐变（如本机湖景）时，磨砂只能表现为"蒙一层淡蓝玻璃"，
  要颗粒/强模糊感得自己叠噪点纹理或换壁纸，不是参数没调够。

## 自绘标题栏（2026-12-06）

系统标题栏那行「图标 + 拾笺」没法只删一半：`WM_SETICON` 置空只会退回系统默认占位图标
（实测变成一个灰底小方块，比原来更丑），所以整条改成自绘。

- `main.rs` 建窗用 `.decorations(false)`，圆角另外讨：`DwmSetWindowAttribute(hwnd, 33
  /* DWMWA_WINDOW_CORNER_PREFERENCE */, 2 /* ROUND */)`。不设就是直角怼屏幕角。
- 标题栏 DOM 在 `拾笺/public/index.html` 的 `.titlebar`，只在 `html.shell` 下显示；
  浏览器 / Edge PWA 不带 `?shell=1`，这条规则不生效。
- 四个动作走 Rust 自定义 command：`win_min` / `win_toggle_max` / `win_close` / `win_drag`，
  外加查询用的 `win_is_max`。
- **两个必踩的坑**：
  1. **ACL**：自定义 command 也会被拦（报 `Command win_min not allowed by ACL`）。
     要在 `src-tauri/permissions/window-controls.toml` 里声明 `[[permission]]` 并让
     `capabilities/default.json` 引用；漏了这一步按钮全部静默失效。
  2. **远程域**：页面来自 `http://127.0.0.1:5173`，capability 必须带
     `"remote": { "urls": ["http://127.0.0.1:*"] }`，否则连 `core:default` 都不生效。
- **最大化不能用 `maximize()`**：无边框窗口是 WS_POPUP，系统按整屏铺，会伸到任务栏底下
  （实测 outer 底 1030 vs 工作区底 1008，最后一行被切）。`win_toggle_max` 改成自己铺
  `monitor.work_area()`，并扣掉 DWM 边框扩展（`outer - inner`，约 11px/边），
  否则 outer 又比屏幕多 22×13。原 rect 存在 `MaxState` 里供还原。
- `set_size` 设的是**客户区**尺寸，`work_area` / `outer_position` 是外框物理尺寸，换算别混。
- 边框没丢：`decorations(false)` 下 tao 仍保留 `WS_THICKFRAME`，实测拖左边缘能改宽度，
  拖标题栏空白能移动窗口；任务栏图标与标题（`title("拾笺")`）不受影响。
- 关闭仍走 `close()` → 命中 `CloseRequested` → `hide()` 缩托盘，与服务生命周期无关。

### 标题栏品牌与最大化图标状态

- 品牌（16px 图标 + 「拾笺」12px）在 `.titlebar-drag` **里面**：mousedown 冒泡到拖拽区，
  点着图标/文字也能拖窗；双击同样最大化。`data-tip` 交给页面的全局悬停提示，
  显示「N 篇 · M 类」（`app.js` 的 `updateBrandStat` 写入，挂在 `#brandMark` 上）。
  图标栏里原来那个 30px 品牌已删，同屏只留这一处。
- **最大化图标（单框 ↔ 还原双框）只信 `win_toggle_max` 的返回值会出错**：页面一刷新
  `body.win-max` 就丢，窗口还在最大化而图标退回单框；用 Win+↑ 最大化也根本不经过它。
  所以加了 `win_is_max`：`MaxState` 里有原 rect 或外框≈工作区（容 2px）即视为最大化，
  `shell-init.js` 在初始化时问一次。**改这条命令要同步三处**：`main.rs` 的实现、
  `generate_handler!` 列表、`permissions/window-controls.toml` 的 `commands.allow`，
  漏了 ACL 会静默拒绝。
