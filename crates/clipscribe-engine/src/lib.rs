//! 媒体引擎服务层：渲染计划、ASS 字幕与 FFmpeg 成片渲染。
//!
//! 低层 FFmpeg / 媒体探测能力复用 `clipscribe-core::native`；
//! 渲染行为对齐旧 Electron 基线（ASS 样式字幕、模糊背景、1080p 画布、质量预设、音频导出）。

pub mod asr;
pub mod ass;
pub mod media;
pub mod multitrack;
pub mod plan;
pub mod preview;
pub mod qa;
pub mod render;
pub mod text;

/// 低层 FFmpeg / ASR / SRT 能力的统一入口。
pub use clipscribe_core as core;
pub use asr::{transcribe_media, AsrOutput};
pub use ass::{ass_color, ass_time, to_ass, AssCue};
pub use media::{parse_srt_cues, probe_media, read_text_file, waveform_media};
pub use plan::{build_render_plan, canvas_for, quality_preset, RenderPlan};
pub use preview::{
    build_preview_plan, fallback_preview, prepare_preview_proxy, preview_cache_root,
    PreviewLayer, PreviewLayerKind, PreviewMode, PreviewPlan, PreviewPrepareResult,
};
pub use qa::{CheckIssue, CheckKind, CheckSeverity, RenderReport};
pub use render::{render_project, ExportFormat, RenderOutcome};
pub use text::{
    make_ai_markdown, make_markdown, make_srt, srt_timestamp, transcript_text, ExportCue,
    TranscriptMetadata,
};