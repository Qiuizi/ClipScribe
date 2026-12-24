//! 新版统一网关的 Tauri 适配层。
//!
//! 旧版 `backend::*` 命令保持原样；新前端只需要调用一个 `gateway_execute`，
//! 用统一的 `GatewayRequest` / `GatewayResponse` 信封访问 Rust 核心。
//! 后台任务与工程变更通过 `clipscribe://task`、`clipscribe://project-changed` 事件推送。

use clipscribe_ai::{
    gateway_command_for_tool, run_agent_turn, skill_prompt, system_prompt, AiConfig, ChatTurn,
    OpenAiClient, ToolRuntime, BUILTIN_AI_COMMANDS,
};
use clipscribe_app::events::EventSink;
use clipscribe_app::tasks::TaskInfo;
use clipscribe_commands::{GatewayRequest, GatewayResponse, Origin};
use clipscribe_domain::ids::ProjectId;
use clipscribe_domain::{AppError, ErrorCode, Result as AppResult};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_TASK: &str = "clipscribe://task";
pub const EVENT_PROJECT_CHANGED: &str = "clipscribe://project-changed";
/// 外部 MCP 创建/更新了草稿会话时通知界面刷新变更单。
pub const EVENT_MCP_SESSION: &str = "clipscribe://mcp-session";

/// 把 `AppService` 的任务/工程事件转发为 Tauri 窗口事件。
pub struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn task_updated(&self, task: &TaskInfo) {
        let _ = self.app.emit(EVENT_TASK, task);
    }

    fn project_changed(&self, project_id: &ProjectId, revision: u64, reason: &str) {
        let _ = self.app.emit(
            EVENT_PROJECT_CHANGED,
            json!({
                "projectId": project_id,
                "revision": revision,
                "reason": reason,
            }),
        );
    }
}

/// 统一网关入口：始终返回 `GatewayResponse` 信封（`ok/data/error`），不抛字符串错误。
///
/// 同步命令放在阻塞线程池执行，避免导出、字幕导入等耗时操作卡住窗口事件循环。
/// 前端调用示例：`invoke('gateway_execute', { request: { command: 'project.create', payload: { name: '新项目' } } })`。
#[tauri::command]
pub async fn gateway_execute(app: AppHandle, request: GatewayRequest) -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::backend::State>().inner().clone();
        let response = state.gateway_execute(request, Origin::Ui);
        response_to_value(response)
    })
    .await
    .unwrap_or_else(|e| {
        json!({
            "ok": false,
            "error": {
                "code": "INTERNAL",
                "message": format!("网关任务执行失败：{e}"),
                "retryable": false
            }
        })
    })
}

/// 供后续外部 MCP / 内置 AI 适配层复用的带来源入口。
#[allow(dead_code)]
pub fn gateway_execute_with_origin(
    app: &AppHandle,
    request: GatewayRequest,
    origin: Origin,
) -> Value {
    let state = app.state::<crate::backend::State>().inner().clone();
    let response = state.gateway_execute(request, origin);
    response_to_value(response)
}

// ---------------------------------------------------------------------------
// 内置 BYOK AI：读取/起草工具循环 + 待确认变更单
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatPayload {
    #[serde(default)]
    pub project_id: Option<String>,
    pub message: String,
    #[serde(default)]
    pub history: Vec<ChatTurn>,
    /// 可选：启用的内置剪辑 Skill（oral-polish / interview-highlights / tutorial-clips / travel-vlog）。
    #[serde(default)]
    pub skill_id: Option<String>,
}

struct GatewayToolRuntime {
    state: crate::backend::State,
    sessions: Vec<String>,
}

impl ToolRuntime for GatewayToolRuntime {
    fn execute(&mut self, name: &str, args: Value) -> AppResult<Value> {
        let Some(command) = gateway_command_for_tool(name) else {
            return Err(AppError::new(
                ErrorCode::UnsupportedCommand,
                format!("内置 AI 不允许调用工具 {name}"),
            ));
        };
        if !BUILTIN_AI_COMMANDS.contains(&command) {
            return Err(AppError::new(
                ErrorCode::UnsupportedCommand,
                format!("命令 {command} 不在内置 AI 白名单内"),
            ));
        }
        let session_arg = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let mut payload = args;
        if name == "get_captions_markdown" {
            if payload.get("format").is_none() {
                payload["format"] = json!("aiMarkdown");
            }
            if payload.get("scope").is_none() {
                payload["scope"] = json!("export");
            }
        }
        let data = self
            .state
            .gateway_result(GatewayRequest::new(command, payload), Origin::BuiltinAi)?;
        match name {
            "begin_edit" | "apply_ops" => {
                if let Some(session_id) = data["sessionId"].as_str() {
                    if !self.sessions.iter().any(|s| s == session_id) {
                        self.sessions.push(session_id.to_owned());
                    }
                }
            }
            "discard_edit" => {
                let session_id = data["sessionId"]
                    .as_str()
                    .map(str::to_owned)
                    .or(session_arg);
                if let Some(session_id) = session_id {
                    self.sessions.retain(|s| s != &session_id);
                }
            }
            _ => {}
        }
        Ok(data)
    }
}

fn envelope_error(err: &AppError) -> Value {
    json!({
        "ok": false,
        "error": serde_json::to_value(err).unwrap_or_else(|_| json!({
            "code": err.code.as_str(),
            "message": err.message,
            "retryable": err.retryable
        }))
    })
}

fn run_ai_chat(state: crate::backend::State, payload: AiChatPayload) -> AppResult<Value> {
    let message = payload.message.trim();
    if message.is_empty() {
        return Err(AppError::invalid("消息不能为空"));
    }
    if message.chars().count() > 12_000 {
        return Err(AppError::invalid("消息过长（最多 12000 字）"));
    }
    let settings = state.settings_view()?;
    let secret = state.ai_secret()?;
    let config = AiConfig::from_settings(&settings, &secret)?;
    let client = OpenAiClient::new(&config)?;
    let history: Vec<ChatTurn> = payload
        .history
        .iter()
        .rev()
        .take(16)
        .rev()
        .map(|turn| ChatTurn {
            role: turn.role.clone(),
            content: turn.content.chars().take(4000).collect(),
        })
        .collect();
    let mut prompt = system_prompt(payload.project_id.as_deref(), None);
    if let Some(skill_id) = payload.skill_id.as_deref().filter(|s| !s.trim().is_empty()) {
        // 自定义 SKILL.md 目录随 ai.skills 一起加载；找不到时再回退内置技能。
        let library: Vec<clipscribe_ai::AiSkill> = state
            .gateway_result(GatewayRequest::new("ai.skills", json!({})), Origin::BuiltinAi)
            .ok()
            .and_then(|value| serde_json::from_value(value["skills"].clone()).ok())
            .unwrap_or_default();
        let suffix = clipscribe_ai::skill_prompt_from(skill_id, &library)
            .or_else(|| skill_prompt(skill_id));
        match suffix {
            Some(suffix) => prompt.push_str(&suffix),
            None => return Err(AppError::invalid(format!("未知的剪辑 Skill：{skill_id}"))),
        }
    }
    let mut runtime = GatewayToolRuntime {
        state: state.clone(),
        sessions: Vec::new(),
    };
    let outcome = run_agent_turn(
        &client,
        &mut runtime,
        &prompt,
        &history,
        message,
        8,
    )?;
    let mut pending_edits = Vec::new();
    for session_id in &runtime.sessions {
        let Ok(mut review) = state.gateway_result(
            GatewayRequest::new("edit.review", json!({ "sessionId": session_id })),
            Origin::BuiltinAi,
        ) else {
            continue;
        };
        let summary_non_empty = review["summary"]
            .as_array()
            .map(|items| !items.is_empty())
            .unwrap_or(false);
        let has_changes = review["changes"]["hasChanges"]
            .as_bool()
            .unwrap_or(summary_non_empty)
            || summary_non_empty;
        if !has_changes {
            continue;
        }
        if let Some(obj) = review.as_object_mut() {
            // 不把完整草稿视图塞进对话响应；用户要预览时由界面调用 edit.review 获取。
            obj.remove("draft");
        }
        pending_edits.push(json!({
            "sessionId": session_id,
            "projectId": review["projectId"],
            "review": review,
        }));
    }
    Ok(json!({
        "reply": outcome.reply,
        "toolCalls": outcome.tool_trace,
        "pendingEdits": pending_edits,
        "steps": outcome.steps,
        "skillId": payload.skill_id,
    }))
}

#[tauri::command]
pub async fn ai_chat(app: AppHandle, payload: AiChatPayload) -> Value {
    let state = app.state::<crate::backend::State>().inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || run_ai_chat(state, payload))
        .await
        .unwrap_or_else(|e| Err(AppError::internal(format!("AI 任务执行失败：{e}"))));
    match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(err) => envelope_error(&err),
    }
}

#[tauri::command]
pub fn ai_status(app: AppHandle) -> Value {
    let state = app.state::<crate::backend::State>().inner().clone();
    let result: AppResult<Value> = (|| {
        let settings = state.settings_view()?;
        let has_key = state.ai_secret().is_ok();
        let base_url = settings["ai"]["baseUrl"].as_str().unwrap_or("").to_owned();
        let model = settings["ai"]["model"].as_str().unwrap_or("").to_owned();
        let ready = has_key && !base_url.trim().is_empty() && !model.trim().is_empty();
        Ok(json!({
            "hasApiKey": has_key,
            "baseUrl": base_url,
            "model": model,
            "ready": ready,
        }))
    })();
    match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(err) => envelope_error(&err),
    }
}

#[tauri::command]
pub fn mcp_status(app: AppHandle) -> Value {
    let state = app.state::<crate::backend::State>().inner().clone();
    json!({ "ok": true, "data": state.mcp_status_value() })
}

/// 新界面使用的预览地址解析：只放行已打开工程的素材（或旧授权表），再交给 asset 协议。
#[tauri::command]
pub fn preview_media(app: AppHandle, path: String) -> std::result::Result<String, String> {
    let state = app.state::<crate::backend::State>().inner().clone();
    state.preview_path(&path)
}

/// 新界面统一文件对话框：purpose = openProject | saveProject | saveVideo | saveCaptions | pickModel | pickFfmpeg。
#[tauri::command]
pub async fn pick_path(purpose: String, suggested: Option<String>) -> Option<String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let stem = suggested.unwrap_or_default();
        match purpose.as_str() {
            "openProject" => rfd::FileDialog::new()
                .set_title("打开 ClipScribe 工程")
                .add_filter("ClipScribe 工程", &["json", "clipscribe"])
                .pick_file(),
            "saveProject" => rfd::FileDialog::new()
                .set_title("工程另存为")
                .add_filter("ClipScribe 工程", &["json"])
                .set_file_name(if stem.is_empty() { "project.clipscribe.json".to_owned() } else { stem })
                .save_file(),
            "saveVideo" => rfd::FileDialog::new()
                .set_title("导出视频")
                .add_filter("视频", &["mp4", "mov", "mkv"])
                .add_filter("音频", &["mp3", "m4a", "wav"])
                .set_file_name(if stem.is_empty() { "clipscribe-export.mp4".to_owned() } else { stem })
                .save_file(),
            "saveCaptions" => rfd::FileDialog::new()
                .set_title("导出字幕/文稿")
                .add_filter("字幕与文稿", &["srt", "md", "txt"])
                .set_file_name(if stem.is_empty() { "captions.srt".to_owned() } else { stem })
                .save_file(),
            "pickModel" => rfd::FileDialog::new()
                .set_title("选择 Whisper GGML 模型")
                .add_filter("Whisper 模型", &["bin"])
                .pick_file(),
            "pickBroll" => rfd::FileDialog::new()
                .set_title("选择 B-roll / 画中画素材")
                .add_filter(
                    "视频与图片",
                    &["mp4", "mov", "m4v", "webm", "mkv", "png", "jpg", "jpeg", "webp", "bmp", "gif"],
                )
                .add_filter("视频", &["mp4", "mov", "m4v", "webm", "mkv"])
                .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
                .pick_file(),
            "pickMusic" => rfd::FileDialog::new()
                .set_title("选择背景音乐 / 音效")
                .add_filter("音频", &["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac", "aiff"])
                .pick_file(),
            "pickFfmpeg" => {
                #[cfg(windows)]
                let dialog = rfd::FileDialog::new()
                    .set_title("选择 FFmpeg 可执行文件")
                    .add_filter("FFmpeg", &["exe"]);
                #[cfg(not(windows))]
                let dialog = rfd::FileDialog::new().set_title("选择 FFmpeg 可执行文件");
                dialog.pick_file()
            }
            _ => None,
        }
    })
    .await
    .ok()
    .flatten();
    result.and_then(|path| clipscribe_core::native::local(&path).ok().map(|p| clipscribe_core::native::strpath(&p)))
}

fn response_to_value(response: GatewayResponse) -> Value {
    serde_json::to_value(response).unwrap_or_else(|e| {
        json!({
            "ok": false,
            "error": {
                "code": "INTERNAL",
                "message": format!("网关响应序列化失败：{e}"),
                "retryable": false
            }
        })
    })
}