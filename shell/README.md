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
- 窗口 `transparent(true)` + `Effect::Mica`（不再用 Acrylic：Win11 24H2+ 上实测退化成纯灰背板）。
  只用 `is_win11()` 守卫（`RtlGetVersion` build ≥ 22000）；Win10 保持不透明，避免露出未模糊的桌面。
- 颜色只改 `拾笺/public/style.css` 末尾的 `--frost-chrome` / `--frost-main`（以下方两行现值为准）：
  `.34 / .44`（浅色）、`.46 / .58`（深色）。侧栏与编辑区透出壁纸色调，卡片保持实白保证正文可读。
- `.sync-panel` / `.modal` 另加 `backdrop-filter: blur(18px)`，模糊的是应用自身内容。
- Edge PWA 不带 `?shell=1`，视觉与旧版完全一致。
