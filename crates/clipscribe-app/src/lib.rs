//! 应用服务门面：项目注册表、编辑会话、历史与统一网关命令。
//!
//! 本 crate 不依赖 Tauri，可用普通集成测试在无窗口环境跑完整流程。
//! UI、内置 AI、外部 MCP 与测试最终都通过 `execute(GatewayRequest)` 进入这里。

pub mod events;
pub mod highlights;
pub mod history;
pub mod inspect;
pub mod session;
pub mod tasks;

use clipscribe_commands::{
    command_spec, GatewayRequest, GatewayResponse, Origin, COMMAND_SPECS,
};
use clipscribe_domain::ids::{
    ClipId, IdGen, ProjectId, SessionId, SourceId, StdIdGen, TrackId, PREFIX_CLIP,
    PREFIX_LINK_GROUP, PREFIX_PROJECT, PREFIX_SESSION, PREFIX_SOURCE, PREFIX_TRACK,
};
use clipscribe_domain::invariants::ensure_valid;
use clipscribe_domain::ops::{CaptionDraft, EditOp};
use clipscribe_domain::project::{
    Aspect, CaptionSource, Clip, ClipOverlay, ProjectV2, Source, SourceFingerprint,
    SourceMedia, Track, TrackKind, Transcript, TranscriptSentence,
};
use clipscribe_domain::time::{from_secs_f64, to_secs, Ticks};
use clipscribe_domain::timeline::timeline_duration_tick;
use clipscribe_domain::view::ProjectView;
use clipscribe_domain::{AppError, ErrorCode, Result};
use clipscribe_engine::{
    make_ai_markdown, make_markdown, make_srt, parse_srt_cues, probe_media, read_text_file,
    render_project, transcribe_media, transcript_text, waveform_media, ExportCue, ExportFormat,
    TranscriptMetadata,
};
use events::EventSink;
use history::{History, HistoryStatus};
use serde::Deserialize;
use serde_json::{json, Value};
use session::{
    EditSession, SessionReview, SessionState, MAX_OPEN_SESSIONS_PER_PROJECT,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use tasks::{TaskKind, TaskRegistry, TaskStatus};
use thread::Builder as ThreadBuilder;

type ClockFn = Box<dyn Fn() -> String + Send + Sync>;

const ASR_MODEL_FILE_NAMES: &[&str] = &["ggml-small.bin", "ggml-base.bin", "ggml-tiny.bin"];

fn path_text(path: Option<&Path>) -> String {
    path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

/// 在模型目录里挑选 Whisper 模型：先按内置推荐顺序，再接受任意 `ggml-*.bin`。
fn find_asr_model_in(dir: &Path) -> Option<PathBuf> {
    for name in ASR_MODEL_FILE_NAMES {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let mut extra: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| {
            let name_ok = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase().starts_with("ggml-"))
                .unwrap_or(false);
            let ext_ok = path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("bin"))
                .unwrap_or(false);
            name_ok && ext_ok && path.is_file()
        })
        .collect();
    extra.sort();
    extra.into_iter().next()
}

/// 运行 `ffmpeg -version` 取首行；仅用于诊断展示，失败不影响可用性判断。
fn probe_ffmpeg_version(exe: &Path) -> Option<String> {
    let mut command = std::process::Command::new(exe);
    command
        .arg("-version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().next()?.trim();
    (!first.is_empty()).then(|| first.chars().take(160).collect())
}

struct ProjectSlot {
    project: ProjectV2,
    path: Option<PathBuf>,
    /// 最近一次保存/打开时的 revision；与 project.revision 不同即视为有未保存修改。
    saved_revision: u64,
    history: History,
    sessions: HashMap<SessionId, EditSession>,
}

impl ProjectSlot {
    fn new(project: ProjectV2, path: Option<PathBuf>, saved_revision: u64) -> Self {
        let history = History::new(&project);
        Self {
            project,
            path,
            saved_revision,
            history,
            sessions: HashMap::new(),
        }
    }

    fn is_dirty(&self) -> bool {
        self.project.revision != self.saved_revision
    }

    fn snapshot(&self) -> ProjectSnapshot {
        ProjectSnapshot {
            project: ProjectView::from_project(&self.project),
            dirty: self.is_dirty(),
            path: self
                .path
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned()),
            revision: self.project.revision,
            history: self.history.status(),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSnapshot {
    project: ProjectView,
    dirty: bool,
    path: Option<String>,
    revision: u64,
    history: HistoryStatus,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePayload {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    source_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SampleProjectPayload {
    #[serde(default)]
    regenerate: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewPayload {
    project_id: ProjectId,
    #[serde(default)]
    tick: Option<i64>,
    #[serde(default)]
    chunk_seconds: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaInspectPayload {
    project_id: ProjectId,
    #[serde(default)]
    source_id: Option<SourceId>,
    #[serde(default)]
    include_thumbnails: Option<bool>,
    #[serde(default)]
    thumbnail_count: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilmstripPayload {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    project_id: Option<ProjectId>,
    #[serde(default)]
    source_id: Option<SourceId>,
    #[serde(default)]
    start_tick: Option<Ticks>,
    #[serde(default)]
    end_tick: Option<Ticks>,
    #[serde(default)]
    count: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderCapturePayload {
    project_id: ProjectId,
    #[serde(default)]
    tick: Option<Ticks>,
    #[serde(default)]
    ticks: Option<Vec<Ticks>>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    width: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderCheckPayload {
    project_id: ProjectId,
    #[serde(default)]
    media_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightsSuggestPayload {
    project_id: ProjectId,
    #[serde(default)]
    max_candidates: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightCreatePayload {
    project_id: ProjectId,
    #[serde(default)]
    candidate_id: Option<String>,
    #[serde(default)]
    start_tick: Option<i64>,
    #[serde(default)]
    end_tick: Option<i64>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    cover_text: Option<String>,
    #[serde(default)]
    hook: Option<String>,
    #[serde(default)]
    aspect: Option<Aspect>,
    #[serde(default)]
    auto_clean: Option<bool>,
    #[serde(default)]
    phrase_captions: Option<bool>,
    #[serde(default)]
    save_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimelineAddPayload {
    project_id: ProjectId,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    source_id: Option<SourceId>,
    #[serde(default)]
    at_tick: Option<i64>,
    #[serde(default)]
    duration_tick: Option<i64>,
    #[serde(default)]
    volume: Option<f64>,
    #[serde(default)]
    fade_in_tick: Option<i64>,
    #[serde(default)]
    fade_out_tick: Option<i64>,
    #[serde(default)]
    overlay: Option<ClipOverlay>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AsrStartPayload {
    project_id: ProjectId,
    #[serde(default)]
    source_id: Option<SourceId>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    threads: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AsrCancelPayload {
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    project_id: Option<ProjectId>,
}

/// 后台转写完成后排队等待在主线程（下一次网关调用）合并进工程。
struct AsrCompletion {
    project_id: ProjectId,
    source_id: SourceId,
    language: String,
    model: Option<String>,
    cues: Vec<clipscribe_core::native::Cue>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenPayload {
    path: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectIdPayload {
    project_id: ProjectId,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavePayload {
    project_id: ProjectId,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveAsPayload {
    project_id: ProjectId,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdPayload {
    session_id: SessionId,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyOpsPayload {
    session_id: SessionId,
    ops: Vec<EditOp>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportRenderPayload {
    project_id: ProjectId,
    #[serde(default = "default_export_format")]
    format: String,
    destination_path: String,
}

fn default_export_format() -> String {
    "mp4".to_owned()
}

fn default_caption_export_format() -> String {
    "srt".to_owned()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskIdPayload {
    task_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsUpdatePayload {
    patch: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaProbePayload {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    project_id: Option<ProjectId>,
    #[serde(default)]
    source_id: Option<SourceId>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaWaveformPayload {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    project_id: Option<ProjectId>,
    #[serde(default)]
    source_id: Option<SourceId>,
    #[serde(default)]
    buckets: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptionsImportPayload {
    project_id: ProjectId,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptionsExportPayload {
    project_id: ProjectId,
    #[serde(default = "default_caption_export_format")]
    format: String,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptionExportFormat {
    Txt,
    Srt,
    Markdown,
    AiMarkdown,
}

impl CaptionExportFormat {
    fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "txt" | "text" => Ok(Self::Txt),
            "srt" => Ok(Self::Srt),
            "md" | "markdown" => Ok(Self::Markdown),
            "aimarkdown" | "ai_markdown" | "ai-markdown" | "ai" => Ok(Self::AiMarkdown),
            other => Err(AppError::invalid(format!(
                "不支持的字幕导出格式：{other}"
            ))
            .with_hint("支持 txt、srt、md、aiMarkdown")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Txt => "txt",
            Self::Srt => "srt",
            Self::Markdown => "md",
            Self::AiMarkdown => "aiMarkdown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptionExportScope {
    All,
    ExportRange,
}

impl CaptionExportScope {
    fn parse(raw: Option<&str>) -> Result<Self> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") | Some("all") | Some("timeline") | Some("full") => Ok(Self::All),
            Some("export") | Some("selection") => Ok(Self::ExportRange),
            Some(other) => Err(AppError::invalid(format!(
                "不支持的字幕导出范围：{other}"
            ))
            .with_hint("支持 all 或 export")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::ExportRange => "export",
        }
    }
}

/// 应用服务：持有已打开工程、编辑会话与撤销历史。
pub struct AppService {
    projects: HashMap<ProjectId, ProjectSlot>,
    data_dir: Option<PathBuf>,
    ffmpeg_path: Option<PathBuf>,
    asr_cli_path: Option<PathBuf>,
    id_gen: Arc<dyn IdGen>,
    clock: ClockFn,
    tasks: TaskRegistry,
    event_sink: Option<Arc<dyn EventSink>>,
    pending_asr: Arc<Mutex<Vec<AsrCompletion>>>,
    credential_target: String,
}

impl Default for AppService {
    fn default() -> Self {
        Self::new()
    }
}

impl AppService {
    pub fn new() -> Self {
        Self {
            projects: HashMap::new(),
            data_dir: None,
            ffmpeg_path: None,
            asr_cli_path: None,
            id_gen: Arc::new(StdIdGen::new()),
            clock: Box::new(clipscribe_storage::clock::utc_now_iso8601),
            tasks: TaskRegistry::new(),
            event_sink: None,
            pending_asr: Arc::new(Mutex::new(Vec::new())),
            credential_target: clipscribe_storage::credential::AI_KEY_TARGET.to_owned(),
        }
    }

    /// 注入 ID 生成器、时钟与数据目录（测试使用确定性实现）。
    pub fn with_deps(
        id_gen: Arc<dyn IdGen>,
        clock: ClockFn,
        data_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            projects: HashMap::new(),
            data_dir,
            ffmpeg_path: None,
            asr_cli_path: None,
            id_gen,
            clock,
            tasks: TaskRegistry::new(),
            event_sink: None,
            pending_asr: Arc::new(Mutex::new(Vec::new())),
            credential_target: clipscribe_storage::credential::AI_KEY_TARGET.to_owned(),
        }
    }

    /// 测试用：把凭据库目标名切到隔离条目，避免污染真实用户密钥。
    #[cfg(test)]
    pub(crate) fn set_credential_target_for_test(&mut self, target: impl Into<String>) {
        self.credential_target = target.into();
    }

    /// 读取当前生效的 AI 密钥（从系统凭据库读取，不经过 settings.json）。
    pub fn current_ai_secret(&self) -> Result<String> {
        let dir = self.require_data_dir()?;
        clipscribe_storage::credential::load_secret(&dir, &self.credential_target)?.ok_or_else(|| {
            AppError::new(ErrorCode::Ai, "尚未配置 AI API Key")
                .with_hint("在设置 → AI 中保存密钥（存入系统凭据库）")
        })
    }

    /// 配置本地 whisper-cli 可执行文件（桌面端启动时注入）。
    pub fn set_asr_cli_path(&mut self, path: Option<PathBuf>) {
        self.asr_cli_path = path;
    }

    /// 返回所有已打开工程引用的素材路径（供桌面端预览做白名单校验）。
    pub fn known_source_paths(&self) -> Vec<String> {
        self.projects
            .values()
            .flat_map(|slot| slot.project.sources.iter().map(|source| source.path.clone()))
            .collect()
    }

    pub fn asr_cli_path(&self) -> Option<&Path> {
        self.asr_cli_path.as_deref()
    }

    /// 注入桌面端事件出口；不注入时任务状态仍可通过 task.status/list 查询。
    pub fn set_event_sink(&mut self, sink: Option<Arc<dyn EventSink>>) {
        self.event_sink = sink;
    }

    pub fn tasks(&self) -> &TaskRegistry {
        &self.tasks
    }

    fn notify_project_changed(&self, project_id: &ProjectId, revision: u64, reason: &str) {
        if let Some(sink) = &self.event_sink {
            sink.project_changed(project_id, revision, reason);
        }
    }

    fn require_ffmpeg(&self) -> Result<PathBuf> {
        let path = self.ffmpeg_path.clone().ok_or_else(|| {
            AppError::new(ErrorCode::Ffmpeg, "尚未配置 FFmpeg 路径，无法处理媒体")
                .with_hint("在「开剪前准备」或设置 → 转写与输出中选择 ffmpeg.exe，或把它放到程序 resources/ffmpeg/ 目录")
        })?;
        if !path.is_file() {
            return Err(AppError::new(
                ErrorCode::Ffmpeg,
                format!("找不到 FFmpeg 可执行文件：{}", path.display()),
            )
            .with_hint("在「开剪前准备」或设置 → 转写与输出中选择 ffmpeg.exe，或把它放到程序 resources/ffmpeg/ 目录"));
        }
        Ok(path)
    }

    /// 解析媒体路径：优先 `path`，否则用 `projectId + sourceId` 从工程素材表取路径与已知时长。
    fn resolve_media(
        &self,
        path: Option<&str>,
        project_id: Option<&ProjectId>,
        source_id: Option<&SourceId>,
    ) -> Result<(String, Option<f64>)> {
        if let Some(path) = path.map(str::trim).filter(|p| !p.is_empty()) {
            return Ok((path.to_owned(), None));
        }
        match (project_id, source_id) {
            (Some(project_id), Some(source_id)) => {
                let slot = self.slot(project_id)?;
                let source = slot
                    .project
                    .sources
                    .iter()
                    .find(|s| &s.id == source_id)
                    .ok_or_else(|| {
                        AppError::new(
                            ErrorCode::SourceNotFound,
                            format!("找不到素材 {source_id}"),
                        )
                    })?;
                let duration = source
                    .media
                    .as_ref()
                    .map(|m| to_secs(m.duration_tick))
                    .filter(|d| *d > 0.0);
                Ok((source.path.clone(), duration))
            }
            (Some(project_id), None) => {
                let slot = self.slot(project_id)?;
                let source = slot.project.sources.first().ok_or_else(|| {
                    AppError::new(ErrorCode::SourceNotFound, "工程里还没有素材")
                })?;
                let duration = source
                    .media
                    .as_ref()
                    .map(|m| to_secs(m.duration_tick))
                    .filter(|d| *d > 0.0);
                Ok((source.path.clone(), duration))
            }
            (None, _) => Err(AppError::invalid("缺少 path，或同时提供 projectId 与 sourceId")),
        }
    }

    pub fn set_data_dir(&mut self, dir: Option<PathBuf>) {
        self.data_dir = dir;
    }

    pub fn data_dir(&self) -> Option<&Path> {
        self.data_dir.as_deref()
    }

    /// 配置导出使用的 FFmpeg 可执行文件（桌面端在 State 初始化时注入）。
    pub fn set_ffmpeg_path(&mut self, path: Option<PathBuf>) {
        self.ffmpeg_path = path;
    }

    pub fn ffmpeg_path(&self) -> Option<&Path> {
        self.ffmpeg_path.as_deref()
    }

    /// 默认以 UI 身份执行命令。
    pub fn execute(&mut self, request: GatewayRequest) -> GatewayResponse {
        self.execute_with_origin(request, Origin::Ui)
    }

    /// 带调用来源执行命令；UI、内置 AI、外部 MCP、CLI 共用同一个网关。
    pub fn execute_with_origin(&mut self, request: GatewayRequest, origin: Origin) -> GatewayResponse {
        match self.dispatch(&request, origin) {
            Ok(data) => GatewayResponse::ok(data),
            Err(error) => GatewayResponse::err(error),
        }
    }

    fn dispatch(&mut self, request: &GatewayRequest, _origin: Origin) -> Result<Value> {
        // 后台转写完成后，在下一次进入网关时合并进工程（一次提交、可撤销）。
        self.drain_asr_completions();
        let Some(spec) = command_spec(&request.command) else {
            return Err(AppError::new(
                ErrorCode::UnsupportedCommand,
                format!("未知命令：{}", request.command),
            )
            .with_hint("调用 app.capabilities 查看当前支持的命令"));
        };
        match request.command.as_str() {
            "app.capabilities" => Ok(json!({ "commands": COMMAND_SPECS })),
            "app.diagnostics" => self.cmd_app_diagnostics(),
            "app.sample_project" => self.cmd_app_sample_project(request),
            "project.create" => self.cmd_project_create(request),
            "project.open" => self.cmd_project_open(request),
            "project.view" => self.cmd_project_view(request),
            "project.save" => self.cmd_project_save(request),
            "project.save_as" => self.cmd_project_save_as(request),
            "project.autosave" => self.cmd_project_autosave(request),
            "project.recover" => self.cmd_project_recover(request),
            "edit.begin" => self.cmd_edit_begin(request),
            "edit.apply_ops" => self.cmd_edit_apply_ops(request),
            "edit.review" => self.cmd_edit_review(request),
            "edit.apply" => self.cmd_edit_apply(request),
            "edit.discard" => self.cmd_edit_discard(request),
            "history.undo" => self.cmd_history_undo(request),
            "history.redo" => self.cmd_history_redo(request),
            "history.status" => self.cmd_history_status(request),
            "timeline.add_broll" => self.cmd_timeline_add_broll(request),
            "timeline.add_music" => self.cmd_timeline_add_music(request),
            "highlights.suggest" => self.cmd_highlights_suggest(request),
            "highlights.create" => self.cmd_highlights_create(request),
            "export.render" => self.cmd_export_render(request),
            "export.submit" => self.cmd_export_submit(request),
            "project.close" => self.cmd_project_close(request),
            "project.recent" => self.cmd_project_recent(),
            "project.summary" => self.cmd_project_summary(request),
            "media.probe" => self.cmd_media_probe(request),
            "media.waveform" => self.cmd_media_waveform(request),
            "media.inspect" => self.cmd_media_inspect(request),
            "preview.plan" => self.cmd_preview_plan(request),
            "preview.prepare" => self.cmd_preview_prepare(request),
            "media.filmstrip" => self.cmd_media_filmstrip(request),
            "render.capture" => self.cmd_render_capture(request),
            "render.check" => self.cmd_render_check(request),
            "ai.skills" => self.cmd_ai_skills(),
            "captions.import_srt" => self.cmd_captions_import_srt(request),
            "captions.export" => self.cmd_captions_export(request),
            "settings.get" => self.cmd_settings_get(),
            "settings.update" => self.cmd_settings_update(request),
            "task.status" => self.cmd_task_status(request),
            "task.list" => self.cmd_task_list(),
            "task.cancel" => self.cmd_task_cancel(request),
            "asr.start" => self.cmd_asr_start(request),
            "asr.cancel" => self.cmd_asr_cancel(request),
            // 命令清单与 dispatch 必须保持同步；漏接时返回明确错误而不是 panic。
            other => Err(AppError::new(
                ErrorCode::NotImplemented,
                format!("命令 {other} 已登记但尚未接入（access={:?}）", spec.access),
            )),
        }
    }

    fn slot(&self, project_id: &ProjectId) -> Result<&ProjectSlot> {
        self.projects.get(project_id).ok_or_else(|| {
            AppError::new(
                ErrorCode::ProjectNotFound,
                format!("找不到工程 {project_id}"),
            )
            .with_hint("先调用 project.open 或 project.create")
        })
    }

    fn slot_mut(&mut self, project_id: &ProjectId) -> Result<&mut ProjectSlot> {
        self.projects.get_mut(project_id).ok_or_else(|| {
            AppError::new(
                ErrorCode::ProjectNotFound,
                format!("找不到工程 {project_id}"),
            )
            .with_hint("先调用 project.open 或 project.create")
        })
    }

    fn project_id_for_session(&self, session_id: &SessionId) -> Result<ProjectId> {
        self.projects
            .iter()
            .find(|(_, slot)| slot.sessions.contains_key(session_id))
            .map(|(pid, _)| pid.clone())
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::SessionNotFound,
                    format!("找不到编辑会话 {session_id}"),
                )
                .with_hint("会话可能已提交、已丢弃或工程已重新打开")
            })
    }

    fn require_data_dir(&self) -> Result<PathBuf> {
        self.data_dir.clone().ok_or_else(|| {
            AppError::new(
                ErrorCode::PathNotAllowed,
                "尚未配置应用数据目录，无法读写自动保存、设置与最近项目",
            )
            .with_hint("在应用启动时调用 AppService::set_data_dir")
        })
    }

    fn touch_recent_best_effort(&self, path: &Path, name: &str) {
        if let Some(dir) = &self.data_dir {
            let _ = clipscribe_storage::recent::touch_recent(dir, path, name, &(self.clock)());
        }
    }

    // -----------------------------------------------------------------------
    // 工程命令
    // -----------------------------------------------------------------------

    fn cmd_project_create(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: CreatePayload = request.parse_payload()?;
        let source_path = match payload.source_path.as_deref().map(str::trim) {
            Some("") => return Err(AppError::invalid("sourcePath 不能为空")),
            Some(path) => Some(path.to_owned()),
            None => None,
        };
        let now = (self.clock)();
        let id = ProjectId::new(self.id_gen.next(PREFIX_PROJECT));
        let mut name = payload
            .name
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty());
        let mut project = ProjectV2::empty(id.clone(), "未命名项目", now);
        if let Some(raw_path) = source_path {
            let ffmpeg = self.require_ffmpeg()?;
            let canonical = clipscribe_core::native::canonical(Path::new(&raw_path))
                .map_err(|e| AppError::new(ErrorCode::Io, e))?;
            let info = probe_media(&ffmpeg, &canonical)?;
            let duration_tick = from_secs_f64(info.duration)
                .filter(|tick| *tick > 0)
                .ok_or_else(|| AppError::new(ErrorCode::UnsupportedMedia, "无法读取素材时长"))?;
            if name.is_none() {
                name = canonical
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
            }
            let metadata = std::fs::metadata(&canonical).map_err(|e| {
                AppError::new(ErrorCode::Io, format!("无法读取素材信息：{e}"))
            })?;
            let mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            let source_id = SourceId::new(self.id_gen.next(PREFIX_SOURCE));
            let has_video = info.width > 0 && !info.video_codec.trim().is_empty();
            let has_audio = info.has_audio;
            let link_group = (has_video && has_audio)
                .then(|| self.id_gen.next(PREFIX_LINK_GROUP));
            let video_codec =
                (!info.video_codec.trim().is_empty()).then(|| info.video_codec.clone());
            let audio_codec =
                (!info.audio_codec.trim().is_empty()).then(|| info.audio_codec.clone());
            project.sources.push(Source {
                id: source_id.clone(),
                path: canonical.to_string_lossy().into_owned(),
                fingerprint: SourceFingerprint {
                    size: Some(metadata.len()),
                    mtime_ms,
                },
                media: Some(SourceMedia {
                    duration_tick,
                    width: (info.width > 0).then_some(info.width),
                    height: (info.height > 0).then_some(info.height),
                    fps: (info.fps > 0.0).then_some(info.fps),
                    has_audio: Some(has_audio),
                    video_codec,
                    audio_codec,
                    bitrate: Some(info.bitrate),
                }),
                legacy_detail: None,
            });
            for track in project.tracks.iter_mut() {
                let include = match track.kind {
                    TrackKind::Video => has_video,
                    TrackKind::Audio => has_audio,
                    TrackKind::Text | TrackKind::Overlay => false,
                };
                if include {
                    track.clips.push(Clip {
                        id: clipscribe_domain::ids::ClipId::new(self.id_gen.next(PREFIX_CLIP)),
                        source_id: source_id.clone(),
                        source_in_tick: 0,
                        source_out_tick: duration_tick,
                        timeline_start_tick: 0,
                        speed: 1.0,
                        volume: 1.0,
                        link_group: link_group.clone(),
                        enabled: true,
                        audio_fade_in_tick: 0,
                        audio_fade_out_tick: 0,
                        overlay: None,
                    });
                }
            }
            ensure_valid(&project)?;
        }
        if let Some(name) = name {
            project.name = name;
        }
        let slot = ProjectSlot::new(project, None, 0);
        let mut data = serde_json::to_value(slot.snapshot())?;
        self.projects.insert(id.clone(), slot);
        data["projectId"] = json!(id);
        self.notify_project_changed(&id, 0, "created");
        Ok(data)
    }

    fn cmd_project_open(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: OpenPayload = request.parse_payload()?;
        if payload.path.trim().is_empty() {
            return Err(AppError::invalid("path 不能为空"));
        }
        let path = PathBuf::from(&payload.path);
        let loaded = clipscribe_storage::load_project_file(&path, payload.name.as_deref())?;
        let project_id = loaded.project.project_id.clone();
        let saved_revision = loaded.project.revision;
        let project_name = loaded.project.name.clone();
        let slot = ProjectSlot::new(loaded.project, Some(path.clone()), saved_revision);
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["projectId"] = json!(project_id);
        data["migratedFrom"] = json!(loaded.migrated_from);
        data["warnings"] = json!(loaded.warnings);
        // 同一工程重复打开时，以磁盘内容为准替换旧槽位（旧会话自然失效）。
        self.projects.insert(project_id.clone(), slot);
        self.touch_recent_best_effort(&path, &project_name);
        self.notify_project_changed(&project_id, saved_revision, "opened");
        Ok(data)
    }

    fn cmd_project_view(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        Ok(serde_json::to_value(slot.snapshot())?)
    }

    fn cmd_project_save(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SavePayload = request.parse_payload()?;
        let now = (self.clock)();
        let slot = self.slot_mut(&payload.project_id)?;
        let target = match payload.path.as_deref().map(str::trim) {
            Some("") => return Err(AppError::invalid("保存路径不能为空")),
            Some(p) => PathBuf::from(p),
            None => slot.path.clone().ok_or_else(|| {
                AppError::invalid("该工程尚未指定保存路径")
                    .with_hint("传入 path，或使用 project.save_as")
            })?,
        };
        clipscribe_storage::save_project_atomic(&target, &slot.project)?;
        slot.path = Some(target.clone());
        slot.saved_revision = slot.project.revision;
        let saved_revision = slot.project.revision;
        let project_name = slot.project.name.clone();
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["savedAt"] = json!(now);
        data["projectId"] = json!(payload.project_id);
        self.touch_recent_best_effort(&target, &project_name);
        self.notify_project_changed(&payload.project_id, saved_revision, "saved");
        Ok(data)
    }

    fn cmd_project_save_as(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SaveAsPayload = request.parse_payload()?;
        if payload.path.trim().is_empty() {
            return Err(AppError::invalid("保存路径不能为空"));
        }
        let now = (self.clock)();
        let slot = self.slot_mut(&payload.project_id)?;
        let target = PathBuf::from(payload.path.trim());
        clipscribe_storage::save_project_atomic(&target, &slot.project)?;
        slot.path = Some(target.clone());
        slot.saved_revision = slot.project.revision;
        let saved_revision = slot.project.revision;
        let project_name = slot.project.name.clone();
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["savedAt"] = json!(now);
        data["projectId"] = json!(payload.project_id);
        self.touch_recent_best_effort(&target, &project_name);
        self.notify_project_changed(&payload.project_id, saved_revision, "saved");
        Ok(data)
    }

    fn cmd_project_autosave(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let data_dir = self.require_data_dir()?;
        let slot = self.slot(&payload.project_id)?;
        let path = clipscribe_storage::write_autosave(&data_dir, &slot.project)?;
        Ok(json!({
            "projectId": payload.project_id,
            "path": path.to_string_lossy(),
            "revision": slot.project.revision,
        }))
    }

    fn cmd_project_recover(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let data_dir = self.require_data_dir()?;
        let loaded = clipscribe_storage::load_autosave(&data_dir, &payload.project_id)?
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::ProjectNotFound,
                    format!("工程 {} 没有可恢复的自动保存", payload.project_id),
                )
                .with_hint("先调用 project.autosave 写入自动保存")
            })?;
        let id = loaded.project_id.clone();
        let revision = loaded.revision;
        // 恢复内容尚未正式保存到用户文件：saved_revision 设为哨兵值，使 dirty=true。
        let slot = ProjectSlot::new(loaded, None, u64::MAX);
        let mut data = serde_json::to_value(slot.snapshot())?;
        self.projects.insert(id.clone(), slot);
        data["projectId"] = json!(id);
        data["recovered"] = json!(true);
        self.notify_project_changed(&id, revision, "recovered");
        Ok(data)
    }

    fn cmd_project_close(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let slot = self.projects.remove(&payload.project_id).ok_or_else(|| {
            AppError::new(
                ErrorCode::ProjectNotFound,
                format!("找不到工程 {}", payload.project_id),
            )
            .with_hint("工程可能已经关闭")
        })?;
        let was_dirty = slot.is_dirty();
        let revision = slot.project.revision;
        self.notify_project_changed(&payload.project_id, revision, "closed");
        Ok(json!({
            "projectId": payload.project_id,
            "closed": true,
            "wasDirty": was_dirty,
        }))
    }

    fn cmd_project_recent(&self) -> Result<Value> {
        let projects = self
            .data_dir
            .as_deref()
            .map(clipscribe_storage::recent::load_recent)
            .unwrap_or_default();
        Ok(json!({ "projects": projects }))
    }

    fn cmd_project_summary(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        let project = &slot.project;
        let view = ProjectView::from_project(project);
        let video_clips: usize = project
            .tracks
            .iter()
            .filter(|t| t.kind == clipscribe_domain::project::TrackKind::Video)
            .map(|t| t.clips.len())
            .sum();
        let audio_clips: usize = project
            .tracks
            .iter()
            .filter(|t| t.kind == clipscribe_domain::project::TrackKind::Audio)
            .map(|t| t.clips.len())
            .sum();
        let sources: Vec<Value> = project
            .sources
            .iter()
            .map(|source| {
                let media = source.media.as_ref();
                json!({
                    "sourceId": source.id,
                    "path": source.path,
                    "durationSeconds": media.map(|m| to_secs(m.duration_tick)).unwrap_or(0.0),
                    "width": media.and_then(|m| m.width),
                    "height": media.and_then(|m| m.height),
                    "hasAudio": media.and_then(|m| m.has_audio),
                })
            })
            .collect();
        let aspect = serde_json::to_value(project.settings.aspect)?
            .as_str()
            .unwrap_or("origin")
            .to_owned();
        let quality = serde_json::to_value(project.settings.quality)?
            .as_str()
            .unwrap_or("medium")
            .to_owned();
        let timeline_seconds = to_secs(view.timeline_duration_tick);
        let export_seconds = to_secs(view.export_duration_tick);
        let text = format!(
            "项目「{}」：{} 个素材、{} 个片段（视频 {} / 音频 {}）、{} 条字幕；时间线 {:.2} 秒，导出范围 {:.2} 秒，画幅 {}，质量 {}。",
            project.name,
            project.sources.len(),
            video_clips + audio_clips,
            video_clips,
            audio_clips,
            project.captions.len(),
            timeline_seconds,
            export_seconds,
            aspect,
            quality,
        );
        Ok(json!({
            "projectId": payload.project_id,
            "name": project.name,
            "revision": project.revision,
            "dirty": slot.is_dirty(),
            "path": slot.path.as_ref().map(|p| p.to_string_lossy().into_owned()),
            "sourceCount": project.sources.len(),
            "clipCount": video_clips + audio_clips,
            "videoClipCount": video_clips,
            "audioClipCount": audio_clips,
            "captionCount": project.captions.len(),
            "timelineDurationSeconds": timeline_seconds,
            "exportDurationSeconds": export_seconds,
            "sources": sources,
            "settings": {
                "aspect": aspect,
                "quality": quality,
                "blurredBackground": project.settings.blurred_background,
            },
            "warnings": view.warnings,
            "text": text,
        }))
    }

    // -----------------------------------------------------------------------
    // 编辑会话命令
    // -----------------------------------------------------------------------

    fn cmd_edit_begin(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let session_id = SessionId::new(self.id_gen.next(PREFIX_SESSION));
        let slot = self.slot_mut(&payload.project_id)?;
        if slot.sessions.len() >= MAX_OPEN_SESSIONS_PER_PROJECT {
            return Err(AppError::new(
                ErrorCode::SessionLimitReached,
                format!(
                    "未提交的编辑会话已达上限（{} 个）",
                    MAX_OPEN_SESSIONS_PER_PROJECT
                ),
            )
            .with_hint("先 apply 或 discard 已有会话"));
        }
        let session = EditSession::begin(session_id.clone(), &slot.project);
        let base_revision = session.base_revision;
        slot.sessions.insert(session_id.clone(), session);
        Ok(json!({
            "sessionId": session_id,
            "projectId": payload.project_id,
            "baseRevision": base_revision,
            "draftRevision": 0,
            "state": SessionState::Draft,
        }))
    }

    fn cmd_edit_apply_ops(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ApplyOpsPayload = request.parse_payload()?;
        let project_id = self.project_id_for_session(&payload.session_id)?;
        let id_gen = self.id_gen.clone();
        let slot = self.projects.get_mut(&project_id).ok_or_else(|| {
            AppError::new(ErrorCode::ProjectNotFound, "会话所属工程不存在")
        })?;
        let live_revision = slot.project.revision;
        let session = slot
            .sessions
            .get_mut(&payload.session_id)
            .ok_or_else(|| session_not_found(&payload.session_id))?;
        ensure_fresh(live_revision, session.base_revision)?;
        let outcome = session.apply_ops(&payload.ops, id_gen.as_ref())?;
        let review: SessionReview = session.review();
        let base_revision = session.base_revision;
        Ok(json!({
            "sessionId": payload.session_id,
            "projectId": project_id,
            "baseRevision": base_revision,
            "draftRevision": outcome.draft_revision,
            "effects": outcome.effects,
            "review": review,
        }))
    }

    fn cmd_edit_review(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: SessionIdPayload = request.parse_payload()?;
        let project_id = self.project_id_for_session(&payload.session_id)?;
        let slot = self.projects.get(&project_id).ok_or_else(|| {
            AppError::new(ErrorCode::ProjectNotFound, "会话所属工程不存在")
        })?;
        let session = slot
            .sessions
            .get(&payload.session_id)
            .ok_or_else(|| session_not_found(&payload.session_id))?;
        let mut review = session.review();
        let stale = slot.project.revision != session.base_revision;
        if stale {
            review.can_apply = false;
        }
        let mut data = serde_json::to_value(review)?;
        data["stale"] = json!(stale);
        data["currentRevision"] = json!(slot.project.revision);
        Ok(data)
    }

    fn cmd_edit_apply(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SessionIdPayload = request.parse_payload()?;
        let project_id = self.project_id_for_session(&payload.session_id)?;
        let now = (self.clock)();
        let slot = self.projects.get_mut(&project_id).ok_or_else(|| {
            AppError::new(ErrorCode::ProjectNotFound, "会话所属工程不存在")
        })?;
        let live_revision = slot.project.revision;
        let (new_project, summary) = {
            let session = slot
                .sessions
                .get(&payload.session_id)
                .ok_or_else(|| session_not_found(&payload.session_id))?;
            ensure_fresh(live_revision, session.base_revision)?;
            if !session.has_changes() {
                return Err(AppError::invalid("当前会话没有待应用的修改，无需提交")
                    .with_hint("调用 edit.discard 结束会话"));
            }
            let mut next = session.draft().clone();
            next.revision = live_revision + 1;
            next.updated_at = now;
            ensure_valid(&next)?;
            let parts = session.review().summary;
            let summary = if parts.is_empty() {
                "编辑提交".to_owned()
            } else {
                parts.join("；")
            };
            (next, summary)
        };
        let Some(session) = slot.sessions.remove(&payload.session_id) else {
            return Err(session_not_found(&payload.session_id));
        };
        debug_assert_eq!(session.state, SessionState::Draft);
        slot.history.record(&new_project, summary.clone());
        slot.project = new_project;
        let revision = slot.project.revision;
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["projectId"] = json!(project_id);
        data["sessionId"] = json!(payload.session_id);
        data["summary"] = json!(summary);
        self.notify_project_changed(&project_id, revision, "edit.applied");
        Ok(data)
    }

    fn cmd_edit_discard(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SessionIdPayload = request.parse_payload()?;
        let project_id = self.project_id_for_session(&payload.session_id)?;
        let slot = self.projects.get_mut(&project_id).ok_or_else(|| {
            AppError::new(ErrorCode::ProjectNotFound, "会话所属工程不存在")
        })?;
        let Some(mut session) = slot.sessions.remove(&payload.session_id) else {
            return Err(session_not_found(&payload.session_id));
        };
        session.state = SessionState::Discarded;
        Ok(json!({
            "sessionId": payload.session_id,
            "projectId": project_id,
            "discarded": true,
        }))
    }

    // -----------------------------------------------------------------------
    // 高光切片命令
    // -----------------------------------------------------------------------

    fn cmd_highlights_suggest(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: HighlightsSuggestPayload = request.parse_payload()?;
        let project = self.slot(&payload.project_id)?.project.clone();
        let candidates =
            highlights::suggest_candidates(&project, payload.max_candidates.unwrap_or(5))?;
        Ok(json!({
            "projectId": payload.project_id,
            "candidates": candidates,
            "count": candidates.len(),
            "hasTranscript": project.transcript.is_some(),
            "captionCount": project.captions.len(),
        }))
    }

    fn cmd_highlights_create(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: HighlightCreatePayload = request.parse_payload()?;
        let parent = self.slot(&payload.project_id)?.project.clone();
        let mut found_candidate = None;
        if payload.start_tick.is_none() || payload.end_tick.is_none() {
            let candidates = highlights::suggest_candidates(&parent, 5)?;
            let picked = if let Some(cid) = &payload.candidate_id {
                candidates.into_iter().find(|c| &c.candidate_id == cid)
            } else {
                candidates.into_iter().next()
            };
            found_candidate = picked;
            if found_candidate.is_none() {
                return Err(AppError::invalid("找不到指定的高光候选，请重新生成候选"));
            }
        }
        let start = payload
            .start_tick
            .or_else(|| found_candidate.as_ref().map(|c| c.start_tick))
            .ok_or_else(|| AppError::invalid("缺少候选区间 startTick"))?;
        let end = payload
            .end_tick
            .or_else(|| found_candidate.as_ref().map(|c| c.end_tick))
            .ok_or_else(|| AppError::invalid("缺少候选区间 endTick"))?;
        if end <= start {
            return Err(AppError::invalid("高光候选区间结束时间必须大于开始时间"));
        }
        let meta = highlights::HighlightMeta {
            candidate_id: payload
                .candidate_id
                .clone()
                .or_else(|| found_candidate.as_ref().map(|c| c.candidate_id.clone()))
                .unwrap_or_else(|| format!("hlc_{start}_{end}")),
            title: payload
                .title
                .clone()
                .or_else(|| found_candidate.as_ref().map(|c| c.title.clone()))
                .unwrap_or_else(|| "高光成片".to_owned()),
            cover_text: payload
                .cover_text
                .clone()
                .or_else(|| found_candidate.as_ref().map(|c| c.cover_text.clone()))
                .unwrap_or_default(),
            hook: payload
                .hook
                .clone()
                .or_else(|| found_candidate.as_ref().map(|c| c.hook.clone()))
                .unwrap_or_default(),
        };
        let options = highlights::HighlightOptions {
            aspect: payload.aspect.unwrap_or(Aspect::Vertical),
            auto_clean: payload.auto_clean.unwrap_or(true),
            phrase_captions: payload.phrase_captions.unwrap_or(true),
        };
        let now = (self.clock)();
        let (child, stats) = highlights::build_highlight_project(
            &parent,
            start,
            end,
            meta.clone(),
            &options,
            self.id_gen.as_ref(),
            &now,
        )?;
        let new_id = child.project_id.clone();
        let path = if let Some(raw) = payload.save_path.as_deref().filter(|p| !p.trim().is_empty()) {
            PathBuf::from(raw)
        } else {
            let dir = self.require_data_dir()?.join("highlights");
            std::fs::create_dir_all(&dir).map_err(|e| {
                AppError::new(ErrorCode::Io, format!("创建高光输出目录失败：{e}"))
            })?;
            dir.join(format!("{new_id}.clipscribe"))
        };
        if let Some(parent_dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent_dir).map_err(|e| {
                AppError::new(ErrorCode::Io, format!("创建输出目录失败：{e}"))
            })?;
        }
        clipscribe_storage::save_project_atomic(&path, &child)?;
        let title = child.name.clone();
        let slot = ProjectSlot::new(child, Some(path.clone()), 0);
        let mut data = serde_json::to_value(slot.snapshot())?;
        self.projects.insert(new_id.clone(), slot);
        self.touch_recent_best_effort(&path, &title);
        let summary = format!(
            "已生成高光成片「{title}」：{:.1}s，清理停顿 {} 处 / 口癖 {} 处 / 重录 {} 处",
            to_secs(end - start),
            stats.removed_pauses,
            stats.removed_fillers,
            stats.removed_retakes
        );
        data["projectId"] = json!(new_id);
        data["parentProjectId"] = json!(parent.project_id);
        data["filePath"] = json!(path.to_string_lossy());
        data["summary"] = json!(summary);
        data["clean"] = json!(stats);
        data["highlight"] = json!(meta);
        self.notify_project_changed(&new_id, 0, "highlights.create");
        Ok(data)
    }

    // -----------------------------------------------------------------------
    // 多轨素材命令：B-roll / 画中画与背景音乐
    // -----------------------------------------------------------------------

    fn cmd_timeline_add_broll(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: TimelineAddPayload = request.parse_payload()?;
        self.timeline_add(payload, false)
    }

    fn cmd_timeline_add_music(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: TimelineAddPayload = request.parse_payload()?;
        self.timeline_add(payload, true)
    }

    fn timeline_add(&mut self, payload: TimelineAddPayload, music: bool) -> Result<Value> {
        let project_id = payload.project_id.clone();
        if payload.path.is_none() && payload.source_id.is_none() {
            return Err(AppError::invalid("需要提供 sourceId 或 path"));
        }
        if !self.projects.contains_key(&project_id) {
            return Err(AppError::new(
                ErrorCode::ProjectNotFound,
                format!("找不到工程 {project_id}"),
            ));
        }
        let existing_sources: Vec<Source> = self.slot(&project_id)?.project.sources.clone();
        let source: Source = if let Some(sid) = &payload.source_id {
            existing_sources
                .iter()
                .find(|s| &s.id == sid)
                .cloned()
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::SourceNotFound,
                        format!("工程中找不到素材 {sid}"),
                    )
                })?
        } else {
            let raw = payload.path.as_deref().unwrap_or("").trim();
            if raw.is_empty() {
                return Err(AppError::invalid("path 不能为空"));
            }
            let ffmpeg = self.require_ffmpeg()?;
            let canonical = clipscribe_core::native::canonical(Path::new(raw))
                .map_err(|e| AppError::new(ErrorCode::Io, e))?;
            let canonical_text = canonical.to_string_lossy().into_owned();
            if let Some(found) = existing_sources
                .iter()
                .find(|s| s.path == canonical_text)
                .cloned()
            {
                found
            } else {
                let info = probe_media(&ffmpeg, &canonical)?;
                let has_video = info.width > 0
                    && !info.video_codec.trim().is_empty()
                    && info.video_codec != "image"
                    || (info.video_codec == "image" && info.width > 0);
                if music && !info.has_audio {
                    return Err(AppError::new(
                        ErrorCode::UnsupportedMedia,
                        "所选音乐文件没有音频轨道",
                    ));
                }
                if !music && !has_video {
                    return Err(AppError::new(
                        ErrorCode::UnsupportedMedia,
                        "所选 B-roll 文件没有可用画面",
                    ));
                }
                let duration_tick = from_secs_f64(info.duration)
                    .filter(|t| *t > 0)
                    .ok_or_else(|| AppError::new(ErrorCode::UnsupportedMedia, "无法读取素材时长"))?;
                let metadata = std::fs::metadata(&canonical).map_err(|e| {
                    AppError::new(ErrorCode::Io, format!("无法读取素材信息：{e}"))
                })?;
                let mtime_ms = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64);
                Source {
                    id: SourceId::new(self.id_gen.next(PREFIX_SOURCE)),
                    path: canonical_text,
                    fingerprint: SourceFingerprint {
                        size: Some(metadata.len()),
                        mtime_ms,
                    },
                    media: Some(SourceMedia {
                        duration_tick,
                        width: (info.width > 0).then_some(info.width),
                        height: (info.height > 0).then_some(info.height),
                        fps: (info.fps > 0.0).then_some(info.fps),
                        has_audio: Some(info.has_audio),
                        video_codec: (!info.video_codec.trim().is_empty())
                            .then(|| info.video_codec.clone()),
                        audio_codec: (!info.audio_codec.trim().is_empty())
                            .then(|| info.audio_codec.clone()),
                        bitrate: Some(info.bitrate),
                    }),
                    legacy_detail: None,
                }
            }
        };

        let new_clip_id = ClipId::new(self.id_gen.next(PREFIX_CLIP));
        let new_track_id = TrackId::new(self.id_gen.next(PREFIX_TRACK));
        let project_duration = timeline_duration_tick(&self.slot(&project_id)?.project);
        let media_duration = source
            .media
            .as_ref()
            .map(|m| m.duration_tick)
            .filter(|t| *t > 0)
            .unwrap_or(0);
        let at_tick = payload.at_tick.unwrap_or(0).max(0);
        let default_duration = if music {
            let wanted = project_duration.max(8 * clipscribe_domain::time::TICKS_PER_SECOND);
            if media_duration > 0 {
                wanted.min(media_duration)
            } else {
                wanted
            }
        } else {
            4 * clipscribe_domain::time::TICKS_PER_SECOND
        };
        let requested = payload.duration_tick.unwrap_or(default_duration).max(1);
        let duration_tick = if media_duration > 0 {
            requested.min(media_duration).max(1)
        } else {
            requested
        };
        let source_out_tick = duration_tick.min(media_duration.max(duration_tick));
        let clip = Clip {
            id: new_clip_id.clone(),
            source_id: source.id.clone(),
            source_in_tick: 0,
            source_out_tick,
            timeline_start_tick: at_tick,
            speed: 1.0,
            volume: if music {
                payload.volume.unwrap_or(0.25).clamp(0.0, 2.0)
            } else {
                1.0
            },
            link_group: None,
            enabled: true,
            audio_fade_in_tick: if music {
                payload
                    .fade_in_tick
                    .unwrap_or(clipscribe_domain::time::TICKS_PER_SECOND)
                    .clamp(0, duration_tick)
            } else {
                0
            },
            audio_fade_out_tick: if music {
                payload
                    .fade_out_tick
                    .unwrap_or(clipscribe_domain::time::TICKS_PER_SECOND)
                    .clamp(0, duration_tick)
            } else {
                0
            },
            overlay: if music { None } else { payload.overlay.clone() },
        };

        let now = (self.clock)();
        let kind = if music {
            TrackKind::Audio
        } else {
            TrackKind::Video
        };
        let summary = if music {
            format!("添加音乐片段（{:.1}s）", to_secs(duration_tick))
        } else if clip.overlay.is_some() {
            format!("添加画中画片段（{:.1}s）", to_secs(duration_tick))
        } else {
            format!("添加 B-roll 片段（{:.1}s）", to_secs(duration_tick))
        };
        let slot = self.projects.get_mut(&project_id).ok_or_else(|| {
            AppError::new(ErrorCode::ProjectNotFound, "工程不存在")
        })?;
        let mut next = slot.project.clone();
        if !next.sources.iter().any(|s| s.id == source.id) {
            next.sources.push(source.clone());
        }
        let end = at_tick + duration_tick;
        let primary_index = next.tracks.iter().position(|t| t.kind == kind);
        let free_track = next.tracks.iter().enumerate().find_map(|(i, track)| {
            if track.kind != kind || Some(i) == primary_index {
                return None;
            }
            let free = track
                .clips
                .iter()
                .all(|c| c.timeline_start_tick >= end || c.timeline_end_tick() <= at_tick);
            free.then(|| track.id.clone())
        });
        let track_id = if let Some(tid) = free_track {
            let track = next.track_mut(&tid).expect("free track exists");
            track.clips.push(clip.clone());
            track.clips.sort_by_key(|c| c.timeline_start_tick);
            tid
        } else {
            if next.tracks.len() >= 12 {
                return Err(AppError::invalid("轨道数量已达到上限（12 条）"));
            }
            next.tracks.push(Track {
                id: new_track_id.clone(),
                kind,
                name: if music { "音乐" } else { "B-roll" }.to_owned(),
                clips: vec![clip.clone()],
            });
            new_track_id
        };
        ensure_valid(&next)?;
        next.revision = slot.project.revision + 1;
        next.updated_at = now;
        slot.history.record(&next, summary.clone());
        slot.project = next;
        let revision = slot.project.revision;
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["projectId"] = json!(project_id);
        data["summary"] = json!(summary);
        data["added"] = json!({
            "clipId": clip.id,
            "trackId": track_id,
            "sourceId": source.id,
        });
        self.notify_project_changed(&project_id, revision, "timeline.add");
        Ok(data)
    }

    // -----------------------------------------------------------------------
    // 历史命令
    // -----------------------------------------------------------------------

    fn cmd_history_undo(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let now = (self.clock)();
        let slot = self.slot_mut(&payload.project_id)?;
        let outcome = slot.history.undo().ok_or_else(|| {
            AppError::invalid("没有可撤销的操作").with_hint("撤销栈已为空")
        })?;
        let mut restored = outcome.snapshot;
        restored.revision = slot.project.revision + 1;
        restored.updated_at = now;
        ensure_valid(&restored)?;
        slot.project = restored;
        let revision = slot.project.revision;
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["projectId"] = json!(payload.project_id);
        data["undone"] = json!(outcome.summary);
        self.notify_project_changed(&payload.project_id, revision, "history.undo");
        Ok(data)
    }

    fn cmd_history_redo(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let now = (self.clock)();
        let slot = self.slot_mut(&payload.project_id)?;
        let outcome = slot.history.redo().ok_or_else(|| {
            AppError::invalid("没有可重做的操作").with_hint("重做栈已为空")
        })?;
        let mut restored = outcome.snapshot;
        restored.revision = slot.project.revision + 1;
        restored.updated_at = now;
        ensure_valid(&restored)?;
        slot.project = restored;
        let revision = slot.project.revision;
        let mut data = serde_json::to_value(slot.snapshot())?;
        data["projectId"] = json!(payload.project_id);
        data["redone"] = json!(outcome.summary);
        self.notify_project_changed(&payload.project_id, revision, "history.redo");
        Ok(data)
    }

    fn cmd_history_status(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: ProjectIdPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        Ok(json!({
            "projectId": payload.project_id,
            "revision": slot.project.revision,
            "dirty": slot.is_dirty(),
            "history": slot.history.status(),
        }))
    }

    /// P0 同步导出入口：读取当前已提交工程快照交给 Rust 渲染引擎，不修改工程与历史。
    /// 长任务队列/取消（`export.submit` / `task.cancel`）在 P1 任务注册表中接入。
    fn cmd_export_render(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ExportRenderPayload = request.parse_payload()?;
        let format = ExportFormat::parse(&payload.format)?;
        let destination = payload.destination_path.trim();
        if destination.is_empty() {
            return Err(AppError::invalid("导出路径为空"));
        }
        let project = self.slot(&payload.project_id)?.project.clone();
        let ffmpeg = self.require_ffmpeg()?;
        let cancel = AtomicBool::new(false);
        let outcome = render_project(
            &ffmpeg,
            &project,
            Path::new(destination),
            format,
            &cancel,
            |_| {},
        )?;
        let mut data = serde_json::to_value(&outcome)
            .map_err(|e| AppError::internal(format!("导出结果序列化失败：{e}")))?;
        if let Some(obj) = data.as_object_mut() {
            obj.insert("projectId".into(), json!(payload.project_id));
            obj.insert("revision".into(), json!(project.revision));
        }
        Ok(data)
    }

    /// 提交后台导出任务：立即返回 taskId，工作线程通过任务事件持续广播进度与终态。
    fn cmd_export_submit(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: ExportRenderPayload = request.parse_payload()?;
        let format = ExportFormat::parse(&payload.format)?;
        let destination = payload.destination_path.trim();
        if destination.is_empty() {
            return Err(AppError::invalid("导出路径为空"));
        }
        let project = self.slot(&payload.project_id)?.project.clone();
        let revision = project.revision;
        let ffmpeg = self.require_ffmpeg()?;
        let target = PathBuf::from(destination);
        let sink = self.event_sink.clone();
        let (task_id, cancel) = self
            .tasks
            .create(TaskKind::Export, "排队中", sink.clone());
        let registry = self.tasks.clone();
        let thread_task_id = task_id.clone();
        let pid_json = json!(payload.project_id);
        let spawn = ThreadBuilder::new()
            .name(format!("clipscribe-{task_id}"))
            .spawn(move || {
                registry.set_running(&thread_task_id, "渲染中", sink.clone());
                let outcome = render_project(
                    &ffmpeg,
                    &project,
                    &target,
                    format,
                    cancel.as_ref(),
                    |pct| {
                        registry.set_progress(
                            &thread_task_id,
                            pct.min(99),
                            None,
                            sink.clone(),
                        );
                    },
                );
                match outcome {
                    Ok(out) => {
                        let mut data = serde_json::to_value(&out).unwrap_or(Value::Null);
                        if let Some(obj) = data.as_object_mut() {
                            obj.insert("projectId".into(), pid_json);
                            obj.insert("revision".into(), json!(revision));
                        }
                        registry.finish_ok(&thread_task_id, data, sink);
                    }
                    Err(error) => registry.finish_err(&thread_task_id, error, sink),
                }
            });
        if let Err(e) = spawn {
            let error = AppError::internal(format!("无法启动导出线程：{e}"));
            self.tasks
                .finish_err(&task_id, error.clone(), self.event_sink.clone());
            return Err(error);
        }
        Ok(json!({
            "taskId": task_id,
            "projectId": payload.project_id,
            "kind": TaskKind::Export,
            "format": format.as_str(),
            "destinationPath": destination,
        }))
    }

    // -----------------------------------------------------------------------
    // 任务命令
    // -----------------------------------------------------------------------

    fn cmd_task_status(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: TaskIdPayload = request.parse_payload()?;
        let info = self.tasks.status(&payload.task_id)?;
        Ok(serde_json::to_value(info)?)
    }

    fn cmd_task_list(&self) -> Result<Value> {
        Ok(json!({ "tasks": self.tasks.list() }))
    }

    fn cmd_task_cancel(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: TaskIdPayload = request.parse_payload()?;
        let info = self.tasks.cancel(&payload.task_id, self.event_sink.clone())?;
        Ok(serde_json::to_value(info)?)
    }

    // -----------------------------------------------------------------------
    // 本地转写（whisper.cpp）：后台执行，完成后一次性合并 transcript + 字幕
    // -----------------------------------------------------------------------

    fn asr_model_source_dirs(&self) -> Vec<(&'static str, PathBuf)> {
        let mut dirs = Vec::new();
        if let Some(models_dir) = std::env::var_os("CLIPSCRIBE_MODELS_DIR") {
            if !models_dir.is_empty() {
                dirs.push(("env", PathBuf::from(models_dir)));
            }
        }
        if let Some(parent) = self.asr_cli_path.as_deref().and_then(Path::parent) {
            dirs.push(("bundled", parent.join("models")));
        }
        if let Some(data) = &self.data_dir {
            dirs.push(("data", data.join("models")));
        }
        dirs
    }

    fn resolve_asr_model(&self) -> Result<PathBuf> {
        let dir = self.require_data_dir()?;
        let raw = clipscribe_storage::settings::load_raw(
            &clipscribe_storage::settings::settings_path(&dir),
        );
        if let Some(configured) = raw
            .get("modelPath")
            .or_else(|| raw.get("model"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let path = PathBuf::from(configured);
            if path.is_file() {
                return Ok(path);
            }
            return Err(AppError::new(
                ErrorCode::Asr,
                format!("找不到 Whisper 模型文件：{configured}"),
            )
            .with_hint("在设置 → 转写与输出中选择 ggml 模型（.bin），或把它放到数据目录的 models 文件夹"));
        }
        for (_, models_dir) in self.asr_model_source_dirs() {
            if let Some(candidate) = find_asr_model_in(&models_dir) {
                return Ok(candidate);
            }
        }
        Err(AppError::new(
            ErrorCode::Asr,
            "尚未配置 Whisper 模型",
        )
        .with_hint("在设置 → 转写与输出中选择 ggml 模型（.bin）文件，或把它放到数据目录的 models 文件夹"))
    }

    /// 首次启动引导用：返回本机运行环境的真实可用性，不启动任何重任务。
    fn cmd_media_inspect(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: MediaInspectPayload = request.parse_payload()?;
        let project = &self.slot(&payload.project_id)?.project;
        let source = if let Some(sid) = &payload.source_id {
            project.source(sid).ok_or_else(|| {
                AppError::new(ErrorCode::SourceNotFound, format!("找不到素材 {sid}"))
            })?
        } else {
            let first_video_clip = project
                .primary_video_track()
                .and_then(|t| t.clips.first())
                .or_else(|| {
                    project
                        .primary_audio_track()
                        .and_then(|t| t.clips.first())
                });
            match first_video_clip {
                Some(clip) => project.source(&clip.source_id).ok_or_else(|| {
                    AppError::new(
                        ErrorCode::SourceNotFound,
                        format!("找不到片段引用的素材 {}", clip.source_id),
                    )
                })?,
                None => project.sources.first().ok_or_else(|| {
                    AppError::invalid("当前工程还没有导入素材，无法分析素材内容")
                })?,
            }
        };
        let ffmpeg = self.require_ffmpeg()?;
        let include_thumbs = payload.include_thumbnails.unwrap_or(false);
        let thumb_dir = if include_thumbs {
            let base = self
                .data_dir
                .clone()
                .unwrap_or_else(|| std::env::temp_dir().join("clipscribe-inspect"));
            Some(base.join("cache").join("inspect").join(source.id.as_str()))
        } else {
            None
        };
        let result = inspect::inspect_source(
            &ffmpeg,
            source,
            thumb_dir.as_deref(),
            payload.thumbnail_count.unwrap_or(6),
        );
        serde_json::to_value(result).map_err(|e| {
            AppError::internal(format!("序列化素材分析结果失败：{e}"))
        })
    }

    /// 只读推导当前时间点的预览层计划，供界面展示与验收断言。
    fn cmd_preview_plan(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: PreviewPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        let tick = payload.tick.unwrap_or(0).max(0);
        let chunk = payload
            .chunk_seconds
            .unwrap_or(clipscribe_engine::preview::DEFAULT_PREVIEW_CHUNK_SECONDS);
        let plan = clipscribe_engine::build_preview_plan(&slot.project, slot.project.revision, tick, chunk);
        serde_json::to_value(plan).map_err(|e| {
            AppError::internal(format!("序列化预览计划失败：{e}"))
        })
    }

    /// 生成或命中当前分片的低清合成代理；任何无法渲染的原因都降级为 fallback 结果。
    fn cmd_preview_prepare(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: PreviewPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        let revision = slot.project.revision;
        let tick = payload.tick.unwrap_or(0).max(0);
        let chunk = payload
            .chunk_seconds
            .unwrap_or(clipscribe_engine::preview::DEFAULT_PREVIEW_CHUNK_SECONDS);
        let result = if clipscribe_domain::timeline::timeline_duration_tick(&slot.project) <= 0 {
            clipscribe_engine::fallback_preview(&slot.project, revision, tick, chunk, "当前时间线为空")
        } else if let Some(data_dir) = self.data_dir.clone() {
            match self
                .ffmpeg_path
                .clone()
                .filter(|path| path.is_file())
            {
                Some(ffmpeg) => {
                    let cache_root = clipscribe_engine::preview_cache_root(&data_dir);
                    match clipscribe_engine::prepare_preview_proxy(
                        &ffmpeg,
                        &slot.project,
                        revision,
                        tick,
                        chunk,
                        &cache_root,
                    ) {
                        Ok(prepared) => prepared,
                        Err(err) => {
                            clipscribe_engine::fallback_preview(&slot.project, revision, tick, chunk, err.message)
                        }
                    }
                }
                None => clipscribe_engine::fallback_preview(
                    &slot.project,
                    revision,
                    tick,
                    chunk,
                    "尚未配置可用的 FFmpeg，无法生成合成预览",
                ),
            }
        } else {
            clipscribe_engine::fallback_preview(
                &slot.project,
                revision,
                tick,
                chunk,
                "尚未配置应用数据目录，无法生成合成预览缓存",
            )
        };
        serde_json::to_value(result).map_err(|e| {
            AppError::internal(format!("序列化预览结果失败：{e}"))
        })
    }

    /// 只读抽帧：对素材/成片均匀抽帧并拼联系表，供 Agent 与审片报告查看。
    fn cmd_media_filmstrip(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: FilmstripPayload = request.parse_payload()?;
        let ffmpeg = self.require_ffmpeg()?;
        let (path, known_duration) = self.resolve_media(
            payload.path.as_deref(),
            payload.project_id.as_ref(),
            payload.source_id.as_ref(),
        )?;
        let data_dir = self.require_data_dir()?;
        let duration = match known_duration {
            Some(d) if d > 0.0 => d,
            _ => probe_media(&ffmpeg, Path::new(&path))?.duration,
        };
        let count = payload.count.unwrap_or(6).clamp(1, 12);
        let out_dir = {
            use std::hash::{Hash, Hasher};
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            path.hash(&mut hasher);
            payload.start_tick.hash(&mut hasher);
            payload.end_tick.hash(&mut hasher);
            count.hash(&mut hasher);
            data_dir
                .join("qa-cache")
                .join("filmstrip")
                .join(format!("strip_{:016x}", hasher.finish()))
        };
        let _ = std::fs::remove_dir_all(&out_dir);
        let result = clipscribe_engine::qa::filmstrip_media(
            &ffmpeg,
            Path::new(&path),
            duration,
            payload.start_tick,
            payload.end_tick,
            count,
            &out_dir,
        )
        .map_err(|message| {
            AppError::new(ErrorCode::Ffmpeg, message)
                .with_hint("确认素材包含可解码的视频画面，并检查 FFmpeg 是否可用")
        })?;
        serde_json::to_value(result)
            .map_err(|e| AppError::internal(format!("序列化联系表结果失败：{e}")))
    }

    /// 只读单帧抓取：按工程时间线抽帧（无成片时近似取主视频轨对应素材时刻）。
    fn cmd_render_capture(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: RenderCapturePayload = request.parse_payload()?;
        let project = self.slot(&payload.project_id)?.project.clone();
        let ffmpeg = self.require_ffmpeg()?;
        let data_dir = self.require_data_dir()?;
        let mut ticks: Vec<Ticks> = payload
            .ticks
            .clone()
            .unwrap_or_else(|| vec![payload.tick.unwrap_or(0)]);
        ticks.retain(|t| *t >= 0);
        ticks.truncate(12);
        if ticks.is_empty() {
            return Err(AppError::invalid("ticks 不能为空"));
        }
        let media_override = payload
            .path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        let out_dir = data_dir
            .join("qa-cache")
            .join("captures")
            .join(project.project_id.as_str());
        let width = payload.width.unwrap_or(clipscribe_engine::qa::FRAME_WIDTH);
        let mut frames = Vec::new();
        let mut last_error: Option<String> = None;
        for (index, tick) in ticks.iter().enumerate() {
            let target = out_dir.join(format!(
                "capture-rev{}-t{}-{index}.jpg",
                project.revision, tick
            ));
            match clipscribe_engine::qa::capture_project_frame(
                &ffmpeg,
                &project,
                *tick,
                media_override.as_deref(),
                &target,
                width,
            ) {
                Ok(path) => frames.push(json!({
                    "tick": tick,
                    "seconds": (to_secs(*tick) * 1000.0).round() / 1000.0,
                    "path": path.to_string_lossy(),
                })),
                Err(message) => last_error = Some(message),
            }
        }
        if frames.is_empty() {
            return Err(AppError::new(
                ErrorCode::Ffmpeg,
                last_error.unwrap_or_else(|| "未能抓取任何画面".to_owned()),
            ));
        }
        Ok(json!({
            "projectId": project.project_id,
            "revision": project.revision,
            "mediaPath": media_override.as_ref().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
            "frames": frames,
            "summary": format!("已抓取 {} 帧画面", frames.len()),
        }))
    }

    /// 只读审片自检：静态检查 +（提供成片时）FFmpeg 音画分析，输出 RenderReport。
    fn cmd_render_check(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: RenderCheckPayload = request.parse_payload()?;
        let slot = self.slot(&payload.project_id)?;
        let media_text = payload
            .media_path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let ffmpeg = if media_text.is_some() {
            Some(self.require_ffmpeg()?)
        } else {
            None
        };
        let report = clipscribe_engine::qa::analyze_render(
            &slot.project,
            media_text.map(Path::new),
            ffmpeg.as_deref(),
        );
        serde_json::to_value(report)
            .map_err(|e| AppError::internal(format!("序列化审片报告失败：{e}")))
    }

    fn cmd_ai_skills(&self) -> Result<Value> {
        let skills_dir = self.data_dir().map(|dir| dir.join("skills"));
        let custom = skills_dir
            .as_deref()
            .map(clipscribe_ai::load_skill_dir)
            .unwrap_or_default();
        let custom_count = custom.len();
        let skills = clipscribe_ai::library_with_custom(skills_dir.as_deref());
        Ok(json!({
            "skills": skills,
            "count": skills.len(),
            "builtinCount": clipscribe_ai::builtin_skills().len(),
            "customCount": custom_count,
            "directory": skills_dir.map(|p| p.display().to_string()),
            "format": "skills/*.SKILL.md（front matter: id/name/icon/description + 正文为提示词）",
        }))
    }

    /// 内置示例工程：首次运行时用本地 FFmpeg 生成 18 秒示例短片，并构建带字幕/转写/切段的
    /// 工程文件；之后直接复用 data_dir/samples 下的缓存。
    fn cmd_app_sample_project(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SampleProjectPayload = request.parse_payload().unwrap_or(SampleProjectPayload {
            regenerate: None,
        });
        let data_dir = self.require_data_dir()?;
        let samples_dir = data_dir.join("samples");
        std::fs::create_dir_all(&samples_dir).map_err(|e| {
            AppError::new(ErrorCode::Io, format!("创建示例目录失败：{e}"))
        })?;
        let project_path = samples_dir.join("sample.clipscribe");
        let regenerate = payload.regenerate.unwrap_or(false);
        if !regenerate && project_path.is_file() {
            if let Ok(loaded) = clipscribe_storage::load_project_file(&project_path, None) {
                let project_id = loaded.project.project_id.clone();
                let name = loaded.project.name.clone();
                let saved_revision = loaded.project.revision;
                let slot = ProjectSlot::new(loaded.project, Some(project_path.clone()), saved_revision);
                let mut data = serde_json::to_value(slot.snapshot())?;
                self.projects.insert(project_id.clone(), slot);
                self.touch_recent_best_effort(&project_path, &name);
                data["projectId"] = json!(project_id);
                data["filePath"] = json!(project_path.to_string_lossy());
                data["summary"] = json!("已打开示例工程");
                data["reused"] = json!(true);
                return Ok(data);
            }
        }
        let ffmpeg = self.require_ffmpeg()?;
        let video_path = samples_dir.join("sample.mp4");
        let make_video = |filter: &str| -> std::io::Result<std::process::Output> {
            let mut cmd = std::process::Command::new(&ffmpeg);
            cmd.args([
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                filter,
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=262:duration=18:sample_rate=48000",
                "-filter:a",
                "volume=0.12",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "26",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-shortest",
            ])
            .arg(&video_path)
            .stdin(std::process::Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            cmd.output()
        };
        let gradient = "gradients=size=1280x720:rate=30:duration=18:speed=0.03:c0=0x1d3557:c1=0x457b9d:c2=0xe63946:c3=0xffb703:nb_colors=4";
        let mut generated = make_video(gradient).map(|o| o.status.success()).unwrap_or(false);
        if !generated {
            // 某些精简版 FFmpeg 缺少 gradients 时回退到通用测试源。
            generated = make_video("testsrc2=size=1280x720:rate=30:duration=18")
                .map(|o| o.status.success())
                .unwrap_or(false);
        }
        if !generated || !video_path.is_file() {
            return Err(AppError::new(
                ErrorCode::Ffmpeg,
                "生成示例短片失败",
            )
            .with_hint("确认 FFmpeg 可正常解码与编码 H.264/AAC 后重试"));
        }
        let canonical = clipscribe_core::native::canonical(&video_path)
            .map_err(|e| AppError::new(ErrorCode::Io, e))?;
        let info = probe_media(&ffmpeg, &canonical)?;
        let duration_tick = from_secs_f64(info.duration)
            .filter(|t| *t > 0)
            .ok_or_else(|| AppError::new(ErrorCode::UnsupportedMedia, "无法读取示例短片时长"))?;
        let metadata = std::fs::metadata(&canonical).map_err(|e| {
            AppError::new(ErrorCode::Io, format!("无法读取示例短片信息：{e}"))
        })?;
        let mtime_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64);
        let now = (self.clock)();
        let project_id = clipscribe_domain::ids::ProjectId::new(self.id_gen.next(PREFIX_PROJECT));
        let source_id = SourceId::new(self.id_gen.next(PREFIX_SOURCE));
        let mut project = ProjectV2::empty(project_id.clone(), "ClipScribe 示例短片", now.clone());
        project.sources.push(Source {
            id: source_id.clone(),
            path: canonical.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint {
                size: Some(metadata.len()),
                mtime_ms,
            },
            media: Some(SourceMedia {
                duration_tick,
                width: (info.width > 0).then_some(info.width),
                height: (info.height > 0).then_some(info.height),
                fps: (info.fps > 0.0).then_some(info.fps),
                has_audio: Some(info.has_audio),
                video_codec: (!info.video_codec.trim().is_empty()).then(|| info.video_codec.clone()),
                audio_codec: (!info.audio_codec.trim().is_empty()).then(|| info.audio_codec.clone()),
                bitrate: Some(info.bitrate),
            }),
            legacy_detail: None,
        });
        // 把 18 秒示例切成 4 段（每段约 4.5s），音视频用同一链接组同步。
        let boundaries: Vec<Ticks> = vec![0, duration_tick / 4, duration_tick / 2, duration_tick * 3 / 4, duration_tick];
        for pair in boundaries.windows(2) {
            let group = self.id_gen.next(PREFIX_LINK_GROUP);
            let make = |id: String| Clip {
                id: ClipId::new(id),
                source_id: source_id.clone(),
                source_in_tick: pair[0],
                source_out_tick: pair[1],
                timeline_start_tick: pair[0],
                speed: 1.0,
                volume: 1.0,
                link_group: Some(group.clone()),
                enabled: true,
                audio_fade_in_tick: 0,
                audio_fade_out_tick: 0,
                overlay: None,
            };
            project.tracks[0].clips.push(make(self.id_gen.next(PREFIX_CLIP)));
            project.tracks[1].clips.push(make(self.id_gen.next(PREFIX_CLIP)));
        }
        let script: [(&str, &str, &str); 7] = [
            ("0.4", "2.4", "你有没有发现，真正好看的短片，往往不是镜头最多的那一条？"),
            ("2.7", "4.8", "大家好，这里是 ClipScribe 示例短片。"),
            ("5.0", "7.2", "先用文稿剪掉停顿和口癖，再把高光切成九比十六竖屏。"),
            ("7.5", "9.6", "B-roll、画中画和背景音乐，现在都能在时间线上一次搞定。"),
            ("10.0", "12.4", "导出前记得把人声响度对齐到负十四 LUFS。"),
            ("12.7", "15.0", "最后，把片段的标题和封面文案写好，一条成片就完成了。"),
            ("15.3", "17.3", "点一下高光切片，看看它能为你挑出哪几段。"),
        ];
        let mut sentences = Vec::new();
        for (i, (a, b, text)) in script.iter().enumerate() {
            let start = from_secs_f64(a.parse::<f64>().unwrap_or(0.0)).unwrap_or(0).min(duration_tick);
            let end = from_secs_f64(b.parse::<f64>().unwrap_or(0.0)).unwrap_or(0).min(duration_tick);
            if end <= start {
                continue;
            }
            let cap_id = clipscribe_domain::ids::CaptionId::new(self.id_gen.next(
                clipscribe_domain::ids::PREFIX_CAPTION,
            ));
            project.captions.push(clipscribe_domain::project::Caption {
                id: cap_id,
                start_tick: start,
                end_tick: end,
                text: (*text).to_owned(),
                source: CaptionSource::Manual,
                sentence_id: Some(format!("s{}", i + 1)),
            });
            sentences.push(TranscriptSentence {
                id: format!("s{}", i + 1),
                source_start_tick: start,
                source_end_tick: end,
                text: (*text).to_owned(),
                words: Vec::new(),
            });
        }
        project.transcript = Some(Transcript {
            language: "zh".to_owned(),
            model: None,
            edited: false,
            sentences,
        });
        project.settings.aspect = Aspect::Origin;
        project.caption_style.font_size = 48.0;
        project.caption_style.margin_v = 120.0;
        project.name = "ClipScribe 示例短片".to_owned();
        project.updated_at = now;
        project.revision = 0;
        ensure_valid(&project)?;
        clipscribe_storage::save_project_atomic(&project_path, &project)?;
        let slot = ProjectSlot::new(project, Some(project_path.clone()), 0);
        let mut data = serde_json::to_value(slot.snapshot())?;
        self.projects.insert(project_id.clone(), slot);
        self.touch_recent_best_effort(&project_path, "ClipScribe 示例短片");
        data["projectId"] = json!(project_id);
        data["filePath"] = json!(project_path.to_string_lossy());
        data["summary"] = json!("已生成并打开示例工程：18 秒成片、7 句字幕与转写，可直接体验文稿剪辑、多轨和高光切片");
        data["reused"] = json!(false);
        self.notify_project_changed(&project_id, 0, "sample.created");
        Ok(data)
    }

    fn cmd_app_diagnostics(&self) -> Result<Value> {
        let ffmpeg_path = self.ffmpeg_path.clone();
        let ffmpeg_exists = ffmpeg_path.as_deref().map(Path::is_file).unwrap_or(false);
        let ffmpeg_version = if ffmpeg_exists {
            ffmpeg_path.as_deref().and_then(probe_ffmpeg_version)
        } else {
            None
        };
        let ffmpeg = json!({
            "ok": ffmpeg_exists,
            "exists": ffmpeg_exists,
            "path": path_text(ffmpeg_path.as_deref()),
            "version": ffmpeg_version,
            "hint": if ffmpeg_exists { None } else { Some("未找到 FFmpeg。点击「选择 FFmpeg」指定 ffmpeg.exe，或放到程序 resources/ffmpeg/ 目录。") },
        });

        let cli_path = self.asr_cli_path.clone();
        let cli_exists = cli_path.as_deref().map(Path::is_file).unwrap_or(false);
        let whisper_cli = json!({
            "ok": cli_exists,
            "exists": cli_exists,
            "path": path_text(cli_path.as_deref()),
            "hint": if cli_exists { None } else { Some("完整安装包会自带 whisper-cli.exe；缺失时请重新下载完整发布包。") },
        });

        let data_dir = self.data_dir.clone();
        let raw = data_dir
            .as_ref()
            .map(|d| clipscribe_storage::settings::load_raw(&clipscribe_storage::settings::settings_path(d)))
            .unwrap_or(Value::Null);
        let models_dir = data_dir.as_ref().map(|d| d.join("models"));
        let configured = raw
            .get("modelPath")
            .or_else(|| raw.get("model"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let (model_ok, model_path, model_source, model_hint) = if let Some(configured) = configured {
            let exists = PathBuf::from(configured).is_file();
            (
                exists,
                configured.to_owned(),
                "configured",
                (!exists).then(|| "配置的 Whisper 模型文件不存在，请重新选择 .bin 文件".to_owned()),
            )
        } else {
            let found = self
                .asr_model_source_dirs()
                .into_iter()
                .find_map(|(source, dir)| find_asr_model_in(&dir).map(|path| (source, path)));
            match found {
                Some((source, path)) => (true, path_text(Some(&path)), source, None),
                None => {
                    let hint = match &models_dir {
                        Some(dir) => format!(
                            "尚未找到 Whisper 模型。把 ggml-base.bin 放到 {}，或点击「选择模型」。",
                            dir.display()
                        ),
                        None => "尚未找到 Whisper 模型。在设置 → 转写与输出中选择 ggml 模型（.bin）文件。".to_owned(),
                    };
                    (false, String::new(), "missing", Some(hint))
                }
            }
        };
        let whisper_model = json!({
            "ok": model_ok,
            "exists": model_ok,
            "path": model_path,
            "source": model_source,
            "modelsDir": path_text(models_dir.as_deref()),
            "hint": model_hint,
        });

        let settings = json!({
            "ffmpegPath": raw["ffmpegPath"].as_str().unwrap_or(""),
            "modelPath": raw["modelPath"].as_str().or_else(|| raw["model"].as_str()).unwrap_or(""),
            "outputDir": raw["outputDir"].as_str().or_else(|| raw["folder"].as_str()).unwrap_or(""),
        });
        Ok(json!({
            "ffmpeg": ffmpeg,
            "whisperCli": whisper_cli,
            "whisperModel": whisper_model,
            "dataDir": path_text(data_dir.as_deref()),
            "settings": settings,
        }))
    }

    fn cmd_asr_start(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: AsrStartPayload = request.parse_payload()?;
        if let Some(0) = payload.threads {
            return Err(AppError::invalid("threads 必须大于 0"));
        }
        if self
            .tasks
            .list()
            .iter()
            .any(|t| t.kind == TaskKind::Asr && matches!(t.status, TaskStatus::Queued | TaskStatus::Running))
        {
            return Err(AppError::invalid("已有转写任务正在运行，请先取消或等待完成"));
        }
        let slot = self
            .projects
            .get(&payload.project_id)
            .ok_or_else(|| AppError::new(ErrorCode::ProjectNotFound, "工程不存在或未打开"))?;
        let source = match &payload.source_id {
            Some(id) => slot
                .project
                .sources
                .iter()
                .find(|s| &s.id == id)
                .cloned()
                .ok_or_else(|| AppError::new(ErrorCode::SourceNotFound, "找不到指定素材"))?,
            None => slot
                .project
                .sources
                .first()
                .cloned()
                .ok_or_else(|| AppError::new(ErrorCode::SourceNotFound, "当前工程没有可转写的素材"))?,
        };
        let source_path = PathBuf::from(&source.path);
        if !source_path.is_file() {
            return Err(AppError::new(
                ErrorCode::Io,
                format!("素材文件不存在：{}", source.path),
            ));
        }
        let ffmpeg = self.require_ffmpeg()?;
        let cli = self
            .asr_cli_path
            .clone()
            .filter(|p| p.is_file())
            .ok_or_else(|| {
                AppError::new(ErrorCode::Asr, "找不到内置 whisper-cli 可执行文件")
                    .with_hint("确认 resources/asr/whisper-cli.exe 已随应用分发")
            })?;
        let model = self.resolve_asr_model()?;
        let model_name = model
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_owned);
        let language = payload.language.unwrap_or_else(|| "auto".to_owned());
        let source_id = source.id.clone();
        let (task_id, cancel) = self
            .tasks
            .create(TaskKind::Asr, "准备转写", self.event_sink.clone());
        let registry = self.tasks.clone();
        let sink = self.event_sink.clone();
        let pending = self.pending_asr.clone();
        let thread_project_id = payload.project_id.clone();
        let thread_source_id = source_id.clone();
        let thread_language = language.clone();
        let thread_task_id = task_id.clone();
        let spawn_registry = registry.clone();
        let spawn_task = task_id.clone();
        let spawn_sink = sink.clone();
        ThreadBuilder::new()
            .name(format!("clipscribe-asr-{spawn_task}"))
            .spawn(move || {
                spawn_registry.set_running(&spawn_task, "提取音频中", spawn_sink.clone());
                let stage_registry = registry.clone();
                let stage_task = thread_task_id.clone();
                let stage_sink = sink.clone();
                let progress_registry = registry.clone();
                let progress_task = thread_task_id.clone();
                let progress_sink = sink.clone();
                let task_id = thread_task_id;
                let outcome = transcribe_media(
                    &ffmpeg,
                    &cli,
                    &model,
                    &source_path,
                    &thread_language,
                    payload.threads,
                    cancel.as_ref(),
                    move |stage| stage_registry.set_stage(&stage_task, stage, stage_sink.clone()),
                    move |pct| {
                        progress_registry.set_progress(
                            &progress_task,
                            pct.min(99) as u8,
                            None,
                            progress_sink.clone(),
                        )
                    },
                );
                match outcome {
                    Ok(output) if output.cues.is_empty() => {
                        registry.finish_err(
                            &task_id,
                            AppError::new(ErrorCode::Asr, "未识别到有效语音内容"),
                            sink,
                        );
                    }
                    Ok(output) => {
                        let count = output.cues.len();
                        let resolved_language = output.language.clone();
                        pending.lock().unwrap_or_else(|e| e.into_inner()).push(AsrCompletion {
                            project_id: thread_project_id.clone(),
                            source_id: thread_source_id.clone(),
                            language: output.language,
                            model: model_name,
                            cues: output.cues,
                        });
                        registry.finish_ok(
                            &task_id,
                            json!({
                                "projectId": thread_project_id,
                                "sourceId": thread_source_id,
                                "language": resolved_language,
                                "segmentCount": count,
                                "applied": false,
                            }),
                            sink,
                        );
                    }
                    Err(err) => registry.finish_err(&task_id, err, sink),
                }
            })
            .map_err(|e| AppError::internal(format!("无法启动转写线程：{e}")))?;
        Ok(json!({
            "taskId": task_id,
            "projectId": payload.project_id,
            "sourceId": source_id,
            "kind": TaskKind::Asr,
            "language": language,
        }))
    }

    fn cmd_asr_cancel(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: AsrCancelPayload = request.parse_payload()?;
        let task_id = match payload.task_id {
            Some(id) if !id.trim().is_empty() => id,
            _ => self
                .tasks
                .list()
                .into_iter()
                .rev()
                .find(|t| {
                    t.kind == TaskKind::Asr
                        && matches!(t.status, TaskStatus::Queued | TaskStatus::Running)
                        && payload
                            .project_id
                            .as_ref()
                            .map(|pid| {
                                t.result
                                    .as_ref()
                                    .and_then(|r| r.get("projectId"))
                                    .and_then(|v| v.as_str())
                                    == Some(pid.as_str())
                            })
                            .unwrap_or(true)
                })
                .map(|t| t.id)
                .ok_or_else(|| AppError::invalid("没有正在运行的转写任务"))?,
        };
        let info = self.tasks.cancel(&task_id, self.event_sink.clone())?;
        Ok(serde_json::to_value(info)?)
    }

    /// 把后台完成的转写合并进工程：字幕按当前时间线映射，transcript 保留源时间轴，
    /// 整个合并是一次可撤销提交。
    fn drain_asr_completions(&mut self) {
        let pending: Vec<AsrCompletion> = {
            let mut guard = self.pending_asr.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *guard)
        };
        for completion in pending {
            if let Err(err) = self.apply_asr_completion(completion) {
                // 工程已关闭、会话冲突等情况下放弃合并，避免影响当前操作。
                let _ = err;
            }
        }
    }

    fn apply_asr_completion(&mut self, completion: AsrCompletion) -> Result<()> {
        let Some(project) = self
            .projects
            .get(&completion.project_id)
            .map(|slot| slot.project.clone())
        else {
            return Ok(());
        };
        if !project.sources.iter().any(|s| s.id == completion.source_id) {
            return Ok(());
        }
        let drafts = map_source_cues_to_timeline(&project, &completion.source_id, &completion.cues);
        let mut sentences = Vec::with_capacity(completion.cues.len());
        for (index, cue) in completion.cues.iter().enumerate() {
            let start_tick = from_secs_f64(cue.start).unwrap_or(0);
            let mut end_tick = from_secs_f64(cue.end).unwrap_or(start_tick);
            if end_tick <= start_tick {
                end_tick = start_tick + clipscribe_domain::time::TICKS_PER_SECOND / 100;
            }
            sentences.push(TranscriptSentence {
                id: format!("trs-{}-{}", completion.source_id, index + 1),
                source_start_tick: start_tick,
                source_end_tick: end_tick,
                text: cue.text.trim().to_owned(),
                words: Vec::new(),
            });
        }
        let mut session = EditSession::begin(
            SessionId::new(self.id_gen.next(PREFIX_SESSION)),
            &project,
        );
        if !drafts.is_empty() {
            session.apply_ops(
                &[EditOp::CaptionsReplaceAll {
                    cues: drafts.clone(),
                    source: CaptionSource::Asr,
                }],
                self.id_gen.as_ref(),
            )?;
        }
        let mut next = session.draft().clone();
        next.transcript = Some(Transcript {
            language: completion.language.clone(),
            model: completion.model.clone(),
            edited: false,
            sentences,
        });
        next.revision = project.revision + 1;
        next.updated_at = (self.clock)();
        ensure_valid(&next)?;
        let summary = format!(
            "本地转写完成：{} 条字幕{}",
            drafts.len(),
            if drafts.is_empty() { "（时间线中暂无可显示的片段）" } else { "" }
        );
        let slot = self
            .projects
            .get_mut(&completion.project_id)
            .ok_or_else(|| AppError::new(ErrorCode::ProjectNotFound, "工程已关闭"))?;
        if slot.project.revision != project.revision {
            // 期间工程被其他操作修改，放弃这次合并以免覆盖新内容。
            return Ok(());
        }
        slot.history.record(&next, summary);
        let revision = next.revision;
        slot.project = next;
        self.notify_project_changed(&completion.project_id, revision, "asr.completed");
        Ok(())
    }

    // -----------------------------------------------------------------------
    // 设置命令
    // -----------------------------------------------------------------------

    fn cmd_settings_get(&self) -> Result<Value> {
        let dir = self.require_data_dir()?;
        let raw = clipscribe_storage::settings::load_raw(
            &clipscribe_storage::settings::settings_path(&dir),
        );
        settings_view_with_key(&dir, &self.credential_target, raw)
    }

    fn cmd_settings_update(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: SettingsUpdatePayload = request.parse_payload()?;
        let dir = self.require_data_dir()?;
        let mut patch = payload.patch;
        intercept_ai_key(&dir, &self.credential_target, &mut patch)?;
        let raw = clipscribe_storage::settings::update_file(
            &clipscribe_storage::settings::settings_path(&dir),
            patch,
        )?;
        settings_view_with_key(&dir, &self.credential_target, raw)
    }

    // -----------------------------------------------------------------------
    // 媒体探测 / 波形
    // -----------------------------------------------------------------------

    fn cmd_media_probe(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: MediaProbePayload = request.parse_payload()?;
        let ffmpeg = self.require_ffmpeg()?;
        let (path, _known_duration) =
            self.resolve_media(payload.path.as_deref(), payload.project_id.as_ref(), payload.source_id.as_ref())?;
        let info = probe_media(&ffmpeg, Path::new(&path))?;
        let mut data = serde_json::to_value(&info)?;
        if let Some(obj) = data.as_object_mut() {
            obj.insert("path".into(), json!(path));
            if let Some(source_id) = &payload.source_id {
                obj.insert("sourceId".into(), json!(source_id));
            }
        }
        Ok(data)
    }

    fn cmd_media_waveform(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: MediaWaveformPayload = request.parse_payload()?;
        let ffmpeg = self.require_ffmpeg()?;
        let (path, known_duration) =
            self.resolve_media(payload.path.as_deref(), payload.project_id.as_ref(), payload.source_id.as_ref())?;
        let buckets = payload.buckets.unwrap_or(512).clamp(16, 4096);
        let duration = match known_duration {
            Some(d) if d > 0.0 => d,
            _ => probe_media(&ffmpeg, Path::new(&path))?.duration,
        };
        let mut data = waveform_media(&ffmpeg, Path::new(&path), buckets, duration)?;
        if let Some(obj) = data.as_object_mut() {
            obj.insert("path".into(), json!(path));
            obj.insert("buckets".into(), json!(buckets));
        }
        Ok(data)
    }

    // -----------------------------------------------------------------------
    // 字幕导入 / 文本导出
    // -----------------------------------------------------------------------

    fn cmd_captions_import_srt(&mut self, request: &GatewayRequest) -> Result<Value> {
        let payload: CaptionsImportPayload = request.parse_payload()?;
        let path_text = payload
            .path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let content = match (path_text, payload.text.as_deref()) {
            (Some(path), _) => read_text_file(Path::new(path))?,
            (None, Some(text)) => text.to_owned(),
            (None, None) => {
                return Err(AppError::invalid("path 与 text 至少提供一个"));
            }
        };
        let parsed = parse_srt_cues(&content);
        let mut drafts = Vec::new();
        for cue in parsed {
            let text = cue.text.trim().to_owned();
            if text.is_empty() {
                continue;
            }
            let Some(start_tick) = from_secs_f64(cue.start.max(0.0)) else {
                continue;
            };
            let Some(end_tick) = from_secs_f64(cue.end.max(0.0)) else {
                continue;
            };
            if end_tick <= start_tick {
                continue;
            }
            drafts.push(CaptionDraft {
                start_tick,
                end_tick,
                text,
            });
        }
        if drafts.is_empty() {
            return Err(AppError::invalid("SRT 中没有解析到有效字幕")
                .with_hint("检查时间轴格式：HH:MM:SS,mmm --> HH:MM:SS,mmm"));
        }
        let imported = drafts.len();
        let op = EditOp::CaptionsReplaceAll {
            cues: drafts,
            source: CaptionSource::Imported,
        };
        let now = (self.clock)();
        let session_id = SessionId::new(self.id_gen.next(PREFIX_SESSION));
        let id_gen = self.id_gen.clone();
        let project_id = payload.project_id.clone();
        let (revision, summary) = {
            let slot = self.slot_mut(&project_id)?;
            let mut session = EditSession::begin(session_id, &slot.project);
            session.apply_ops(std::slice::from_ref(&op), id_gen.as_ref())?;
            let live_revision = slot.project.revision;
            let mut next = session.draft().clone();
            next.revision = live_revision + 1;
            next.updated_at = now;
            ensure_valid(&next)?;
            let summary = format!("导入 SRT 字幕（{imported} 条）");
            slot.history.record(&next, summary.clone());
            slot.project = next;
            (slot.project.revision, summary)
        };
        self.notify_project_changed(&project_id, revision, "captions.imported");
        Ok(json!({
            "projectId": project_id,
            "imported": imported,
            "revision": revision,
            "summary": summary,
        }))
    }

    fn cmd_captions_export(&self, request: &GatewayRequest) -> Result<Value> {
        let payload: CaptionsExportPayload = request.parse_payload()?;
        let format = CaptionExportFormat::parse(&payload.format)?;
        let scope = CaptionExportScope::parse(payload.scope.as_deref())?;
        let write_path = match payload.path.as_deref().map(str::trim) {
            Some("") => return Err(AppError::invalid("导出路径为空")),
            Some(path) => Some(path.to_owned()),
            None => None,
        };
        let project = self.slot(&payload.project_id)?.project.clone();
        let view = ProjectView::from_project(&project);
        let timeline = view.timeline_duration_tick.max(0);
        let (range_start, range_end) = match scope {
            CaptionExportScope::All => (0, timeline),
            CaptionExportScope::ExportRange => {
                let start = project.settings.export_in_tick.unwrap_or(0).max(0);
                let end = project
                    .settings
                    .export_out_tick
                    .unwrap_or(timeline)
                    .min(timeline);
                (start, end)
            }
        };
        let mut selected: Vec<(i64, i64, &str)> = Vec::new();
        if range_end > range_start {
            for caption in &project.captions {
                if caption.end_tick <= range_start || caption.start_tick >= range_end {
                    continue;
                }
                let start = caption.start_tick.max(range_start) - range_start;
                let end = caption.end_tick.min(range_end) - range_start;
                if end > start {
                    selected.push((start, end, caption.text.as_str()));
                }
            }
        }
        selected.sort_by_key(|(start, _, _)| *start);
        let cues: Vec<ExportCue<'_>> = selected
            .iter()
            .map(|(start, end, text)| ExportCue {
                start: to_secs(*start),
                end: to_secs(*end),
                text,
            })
            .collect();
        let metadata = TranscriptMetadata {
            source: project.sources.first().map(|s| s.path.clone()),
            language: project.transcript.as_ref().map(|t| t.language.clone()),
            duration_seconds: Some(to_secs(range_end - range_start)).filter(|d| *d > 0.0),
            model: project.transcript.as_ref().and_then(|t| t.model.clone()),
        };
        let content = match format {
            CaptionExportFormat::Txt => transcript_text(&cues),
            CaptionExportFormat::Srt => make_srt(&cues),
            CaptionExportFormat::Markdown => make_markdown(&cues, &metadata),
            CaptionExportFormat::AiMarkdown => make_ai_markdown(&cues, &metadata),
        };
        if let Some(path) = &write_path {
            clipscribe_core::native::write_atomic(Path::new(path), content.as_bytes())
                .map_err(|e| AppError::new(ErrorCode::Io, format!("写入导出文本失败：{e}")))?;
        }
        let cue_count = cues.len();
        Ok(json!({
            "projectId": payload.project_id,
            "format": format.as_str(),
            "scope": scope.as_str(),
            "cueCount": cue_count,
            "bytes": content.len(),
            "content": content,
            "path": write_path,
        }))
    }
}

fn session_not_found(session_id: &SessionId) -> AppError {
    AppError::new(
        ErrorCode::SessionNotFound,
        format!("找不到编辑会话 {session_id}"),
    )
    .with_hint("会话可能已提交、已丢弃或工程已重新打开")
}

fn ensure_fresh(live_revision: u64, base_revision: u64) -> Result<()> {
    if live_revision == base_revision {
        return Ok(());
    }
    Err(AppError::new(
        ErrorCode::StaleRevision,
        format!(
            "工程已更新（当前 revision {live_revision}，会话基于 {base_revision}），草稿已过期"
        ),
    )
    .with_hint("重新调用 edit.begin 并按需重放操作")
    .with_details(json!({
        "baseRevision": base_revision,
        "currentRevision": live_revision,
    })))
}

fn settings_view_with_key(dir: &Path, target: &str, mut raw: Value) -> Result<Value> {
    use clipscribe_storage::credential::AI_CREDENTIAL_MARKER;
    let stored_in_keychain = clipscribe_storage::credential::load_secret(dir, target)?
        .map(|key| !key.trim().is_empty())
        .unwrap_or(false);
    let configured = stored_in_keychain
        || raw["ai"]["apiKey"]
            .as_str()
            .map(|s| !s.is_empty())
            .unwrap_or(false);
    if configured {
        if let Some(ai) = raw.get_mut("ai").and_then(Value::as_object_mut) {
            ai.insert("apiKey".into(), json!(AI_CREDENTIAL_MARKER));
        }
    }
    Ok(clipscribe_storage::settings::editor_view(&raw))
}

/// `settings.update` 收到 `ai.apiKey` 明文时：写入系统凭据库，设置文件里只落下标记；
/// 收到空串/null 时删除凭据库条目并清空标记；占位符表示“未修改”。
fn intercept_ai_key(dir: &Path, target: &str, patch: &mut Value) -> Result<()> {
    use clipscribe_storage::credential::{delete_secret, save_secret, AI_CREDENTIAL_MARKER};
    use clipscribe_storage::settings::KEY_PLACEHOLDER;
    let Some(patch_obj) = patch.as_object_mut() else {
        return Ok(());
    };
    let ai = match patch_obj.get_mut("ai").and_then(Value::as_object_mut) {
        Some(ai) => ai,
        None => match patch_obj.get_mut("deepseek").and_then(Value::as_object_mut) {
            Some(ai) => ai,
            None => return Ok(()),
        },
    };
    let Some(value) = ai.get("apiKey").cloned() else {
        return Ok(());
    };
    match value.as_str() {
        Some(KEY_PLACEHOLDER) => {
            ai.insert("apiKey".into(), json!(KEY_PLACEHOLDER));
        }
        Some(key) if key.starts_with(AI_CREDENTIAL_MARKER) => {
            ai.insert("apiKey".into(), json!(AI_CREDENTIAL_MARKER));
        }
        Some(key) if key.starts_with("protected:") => {
            return Err(AppError::invalid(
                "不支持通过 settings.update 写入旧版密文",
            )
            .with_hint("请重新填写 API Key，新版会存入系统凭据库"));
        }
        Some("") => {
            delete_secret(dir, target)?;
            ai.insert("apiKey".into(), json!(""));
        }
        Some(key) => {
            save_secret(dir, target, key.trim())?;
            ai.insert("apiKey".into(), json!(AI_CREDENTIAL_MARKER));
        }
        None if value.is_null() => {
            delete_secret(dir, target)?;
            ai.insert("apiKey".into(), json!(""));
        }
        None => {
            return Err(AppError::invalid("ai.apiKey 必须是字符串或 null"));
        }
    }
    Ok(())
}

/// 把“源时间轴上的转写句”投影到当前剪辑时间线：只保留被片段保留的区间，
/// 并按片段速度/位置换算。视频轨优先，纯音频素材回退到音频轨。
fn map_source_cues_to_timeline(
    project: &ProjectV2,
    source_id: &SourceId,
    cues: &[clipscribe_core::native::Cue],
) -> Vec<CaptionDraft> {
    let video_clips: Vec<&Clip> = project
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .flat_map(|t| t.clips.iter())
        .filter(|c| &c.source_id == source_id)
        .collect();
    let audio_clips: Vec<&Clip> = project
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Audio)
        .flat_map(|t| t.clips.iter())
        .filter(|c| &c.source_id == source_id)
        .collect();
    let clips = if video_clips.is_empty() {
        audio_clips
    } else {
        video_clips
    };
    let mut placed: Vec<(i64, i64, String)> = Vec::new();
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        let Some(cue_start) = from_secs_f64(cue.start) else {
            continue;
        };
        let Some(cue_end) = from_secs_f64(cue.end) else {
            continue;
        };
        if cue_end <= cue_start {
            continue;
        }
        for clip in &clips {
            if !clip.enabled || clip.speed <= 0.0 {
                continue;
            }
            let overlap_start = cue_start.max(clip.source_in_tick);
            let overlap_end = cue_end.min(clip.source_out_tick);
            if overlap_end <= overlap_start {
                continue;
            }
            let mapped_start = clip.timeline_start_tick
                + (((overlap_start - clip.source_in_tick) as f64) / clip.speed).round() as i64;
            let clip_timeline_end = clip.timeline_start_tick
                + (((clip.source_out_tick - clip.source_in_tick) as f64) / clip.speed).round()
                    as i64;
            let mut mapped_end = clip.timeline_start_tick
                + (((overlap_end - clip.source_in_tick) as f64) / clip.speed).round() as i64;
            mapped_end = mapped_end.min(clip_timeline_end).max(mapped_start + 1);
            if mapped_start < clip.timeline_start_tick || mapped_end <= mapped_start {
                continue;
            }
            placed.push((mapped_start, mapped_end, text.to_owned()));
        }
    }
    placed.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    placed
        .into_iter()
        .map(|(start_tick, end_tick, text)| CaptionDraft {
            start_tick,
            end_tick,
            text,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::project::Aspect;
    use clipscribe_domain::time::TickRange;
    use clipscribe_domain::{EditOp, Result};
    use std::sync::atomic::{AtomicU64, Ordering};

    struct FixedClock(AtomicU64);
    impl FixedClock {
        fn new() -> Self {
            Self(AtomicU64::new(0))
        }
        fn now(&self) -> String {
            let n = self.0.fetch_add(1, Ordering::SeqCst);
            format!("2026-12-23T00:00:{n:02}Z")
        }
    }

    fn service_with_clock(clock: &'static FixedClock) -> AppService {
        AppService::with_deps(
            Arc::new(clipscribe_domain::ids::StdIdGen::new()),
            Box::new(move || clock.now()),
            None,
        )
    }

    fn leak_clock() -> &'static FixedClock {
        Box::leak(Box::new(FixedClock::new()))
    }

    fn ok(service: &mut AppService, command: &str, payload: Value) -> Value {
        let response = service.execute(GatewayRequest::new(command, payload));
        response
            .into_result()
            .unwrap_or_else(|e| panic!("command {command} failed: {e:?}"))
    }

    fn err(service: &mut AppService, command: &str, payload: Value) -> AppError {
        service
            .execute(GatewayRequest::new(command, payload))
            .into_result()
            .expect_err("expected error")
    }

    const SAMPLE_MP4_NAME: &str = "does-not-exist.mp4";

    fn make_v1_fixture(dir: &Path) -> PathBuf {
        let path = dir.join("测试项目.clipscribe.json");
        let v1 = json!({
            "app": "ClipScribe",
            "version": 1,
            "source": { "path": format!("D:/media/{SAMPLE_MP4_NAME}"), "duration": 10.0 },
            "segments": [
                { "id": "s1", "start": 0.0, "end": 4.0 },
                { "id": "s2", "start": 6.0, "end": 10.0 }
            ],
            "clip": { "aspect": "origin", "speed": 1.0, "quality": "medium" },
            "subtitles": [
                { "index": 1, "start": 0.5, "end": 2.0, "text": "第一句" },
                { "index": 2, "start": 7.0, "end": 8.0, "text": "第二句" }
            ]
        });
        std::fs::write(&path, serde_json::to_vec(&v1).unwrap()).unwrap();
        path
    }

    #[test]
    fn capabilities_are_exposed_and_unknown_command_is_structured_error() {
        let mut service = AppService::new();
        let caps = ok(&mut service, "app.capabilities", json!({}));
        assert!(caps["commands"].as_array().unwrap().len() >= 16);
        let e = err(&mut service, "nope", json!({}));
        assert_eq!(e.code, ErrorCode::UnsupportedCommand);
        assert!(e.hint.is_some());
    }

    #[test]
    fn full_edit_session_flow_on_migrated_project() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let path = make_v1_fixture(dir.path());

        let opened = ok(&mut service, "project.open", json!({ "path": path.to_string_lossy() }));
        assert_eq!(opened["migratedFrom"], 1);
        assert_eq!(opened["revision"], 0);
        assert_eq!(opened["dirty"], false);
        let project_id = opened["projectId"].as_str().unwrap().to_owned();
        assert_eq!(opened["project"]["timelineDurationTick"], 8 * clipscribe_domain::time::TICKS_PER_SECOND);
        assert_eq!(opened["project"]["captions"].as_array().unwrap().len(), 2);
        let second_clip_id = opened["project"]["tracks"][0]["clips"][1]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        // 1) begin
        let begin = ok(&mut service, "edit.begin", json!({ "projectId": project_id }));
        let session_id = begin["sessionId"].as_str().unwrap().to_owned();
        assert_eq!(begin["baseRevision"], 0);

        // 2) apply_ops：删掉第二段（4–8s 中后 4s：实际是旧项目 6–10s 段映射到 4–8s），给工程改竖屏
        let applied = ok(
            &mut service,
            "edit.apply_ops",
            json!({
                "sessionId": session_id,
                "ops": [
                    { "op": "project.set_aspect", "aspect": "vertical" },
                    { "op": "timeline.remove_clips", "clipIds": [second_clip_id] }
                ]
            }),
        );
        assert_eq!(applied["draftRevision"], 1);
        assert_eq!(applied["effects"].as_array().unwrap().len(), 2);
        // 删除链接组会同时移除 V1 与 A1 各一个片段对象，因此按对象计数为 2
        assert_eq!(applied["review"]["changes"]["clipsRemoved"], 2);
        assert_eq!(applied["review"]["changes"]["durationAfterTick"], 4 * clipscribe_domain::time::TICKS_PER_SECOND);
        assert_eq!(applied["review"]["canApply"], true);
        // 正式工程尚未变化
        let before_apply = ok(&mut service, "project.view", json!({ "projectId": project_id }));
        assert_eq!(before_apply["revision"], 0);
        assert_eq!(before_apply["project"]["settings"]["aspect"], "origin");

        // 3) 提交前可 review
        let review = ok(&mut service, "edit.review", json!({ "sessionId": session_id }));
        assert_eq!(review["stale"], false);
        assert_eq!(review["canApply"], true);
        assert_eq!(review["summary"].as_array().unwrap().len(), 2);
        assert_eq!(review["warnings"], json!([]));

        // 4) apply
        let committed = ok(&mut service, "edit.apply", json!({ "sessionId": session_id }));
        assert_eq!(committed["revision"], 1);
        assert_eq!(committed["dirty"], true);
        assert_eq!(committed["project"]["settings"]["aspect"], "vertical");
        assert_eq!(committed["project"]["tracks"][0]["clips"].as_array().unwrap().len(), 1);
        assert_eq!(committed["project"]["tracks"][1]["clips"].as_array().unwrap().len(), 1);
        assert_eq!(committed["history"]["canUndo"], true);
        assert_eq!(committed["history"]["undoDepth"], 1);
        // 会话已消耗
        let e = err(&mut service, "edit.review", json!({ "sessionId": session_id }));
        assert_eq!(e.code, ErrorCode::SessionNotFound);

        // 5) save → dirty 清除
        let save_path = dir.path().join("saved.clipscribe.json");
        let saved = ok(
            &mut service,
            "project.save_as",
            json!({ "projectId": project_id, "path": save_path.to_string_lossy() }),
        );
        assert_eq!(saved["dirty"], false);
        assert_eq!(saved["revision"], 1);
        assert!(saved["savedAt"].as_str().unwrap().starts_with("2026-12-23"));
        assert!(save_path.exists());

        // 重新从磁盘打开，应得到同样 revision 和竖屏设置（原生 v2）
        let reopened = ok(&mut service, "project.open", json!({ "path": save_path.to_string_lossy() }));
        assert_eq!(reopened["migratedFrom"], Value::Null);
        assert_eq!(reopened["revision"], 1);
        assert_eq!(reopened["project"]["settings"]["aspect"], "vertical");
        assert_eq!(reopened["dirty"], false);
    }

    #[test]
    fn discard_does_not_change_project() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let path = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": path.to_string_lossy() }));
        let project_id = opened["projectId"].as_str().unwrap().to_owned();
        let begin = ok(&mut service, "edit.begin", json!({ "projectId": project_id }));
        let sid = begin["sessionId"].as_str().unwrap().to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({
                "sessionId": sid,
                "ops": [{ "op": "project.set_quality", "quality": "high" }]
            }),
        );
        let discarded = ok(&mut service, "edit.discard", json!({ "sessionId": sid }));
        assert_eq!(discarded["discarded"], true);
        let view = ok(&mut service, "project.view", json!({ "projectId": project_id }));
        assert_eq!(view["revision"], 0);
        assert_eq!(view["project"]["settings"]["quality"], "medium");
        assert_eq!(view["dirty"], false);
        let e = err(&mut service, "edit.apply", json!({ "sessionId": sid }));
        assert_eq!(e.code, ErrorCode::SessionNotFound);
    }

    #[test]
    fn stale_session_is_rejected_on_apply_ops_review_and_apply() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let path = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": path.to_string_lossy() }));
        let project_id = opened["projectId"].as_str().unwrap().to_owned();

        // 两个会话同时基于 revision 0
        let s1 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        let s2 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();

        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s1, "ops": [{ "op": "project.set_aspect", "aspect": "vertical" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s1 }));

        // s2 现在基于过期 revision 0，正式工程已是 revision 1
        let review = ok(&mut service, "edit.review", json!({ "sessionId": s2 }));
        assert_eq!(review["stale"], true);
        assert_eq!(review["canApply"], false);
        assert_eq!(review["currentRevision"], 1);

        let e = err(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s2, "ops": [{ "op": "project.set_quality", "quality": "low" }] }),
        );
        assert_eq!(e.code, ErrorCode::StaleRevision);
        assert_eq!(e.details.as_ref().unwrap()["baseRevision"], 0);
        assert_eq!(e.details.as_ref().unwrap()["currentRevision"], 1);

        // 先试排一个合法草稿，再由其他入口提交 → edit.apply 也必须报 StaleRevision
        let s3 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s3, "ops": [{ "op": "project.set_quality", "quality": "low" }] }),
        );
        let s4 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s4, "ops": [{ "op": "project.set_quality", "quality": "high" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s4 })); // revision 2
        let e = err(&mut service, "edit.apply", json!({ "sessionId": s3 }));
        assert_eq!(e.code, ErrorCode::StaleRevision);
        assert_eq!(e.details.as_ref().unwrap()["currentRevision"], 2);
        // 过期会话仍可丢弃
        assert_eq!(
            ok(&mut service, "edit.discard", json!({ "sessionId": s3 }))["discarded"],
            true
        );
    }

    #[test]
    fn session_limit_and_empty_apply_errors() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let path = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": path.to_string_lossy() }));
        let project_id = opened["projectId"].as_str().unwrap().to_owned();

        let mut sessions = Vec::new();
        for _ in 0..MAX_OPEN_SESSIONS_PER_PROJECT {
            sessions.push(
                ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
            );
        }
        let e = err(&mut service, "edit.begin", json!({ "projectId": project_id }));
        assert_eq!(e.code, ErrorCode::SessionLimitReached);

        let e = err(&mut service, "edit.apply", json!({ "sessionId": sessions[0] }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        let e = err(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": sessions[0], "ops": [] }),
        );
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        // 失败批次不影响草稿；乱序操作报错带 opIndex
        let e = err(
            &mut service,
            "edit.apply_ops",
            json!({
                "sessionId": sessions[0],
                "ops": [
                    { "op": "project.set_aspect", "aspect": "square" },
                    { "op": "timeline.move", "clipId": "missing", "toIndex": 0 }
                ]
            }),
        );
        assert_eq!(e.code, ErrorCode::ClipNotFound);
        assert_eq!(e.details.as_ref().unwrap()["opIndex"], 1);
        assert_eq!(e.details.as_ref().unwrap()["opName"], "timeline.move");
        let review = ok(&mut service, "edit.review", json!({ "sessionId": sessions[0] }));
        assert_eq!(review["changes"]["hasChanges"], false);
    }

    #[test]
    fn history_undo_redo_with_revision_bumps() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let path = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": path.to_string_lossy() }));
        let project_id = opened["projectId"].as_str().unwrap().to_owned();

        // 空栈 undo 报错
        let e = err(&mut service, "history.undo", json!({ "projectId": project_id }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);

        let s1 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s1, "ops": [{ "op": "project.set_aspect", "aspect": "vertical" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s1 }));

        let s2 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s2, "ops": [{ "op": "project.set_quality", "quality": "high" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s2 }));

        let st = ok(&mut service, "history.status", json!({ "projectId": project_id }));
        assert_eq!(st["revision"], 2);
        assert_eq!(st["history"]["undoDepth"], 2);
        assert_eq!(st["history"]["redoDepth"], 0);

        // undo → 回到只有竖屏，revision 增到 3
        let undone = ok(&mut service, "history.undo", json!({ "projectId": project_id }));
        assert_eq!(undone["revision"], 3);
        assert_eq!(undone["undone"], "已更新导出质量预设");
        assert_eq!(undone["project"]["settings"]["aspect"], "vertical");
        assert_eq!(undone["project"]["settings"]["quality"], "medium");
        assert_eq!(undone["history"]["canRedo"], true);
        assert_eq!(undone["history"]["redoDepth"], 1);

        // redo → 恢复 high，revision 增到 4
        let redone = ok(&mut service, "history.redo", json!({ "projectId": project_id }));
        assert_eq!(redone["revision"], 4);
        assert_eq!(redone["redone"], "已更新导出质量预设");
        assert_eq!(redone["project"]["settings"]["quality"], "high");
        assert_eq!(redone["history"]["canRedo"], false);

        // 再撤销后再做新编辑 → redo 分支被截断
        ok(&mut service, "history.undo", json!({ "projectId": project_id }));
        let s3 = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s3, "ops": [{ "op": "project.set_aspect", "aspect": "square" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s3 }));
        let st = ok(&mut service, "history.status", json!({ "projectId": project_id }));
        assert_eq!(st["history"]["canRedo"], false);
        assert_eq!(st["history"]["undoDepth"], 2);
        let e = err(&mut service, "history.redo", json!({ "projectId": project_id }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn autosave_and_recover_flow_uses_v3_directory() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let data_dir = dir.path().join("appdata");
        let mut service = AppService::with_deps(
            Arc::new(clipscribe_domain::ids::StdIdGen::new()),
            Box::new(move || clock.now()),
            Some(data_dir.clone()),
        );
        let fixture = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": fixture.to_string_lossy() }));
        let project_id = opened["projectId"].as_str().unwrap().to_owned();
        let s = ok(&mut service, "edit.begin", json!({ "projectId": project_id }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": s, "ops": [{ "op": "project.set_aspect", "aspect": "vertical" }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": s }));

        let auto = ok(&mut service, "project.autosave", json!({ "projectId": project_id }));
        let auto_path = PathBuf::from(auto["path"].as_str().unwrap());
        assert!(auto_path.starts_with(data_dir.join("v3").join("autosave")));
        assert!(auto_path.exists());

        // 新进程/新 AppService 从自动保存恢复
        let mut fresh = AppService::new();
        fresh.set_data_dir(Some(data_dir.clone()));
        let recovered = ok(&mut fresh, "project.recover", json!({ "projectId": project_id }));
        assert_eq!(recovered["recovered"], true);
        assert_eq!(recovered["dirty"], true);
        assert_eq!(recovered["project"]["settings"]["aspect"], "vertical");
        assert_eq!(recovered["path"], Value::Null);

        // 没有自动保存的工程恢复 → ProjectNotFound
        let e = err(&mut fresh, "project.recover", json!({ "projectId": "prj_missing" }));
        assert_eq!(e.code, ErrorCode::ProjectNotFound);

        // 未配置 dataDir 时 autosave 直接报 PathNotAllowed（即使服务里没有打开工程）
        let mut no_dir = AppService::new();
        let e = err(&mut no_dir, "project.autosave", json!({ "projectId": project_id }));
        assert_eq!(e.code, ErrorCode::PathNotAllowed);
    }

    #[test]
    fn save_requires_path_and_rejects_unknown_project() {
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let created = ok(&mut service, "project.create", json!({ "name": "新项目" }));
        let pid = created["projectId"].as_str().unwrap().to_owned();
        assert_eq!(created["project"]["name"], "新项目");
        assert_eq!(created["dirty"], false);
        assert_eq!(created["path"], Value::Null);
        assert_eq!(
            created["project"]["warnings"][0]["code"],
            "W_EMPTY_SEQUENCE"
        );
        let e = err(&mut service, "project.save", json!({ "projectId": pid }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        let e = err(&mut service, "project.view", json!({ "projectId": "prj_unknown" }));
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        let e = err(&mut service, "project.save_as", json!({ "projectId": pid, "path": "  " }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn wrong_payload_shapes_return_invalid_argument() {
        let mut service = AppService::new();
        let e = err(&mut service, "project.create", json!({ "name": 123 }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        let e = err(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": "es_x", "ops": [{ "op": "no.such_op" }] }),
        );
        assert_eq!(e.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn origin_does_not_change_behavior_yet_and_ops_examples_are_covered() {
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let created = ok(&mut service, "project.create", json!({}));
        let pid = created["projectId"].as_str().unwrap().to_owned();
        let response = service.execute_with_origin(
            GatewayRequest::new("project.view", json!({ "projectId": pid })),
            Origin::ExternalMcp,
        );
        assert!(response.ok);

        // 确认核心 EditOp 均可从 JSON 解析（含 TickRange、字幕替换）
        let ops: Vec<EditOp> = serde_json::from_value(json!([
            { "op": "timeline.split", "clipId": "c", "atTimelineTick": 1 },
            { "op": "timeline.remove_clips", "clipIds": ["c"], "ripple": "shift_following" },
            { "op": "timeline.move", "clipId": "c", "toIndex": 0 },
            { "op": "timeline.remove_source_ranges", "sourceId": "s", "ranges": [{ "startTick": 0, "endTick": 10 }] },
            { "op": "timeline.set_export_range", "inTick": 0, "outTick": 10 },
            { "op": "clip.set_speed", "clipId": "c", "speed": 1.5 },
            { "op": "clip.set_volume", "clipId": "c", "volume": 0.8 },
            { "op": "sequence.set_fades", "fadeInTick": 0, "fadeOutTick": 0 },
            { "op": "project.set_blurred_background", "enabled": true },
            { "op": "captions.add", "startTick": 0, "endTick": 10, "text": "hi" },
            { "op": "captions.update", "captionId": "c", "text": "x" },
            { "op": "captions.delete", "captionIds": ["c"] },
            { "op": "captions.replace_all", "cues": [{ "startTick": 0, "endTick": 10, "text": "x" }], "source": "asr" },
            { "op": "captions.set_style", "style": { "fontSize": 64 } }
        ]))
        .unwrap();
        assert_eq!(ops.len(), 14);
        assert!(matches!(ops[3], EditOp::TimelineRemoveSourceRanges { .. }));
        let _ = (Aspect::Origin, TickRange::new(0, 1));
        let _: Result<()> = Ok(());
    }

    fn bundled_ffmpeg() -> Option<PathBuf> {
        if let Some(explicit) = std::env::var_os("CLIPSCRIBE_TEST_FFMPEG") {
            let path = PathBuf::from(explicit);
            assert!(path.is_file(), "CLIPSCRIBE_TEST_FFMPEG does not identify a file");
            return Some(path);
        }
        let candidate = if cfg!(windows) {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/ffmpeg/ffmpeg.exe")
        } else {
            PathBuf::from("/usr/bin/ffmpeg")
        };
        if candidate.is_file() {
            Some(candidate)
        } else if cfg!(windows) {
            panic!("Missing bundled FFmpeg at {}", candidate.display());
        } else {
            eprintln!("Skipping FFmpeg export gateway test on non-Windows: {}", candidate.display());
            None
        }
    }

    #[test]
    fn export_render_gateway_end_to_end_and_error_paths() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        use clipscribe_domain::ids::{CaptionId, ClipId, ProjectId as Pid, SourceId};
        use clipscribe_domain::project::{
            Caption, CaptionSource, Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia,
        };
        use clipscribe_domain::time::from_secs_f64;

        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("input.mp4");
        assert!(std::process::Command::new(&ff)
            .args([
                "-v", "error",
                "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=25:duration=2",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            ])
            .arg(&src)
            .status()
            .unwrap()
            .success());

        let sec = |n: f64| from_secs_f64(n).unwrap();
        let mut project = ProjectV2::empty(
            Pid::new("prj_export_01"),
            "网关导出测试",
            "2026-12-23T00:00:00Z",
        );
        project.sources.push(Source {
            id: SourceId::new("src_1"),
            path: src.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(2.0))),
            legacy_detail: None,
        });
        let mk_clip = |id: &str| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(1.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("g1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        project.tracks[0].clips = vec![mk_clip("v1")];
        project.tracks[1].clips = vec![mk_clip("a1")];
        project.captions.push(Caption {
            id: CaptionId::new("c1"),
            start_tick: sec(0.1),
            end_tick: sec(0.5),
            text: "网关导出".into(),
            source: CaptionSource::Manual,
            sentence_id: None,
        });
        project.settings = ProjectSettings::default();
        let proj_path = tmp.path().join("export.clipscribe.json");
        clipscribe_storage::save_project_atomic(&proj_path, &project).unwrap();

        let mut service = AppService::new();
        service.set_ffmpeg_path(Some(ff.clone()));
        let opened = ok(
            &mut service,
            "project.open",
            json!({ "path": proj_path.to_string_lossy() }),
        );
        let pid = opened["projectId"].as_str().unwrap().to_owned();
        let out = tmp.path().join("gateway-out.mp4");
        let rendered = ok(
            &mut service,
            "export.render",
            json!({
                "projectId": pid,
                "destinationPath": out.to_string_lossy(),
                "format": "mp4"
            }),
        );
        assert_eq!(rendered["format"], "mp4");
        assert_eq!(rendered["width"], 160);
        assert_eq!(rendered["height"], 90);
        assert_eq!(rendered["hasAudio"], true);
        assert_eq!(rendered["projectId"], pid);
        assert!(rendered["bytes"].as_u64().unwrap() > 500);
        assert!(out.is_file());
        let info = clipscribe_engine::core::native::probe(&ff, &out).unwrap();
        assert_eq!((info.width, info.height), (160, 90));
        assert!((info.duration - 1.0).abs() < 0.1, "duration={}", info.duration);
        // 导出不修改工程 revision 与历史
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        assert_eq!(view["revision"], 0);
        assert_eq!(view["dirty"], false);

        // 未知格式 / 空路径 / 未知工程
        let e = err(
            &mut service,
            "export.render",
            json!({ "projectId": pid, "destinationPath": out.to_string_lossy(), "format": "mov" }),
        );
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        let e = err(
            &mut service,
            "export.render",
            json!({ "projectId": pid, "destinationPath": "  " }),
        );
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        let e = err(
            &mut service,
            "export.render",
            json!({ "projectId": "prj_missing", "destinationPath": out.to_string_lossy() }),
        );
        assert_eq!(e.code, ErrorCode::ProjectNotFound);

        // 未配置 FFmpeg 时给出结构化错误
        let mut no_ff = AppService::new();
        ok(
            &mut no_ff,
            "project.open",
            json!({ "path": proj_path.to_string_lossy() }),
        );
        let e = err(
            &mut no_ff,
            "export.render",
            json!({ "projectId": pid, "destinationPath": tmp.path().join("x.mp4").to_string_lossy() }),
        );
        assert_eq!(e.code, ErrorCode::Ffmpeg);
    }

    #[test]
    fn preview_plan_prepare_gateway_flow_and_fallbacks() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        use clipscribe_domain::ids::{ClipId, ProjectId as Pid, SourceId, TrackId};
        use clipscribe_domain::project::{
            Clip, ClipOverlay, OverlayFit, ProjectSettings, Source, SourceFingerprint, SourceMedia,
        };
        use clipscribe_domain::time::from_secs_f64;

        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path().join("appdata");
        std::fs::create_dir_all(&data_dir).unwrap();
        let src = tmp.path().join("preview-input.mp4");
        make_sample_mp4(&ff, &src, 6, "320x180");
        let sec = |n: f64| from_secs_f64(n).unwrap();

        let mut project = ProjectV2::empty(Pid::new("prj_preview"), "预览网关测试", "2026-12-24T00:00:00Z");
        project.sources.push(Source {
            id: SourceId::new("src_1"),
            path: src.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia {
                duration_tick: sec(6.0),
                width: Some(320),
                height: Some(180),
                fps: Some(25.0),
                has_audio: Some(true),
                video_codec: Some("h264".into()),
                audio_codec: Some("aac".into()),
                bitrate: None,
            }),
            legacy_detail: None,
        });
        project.tracks[0].clips.push(Clip {
            id: ClipId::new("v1"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(6.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        project.tracks[1].clips.push(Clip {
            id: ClipId::new("a1"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(6.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        project.tracks.push(Track {
            id: TrackId::new("v2"),
            kind: TrackKind::Video,
            name: "画中画".into(),
            clips: vec![Clip {
                id: ClipId::new("b1"),
                source_id: SourceId::new("src_1"),
                source_in_tick: sec(1.0),
                source_out_tick: sec(5.0),
                timeline_start_tick: sec(1.0),
                speed: 1.0,
                volume: 1.0,
                link_group: None,
                enabled: true,
                audio_fade_in_tick: 0,
                audio_fade_out_tick: 0,
                overlay: Some(ClipOverlay {
                    x: 0.6,
                    y: 0.05,
                    width: 0.35,
                    height: 0.3,
                    opacity: 1.0,
                    fit: OverlayFit::Cover,
                }),
            }],
        });
        project.settings = ProjectSettings::default();
        let proj_path = tmp.path().join("preview.clipscribe.json");
        clipscribe_storage::save_project_atomic(&proj_path, &project).unwrap();

        let mut service = AppService::new();
        service.set_data_dir(Some(data_dir.clone()));
        service.set_ffmpeg_path(Some(ff.clone()));
        let opened = ok(&mut service, "project.open", json!({ "path": proj_path.to_string_lossy() }));
        let pid = opened["projectId"].as_str().unwrap().to_owned();

        let plan = ok(&mut service, "preview.plan", json!({ "projectId": pid, "tick": sec(1.5) }));
        assert_eq!(plan["chunkStartTick"], sec(0.0));
        assert_eq!(plan["chunkEndTick"], sec(4.0));
        assert_eq!(plan["hasMultitrack"], true);
        assert_eq!(plan["videoLayers"].as_array().unwrap().len(), 2);
        assert_eq!(plan["videoLayers"][1]["label"], "画中画");
        assert!(plan["cacheKey"].as_str().unwrap().len() >= 16);

        let first = ok(&mut service, "preview.prepare", json!({ "projectId": pid, "tick": sec(1.5) }));
        assert_eq!(first["mode"], "proxy");
        assert_eq!(first["fromCache"], false);
        let first_path = PathBuf::from(first["path"].as_str().unwrap());
        assert!(first_path.is_file());
        assert!(first_path.starts_with(data_dir.join("preview-cache")));
        let info = clipscribe_engine::core::native::probe(&ff, &first_path).unwrap();
        assert!((info.duration - 4.0).abs() < 0.35, "duration={}", info.duration);

        let second = ok(&mut service, "preview.prepare", json!({ "projectId": pid, "tick": sec(1.5) }));
        assert_eq!(second["mode"], "proxy");
        assert_eq!(second["fromCache"], true);
        assert_eq!(second["path"], first["path"]);

        // 编辑提交后 revision 改变 → 缓存失效并清理旧 revision 的代理
        let begin = ok(&mut service, "edit.begin", json!({ "projectId": pid }));
        let session_id = begin["sessionId"].as_str().unwrap();
        ok(&mut service, "edit.apply_ops", json!({
            "sessionId": session_id,
            "ops": [{ "op": "captions.add", "startTick": sec(0.2), "endTick": sec(0.8), "text": "预览字幕" }]
        }));
        ok(&mut service, "edit.review", json!({ "sessionId": session_id }));
        ok(&mut service, "edit.apply", json!({ "sessionId": session_id }));
        let after_edit = ok(&mut service, "preview.prepare", json!({ "projectId": pid, "tick": sec(1.5) }));
        assert_eq!(after_edit["mode"], "proxy");
        assert_eq!(after_edit["fromCache"], false);
        assert_ne!(after_edit["path"], first["path"]);
        assert!(!first_path.exists(), "old revision preview proxy should be cleaned");

        // 空时间线降级为 fallback，不报错
        let created = ok(&mut service, "project.create", json!({ "name": "空工程" }));
        let empty_id = created["projectId"].as_str().unwrap().to_owned();
        let empty = ok(&mut service, "preview.prepare", json!({ "projectId": empty_id }));
        assert_eq!(empty["mode"], "fallback");
        assert_eq!(empty["path"], Value::Null);

        // 未配置 FFmpeg 降级为 fallback
        let mut no_ff = AppService::new();
        no_ff.set_data_dir(Some(data_dir.clone()));
        ok(&mut no_ff, "project.open", json!({ "path": proj_path.to_string_lossy() }));
        let fallback = ok(&mut no_ff, "preview.prepare", json!({ "projectId": pid, "tick": sec(1.5) }));
        assert_eq!(fallback["mode"], "fallback");
        assert!(fallback["reason"].as_str().unwrap().contains("FFmpeg"));

        // 未知工程直接报 ProjectNotFound
        let e = err(&mut service, "preview.plan", json!({ "projectId": "prj_missing" }));
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
    }

    #[test]
    fn qa_filmstrip_capture_and_render_check_gateway_flow() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        use clipscribe_domain::ids::{ClipId, ProjectId as Pid, SourceId};
        use clipscribe_domain::project::{
            Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia,
        };
        use clipscribe_domain::time::from_secs_f64;

        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path().join("appdata");
        std::fs::create_dir_all(&data_dir).unwrap();
        let src = tmp.path().join("qa-input.mp4");
        make_sample_mp4(&ff, &src, 4, "320x180");
        let sec = |n: f64| from_secs_f64(n).unwrap();
        let mk_clip = |id: &str| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new("src_qa"),
            source_in_tick: 0,
            source_out_tick: sec(4.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg_qa".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        let mut project = ProjectV2::empty(
            Pid::new("prj_qa_gateway"),
            "审片网关测试",
            "2026-12-24T00:00:00Z",
        );
        project.sources.push(Source {
            id: SourceId::new("src_qa"),
            path: src.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(4.0))),
            legacy_detail: None,
        });
        project.tracks[0].clips.push(mk_clip("v1"));
        project.tracks[1].clips.push(mk_clip("a1"));
        project.settings = ProjectSettings::default();
        let proj_path = tmp.path().join("qa.clipscribe.json");
        clipscribe_storage::save_project_atomic(&proj_path, &project).unwrap();

        let mut service = AppService::new();
        service.set_data_dir(Some(data_dir.clone()));
        service.set_ffmpeg_path(Some(ff.clone()));
        let opened = ok(&mut service, "project.open", json!({ "path": proj_path.to_string_lossy() }));
        let pid = opened["projectId"].as_str().unwrap().to_owned();

        // 静态审片：干净工程应通过
        let static_report = ok(&mut service, "render.check", json!({ "projectId": pid }));
        assert_eq!(static_report["passed"], true);
        assert_eq!(static_report["issues"].as_array().unwrap().len(), 0);
        assert_eq!(static_report["projectId"], pid);

        // contact sheet
        let strip = ok(
            &mut service,
            "media.filmstrip",
            json!({ "projectId": pid, "sourceId": "src_qa", "count": 6 }),
        );
        let frames = strip["frames"].as_array().unwrap();
        assert_eq!(frames.len(), 6);
        assert!(frames.iter().all(|f| Path::new(f["path"].as_str().unwrap()).is_file()));
        let sheet = PathBuf::from(strip["sheetPath"].as_str().unwrap());
        assert!(sheet.is_file());
        assert!(sheet.starts_with(data_dir.join("qa-cache").join("filmstrip")));

        // render.capture：工程时间线抽帧 + 成片路径抽帧
        let capture = ok(
            &mut service,
            "render.capture",
            json!({ "projectId": pid, "ticks": [sec(1.0), sec(2.5)] }),
        );
        let captured = capture["frames"].as_array().unwrap();
        assert_eq!(captured.len(), 2);
        assert!(captured.iter().all(|f| Path::new(f["path"].as_str().unwrap()).is_file()));
        assert!(Path::new(captured[0]["path"].as_str().unwrap()).starts_with(data_dir.join("qa-cache").join("captures")));
        let capture_file = ok(
            &mut service,
            "render.capture",
            json!({ "projectId": pid, "path": src.to_string_lossy(), "tick": sec(3.0) }),
        );
        assert_eq!(capture_file["frames"].as_array().unwrap().len(), 1);

        // 成片审片：读取成片并输出结构化报告
        let report = ok(
            &mut service,
            "render.check",
            json!({ "projectId": pid, "mediaPath": src.to_string_lossy() }),
        );
        assert_eq!(report["mediaPath"], src.to_string_lossy().as_ref());
        assert!((report["durationSeconds"].as_f64().unwrap() - 4.0).abs() < 0.35);
        let kinds: Vec<String> = report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|i| i["kind"].as_str().map(str::to_owned))
            .collect();
        assert!(!kinds.iter().any(|k| k == "black_frame" || k == "audio_clipping"), "kinds={kinds:?}");

        // 缺失成片路径在产品报告里返回 duration_mismatch 错误，而不是崩溃
        let missing = ok(
            &mut service,
            "render.check",
            json!({ "projectId": pid, "mediaPath": tmp.path().join("missing.mp4").to_string_lossy() }),
        );
        assert_eq!(missing["passed"], false);
        assert!(missing["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["kind"] == "duration_mismatch" && i["severity"] == "error"));

        // 成片审片需要 FFmpeg；未配置时返回结构化错误
        let mut no_ff = AppService::new();
        no_ff.set_data_dir(Some(data_dir.clone()));
        ok(&mut no_ff, "project.open", json!({ "path": proj_path.to_string_lossy() }));
        let e = err(
            &mut no_ff,
            "render.check",
            json!({ "projectId": pid, "mediaPath": src.to_string_lossy() }),
        );
        assert_eq!(e.code, ErrorCode::Ffmpeg);
        // 只做静态检查不需要 FFmpeg
        let static_only = ok(&mut no_ff, "render.check", json!({ "projectId": pid }));
        assert_eq!(static_only["passed"], true);

        // 未知工程
        let e = err(&mut service, "render.capture", json!({ "projectId": "prj_missing" }));
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
        let e = err(&mut service, "render.check", json!({ "projectId": "prj_missing" }));
        assert_eq!(e.code, ErrorCode::ProjectNotFound);
    }

    fn make_sample_mp4(ff: &Path, path: &Path, seconds: u32, size: &str) {
        assert!(
            std::process::Command::new(ff)
                .args([
                    "-v", "error",
                    "-f", "lavfi", "-i", &format!("testsrc2=size={size}:rate=25:duration={seconds}"),
                    "-f", "lavfi", "-i", &format!("sine=frequency=440:duration={seconds}"),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                ])
                .arg(path)
                .status()
                .unwrap()
                .success(),
            "failed to generate sample mp4 at {}",
            path.display()
        );
    }

    #[test]
    fn settings_recent_close_and_summary_flow() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let data_dir = dir.path().join("appdata");
        let mut service = AppService::with_deps(
            Arc::new(clipscribe_domain::ids::StdIdGen::new()),
            Box::new(move || clock.now()),
            Some(data_dir.clone()),
        );
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let credential_target = format!(
            "ClipScribe/test-settings-flow-{}-{unique}",
            std::process::id()
        );
        service.set_credential_target_for_test(credential_target.clone());
        let _ = clipscribe_storage::credential::delete_secret(&data_dir, &credential_target);

        // 未配置数据目录：设置报 PathNotAllowed；最近项目返回空列表
        let mut no_dir = AppService::new();
        assert_eq!(
            err(&mut no_dir, "settings.get", json!({})).code,
            ErrorCode::PathNotAllowed
        );
        let empty_recent = ok(&mut no_dir, "project.recent", json!({}));
        assert_eq!(empty_recent["projects"], json!([]));

        let defaults = ok(&mut service, "settings.get", json!({}));
        assert_eq!(defaults["asrEngine"], "cpp");
        assert_eq!(defaults["outputDir"], "");
        assert_eq!(defaults["ai"]["apiKey"], "");
        assert_eq!(defaults["hasApiKey"], false);

        let updated = ok(
            &mut service,
            "settings.update",
            json!({ "patch": {
                "outputDir": "D:/exports",
                "modelPath": "D:/models/ggml-small.bin",
                "ai": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "qwen2.5", "apiKey": "••••••••" }
            } }),
        );
        assert_eq!(updated["outputDir"], "D:/exports");
        assert_eq!(updated["folder"], "D:/exports");
        assert_eq!(updated["modelPath"], "D:/models/ggml-small.bin");
        assert_eq!(updated["model"], "D:/models/ggml-small.bin");
        assert_eq!(updated["ai"]["model"], "qwen2.5");
        assert_eq!(updated["ai"]["apiKey"], "");
        assert_eq!(updated["hasApiKey"], false);
        assert!(data_dir.join("settings.json").is_file());

        // 明文密钥只进入系统凭据库：设置文件不落明文，视图只返回“已配置”
        let with_key = ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "ai": { "apiKey": "sk-plaintext" } } }),
        );
        assert_eq!(with_key["hasApiKey"], true);
        assert_eq!(with_key["ai"]["apiKey"], "••••••••");
        let raw_settings = std::fs::read_to_string(data_dir.join("settings.json")).unwrap();
        assert!(!raw_settings.contains("sk-plaintext"));
        assert_eq!(service.current_ai_secret().unwrap(), "sk-plaintext");
        ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "ai": { "apiKey": "" } } }),
        );
        let persisted = ok(&mut service, "settings.get", json!({}));
        assert_eq!(persisted["hasApiKey"], false);
        assert_eq!(persisted["ai"]["model"], "qwen2.5");
        assert_eq!(persisted["outputDir"], "D:/exports");
        let _ = clipscribe_storage::credential::delete_secret(&data_dir, &credential_target);

        // 打开 v1 文件自动迁移并写入最近项目
        let fixture = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": fixture.to_string_lossy() }));
        let pid = opened["projectId"].as_str().unwrap().to_owned();
        let recent = ok(&mut service, "project.recent", json!({}));
        assert_eq!(recent["projects"].as_array().unwrap().len(), 1);
        assert_eq!(recent["projects"][0]["path"], fixture.to_string_lossy().as_ref());
        assert_eq!(recent["projects"][0]["name"], "测试项目");
        assert!(recent["projects"][0]["savedAt"].as_str().unwrap().starts_with("2026-12-23"));

        let summary = ok(&mut service, "project.summary", json!({ "projectId": pid }));
        assert_eq!(summary["name"], "测试项目");
        assert_eq!(summary["sourceCount"], 1);
        assert_eq!(summary["clipCount"], 4); // v1 两段 → v2 视频/音频各 2
        assert_eq!(summary["captionCount"], 2);
        assert_eq!(summary["timelineDurationSeconds"], 8.0);
        assert!(summary["text"].as_str().unwrap().contains("测试项目"));
        assert!(summary["text"].as_str().unwrap().contains("2 条字幕"));

        // 另存为后最近列表去重置顶
        let saved_path = dir.path().join("saved-summary.clipscribe.json");
        ok(
            &mut service,
            "project.save_as",
            json!({ "projectId": pid, "path": saved_path.to_string_lossy() }),
        );
        let recent = ok(&mut service, "project.recent", json!({}));
        assert_eq!(recent["projects"].as_array().unwrap().len(), 2);
        assert_eq!(recent["projects"][0]["path"], saved_path.to_string_lossy().as_ref());

        // 关闭后工程从注册表移除
        let closed = ok(&mut service, "project.close", json!({ "projectId": pid }));
        assert_eq!(closed["closed"], true);
        assert_eq!(closed["wasDirty"], false);
        assert_eq!(
            err(&mut service, "project.view", json!({ "projectId": pid })).code,
            ErrorCode::ProjectNotFound
        );
        assert_eq!(
            err(&mut service, "project.close", json!({ "projectId": pid })).code,
            ErrorCode::ProjectNotFound
        );
    }

    #[test]
    fn captions_import_is_undoable_and_exports_all_formats_with_scope() {
        let dir = tempfile::tempdir().unwrap();
        let clock = leak_clock();
        let mut service = service_with_clock(clock);
        let fixture = make_v1_fixture(dir.path());
        let opened = ok(&mut service, "project.open", json!({ "path": fixture.to_string_lossy() }));
        let pid = opened["projectId"].as_str().unwrap().to_owned();

        let srt_text = "1\n00:00:00,500 --> 00:00:01,500\n  新第一句  \n\n2\n00:00:02,000 --> 00:00:03,000\n第二句\n";
        let imported = ok(
            &mut service,
            "captions.import_srt",
            json!({ "projectId": pid, "text": srt_text }),
        );
        assert_eq!(imported["imported"], 2);
        assert_eq!(imported["revision"], 1);
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        assert_eq!(view["project"]["captions"].as_array().unwrap().len(), 2);
        assert_eq!(view["project"]["captions"][0]["text"], "新第一句");
        assert_eq!(view["project"]["captions"][0]["source"], "imported");

        // 导入是一次可撤销提交
        let undone = ok(&mut service, "history.undo", json!({ "projectId": pid }));
        assert_eq!(undone["project"]["captions"][0]["text"], "第一句");
        let redone = ok(&mut service, "history.redo", json!({ "projectId": pid }));
        assert_eq!(redone["project"]["captions"][0]["text"], "新第一句");

        // 从 SRT 文件导入（覆盖文本导入）
        let srt_file = dir.path().join("import.srt");
        std::fs::write(&srt_file, "1\n00:00:04,000 --> 00:00:05,000\n文件一句\n").unwrap();
        let imported_file = ok(
            &mut service,
            "captions.import_srt",
            json!({ "projectId": pid, "path": srt_file.to_string_lossy() }),
        );
        assert_eq!(imported_file["imported"], 1);
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        assert_eq!(view["project"]["captions"].as_array().unwrap().len(), 1);
        assert_eq!(view["project"]["captions"][0]["text"], "文件一句");
        // 恢复成两条以便后续导出断言
        ok(
            &mut service,
            "captions.import_srt",
            json!({ "projectId": pid, "text": srt_text }),
        );

        // txt 全文
        let txt = ok(&mut service, "captions.export", json!({ "projectId": pid, "format": "txt" }));
        assert_eq!(txt["content"], "新第一句第二句");
        assert_eq!(txt["cueCount"], 2);
        assert_eq!(txt["format"], "txt");
        assert_eq!(txt["path"], Value::Null);

        // srt 写入文件
        let srt_out = dir.path().join("out.srt");
        let srt = ok(
            &mut service,
            "captions.export",
            json!({ "projectId": pid, "format": "srt", "path": srt_out.to_string_lossy() }),
        );
        assert_eq!(srt["path"], srt_out.to_string_lossy().as_ref());
        assert!(srt["content"].as_str().unwrap().starts_with("1\n00:00:00,500 --> 00:00:01,500\n新第一句\n\n2\n00:00:02,000 --> 00:00:03,000\n第二句"));
        assert_eq!(std::fs::read_to_string(&srt_out).unwrap(), srt["content"].as_str().unwrap());
        assert_eq!(srt["bytes"].as_u64().unwrap() as usize, srt_out.metadata().unwrap().len() as usize);

        // 人类可读 Markdown 与 AI Markdown
        let md = ok(&mut service, "captions.export", json!({ "projectId": pid, "format": "md" }));
        let md_text = md["content"].as_str().unwrap();
        assert!(md_text.starts_with("# 转写记录\n\n- 文件：D:/media/does-not-exist.mp4\n- 时长：00:08\n\n## 转写内容\n\n新第一句\n\n第二句"), "md={md_text}");
        let ai = ok(&mut service, "captions.export", json!({ "projectId": pid, "format": "aiMarkdown", "scope": "all" }));
        let ai_text = ai["content"].as_str().unwrap();
        assert!(ai_text.starts_with("# Audio Transcript\n\n## Metadata\n- Source: D:/media/does-not-exist.mp4\n- Duration: 00:00:08\n- Generated by: ClipScribe\n\n## Transcript\n\n### [00:00:00]\n新第一句\n\n### [00:00:02]\n第二句"), "ai={ai_text}");

        // 设置导出范围 1.0s–2.5s 后按 export 范围裁切字幕
        let sec = |n: f64| from_secs_f64(n).unwrap();
        let sid = ok(&mut service, "edit.begin", json!({ "projectId": pid }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": sid, "ops": [{
                "op": "timeline.set_export_range",
                "inTick": sec(1.0),
                "outTick": sec(2.5)
            }] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": sid }));
        let scoped = ok(
            &mut service,
            "captions.export",
            json!({ "projectId": pid, "format": "srt", "scope": "export" }),
        );
        assert_eq!(scoped["scope"], "export");
        assert_eq!(scoped["cueCount"], 2);
        let scoped_text = scoped["content"].as_str().unwrap();
        assert!(scoped_text.contains("00:00:00,000 --> 00:00:00,500\n新第一句"), "scoped={scoped_text}");
        assert!(scoped_text.contains("00:00:01,000 --> 00:00:01,500\n第二句"), "scoped={scoped_text}");

        // 错误路径
        assert_eq!(
            err(&mut service, "captions.export", json!({ "projectId": pid, "format": "docx" })).code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(
            err(&mut service, "captions.export", json!({ "projectId": pid, "format": "srt", "path": " " })).code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(
            err(&mut service, "captions.export", json!({ "projectId": pid, "scope": "bogus" })).code,
            ErrorCode::InvalidArgument
        );
        let invalid_srt = err(
            &mut service,
            "captions.import_srt",
            json!({ "projectId": pid, "text": "这不是字幕" }),
        );
        assert_eq!(invalid_srt.code, ErrorCode::InvalidArgument);
        assert_eq!(
            err(&mut service, "captions.import_srt", json!({ "projectId": pid })).code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(
            err(&mut service, "captions.import_srt", json!({ "projectId": "prj_missing", "text": srt_text })).code,
            ErrorCode::ProjectNotFound
        );
    }

    #[test]
    fn media_probe_and_waveform_use_bundled_ffmpeg() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("probe-source.mp4");
        make_sample_mp4(&ff, &src, 1, "160x90");

        let mut service = AppService::new();
        service.set_ffmpeg_path(Some(ff.clone()));

        let probed = ok(&mut service, "media.probe", json!({ "path": src.to_string_lossy() }));
        assert_eq!(probed["width"], 160);
        assert_eq!(probed["height"], 90);
        assert_eq!(probed["hasAudio"], true);
        assert_eq!(probed["videoCodec"], "h264");
        assert!(!probed["audioCodec"].as_str().unwrap().is_empty());
        assert!((probed["duration"].as_f64().unwrap() - 1.0).abs() < 0.15);
        assert_eq!(probed["path"], src.to_string_lossy().as_ref());

        let wave = ok(
            &mut service,
            "media.waveform",
            json!({ "path": src.to_string_lossy(), "buckets": 64 }),
        );
        let peaks = wave["peaks"].as_array().unwrap();
        assert_eq!(peaks.len(), 64);
        assert_eq!(wave["buckets"], 64);
        assert!((wave["duration"].as_f64().unwrap() - 1.0).abs() < 0.15);
        assert!(peaks.iter().filter_map(Value::as_f64).any(|p| p > 0.0));
        assert!(peaks.iter().filter_map(Value::as_f64).all(|p| (0.0..=1.0).contains(&p)));

        // 文件不存在 → Io；缺参数 → InvalidArgument；未配置 FFmpeg → Ffmpeg；坏文件 → UnsupportedMedia
        let missing = tmp.path().join("missing.mp4");
        assert_eq!(
            err(&mut service, "media.probe", json!({ "path": missing.to_string_lossy() })).code,
            ErrorCode::Io
        );
        assert_eq!(
            err(&mut service, "media.probe", json!({})).code,
            ErrorCode::InvalidArgument
        );
        let bad = tmp.path().join("bad.mp4");
        std::fs::write(&bad, b"not a video").unwrap();
        assert_eq!(
            err(&mut service, "media.probe", json!({ "path": bad.to_string_lossy() })).code,
            ErrorCode::UnsupportedMedia
        );
        let mut no_ff = AppService::new();
        assert_eq!(
            err(&mut no_ff, "media.probe", json!({ "path": src.to_string_lossy() })).code,
            ErrorCode::Ffmpeg
        );
    }

    #[derive(Default)]
    struct TestSink {
        tasks: std::sync::Mutex<Vec<crate::tasks::TaskInfo>>,
        projects: std::sync::Mutex<Vec<(String, u64, String)>>,
    }

    impl crate::events::EventSink for TestSink {
        fn task_updated(&self, task: &crate::tasks::TaskInfo) {
            self.tasks.lock().unwrap().push(task.clone());
        }
        fn project_changed(&self, project_id: &ProjectId, revision: u64, reason: &str) {
            self.projects
                .lock()
                .unwrap()
                .push((project_id.to_string(), revision, reason.to_owned()));
        }
    }

    #[test]
    fn export_submit_runs_in_background_reports_progress_and_supports_cancel() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        use clipscribe_domain::ids::{ClipId, ProjectId as Pid, SourceId};
        use clipscribe_domain::project::{
            Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia,
        };

        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("task-source.mp4");
        make_sample_mp4(&ff, &src, 2, "320x180");
        let sec = |n: f64| from_secs_f64(n).unwrap();

        let mut project = ProjectV2::empty(Pid::new("prj_task_01"), "任务导出测试", "2026-12-23T00:00:00Z");
        project.sources.push(Source {
            id: SourceId::new("src_1"),
            path: src.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(2.0))),
            legacy_detail: None,
        });
        let mk_clip = |id: &str| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(1.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("g1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        project.tracks[0].clips = vec![mk_clip("v1")];
        project.tracks[1].clips = vec![mk_clip("a1")];
        project.settings = ProjectSettings::default();
        let project_path = tmp.path().join("task.clipscribe.json");
        clipscribe_storage::save_project_atomic(&project_path, &project).unwrap();

        let sink = Arc::new(TestSink::default());
        let mut service = AppService::new();
        service.set_ffmpeg_path(Some(ff.clone()));
        service.set_event_sink(Some(sink.clone()));
        let opened = ok(&mut service, "project.open", json!({ "path": project_path.to_string_lossy() }));
        let pid = opened["projectId"].as_str().unwrap().to_owned();

        // 后台导出成功
        let out = tmp.path().join("async-out.mp4");
        let submitted = ok(
            &mut service,
            "export.submit",
            json!({ "projectId": pid, "destinationPath": out.to_string_lossy(), "format": "mp4" }),
        );
        let task_id = submitted["taskId"].as_str().unwrap().to_owned();
        assert_eq!(submitted["kind"], "export");
        assert_eq!(submitted["format"], "mp4");
        assert_eq!(submitted["projectId"], pid);

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let final_info = loop {
            let info = ok(&mut service, "task.status", json!({ "taskId": task_id }));
            match info["status"].as_str().unwrap() {
                "succeeded" => break info,
                "failed" | "cancelled" => panic!("unexpected task state: {info}"),
                _ => {
                    assert!(std::time::Instant::now() < deadline, "task timed out: {info}");
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
            }
        };
        assert_eq!(final_info["progress"], 100);
        assert_eq!(final_info["stage"], "已完成");
        assert_eq!(final_info["result"]["width"], 320);
        assert_eq!(final_info["result"]["height"], 180);
        assert_eq!(final_info["result"]["hasAudio"], true);
        assert_eq!(final_info["result"]["projectId"], pid);
        assert!(out.is_file());
        let info = clipscribe_engine::core::native::probe(&ff, &out).unwrap();
        assert!((info.duration - 1.0).abs() < 0.1, "duration={}", info.duration);

        let listed = ok(&mut service, "task.list", json!({}));
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(listed["tasks"][0]["id"], task_id.as_str());
        let events = sink.tasks.lock().unwrap();
        assert!(events.iter().any(|e| e.status == crate::tasks::TaskStatus::Queued));
        assert!(events.iter().any(|e| e.status == crate::tasks::TaskStatus::Running));
        assert!(events.last().unwrap().status == crate::tasks::TaskStatus::Succeeded);
        assert!(events.windows(2).all(|w| w[0].progress <= w[1].progress));
        drop(events);
        // 任务不修改工程 revision，但 project.open 已广播事件
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        assert_eq!(view["revision"], 0);
        assert!(sink.projects.lock().unwrap().iter().any(|(id, _, reason)| id == &pid && reason == "opened"));

        // 已完成任务不可取消
        let e = err(&mut service, "task.cancel", json!({ "taskId": task_id }));
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        assert_eq!(
            err(&mut service, "task.status", json!({ "taskId": "task_404" })).code,
            ErrorCode::InvalidArgument
        );

        // 取消运行中的大画布导出：状态立即 Cancelled，工作线程收尾后不覆盖终态，且不产出目标文件
        let big = tmp.path().join("big.mp4");
        ok(
            &mut service,
            "project.save_as",
            json!({ "projectId": pid, "path": tmp.path().join("vertical.clipscribe.json").to_string_lossy() }),
        );
        let sid = ok(&mut service, "edit.begin", json!({ "projectId": pid }))["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({ "sessionId": sid, "ops": [
                { "op": "project.set_aspect", "aspect": "vertical" },
                { "op": "project.set_quality", "quality": "high" }
            ] }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": sid }));
        let submitted = ok(
            &mut service,
            "export.submit",
            json!({ "projectId": pid, "destinationPath": big.to_string_lossy(), "format": "mp4" }),
        );
        let cancel_task = submitted["taskId"].as_str().unwrap().to_owned();
        let cancelled = ok(&mut service, "task.cancel", json!({ "taskId": cancel_task }));
        assert_eq!(cancelled["status"], "cancelled");
        assert_eq!(cancelled["stage"], "已取消");
        // 幂等取消
        assert_eq!(
            ok(&mut service, "task.cancel", json!({ "taskId": cancel_task }))["status"],
            "cancelled"
        );
        std::thread::sleep(std::time::Duration::from_millis(400));
        let after = ok(&mut service, "task.status", json!({ "taskId": cancel_task }));
        assert_eq!(after["status"], "cancelled", "worker must not override cancelled: {after}");
        assert!(!big.exists(), "cancelled export must not leave target output");
        let events = sink.tasks.lock().unwrap();
        assert_eq!(events.last().unwrap().status, crate::tasks::TaskStatus::Cancelled);
    }

    #[test]
    fn project_create_with_source_imports_linked_clips_and_asr_reports_missing_model() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("导入 测试.mp4");
        make_sample_mp4(&ff, &src, 2, "320x180");
        let data_dir = tmp.path().join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let mut service = AppService::with_deps(
            Arc::new(StdIdGen::new()),
            Box::new(|| "2026-12-23T00:00:00Z".to_owned()),
            Some(data_dir.clone()),
        );
        service.set_ffmpeg_path(Some(ff.clone()));
        let cli = tmp.path().join("whisper-cli.exe");
        std::fs::write(&cli, b"placeholder").unwrap();
        service.set_asr_cli_path(Some(cli));

        // 缺少 sourcePath 的旧行为保持不变
        let empty = ok(&mut service, "project.create", json!({ "name": "空项目" }));
        assert_eq!(empty["project"]["name"], "空项目");
        assert_eq!(empty["project"]["sources"].as_array().unwrap().len(), 0);

        let created = ok(
            &mut service,
            "project.create",
            json!({ "sourcePath": src.to_string_lossy() }),
        );
        let pid = created["projectId"].as_str().unwrap().to_owned();
        assert_eq!(created["project"]["name"], "导入 测试");
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        let project = &view["project"];
        assert_eq!(project["sources"].as_array().unwrap().len(), 1);
        assert_eq!(project["tracks"][0]["clips"].as_array().unwrap().len(), 1);
        assert_eq!(project["tracks"][1]["clips"].as_array().unwrap().len(), 1);
        let v_clip = &project["tracks"][0]["clips"][0];
        let a_clip = &project["tracks"][1]["clips"][0];
        assert_eq!(v_clip["linkGroup"], a_clip["linkGroup"]);
        assert_eq!(v_clip["linkGroup"].as_str().unwrap().starts_with("lg_"), true);
        let duration = project["timelineDurationTick"].as_i64().unwrap();
        assert!((1.8..=2.2).contains(&to_secs(duration)), "duration={duration}");

        // 缺少素材路径 / 空路径的错误语义
        assert_eq!(
            err(&mut service, "project.create", json!({ "sourcePath": tmp.path().join("nope.mp4").to_string_lossy() })).code,
            ErrorCode::Io
        );
        assert_eq!(
            err(&mut service, "project.create", json!({ "sourcePath": "   " })).code,
            ErrorCode::InvalidArgument
        );

        // 未配置模型时 asr.start 应该是结构化 Asr 错误，并且任务表里留下失败记录
        let started = err(&mut service, "asr.start", json!({ "projectId": pid }));
        assert_eq!(started.code, ErrorCode::Asr);
        // 模型缺失属于前置检查：直接返回结构化错误，不产生悬空任务
        assert!(started.hint.unwrap_or_default().contains("ggml"));
        let listed = ok(&mut service, "task.list", json!({}));
        assert!(listed["tasks"].as_array().unwrap().iter().all(|t| t["kind"] != "asr"));
        // 空工程转写给出 SourceNotFound
        let empty_pid = empty["projectId"].as_str().unwrap();
        assert_eq!(
            err(&mut service, "asr.start", json!({ "projectId": empty_pid })).code,
            ErrorCode::SourceNotFound
        );
    }

    #[test]
    fn pending_asr_completion_applies_captions_and_transcript_as_one_undoable_commit() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("asr-source.mp4");
        make_sample_mp4(&ff, &src, 2, "320x180");
        let mut service = AppService::new();
        service.set_ffmpeg_path(Some(ff));
        let created = ok(
            &mut service,
            "project.create",
            json!({ "sourcePath": src.to_string_lossy() }),
        );
        let pid = ProjectId::new(created["projectId"].as_str().unwrap());
        let source_id = SourceId::new(created["project"]["sources"][0]["id"].as_str().unwrap());
        service
            .pending_asr
            .lock()
            .unwrap()
            .push(AsrCompletion {
                project_id: pid.clone(),
                source_id,
                language: "zh".into(),
                model: Some("ggml-test.bin".into()),
                cues: vec![
                    clipscribe_core::native::Cue { index: 1, start: 0.5, end: 1.25, text: "第一句".into() },
                    clipscribe_core::native::Cue { index: 2, start: 1.5, end: 1.9, text: " 第二句 ".into() },
                ],
            });
        let view = ok(&mut service, "project.view", json!({ "projectId": pid }));
        let project = &view["project"];
        assert_eq!(view["revision"], 1);
        assert_eq!(project["captions"].as_array().unwrap().len(), 2);
        assert_eq!(project["captions"][0]["text"], "第一句");
        assert_eq!(project["captions"][1]["text"], "第二句");
        assert_eq!(project["captions"][0]["source"], "asr");
        assert_eq!(project["transcript"]["language"], "zh");
        assert_eq!(project["transcript"]["sentences"].as_array().unwrap().len(), 2);
        assert_eq!(project["transcript"]["model"], "ggml-test.bin");

        let undone = ok(&mut service, "history.undo", json!({ "projectId": pid }));
        assert_eq!(undone["project"]["captions"].as_array().unwrap().len(), 0);
        assert!(undone["project"]["transcript"].is_null());
        let redone = ok(&mut service, "history.redo", json!({ "projectId": pid }));
        assert_eq!(redone["project"]["captions"].as_array().unwrap().len(), 2);
        assert_eq!(redone["project"]["transcript"]["sentences"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn source_cue_mapping_trims_ranges_and_respects_speed() {
        use clipscribe_domain::ids::{ClipId, ProjectId as Pid, SourceId};
        use clipscribe_domain::project::{Clip, Source};
        let pid = Pid::new("prj_map");
        let sid = SourceId::new("src_map");
        let mut project = ProjectV2::empty(pid, "映射", "now");
        project.sources.push(Source {
            id: sid.clone(),
            path: "D:/media/a.mp4".into(),
            fingerprint: Default::default(),
            media: None,
            legacy_detail: None,
        });
        let sec = |n: f64| from_secs_f64(n).unwrap();
        project.tracks[0].clips.push(Clip {
            id: ClipId::new("clp_map"),
            source_id: sid.clone(),
            source_in_tick: sec(1.0),
            source_out_tick: sec(4.0),
            timeline_start_tick: sec(5.0),
            speed: 2.0,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        let cues = vec![
            clipscribe_core::native::Cue { index: 1, start: 0.5, end: 2.0, text: "A".into() },
            clipscribe_core::native::Cue { index: 2, start: 2.5, end: 4.5, text: "B".into() },
        ];
        let drafts = map_source_cues_to_timeline(&project, &sid, &cues);
        assert_eq!(drafts.len(), 2);
        // cue A 与源区间 [1,4] 的重叠是 [1,2] → 时间线 5.0..5.5（2 倍速）
        assert!((to_secs(drafts[0].start_tick) - 5.0).abs() < 0.001);
        assert!((to_secs(drafts[0].end_tick) - 5.5).abs() < 0.001);
        // cue B 重叠 [2.5,4] → 时间线 5.75..6.5
        assert!((to_secs(drafts[1].start_tick) - 5.75).abs() < 0.001);
        assert!((to_secs(drafts[1].end_tick) - 6.5).abs() < 0.001);
    }

    #[test]
    fn settings_update_stores_ai_key_in_credential_store_not_settings_file() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let mut service = AppService::with_deps(
            Arc::new(StdIdGen::new()),
            Box::new(|| "2026-12-23T00:00:00Z".to_owned()),
            Some(data.clone()),
        );
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let target = format!("ClipScribe/test-ai-{}-{unique}", std::process::id());
        service.set_credential_target_for_test(target.clone());
        let _ = clipscribe_storage::credential::delete_secret(&data, &target);
        let view = ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "ai": {
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "apiKey": "sk-secret-123"
            } } }),
        );
        assert_eq!(view["hasApiKey"], true);
        assert_eq!(view["ai"]["apiKey"], "••••••••");
        let disk = std::fs::read_to_string(data.join("settings.json")).unwrap();
        assert!(!disk.contains("sk-secret-123"));
        assert!(disk.contains("credential:ai-api-key"));
        assert_eq!(service.current_ai_secret().unwrap(), "sk-secret-123");

        // 占位符被视作“未修改”，不会覆盖凭据库里的密钥
        ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "ai": { "apiKey": "••••••••", "temperature": 0.4 } } }),
        );
        assert_eq!(service.current_ai_secret().unwrap(), "sk-secret-123");
        let got = ok(&mut service, "settings.get", json!({}));
        assert_eq!(got["hasApiKey"], true);
        assert_eq!(got["ai"]["temperature"], 0.4);

        // 空串表示清除密钥
        let cleared = ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "ai": { "apiKey": "" } } }),
        );
        assert_eq!(cleared["hasApiKey"], false);
        assert!(service.current_ai_secret().is_err());
        let on_disk = std::fs::read_to_string(data.join("settings.json")).unwrap();
        assert!(!on_disk.contains("sk-secret-123"));
        let _ = clipscribe_storage::credential::delete_secret(&data, &target);
    }

    #[test]
    fn diagnostics_reports_missing_and_ready_runtime_tools() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let resources = tmp.path().join("resources");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(resources.join("asr/models")).unwrap();
        let mut service = AppService::with_deps(
            Arc::new(StdIdGen::new()),
            Box::new(|| "2026-12-23T00:00:00Z".to_owned()),
            Some(data.clone()),
        );

        // 显式配置一个不存在的模型，避免受开发机 CLIPSCRIBE_MODELS_DIR 环境变量影响。
        let missing_model = tmp.path().join("missing.bin");
        ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "modelPath": missing_model.to_string_lossy() } }),
        );
        let missing = ok(&mut service, "app.diagnostics", json!({}));
        assert_eq!(missing["ffmpeg"]["ok"], false);
        assert_eq!(missing["ffmpeg"]["exists"], false);
        assert_eq!(missing["whisperCli"]["ok"], false);
        assert_eq!(missing["whisperModel"]["ok"], false);
        assert_eq!(missing["whisperModel"]["source"], "configured");
        assert!(missing["ffmpeg"]["hint"].as_str().unwrap().contains("FFmpeg"));
        assert!(missing["whisperModel"]["hint"].as_str().unwrap().contains("不存在"));
        assert!(missing["settings"]["modelPath"].as_str().unwrap().ends_with("missing.bin"));

        // 文件真实存在即视为就绪；假 ffmpeg 无法输出版本号，但不应影响 ok。
        let ffmpeg = resources.join("ffmpeg/ffmpeg.exe");
        std::fs::create_dir_all(ffmpeg.parent().unwrap()).unwrap();
        std::fs::write(&ffmpeg, b"fake ffmpeg").unwrap();
        let cli = resources.join("asr/whisper-cli.exe");
        std::fs::write(&cli, b"fake whisper-cli").unwrap();
        let bundled_model = resources.join("asr/models/ggml-base.bin");
        std::fs::write(&bundled_model, b"fake model").unwrap();
        service.set_ffmpeg_path(Some(ffmpeg.clone()));
        service.set_asr_cli_path(Some(cli.clone()));
        ok(
            &mut service,
            "settings.update",
            json!({ "patch": { "modelPath": "" } }),
        );

        let ready = ok(&mut service, "app.diagnostics", json!({}));
        assert_eq!(ready["ffmpeg"]["ok"], true);
        assert_eq!(ready["ffmpeg"]["path"], ffmpeg.to_string_lossy().as_ref());
        assert_eq!(ready["whisperCli"]["ok"], true);
        assert_eq!(ready["whisperModel"]["ok"], true);
        assert!(ready["whisperModel"]["path"]
            .as_str()
            .unwrap()
            .ends_with("ggml-base.bin"));
        if std::env::var_os("CLIPSCRIBE_MODELS_DIR").is_none() {
            assert_eq!(ready["whisperModel"]["source"], "bundled");
        }
        assert!(ready["settings"]["ffmpegPath"].as_str().unwrap().is_empty());

        // 缺少真实文件时媒体命令应给出可操作错误，而不是把不存在的路径交给子进程。
        let gone = tmp.path().join("gone-ffmpeg.exe");
        service.set_ffmpeg_path(Some(gone));
        let e = err(&mut service, "media.probe", json!({ "path": missing_model.to_string_lossy() }));
        assert_eq!(e.code, ErrorCode::Ffmpeg);
        assert!(e.message.contains("找不到 FFmpeg"));
    }

    fn gen_media(ff: &Path, args: &[&str]) {
        let status = std::process::Command::new(ff)
            .args(["-v", "error", "-y"])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "ffmpeg 生成测试素材失败：{args:?}");
    }

    #[test]
    fn timeline_add_broll_music_multitrack_export_and_undo() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main.mp4");
        let broll = tmp.path().join("broll.mp4");
        let music = tmp.path().join("music.m4a");
        gen_media(
            &ff,
            &[
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                main.to_str().unwrap(),
            ],
        );
        gen_media(
            &ff,
            &[
                "-f", "lavfi", "-i", "smptebars=size=320x180:rate=30:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", broll.to_str().unwrap(),
            ],
        );
        gen_media(
            &ff,
            &[
                "-f", "lavfi", "-i", "sine=frequency=220:duration=5",
                "-c:a", "aac", music.to_str().unwrap(),
            ],
        );
        let sec = |v: f64| from_secs_f64(v).unwrap();
        let mut service = service_with_clock(leak_clock());
        service.set_data_dir(Some(tmp.path().join("data")));
        service.set_ffmpeg_path(Some(ff.clone()));
        let created = ok(
            &mut service,
            "project.create",
            json!({ "name": "多轨命令测试", "sourcePath": main.to_string_lossy() }),
        );
        let pid = created["projectId"].as_str().unwrap().to_owned();

        let added_broll = ok(
            &mut service,
            "timeline.add_broll",
            json!({
                "projectId": pid,
                "path": broll.to_string_lossy(),
                "atTick": sec(1.0),
                "durationTick": sec(1.5),
                "overlay": { "x": 0.6, "y": 0.05, "width": 0.32, "height": 0.28, "opacity": 1.0, "fit": "cover" }
            }),
        );
        assert!(added_broll["added"]["clipId"].as_str().is_some());
        assert_eq!(added_broll["project"]["tracks"].as_array().unwrap().len(), 3);
        let pip = added_broll["project"]["tracks"][2]["clips"][0].clone();
        assert_eq!(pip["overlay"]["fit"], "cover");
        assert!(pip["sourceOutTick"].as_i64().unwrap() > sec(1.4));

        let added_music = ok(
            &mut service,
            "timeline.add_music",
            json!({
                "projectId": pid,
                "path": music.to_string_lossy(),
                "atTick": 0,
                "durationTick": sec(4.0)
            }),
        );
        assert_eq!(added_music["project"]["tracks"].as_array().unwrap().len(), 4);
        let track_names: Vec<&str> = added_music["project"]["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap_or(""))
            .collect();
        assert!(track_names.contains(&"B-roll"));
        assert!(track_names.contains(&"音乐"));
        let music_clip = &added_music["project"]["tracks"][3]["clips"][0];
        assert!((music_clip["volume"].as_f64().unwrap() - 0.25).abs() < 1e-6);
        assert_eq!(music_clip["audioFadeInTick"].as_i64().unwrap(), sec(1.0));

        // 通过编辑会话设置竖屏、转场与音频处理（-14 LUFS / 降噪 / 闪避）。
        let begin = ok(&mut service, "edit.begin", json!({ "projectId": pid }));
        let sid = begin["sessionId"].as_str().unwrap().to_owned();
        ok(
            &mut service,
            "edit.apply_ops",
            json!({
                "sessionId": sid,
                "ops": [
                    { "op": "project.set_aspect", "aspect": "vertical" },
                    { "op": "project.set_blurred_background", "enabled": true },
                    { "op": "sequence.set_transition", "transition": "dip_to_black", "durationTick": sec(0.2) },
                    { "op": "project.set_audio_processing", "voiceDenoise": true, "loudnessNormalize": true, "duckMusic": true }
                ]
            }),
        );
        let applied = ok(&mut service, "edit.apply", json!({ "sessionId": sid }));
        assert_eq!(applied["project"]["settings"]["transition"], "dip_to_black");
        assert_eq!(applied["project"]["settings"]["loudnessNormalize"], true);
        assert_eq!(applied["project"]["settings"]["aspect"], "vertical");

        let out = tmp.path().join("multitrack-out.mp4");
        let rendered = ok(
            &mut service,
            "export.render",
            json!({ "projectId": pid, "destinationPath": out.to_string_lossy(), "format": "mp4" }),
        );
        assert_eq!(rendered["width"], 1080);
        assert_eq!(rendered["height"], 1920);
        assert!(out.is_file());
        let info = clipscribe_core::native::probe(&ff, &out).unwrap();
        assert!((info.duration - 4.0).abs() < 0.35, "duration {}", info.duration);
        assert_eq!((info.width, info.height), (1080, 1920));
        assert!(info.has_audio);

        // 撤销：先撤设置，再撤音乐，再撤画中画。
        ok(&mut service, "history.undo", json!({ "projectId": pid }));
        let after_music_undo =
            ok(&mut service, "history.undo", json!({ "projectId": pid }));
        assert_eq!(after_music_undo["project"]["tracks"].as_array().unwrap().len(), 3);
        let after_broll_undo = ok(&mut service, "history.undo", json!({ "projectId": pid }));
        assert_eq!(after_broll_undo["project"]["tracks"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn highlights_suggest_create_vertical_export_and_parent_untouched() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("long.mp4");
        gen_media(
            &ff,
            &[
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=24",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=24",
                "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", src.to_str().unwrap(),
            ],
        );
        let sec = |v: f64| from_secs_f64(v).unwrap();
        let mut service = service_with_clock(leak_clock());
        service.set_data_dir(Some(tmp.path().join("data")));
        service.set_ffmpeg_path(Some(ff.clone()));
        let created = ok(
            &mut service,
            "project.create",
            json!({ "name": "高光母工程", "sourcePath": src.to_string_lossy() }),
        );
        let pid = created["projectId"].as_str().unwrap().to_owned();
        let begin = ok(&mut service, "edit.begin", json!({ "projectId": pid }));
        let sid = begin["sessionId"].as_str().unwrap().to_owned();
        let cues = json!([
            { "startTick": sec(0.5), "endTick": sec(2.0), "text": "大家好，今天聊聊怎么把长视频剪成爆款短片。" },
            { "startTick": sec(3.2), "endTick": sec(4.0), "text": "嗯" },
            { "startTick": sec(4.2), "endTick": sec(6.0), "text": "第一，开头一定要有钩子，让人三秒内停下来。" },
            { "startTick": sec(6.2), "endTick": sec(7.6), "text": "第一，开头一定要有钩子，让人三秒内停下来。" },
            { "startTick": sec(9.0), "endTick": sec(11.0), "text": "为什么很多人剪片又慢又乱？因为顺序错了。" },
            { "startTick": sec(11.2), "endTick": sec(13.5), "text": "先把停顿和口癖剪掉，再按主题切成小段。" },
            { "startTick": sec(13.8), "endTick": sec(16.2), "text": "B-roll 和背景音乐能把节奏立刻拉起来。" },
            { "startTick": sec(16.5), "endTick": sec(19.0), "text": "最后导出前，把响度对齐到负十四 LUFS。" },
            { "startTick": sec(19.3), "endTick": sec(22.0), "text": "点一下高光切片，看看它能挑出哪几段。" }
        ]);
        ok(
            &mut service,
            "edit.apply_ops",
            json!({
                "sessionId": sid,
                "ops": [ { "op": "captions.replace_all", "cues": cues, "source": "manual" } ]
            }),
        );
        ok(&mut service, "edit.apply", json!({ "sessionId": sid }));
        let parent_before = ok(&mut service, "project.view", json!({ "projectId": pid }));

        let suggested = ok(&mut service, "highlights.suggest", json!({ "projectId": pid }));
        let candidates = suggested["candidates"].as_array().unwrap();
        assert!(!candidates.is_empty(), "应至少给出一个候选");
        assert!(candidates.len() <= 5);
        for cand in candidates {
            let dur = cand["durationTick"].as_i64().unwrap();
            assert!(dur >= sec(12.0) && dur <= sec(60.0), "候选时长越界：{dur}");
            assert!(!cand["title"].as_str().unwrap().is_empty());
            assert!(!cand["coverText"].as_str().unwrap().is_empty());
            assert!(cand["score"].as_f64().unwrap() > 0.0);
        }
        // 选覆盖最完整（时长最长）的候选，确保停顿/口癖/重录都落在区间里。
        let best = candidates
            .iter()
            .max_by_key(|c| c["durationTick"].as_i64().unwrap())
            .unwrap();
        let cid = best["candidateId"].as_str().unwrap().to_owned();
        let created_hl = ok(
            &mut service,
            "highlights.create",
            json!({
                "projectId": pid,
                "candidateId": cid,
                "aspect": "vertical",
                "autoClean": true,
                "phraseCaptions": true
            }),
        );
        assert!(created_hl["filePath"].as_str().unwrap().ends_with(".clipscribe"));
        assert!(Path::new(created_hl["filePath"].as_str().unwrap()).is_file());
        let child_pid = created_hl["projectId"].as_str().unwrap().to_owned();
        let child_view = &created_hl["project"];
        assert_eq!(child_view["settings"]["aspect"], "vertical");
        assert_eq!(child_view["settings"]["blurredBackground"], true);
        assert_eq!(child_view["settings"]["highlight"]["sourceProjectId"], pid.as_str());
        assert_eq!(child_view["settings"]["highlight"]["candidateId"], cid.as_str());
        assert!(created_hl["clean"]["removedPauses"].as_u64().unwrap() >= 1);
        assert!(created_hl["clean"]["removedFillers"].as_u64().unwrap() >= 1);
        assert!(created_hl["clean"]["removedRetakes"].as_u64().unwrap() >= 1);
        let caps = child_view["captions"].as_array().unwrap();
        assert!(!caps.is_empty());
        for cap in caps {
            let text = cap["text"].as_str().unwrap();
            assert!(text.chars().count() <= 12, "短语字幕超过 12 字：{text}");
            assert!(cap["endTick"].as_i64().unwrap() > cap["startTick"].as_i64().unwrap());
        }
        // 父工程完全不变。
        let parent_after = ok(&mut service, "project.view", json!({ "projectId": pid }));
        assert_eq!(parent_before["captions"], parent_after["captions"]);
        assert_eq!(parent_before["settings"], parent_after["settings"]);

        let out = tmp.path().join("highlight.mp4");
        let rendered = ok(
            &mut service,
            "export.render",
            json!({ "projectId": child_pid, "destinationPath": out.to_string_lossy(), "format": "mp4" }),
        );
        assert_eq!(rendered["width"], 1080);
        assert_eq!(rendered["height"], 1920);
        assert!(out.is_file());
        let info = clipscribe_core::native::probe(&ff, &out).unwrap();
        assert!((info.width, info.height) == (1080, 1920));
    }

    #[test]
    fn sample_project_media_inspect_and_ai_skills() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let mut service = service_with_clock(leak_clock());
        service.set_data_dir(Some(tmp.path().join("data")));
        service.set_ffmpeg_path(Some(ff.clone()));
        let sample = ok(&mut service, "app.sample_project", json!({}));
        assert_eq!(sample["reused"], false);
        let pid = sample["projectId"].as_str().unwrap().to_owned();
        assert!(Path::new(sample["filePath"].as_str().unwrap()).is_file());
        assert_eq!(sample["project"]["sources"].as_array().unwrap().len(), 1);
        assert_eq!(sample["project"]["tracks"][0]["clips"].as_array().unwrap().len(), 4);
        assert_eq!(sample["project"]["captions"].as_array().unwrap().len(), 7);
        assert!(sample["project"]["transcript"].is_object());
        let reused = ok(&mut service, "app.sample_project", json!({}));
        assert_eq!(reused["reused"], true);
        assert_eq!(reused["projectId"], pid.as_str());

        let inspected = ok(
            &mut service,
            "media.inspect",
            json!({ "projectId": pid, "includeThumbnails": true, "thumbnailCount": 3 }),
        );
        assert!(inspected["durationSeconds"].as_f64().unwrap() > 15.0);
        assert!(inspected["loudness"].is_object());
        assert_eq!(inspected["thumbnails"].as_array().unwrap().len(), 3);
        assert!(inspected["summary"].as_str().unwrap().contains("响度"));
        let skills = ok(&mut service, "ai.skills", json!({}));
        assert_eq!(skills["skills"].as_array().unwrap().len(), 8);
        assert_eq!(skills["builtinCount"], 8);
        assert_eq!(skills["customCount"], 0);
        let ids: Vec<&str> = skills["skills"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert!(ids.contains(&"oral-polish"));
        assert!(ids.contains(&"travel-vlog"));
        assert!(ids.contains(&"podcast-clips"));
        assert!(ids.contains(&"event-recap"));
        // 自定义 SKILL.md 目录：写入后 ai.skills 立即生效。
        let skills_dir = service.data_dir().unwrap().join("skills");
        std::fs::create_dir_all(&skills_dir).unwrap();
        std::fs::write(
            skills_dir.join("team-recap.SKILL.md"),
            "---\nid: team-recap\nname: 团队周报\nicon: 🗂️\ndescription: 把周会剪成 60 秒回顾\n---\n先用 project.summary 与 captions.export 读内容，再用 edit.begin 和 edit.apply_ops 起草删减，最后用 edit.review 核对，不要直接导出。\n",
        )
        .unwrap();
        let skills_with_custom = ok(&mut service, "ai.skills", json!({}));
        assert_eq!(skills_with_custom["skills"].as_array().unwrap().len(), 9);
        assert_eq!(skills_with_custom["customCount"], 1);
        assert!(skills_with_custom["skills"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "team-recap" && s["name"] == "团队周报"));
        // 示例工程自带字幕，可以直接给出高光候选。
        let candidates = ok(&mut service, "highlights.suggest", json!({ "projectId": pid }));
        assert!(!candidates["candidates"].as_array().unwrap().is_empty());
    }
}