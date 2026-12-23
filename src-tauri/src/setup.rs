//! 首次准备一键下载：FFmpeg 与 Whisper GGML 模型。
//! 流式下载 → 校验 → 解压/落盘 → 更新设置，并通过 `clipscribe://setup-progress` 推送进度。

use crate::backend::State;
use clipscribe_core::native::R;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_SETUP_PROGRESS: &str = "clipscribe://setup-progress";

struct ActiveDownload {
    #[allow(dead_code)]
    kind: String,
    cancel: Arc<AtomicBool>,
}

static ACTIVE: OnceLock<Mutex<Option<ActiveDownload>>> = OnceLock::new();

fn active_slot() -> &'static Mutex<Option<ActiveDownload>> {
    ACTIVE.get_or_init(|| Mutex::new(None))
}

fn emit_progress(
    app: &AppHandle,
    kind: &str,
    status: &str,
    received: u64,
    total: u64,
    message: &str,
) {
    let percent = if total > 0 {
        ((received as f64 / total as f64) * 100.0).clamp(0.0, 100.0).round() as u32
    } else if status == "done" {
        100
    } else {
        0
    };
    let _ = app.emit(
        EVENT_SETUP_PROGRESS,
        json!({
            "kind": kind,
            "status": status,
            "received": received,
            "total": total,
            "percent": percent,
            "message": message,
        }),
    );
}

enum DownloadError {
    Cancelled,
    Failed(String),
}

impl DownloadError {
    fn message(self) -> String {
        match self {
            DownloadError::Cancelled => "下载已取消".to_owned(),
            DownloadError::Failed(m) => m,
        }
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(90))
        .timeout_write(Duration::from_secs(30))
        .redirects(5)
        .user_agent("ClipScribe/3.1 setup-downloader")
        .build()
}

fn download_to_file(
    app: &AppHandle,
    kind: &str,
    url: &str,
    target: &Path,
    cancel: &AtomicBool,
) -> Result<(u64, u64), DownloadError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| DownloadError::Failed(format!("创建下载目录失败：{e}")))?;
    }
    let response = agent().get(url).call().map_err(|e| match e {
        ureq::Error::Status(code, _) => {
            DownloadError::Failed(format!("下载失败（HTTP {code}），请检查网络或切换国内镜像"))
        }
        ureq::Error::Transport(t) => {
            DownloadError::Failed(format!("下载失败：{t}，请检查网络或切换国内镜像"))
        }
    })?;
    let total = response
        .header("Content-Length")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let content_type = response.header("Content-Type").unwrap_or("").to_owned();
    if content_type.to_ascii_lowercase().contains("text/html") {
        return Err(DownloadError::Failed(
            "下载地址返回了网页而不是文件，请切换镜像或稍后再试".to_owned(),
        ));
    }
    let mut reader = response.into_reader();
    let mut file =
        File::create(target).map_err(|e| DownloadError::Failed(format!("创建下载文件失败：{e}")))?;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    emit_progress(app, kind, "downloading", 0, total, "正在连接下载源…");
    loop {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = fs::remove_file(target);
            return Err(DownloadError::Cancelled);
        }
        let read = reader
            .read(&mut buffer)
            .map_err(|e| DownloadError::Failed(format!("读取下载数据失败：{e}")))?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])
            .map_err(|e| DownloadError::Failed(format!("写入下载文件失败：{e}")))?;
        received += read as u64;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            emit_progress(
                app,
                kind,
                "downloading",
                received,
                total,
                if total > 0 {
                    "正在下载…"
                } else {
                    "正在下载（源未提供文件大小）…"
                },
            );
            last_emit = Instant::now();
        }
    }
    file.flush()
        .map_err(|e| DownloadError::Failed(format!("刷新下载文件失败：{e}")))?;
    drop(file);
    if total > 0 && received < total {
        let _ = fs::remove_file(target);
        return Err(DownloadError::Failed(format!(
            "下载不完整：只收到 {} / {} 字节，请重试",
            received, total
        )));
    }
    if received == 0 {
        let _ = fs::remove_file(target);
        return Err(DownloadError::Failed("下载结果为空文件".to_owned()));
    }
    emit_progress(app, kind, "downloading", received, total.max(received), "下载完成");
    Ok((received, total))
}

fn first_line(text: &str) -> String {
    text.lines()
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(120)
        .collect()
}

fn find_file_recursive(dir: &Path, name: &str, depth: u32) -> Option<PathBuf> {
    if depth > 8 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case(name))
                .unwrap_or(false);
            if file_name {
                return Some(path);
            }
        } else if path.is_dir() {
            dirs.push(path);
        }
    }
    for sub in dirs {
        if let Some(found) = find_file_recursive(&sub, name, depth + 1) {
            return Some(found);
        }
    }
    None
}

fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| format!("创建解压目录失败：{e}"))?;
    #[cfg(windows)]
    let mut attempts: Vec<(String, Vec<String>)> = vec![(
        "tar.exe".to_owned(),
        vec![
            "-xf".to_owned(),
            zip.to_string_lossy().into_owned(),
            "-C".to_owned(),
            dest.to_string_lossy().into_owned(),
        ],
    )];
    #[cfg(windows)]
    attempts.push((
        "powershell.exe".to_owned(),
        vec![
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-Command".to_owned(),
            format!(
                "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                zip.to_string_lossy().replace('\'', "''"),
                dest.to_string_lossy().replace('\'', "''")
            ),
        ],
    ));
    #[cfg(not(windows))]
    let attempts: Vec<(String, Vec<String>)> = vec![(
        "unzip".to_owned(),
        vec![
            "-o".to_owned(),
            zip.to_string_lossy().into_owned(),
            "-d".to_owned(),
            dest.to_string_lossy().into_owned(),
        ],
    )];
    let mut last_error = String::new();
    for (program, args) in attempts {
        match Command::new(&program).args(&args).output() {
            Ok(output) if output.status.success() => return Ok(()),
            Ok(output) => {
                last_error = format!(
                    "{program} 解压失败：{}",
                    String::from_utf8_lossy(&output.stderr).trim()
                );
            }
            Err(e) => last_error = format!("无法启动 {program}：{e}"),
        }
    }
    Err(if last_error.is_empty() {
        "解压 FFmpeg 压缩包失败".to_owned()
    } else {
        last_error
    })
}

fn finish_download(
    app: &AppHandle,
    kind: &str,
    result: R<Value>,
) -> R<Value> {
    match result {
        Ok(value) => {
            let message = value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("已完成")
                .to_owned();
            emit_progress(app, kind, "done", 1, 1, &message);
            Ok(value)
        }
        Err(message) => {
            emit_progress(app, kind, "error", 0, 0, &message);
            Err(message)
        }
    }
}

fn download_ffmpeg(app: &AppHandle, state: &State, cancel: &AtomicBool) -> R<Value> {
    let downloads = state.data_dir().join("downloads");
    fs::create_dir_all(&downloads).map_err(|e| format!("创建下载目录失败：{e}"))?;
    let part = downloads.join("ffmpeg-essentials.zip.part");
    let url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
    emit_progress(app, "ffmpeg", "downloading", 0, 0, "正在下载 FFmpeg…");
    let (received, _total) = match download_to_file(app, "ffmpeg", url, &part, cancel) {
        Ok(v) => v,
        Err(DownloadError::Cancelled) => {
            emit_progress(app, "ffmpeg", "cancelled", 0, 0, "已取消下载 FFmpeg");
            return Ok(json!({ "kind": "ffmpeg", "cancelled": true }));
        }
        Err(e) => return Err(format!("FFmpeg 下载失败：{}", e.message())),
    };
    // 校验 zip 魔数，避免把错误页/不完整内容当压缩包。
    let mut magic = [0u8; 4];
    let mut f = File::open(&part).map_err(|e| format!("打开下载包失败：{e}"))?;
    let _ = f.read(&mut magic);
    drop(f);
    if &magic[..2] != b"PK" {
        let _ = fs::remove_file(&part);
        return Err("下载的 FFmpeg 压缩包格式不正确（可能被网络拦截），请稍后重试".to_owned());
    }
    if cancel.load(Ordering::Relaxed) {
        let _ = fs::remove_file(&part);
        emit_progress(app, "ffmpeg", "cancelled", 0, 0, "已取消下载 FFmpeg");
        return Ok(json!({ "kind": "ffmpeg", "cancelled": true }));
    }
    emit_progress(
        app,
        "ffmpeg",
        "extracting",
        received,
        received.max(1),
        "正在解压 FFmpeg…",
    );
    let extract_dir = downloads.join(format!("ffmpeg-extract-{}", std::process::id()));
    let _ = fs::remove_dir_all(&extract_dir);
    let result: R<Value> = (|| {
        extract_zip(&part, &extract_dir)?;
        let exe_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let found = find_file_recursive(&extract_dir, exe_name, 0)
            .ok_or_else(|| "压缩包中没有找到 ffmpeg 可执行文件".to_owned())?;
        let target_dir = state.data_dir().join("tools").join("ffmpeg");
        fs::create_dir_all(&target_dir).map_err(|e| format!("创建 FFmpeg 目录失败：{e}"))?;
        let target = target_dir.join(exe_name);
        let staged = target_dir.join(format!("{exe_name}.new"));
        fs::copy(&found, &staged).map_err(|e| format!("复制 FFmpeg 失败：{e}"))?;
        // 覆盖最旧文件；如果旧文件正在使用会失败，此时保留旧版并报错。
        if target.exists() {
            if let Err(e) = fs::remove_file(&target) {
                let _ = fs::remove_file(&staged);
                return Err(format!("无法替换正在使用的 FFmpeg（{}），请重启应用后再试", e));
            }
        }
        fs::rename(&staged, &target).map_err(|e| {
            let _ = fs::remove_file(&staged);
            format!("写入 FFmpeg 失败：{e}")
        })?;
        let output = Command::new(&target)
            .arg("-version")
            .output()
            .map_err(|e| format!("无法运行新下载的 FFmpeg：{e}"))?;
        if !output.status.success() {
            let _ = fs::remove_file(&target);
            return Err("下载的 FFmpeg 无法运行（-version 失败），已删除该文件".to_owned());
        }
        let version = first_line(&String::from_utf8_lossy(&output.stdout));
        let path_text = target.to_string_lossy().into_owned();
        let settings = state.apply_settings_patch(json!({ "ffmpegPath": path_text }))?;
        Ok(json!({
            "kind": "ffmpeg",
            "cancelled": false,
            "path": path_text,
            "version": version,
            "bytes": received,
            "message": format!("FFmpeg 已就绪：{version}"),
            "settings": settings,
        }))
    })();
    let _ = fs::remove_file(&part);
    let _ = fs::remove_dir_all(&extract_dir);
    finish_download(app, "ffmpeg", result)
}

fn model_min_bytes(model: &str) -> u64 {
    match model {
        "tiny" => 10 * 1024 * 1024,
        "small" => 100 * 1024 * 1024,
        _ => 30 * 1024 * 1024,
    }
}

fn download_model(
    app: &AppHandle,
    state: &State,
    model: &str,
    mirror: bool,
    cancel: &AtomicBool,
) -> R<Value> {
    let model = model.trim().to_ascii_lowercase();
    if !matches!(model.as_str(), "tiny" | "base" | "small") {
        return Err("不支持的模型规格（可选 tiny / base / small）".to_owned());
    }
    let file_name = format!("ggml-{model}.bin");
    let base = if mirror {
        "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main"
    } else {
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main"
    };
    let url = format!("{base}/{file_name}");
    let models_dir = state.data_dir().join("models");
    fs::create_dir_all(&models_dir).map_err(|e| format!("创建模型目录失败：{e}"))?;
    let part = models_dir.join(format!("{file_name}.part"));
    emit_progress(app, "model", "downloading", 0, 0, "正在连接模型下载源…");
    let (received, _total) = match download_to_file(app, "model", &url, &part, cancel) {
        Ok(v) => v,
        Err(DownloadError::Cancelled) => {
            emit_progress(app, "model", "cancelled", 0, 0, "已取消下载模型");
            return Ok(json!({ "kind": "model", "cancelled": true }));
        }
        Err(e) => return Err(format!("模型下载失败：{}", e.message())),
    };
    let result: R<Value> = (|| {
        if received < model_min_bytes(&model) {
            let _ = fs::remove_file(&part);
            return Err(format!(
                "模型文件不完整（仅 {:.1} MB），请重试或切换国内镜像",
                received as f64 / 1024.0 / 1024.0
            ));
        }
        let mut head = [0u8; 16];
        let mut f = File::open(&part).map_err(|e| format!("打开模型文件失败：{e}"))?;
        let n = f.read(&mut head).unwrap_or(0);
        drop(f);
        if n > 0 && head[0] == b'<' {
            let _ = fs::remove_file(&part);
            return Err("下载到的是网页而不是模型文件，请切换国内镜像或稍后再试".to_owned());
        }
        let target = models_dir.join(&file_name);
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        fs::rename(&part, &target).map_err(|e| format!("保存模型文件失败：{e}"))?;
        let path_text = target.to_string_lossy().into_owned();
        let settings = state.apply_settings_patch(json!({ "modelPath": path_text }))?;
        Ok(json!({
            "kind": "model",
            "cancelled": false,
            "path": path_text,
            "model": model,
            "bytes": received,
            "message": format!("Whisper {model} 模型已就绪（{:.1} MB）", received as f64 / 1024.0 / 1024.0),
            "settings": settings,
        }))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    finish_download(app, "model", result)
}

fn begin(kind: &str) -> Result<Arc<AtomicBool>, String> {
    let mut slot = active_slot()
        .lock()
        .map_err(|_| "下载状态锁异常".to_owned())?;
    if let Some(active) = slot.as_ref() {
        if !active.cancel.load(Ordering::Relaxed) {
            return Err("已有下载任务正在进行，请等待完成或先取消".to_owned());
        }
    }
    let cancel = Arc::new(AtomicBool::new(false));
    *slot = Some(ActiveDownload {
        kind: kind.to_owned(),
        cancel: cancel.clone(),
    });
    Ok(cancel)
}

/// 一键下载 FFmpeg 或 Whisper 模型。成功后自动写入设置并返回最新设置视图。
#[tauri::command]
pub async fn setup_download(
    app: AppHandle,
    kind: String,
    mirror: Option<bool>,
    model: Option<String>,
) -> R<Value> {
    let state = app.state::<State>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let kind = kind.trim().to_ascii_lowercase();
        if !matches!(kind.as_str(), "ffmpeg" | "model") {
            return Err("kind 只能是 ffmpeg 或 model".to_owned());
        }
        let cancel = begin(&kind)?;
        let result = match kind.as_str() {
            "ffmpeg" => download_ffmpeg(&app, &state, &cancel),
            "model" => download_model(
                &app,
                &state,
                model.as_deref().unwrap_or("base"),
                mirror.unwrap_or(false),
                &cancel,
            ),
            _ => unreachable!(),
        };
        if let Ok(mut slot) = active_slot().lock() {
            *slot = None;
        }
        result
    })
    .await
    .map_err(|e| format!("下载任务异常：{e}"))?
}

/// 取消正在进行的下载任务。
#[tauri::command]
pub fn setup_cancel_download() -> R<Value> {
    let slot = active_slot()
        .lock()
        .map_err(|_| "下载状态锁异常".to_owned())?;
    match slot.as_ref() {
        Some(active) => {
            active.cancel.store(true, Ordering::Relaxed);
            Ok(json!({ "cancelled": true }))
        }
        None => Ok(json!({ "cancelled": false })),
    }
}