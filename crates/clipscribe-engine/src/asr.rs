//! whisper.cpp 转写封装：把底层字符串错误映射为统一 `AppError`，并解析出领域可消费的句子。

use clipscribe_core::native::{self, Cue};
use clipscribe_domain::{AppError, ErrorCode, Result};
use std::path::Path;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone)]
pub struct AsrOutput {
    pub language: String,
    pub cues: Vec<Cue>,
}

/// 调用内置 whisper-cli 对媒体转写；`stage`/`progress` 用于任务进度反馈。
pub fn transcribe_media(
    ffmpeg: &Path,
    cli: &Path,
    model: &Path,
    source: &Path,
    language: &str,
    threads: Option<usize>,
    cancel: &AtomicBool,
    stage: impl Fn(&str),
    progress: impl Fn(u32) + Send + 'static,
) -> Result<AsrOutput> {
    let language = language.trim();
    let language = if language.is_empty() { "auto" } else { language };
    let value = native::transcribe(
        ffmpeg, cli, model, source, language, threads, cancel, stage, progress,
    )
    .map_err(|message| {
        let code = if message.contains("取消") {
            ErrorCode::Cancelled
        } else {
            ErrorCode::Asr
        };
        AppError::new(code, message)
    })?;
    let resolved_language = value["language"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(language)
        .to_owned();
    let cues: Vec<Cue> = serde_json::from_value(value["segments"].clone())
        .map_err(|e| AppError::new(ErrorCode::Asr, format!("转写结果解析失败：{e}")))?;
    Ok(AsrOutput {
        language: resolved_language,
        cues,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_cli_or_model_maps_to_asr_error() {
        let dir = tempfile::tempdir().unwrap();
        let ffmpeg = dir.path().join("ffmpeg-does-not-exist");
        let cli = dir.path().join("whisper-cli");
        let model = dir.path().join("ggml.bin");
        let source = dir.path().join("source.mp4");
        let output = transcribe_media(
            &ffmpeg,
            &cli,
            &model,
            &source,
            "zh",
            None,
            &AtomicBool::new(false),
            |_| {},
            |_| {},
        )
        .unwrap_err();
        assert_eq!(output.code, ErrorCode::Asr);
    }
}