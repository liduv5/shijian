// 拾笺桌面壳（B 结构）：壳不含任何业务代码。
// 职责只有三件半：
//   1. 找到磁盘上的 拾笺/server.js，用 node 起本地服务（127.0.0.1:5173）
//   2. 开一个 WebView2 窗口指向该服务
//   3. 托盘（打开 / 重启服务 / 退出）+ 单实例
// 2026-12-13 用户改回：关窗只隐藏到托盘，node 服务继续跑；托盘右键「退出」
// 才彻底结束应用与所有拾笺进程。仍然没有任何开机自启。
// 改 app.js / style.css → 刷新窗口即生效，无需重新打包；
// 改 server.js → 托盘「重启服务」即可；只有改壳本身才需要 cargo build。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewUrl, WebviewWindowBuilder,
};

const PORT: u16 = 5173;

/// 自绘托盘菜单是否处于显示状态。菜单窗口 `.focusable(false)` 后不会拿到系统
/// 焦点，原来的 Focused(false) 收起法失效；改用全局轮询「左键按下且落点在菜单
/// 矩形外」来收起。这样既不抢焦点（托盘溢出面板不会被迫消失），点外部仍能收。
static TRAY_MENU_OPEN: AtomicBool = AtomicBool::new(false);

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
/// 3 = DWMSBT_TRANSIENTWINDOW（亚克力，壁纸原色 + 弱模糊）。
///
/// 顺序是**Mica 优先**（2026-12-06 晚用户改选，推翻当天中午的亚克力优先）：
/// 3 确实是高透明有色玻璃（左栏实测 RGB(173,201,209)，壁纸的蓝绿斑块会直接透出来），
/// 好看但不适合阅读为主的应用——底比 Mica 暗约 40 级、带青绿色相，长时间看正文累眼。
/// Mica 只取壁纸色调、不提透明、底更亮更中性，作为内容型软件的默认背板更稳妥。
/// 3 留作兜底（万一某台机器没有 Mica）。前端 Acrylic 专用配色因此默认不生效，
/// 见 style.css 里 html.bd-acrylic 段（休眠分支，别删，切回亚克力只改这里的顺序）。
/// 早前记的「3 = 均匀灰 233」是 Tauri `Effect::Acrylic` 那条路径的现象，别混为一谈。
#[cfg(windows)]
fn apply_backdrop(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_SYSTEMBACKDROP_TYPE,
        DWMWA_WINDOW_CORNER_PREFERENCE,
    };
    let Ok(hwnd) = win.hwnd() else { return };
    // Tauri 返回 windows crate 的 HWND（newtype），windows-sys 收的是裸 *mut c_void
    let raw = hwnd.0;
    // 无边框窗口得自己讨圆角：DWMWA_WINDOW_CORNER_PREFERENCE(33) = 2 (DWMWCP_ROUND)。
    // 不设就是直角，Mica 背板会方方正正怼到屏幕角上。
    let round = 2i32;
    unsafe {
        DwmSetWindowAttribute(
            raw,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &round as *const i32 as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
    }
    // 去掉 DWM 给窗口画的那一圈 1px 边框。
    //
    // 这条线一直都有，不是改背板改出来的（2026-12-06 21:10 用户指"边框有线条"后实测确认）：
    // 位置在**客户区外侧**那一列，CSS 碰不到；本机 Win11 实测色 #B3B3B3（亮度 179），
    // 150% 缩放下占 2 个物理像素，左/上/右/下四条边都连续。之前在 Win10 上量到的
    // 1px #5B6064 深线是同一个东西（Win10 的 DWM 用更深的默认色），当时归因成
    // "Win11 被 Mica 圆角吸收所以看不见"——错的，只是中灰在白底上不刺眼。
    //
    // 因果验证：设为 DWMWA_COLOR_DEFAULT(0xFFFFFFFF) 线回来(179,179,179)；
    // 设为红色 0x000000FF 线变纯红(255,0,0)；设为 DWMWA_COLOR_NONE(0xFFFFFFFE) 线消失，
    // 内容像素一列不动（圆角、缩放热区都不受影响）。
    // 属性 34 是 Win11 22000+ 才有，Win10 上会被忽略 —— 那条路仍用 SetWindowRgn 兜底。
    let no_border = DWMWA_COLOR_NONE;
    unsafe {
        DwmSetWindowAttribute(
            raw,
            DWMWA_BORDER_COLOR as u32,
            &no_border as *const u32 as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }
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

/// Win10 专用：把窗口可见区域**精确**收到客户区，去掉外面那圈 1px 深灰边框。
///
/// 成因：tao 建无边框窗时只摘 WS_CAPTION、**保留 WS_THICKFRAME**（缩放要靠它），
/// Win10 的 DWM 会给这种窗口画一圈 1px 边框（实测 #5B6064）。它在客户区**外面**，
/// CSS 碰不到；`DWMWA_BORDER_COLOR(34)` 又是 Win11 22000+ 才有的属性（Win10 忽略），
/// 所以只能用 `SetWindowRgn` 把窗口区域收到客户区。
///
/// **关键坑：非客户区四边不对称。** 早前按 (外框-客户区)/2 四边均分，办公电脑
/// （内容区 1088×620、窗口 1090×622 → 差 2）算出 dx=dy=1，区域从 y=1 开始、到
/// y=621 结束（不含）：左边 x=0 那列裁掉了、右边 x=1089 也裁掉了，但底部实际是
/// **bottom=2**（top=0），线压在 y=620 这行、正好落在区域内 → 用户看到「左右去了、
/// 下方还有边线」，同时顶部还白切了 1px 内容。
///
/// 所以改用 `ClientToScreen` 取客户区真实左上角，四边各算各的，区域恒等于客户区。
/// 代价：窗口最外那 1px 不再属于窗口，边缘缩放热区退到 4px 内（tao 的命中测试
/// 是自己在 WM_NCHITTEST 里按 SM_CXFRAME 算的，不依赖这个区域）。
#[cfg(windows)]
fn clip_system_border(hwnd_raw: *mut core::ffi::c_void, tag: &str) {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        ClientToScreen, CreateRectRgn, RedrawWindow, SetWindowRgn, RDW_ALLCHILDREN, RDW_FRAME,
        RDW_INVALIDATE, RDW_UPDATENOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetClientRect, GetWindowRect};
    if hwnd_raw.is_null() {
        return;
    }
    unsafe {
        let mut wr: RECT = std::mem::zeroed();
        let mut cr: RECT = std::mem::zeroed();
        // 客户区左上角在窗口坐标系里的位置：用屏幕坐标相减，不假设对称
        let mut origin = POINT { x: 0, y: 0 };
        if GetWindowRect(hwnd_raw, &mut wr) == 0
            || GetClientRect(hwnd_raw, &mut cr) == 0
            || ClientToScreen(hwnd_raw, &mut origin) == 0
        {
            return;
        }
        let win_w = wr.right - wr.left;
        let win_h = wr.bottom - wr.top;
        let (cw, ch) = (cr.right - cr.left, cr.bottom - cr.top);
        if cw <= 0 || ch <= 0 || win_w <= 0 || win_h <= 0 {
            return;
        }
        let left = origin.x - wr.left;
        let top = origin.y - wr.top;
        let ncx = win_w - cw;
        let ncy = win_h - ch;
        /* shadow=false 之后（2026-12-06 晚定案）：tao 的 WM_NCCALCSIZE 直接返回 0，
           客户区与窗口矩形等大 → 外面没有任何能画边框的区域，SetWindowRgn 无事可做。
           这时候提前返回：不再碰窗口区域（每次 SetWindowRgn 都会整窗重绘、闪一下），
           顺手写一行日志 —— 下一轮办公电脑的 shell.log 里看到 `nc=0 无需裁边`
           就能确认这条分支真的生效了（同一组尺寸只写一次，看门狗不刷屏）。 */
        if ncx <= 0 && ncy <= 0 {
            let key = (win_w, win_h, cw, ch);
            let mut last = LAST_ZERO.lock().unwrap_or_else(|e| e.into_inner());
            if *last != Some(key) {
                *last = Some(key);
                clip_log(&format!(
                    "[{tag}] nc=0 无需裁边 win={win_w}x{win_h} client={cw}x{ch}"
                ));
            }
            return;
        }
        // DWM 认定的"可见窗口"边界（不含可缩放窗口那圈不可见的热区），
        // 用于对照"线画在哪"：诊断日志里带上它的相对偏移。
        let (mut vis, mut vx, mut vy) = (std::mem::zeroed::<RECT>(), 0, 0);
        let vis_ok = windows_sys::Win32::Graphics::Dwm::DwmGetWindowAttribute(
            hwnd_raw,
            9u32, // DWMWA_EXTENDED_FRAME_BOUNDS
            &mut vis as *mut RECT as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        ) >= 0;
        if vis_ok {
            vx = vis.left - wr.left;
            vy = vis.top - wr.top;
        }
        /* 幻影测量闸（2026-12-06 办公电脑实测）：窗口刚建好、样式与 DPI 还没在
           消息队列里落地时，GetClientRect 报的仍是「标准可缩放窗口」的客户区 ——
           非客户区四边各 8px（合计 16）。无标题栏窗口不可能有这么大的非客户区，
           一旦照它裁，窗口四周/右缘就会被削掉一圈，露出桌面。
           所以超过 6px 一律判为"还没稳定"，不应用，交给看门狗下一轮再算。
           （实测稳定值是 left=1 / right=1 / top=0 / bottom=2，合计 2~3。） */
        /* 幻影测量闸：判据必须跟着 DPI 走，不能写死。
           实测（本机 150%）：outer 1654x943 / client 1632x930 → 非客户区 22x13
           （左 11 / 右 11 / 上 2 / 下 11）；办公电脑 100% 是 16x8。两者都是**真实值**
           —— 那是可缩放窗口的不可见边框（SM_CXSIZEFRAME + SM_CXPADDEDBORDER），
           不是测量错误。之前写死 6 把办公电脑那台的 16x8 也当成"未稳定"废弃，
           结果区域一次都没应用上，白边没了、黑线全回来了（2026-12-06 实测）。
           现在按系统边框宽度算上限：2×边框 + 4。100% → 20，150% → 28。
           真正离谱的值（比如两倍于此）仍然会被挡住。 */
        let frame = {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GetSystemMetrics, SM_CXPADDEDBORDER, SM_CXSIZEFRAME,
            };
            (GetSystemMetrics(SM_CXSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER)) as i32
        };
        let limit = frame * 2 + 4;
        if (ncx > limit || ncy > limit) && !clip_gate_disabled() {
            let bad = (win_w, win_h, cw, ch);
            let mut last = LAST_BAD.lock().unwrap_or_else(|e| e.into_inner());
            if *last != Some(bad) {
                *last = Some(bad);
                clip_log(&format!(
                    "[{tag}] 弃用未稳定客户区 win={win_w}x{win_h} client={cw}x{ch} nc={ncx}x{ncy} vis=({vx},{vy})"
                ));
            }
            return;
        }
        // 区域 = 客户区本身（四边外的非客户区一律不画）；区域恰好等于整窗时，
        // 这行等价于"不裁"，最大化后不需要额外清区域。
        //
        // 去重：SetWindowRgn 每调一次都会整窗重绘（页面加载、看门狗、尺寸变化都会
        // 再调），区域没变就别碰，否则会看到闪一下。
        let key = (left, top, left + cw, top + ch);
        {
            let mut last = LAST_RGN.lock().unwrap_or_else(|e| e.into_inner());
            if *last == Some(key) {
                return;
            }
            *last = Some(key);
        }
        let rgn = CreateRectRgn(left, top, left + cw, top + ch);
        if rgn.is_null() {
            return;
        }
        // SetWindowRgn 成功时接管区域所有权（不要自己 DeleteObject）；
        // 重画标志给 1，否则要等下一次重绘才擦掉旧边框。
        SetWindowRgn(hwnd_raw, rgn, 1);
        /* 区域一变就强制整窗连非客户区一起重画一次。
           办公电脑那轮的"只有右侧一条白、刷新页面无效、拖一下窗口就恢复"
           就是典型的"区域换了但 DWM 只重画了一部分"—— 拖窗口会触发系统整
           窗重绘，所以拖完就好。这里主动做掉，不必等用户去拖。 */
        RedrawWindow(
            hwnd_raw,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_FRAME | RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW,
        );
        let (right, bottom) = (left + cw, top + ch);
        clip_log(&format!(
            "[{tag}] 应用区域 ({left},{top})-({right},{bottom}) win={win_w}x{win_h} client={cw}x{ch} vis=({vx},{vy})-({},{})",
            vis.right - wr.left,
            vis.bottom - wr.top
        ));
    }
}

#[cfg(not(windows))]
fn clip_system_border(_hwnd: *mut core::ffi::c_void, _tag: &str) {}

#[cfg(windows)]
fn clip_gate_disabled() -> bool {
    static V: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *V.get_or_init(|| std::env::var("SHIJIAN_CLIP_ANY").is_ok())
}

/// 裁边诊断日志，追加到 exe 同目录的 `shell.log`（`bin/` 已 gitignore）。
/// 只在「真的应用了新区域」或「测量特征变化被弃用」时写，看门狗轮询不会刷屏。
#[cfg(windows)]
fn clip_log(msg: &str) {
    use std::io::Write;
    let path = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("shell.log")))
        .unwrap_or_else(|| std::path::PathBuf::from("shell.log"));
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{msg}");
    }
}

/// 裁边状态：主窗 HWND（0 = 不裁）。Win11 那条路（有背板）不写这个值。
static EDGE_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// 上一次设过的区域（窗口坐标 left/top/right/bottom）。
///
/// 为什么要有它：`clip_system_border` 会被很多地方调用（启动首帧、页面加载、
/// 看门狗轮询、窗口尺寸/位置变化）；`SetWindowRgn` 每次都会让窗口整块重绘，
/// 区域没变还调就会闪。先比一遍，相同直接返回。
static LAST_RGN: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);

/// 上一次被判为「客户区还没稳定」的那组测量值，用来给日志去重。
static LAST_BAD: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);

/// 上一次「非客户区已经是 0（shadow 关掉了）」那组尺寸，用来给日志去重。
static LAST_ZERO: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);

#[cfg(windows)]
fn clip_win_border(win: &tauri::WebviewWindow, tag: &str) {
    let Ok(hwnd) = win.hwnd() else { return };
    EDGE_HWND.store(hwnd.0 as isize, std::sync::atomic::Ordering::Relaxed);
    clip_system_border(hwnd.0, tag);
}

#[cfg(not(windows))]
fn clip_win_border(_win: &tauri::WebviewWindow, _tag: &str) {}

/// 持有 node 子进程句柄；退出时由 Job Object 兜底清理。
struct Server(Mutex<Option<Child>>);

/// Windows Job Object 句柄（KILL_ON_JOB_CLOSE）：壳崩溃时 node 也会被带走，杜绝残留。
/// 句柄用 isize 存（Send）；传给 Win32 API 时再转回 *mut c_void。
#[cfg(windows)]
struct Job(Mutex<isize>);

/// 最大化前的窗口位置与尺寸（物理像素），用于「还原」。
struct MaxState(Mutex<Option<(i32, i32, u32, u32)>>);

/// 自绘标题栏的三个窗口按钮。用自定义 command 而不是 window 插件命令：
/// 前者不受 capabilities 权限表约束，少一处配置漂移。
/// 前端在 shell-init.js 里以 __TAURI_INTERNALS__.invoke('win_min') 调用。
#[tauri::command]
fn win_min(w: tauri::WebviewWindow) {
    let _ = w.minimize();
}

/// 最大化 / 还原。
/// 不能用 tao 的 maximize()：无边框窗口是 WS_POPUP，系统按「整屏」最大化，
/// 窗口会伸到任务栏底下（实测 rect 底 1030 vs 工作区底 1008，最后一行内容被任务栏切掉）。
/// 所以自己铺满工作区，并记住原 rect 供还原。返回值 = 是否处于铺满态，前端据此换图标。
#[tauri::command]
fn win_toggle_max(w: tauri::WebviewWindow, st: tauri::State<'_, MaxState>) -> bool {
    let mut slot = st.0.lock().unwrap();
    if let Some((x, y, ww, hh)) = slot.take() {
        let _ = w.set_size(tauri::PhysicalSize::new(ww, hh));
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        return false;
    }
    let Some(mon) = w.current_monitor().ok().flatten() else { return false };
    let wa = mon.work_area();
    /* set_size 设的是客户区（inner），而 work_area 是外框物理尺寸。
       无边框窗口的 DWM 边框扩展约 11px/边，不扣掉的话 outer 会比屏幕多出 22×13，
       右下角又伸到工作区外面。先量一次当前窗口的 outer−inner 差值再抵扣。 */
    let (mut fx, mut fy) = (0u32, 0u32);
    if let (Ok(o), Ok(i)) = (w.outer_size(), w.inner_size()) {
        fx = o.width.saturating_sub(i.width);
        fy = o.height.saturating_sub(i.height);
    }
    if let (Ok(pos), Ok(sz)) = (w.outer_position(), w.inner_size()) {
        *slot = Some((pos.x, pos.y, sz.width, sz.height));
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(wa.position.x, wa.position.y));
    let _ = w.set_size(tauri::PhysicalSize::new(
        wa.size.width.saturating_sub(fx),
        wa.size.height.saturating_sub(fy),
    ));
    true
}

/// 走 close() 而不是 destroy()：命中 on_window_event 里的 CloseRequested，
/// 行为与点系统关闭按钮一致——隐藏到托盘，node 服务继续跑。
#[tauri::command]
fn win_close(w: tauri::WebviewWindow) {
    let _ = w.close();
}

/// 拖拽标题栏。不用 data-tauri-drag-region 的内建实现，改成自己发命令：
/// 内建路径依赖初始化脚本注入，出问题不好定位；走 command 至少报错能看见。
#[tauri::command]
fn win_drag(w: tauri::WebviewWindow) {
    let _ = w.start_dragging();
}

/// 当前是否处于最大化，供前端在页面加载/刷新后恢复按钮图标（单框 ↔ 还原双框）。
/// 之前只靠 win_toggle_max 的返回值，刷新一次 class 就丢，图标会退回单框；
/// 而且用户用 Win+↑ 或拖到屏幕顶端最大化时也不经过那个返回值。
/// 判定以 Rust 侧状态为准：原 rect 还在 MaxState 里 = 我们自己铺的工作区；
/// 否则比一次外框与工作区尺寸，容 2px（系统最大化也认）。
#[tauri::command]
fn win_is_max(w: tauri::WebviewWindow, st: tauri::State<'_, MaxState>) -> bool {
    if st.0.lock().map(|s| s.is_some()).unwrap_or(false) {
        return true;
    }
    let Some(mon) = w.current_monitor().ok().flatten() else { return false };
    let wa = mon.work_area();
    match (w.outer_position(), w.outer_size()) {
        (Ok(p), Ok(s)) => {
            (p.x - wa.position.x).abs() <= 2
                && (p.y - wa.position.y).abs() <= 2
                && (s.width as i32 - wa.size.width as i32).abs() <= 2
                && (s.height as i32 - wa.size.height as i32).abs() <= 2
        }
        _ => false,
    }
}

/// 读回当前背板类型，供前端决定是否启用 Acrylic 专用配色。
/// 返回值：0 = 无背板（Win10 或调用失败），2 = Mica，3 = 亚克力。
/// 前端只在 3 时加 `html.bd-acrylic`：Acrylic 底是壁纸原色、更暗，配色要另算一套；
/// Mica 和不透明兜底仍用原值，否则 Win10 上卡片会和白底糊成一片。
#[tauri::command]
fn win_backdrop(w: tauri::WebviewWindow) -> i32 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE};
        if let Ok(hwnd) = w.hwnd() {
            let mut kind: i32 = 0;
            let hr = unsafe {
                DwmGetWindowAttribute(
                    hwnd.0,
                    DWMWA_SYSTEMBACKDROP_TYPE as u32,
                    &mut kind as *mut i32 as *mut core::ffi::c_void,
                    std::mem::size_of::<i32>() as u32,
                )
            };
            if hr >= 0 {
                return kind;
            }
        }
    }
    0
}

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
        .manage(MaxState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![win_min, win_toggle_max, win_close, win_drag, win_is_max, tray_open, tray_restart, tray_quit, win_backdrop])
        .setup(|app| {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .ok_or("无法定位壳 exe 所在目录")?;
            let project = find_server_dir(&exe_dir)
                .ok_or("找不到 拾笺/server.js —— 壳必须放在仓库目录树内（向上查找最多 8 层）")?;
            ensure_server(app.handle(), &project);
            // 磨砂只在 Win11 开：Mica 会取壁纸色调；Win10 没有该背板，透明会露出未模糊的桌面
            // SHIJIAN_FORCE_NOFROST=1 可在 Win11 上强制走 Win10 那条不透明路径，
            // 用来复现/验证裁边逻辑（本机是 Win11，否则那条分支永远跑不到）。
            let frosted = is_win11() && std::env::var("SHIJIAN_FORCE_NOFROST").is_err();
            // 代码建窗：必须带 --no-sandbox，否则 WebView2 初始化死锁（白屏）
            // shell=1 让前端启用磨砂样式（Edge PWA 路径不带这个参数）
            // frost=1/0 告诉前端要不要套磨砂配色：Win10 没有 Mica，窗口是不透明白底，
            // 再叠 10%~24% 白就是白叠白（整屏纯白扁平，2026-12-06 办公电脑实测）。
            // 这个判断必须在建窗前定下来（放在 URL 里，前端同步上类，不会闪一下）。
            let url = format!(
                "http://127.0.0.1:{PORT}/?shell=1&frost={}",
                if frosted { 1 } else { 0 }
            );
            // 初始尺寸按主显示器**工作区比例**算，而不是写死逻辑像素。
            //
            // 为什么：`inner_size` 收的是逻辑像素，会被 DPI 缩放二次放大。本机
            // （1920×1080 @150%，逻辑工作区 1280×672）下 1088×620 折成物理 1632×930，
            // 占工作区 85%×92%，观感是"几乎铺满、正合适"；同一份 1088×620 拿到
            // 办公电脑（100% 缩放）就只有物理 1088×620，只占 56%，明显偏小
            // （2026-12-06 用户反馈）。所以改成"工作区逻辑尺寸 × 本机实测占比"，
            // 换机器时铺满程度一致。两个比例就是本机 1088/1280 与 620/672。
            const INIT_W_RATIO: f64 = 0.85;
            const INIT_H_RATIO: f64 = 0.923;
            let (mut init_w, mut init_h) = (1088.0f64, 620.0f64);
            if let Ok(Some(mon)) = app.primary_monitor() {
                let scale = mon.scale_factor();
                let wa = mon.work_area();
                if scale > 0.0 {
                    let logical_w = wa.size.width as f64 / scale;
                    let logical_h = wa.size.height as f64 / scale;
                    // 工作区已排除任务栏；太小（或拿到怪值）就退回 1088×620
                    if logical_w >= 800.0 && logical_h >= 600.0 {
                        init_w = (logical_w * INIT_W_RATIO).round();
                        init_h = (logical_h * INIT_H_RATIO).round();
                    }
                }
            }
            // 最小尺寸跟着下调：三栏布局要求 >980 逻辑像素，所以下限仍是 1000×560；
            // 但要是算出来的初始尺寸本来就比它小（极窄屏），别把初始值硬撑大。
            let (min_w, min_h) = (init_w.min(1000.0), init_h.min(560.0));
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse().unwrap()))
                .title("拾笺")
                // 无系统标题栏：那行「图标 + 拾笺」无法单独去掉（清空 WM_SETICON 只会
                // 退回系统默认占位图标），只能整条自绘。标题栏由 index.html 的
                // .titlebar 提供（拖拽区 + 最小化/最大化/关闭），见 shell-init.js。
                .decorations(false)
                // 宽度须 >980px CSS 断点，否则桌面三栏切换成手机顶栏+抽屉
                .inner_size(init_w, init_h)
                .min_inner_size(min_w, min_h)
                .center()
                /* shadow 只给 Win11（frosted）—— 这是「黑线」的**真正源头**。
                   Tauri 文档原话：`true` will make undecorated window have a
                   1px white border, and on Windows 11, it will have a rounded corners。
                   机制在 tao 里：带 shadow 的窗口，WM_NCCALCSIZE 会按
                   `calculate_window_insets` 给客户区四边各留一圈投影位
                   （100% 下 8px/边 → 非客户区 16×8；150% 下 11px → 22×13），
                   DWM 就在那圈里画 1px 深灰边框。之前几轮拿 SetWindowRgn 去
                   「裁掉」它，等于在框外面削苹果：裁到就白边、裁不到就黑线，
                   还要跟时机打架（create / page-load / 看门狗）。
                   置 false 后 tao 直接 `return 0`（源码注释原文：
                   "return 0 here to make the window borderless"）→ 客户区与
                   窗口矩形等大 → 外面没有可画的框，线从根上没了。
                   代价：Win10 失去窗口投影（本来就被 SetWindowRgn 裁掉了，
                   用户已确认优先去线）。Win11 保持 true：圆角也靠它。 */
                .shadow(frosted)
                .transparent(frosted);
            /* Win10（无 frost）把窗口背景设成页面底色 #EEF2F6。
               万一区域哪天算得比内容小（窗口被系统改尺寸、我们又还没重算），
               露出来的那条缝会是这个颜色，而不是刺眼的纯白 —— 观感上等于不存在。
               Win11 是透明窗 + Mica，不能设（会盖住背板）。 */
            if !frosted {
                builder = builder.background_color(tauri::window::Color(238, 242, 246, 255));
            }
            let builder = builder
                // 页面每次加载完都重算一次裁边区域（这是能自动收敛的最后一环：
                // 页面加载 = WebView2 首帧呈现，此时窗口样式与 DPI 一定已落地）。
                .on_page_load(|_webview, _payload| {
                    #[cfg(windows)]
                    {
                        let raw = EDGE_HWND.load(std::sync::atomic::Ordering::Relaxed)
                            as *mut core::ffi::c_void;
                        if !raw.is_null() {
                            clip_system_border(raw, "page-load");
                        }
                    }
                })
                .additional_browser_args("--no-sandbox");
            let win = builder.build()?;
            if frosted {
                apply_backdrop(&win);
            } else {
                // Win10：把窗口外那圈 1px 深灰边框裁掉
                clip_win_border(&win, "create");
                /* 看门狗：不依赖任何一个事件时机。
                   之前几轮都栽在「某个时刻算出来是错的」上 —— 建窗太早（非客户区
                   还是标准窗口的 8px）、页面加载太晚或根本没触发、窗口被系统改了
                   尺寸又没发 Resized（办公电脑实测：只有右侧一条白、刷新页面无效、
                   拖一下窗口就好 = 区域没重算，系统整窗重绘后才对）。
                   与其继续找"哪个时机对"，不如让它自己收敛：前 20 秒每 250ms
                   比一次，之后每 2 秒一次，永远。clip 内部有去重，值没变就只做
                   几次 Win32 查询，不重绘、不闪、开销可忽略。 */
                let w = win.clone();
                std::thread::spawn(move || {
                    let start = std::time::Instant::now();
                    loop {
                        let ms = if start.elapsed().as_secs() < 20 { 250 } else { 2000 };
                        std::thread::sleep(std::time::Duration::from_millis(ms));
                        clip_win_border(&w, "watchdog");
                    }
                });
            }
            // 自绘托盘菜单窗口：无边框 + 透明 + 置顶 + 不进任务栏，初始隐藏。
            // 2026-12-13 改：窗口矩形=卡片本身，DWM transient 背板做真实磨砂
            // （透明 WebView2 里 CSS backdrop-filter 不生效，实测背景文字清晰透出）。
            // focusable(false)：不抢托盘溢出面板的焦点，两者一起留存/一起消失。
            WebviewWindowBuilder::new(app, "traymenu", WebviewUrl::App("traymenu.html".into()))
                .title("拾笺菜单")
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(true)
                .focusable(false)
                .inner_size(172.0, 172.0)
                .visible(false)
                .additional_browser_args("--no-sandbox")
                .build()?;
            // 磨砂必须靠 DWM transient 背板：透明 WebView2 里 CSS backdrop-filter
            // 不生效（实测背景文字清晰透出）。背板只铺窗口矩形=卡片本身，卡片外无底色。
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("traymenu") {
                if let Ok(hwnd) = w.hwnd() {
                    use windows_sys::Win32::Graphics::Dwm::{
                        DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_WINDOW_CORNER_PREFERENCE,
                    };
                    let raw = hwnd.0;
                    // WS_BORDER 的清理必须等 show() 之后，见 show_tray_menu()。
                    if frosted {
                        let round = 2i32; // 系统圆角裁窗口：卡片外就是桌面，不留透明三角
                        let kind = 3i32; // transient window（亚克力）
                        unsafe {
                            DwmSetWindowAttribute(raw, DWMWA_WINDOW_CORNER_PREFERENCE as u32, &round as *const i32 as *const core::ffi::c_void, 4);
                            DwmSetWindowAttribute(raw, DWMWA_SYSTEMBACKDROP_TYPE as u32, &kind as *const i32 as *const core::ffi::c_void, 4);
                        }
                    }
                }
            }
            // 点外部收起：菜单 focusable(false) 不抢焦点，Focused(false) 不会来；
            // 改轮询全局左键 + 落点是否在菜单矩形内（矩形外即收起）。
            {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    let mut was_down = false;
                    loop {
                        std::thread::sleep(std::time::Duration::from_millis(30));
                        if !TRAY_MENU_OPEN.load(Ordering::Relaxed) { was_down = false; continue; }
                        #[cfg(windows)]
                        {
                            use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
                            use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect};
                            use windows_sys::Win32::Foundation::POINT;
                            unsafe {
                                let down = (GetAsyncKeyState(0x01) as u16 & 0x8000) != 0;
                                if !down { was_down = false; continue; }
                                if was_down { continue; } // 只认按下沿，避免拖动连发
                                was_down = true;
                                let mut pt = POINT { x: 0, y: 0 };
                                GetCursorPos(&mut pt);
                                if let Some(m) = app_handle.get_webview_window("traymenu") {
                                    if let Ok(hwnd) = m.hwnd() {
                                        let mut r = std::mem::zeroed();
                                        GetWindowRect(hwnd.0, &mut r);
                                        let inside = pt.x >= r.left && pt.x <= r.right
                                            && pt.y >= r.top && pt.y <= r.bottom;
                                        if !inside {
                                            let _ = m.hide();
                                            TRAY_MENU_OPEN.store(false, Ordering::Relaxed);
                                        }
                                    }
                                }
                            }
                        }
                    }
                });
            }
            create_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关窗 = 隐藏到托盘，服务继续跑；真正退出走托盘菜单的「退出」。
            // 2026-12-13 用户改回：要保留状态栏图标，右键退出才全清。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            // 尺寸/位置/DPI/焦点变化都重算一次。尺寸变化是最常见的漏点（拖窗口
            // 边缘、最大化还原）；位置与焦点是为了覆盖"系统窗口管理器在移动或
            // 激活时重排了框"的情形 —— 办公电脑实测拖一下窗口边框才好，就是这条。
            #[cfg(windows)]
            match event {
                tauri::WindowEvent::Resized(_) => {
                    let raw = EDGE_HWND.load(std::sync::atomic::Ordering::Relaxed)
                        as *mut core::ffi::c_void;
                    if !raw.is_null() {
                        clip_system_border(raw, "resized");
                    }
                }
                tauri::WindowEvent::Moved(_) => {
                    let raw = EDGE_HWND.load(std::sync::atomic::Ordering::Relaxed)
                        as *mut core::ffi::c_void;
                    if !raw.is_null() {
                        clip_system_border(raw, "moved");
                    }
                }
                tauri::WindowEvent::Focused(true) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                    // 注意：这里只能用 EDGE_HWND（Win10 裁边分支才写它）。
                    // 走 clip_win_border 会把 Win11 那台也拉进裁边路径，切掉圆角。
                    let raw = EDGE_HWND.load(std::sync::atomic::Ordering::Relaxed)
                        as *mut core::ffi::c_void;
                    if !raw.is_null() {
                        clip_system_border(raw, "focus-dpi");
                    }
                }
                _ => {}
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

/// 端口上是不是拾笺：读 /api/service-info，响应体里同时出现 build 与 dir 两个字段才算。
/// 判据与 停止.ps1、server.js 的 probeShijian 一致 —— 退出时不能把 /api/shutdown
/// 打到恰好占着 517x 端口的别的程序上。
fn is_shijian(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(250),
    ) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_millis(600)));
    if s.write_all(b"GET /api/service-info HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = [0u8; 1024];
    let Ok(n) = s.read(&mut buf) else { return false };
    let body = String::from_utf8_lossy(&buf[..n]);
    body.contains("\"build\"") && body.contains("\"dir\"")
}

/// 请求某个端口上的拾笺优雅退出：server.js 会先 persistNow 落盘再 process.exit。
fn post_shutdown(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(250),
    ) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_millis(2000)));
    let req = "POST /api/shutdown HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let Ok(n) = s.read(&mut buf) else { return false };
    String::from_utf8_lossy(&buf[..n]).contains("\"ok\":true")
}

/// 结束本机所有拾笺服务实例，再强杀本壳拉起的 child 兜底。
/// 之所以连「不是本壳拉起的」也停：上一次异常退出、或 启动.vbs 的 Edge 回退路径
/// 起的 node 会残留在内存里。托盘「退出」时必须全清，不能留。
fn shutdown_service(app: &tauri::AppHandle) {
    let mut asked = 0;
    for port in PORT..=PORT + 11 {
        if is_shijian(port) && post_shutdown(port) {
            asked += 1;
        }
    }
    if let Some(state) = app.try_state::<Server>() {
        if let Some(mut child) = state.0.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if asked > 0 {
        // 给 server.js 一点时间把落盘和退出走完，避免紧接着的 exit 抢在前面。
        std::thread::sleep(Duration::from_millis(200));
    }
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

/// 把自绘菜单弹到托盘图标上方。
/// DPI 换算（2026-12-13 实测，本机 150%）：
///   TrayIconEvent::Click.position 给的物理坐标（点 1457 → 收到 1457）；
///   set_position(LogicalPosition) 会再乘 scale（1359 → 物理 2039）；
///   set_position(PhysicalPosition) 在这台机器上反而被反缩放（1359 → 物理 873）。
/// 所以正确组合是：物理点击坐标 ÷ scale → LogicalPosition → 落回物理点击点。
fn show_tray_menu(app: &tauri::AppHandle, position: tauri::PhysicalPosition<f64>) {
    let Some(menu) = app.get_webview_window("traymenu") else { return };
    if menu.is_visible().unwrap_or(false) {
        let _ = menu.hide();
        TRAY_MENU_OPEN.store(false, Ordering::Relaxed);
        return;
    }
    let scale = app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .filter(|s| *s > 0.0)
        .unwrap_or(1.0);
    let (px, py) = (position.x / scale, position.y / scale);
    // 窗口 = 卡片 = 172×172 逻辑像素；图标中心 = 卡片左下角（x=px, 底边 y+h=py）。
    let h = 172.0f64;
    let x = px;
    let y = if py > h + 12.0 { py - h } else { py + 16.0 };
    let _ = menu.set_position(tauri::LogicalPosition::new(x, y));
    let _ = menu.show();
    // Tauri decorations(false) 仍留 WS_BORDER，系统沿客户区画 1px 灰线。
    // 必须在 show() 之后清：build() 时清会被 Tauri 显示流程重新加上。
    // DWMWA_BORDER_COLOR 只管 DWM 那圈，管不到这个传统样式位。
    #[cfg(windows)]
    if let Ok(hwnd) = menu.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_BORDER,
        };
        let raw = hwnd.0;
        unsafe {
            let style = GetWindowLongW(raw, GWL_STYLE) & !(WS_BORDER as i32);
            SetWindowLongW(raw, GWL_STYLE, style);
            // 必须带 FRAMECHANGED 让 DWM 重算非客户区，否则样式位清了线还在。
            SetWindowPos(
                raw,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                (SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED) as u32,
            );
        }
    }
    // 不 set_focus：托盘溢出面板与菜单一起留存；点外部由轮询线程收起。
    TRAY_MENU_OPEN.store(true, Ordering::Relaxed);
}

#[tauri::command]
fn tray_open(app: tauri::AppHandle) {
    TRAY_MENU_OPEN.store(false, Ordering::Relaxed);
    if let Some(menu) = app.get_webview_window("traymenu") { let _ = menu.hide(); }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn tray_restart(app: tauri::AppHandle) {
    TRAY_MENU_OPEN.store(false, Ordering::Relaxed);
    if let Some(menu) = app.get_webview_window("traymenu") { let _ = menu.hide(); }
    restart_server(&app);
}

#[tauri::command]
fn tray_quit(app: tauri::AppHandle) {
    TRAY_MENU_OPEN.store(false, Ordering::Relaxed);
    if let Some(menu) = app.get_webview_window("traymenu") { let _ = menu.hide(); }
    shutdown_service(&app);
    if let Some(w) = app.get_webview_window("main") { let _ = w.destroy(); }
    if let Some(m) = app.get_webview_window("traymenu") { let _ = m.destroy(); }
    app.exit(0);
}

fn create_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    // 原生菜单换成自绘窗口：托盘点击（左/右键的抬起）在图标位置弹出 HTML 菜单。
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("拾笺")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                show_tray_menu(tray.app_handle(), position);
            }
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
