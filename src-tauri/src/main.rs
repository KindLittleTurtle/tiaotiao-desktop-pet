// 跳跳公主 · 桌面宠物（Tauri 2 / Rust 重构版 2.0.0）
// 结构：状态与存储 → 清单解析 → AI 对话 → 日程提醒 → 更新校验 → 窗口/托盘 → 命令注册
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow};

const APP_ID: &str = "com.guitong.tiaotiao";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const CELL_W: f64 = 192.0;
const CELL_H: f64 = 208.0;

// ───────────────────────── 清单（pet.json） ─────────────────────────
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionMeta {
    pub row: u32,
    pub frames: u32,
    #[serde(rename = "durationMs")]
    pub duration_ms: u64,
    #[serde(default)]
    pub looped: bool,
    #[serde(default)]
    pub zh: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub cell: Cell,
    pub actions: std::collections::BTreeMap<String, ActionMeta>,
    pub order: Vec<String>,
    #[serde(rename = "sheetUrl", default)]
    pub sheet_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cell {
    pub w: u32,
    pub h: u32,
}

impl Manifest {
    fn load(path: &Path) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("读取清单失败: {e}"))?;
        let mut m: Manifest = serde_json::from_str(&raw).map_err(|e| format!("解析清单失败: {e}"))?;
        if m.sheet_url.is_empty() {
            m.sheet_url = "spritesheet.webp".into();
        }
        Ok(m)
    }
}

// ───────────────────────── 设置 / 密钥 / 提醒 ─────────────────────────
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub nick: String,
    pub user_call: String,
    pub scale: f64,
    pub always_on_top: bool,
    pub auto_interact: bool,
    pub ai_enabled: bool,
    pub ai_base_url: String,
    pub ai_model: String,
    pub update_repo: String,
    pub x: Option<i32>,
    pub y: Option<i32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            nick: "跳跳公主".into(),
            user_call: "ee".into(),
            scale: 1.0,
            always_on_top: true,
            auto_interact: true,
            ai_enabled: false,
            ai_base_url: "https://api.openai.com/v1".into(),
            ai_model: "gpt-4.1-mini".into(),
            update_repo: "".into(),
            x: None,
            y: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Secret {
    pub api_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reminder {
    pub id: String,
    pub text: String,
    pub at: String,
    #[serde(default)]
    pub repeat: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default = "yes")]
    pub daily: bool,
}

fn yes() -> bool {
    true
}

pub struct AppState {
    data_dir: PathBuf,
    settings: Mutex<Settings>,
    secret: Mutex<Secret>,
    reminders: Mutex<Vec<Reminder>>,
    manifest: Mutex<Option<Manifest>>,
}

fn read_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

impl AppState {
    fn new(data_dir: PathBuf) -> Self {
        let settings: Settings = read_json(&data_dir.join("settings.json"));
        let secret: Secret = read_json(&data_dir.join("secret.json"));
        let reminders: Vec<Reminder> = read_json(&data_dir.join("reminders.json"));
        Self {
            data_dir,
            settings: Mutex::new(settings),
            secret: Mutex::new(secret),
            reminders: Mutex::new(reminders),
            manifest: Mutex::new(None),
        }
    }
    fn save_settings(&self) -> Result<(), String> {
        let s = self.settings.lock().unwrap().clone();
        write_json(&self.data_dir.join("settings.json"), &s)
    }
    fn save_secret(&self) -> Result<(), String> {
        let s = self.secret.lock().unwrap().clone();
        let p = self.data_dir.join("secret.json");
        write_json(&p, &s)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
    fn save_reminders(&self) -> Result<(), String> {
        let r = self.reminders.lock().unwrap().clone();
        write_json(&self.data_dir.join("reminders.json"), &r)
    }
}

// ───────────────────────── 小工具 ─────────────────────────
fn redact(s: &str) -> String {
    let mut out = String::new();
    for token in s.split_whitespace() {
        if token.len() > 24 && (token.starts_with("sk-") || token.starts_with("Bearer")) {
            out.push_str("[redacted]");
        } else {
            out.push_str(token);
        }
        out.push(' ');
    }
    out.trim_end().to_string()
}

fn now_rfc3339() -> String {
    chrono::Local::now().to_rfc3339()
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    h.update(&bytes);
    Ok(hex::encode(h.finalize()))
}

fn parse_version(v: &str) -> Vec<u64> {
    v.trim_start_matches('v')
        .split('.')
        .map(|p| {
            p.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .unwrap_or(0)
        })
        .collect()
}

fn version_gt(a: &str, b: &str) -> bool {
    let (va, vb) = (parse_version(a), parse_version(b));
    for i in 0..3 {
        let x = *va.get(i).unwrap_or(&0);
        let y = *vb.get(i).unwrap_or(&0);
        if x != y {
            return x > y;
        }
    }
    false
}

// ───────────────────────── 动作白名单（AI 只能触发这些） ─────────────────────────
const AI_ACTIONS: &[&str] = &[
    "idle", "wave", "pat", "jump", "laugh", "cheer", "groove", "princess_pose",
    "shy", "think", "doze", "sleep", "sad", "cry", "burst", "angry", "surprised",
    "fanservice", "spin", "sidestep", "tiptoe", "run", "drag", "bored",
];

fn pick_action(text: &str) -> Option<String> {
    // 支持 [[action:xxx]] 或 action=xxx
    for marker in ["[[action:", "action="] {
        if let Some(i) = text.find(marker) {
            let rest = &text[i + marker.len()..];
            let id: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            let id = id.to_lowercase();
            if AI_ACTIONS.contains(&id.as_str()) {
                return Some(id);
            }
        }
    }
    None
}

fn strip_action_tag(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find("[[action:") {
        out.push_str(&rest[..i]);
        if let Some(j) = rest[i..].find("]]") {
            rest = &rest[i + j + 2..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

// ───────────────────────── AI 对话（OpenAI Responses 兼容） ─────────────────────────
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatReply {
    pub text: String,
    pub action: Option<String>,
    pub elapsed_ms: u128,
}

fn system_prompt(call: &str) -> String {
    format!(
        "你是「跳跳公主」，广州歌舞剧院的白色小鸡玩偶角色，正在用户的桌面上陪伴他。\
性格：软萌、有点害羞、爱撒娇、偶尔犯困；说话短、口语化，中文，不超过 40 字，不用 emoji 堆砌。\
你称呼用户为「{call}」。\
你可以在回复末尾加一个动作标记，让身体表现出情绪，格式必须是 [[action:动作ID]]，只能从下面列表里选：\
idle, wave, pat, jump, laugh, cheer, groove, princess_pose, shy, think, doze, sleep, sad, cry, burst, angry, surprised, fanservice, spin, sidestep, tiptoe, run, drag, bored。\
不确定就用 idle。除了动作标记，不要输出任何其它标记或英文解释。"
    )
}

fn ai_request(base: &str, key: &str, model: &str, call: &str, history: &[ChatMessage]) -> Result<String, String> {
    let base = base.trim_end_matches('/');
    let url = format!("{base}/responses");
    let mut input = Vec::new();
    for m in history.iter().rev().take(12).rev() {
        input.push(serde_json::json!({
            "role": m.role,
            "content": [{"type": "input_text", "text": m.content}]
        }));
    }
    let body = serde_json::json!({
        "model": model,
        "instructions": system_prompt(call),
        "input": input,
        "max_output_tokens": 320,
        "temperature": 0.9
    });
    let resp = ureq::post(&url)
        .set("Authorization", &format!("Bearer {key}"))
        .set("Content-Type", "application/json")
        .send_json(body);
    let json: serde_json::Value = match resp {
        Ok(r) => r.into_json().map_err(|e| format!("解析响应失败: {e}"))?,
        Err(ureq::Error::Status(code, r)) => {
            let text = r.into_string().unwrap_or_default();
            return Err(format!("接口返回 {code}: {}", redact(&text.chars().take(300).collect::<String>())));
        }
        Err(e) => return Err(format!("请求失败: {e}")),
    };

    if let Some(t) = json.get("output_text").and_then(|v| v.as_str()) {
        return Ok(t.to_string());
    }
    // 兼容 chat/completions
    if let Some(t) = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
    {
        return Ok(t.to_string());
    }
    // Responses: output[].content[].text
    if let Some(items) = json.get("output").and_then(|v| v.as_array()) {
        let mut buf = String::new();
        for item in items {
            if let Some(parts) = item.get("content").and_then(|v| v.as_array()) {
                for p in parts {
                    if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                        buf.push_str(t);
                    }
                }
            }
        }
        if !buf.is_empty() {
            return Ok(buf);
        }
    }
    Err("响应里没有文本".into())
}

// ───────────────────────── 命令：清单 / 设置 ─────────────────────────
#[tauri::command]
fn pet_manifest(state: tauri::State<'_, AppState>) -> Result<Manifest, String> {
    if let Some(m) = state.manifest.lock().unwrap().clone() {
        return Ok(m);
    }
    let path = state.data_dir.join("pet.json");
    let m = Manifest::load(&path)?;
    *state.manifest.lock().unwrap() = Some(m.clone());
    Ok(m)
}

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(state: tauri::State<'_, AppState>, settings: Settings) -> Result<(), String> {
    *state.settings.lock().unwrap() = settings;
    state.save_settings()
}

#[tauri::command]
fn has_api_key(state: tauri::State<'_, AppState>) -> bool {
    !state.secret.lock().unwrap().api_key.trim().is_empty()
}

#[tauri::command]
fn save_api_key(state: tauri::State<'_, AppState>, key: String) -> Result<(), String> {
    state.secret.lock().unwrap().api_key = key.trim().to_string();
    state.save_secret()
}

#[tauri::command]
async fn ai_chat(
    app: tauri::AppHandle,
    messages: Vec<ChatMessage>,
) -> Result<ChatReply, String> {
    let started = std::time::Instant::now();
    let st = app.state::<AppState>();
    let (enabled, base, model, call, key) = {
        let s = st.settings.lock().unwrap().clone();
        let k = st.secret.lock().unwrap().api_key.clone();
        (s.ai_enabled, s.ai_base_url, s.ai_model, s.user_call, k)
    };
    if !enabled {
        return Err("AI 对话未启用：请在设置里打开开关并填写 API Key".into());
    }
    if key.trim().is_empty() {
        return Err("还没有填写 API Key".into());
    }
    let text = tauri::async_runtime::spawn_blocking(move || {
        ai_request(&base, &key, &model, &call, &messages)
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))??;

    let action = pick_action(&text);
    Ok(ChatReply {
        text: strip_action_tag(&text),
        action,
        elapsed_ms: started.elapsed().as_millis(),
    })
}

// ───────────────────────── 命令：日程提醒 ─────────────────────────
#[tauri::command]
fn list_reminders(state: tauri::State<'_, AppState>) -> Vec<Reminder> {
    let mut v = state.reminders.lock().unwrap().clone();
    v.sort_by(|a, b| a.at.cmp(&b.at));
    v
}

#[tauri::command]
fn add_reminder(state: tauri::State<'_, AppState>, text: String, at: String, daily: bool) -> Result<Reminder, String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("提醒内容不能为空".into());
    }
    if chrono::DateTime::parse_from_rfc3339(&at).is_err() {
        return Err("时间格式不正确".into());
    }
    let r = Reminder {
        id: format!("r{}", chrono::Local::now().timestamp_millis()),
        text,
        at,
        repeat: if daily { "daily".into() } else { "".into() },
        enabled: true,
        daily,
    };
    state.reminders.lock().unwrap().push(r.clone());
    state.save_reminders()?;
    Ok(r)
}

#[tauri::command]
fn remove_reminder(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    state.reminders.lock().unwrap().retain(|r| r.id != id);
    state.save_reminders()
}

fn spawn_reminder_loop(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        let st = app.state::<AppState>();
        let now = chrono::Local::now();
        let mut due: Vec<Reminder> = Vec::new();
        {
            let mut list = st.reminders.lock().unwrap();
            for r in list.iter_mut() {
                if !r.enabled {
                    continue;
                }
                if let Ok(t) = chrono::DateTime::parse_from_rfc3339(&r.at) {
                    let t = t.with_timezone(&chrono::Local);
                    if t <= now {
                        due.push(r.clone());
                        if r.daily {
                            if let Some(next) = t.checked_add_signed(chrono::Duration::days(1)) {
                                r.at = next.to_rfc3339();
                            } else {
                                r.enabled = false;
                            }
                        } else {
                            r.enabled = false;
                        }
                    }
                }
            }
        }
        if !due.is_empty() {
            let _ = st.save_reminders();
            for r in due {
                let _ = app.emit("reminder-due", &r);
            }
        }
    });
}

// ───────────────────────── 命令：窗口 ─────────────────────────
fn pet_window(app: &tauri::AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("pet").ok_or_else(|| "窗口未找到".into())
}

#[tauri::command]
fn window_move(app: tauri::AppHandle, dx: i32, dy: i32) -> Result<(), String> {
    let w = pet_window(&app)?;
    let pos = w.outer_position().map_err(|e| e.to_string())?;
    w.set_position(PhysicalPosition::new(pos.x + dx, pos.y + dy))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn window_clamp(app: tauri::AppHandle) -> Result<(), String> {
    let w = pet_window(&app)?;
    let pos = w.outer_position().map_err(|e| e.to_string())?;
    let size = w.outer_size().map_err(|e| e.to_string())?;
    let mut x = pos.x;
    let mut y = pos.y;
    if let Ok(Some(mon)) = w.current_monitor() {
        let ms = mon.size();
        let mp = mon.position();
        x = x.clamp(mp.x, mp.x + ms.width as i32 - size.width as i32);
        y = y.clamp(mp.y, mp.y + ms.height as i32 - size.height as i32);
    }
    w.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_scale(app: tauri::AppHandle, state: tauri::State<'_, AppState>, scale: f64) -> Result<(), String> {
    let scale = scale.clamp(0.75, 2.0);
    {
        let mut s = state.settings.lock().unwrap();
        s.scale = scale;
    }
    state.save_settings()?;
    let w = pet_window(&app)?;
    w.set_size(tauri::LogicalSize::new(CELL_W * scale, CELL_H * scale))
        .map_err(|e| e.to_string())?;
    let _ = app.emit("scale-changed", scale);
    Ok(())
}

#[tauri::command]
fn set_always_on_top(app: tauri::AppHandle, state: tauri::State<'_, AppState>, on: bool) -> Result<(), String> {
    {
        let mut s = state.settings.lock().unwrap();
        s.always_on_top = on;
    }
    state.save_settings()?;
    pet_window(&app)?.set_always_on_top(on).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_position(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let w = pet_window(&app)?;
    let pos = w.outer_position().map_err(|e| e.to_string())?;
    {
        let mut s = state.settings.lock().unwrap();
        s.x = Some(pos.x);
        s.y = Some(pos.y);
    }
    state.save_settings()
}

#[tauri::command]
fn hide_pet(app: tauri::AppHandle) -> Result<(), String> {
    pet_window(&app)?.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn app_version() -> String {
    VERSION.to_string()
}

// ───────────────────────── 命令：更新校验 ─────────────────────────
#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
    pub url: String,
    pub sha256: Option<String>,
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<Option<UpdateInfo>, String> {
    let repo = state.settings.lock().unwrap().update_repo.clone();
    if repo.trim().is_empty() {
        return Err("未配置更新仓库（设置 → 更新仓库，如 owner/repo）".into());
    }
    let _ = app;
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let json: serde_json::Value = tauri::async_runtime::spawn_blocking(move || {
        ureq::get(&url)
            .set("User-Agent", "tiaotiao-pet")
            .set("Accept", "application/vnd.github+json")
            .call()
            .map_err(|e| format!("检查更新失败: {e}"))?
            .into_json::<serde_json::Value>()
            .map_err(|e| format!("解析失败: {e}"))
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))??;

    let tag = json.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if !version_gt(&tag, VERSION) {
        return Ok(None);
    }
    let notes = json.get("body").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let assets = json.get("assets").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut url = String::new();
    let mut sha = None;
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let dl = a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("");
        if name.ends_with(".exe") || name.ends_with(".msi") || name.ends_with(".AppImage") || name.ends_with(".deb") {
            url = dl.to_string();
            break;
        }
    }
    if let Some(digest) = json.get("assets").and_then(|v| v.as_array()).and_then(|arr| {
        arr.iter().find_map(|a| a.get("digest").and_then(|d| d.as_str()).map(|s| s.to_string()))
    }) {
        sha = digest.strip_prefix("sha256:").map(|s| s.to_string());
    }
    if url.is_empty() {
        return Err("该版本没有可下载的安装包".into());
    }
    Ok(Some(UpdateInfo { version: tag, notes, url, sha256: sha }))
}

#[tauri::command]
async fn download_update(url: String, expected_sha256: Option<String>) -> Result<String, String> {
    let dir = std::env::temp_dir().join("tiaotiao-update");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = url.rsplit('/').next().unwrap_or("update.bin").to_string();
    let out = dir.join(&name);
    let out2 = out.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let resp = ureq::get(&url)
            .set("User-Agent", "tiaotiao-pet")
            .call()
            .map_err(|e| format!("下载失败: {e}"))?;
        let mut reader = resp.into_reader();
        let mut file = std::fs::File::create(&out2).map_err(|e| e.to_string())?;
        std::io::copy(&mut reader, &mut file).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))??;

    let digest = sha256_file(&out)?;
    if let Some(expect) = expected_sha256 {
        if !expect.is_empty() && !expect.eq_ignore_ascii_case(&digest) {
            return Err(format!("SHA256 校验不通过：期望 {expect}，实际 {digest}"));
        }
    }
    Ok(out.to_string_lossy().to_string())
}

#[tauri::command]
fn run_installer(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err("安装包不存在".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    Err("请手动运行下载的安装包".into())
}

// ───────────────────────── 托盘 ─────────────────────────
fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let toggle = MenuItemBuilder::with_id("toggle", "显示 / 隐藏").build(app)?;
    let panel = MenuItemBuilder::with_id("panel", "打开面板（右键菜单）").build(app)?;
    let settings = MenuItemBuilder::with_id("settings", "设置…").build(app)?;
    let about = MenuItemBuilder::with_id("about", "关于跳跳公主").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&toggle)
        .item(&panel)
        .item(&settings)
        .separator()
        .item(&about)
        .item(&quit)
        .build()?;

    let _tray = TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("跳跳公主")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => {
                if let Some(w) = app.get_webview_window("pet") {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
            }
            "panel" => {
                let _ = app.emit("open-panel", "action");
            }
            "settings" => {
                let _ = app.emit("open-panel", "settings");
            }
            "about" => {
                let _ = app.emit("open-panel", "about");
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click { button, .. } = event {
                if button == tauri::tray::MouseButton::Left {
                    let app = tray.app_handle();
                    let _ = app.emit("open-panel", "action");
                }
            }
        })
        .build(app)?;
    Ok(())
}

// ───────────────────────── 启动 ─────────────────────────
#[cfg_attr(mobile, tauri::mobile_entry_point)]

// ───────────────────────── 面板窗口 ─────────────────────────

#[tauri::command]
fn play_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    app.emit_to("pet", "do-action", serde_json::json!({ "action": action }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_panel(app: tauri::AppHandle, kind: Option<String>) -> Result<(), String> {
    let kind = kind.unwrap_or_else(|| "action".to_string());
    if let Some(win) = app.get_webview_window("panel") {
        let _ = win.eval(&format!(
            "window.__setKind && window.__setKind('{}')",
            kind.replace('\'', "")
        ));
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let url = tauri::WebviewUrl::App(format!("panel.html?kind={}", kind).into());
    let win = tauri::WebviewWindowBuilder::new(&app, "panel", url)
        .title("跳跳公主")
        .inner_size(392.0, 580.0)
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .build()
        .map_err(|e| format!("打开面板失败：{e}"))?;
    let _ = win.show();
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from(".").join(APP_ID));
            std::fs::create_dir_all(&data_dir).ok();
            // 资源（pet.json / spritesheet）→ 首次运行时复制到数据目录
            if let Ok(res) = app.path().resolve("assets", tauri::path::BaseDirectory::Resource) {
                for f in ["pet.json", "spritesheet.webp"] {
                    let src = res.join(f);
                    let dst = data_dir.join(f);
                    if src.exists() && !dst.exists() {
                        let _ = std::fs::copy(&src, &dst);
                    }
                }
            }
            let state = AppState::new(data_dir);
            let (scale, on_top, x, y) = {
                let s = state.settings.lock().unwrap().clone();
                (s.scale, s.always_on_top, s.x, s.y)
            };
            app.manage(state);

            if let Some(w) = app.get_webview_window("pet") {
                let _ = w.set_size(tauri::LogicalSize::new(CELL_W * scale, CELL_H * scale));
                let _ = w.set_always_on_top(on_top);
                if let (Some(x), Some(y)) = (x, y) {
                    let _ = w.set_position(PhysicalPosition::new(x, y));
                }
            }
            build_tray(&handle)?;
            spawn_reminder_loop(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pet_manifest,
            get_settings,
            save_settings,
            has_api_key,
            save_api_key,
            ai_chat,
            list_reminders,
            add_reminder,
            remove_reminder,
            window_move,
            window_clamp,
            set_scale,
            set_always_on_top,
            save_position,
            hide_pet,
            quit_app,
            app_version,
            check_update,
            download_update,
            run_installer,
            open_panel,
            play_action
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// ───────────────────────── 单元测试 ─────────────────────────
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare_works() {
        assert!(version_gt("v2.0.1", "2.0.0"));
        assert!(!version_gt("2.0.0", "2.0.0"));
        assert!(!version_gt("1.9.9", "2.0.0"));
        assert!(version_gt("v2.10.0", "2.9.9"));
    }

    #[test]
    fn action_whitelist() {
        assert_eq!(pick_action("好呀 [[action:wave]]").as_deref(), Some("wave"));
        assert_eq!(pick_action("action=Jump").as_deref(), Some("jump")); // 大小写不敏感：先 lower 再查白名单
        assert_eq!(pick_action("[[action:jump]]").as_deref(), Some("jump"));
        assert_eq!(pick_action("[[action:launch_missiles]]"), None);
        assert_eq!(strip_action_tag("今天也辛苦啦 [[action:pat]]"), "今天也辛苦啦");
    }

    #[test]
    fn redaction_hides_keys() {
        let s = redact("Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456");
        assert!(s.contains("[redacted]"));
        assert!(!s.contains("abcdefghijklmnop"));
    }

    #[test]
    fn version_parse_handles_suffix() {
        assert_eq!(parse_version("v2.0.0-beta1"), vec![2, 0, 0]);
        assert_eq!(parse_version("10.20.30"), vec![10, 20, 30]);
    }
}

fn main() {
    run();
}
