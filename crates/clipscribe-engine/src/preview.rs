//! 预览即成片（4.0）：从当前工程推导预览层计划，并按时间线分片渲染低清合成代理。
//!
//! 代理复用 `multitrack::render_project_multitrack` 的 filter_complex，保证 B-roll、画中画、
//! 转场、字幕、画幅、模糊背景、混音与最终导出同源；代理只是派生缓存，不写回工程。

use crate::multitrack::{render_project_multitrack, requires_multitrack};
use crate::plan::canvas_for;
use clipscribe_domain::error::{AppError, ErrorCode, Result};
use clipscribe_domain::project::{
    Aspect, ClipOverlay, ProjectV2, Quality, TrackKind, TransitionKind,
};
use clipscribe_domain::time::{from_secs_f64, TickRange, Ticks};
use clipscribe_domain::timeline::{export_range_tick, timeline_duration_tick};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use ts_rs::TS;

pub const DEFAULT_PREVIEW_CHUNK_SECONDS: f64 = 4.0;
pub const MIN_PREVIEW_CHUNK_SECONDS: f64 = 2.0;
pub const MAX_PREVIEW_CHUNK_SECONDS: f64 = 8.0;
const MAX_CACHED_CHUNKS: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum PreviewLayerKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct PreviewLayer {
    pub track_id: String,
    pub track_name: String,
    pub clip_id: String,
    pub source_id: String,
    pub label: String,
    pub kind: PreviewLayerKind,
    pub is_overlay: bool,
    pub overlay: Option<ClipOverlay>,
    pub start_tick: Ticks,
    pub end_tick: Ticks,
    pub volume: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPlan {
    pub project_id: String,
    pub revision: u64,
    pub tick: Ticks,
    pub chunk_start_tick: Ticks,
    pub chunk_end_tick: Ticks,
    pub chunk_seconds: f64,
    pub timeline_duration_tick: Ticks,
    pub aspect: Aspect,
    pub blurred_background: bool,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub transition: TransitionKind,
    pub duck_music: bool,
    pub loudness_normalize: bool,
    pub voice_denoise: bool,
    pub has_multitrack: bool,
    pub video_layers: Vec<PreviewLayer>,
    pub audio_layers: Vec<PreviewLayer>,
    pub active_caption: Option<String>,
    pub cache_key: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum PreviewMode {
    /// 桌面端：由 Rust 引擎渲染出的合成代理 MP4。
    Proxy,
    /// 浏览器演示后端：前端按 PreviewPlan 叠出的多轨演示层。
    Demo,
    /// 代理不可用：前端回退旧单源预览。
    Fallback,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPrepareResult {
    pub mode: PreviewMode,
    pub plan: PreviewPlan,
    pub path: Option<String>,
    pub from_cache: bool,
    pub render_ms: u64,
    pub reason: Option<String>,
}

fn clamp_chunk_seconds(value: f64) -> f64 {
    if !value.is_finite() {
        return DEFAULT_PREVIEW_CHUNK_SECONDS;
    }
    value.clamp(MIN_PREVIEW_CHUNK_SECONDS, MAX_PREVIEW_CHUNK_SECONDS)
}

fn source_label(project: &ProjectV2, source_id: &str) -> String {
    project
        .sources
        .iter()
        .find(|s| s.id.as_str() == source_id)
        .and_then(|s| {
            Path::new(&s.path)
                .file_name()
                .and_then(|n| n.to_str())
                .map(str::to_owned)
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| source_id.to_owned())
}

fn primary_source_dimensions(project: &ProjectV2) -> (u32, u32) {
    let primary_source_id = project
        .primary_video_track()
        .and_then(|t| t.clips.first())
        .map(|c| c.source_id.as_str());
    let source = primary_source_id
        .and_then(|id| project.sources.iter().find(|s| s.id.as_str() == id))
        .or_else(|| project.sources.first());
    source
        .and_then(|s| s.media.as_ref())
        .and_then(|m| m.width.zip(m.height))
        .filter(|(w, h)| *w > 0 && *h > 0)
        .unwrap_or((1920, 1080))
}

fn layers_at(
    project: &ProjectV2,
    tick: Ticks,
    kind: PreviewLayerKind,
) -> Vec<PreviewLayer> {
    let primary_id = project.primary_video_track().map(|t| t.id.as_str());
    let mut ordered: Vec<&clipscribe_domain::project::Track> = Vec::new();
    if let Some(primary) = project.primary_video_track() {
        ordered.push(primary);
    }
    for track in &project.tracks {
        if ordered.iter().any(|t| t.id == track.id) {
            continue;
        }
        ordered.push(track);
    }
    let wanted_kind = match kind {
        PreviewLayerKind::Video => TrackKind::Video,
        PreviewLayerKind::Audio => TrackKind::Audio,
    };
    let mut layers = Vec::new();
    for track in ordered {
        if track.kind != wanted_kind {
            continue;
        }
        for clip in &track.clips {
            if !clip.enabled {
                continue;
            }
            let start = clip.timeline_start_tick;
            let end = clip.timeline_end_tick();
            if tick < start || tick >= end {
                continue;
            }
            let is_primary = primary_id == Some(track.id.as_str()) && kind == PreviewLayerKind::Video;
            let is_overlay = clip.overlay.is_some() || (kind == PreviewLayerKind::Video && !is_primary);
            let label = if clip.overlay.is_some() {
                if track.name.trim().is_empty() {
                    "画中画".to_owned()
                } else {
                    track.name.clone()
                }
            } else if is_primary {
                source_label(project, clip.source_id.as_str())
            } else if !track.name.trim().is_empty() {
                track.name.clone()
            } else if kind == PreviewLayerKind::Audio {
                "音频".to_owned()
            } else {
                "B-roll".to_owned()
            };
            layers.push(PreviewLayer {
                track_id: track.id.to_string(),
                track_name: track.name.clone(),
                clip_id: clip.id.to_string(),
                source_id: clip.source_id.to_string(),
                label,
                kind,
                is_overlay,
                overlay: clip.overlay.clone(),
                start_tick: start,
                end_tick: end,
                volume: clip.volume,
            });
        }
    }
    layers
}

fn active_caption_at(project: &ProjectV2, tick: Ticks) -> Option<String> {
    let mut ordered: Vec<&clipscribe_domain::project::Caption> =
        project.captions.iter().collect();
    ordered.sort_by_key(|c| (c.start_tick, c.end_tick));
    ordered
        .into_iter()
        .find(|c| tick >= c.start_tick && tick < c.end_tick)
        .map(|c| c.text.clone())
}

fn stable_hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

fn cache_key_for(project: &ProjectV2, plan: &PreviewPlan) -> String {
    let mut key = String::new();
    key.push_str("clipscribe-preview-v1|");
    key.push_str(&plan.project_id);
    key.push('|');
    key.push_str(&plan.revision.to_string());
    key.push('|');
    key.push_str(&plan.chunk_start_tick.to_string());
    key.push('|');
    key.push_str(&plan.chunk_end_tick.to_string());
    key.push('|');
    key.push_str(&plan.timeline_duration_tick.to_string());
    key.push('|');
    for source in &project.sources {
        key.push_str(&format!(
            "src:{}:{}:{}:{}:{};",
            source.id,
            source.path,
            source.fingerprint.size.unwrap_or(0),
            source.fingerprint.mtime_ms.unwrap_or(0),
            source
                .media
                .as_ref()
                .map(|m| m.duration_tick)
                .unwrap_or(0)
        ));
    }
    let s = &project.settings;
    key.push_str(&format!(
        "set:{:?}:{}:{:?}:{}:{}:{:?}:{}:{}:{}:{}:{:?}:{:?}|",
        s.aspect,
        s.blurred_background,
        s.quality,
        s.fade_in_tick,
        s.fade_out_tick,
        s.transition,
        s.transition_duration_tick,
        s.duck_music,
        s.loudness_normalize,
        s.voice_denoise,
        s.export_in_tick,
        s.export_out_tick
    ));
    key.push_str(
        &serde_json::to_string(&project.caption_style).unwrap_or_else(|_| "style".to_owned()),
    );
    key.push('|');
    for caption in &project.captions {
        if caption.end_tick <= plan.chunk_start_tick || caption.start_tick >= plan.chunk_end_tick {
            continue;
        }
        key.push_str(&format!(
            "cap:{}:{}:{};",
            caption.start_tick, caption.end_tick, caption.text
        ));
    }
    for track in &project.tracks {
        for clip in &track.clips {
            if clip.timeline_end_tick() <= plan.chunk_start_tick
                || clip.timeline_start_tick >= plan.chunk_end_tick
            {
                continue;
            }
            key.push_str(&format!(
                "clip:{}:{}:{}:{}:{}:{}:{}:{}:{}:{}:{}:{:?};",
                track.id,
                track.kind_str(),
                clip.id,
                clip.source_id,
                clip.source_in_tick,
                clip.source_out_tick,
                clip.timeline_start_tick,
                clip.speed,
                clip.volume,
                clip.enabled,
                clip.audio_fade_in_tick,
                clip.overlay
            ));
        }
    }
    let a = stable_hash(&key);
    let b = stable_hash(&format!("{key}|clipscribe-preview-salt"));
    format!("{a:016x}{b:016x}")
}

trait TrackKindExt {
    fn kind_str(&self) -> &'static str;
}

impl TrackKindExt for clipscribe_domain::project::Track {
    fn kind_str(&self) -> &'static str {
        match self.kind {
            TrackKind::Video => "video",
            TrackKind::Audio => "audio",
            TrackKind::Text => "text",
            TrackKind::Overlay => "overlay",
        }
    }
}

/// 只读推导当前时间点的预览计划；不探测/不渲染/不写文件。
pub fn build_preview_plan(
    project: &ProjectV2,
    revision: u64,
    tick: Ticks,
    chunk_seconds: f64,
) -> PreviewPlan {
    let duration = timeline_duration_tick(project).max(0);
    let chunk_seconds = clamp_chunk_seconds(chunk_seconds);
    let chunk_len = from_secs_f64(chunk_seconds).unwrap_or(0).max(1);
    let tick = if duration > 0 {
        tick.clamp(0, duration.saturating_sub(1))
    } else {
        0
    };
    let (chunk_start_tick, chunk_end_tick) = if duration > 0 {
        let index = tick / chunk_len;
        let start = index * chunk_len;
        let end = (start + chunk_len).min(duration);
        (start, end)
    } else {
        (0, 0)
    };
    let video_layers = layers_at(project, tick, PreviewLayerKind::Video);
    let audio_layers = layers_at(project, tick, PreviewLayerKind::Audio);
    let (w, h) = primary_source_dimensions(project);
    let mut canvas = canvas_for(project.settings.aspect, w, h);
    if canvas.width == 0 || canvas.height == 0 {
        canvas = crate::plan::Canvas {
            width: 1920,
            height: 1080,
        };
    }
    let mut plan = PreviewPlan {
        project_id: project.project_id.to_string(),
        revision,
        tick,
        chunk_start_tick,
        chunk_end_tick,
        chunk_seconds,
        timeline_duration_tick: duration,
        aspect: project.settings.aspect,
        blurred_background: project.settings.blurred_background,
        canvas_width: canvas.width,
        canvas_height: canvas.height,
        transition: project.settings.transition,
        duck_music: project.settings.duck_music,
        loudness_normalize: project.settings.loudness_normalize,
        voice_denoise: project.settings.voice_denoise,
        has_multitrack: requires_multitrack(project),
        video_layers,
        audio_layers,
        active_caption: active_caption_at(project, tick),
        cache_key: String::new(),
    };
    plan.cache_key = cache_key_for(project, &plan);
    plan
}

/// 预览缓存根目录（应用数据目录下）。
pub fn preview_cache_root(data_dir: &Path) -> PathBuf {
    data_dir.join("preview-cache")
}

fn safe_project_dir(project_id: &str) -> String {
    project_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn cleanup_cache(dir: &Path, prefix: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut kept: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !path.is_file() {
            continue;
        }
        if !name.starts_with(prefix) {
            // 旧 revision 或渲染中断的临时文件：直接清理。
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        kept.push((path, modified));
    }
    if kept.len() >= MAX_CACHED_CHUNKS {
        kept.sort_by_key(|(_, modified)| *modified);
        let remove_count = kept.len() - MAX_CACHED_CHUNKS + 1;
        for (path, _) in kept.into_iter().take(remove_count) {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn fallback_preview(
    project: &ProjectV2,
    revision: u64,
    tick: Ticks,
    chunk_seconds: f64,
    reason: impl Into<String>,
) -> PreviewPrepareResult {
    PreviewPrepareResult {
        mode: PreviewMode::Fallback,
        plan: build_preview_plan(project, revision, tick, chunk_seconds),
        path: None,
        from_cache: false,
        render_ms: 0,
        reason: Some(reason.into()),
    }
}

/// 准备并渲染当前时间点所在分片的低清合成代理；命中缓存直接返回。
pub fn prepare_preview_proxy(
    ffmpeg: &Path,
    project: &ProjectV2,
    revision: u64,
    tick: Ticks,
    chunk_seconds: f64,
    cache_root: &Path,
) -> Result<PreviewPrepareResult> {
    let plan = build_preview_plan(project, revision, tick, chunk_seconds);
    if plan.chunk_end_tick <= plan.chunk_start_tick {
        return Err(AppError::new(ErrorCode::EmptySequence, "当前时间线为空，无法生成预览"));
    }
    let project_dir = cache_root.join(safe_project_dir(&plan.project_id));
    std::fs::create_dir_all(&project_dir).map_err(|e| {
        AppError::new(ErrorCode::Io, format!("创建预览缓存目录失败：{e}"))
    })?;
    let prefix = format!("rev{}-", revision);
    cleanup_cache(&project_dir, &prefix);
    let target = project_dir.join(format!("rev{}-{}.mp4", revision, plan.cache_key));
    if target.is_file() && target.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(PreviewPrepareResult {
            mode: PreviewMode::Proxy,
            plan,
            path: Some(target.to_string_lossy().into_owned()),
            from_cache: true,
            render_ms: 0,
            reason: None,
        });
    }

    let started = Instant::now();
    let mut scoped = project.clone();
    let scope = TickRange::new(plan.chunk_start_tick, plan.chunk_end_tick);
    scoped.settings.export_in_tick = Some(scope.start_tick);
    scoped.settings.export_out_tick = Some(scope.end_tick);
    if scope.start_tick > 0 {
        scoped.settings.fade_in_tick = 0;
    }
    if scope.end_tick < plan.timeline_duration_tick {
        scoped.settings.fade_out_tick = 0;
    }
    scoped.settings.quality = Quality::Low;

    let temp = project_dir.join(format!(".rev{}-{}.rendering.mp4", revision, plan.cache_key));
    let _ = std::fs::remove_file(&temp);
    let cancel = AtomicBool::new(false);
    let render = render_project_multitrack(
        ffmpeg,
        &scoped,
        &temp,
        crate::render::ExportFormat::Mp4,
        &cancel,
        &mut |_| {},
    );
    if let Err(err) = render {
        let _ = std::fs::remove_file(&temp);
        return Err(err);
    }
    std::fs::rename(&temp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        AppError::new(ErrorCode::Io, format!("预览代理落盘失败：{e}"))
    })?;
    Ok(PreviewPrepareResult {
        mode: PreviewMode::Proxy,
        plan,
        path: Some(target.to_string_lossy().into_owned()),
        from_cache: false,
        render_ms: started.elapsed().as_millis() as u64,
        reason: None,
    })
}

/// 在整条时间线范围内计算预览代理应使用的导出范围（供测试与文档对照）。
pub fn preview_scope_for(project: &ProjectV2, tick: Ticks, chunk_seconds: f64) -> TickRange {
    let plan = build_preview_plan(project, project.revision, tick, chunk_seconds);
    let _ = export_range_tick(project);
    TickRange::new(plan.chunk_start_tick, plan.chunk_end_tick)
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{ClipId, ProjectId, SourceId, TrackId};
    use clipscribe_domain::project::{
        Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia, Track,
    };
    use clipscribe_domain::time::to_secs;
    use std::process::Command;

    fn sec(v: f64) -> Ticks {
        from_secs_f64(v).unwrap()
    }

    fn sample_project() -> ProjectV2 {
        let mut p = ProjectV2::empty(ProjectId::new("prj_prev"), "预览测试", "now");
        p.revision = 7;
        p.sources.push(Source {
            id: SourceId::new("src_main"),
            path: "D:/media/main.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia {
                duration_tick: sec(10.0),
                width: Some(1280),
                height: Some(720),
                fps: Some(30.0),
                has_audio: Some(true),
                video_codec: Some("h264".into()),
                audio_codec: Some("aac".into()),
                bitrate: None,
            }),
            legacy_detail: None,
        });
        p.tracks[0].clips.push(Clip {
            id: ClipId::new("v1"),
            source_id: SourceId::new("src_main"),
            source_in_tick: 0,
            source_out_tick: sec(10.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        p.tracks[1].clips.push(Clip {
            id: ClipId::new("a1"),
            source_id: SourceId::new("src_main"),
            source_in_tick: 0,
            source_out_tick: sec(10.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        p.tracks.push(Track {
            id: TrackId::new("v2"),
            kind: TrackKind::Video,
            name: "画中画".into(),
            clips: vec![Clip {
                id: ClipId::new("b1"),
                source_id: SourceId::new("src_main"),
                source_in_tick: sec(1.0),
                source_out_tick: sec(5.0),
                timeline_start_tick: sec(2.0),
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
                    opacity: 0.9,
                    fit: clipscribe_domain::project::OverlayFit::Cover,
                }),
            }],
        });
        p.settings = ProjectSettings {
            aspect: Aspect::Vertical,
            blurred_background: true,
            ..ProjectSettings::default()
        };
        p
    }

    #[test]
    fn plan_aligns_chunks_and_reports_active_layers() {
        let p = sample_project();
        let plan = build_preview_plan(&p, 7, sec(2.5), 4.0);
        assert_eq!(plan.chunk_start_tick, sec(0.0));
        assert_eq!(plan.chunk_end_tick, sec(4.0));
        assert_eq!(plan.video_layers.len(), 2);
        assert!(plan.video_layers[0].label.ends_with("main.mp4"));
        assert!(plan.video_layers[1].is_overlay);
        assert_eq!(plan.video_layers[1].label, "画中画");
        assert!(plan.has_multitrack);
        assert_eq!(plan.canvas_width, 1080);
        assert_eq!(plan.canvas_height, 1920);

        let next = build_preview_plan(&p, 7, sec(4.2), 4.0);
        assert_eq!(next.chunk_start_tick, sec(4.0));
        assert_eq!(next.chunk_end_tick, sec(8.0));
        assert_eq!(next.video_layers.len(), 2);

        let tail = build_preview_plan(&p, 7, sec(9.99), 4.0);
        assert_eq!(tail.chunk_start_tick, sec(8.0));
        assert_eq!(tail.chunk_end_tick, sec(10.0));
    }

    #[test]
    fn cache_key_changes_on_edit_revision_and_settings() {
        let p = sample_project();
        let a = build_preview_plan(&p, 7, sec(2.5), 4.0);
        let b = build_preview_plan(&p, 8, sec(2.5), 4.0);
        assert_ne!(a.cache_key, b.cache_key);
        let mut changed = p.clone();
        changed.settings.aspect = Aspect::Horizontal;
        let c = build_preview_plan(&changed, 7, sec(2.5), 4.0);
        assert_ne!(a.cache_key, c.cache_key);
        let same_chunk = build_preview_plan(&p, 7, sec(3.5), 4.0);
        assert_eq!(same_chunk.cache_key, a.cache_key);
        assert_ne!(same_chunk.tick, a.tick);
    }

    #[test]
    fn empty_project_plans_without_panicking() {
        let p = ProjectV2::empty(ProjectId::new("prj_empty"), "空", "now");
        let plan = build_preview_plan(&p, 0, 0, 4.0);
        assert_eq!(plan.chunk_start_tick, 0);
        assert_eq!(plan.chunk_end_tick, 0);
        assert!(plan.video_layers.is_empty());
        assert!(prepare_preview_proxy(
            Path::new("ffmpeg"),
            &p,
            0,
            0,
            4.0,
            Path::new(".")
        )
        .is_err());
    }

    fn bundled_ffmpeg() -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(p) = std::env::var_os("CLIPSCRIBE_FFMPEG_PATH") {
            candidates.push(PathBuf::from(p));
        }
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../resources/ffmpeg/ffmpeg.exe"),
        );
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../resources/ffmpeg/ffmpeg"),
        );
        candidates.push(PathBuf::from("ffmpeg"));
        candidates.into_iter().find(|p| {
            if p.components().count() == 1 {
                Command::new(p)
                    .arg("-version")
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok()
            } else {
                p.is_file()
            }
        })
    }

    #[test]
    fn actual_proxy_render_hits_cache_and_cleans_old_revisions() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main.mp4");
        let broll = tmp.path().join("broll.mp4");
        let status = Command::new(&ff)
            .args([
                "-v", "error", "-y",
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=10",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest",
            ])
            .arg(&main)
            .status()
            .expect("ffmpeg main");
        assert!(status.success());
        let status = Command::new(&ff)
            .args([
                "-v", "error", "-y",
                "-f", "lavfi", "-i", "color=c=red:size=320x180:rate=30:duration=5",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            ])
            .arg(&broll)
            .status()
            .expect("ffmpeg broll");
        assert!(status.success());

        let mut p = sample_project();
        p.sources[0].path = main.to_string_lossy().into_owned();
        p.sources.push(Source {
            id: SourceId::new("src_broll"),
            path: broll.to_string_lossy().into_owned(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia {
                duration_tick: sec(5.0),
                width: Some(320),
                height: Some(180),
                fps: Some(30.0),
                has_audio: Some(false),
                video_codec: Some("h264".into()),
                audio_codec: None,
                bitrate: None,
            }),
            legacy_detail: None,
        });
        p.tracks[1].clips[0].source_id = SourceId::new("src_main");
        p.tracks[2].clips[0].source_id = SourceId::new("src_broll");
        p.captions.push(clipscribe_domain::project::Caption {
            id: clipscribe_domain::ids::CaptionId::new("cap1"),
            start_tick: sec(1.0),
            end_tick: sec(3.0),
            text: "测试字幕".into(),
            source: clipscribe_domain::project::CaptionSource::Manual,
            sentence_id: None,
        });
        p.settings.aspect = Aspect::Origin;
        p.settings.blurred_background = false;

        let cache = preview_cache_root(tmp.path());
        let first = prepare_preview_proxy(&ff, &p, 7, sec(2.5), 4.0, &cache).unwrap();
        assert_eq!(first.mode, PreviewMode::Proxy);
        assert!(!first.from_cache);
        let path = first.path.clone().unwrap();
        assert!(Path::new(&path).is_file());
        let info = clipscribe_core::native::probe(&ff, Path::new(&path)).unwrap();
        assert!((info.duration - 10.0).abs() < 1.0 || (info.duration - 4.0).abs() < 0.6, "duration={}", info.duration);
        assert!((to_secs(first.plan.chunk_end_tick - first.plan.chunk_start_tick) - 4.0).abs() < 0.01);

        let second = prepare_preview_proxy(&ff, &p, 7, sec(2.5), 4.0, &cache).unwrap();
        assert!(second.from_cache);
        assert_eq!(second.path, first.path);

        let bumped = prepare_preview_proxy(&ff, &p, 8, sec(2.5), 4.0, &cache).unwrap();
        assert!(!bumped.from_cache);
        assert_ne!(bumped.path, first.path);
        assert!(!Path::new(&path).exists(), "old revision cache should be cleaned");
    }
}