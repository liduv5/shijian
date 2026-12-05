# 拾笺桌面壳（Tauri，B 结构）

壳不含任何业务代码，只做三件事：起 node 服务（127.0.0.1:5173）、开 WebView2 窗口、托盘+单实例。
`app.js` / `style.css` / `server.js` 全部运行时从磁盘读——**改业务代码不需要重新打包本壳**。

## 一次性环境

1. Rust（stable-x86_64-pc-windows-msvc）：https://rustup.rs
2. VS 2022 Build Tools +「使用 C++ 的桌面开发」工作负载（含 Windows SDK）
3. WebView2 运行时（Win11 自带）、Node 18+

## 编译

```bash
cd shell/src-tauri
cargo build --release
# 产物：shell/src-tauri/target/release/shijian.exe
```

## 使用

- 把 exe 的桌面快捷方式建好即可；exe 必须留在仓库目录树内（向上查找 `拾笺/server.js`，最多 8 层）。
- 改业务代码：刷新窗口生效；改 `server.js`：托盘「重启服务」。
- 关窗 = 缩到托盘；托盘「退出」才会结束后台 node 服务。
- node 查找顺序（与 `拾笺/启动.vbs` 一致）：`拾笺/runtime/win/node.exe` → PATH →
  `%ProgramFiles%\nodejs` → `%LOCALAPPDATA%\Programs\nodejs` → WorkBuddy 内置 node。
