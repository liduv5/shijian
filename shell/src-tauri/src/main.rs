// 拾笺桌面壳（B 结构）：壳不含任何业务代码。
// 职责只有三件半：
//   1. 找到磁盘上的 拾笺/server.js，用 node 起本地服务（127.0.0.1:5173）
//   2. 开一个 WebView2 窗口指向该服务
//   3. 托盘（打开 / 重启服务 / 退出）+ 单实例
// 改 app.js / style.css → 刷新窗口即生效，无需重新打包；
// 改 server.js → 托盘「重启服务」即可；只有改壳本身才需要 cargo build。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, WebviewUrl, WebviewWindowBuilder,
};

const PORT: u16 = 5173;

/// 运行时判断是否 Windows 11（build 22000+）。
/// Mica/Acrylic 这类 DWM 背板只在 Win11 稳定可用；Win10 上透明窗口会露出未模糊的桌面。
#[cfg(windows)]
fn is_win11() -> bool {
    #[repr(C)]
    struct OsVersionInfoW {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        csd: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut OsVersionInfoW) -> i32;
    }
    unsafe {
        let mut info: OsVersionInfoW = std::mem::zeroed();
        info.size = std::mem::size_of::<OsVersionInfoW>() as u32;
        RtlGetVersion(&mut info) == 0 && info.build >= 22000
    }
}

#[cfg(not(windows))]
fn is_win11() -> bool {
    false
}

/// 给窗口挂系统磨砂背板。
/// Tauri 的 `Effect::Mica` / `Effect::Acrylic` 走旧的 SetWindowCompositionAttribute，
/// Win11 24H2+ 上会退化成纯灰，所以直接调 DWM：2 = DWMSBT_MAINWINDOW（Mica，取壁纸色调），
/// 3 = DWMSBT_TRANSIENTWINDOW（亚克力）。本机实测 3 是均匀灰 233、没有壁纸色，2 才有青色调，
/// 所以顺序是 Mica 优先、亚克力兜底。
#[cfg(windows)]
fn apply_backdrop(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE};
    let Ok(hwnd) = win.hwnd() else { return };
    // Tauri 返回 windows crate 的 HWND（newtype），windows-sys 收的是裸 *mut c_void
    let raw = hwnd.0;
    for kind in [2i32, 3i32] {
        let hr = unsafe {
            DwmSetWindowAttribute(
                raw,
                DWMWA_SYSTEMBACKDROP_TYPE as u32,
                &kind as *const i32 as *const core::ffi::c_void,
                std::mem::size_of::<i32>() as u32,
            )
        };
        if hr >= 0 {
            return;
        }
    }
}

#[cfg(not(windows))]
fn apply_backdrop(_win: &tauri::WebviewWindow) {}

/// 持有 node 子进程句柄；退出时由 Job Object 兜底清理。
struct Server(Mutex<Option<Child>>);

/// Windows Job Object 句柄（KILL_ON_JOB_CLOSE）：壳崩溃时 node 也会被带走，杜绝残留。
/// 句柄用 isize 存（Send）；传给 Win32 API 时再转回 *mut c_void。
#[cfg(windows)]
struct Job(Mutex<isize>);

fn main() {
    tauri::Builder::default()
        // 必须第一个注册：二次启动时把已有窗口拉到前台
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .manage(Server(Mutex::new(None)))
        .manage(Job(Mutex::new(0)))
        .setup(|app| {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .ok_or("无法定位壳 exe 所在目录")?;
            let project = find_server_dir(&exe_dir)
                .ok_or("找不到 拾笺/server.js —— 壳必须放在仓库目录树内（向上查找最多 8 层）")?;
            ensure_server(app.handle(), &project);
            // 代码建窗：必须带 --no-sandbox，否则 WebView2 初始化死锁（白屏）
            // shell=1 让前端启用磨砂样式（Edge PWA 路径不带这个参数）
            let url = format!("http://127.0.0.1:{PORT}/?shell=1");
            // 磨砂只在 Win11 开：Mica 会取壁纸色调；Win10 没有该背板，透明会露出未模糊的桌面
            let frosted = is_win11();
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse().unwrap()))
                .title("拾笺")
                // 宽度须 >980px CSS 断点，否则桌面三栏切换成手机顶栏+抽屉
                // 默认比例取当前使用中的 1088×620（≈1.755）
                .inner_size(1088.0, 620.0)
                .min_inner_size(1000.0, 560.0)
                .center()
                .transparent(frosted)
                .additional_browser_args("--no-sandbox");
            let win = builder.build()?;
            if frosted {
                apply_backdrop(&win);
            }
            create_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关窗 = 缩到托盘，后台服务继续跑；真正退出走托盘菜单
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("拾笺壳启动失败");
}

/// 从壳 exe 向上逐层找含 server.js 的目录（兼容 <根>/拾笺/server.js 与 <根>/server.js）。
fn find_server_dir(start: &Path) -> Option<PathBuf> {
    let mut dir = Some(start);
    for _ in 0..8 {
        let d = dir?;
        if d.join("server.js").is_file() {
            return Some(d.to_path_buf());
        }
        let inner = d.join("拾笺");
        if inner.join("server.js").is_file() {
            return Some(inner);
        }
        dir = d.parent();
    }
    None
}

/// node 查找顺序与 拾笺/启动.vbs 保持一致：
/// runtime\win → PATH → ProgramFiles / LocalAppData → WorkBuddy 内置 node（取最新版本号目录）。
fn find_node(project: &Path) -> Option<PathBuf> {
    let mut p = project.join("runtime").join("win").join("node.exe");
    if p.is_file() {
        return Some(p);
    }
    if let Ok(path) = std::env::var("PATH") {
        for seg in path.split(';') {
            let seg = seg.trim();
            if seg.is_empty() {
                continue;
            }
            p = PathBuf::from(seg).join("node.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(base) = std::env::var("ProgramFiles") {
        p = PathBuf::from(base).join("nodejs").join("node.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(base) = std::env::var("LOCALAPPDATA") {
        p = PathBuf::from(base).join("Programs").join("nodejs").join("node.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let versions = PathBuf::from(&home).join(".workbuddy").join("binaries").join("node").join("versions");
        if versions.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&versions) {
                let mut latest = None;
                for e in entries.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    if e.path().join("node.exe").is_file()
                        && latest.as_ref().map(|l: &String| name.as_str() > l.as_str()).unwrap_or(true)
                    {
                        latest = Some(name);
                    }
                }
                if let Some(l) = latest {
                    p = versions.join(l).join("node.exe");
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

/// 服务健康探测：与 拾笺/启动.vbs 的 ServerAlreadyRunning 一致（/api/state 返回 200）。
fn server_alive() -> bool {
    let addr = format!("127.0.0.1:{PORT}");
    let Ok(mut s) = TcpStream::connect_timeout(&addr.parse().unwrap(), Duration::from_millis(400)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_millis(800)));
    if s.write_all(b"GET /api/state HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let n = match s.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return false,
    };
    let head = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
    head.starts_with("http/1.0 200") || head.starts_with("http/1.1 200")
}

/// 服务没起就拉起 node 并等待就绪；已起则复用（server.js 自带 ALREADY_RUNNING 保护）。
fn ensure_server(app: &tauri::AppHandle, project: &Path) {
    if server_alive() {
        return;
    }
    let Some(node) = find_node(project) else {
        show_error_window(app, "找不到 Node.js。请安装 Node 18+，或把 node.exe 放到 拾笺\\runtime\\win\\node.exe。");
        return;
    };
    let server_js = project.join("server.js");
    let mut cmd = Command::new(&node);
    cmd.arg(&server_js).current_dir(project);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match cmd.spawn() {
        Ok(child) => {
            #[cfg(windows)]
            bind_job(app, &child);
            *app.state::<Server>().0.lock().unwrap() = Some(child);
        }
        Err(e) => {
            show_error_window(app, &format!("启动本地服务失败：{e}\nnode = {}", node.display()));
            return;
        }
    }
    // 等服务就绪（最多 20 秒），再开窗
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if server_alive() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    show_error_window(app, "本地服务未能就绪（127.0.0.1:5173）。请查看拾笺目录下的日志或稍后重试。");
}

/// 托盘「重启服务」：杀 node → 重新拉起 → 刷新窗口。
fn restart_server(app: &tauri::AppHandle) {
    let project = {
        let exe_dir = std::env::current_exe().unwrap();
        find_server_dir(exe_dir.parent().unwrap())
    };
    if let Some(state) = app.try_state::<Server>() {
        if let Some(child) = state.0.lock().unwrap().take() {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Some(p) = project {
        ensure_server(app, &p);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.eval("location.reload()");
        }
    }
}

fn create_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开拾笺", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "重启服务", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出（同时结束后台服务）", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &restart, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("拾笺")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            "restart" => restart_server(app),
            "quit" => {
                if let Some(state) = app.try_state::<Server>() {
                    if let Some(mut child) = state.0.lock().unwrap().take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.destroy();
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

fn show_error_window(app: &tauri::AppHandle, msg: &str) {
    let html = format!(
        "data:text/html;charset=utf-8,<meta charset=utf-8><body style='font-family:system-ui;background:#f4f3ef'><h1>拾笺启动失败</h1><p>{}</p></body>",
        msg.replace('"', "'").replace('<', "&lt;")
    );
    let _ = WebviewWindowBuilder::new(app, "err", WebviewUrl::External(html.parse().unwrap()))
        .title("拾笺 · 启动失败")
        .inner_size(560.0, 260.0)
        .center()
        .build();
}

/// 把 node 子进程挂进 KILL_ON_JOB_CLOSE 的 Job Object。
#[cfg(windows)]
fn bind_job(app: &tauri::AppHandle, child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    let state = app.state::<Job>();
    let mut h = state.0.lock().unwrap();
    if *h == 0 {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if !job.is_null() {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                *h = job as isize;
            }
        }
    }
    if *h != 0 {
        unsafe {
            AssignProcessToJobObject(*h as *mut core::ffi::c_void, child.as_raw_handle() as *mut core::ffi::c_void);
        }
    }
}
