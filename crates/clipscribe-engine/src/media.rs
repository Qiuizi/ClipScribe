//! 媒体探测、波形与 SRT 读取的领域错误适配层（底层复用 `clipscribe-core::native`）。

use clipscribe_core::native::{self, Cue, MediaInfo};
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde_json::Value;
use std::path::Path;

/// 探测音视频元信息；文件不存在报 Io，FFmpeg 无法识别报 UnsupportedMedia。
pub fn probe_media(ffmpeg: &Path, file: &Path) -> Result<MediaInfo> {
    if !file.exists() {
        return Err(AppError::new(
            ErrorCode::Io,
            format!("媒体文件不存在：{}", file.display()),
        ));
    }
    native::probe(ffmpeg, file).map_err(|message| {
        AppError::new(ErrorCode::UnsupportedMedia, message)
            .with_hint("确认文件是可读的音视频文件，并已配置内置 FFmpeg")
    })
}

/// 读取音频波形峰值（0..1），桶数 clamp 到 16..=4096。
pub fn waveform_media(ffmpeg: &Path, file: &Path, buckets: usize, duration: f64) -> Result<Value> {
    if !file.exists() {
        return Err(AppError::new(
            ErrorCode::Io,
            format!("媒体文件不存在：{}", file.display()),
        ));
    }
    if !duration.is_finite() || duration <= 0.0 {
        return Err(AppError::invalid("无法生成波形：音轨时长无效"));
    }
    native::waveform(ffmpeg, file, buckets, duration)
        .map_err(|message| AppError::new(ErrorCode::Ffmpeg, message))
}

/// 解析 SRT 文本为字幕片段（秒）；允许空结果，由调用方决定是否报错。
pub fn parse_srt_cues(text: &str) -> Vec<Cue> {
    native::parse_srt(text)
}

/// 读取有大小上限的 UTF-8/UTF-16 BOM 文本文件（SRT 导入用）。
pub fn read_text_file(path: &Path) -> Result<String> {
    if !path.exists() {
        return Err(AppError::new(
            ErrorCode::Io,
            format!("文件不存在：{}", path.display()),
        ));
    }
    native::read_bounded(path).map_err(|message| AppError::new(ErrorCode::Io, message))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_files_return_io_errors() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.mp4");
        let ffmpeg = dir.path().join("ffmpeg.exe");
        assert_eq!(
            probe_media(&ffmpeg, &missing).unwrap_err().code,
            ErrorCode::Io
        );
        assert_eq!(
            waveform_media(&ffmpeg, &missing, 64, 1.0).unwrap_err().code,
            ErrorCode::Io
        );
        assert_eq!(read_text_file(&missing).unwrap_err().code, ErrorCode::Io);
    }

    #[test]
    fn parse_srt_wrapper_keeps_core_semantics() {
        let cues = parse_srt_cues("1\n00:00:00,500 --> 00:00:01,500\n你好\n");
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].start, 0.5);
        assert_eq!(cues[0].text, "你好");
    }
}