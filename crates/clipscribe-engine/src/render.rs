//! 成片渲染：按旧 Electron 基线生成 ASS 样式字幕、模糊背景、1080p 画布与质量预设，
//! 通过 FFmpeg filter_complex 一次完成裁剪、变速、拼接、画幅、淡入淡出、字幕烧录与编码。

use crate::plan::{build_render_plan, quality_preset, Canvas, RenderPlan};
use clipscribe_core::native as n;
use clipscribe_domain::error::{AppError, ErrorCode, Result};
use clipscribe_domain::project::{Aspect, ProjectV2};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use ts_rs::TS;

pub const RENDER_TIMEOUT: Duration = Duration::from_secs(4 * 3600);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Mp4,
    Mp3,
    M4a,
    Wav,
}

impl ExportFormat {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mp4" => Ok(Self::Mp4),
            "mp3" => Ok(Self::Mp3),
            "m4a" => Ok(Self::M4a),
            "wav" => Ok(Self::Wav),
            other => Err(AppError::invalid(format!("不支持的导出格式：{other}"))
                .with_hint("支持 mp4、mp3、m4a、wav")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Wav => "wav",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderOutcome {
    pub path: String,
    pub bytes: u64,
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub has_audio: bool,
}

/// 数字格式化：最多 6 位小数并去掉尾部 0，供 FFmpeg 滤镜字符串使用。
pub fn fmt_num(value: f64) -> String {
    let mut s = format!("{value:.6}");
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s == "-0" || s.is_empty() {
        "0".to_owned()
    } else {
        s
    }
}

/// 与旧 `buildAudioFilters` 对齐：先音量，再 atempo 链（0.25–3.0 拆成多级）。
pub fn build_audio_filters(speed: f64, volume: f64) -> Vec<String> {
    let mut af = Vec::new();
    if (volume - 1.0).abs() > 1e-9 {
        af.push(format!("volume={}", fmt_num(volume)));
    }
    if (speed - 1.0).abs() > 1e-9 {
        if speed < 0.5 {
            af.push("atempo=0.5".to_owned());
            af.push(format!("atempo={}", fmt_num(speed * 2.0)));
        } else if speed > 2.0 {
            af.push("atempo=2".to_owned());
            af.push(format!("atempo={}", fmt_num(speed / 2.0)));
        } else {
            af.push(format!("atempo={}", fmt_num(speed)));
        }
    }
    af
}

/// 与旧 `videoFilter` 对齐：画幅/模糊背景/偶数化 + 淡入淡出 + ASS 字幕烧录。
///
/// 注意 blur 分支本身是由分号分隔的多条链（split→scale→overlay），其余滤镜用逗号接在末尾。
pub fn build_video_filter(plan: &RenderPlan, has_subtitles: bool) -> String {
    let mut filters: Vec<String> = Vec::new();
    let w = plan.canvas.width;
    let h = plan.canvas.height;
    if plan.aspect != Aspect::Origin {
        let dims = format!("{w}:{h}");
        if plan.blurred_background {
            filters.push(format!(
                "split=2[bg][fg];[bg]scale={dims}:force_original_aspect_ratio=increase,crop={dims},gblur=sigma=28[blur];[fg]scale={dims}:force_original_aspect_ratio=decrease[front];[blur][front]overlay=(W-w)/2:(H-h)/2"
            ));
        } else if plan.aspect == Aspect::Square {
            filters.push(format!(
                "scale={dims}:force_original_aspect_ratio=decrease,pad={dims}:(ow-iw)/2:(oh-ih)/2"
            ));
        } else {
            filters.push(format!(
                "scale={dims}:force_original_aspect_ratio=increase,crop={dims}"
            ));
        }
        filters.push("setsar=1".to_owned());
    } else if plan.media.width % 2 != 0 || plan.media.height % 2 != 0 {
        filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_owned());
    }
    if plan.fade_in > 0.0 {
        filters.push(format!(
            "fade=t=in:st=0:d={}",
            fmt_num(plan.fade_in.min(plan.output_duration))
        ));
    }
    if plan.fade_out > 0.0 {
        let d = plan.fade_out.min(plan.output_duration);
        let start = (plan.output_duration - plan.fade_out).max(0.0);
        filters.push(format!("fade=t=out:st={}:d={}", fmt_num(start), fmt_num(d)));
    }
    if has_subtitles {
        filters.push("subtitles=track.ass:charenc=UTF-8".to_owned());
    }
    filters.join(",")
}

fn video_trim_chain(seg: &crate::plan::PlanSegment) -> String {
    let pts = if (seg.speed - 1.0).abs() > 1e-9 {
        format!("setpts=(PTS-STARTPTS)/{}", fmt_num(seg.speed))
    } else {
        "setpts=PTS-STARTPTS".to_owned()
    };
    format!(
        "trim=start={}:end={},{}",
        fmt_num(seg.source_start),
        fmt_num(seg.source_end),
        pts
    )
}

fn audio_trim_chain(seg: &crate::plan::PlanSegment) -> String {
    let mut chain = format!(
        "atrim=start={}:end={},asetpts=PTS-STARTPTS",
        fmt_num(seg.source_start),
        fmt_num(seg.source_end)
    );
    for f in build_audio_filters(seg.speed, seg.volume) {
        chain.push(',');
        chain.push_str(&f);
    }
    chain
}

/// 构建 filter_complex 字符串。`include_video` / `include_audio` 决定输出哪些流。
pub fn build_filter_complex(
    plan: &RenderPlan,
    include_video: bool,
    include_audio: bool,
    has_subtitles: bool,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if include_video {
        let mut inputs = String::new();
        for (i, seg) in plan.video_segments.iter().enumerate() {
            parts.push(format!("[0:v:0]{}[v{i}]", video_trim_chain(seg)));
            inputs.push_str(&format!("[v{i}]"));
        }
        parts.push(format!(
            "{inputs}concat=n={}:v=1:a=0[vc]",
            plan.video_segments.len()
        ));
        let vf = build_video_filter(plan, has_subtitles);
        let vf = if vf.is_empty() { "null".to_owned() } else { vf };
        parts.push(format!("[vc]{vf}[vout]"));
    }
    if include_audio {
        let mut inputs = String::new();
        for (i, seg) in plan.audio_segments.iter().enumerate() {
            parts.push(format!("[0:a:0]{}[a{i}]", audio_trim_chain(seg)));
            inputs.push_str(&format!("[a{i}]"));
        }
        parts.push(format!(
            "{inputs}concat=n={}:v=0:a=1[aout]",
            plan.audio_segments.len()
        ));
    }
    parts.join(";")
}

fn cancelled_error() -> AppError {
    AppError::new(ErrorCode::Cancelled, "导出已取消")
}

fn parse_out_time(raw: &str) -> Option<f64> {
    if raw.is_empty() || raw == "N/A" || raw.starts_with('-') {
        return None;
    }
    let mut parts = raw.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(h * 3600.0 + m * 60.0 + s)
}

/// 运行 FFmpeg 并把 `-progress pipe:1` 的出片时间换算成 0–99 的单调进度回调。
pub(crate) fn run_ffmpeg(
    command: &mut Command,
    expected_duration: f64,
    cancel: &AtomicBool,
    timeout: Duration,
    on_progress: &mut dyn FnMut(u8),
) -> Result<()> {
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled_error());
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::new(ErrorCode::Ffmpeg, format!("启动 FFmpeg 失败：{e}")))?;
    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");

    let (tx, rx) = mpsc::channel::<f64>();
    let stdout_thread = thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut out_us: Option<f64> = None;
        let mut out_time: Option<f64> = None;
        for line in reader.lines().map_while(std::result::Result::ok) {
            let line = line.trim();
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let (key, value) = (key.trim(), value.trim());
            match key {
                "out_time_us" | "out_time_ms" => {
                    if value != "N/A" {
                        if let Ok(us) = value.parse::<f64>() {
                            if us >= 0.0 {
                                out_us = Some(us / 1_000_000.0);
                            }
                        }
                    }
                }
                "out_time" => {
                    if let Some(sec) = parse_out_time(value) {
                        out_time = Some(sec);
                    }
                }
                "progress" => {
                    if let Some(sec) = out_us.or(out_time) {
                        let _ = tx.send(sec);
                    }
                    out_us = None;
                    out_time = None;
                }
                _ => {}
            }
        }
    });
    let stderr_thread = thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut tail: Vec<u8> = Vec::new();
        let mut buf = [0u8; 2048];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    tail.extend_from_slice(&buf[..n]);
                    if tail.len() > 4000 {
                        let drop_n = tail.len() - 2000;
                        tail.drain(..drop_n);
                    }
                }
            }
        }
        String::from_utf8_lossy(&tail).trim().to_owned()
    });

    let started = Instant::now();
    let mut last_pct: u8 = 0;
    let mut failure: Option<AppError> = None;
    let mut exit_status = None;

    let drain = |rx: &mpsc::Receiver<f64>, last_pct: &mut u8, on_progress: &mut dyn FnMut(u8)| {
        while let Ok(secs) = rx.try_recv() {
            if expected_duration > 0.0 {
                let pct = ((secs / expected_duration) * 100.0).clamp(0.0, 99.0) as u8;
                if pct > *last_pct {
                    *last_pct = pct;
                    on_progress(pct);
                }
            }
        }
    };

    loop {
        if cancel.load(Ordering::Acquire) {
            let _ = child.kill();
            failure = Some(cancelled_error());
            break;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            failure = Some(AppError::new(ErrorCode::Ffmpeg, "媒体处理超时"));
            break;
        }
        drain(&rx, &mut last_pct, on_progress);
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_status = Some(status);
                break;
            }
            Ok(None) => thread::sleep(Duration::from_millis(35)),
            Err(e) => {
                let _ = child.kill();
                failure = Some(AppError::new(
                    ErrorCode::Ffmpeg,
                    format!("等待 FFmpeg 退出失败：{e}"),
                ));
                break;
            }
        }
    }

    let _ = stdout_thread.join();
    let tail = stderr_thread.join().unwrap_or_default();
    if failure.is_none() {
        drain(&rx, &mut last_pct, on_progress);
    }
    if let Some(err) = failure {
        let _ = child.wait();
        return Err(err);
    }
    let status = exit_status.expect("status set on success path");
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled_error());
    }
    if !status.success() {
        let tail = if tail.is_empty() {
            format!("FFmpeg 退出码 {status}")
        } else {
            tail
        };
        return Err(AppError::new(
            ErrorCode::Ffmpeg,
            format!("FFmpeg 渲染失败：{tail}"),
        ));
    }
    Ok(())
}

/// 导出前自检：段数上限、字幕×片段上限、画布偶数尺寸。
pub fn validate_render_plan(plan: &RenderPlan, target: &Path) -> Result<()> {
    if target.as_os_str().is_empty() {
        return Err(AppError::invalid("输出路径为空"));
    }
    if plan.video_segments.len() > 128 {
        return Err(AppError::invalid(format!(
            "成片片段数 {} 超过上限 128",
            plan.video_segments.len()
        )));
    }
    if plan.audio_segments.len() > 128 {
        return Err(AppError::invalid(format!(
            "音频片段数 {} 超过上限 128",
            plan.audio_segments.len()
        )));
    }
    if plan.cues.len().saturating_mul(plan.video_segments.len()) > 2_000_000 {
        return Err(AppError::invalid(
            "字幕与片段组合数量超过导出上限（2,000,000）",
        ));
    }
    if plan.canvas.width == 0
        || plan.canvas.height == 0
        || plan.canvas.width % 2 != 0
        || plan.canvas.height % 2 != 0
    {
        return Err(AppError::invalid(format!(
            "输出画布尺寸无效：{}x{}",
            plan.canvas.width, plan.canvas.height
        )));
    }
    if !plan.output_duration.is_finite() || plan.output_duration <= 0.0 {
        return Err(AppError::invalid("成片时长无效"));
    }
    Ok(())
}

/// 导出后探测校验（在临时文件上执行，失败时不触碰目标文件）。
fn verify_render_output(
    ffmpeg: &Path,
    file: &Path,
    plan: &RenderPlan,
    format: ExportFormat,
    include_video: bool,
    include_audio: bool,
) -> Result<()> {
    verify_output_expect(
        ffmpeg,
        file,
        plan.output_duration,
        include_video.then_some(plan.canvas),
        format,
        include_video,
        include_audio,
        0.1,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn verify_output_expect(
    ffmpeg: &Path,
    file: &Path,
    expected_duration: f64,
    canvas: Option<Canvas>,
    format: ExportFormat,
    include_video: bool,
    include_audio: bool,
    tolerance: f64,
) -> Result<()> {
    let info = n::probe(ffmpeg, file).map_err(|e| {
        AppError::new(
            ErrorCode::RenderVerify,
            format!("无法探测导出文件：{e}"),
        )
    })?;
    let verify_err = |message: String, details: serde_json::Value| {
        AppError::new(ErrorCode::RenderVerify, message).with_details(details)
    };
    if (info.duration - expected_duration).abs() > tolerance {
        return Err(verify_err(
            format!(
                "导出时长与计划相差超过 {tolerance} 秒：计划 {:.3}s，实际 {:.3}s",
                expected_duration, info.duration
            ),
            serde_json::json!({
                "format": format.as_str(),
                "expectedDuration": expected_duration,
                "actualDuration": info.duration,
                "tolerance": tolerance,
            }),
        ));
    }
    if include_video {
        if info.video_codec.is_empty() {
            return Err(verify_err("导出结果缺少视频流".into(), serde_json::json!({ "format": format.as_str() })));
        }
        let Some(canvas) = canvas else {
            return Err(verify_err("缺少期望画布尺寸".into(), serde_json::json!({ "format": format.as_str() })));
        };
        if info.width != canvas.width || info.height != canvas.height {
            return Err(verify_err(
                format!(
                    "导出分辨率与计划不一致：计划 {}x{}，实际 {}x{}",
                    canvas.width, canvas.height, info.width, info.height
                ),
                serde_json::json!({
                    "format": format.as_str(),
                    "expectedWidth": canvas.width,
                    "expectedHeight": canvas.height,
                    "actualWidth": info.width,
                    "actualHeight": info.height,
                }),
            ));
        }
    } else if !info.video_codec.is_empty() {
        return Err(verify_err(
            "音频导出结果中出现了意外的视频流".into(),
            serde_json::json!({ "format": format.as_str(), "videoCodec": info.video_codec }),
        ));
    }
    if info.has_audio != include_audio {
        return Err(verify_err(
            format!(
                "导出音频流与计划不一致：计划 {}，实际 {}",
                if include_audio { "有音轨" } else { "无音轨" },
                if info.has_audio { "有音轨" } else { "无音轨" }
            ),
            serde_json::json!({
                "format": format.as_str(),
                "expectedAudio": include_audio,
                "actualAudio": info.has_audio,
            }),
        ));
    }
    Ok(())
}

fn normalized_key(path: &Path) -> Option<String> {
    let abs = if path.exists() {
        std::fs::canonicalize(path).ok()?
    } else {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let canonical_parent = std::fs::canonicalize(parent).ok()?;
        canonical_parent.join(path.file_name()?)
    };
    let s = abs.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        Some(s.to_lowercase())
    }
    #[cfg(not(windows))]
    {
        Some(s)
    }
}

fn same_target(source: &Path, target: &Path) -> bool {
    match (normalized_key(source), normalized_key(target)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// 把 `ProjectV2` 渲染到 `target`，通过 `on_progress` 报告 0–100 的进度。
pub fn render_project<F: FnMut(u8)>(
    ffmpeg: &Path,
    project: &ProjectV2,
    target: &Path,
    format: ExportFormat,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<RenderOutcome> {
    if crate::multitrack::requires_multitrack(project) {
        return crate::multitrack::render_project_multitrack(
            ffmpeg,
            project,
            target,
            format,
            cancel,
            &mut on_progress,
        );
    }
    let plan = build_render_plan(ffmpeg, project)?;
    validate_render_plan(&plan, target)?;

    // 格式相关的前置校验。
    let include_video = format == ExportFormat::Mp4;
    if include_video {
        if plan.media.video_codec.is_empty() {
            return Err(AppError::new(
                ErrorCode::UnsupportedMedia,
                "素材没有视频轨道，无法导出 MP4",
            ));
        }
        if plan.video_segments.is_empty() {
            return Err(AppError::new(
                ErrorCode::EmptySequence,
                "当前导出范围内没有视频片段",
            ));
        }
    } else {
        if !plan.media.has_audio {
            return Err(AppError::new(
                ErrorCode::UnsupportedMedia,
                "素材没有音频轨道，无法导出音频",
            ));
        }
        if plan.audio_segments.is_empty() {
            return Err(AppError::new(
                ErrorCode::EmptySequence,
                "当前导出范围内没有可导出的对白音轨",
            ));
        }
    }
    let include_audio = if include_video {
        plan.will_have_audio()
    } else {
        true
    };

    if target.as_os_str().is_empty() {
        return Err(AppError::invalid("输出路径为空"));
    }
    if same_target(&plan.source_path, target) {
        return Err(AppError::invalid("导出位置不能与原片相同"));
    }
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;

    let preset = quality_preset(plan.quality);
    let work = tempfile::tempdir().map_err(|e| {
        AppError::new(ErrorCode::Io, format!("创建渲染临时目录失败：{e}"))
    })?;

    let has_subtitles = include_video && !plan.cues.is_empty();
    if has_subtitles {
        let ass_path = work.path().join("track.ass");
        std::fs::write(&ass_path, plan.to_ass()).map_err(|e| {
            AppError::new(ErrorCode::Io, format!("写入字幕临时文件失败：{e}"))
        })?;
    }

    let graph = build_filter_complex(&plan, include_video, include_audio, has_subtitles);
    let mut command = n::ffmpeg(ffmpeg);
    command.current_dir(work.path());
    command.args(["-loglevel", "error", "-progress", "pipe:1"]);
    n::add_input(&mut command, &plan.source_path);
    command.arg("-filter_complex").arg(&graph);

    if include_video {
        command.args(["-map", "[vout]"]);
        if include_audio {
            command.args(["-map", "[aout]", "-c:a", "aac", "-b:a", preset.abr]);
        } else {
            command.arg("-an");
        }
        command.args([
            "-c:v",
            "libx264",
            "-preset",
            preset.preset,
            "-crf",
            &preset.crf.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ]);
    } else {
        command.args(["-map", "[aout]", "-vn", "-sn", "-dn"]);
        match format {
            ExportFormat::Mp3 => {
                command.args(["-c:a", "libmp3lame", "-b:a", preset.abr]);
            }
            ExportFormat::M4a => {
                command.args(["-c:a", "aac", "-b:a", preset.abr, "-movflags", "+faststart"]);
            }
            ExportFormat::Wav => {
                command.args(["-c:a", "pcm_s16le"]);
            }
            ExportFormat::Mp4 => unreachable!(),
        }
    }

    let temp = tempfile::Builder::new()
        .prefix(".clipscribe-render-")
        .suffix(&format!(".{}", format.as_str()))
        .tempfile_in(parent)
        .map_err(|e| AppError::new(ErrorCode::Io, format!("创建输出临时文件失败：{e}")))?;
    command.arg("-y").arg(temp.path());

    on_progress(0);
    run_ffmpeg(
        &mut command,
        plan.output_duration,
        cancel,
        RENDER_TIMEOUT,
        &mut on_progress,
    )?;

    let bytes = temp
        .as_file()
        .metadata()
        .map_err(|e| AppError::new(ErrorCode::Io, format!("读取输出信息失败：{e}")))?
        .len();
    if bytes == 0 {
        return Err(AppError::new(
            ErrorCode::RenderVerify,
            "FFmpeg 输出为空，目标文件未被修改",
        ));
    }
    // 在临时文件上做导出后探测，校验失败时临时文件随 TempFile 自动清理，原目标不受影响。
    verify_render_output(ffmpeg, temp.path(), &plan, format, include_video, include_audio)?;
    temp.as_file().sync_all()?;
    temp.persist(target).map_err(|e| {
        AppError::new(ErrorCode::Io, format!("输出文件落盘失败：{}", e.error))
    })?;
    on_progress(100);

    Ok(RenderOutcome {
        path: target.to_string_lossy().into_owned(),
        bytes,
        duration_seconds: plan.output_duration,
        width: if include_video { plan.canvas.width } else { 0 },
        height: if include_video { plan.canvas.height } else { 0 },
        format: format.as_str().to_owned(),
        has_audio: include_audio,
    })
}

/// 生成默认的临时渲染目标路径（供调用方/测试参考）。
pub fn default_render_target(dir: &Path, stem: &str, format: ExportFormat) -> PathBuf {
    dir.join(format!("{stem}.{}", format.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ass::AssCue;
    use crate::plan::{Canvas, PlanSegment};
    use clipscribe_core::native::MediaInfo;
    use clipscribe_domain::ids::{ClipId, ProjectId, SourceId};
    use clipscribe_domain::project::{
        Caption, CaptionSource, CaptionStyle, Clip, ProjectSettings, Quality, Source,
        SourceFingerprint, SourceMedia,
    };
    use clipscribe_domain::time::{from_secs_f64, Ticks};
    use std::process::Command as Proc;

    fn sec(n: f64) -> i64 {
        from_secs_f64(n).unwrap()
    }

    fn mock_plan() -> RenderPlan {
        RenderPlan {
            source_path: PathBuf::from("D:/media/input.mp4"),
            media: MediaInfo {
                duration: 10.0,
                width: 641,
                height: 361,
                fps: 25.0,
                bitrate: 1000,
                has_audio: true,
                video_codec: "h264".into(),
                audio_codec: "aac".into(),
            },
            aspect: Aspect::Vertical,
            blurred_background: true,
            quality: Quality::High,
            canvas: Canvas { width: 1080, height: 1920 },
            video_segments: vec![PlanSegment {
                source_start: 0.0,
                source_end: 2.0,
                timeline_start_tick: 0,
                timeline_end_tick: sec(2.0),
                speed: 1.0,
                volume: 1.0,
            }],
            audio_segments: vec![PlanSegment {
                source_start: 0.0,
                source_end: 2.0,
                timeline_start_tick: 0,
                timeline_end_tick: sec(2.0),
                speed: 1.0,
                volume: 1.0,
            }],
            export_scope: clipscribe_domain::time::TickRange::new(0, sec(2.0)),
            output_duration: 2.0,
            fade_in: 0.2,
            fade_out: 0.3,
            caption_style: CaptionStyle::default(),
            cues: vec![AssCue { index: 1, start: 0.1, end: 0.9, text: "测试".into() }],
        }
    }

    #[test]
    fn format_parsing_accepts_known_and_rejects_unknown() {
        for (raw, expected) in [
            ("mp4", ExportFormat::Mp4),
            ("MP3", ExportFormat::Mp3),
            (" m4a ", ExportFormat::M4a),
            ("wav", ExportFormat::Wav),
        ] {
            assert_eq!(ExportFormat::parse(raw).unwrap(), expected);
            assert_eq!(expected.as_str(), raw.trim().to_ascii_lowercase());
        }
        assert_eq!(ExportFormat::parse("mov").unwrap_err().code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn number_formatting_is_compact_and_stable() {
        assert_eq!(fmt_num(0.0), "0");
        assert_eq!(fmt_num(-0.0), "0");
        assert_eq!(fmt_num(2.5), "2.5");
        assert_eq!(fmt_num(1.25), "1.25");
        assert_eq!(fmt_num(0.050000), "0.05");
        assert_eq!(fmt_num(1.2345678), "1.234568");
    }

    #[test]
    fn audio_filter_chain_matches_legacy_tempo_rules() {
        assert!(build_audio_filters(1.0, 1.0).is_empty());
        assert_eq!(build_audio_filters(1.0, 0.5), vec!["volume=0.5"]);
        assert_eq!(build_audio_filters(1.5, 1.0), vec!["atempo=1.5"]);
        assert_eq!(build_audio_filters(2.0, 1.0), vec!["atempo=2"]);
        assert_eq!(
            build_audio_filters(0.25, 0.8),
            vec!["volume=0.8", "atempo=0.5", "atempo=0.5"]
        );
        assert_eq!(
            build_audio_filters(3.0, 1.0),
            vec!["atempo=2", "atempo=1.5"]
        );
    }

    #[test]
    fn video_filter_blur_and_fades_and_subtitles() {
        let plan = mock_plan();
        let vf = build_video_filter(&plan, true);
        assert!(vf.starts_with(
            "split=2[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=28[blur];[fg]scale=1080:1920:force_original_aspect_ratio=decrease[front];[blur][front]overlay=(W-w)/2:(H-h)/2,setsar=1,fade=t=in:st=0:d=0.2,fade=t=out:st=1.7:d=0.3,subtitles=track.ass:charenc=UTF-8"
        ));
        let mut no_blur = mock_plan();
        no_blur.blurred_background = false;
        no_blur.aspect = Aspect::Square;
        no_blur.canvas = Canvas { width: 1080, height: 1080 };
        no_blur.fade_in = 0.0;
        no_blur.fade_out = 0.0;
        assert_eq!(
            build_video_filter(&no_blur, false),
            "scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1080:(ow-iw)/2:(oh-ih)/2,setsar=1"
        );
        let mut crop = mock_plan();
        crop.blurred_background = false;
        crop.aspect = Aspect::Horizontal;
        crop.canvas = Canvas { width: 1920, height: 1080 };
        crop.fade_in = 0.0;
        crop.fade_out = 0.0;
        assert_eq!(
            build_video_filter(&crop, false),
            "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1"
        );
        let mut origin = mock_plan();
        origin.aspect = Aspect::Origin;
        origin.fade_in = 0.0;
        origin.fade_out = 0.0;
        assert_eq!(
            build_video_filter(&origin, false),
            "scale=trunc(iw/2)*2:trunc(ih/2)*2"
        );
        origin.media.width = 640;
        origin.media.height = 360;
        assert_eq!(build_video_filter(&origin, false), "");
    }

    #[test]
    fn filter_complex_contains_video_audio_and_maps() {
        let plan = mock_plan();
        let graph = build_filter_complex(&plan, true, true, true);
        assert!(graph.contains("[0:v:0]trim=start=0:end=2,setpts=PTS-STARTPTS[v0]"));
        assert!(graph.contains("[v0]concat=n=1:v=1:a=0[vc]"));
        assert!(graph.contains("[vc]split=2[bg][fg];"));
        assert!(graph.contains("subtitles=track.ass:charenc=UTF-8[vout]"));
        assert!(graph.contains("[0:a:0]atrim=start=0:end=2,asetpts=PTS-STARTPTS[a0]"));
        assert!(graph.contains("[a0]concat=n=1:v=0:a=1[aout]"));
        let audio_only = build_filter_complex(&plan, false, true, false);
        assert!(!audio_only.contains("[vout]"));
        assert!(audio_only.contains("[aout]"));
    }

    #[test]
    fn progress_time_parser_handles_formats() {
        assert_eq!(parse_out_time("00:00:01.500000"), Some(1.5));
        assert_eq!(parse_out_time("01:02:03.25"), Some(3723.25));
        assert_eq!(parse_out_time("N/A"), None);
        assert_eq!(parse_out_time("-00:00:01"), None);
        assert_eq!(parse_out_time("bad"), None);
    }

    // -----------------------------------------------------------------------
    // 真实 FFmpeg 集成测试（与 clipscribe-core 相同，Windows 使用仓库内置 ffmpeg）
    // -----------------------------------------------------------------------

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
            Some(n::canonical(&candidate).expect("resolve ffmpeg"))
        } else if cfg!(windows) {
            panic!("Missing bundled FFmpeg at {}", candidate.display());
        } else {
            eprintln!("Skipping FFmpeg engine integration test on non-Windows: {}", candidate.display());
            None
        }
    }

    fn make_project(source_path: &Path, duration: Ticks) -> ProjectV2 {
        let sid = SourceId::new("src_1");
        let mut p = ProjectV2::empty(ProjectId::new("prj_render"), "渲染测试", "2026-12-23T00:00:00Z");
        p.sources.push(Source {
            id: sid.clone(),
            path: source_path.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(duration)),
            legacy_detail: None,
        });
        // 两段重排 + 顺序拼接：源 2–3.5s 与 0–1s，总成片 2.5s。
        let mk = |id: &str, src: &str, a: Ticks, b: Ticks, start: Ticks, group: Option<&str>| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new(src),
            source_in_tick: a,
            source_out_tick: b,
            timeline_start_tick: start,
            speed: 1.0,
            volume: 1.0,
            link_group: group.map(str::to_owned),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        p.tracks[0].clips = vec![
            mk("v1", "src_1", sec(2.0), sec(3.5), 0, Some("g1")),
            mk("v2", "src_1", 0, sec(1.0), sec(1.5), Some("g2")),
        ];
        p.tracks[1].clips = vec![
            mk("a1", "src_1", sec(2.0), sec(3.5), 0, Some("g1")),
            mk("a2", "src_1", 0, sec(1.0), sec(1.5), Some("g2")),
        ];
        p.captions.push(Caption {
            id: clipscribe_domain::ids::CaptionId::new("c1"),
            start_tick: sec(0.2),
            end_tick: sec(1.2),
            text: "你好\n世界".into(),
            source: CaptionSource::Manual,
            sentence_id: None,
        });
        p.settings = ProjectSettings {
            aspect: Aspect::Vertical,
            blurred_background: true,
            quality: Quality::High,
            export_in_tick: None,
            export_out_tick: None,
            fade_in_tick: sec(0.2),
            fade_out_tick: sec(0.2),
            ..ProjectSettings::default()
        };
        p
    }

    #[test]
    fn actual_ffmpeg_render_mp4_and_m4a_with_progress() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("input.mp4");
        assert!(Proc::new(&ff)
            .args([
                "-v", "error",
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=4",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            ])
            .arg(&src)
            .status()
            .unwrap()
            .success());
        let info = n::probe(&ff, &src).unwrap();
        let project = make_project(&src, sec(info.duration));

        // 计划检查
        let plan = build_render_plan(&ff, &project).unwrap();
        assert_eq!(plan.canvas.width, 1080);
        assert_eq!(plan.canvas.height, 1920);
        assert_eq!(plan.output_duration, 2.5);
        assert_eq!(plan.video_segments.len(), 2);
        assert_eq!(plan.audio_segments.len(), 2);
        assert_eq!(plan.cues.len(), 1);
        assert!((plan.cues[0].start - 0.2).abs() < 1e-6);
        let ass = plan.to_ass();
        assert!(ass.contains("PlayResX: 1080\nPlayResY: 1920\n"));
        assert!(ass.contains("你好\\N世界"));

        // MP4 渲染
        let mp4 = tmp.path().join("out.mp4");
        let cancel = AtomicBool::new(false);
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let seen_clone = seen.clone();
        let outcome = render_project(&ff, &project, &mp4, ExportFormat::Mp4, &cancel, move |pct| {
            seen_clone.lock().unwrap().push(pct);
        })
        .unwrap();
        assert!(outcome.bytes > 1000);
        assert_eq!(outcome.width, 1080);
        assert_eq!(outcome.height, 1920);
        assert_eq!(outcome.format, "mp4");
        assert!(outcome.has_audio);
        assert!((outcome.duration_seconds - 2.5).abs() < 1e-6);
        let probed = n::probe(&ff, &mp4).unwrap();
        assert_eq!((probed.width, probed.height), (1080, 1920));
        assert!(probed.has_audio);
        assert!((probed.duration - 2.5).abs() < 0.3, "duration={}", probed.duration);
        let progress = seen.lock().unwrap().clone();
        assert_eq!(progress.first().copied(), Some(0));
        assert_eq!(progress.last().copied(), Some(100));
        assert!(progress.windows(2).all(|w| w[0] <= w[1]), "progress not monotonic: {progress:?}");

        // 原子失败保护：空序列导出失败后，原目标文件字节保持不变
        let before = std::fs::read(&mp4).unwrap();
        let mut empty = project.clone();
        empty.tracks[0].clips.clear();
        let err = render_project(&ff, &empty, &mp4, ExportFormat::Mp4, &cancel, |_| {}).unwrap_err();
        assert_eq!(err.code, ErrorCode::EmptySequence);
        assert_eq!(std::fs::read(&mp4).unwrap(), before);

        // 音频导出（M4A）
        let m4a = tmp.path().join("out.m4a");
        let outcome = render_project(&ff, &project, &m4a, ExportFormat::M4a, &cancel, |_| {}).unwrap();
        assert_eq!(outcome.width, 0);
        assert_eq!(outcome.height, 0);
        assert_eq!(outcome.format, "m4a");
        assert!(outcome.bytes > 500);
        let am = n::probe(&ff, &m4a).unwrap();
        assert!(am.has_audio);
        assert!(am.video_codec.is_empty());
        assert!((am.duration - 2.5).abs() < 0.3, "audio duration={}", am.duration);

        // 导出目标 = 原片 → 参数错误
        let err = render_project(&ff, &project, &src, ExportFormat::Mp4, &cancel, |_| {}).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn cancel_before_render_is_reported() {
        let cancel = AtomicBool::new(true);
        let plan = mock_plan();
        let mut cmd = Proc::new("ffmpeg-does-not-matter");
        cmd.arg("-version");
        let err = run_ffmpeg(
            &mut cmd,
            plan.output_duration,
            &cancel,
            Duration::from_secs(5),
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::Cancelled);
    }
}