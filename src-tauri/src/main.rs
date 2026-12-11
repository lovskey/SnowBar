#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, POINT};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_SZ,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

const OVERLAY_LABEL: &str = "overlay";
const SETTINGS_LABEL: &str = "settings";
const DEFAULT_OVERLAY_HEIGHT: f64 = 100.0;
const MIN_OVERLAY_HEIGHT: f64 = 80.0;
const MAX_OVERLAY_HEIGHT: f64 = 400.0;
/// 显示器列表发生变化时广播给两个窗口
const MONITORS_EVENT: &str = "snowbar:monitors-changed";

/// 开机自启写在「当前用户」的 Run 项里：不需要管理员权限，也不影响其他账户
const AUTOSTART_RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_VALUE_NAME: &str = "SnowBar";
/// 开机自启时附加的参数：静默启动，不弹出设置面板
const AUTOSTART_ARG: &str = "--autostart";

/// 需要鼠标接收事件的圆形区域（CSS 像素，相对于覆盖层窗口）：
/// 雪球和没油时车顶的加油站图标都算，悬停到上面时临时关闭点击穿透。
struct PointerHits(Mutex<Vec<(f64, f64, f64)>>);

/// 覆盖层当前的目标：高度 + 想贴在哪台显示器上（None = 跟随主显示器）
struct OverlayTarget(Mutex<OverlayTargetInner>);

#[derive(Clone)]
struct OverlayTargetInner {
    height: f64,
    monitor: Option<String>,
    /// 全屏展示：覆盖层铺满整块可用区域，雪花才会从屏幕顶部往下落
    fullscreen: bool,
}

impl Default for OverlayTargetInner {
    fn default() -> Self {
        Self {
            height: DEFAULT_OVERLAY_HEIGHT,
            monitor: None,
            fullscreen: false,
        }
    }
}

/// 一台显示器（物理像素 + 可用区域），序列化后直接给前端用
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MonitorInfo {
    /// 稳定标识：Windows 上就是设备名 `\\.\DISPLAY1`
    key: String,
    device: Option<String>,
    primary: bool,
    scale: f64,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    work_x: i32,
    work_y: i32,
    work_width: u32,
    work_height: u32,
}

/// 一次“识别 + 定位”的完整结果，前端用它渲染显示器列表
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MonitorSnapshot {
    monitors: Vec<MonitorInfo>,
    /// 覆盖层实际落在那台显示器的 key
    active: String,
    /// pinned / primary / fallback / none
    active_source: String,
    count: usize,
    height: f64,
    fullscreen: bool,
}

/// 开机自启状态，序列化后直接给设置面板用
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AutostartState {
    /// 当前平台是否支持开机自启（Windows 走注册表 Run 项）
    supported: bool,
    enabled: bool,
    /// 实际写入注册表的启动命令，方便排查路径问题
    command: String,
}

struct OverlayPlan {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

fn key_of(monitor: &Monitor, index: usize) -> String {
    monitor
        .name()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| format!("display-{index}"))
}

fn same_monitor(a: &Monitor, b: &Monitor) -> bool {
    match (a.name(), b.name()) {
        (Some(x), Some(y)) if !x.trim().is_empty() && !y.trim().is_empty() => x == y,
        _ => a.position() == b.position() && a.size() == b.size(),
    }
}

fn info_of(monitor: &Monitor, index: usize, primary: Option<&Monitor>) -> MonitorInfo {
    let work = monitor.work_area();
    MonitorInfo {
        key: key_of(monitor, index),
        device: monitor.name().cloned(),
        primary: primary.map(|p| same_monitor(p, monitor)).unwrap_or(index == 0),
        scale: monitor.scale_factor(),
        x: monitor.position().x,
        y: monitor.position().y,
        width: monitor.size().width,
        height: monitor.size().height,
        work_x: work.position.x,
        work_y: work.position.y,
        work_width: work.size.width,
        work_height: work.size.height,
    }
}

/// 覆盖层贴在那台显示器“可用区域”的最底部：任务栏在底部时正好是任务栏上沿，
/// 任务栏在左/右/上或自动隐藏时也不会盖住它。
fn plan_for(info: &MonitorInfo, height_css: f64) -> OverlayPlan {
    let scale = if info.scale > 0.1 { info.scale } else { 1.0 };
    let height_px = (height_css * scale).round().clamp(60.0, 1600.0) as u32;
    let height_px = height_px.min(info.work_height.max(1));
    let bottom = info.work_y + info.work_height as i32;
    let y = (bottom - height_px as i32).max(info.work_y);
    OverlayPlan {
        position: PhysicalPosition::new(info.work_x, y),
        size: PhysicalSize::new(info.work_width.max(1), height_px),
    }
}

/// 全屏展示：铺满整块可用区域（底部仍然是任务栏上沿，雪花从屏幕顶部往下落）
fn plan_fullscreen(info: &MonitorInfo) -> OverlayPlan {
    OverlayPlan {
        position: PhysicalPosition::new(info.work_x, info.work_y),
        size: PhysicalSize::new(info.work_width.max(1), info.work_height.max(1)),
    }
}

/// 识别显示器 → 选目标 → 算出窗口应该待的矩形
fn resolve_layout(
    window: &WebviewWindow,
    height_css: f64,
    wanted: Option<&str>,
    fullscreen: bool,
) -> (MonitorSnapshot, Option<OverlayPlan>) {
    let height = height_css.clamp(MIN_OVERLAY_HEIGHT, MAX_OVERLAY_HEIGHT);
    let monitors = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let infos: Vec<MonitorInfo> = monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| info_of(monitor, index, primary.as_ref()))
        .collect();

    let wanted = wanted.map(str::trim).filter(|key| !key.is_empty());
    let primary_index = infos
        .iter()
        .position(|info| info.primary)
        .or(if infos.is_empty() { None } else { Some(0) });

    let (index, source) = match wanted {
        Some(key) => match infos.iter().position(|info| info.key == key) {
            Some(index) => (Some(index), "pinned"),
            None => (primary_index, "fallback"),
        },
        None => (primary_index, "primary"),
    };

    let (active, plan) = match index.and_then(|i| infos.get(i)) {
        Some(info) => (
            info.key.clone(),
            Some(if fullscreen {
                plan_fullscreen(info)
            } else {
                plan_for(info, height)
            }),
        ),
        None => (String::new(), None),
    };

    (
        MonitorSnapshot {
            monitors: infos,
            active,
            active_source: source.to_string(),
            count: 0,
            height,
            fullscreen,
        },
        plan,
    )
}

fn apply_plan(window: &WebviewWindow, plan: &OverlayPlan, force: bool) {
    if !force {
        let same_position = window
            .outer_position()
            .map(|p| (p.x - plan.position.x).abs() <= 2 && (p.y - plan.position.y).abs() <= 2)
            .unwrap_or(false);
        let same_size = window
            .outer_size()
            .map(|s| {
                s.width.abs_diff(plan.size.width) <= 2 && s.height.abs_diff(plan.size.height) <= 2
            })
            .unwrap_or(false);
        if same_position && same_size {
            return;
        }
    }
    let _ = window.set_position(plan.position);
    let _ = window.set_size(plan.size);
}

fn read_target(app: &AppHandle) -> OverlayTargetInner {
    app.try_state::<OverlayTarget>()
        .and_then(|state| state.0.lock().map(|guard| guard.clone()).ok())
        .unwrap_or_default()
}

fn snapshot_for(
    app: &AppHandle,
    height: f64,
    wanted: Option<&str>,
    fullscreen: bool,
    apply: bool,
) -> MonitorSnapshot {
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else {
        return MonitorSnapshot {
            monitors: Vec::new(),
            active: String::new(),
            active_source: "none".to_string(),
            count: 0,
            height,
            fullscreen,
        };
    };
    let (mut snapshot, plan) = resolve_layout(&window, height, wanted, fullscreen);
    if let Some(plan) = plan {
        apply_plan(&window, &plan, apply);
    }
    snapshot.count = snapshot.monitors.len();
    snapshot
}

fn show_settings(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = app.emit("snowbar:settings-shown", ());
    }
}

fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let settings_item = MenuItem::with_id(app, "settings", "打开设置…", true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle", "暂停 / 继续落雪", true, None::<&str>)?;
    let reset_item = MenuItem::with_id(app, "reset", "重置积雪", true, None::<&str>)?;
    let dozer_item = MenuItem::with_id(app, "dozer", "推土机出动", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 SnowBar", true, None::<&str>)?;
    let sep_one = PredefinedMenuItem::separator(app)?;
    let sep_two = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &settings_item,
            &sep_one,
            &toggle_item,
            &reset_item,
            &dozer_item,
            &sep_two,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("snowbar-tray")
        .tooltip("雪落任务栏 · SnowBar")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => show_settings(app),
            "toggle" => {
                let _ = app.emit("snowbar:action", "toggle");
            }
            "reset" => {
                let _ = app.emit("snowbar:action", "reset");
            }
            "dozer" => {
                let _ = app.emit("snowbar:action", "dozer");
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_settings(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

/// 列出全部显示器 + 当前覆盖层所在的那台；同时按当前高度重新贴边。
#[tauri::command]
fn list_monitors(app: AppHandle) -> MonitorSnapshot {
    let target = read_target(&app);
    snapshot_for(
        &app,
        target.height,
        target.monitor.as_deref(),
        target.fullscreen,
        false,
    )
}

/// 前端唯一需要调用的布局命令：高度 + 目标显示器（None/"" = 主显示器）+ 是否全屏展示。
#[tauri::command]
fn apply_overlay_layout(
    app: AppHandle,
    height: f64,
    monitor_key: Option<String>,
    fullscreen: Option<bool>,
) -> MonitorSnapshot {
    let height = height.clamp(MIN_OVERLAY_HEIGHT, MAX_OVERLAY_HEIGHT);
    let wanted = monitor_key
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty());

    if let Some(state) = app.try_state::<OverlayTarget>() {
        if let Ok(mut guard) = state.0.lock() {
            guard.height = height;
            guard.monitor = wanted.clone();
            if let Some(fullscreen) = fullscreen {
                guard.fullscreen = fullscreen;
            }
        }
    }

    let fullscreen = fullscreen.unwrap_or_else(|| read_target(&app).fullscreen);
    snapshot_for(&app, height, wanted.as_deref(), fullscreen, true)
}

/// 兼容旧调用：只改高度，保留已选显示器。
#[tauri::command]
fn apply_overlay_height(app: AppHandle, height: f64) -> MonitorSnapshot {
    let target = read_target(&app);
    apply_overlay_layout(app, height, target.monitor, Some(target.fullscreen))
}

#[tauri::command]
fn hide_settings(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = window.hide();
        let _ = app.emit("snowbar:settings-hidden", ());
    }
}

#[tauri::command]
fn open_settings(app: tauri::AppHandle) {
    show_settings(&app);
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn update_pointer_hits(app: tauri::AppHandle, points: Vec<(f64, f64, f64)>) {
    // 窗口可能比 setup 更早收到页面调用，状态还没注册时直接忽略
    if let Some(state) = app.try_state::<PointerHits>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = points;
        }
    }
}

/// 覆盖层置顶开关：true = 永远浮在最上层；false = 压到最底层，会被其他应用窗口覆盖。
#[tauri::command]
fn set_overlay_always_on_top(app: AppHandle, enabled: bool) {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        if enabled {
            // 先清掉“置底”，再设 TopMost；顺序反了 HWND_NOTOPMOST 会把刚设好的置顶又取消
            let _ = window.set_always_on_bottom(false);
            let _ = window.set_always_on_top(true);
        } else {
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(true);
        }
    }
}

/* ---------------- 开机自启（当前用户注册表 Run 项） ---------------- */

/// UTF-16 + NUL，直接给 Win32 宽字符 API 用
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn autostart_command() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|err| format!("无法获取程序路径：{err}"))?;
    Ok(format!("\"{}\" {AUTOSTART_ARG}", exe.display()))
}

/// 读注册表里的一个字符串值；不存在或类型不对都当作“没有”
fn read_run_value(subkey: &str, value_name: &str) -> Option<String> {
    unsafe {
        let subkey = wide(subkey);
        let mut key: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_QUERY_VALUE, &mut key)
            != ERROR_SUCCESS
        {
            return None;
        }
        let name = wide(value_name);
        let mut data = vec![0u8; 8192];
        let mut len = data.len() as u32;
        let mut kind = 0u32;
        let code = RegQueryValueExW(
            key,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            data.as_mut_ptr(),
            &mut len,
        );
        RegCloseKey(key);
        if code != ERROR_SUCCESS || kind != REG_SZ {
            return None;
        }
        let units: Vec<u16> = data[..len as usize]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .take_while(|unit| *unit != 0)
            .collect();
        if units.is_empty() {
            return None;
        }
        Some(String::from_utf16_lossy(&units))
    }
}

/// 写 / 删注册表字符串值；空值表示删除（不存在也算成功）
fn write_run_value(subkey: &str, value_name: &str, value: Option<&str>) -> Result<(), String> {
    unsafe {
        let subkey = wide(subkey);
        let mut key: HKEY = std::ptr::null_mut();
        let mut disposition = 0u32;
        let code = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            std::ptr::null(),
            0,
            KEY_SET_VALUE,
            std::ptr::null(),
            &mut key,
            &mut disposition,
        );
        if code != ERROR_SUCCESS {
            return Err(format!("无法打开注册表启动项（错误码 {code}）"));
        }
        let name = wide(value_name);
        let code = match value {
            Some(command) => {
                let data = wide(command);
                RegSetValueExW(
                    key,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr() as *const u8,
                    (data.len() * std::mem::size_of::<u16>()) as u32,
                )
            }
            None => RegDeleteValueW(key, name.as_ptr()),
        };
        RegCloseKey(key);
        if code == ERROR_SUCCESS || (value.is_none() && code == ERROR_FILE_NOT_FOUND) {
            Ok(())
        } else {
            Err(format!("写入注册表启动项失败（错误码 {code}）"))
        }
    }
}

fn autostart_state() -> AutostartState {
    let command = read_run_value(AUTOSTART_RUN_KEY, AUTOSTART_VALUE_NAME).unwrap_or_default();
    AutostartState {
        supported: true,
        enabled: !command.is_empty(),
        command,
    }
}

/// 程序被移动 / 重装过之后，启动时把注册表里的旧路径刷新成当前 exe
fn refresh_autostart_path() {
    if let Some(existing) = read_run_value(AUTOSTART_RUN_KEY, AUTOSTART_VALUE_NAME) {
        if let Ok(expected) = autostart_command() {
            if existing != expected {
                let _ = write_run_value(AUTOSTART_RUN_KEY, AUTOSTART_VALUE_NAME, Some(&expected));
            }
        }
    }
}

#[tauri::command]
fn get_autostart() -> AutostartState {
    autostart_state()
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<AutostartState, String> {
    if enabled {
        let command = autostart_command()?;
        write_run_value(AUTOSTART_RUN_KEY, AUTOSTART_VALUE_NAME, Some(&command))?;
    } else {
        write_run_value(AUTOSTART_RUN_KEY, AUTOSTART_VALUE_NAME, None)?;
    }
    Ok(autostart_state())
}

/// 设置面板据此判断：这次是不是开机自启拉起来的（如果是，就不跑预览、不弹面板）
#[tauri::command]
fn started_with_autostart() -> bool {
    std::env::args().any(|arg| arg == AUTOSTART_ARG)
}

fn main() {
    // 覆盖层是透明置顶窗口、平时不在前台：关掉 WebView2 的后台节流，
    // 否则定时器和渲染会被压到 1Hz 甚至更慢，拖动窗口时就会明显滞后。
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
    );
    tauri::Builder::default()
        // 状态必须在窗口之前注册：配置里的窗口在 setup 之前就创建，
        // 页面可能立刻调用命令（雪球命中 / 显示器查询），那时 state 必须已存在。
        .manage(OverlayTarget(Mutex::new(OverlayTargetInner::default())))
        .manage(PointerHits(Mutex::new(Vec::new())))
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // 再次双击图标时，不启动第二个雪景，而是把设置面板叫到前面
            show_settings(app);
        }))
        .setup(|app| {
            let handle = app.handle().clone();

            // 开机自启：先把注册表里的旧路径刷新成当前 exe，再决定这次要不要静默启动
            refresh_autostart_path();
            let silent_start = std::env::args().any(|arg| arg == AUTOSTART_ARG);
            if silent_start {
                // 开机自启只落雪 + 托盘，不弹设置面板（设置窗口配置为默认隐藏）
                if let Some(settings) = app.get_webview_window(SETTINGS_LABEL) {
                    let _ = settings.hide();
                }
            } else {
                show_settings(&handle);
            }

            if let Some(overlay) = app.get_webview_window(OVERLAY_LABEL) {
                let target = read_target(&handle);
                let (_snapshot, plan) = resolve_layout(&overlay, target.height, target.monitor.as_deref(), target.fullscreen);
                if let Some(plan) = plan {
                    apply_plan(&overlay, &plan, true);
                }
                // 点击穿透：默认所有鼠标事件交给下方的任务栏与桌面
                let _ = overlay.set_ignore_cursor_events(true);
                let _ = overlay.set_skip_taskbar(true);
                let _ = overlay.set_focusable(false);
                let _ = overlay.set_always_on_top(true);
                let _ = overlay.show();
                let _ = overlay.set_ignore_cursor_events(true);
            }

            build_tray(&handle)?;

            // 只有鼠标悬停在雪球 / 加油站图标上时才临时接收鼠标，其余时间保持任务栏/桌面可点
            let hit_app = handle.clone();
            std::thread::spawn(move || {
                let mut hovered = false;
                loop {
                    std::thread::sleep(Duration::from_millis(40));
                    let Some(overlay) = hit_app.get_webview_window(OVERLAY_LABEL) else {
                        continue;
                    };
                    if !overlay.is_visible().unwrap_or(false) {
                        continue;
                    }
                    let Ok(pos) = overlay.outer_position() else {
                        continue;
                    };
                    let scale = overlay.scale_factor().unwrap_or(1.0);
                    let mut pt = POINT { x: 0, y: 0 };
                    if unsafe { GetCursorPos(&mut pt) } == 0 {
                        continue;
                    }
                    let cx = (pt.x - pos.x) as f64 / scale;
                    let cy = (pt.y - pos.y) as f64 / scale;

                    let hover = match hit_app.try_state::<PointerHits>() {
                        Some(state) => match state.0.lock() {
                            Ok(points) => points.iter().any(|(x, y, r)| {
                                let dx = cx - *x;
                                let dy = cy - *y;
                                dx * dx + dy * dy <= (r + 4.0) * (r + 4.0)
                            }),
                            Err(_) => false,
                        },
                        None => false,
                    };

                    if hover != hovered {
                        hovered = hover;
                        let _ = overlay.set_ignore_cursor_events(!hover);
                        // 鼠标离开命中区域时窗口会重新变透明：通知前端松手，
                        // 避免按住加油枪拖出去之后还在偷偷计时
                        if !hover {
                            let _ = hit_app.emit("snowbar:pointer-left", ());
                        }
                    }
                }
            });

            // 显示器识别：插拔 / 分辨率变化 / 任务栏换位置时自动重新贴边并通知设置面板
            let watch_app = handle.clone();
            std::thread::spawn(move || {
                let mut last_sig = String::new();
                loop {
                    std::thread::sleep(Duration::from_millis(1500));
                    let target = read_target(&watch_app);
                    let Some(overlay) = watch_app.get_webview_window(OVERLAY_LABEL) else {
                        continue;
                    };
                    let (mut snapshot, plan) = resolve_layout(
                        &overlay,
                        target.height,
                        target.monitor.as_deref(),
                        target.fullscreen,
                    );
                    if let Some(plan) = plan {
                        apply_plan(&overlay, &plan, false);
                    }
                    snapshot.count = snapshot.monitors.len();

                    let signature = snapshot
                        .monitors
                        .iter()
                        .map(|info| {
                            format!(
                                "{}:{},{},{},{}:{}x{}:{}",
                                info.key, info.x, info.y, info.width, info.height,
                                info.work_width, info.work_height, info.scale
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("|");
                    if signature != last_sig {
                        last_sig = signature;
                        let _ = watch_app.emit(MONITORS_EVENT, snapshot);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            apply_overlay_layout,
            apply_overlay_height,
            get_autostart,
            hide_settings,
            list_monitors,
            open_settings,
            quit_app,
            set_autostart,
            set_overlay_always_on_top,
            started_with_autostart,
            update_pointer_hits
        ])
        .on_window_event(|window, event| {
            if window.label() == SETTINGS_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("snowbar:settings-hidden", ());
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running SnowBar");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试用临时键，不会碰真正的开机启动项
    const TEST_KEY: &str = r"Software\SnowBarAutostartTest";
    const TEST_VALUE: &str = "SnowBarTest";

    fn delete_test_key() {
        unsafe {
            let subkey = wide(TEST_KEY);
            let _ = windows_sys::Win32::System::Registry::RegDeleteKeyW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
            );
        }
    }

    #[test]
    fn run_value_roundtrip() {
        delete_test_key();
        let command = "\"C:\\Program Files\\SnowBar\\SnowBar.exe\" --autostart";
        write_run_value(TEST_KEY, TEST_VALUE, Some(command)).expect("写入测试值");
        assert_eq!(read_run_value(TEST_KEY, TEST_VALUE).as_deref(), Some(command));
        write_run_value(TEST_KEY, TEST_VALUE, None).expect("删除测试值");
        assert!(read_run_value(TEST_KEY, TEST_VALUE).is_none());
        delete_test_key();
    }

    #[test]
    fn autostart_command_has_flag_and_quotes() {
        let command = autostart_command().expect("生成启动命令");
        assert!(command.starts_with('"'));
        assert!(command.ends_with(AUTOSTART_ARG));
    }
}