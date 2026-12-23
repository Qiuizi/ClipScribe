//! Agent 2.0 素材理解：离线分析镜头切换、静音区间、响度与抽帧缩略图。
//! 全部只读，不修改工程；分析失败时返回空结果与 warning，不阻塞 AI 对话。

use clipscribe_domain::project::Source;
use clipscribe_domain::time::{from_secs_f64, to_secs, Ticks};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectScene {
    pub time_tick: Ticks,
    pub time_seconds: f64,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectSilence {
    pub start_tick: Ticks,
    pub end_tick: Ticks,
    pub duration_tick: Ticks,
    pub start_seconds: f64,
    pub end_seconds: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectLoudness {
    pub integrated_lufs: f64,
    pub true_peak_db: f64,
    pub lra: f64,
    pub target_lufs: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectThumbnail {
    pub time_tick: Ticks,
    pub time_seconds: f64,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInspect {
    pub source_id: String,
    pub path: String,
    pub duration_tick: Option<Ticks>,
    pub duration_seconds: f64,
    pub scenes: Vec<InspectScene>,
    pub silences: Vec<InspectSilence>,
    pub loudness: Option<InspectLoudness>,
    pub thumbnails: Vec<InspectThumbnail>,
    pub summary: String,
    pub warnings: Vec<String>,
}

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

fn run_analysis(ffmpeg: &Path, args: &[String]) -> Result<String, String> {
    let output = ffmpeg_command(ffmpeg)
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("启动 FFmpeg 失败：{e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    Ok(stderr.into_owned())
}

fn parse_scenes(stderr: &str) -> Vec<InspectScene> {
    let mut scenes = Vec::new();
    for line in stderr.lines() {
        let Some(idx) = line.find("lavfi.scd.time:") else {
            continue;
        };
        let rest = &line[idx + "lavfi.scd.time:".len()..];
        let time_text: String = rest
            .trim_start()
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        let Ok(seconds) = time_text.parse::<f64>() else {
            continue;
        };
        let score = line
            .find("lavfi.scd.score:")
            .and_then(|i| {
                let tail = &line[i + "lavfi.scd.score:".len()..];
                let text: String = tail
                    .trim_start()
                    .chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                    .collect();
                text.parse::<f64>().ok()
            })
            .unwrap_or(0.0);
        let tick = from_secs_f64(seconds).unwrap_or(0);
        scenes.push(InspectScene {
            time_tick: tick,
            time_seconds: (seconds * 1000.0).round() / 1000.0,
            score: (score * 100.0).round() / 100.0,
        });
    }
    scenes
}

fn parse_silences(stderr: &str, duration_seconds: f64) -> Vec<InspectSilence> {
    let mut out: Vec<InspectSilence> = Vec::new();
    let mut current: Option<f64> = None;
    let mut push = |start: f64, end: f64| {
        let start = start.max(0.0);
        let end = end.max(start);
        if end > start {
            let start_tick = from_secs_f64(start).unwrap_or(0);
            let end_tick = from_secs_f64(end).unwrap_or(0);
            out.push(InspectSilence {
                start_tick,
                end_tick,
                duration_tick: end_tick - start_tick,
                start_seconds: (start * 1000.0).round() / 1000.0,
                end_seconds: (end * 1000.0).round() / 1000.0,
            });
        }
    };
    for line in stderr.lines() {
        if let Some(idx) = line.find("silence_start:") {
            let rest = &line[idx + "silence_start:".len()..];
            let text: String = rest
                .trim_start()
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            if let Ok(v) = text.parse::<f64>() {
                current = Some(v.max(0.0));
            }
        } else if let Some(idx) = line.find("silence_end:") {
            let rest = &line[idx + "silence_end:".len()..];
            let text: String = rest
                .trim_start()
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            if let Ok(v) = text.parse::<f64>() {
                if let Some(start) = current.take() {
                    push(start, v);
                }
            }
        }
    }
    if let Some(start) = current {
        if duration_seconds > start {
            push(start, duration_seconds);
        }
    }
    out
}

fn parse_loudness(stderr: &str) -> Option<InspectLoudness> {
    let start = stderr.rfind('{')?;
    let end = stderr[start..].find('}')? + start;
    let json: Value = serde_json::from_str(&stderr[start..=end]).ok()?;
    let number = |key: &str| -> Option<f64> {
        json.get(key).and_then(|v| {
            v.as_f64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        })
    };
    let integrated = number("input_i")?;
    let true_peak = number("input_tp").unwrap_or(0.0);
    let lra = number("input_lra").unwrap_or(0.0);
    if !integrated.is_finite() {
        return None;
    }
    Some(InspectLoudness {
        integrated_lufs: (integrated * 10.0).round() / 10.0,
        true_peak_db: (true_peak * 10.0).round() / 10.0,
        lra: (lra * 10.0).round() / 10.0,
        target_lufs: -14.0,
    })
}

fn extract_thumbnails(
    ffmpeg: &Path,
    path: &Path,
    duration_seconds: f64,
    out_dir: &Path,
    count: u32,
    warnings: &mut Vec<String>,
) -> Vec<InspectThumbnail> {
    let count = count.clamp(1, 12);
    if std::fs::create_dir_all(out_dir).is_err() {
        warnings.push("无法创建缩略图缓存目录".to_owned());
        return Vec::new();
    }
    let mut out = Vec::new();
    for i in 0..count {
        let frac = (i as f64 + 0.5) / count as f64;
        let t = (duration_seconds * frac).clamp(0.0, (duration_seconds - 0.05).max(0.0));
        let target = out_dir.join(format!("thumb_{i}.jpg"));
        let mut cmd = ffmpeg_command(ffmpeg);
        cmd.args(["-loglevel", "error", "-y", "-ss", &format!("{t:.3}"), "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-2",
                "-q:v",
                "4",
            ])
            .arg(&target)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        if cmd.status().map(|s| s.success()).unwrap_or(false) && target.is_file() {
            let tick = from_secs_f64(t).unwrap_or(0);
            out.push(InspectThumbnail {
                time_tick: tick,
                time_seconds: (t * 1000.0).round() / 1000.0,
                path: target.to_string_lossy().into_owned(),
            });
        }
    }
    if out.is_empty() {
        warnings.push("未能抽取缩略图".to_owned());
    }
    out
}

/// 对一个素材做离线分析。`thumb_dir` 为空时不抽帧。
pub fn inspect_source(
    ffmpeg: &Path,
    source: &Source,
    thumb_dir: Option<&Path>,
    thumbnail_count: u32,
) -> MediaInspect {
    let path = PathBuf::from(&source.path);
    let duration_seconds = source
        .media
        .as_ref()
        .map(|m| to_secs(m.duration_tick))
        .filter(|d| *d > 0.0)
        .unwrap_or(0.0);
    let duration_tick = source.media.as_ref().map(|m| m.duration_tick);
    let is_image = clipscribe_core::native::is_image(&path);
    let mut warnings: Vec<String> = Vec::new();
    let mut scenes = Vec::new();
    let mut silences = Vec::new();
    let mut loudness = None;
    let mut thumbnails = Vec::new();

    if !path.is_file() {
        warnings.push("素材文件不存在或无法访问".to_owned());
    } else if is_image {
        warnings.push("图片素材没有镜头切换、静音或响度信息".to_owned());
    } else {
        let path_text = path.to_string_lossy().into_owned();
        if !duration_seconds.is_finite() || duration_seconds <= 0.0 {
            warnings.push("素材时长未知，部分分析结果可能不完整".to_owned());
        }
        // 镜头切换检测
        let scene_args: Vec<String> = vec![
            "-i".into(),
            path_text.clone(),
            "-vf".into(),
            "scdet=threshold=10".into(),
            "-an".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        match run_analysis(ffmpeg, &scene_args) {
            Ok(stderr) => scenes = parse_scenes(&stderr),
            Err(e) => warnings.push(format!("镜头检测失败：{e}")),
        }
        // 静音区间检测
        let silence_args: Vec<String> = vec![
            "-i".into(),
            path_text.clone(),
            "-af".into(),
            "silencedetect=noise=-35dB:d=0.5".into(),
            "-vn".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        match run_analysis(ffmpeg, &silence_args) {
            Ok(stderr) => {
                if stderr.contains("silence_start") || stderr.contains("silence_end") {
                    silences = parse_silences(&stderr, duration_seconds);
                } else if stderr.contains("does not contain any stream")
                    || stderr.contains("Output file does not contain any stream")
                {
                    warnings.push("素材没有音频轨道，跳过静音与响度分析".to_owned());
                }
            }
            Err(e) => warnings.push(format!("静音检测失败：{e}")),
        }
        // 响度分析
        let loudness_args: Vec<String> = vec![
            "-i".into(),
            path_text.clone(),
            "-af".into(),
            "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json".into(),
            "-vn".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ];
        match run_analysis(ffmpeg, &loudness_args) {
            Ok(stderr) => {
                loudness = parse_loudness(&stderr);
                if loudness.is_none() && !stderr.contains("no audio") {
                    warnings.push("没有解析到响度数据（素材可能没有音轨）".to_owned());
                }
            }
            Err(e) => warnings.push(format!("响度分析失败：{e}")),
        }
        if let Some(dir) = thumb_dir {
            thumbnails = extract_thumbnails(
                ffmpeg,
                &path,
                duration_seconds.max(1.0),
                dir,
                thumbnail_count,
                &mut warnings,
            );
        }
    }

    let mut summary = format!(
        "素材 {}：时长 {:.1}s，检测到 {} 个镜头切换、{} 段静音",
        source.id,
        duration_seconds,
        scenes.len(),
        silences.len()
    );
    if let Some(l) = &loudness {
        summary.push_str(&format!(
            "；整体响度 {:.1} LUFS（真峰值 {:.1} dBTP，LRA {:.1}）",
            l.integrated_lufs, l.true_peak_db, l.lra
        ));
    }
    summary.push('。');
    if !warnings.is_empty() {
        summary.push_str(&format!("提示：{}", warnings.join("；")));
    }
    MediaInspect {
        source_id: source.id.to_string(),
        path: source.path.clone(),
        duration_tick,
        duration_seconds: (duration_seconds * 1000.0).round() / 1000.0,
        scenes,
        silences,
        loudness,
        thumbnails,
        summary,
        warnings,
    }
}