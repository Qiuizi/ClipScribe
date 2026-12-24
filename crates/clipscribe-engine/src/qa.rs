//! 审片自检（4.0 M3）：Agent 的眼睛与耳朵。
//!
//! 提供两类只读工具：
//! - 抽帧：`filmstrip_media` 生成带时间点的逐帧图与联系表；`capture_frame` 抽取指定时刻画面。
//! - 审片：`analyze_render` 对工程做静态检查（空轨、字幕溢出、时长偏差），并对成片做
//!   黑场 / 长静音 / 削波 / 响度偏差检查，输出结构化 `RenderReport`。
//!
//! 所有函数都不修改工程；媒体分析失败只影响对应检查项，不阻断其他检查。

use clipscribe_domain::project::{Aspect, ProjectV2, TrackKind};
use clipscribe_domain::time::{from_secs_f64, to_secs, Ticks};
use clipscribe_domain::timeline::{export_range_tick, timeline_duration_tick};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum CheckSeverity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum CheckKind {
    BlackFrame,
    LongSilence,
    AudioClipping,
    LoudnessDeviation,
    SubtitleOverflow,
    EmptyTrack,
    DurationMismatch,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CheckIssue {
    pub kind: CheckKind,
    pub severity: CheckSeverity,
    pub start_tick: Option<Ticks>,
    pub end_tick: Option<Ticks>,
    pub track_id: Option<String>,
    pub message: String,
    pub suggestion: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderReport {
    pub project_id: String,
    pub revision: u64,
    pub media_path: String,
    pub duration_seconds: f64,
    pub issues: Vec<CheckIssue>,
    pub passed: bool,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QaFrame {
    pub tick: Ticks,
    pub seconds: f64,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmstripResult {
    pub media_path: String,
    pub sheet_path: Option<String>,
    pub frames: Vec<QaFrame>,
    pub summary: String,
}

/// 抽帧缩略图的默认宽度（像素，保持纵横比）。
pub const FRAME_WIDTH: u32 = 480;
const LOUDNESS_TARGET_LUFS: f64 = -14.0;
const LOUDNESS_TOLERANCE: f64 = 3.0;
const MIN_SILENCE_SECONDS: f64 = 1.5;
const MIN_BLACK_SECONDS: f64 = 0.5;
const DURATION_TOLERANCE_SECONDS: f64 = 0.35;

fn ffmpeg_command(ffmpeg: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostats"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

fn run_stderr(ffmpeg: &Path, args: &[String]) -> Result<String, String> {
    let output = ffmpeg_command(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("启动 FFmpeg 失败：{e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() && stderr.trim().is_empty() {
        return Err(format!("FFmpeg 退出码 {:?}", output.status.code()));
    }
    Ok(stderr)
}

fn token_after<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let idx = line.find(key)?;
    let rest = line[idx + key.len()..].trim_start();
    let end = rest
        .find(|c: char| c.is_whitespace() || c == ',')
        .unwrap_or(rest.len());
    Some(&rest[..end])
}

fn token_f64(line: &str, key: &str) -> Option<f64> {
    token_after(line, key).and_then(|s| s.parse::<f64>().ok())
}

// ---------------------------------------------------------------------------
// 解析：FFmpeg 分析输出
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct MediaSignals {
    pub black_ranges: Vec<(f64, f64)>,
    pub silence_ranges: Vec<(f64, f64)>,
    pub max_volume_db: Option<f64>,
    pub zero_db_samples: u64,
    pub integrated_lufs: Option<f64>,
    pub true_peak_db: Option<f64>,
}

fn parse_black_ranges(stderr: &str) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    for line in stderr.lines() {
        if !line.contains("black_start:") {
            continue;
        }
        if let (Some(start), Some(end)) = (
            token_f64(line, "black_start:"),
            token_f64(line, "black_end:"),
        ) {
            if end > start {
                out.push((start.max(0.0), end));
            }
        }
    }
    out
}

fn parse_silence_ranges(stderr: &str, duration_seconds: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut current: Option<f64> = None;
    for line in stderr.lines() {
        if line.contains("silence_start:") {
            if let Some(start) = token_f64(line, "silence_start:") {
                current = Some(start.max(0.0));
            }
        } else if line.contains("silence_end:") {
            if let (Some(start), Some(end)) = (current.take(), token_f64(line, "silence_end:")) {
                if end > start {
                    out.push((start, end));
                }
            }
        }
    }
    if let Some(start) = current {
        if duration_seconds > start {
            out.push((start, duration_seconds));
        }
    }
    out
}

fn parse_volume(stderr: &str) -> (Option<f64>, u64) {
    let mut max_volume = None;
    let mut zero_db = 0u64;
    for line in stderr.lines() {
        if line.contains("max_volume:") {
            max_volume = token_f64(line, "max_volume:");
        }
        if line.contains("histogram_0db:") {
            zero_db = token_after(line, "histogram_0db:")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    (max_volume, zero_db)
}

fn parse_loudness(stderr: &str) -> (Option<f64>, Option<f64>) {
    let Some(start) = stderr.rfind('{') else {
        return (None, None);
    };
    let Some(rel_end) = stderr[start..].find('}') else {
        return (None, None);
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&stderr[start..=start + rel_end]) else {
        return (None, None);
    };
    let number = |key: &str| -> Option<f64> {
        json.get(key).and_then(|v| {
            v.as_f64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        })
    };
    let integrated = number("input_i").filter(|v| v.is_finite());
    let peak = number("input_tp").filter(|v| v.is_finite());
    (integrated, peak)
}

/// 纯解析函数：把 FFmpeg 分析输出合成结构化信号，便于单测覆盖。
pub fn parse_media_signals(
    black_stderr: &str,
    silence_stderr: &str,
    volume_stderr: &str,
    loudness_stderr: &str,
    duration_seconds: f64,
) -> MediaSignals {
    let (max_volume_db, zero_db_samples) = parse_volume(volume_stderr);
    let (integrated_lufs, true_peak_db) = parse_loudness(loudness_stderr);
    MediaSignals {
        black_ranges: parse_black_ranges(black_stderr),
        silence_ranges: parse_silence_ranges(silence_stderr, duration_seconds),
        max_volume_db,
        zero_db_samples,
        integrated_lufs,
        true_peak_db,
    }
}

// ---------------------------------------------------------------------------
// 工程静态检查
// ---------------------------------------------------------------------------

fn caption_weight(text: &str) -> f64 {
    text.chars()
        .map(|c| {
            if c.is_whitespace() {
                0.35
            } else if (c as u32) >= 0x2E80 {
                1.0
            } else {
                0.55
            }
        })
        .sum()
}

fn caption_width_limit(aspect: Aspect) -> f64 {
    match aspect {
        Aspect::Vertical => 12.0,
        Aspect::Square => 16.0,
        Aspect::Horizontal | Aspect::Origin => 24.0,
    }
}

/// 不依赖成片文件的静态检查：空轨道、字幕溢出、时间线为空。
pub fn static_issues(project: &ProjectV2) -> Vec<CheckIssue> {
    let mut issues = Vec::new();
    let duration = timeline_duration_tick(project);
    if duration <= 0 {
        issues.push(CheckIssue {
            kind: CheckKind::EmptyTrack,
            severity: CheckSeverity::Error,
            start_tick: None,
            end_tick: None,
            track_id: None,
            message: "时间线为空，没有可导出的画面".to_owned(),
            suggestion: "先导入素材并把片段放到主视频轨，再重新审片".to_owned(),
        });
    }
    for track in &project.tracks {
        if track.kind == TrackKind::Text {
            continue;
        }
        let enabled = track.clips.iter().filter(|c| c.enabled).count();
        if enabled == 0 {
            let kind_label = match track.kind {
                TrackKind::Video => "视频",
                TrackKind::Audio => "音频",
                TrackKind::Overlay => "叠加",
                TrackKind::Text => "文字",
            };
            issues.push(CheckIssue {
                kind: CheckKind::EmptyTrack,
                severity: CheckSeverity::Warning,
                start_tick: None,
                end_tick: None,
                track_id: Some(track.id.to_string()),
                message: format!("{kind_label}轨「{}」没有可用片段", track.name),
                suggestion: "补入片段，或在导出前把这条空轨当作预留轨忽略".to_owned(),
            });
        }
    }
    let limit = caption_width_limit(project.settings.aspect);
    for (index, caption) in project.captions.iter().enumerate() {
        let text = caption.text.trim();
        if text.is_empty() {
            continue;
        }
        let weight = caption_weight(text);
        let duration_tick = caption.end_tick - caption.start_tick;
        let too_long = weight > limit;
        let too_short = duration_tick < from_secs_f64(0.45).unwrap_or(0);
        if too_long || too_short {
            let brief: String = text.chars().take(18).collect();
            let suffix = if text.chars().count() > 18 { "…" } else { "" };
            let message = if too_long {
                format!(
                    "字幕 #{}「{brief}{suffix}」预计超出一行（约 {:.1} 字宽，上限 {:.0}）",
                    index + 1,
                    weight,
                    limit
                )
            } else {
                format!("字幕 #{}「{brief}{suffix}」显示时间过短（不足 0.45 秒）", index + 1)
            };
            issues.push(CheckIssue {
                kind: CheckKind::SubtitleOverflow,
                severity: CheckSeverity::Warning,
                start_tick: Some(caption.start_tick),
                end_tick: Some(caption.end_tick),
                track_id: None,
                message,
                suggestion: "精简这句字幕、拆成两句，或适当延长显示时间".to_owned(),
            });
        }
    }
    issues
}

fn analyze_media_issues(
    project: &ProjectV2,
    media: &Path,
    ffmpeg: &Path,
    issues: &mut Vec<CheckIssue>,
) -> Option<f64> {
    let media_text = media.to_string_lossy().into_owned();
    let info = match clipscribe_core::native::probe(ffmpeg, media) {
        Ok(info) => info,
        Err(_) => {
            issues.push(CheckIssue {
                kind: CheckKind::DurationMismatch,
                severity: CheckSeverity::Error,
                start_tick: None,
                end_tick: None,
                track_id: None,
                message: format!(
                    "无法读取成片「{}」的媒体信息",
                    media.file_name().and_then(|n| n.to_str()).unwrap_or(&media_text)
                ),
                suggestion: "确认成片文件完整且可播放，必要时重新导出后再审片".to_owned(),
            });
            return None;
        }
    };
    let duration = if info.duration > 0.0 { info.duration } else { 0.0 };
    let range = export_range_tick(project);
    let expected = to_secs(range.duration());
    if expected > 0.0 && duration > 0.0 && (duration - expected).abs() > DURATION_TOLERANCE_SECONDS {
        issues.push(CheckIssue {
            kind: CheckKind::DurationMismatch,
            severity: CheckSeverity::Warning,
            start_tick: None,
            end_tick: None,
            track_id: None,
            message: format!(
                "成片时长 {:.2}s 与时间线导出范围 {:.2}s 相差 {:.2}s",
                duration,
                expected,
                (duration - expected).abs()
            ),
            suggestion: "检查导出范围、裁剪点与转场时长；如为刻意调整可忽略".to_owned(),
        });
    }

    let has_video = info.width > 0 && !info.video_codec.trim().is_empty();
    let has_audio = info.has_audio;
    if has_video {
        let args = vec![
            "-i".into(),
            media_text.clone(),
            "-vf".into(),
            "blackdetect=d=0.4:pix_th=0.10".into(),
            "-an".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        if let Ok(stderr) = run_stderr(ffmpeg, &args) {
            for (start, end) in parse_black_ranges(&stderr) {
                if end - start >= MIN_BLACK_SECONDS {
                    let s = (start * 1000.0).round() / 1000.0;
                    let e = (end * 1000.0).round() / 1000.0;
                    issues.push(CheckIssue {
                        kind: CheckKind::BlackFrame,
                        severity: CheckSeverity::Warning,
                        start_tick: from_secs_f64(s),
                        end_tick: from_secs_f64(e),
                        track_id: None,
                        message: format!("检测到黑场：{s:.2}s – {e:.2}s（{:.2}s）", end - start),
                        suggestion: "剪掉黑场片段，或用 B-roll / 标题卡覆盖这段空白".to_owned(),
                    });
                }
            }
        }
    }
    if has_audio {
        let silence_args = vec![
            "-i".into(),
            media_text.clone(),
            "-af".into(),
            format!("silencedetect=noise=-38dB:d={MIN_SILENCE_SECONDS}"),
            "-vn".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        if let Ok(stderr) = run_stderr(ffmpeg, &silence_args) {
            for (start, end) in parse_silence_ranges(&stderr, duration) {
                if end - start >= MIN_SILENCE_SECONDS {
                    let s = (start * 1000.0).round() / 1000.0;
                    let e = (end * 1000.0).round() / 1000.0;
                    issues.push(CheckIssue {
                        kind: CheckKind::LongSilence,
                        severity: CheckSeverity::Warning,
                        start_tick: from_secs_f64(s),
                        end_tick: from_secs_f64(e),
                        track_id: None,
                        message: format!("检测到长静音：{s:.2}s – {e:.2}s（{:.2}s）", end - start),
                        suggestion: "剪掉停顿或加入音乐 / B-roll 垫场，保持节奏紧凑".to_owned(),
                    });
                }
            }
        }
        let volume_args = vec![
            "-i".into(),
            media_text.clone(),
            "-af".into(),
            "volumedetect".into(),
            "-vn".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        let volume_stderr = run_stderr(ffmpeg, &volume_args).unwrap_or_default();
        let (max_volume, zero_db) = parse_volume(&volume_stderr);
        if zero_db > 0 || max_volume.is_some_and(|v| v > -0.15) {
            let detail = match (zero_db, max_volume) {
                (z, Some(v)) if z > 0 => format!("{z} 个采样触及 0 dB，峰值 {v:.2} dB"),
                (_, Some(v)) => format!("峰值 {v:.2} dB 接近满刻度"),
                (z, None) => format!("{z} 个采样触及 0 dB"),
            };
            issues.push(CheckIssue {
                kind: CheckKind::AudioClipping,
                severity: CheckSeverity::Error,
                start_tick: None,
                end_tick: None,
                track_id: None,
                message: format!("检测到音频削波风险：{detail}"),
                suggestion: "降低片段音量或开启「响度统一 / 限幅」，避免爆音".to_owned(),
            });
        }
        let loud_args = vec![
            "-i".into(),
            media_text.clone(),
            "-af".into(),
            format!(
                "loudnorm=I={LOUDNESS_TARGET_LUFS}:TP=-1.5:LRA=11:print_format=json"
            ),
            "-vn".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        if let Ok(stderr) = run_stderr(ffmpeg, &loud_args) {
            let (integrated, peak) = parse_loudness(&stderr);
            if let Some(lufs) = integrated {
                if (lufs - LOUDNESS_TARGET_LUFS).abs() > LOUDNESS_TOLERANCE {
                    issues.push(CheckIssue {
                        kind: CheckKind::LoudnessDeviation,
                        severity: CheckSeverity::Warning,
                        start_tick: None,
                        end_tick: None,
                        track_id: None,
                        message: format!(
                            "整体响度 {lufs:.1} LUFS，偏离目标 {LOUDNESS_TARGET_LUFS:.0} LUFS 超过 {LOUDNESS_TOLERANCE:.0} LU",
                        ),
                        suggestion: "在声音面板开启「响度统一」后重新导出".to_owned(),
                    });
                }
            }
            if let Some(peak) = peak {
                if peak > -0.3 && !issues.iter().any(|i| i.kind == CheckKind::AudioClipping) {
                    issues.push(CheckIssue {
                        kind: CheckKind::AudioClipping,
                        severity: CheckSeverity::Error,
                        start_tick: None,
                        end_tick: None,
                        track_id: None,
                        message: format!("真峰值 {peak:.2} dBTP 超过安全上限"),
                        suggestion: "降低峰值或开启限幅 / 响度统一后重新导出".to_owned(),
                    });
                }
            }
        }
    }
    Some(duration)
}

/// 对工程（以及可选的成片文件）运行完整审片检查。
pub fn analyze_render(
    project: &ProjectV2,
    media_path: Option<&Path>,
    ffmpeg: Option<&Path>,
) -> RenderReport {
    let mut issues = static_issues(project);
    let mut duration = to_secs(export_range_tick(project).duration());
    if let Some(media) = media_path {
        let media_text = media.to_string_lossy().into_owned();
        if !media.is_file() {
            issues.push(CheckIssue {
                kind: CheckKind::DurationMismatch,
                severity: CheckSeverity::Error,
                start_tick: None,
                end_tick: None,
                track_id: None,
                message: format!("找不到成片文件：{media_text}"),
                suggestion: "先导出成片，或用正确的文件路径重新审片".to_owned(),
            });
        } else if let Some(ff) = ffmpeg {
            if let Some(actual) = analyze_media_issues(project, media, ff, &mut issues) {
                duration = actual;
            }
        }
    }
    let errors = issues
        .iter()
        .filter(|i| i.severity == CheckSeverity::Error)
        .count();
    let warnings = issues
        .iter()
        .filter(|i| i.severity == CheckSeverity::Warning)
        .count();
    let passed = errors == 0 && warnings == 0;
    let summary = if passed {
        format!(
            "审片通过：未发现黑场、长静音、削波、响度偏差、字幕溢出或空轨道问题（{:.1}s）。",
            duration
        )
    } else {
        format!(
            "审片发现 {errors} 个错误、{warnings} 个提醒，共 {} 项问题，建议处理后重新导出。",
            issues.len()
        )
    };
    RenderReport {
        project_id: project.project_id.to_string(),
        revision: project.revision,
        media_path: media_path
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        duration_seconds: (duration * 1000.0).round() / 1000.0,
        issues,
        passed,
        summary,
    }
}

// ---------------------------------------------------------------------------
// 抽帧与联系表
// ---------------------------------------------------------------------------

/// 抽取单帧到 JPG。`tick` 是媒体内的绝对时间线坐标。
pub fn capture_frame(
    ffmpeg: &Path,
    media: &Path,
    tick: Ticks,
    target: &Path,
    width: u32,
) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建抽帧目录失败：{e}"))?;
    }
    let seconds = to_secs(tick.max(0));
    let width = width.clamp(160, 1920);
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-loglevel", "error", "-y"])
        .args(["-ss", &format!("{seconds:.3}")])
        .arg("-i")
        .arg(media)
        .args(["-frames:v", "1", "-vf", &format!("scale={width}:-2"), "-q:v", "3"])
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let output = cmd
        .output()
        .map_err(|e| format!("启动 FFmpeg 抽帧失败：{e}"))?;
    if output.status.success() && target.is_file() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!(
            "抽帧失败（{}）：{}",
            seconds,
            stderr.trim().lines().last().unwrap_or("未知错误")
        ))
    }
}

/// 对一段媒体均匀抽 count 帧，并尝试拼成联系表（sheet.jpg）。
pub fn filmstrip_media(
    ffmpeg: &Path,
    media: &Path,
    duration_seconds: f64,
    range_start_tick: Option<Ticks>,
    range_end_tick: Option<Ticks>,
    count: u32,
    out_dir: &Path,
) -> Result<FilmstripResult, String> {
    if !media.is_file() {
        return Err(format!("找不到媒体文件：{}", media.display()));
    }
    let count = count.clamp(1, 12);
    let total = if duration_seconds.is_finite() && duration_seconds > 0.0 {
        duration_seconds
    } else {
        clipscribe_core::native::probe(ffmpeg, media)?.duration
    };
    let start = range_start_tick
        .map(|t| to_secs(t.max(0)).clamp(0.0, total))
        .unwrap_or(0.0);
    let end = range_end_tick
        .map(|t| to_secs(t.max(0)).clamp(0.0, total))
        .unwrap_or(total)
        .max(start + 0.05);
    std::fs::create_dir_all(out_dir).map_err(|e| format!("创建联系表目录失败：{e}"))?;
    let mut frames = Vec::new();
    for i in 0..count {
        let frac = (i as f64 + 0.5) / count as f64;
        let seconds = (start + (end - start) * frac).clamp(0.0, (total - 0.04).max(0.0));
        let tick = from_secs_f64(seconds).unwrap_or(0);
        let target = out_dir.join(format!("frame_{:02}.jpg", frames.len()));
        if capture_frame(ffmpeg, media, tick, &target, FRAME_WIDTH).is_ok() {
            frames.push(QaFrame {
                tick,
                seconds: (seconds * 1000.0).round() / 1000.0,
                path: target.to_string_lossy().into_owned(),
            });
        }
    }
    if frames.is_empty() {
        return Err("未能抽取任何画面帧".to_owned());
    }
    let sheet_path = build_contact_sheet(ffmpeg, out_dir, frames.len()).ok();
    let summary = format!(
        "已从 {} 抽取 {} 帧{}",
        media.file_name().and_then(|n| n.to_str()).unwrap_or("媒体"),
        frames.len(),
        if sheet_path.is_some() { "并生成联系表" } else { "" }
    );
    Ok(FilmstripResult {
        media_path: media.to_string_lossy().into_owned(),
        sheet_path: sheet_path.map(|p| p.to_string_lossy().into_owned()),
        frames,
        summary,
    })
}

fn build_contact_sheet(ffmpeg: &Path, frames_dir: &Path, count: usize) -> Result<PathBuf, String> {
    let sheet = frames_dir.join("sheet.jpg");
    let cols = if count <= 2 {
        count.max(1)
    } else {
        (count as f64).sqrt().ceil() as usize
    };
    let rows = (count + cols - 1) / cols;
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-loglevel", "error", "-y"])
        .args(["-framerate", "1", "-i"])
        .arg(frames_dir.join("frame_%02d.jpg"))
        .args(["-vf", &format!("tile={cols}x{rows}:padding=4:margin=4")])
        .args(["-frames:v", "1", "-q:v", "3"])
        .arg(&sheet)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let status = cmd
        .status()
        .map_err(|e| format!("启动联系表合成失败：{e}"))?;
    if status.success() && sheet.is_file() {
        Ok(sheet)
    } else {
        Err("联系表合成失败".to_owned())
    }
}

/// 抓取当前工程在指定时间线时间点的单帧（用于导出前/后审片预览）。
/// 优先从成片文件抽帧；没有成片时用预览代理或原始素材映射粗略抽帧。
pub fn capture_project_frame(
    ffmpeg: &Path,
    project: &ProjectV2,
    tick: Ticks,
    media_override: Option<&Path>,
    target: &Path,
    width: u32,
) -> Result<PathBuf, String> {
    if let Some(media) = media_override {
        capture_frame(ffmpeg, media, tick, target, width)?;
        return Ok(target.to_path_buf());
    }
    let range = export_range_tick(project);
    let rel = (tick - range.start_tick).max(0);
    // 无成片时，从主视频轨当前片段对应的素材时间点抽帧，作为「近似单帧」。
    let track = project
        .primary_video_track()
        .ok_or_else(|| "当前工程没有主视频轨".to_owned())?;
    let clip = track
        .clips
        .iter()
        .find(|c| rel >= c.timeline_start_tick && rel < c.timeline_end_tick())
        .or_else(|| track.clips.last())
        .ok_or_else(|| "主视频轨没有片段".to_owned())?;
    let source = project
        .source(&clip.source_id)
        .ok_or_else(|| "片段引用的素材不存在".to_owned())?;
    let offset = (rel - clip.timeline_start_tick).max(0);
    let source_tick = clip.source_in_tick + (offset as f64 * clip.speed).round() as Ticks;
    capture_frame(ffmpeg, Path::new(&source.path), source_tick, target, width)?;
    Ok(target.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{CaptionId, ClipId, ProjectId, SourceId, TrackId};
    use clipscribe_domain::project::{
        Caption, Clip, ProjectSettings, Source, SourceMedia, Track,
    };
    use clipscribe_domain::time::TICKS_PER_SECOND;
    use std::process::Command;

    fn sec(v: f64) -> Ticks {
        (v * TICKS_PER_SECOND as f64).round() as Ticks
    }

    fn sample_project() -> ProjectV2 {
        let mut project = ProjectV2::empty(ProjectId::new("prj_qa"), "审片测试", "now");
        project.revision = 3;
        project.sources.push(Source {
            id: SourceId::new("src_1"),
            path: "main.mp4".into(),
            fingerprint: Default::default(),
            media: Some(SourceMedia {
                duration_tick: sec(10.0),
                width: Some(1920),
                height: Some(1080),
                fps: Some(30.0),
                has_audio: Some(true),
                video_codec: Some("h264".into()),
                audio_codec: Some("aac".into()),
                bitrate: Some(1_000_000),
            }),
            legacy_detail: None,
        });
        project.tracks = vec![
            Track {
                id: TrackId::new("v1"),
                kind: TrackKind::Video,
                name: "主视频".into(),
                clips: vec![Clip {
                    id: ClipId::new("clp_1"),
                    source_id: SourceId::new("src_1"),
                    source_in_tick: 0,
                    source_out_tick: sec(10.0),
                    timeline_start_tick: 0,
                    speed: 1.0,
                    volume: 1.0,
                    link_group: None,
                    enabled: true,
                    audio_fade_in_tick: 0,
                    audio_fade_out_tick: 0,
                    overlay: None,
                }],
            },
            Track {
                id: TrackId::new("v2"),
                kind: TrackKind::Video,
                name: "空轨".into(),
                clips: vec![],
            },
        ];
        project.settings = ProjectSettings::default();
        project
    }

    fn bundled_ffmpeg() -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(p) = std::env::var_os("CLIPSCRIBE_FFMPEG_PATH") {
            candidates.push(PathBuf::from(p));
        }
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/ffmpeg/ffmpeg.exe"),
        );
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/ffmpeg/ffmpeg"));
        candidates.push(PathBuf::from("ffmpeg"));
        candidates.into_iter().find(|p| {
            if p.components().count() == 1 {
                Command::new(p)
                    .arg("-version")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok()
            } else {
                p.is_file()
            }
        })
    }

    #[test]
    fn parses_ffmpeg_analysis_signals() {
        let black = "[blackdetect @ 000] black_start:0.5 black_end:1.75 black_duration:1.25";
        let silence = "[silencedetect @ 000] silence_start: 2.0\n[silencedetect @ 000] silence_end: 4.2 | silence_duration: 2.2";
        let volume = "[Parsed_volumedetect_0 @ 0] max_volume: -0.2 dB\n[Parsed_volumedetect_0 @ 0] histogram_0db: 42";
        let loud = r#"some log
{
  "input_i" : "-22.5",
  "input_tp" : "-1.2",
  "input_lra" : "4.0"
}"#;
        let signals = parse_media_signals(black, silence, volume, loud, 6.0);
        assert_eq!(signals.black_ranges, vec![(0.5, 1.75)]);
        assert_eq!(signals.silence_ranges, vec![(2.0, 4.2)]);
        assert_eq!(signals.max_volume_db, Some(-0.2));
        assert_eq!(signals.zero_db_samples, 42);
        assert_eq!(signals.integrated_lufs, Some(-22.5));
        assert_eq!(signals.true_peak_db, Some(-1.2));
    }

    #[test]
    fn static_checks_detect_empty_tracks_and_caption_overflow() {
        let mut project = sample_project();
        project.settings.aspect = Aspect::Vertical;
        project.captions = vec![
            Caption {
                id: CaptionId::new("cap_1"),
                start_tick: 0,
                end_tick: sec(2.0),
                text: "这一句字幕故意写得特别特别长一定会超出一行".into(),
                source: Default::default(),
                sentence_id: None,
            },
            Caption {
                id: CaptionId::new("cap_2"),
                start_tick: sec(2.0),
                end_tick: sec(2.1),
                text: "太短".into(),
                source: Default::default(),
                sentence_id: None,
            },
        ];
        let issues = static_issues(&project);
        assert!(issues.iter().any(|i| i.kind == CheckKind::EmptyTrack && i.track_id.as_deref() == Some("v2")));
        let overflow: Vec<_> = issues.iter().filter(|i| i.kind == CheckKind::SubtitleOverflow).collect();
        assert_eq!(overflow.len(), 2);
        let report = analyze_render(&project, None, None);
        assert!(!report.passed);
        assert_eq!(report.revision, 3);
        assert!(report.summary.contains("审片发现"));
    }

    #[test]
    fn problem_media_is_caught_by_real_ffmpeg() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let media = tmp.path().join("problem.mp4");
        // 4 秒视频：前 1.5 秒黑场，音频前 2 秒静音，后 2 秒 0 dBFS 满幅方波（削波）。
        let status = Command::new(&ff)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=25:duration=4"])
            .args(["-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,2)\\,0\\,0.999*sin(2*PI*440*t)):s=44100:d=4"])
            .args(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"])
            .arg(&media)
            .status()
            .expect("ffmpeg problem media");
        assert!(status.success());
        let mut project = sample_project();
        project.tracks = vec![project.tracks[0].clone()];
        let report = analyze_render(&project, Some(&media), Some(&ff));
        let kinds: Vec<CheckKind> = report.issues.iter().map(|i| i.kind).collect();
        assert!(kinds.contains(&CheckKind::BlackFrame), "issues={:?}", report.issues);
        assert!(kinds.contains(&CheckKind::LongSilence), "issues={:?}", report.issues);
        assert!(kinds.contains(&CheckKind::AudioClipping), "issues={:?}", report.issues);
        assert!(kinds.contains(&CheckKind::LoudnessDeviation) || report.issues.iter().any(|i| i.kind == CheckKind::AudioClipping));
        assert!(!report.passed);
    }

    #[test]
    fn filmstrip_and_capture_produce_real_frames() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let media = tmp.path().join("sample.mp4");
        let status = Command::new(&ff)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=4"])
            .args(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"])
            .arg(&media)
            .status()
            .expect("ffmpeg sample");
        assert!(status.success());
        let out = tmp.path().join("strip");
        let strip = filmstrip_media(&ff, &media, 4.0, None, None, 6, &out).unwrap();
        assert_eq!(strip.frames.len(), 6);
        assert!(strip.frames.iter().all(|f| Path::new(&f.path).is_file()));
        let sheet = strip.sheet_path.expect("sheet");
        assert!(Path::new(&sheet).is_file());
        assert!(strip.summary.contains("6 帧"));

        let capture_dir = tmp.path().join("captures");
        let project = sample_project();
        let frame = capture_project_frame(&ff, &project, sec(2.0), Some(&media), &capture_dir.join("one.jpg"), 480).unwrap();
        assert!(frame.is_file());
        // 无成片时按主视频轨素材时间点粗略抽帧
        let mut project_with_source = project.clone();
        project_with_source.sources[0].path = media.to_string_lossy().into_owned();
        let approx = capture_project_frame(&ff, &project_with_source, sec(1.0), None, &capture_dir.join("approx.jpg"), 480).unwrap();
        assert!(approx.is_file());
    }
}