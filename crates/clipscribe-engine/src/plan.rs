//! 从 `ProjectV2` 推导渲染计划：素材探测、画布、片段、字幕与导出参数。

use crate::ass::{to_ass, AssCue};
use clipscribe_core::native::{self as n, MediaInfo};
use clipscribe_domain::error::{AppError, ErrorCode, Result};
use clipscribe_domain::project::{Aspect, CaptionStyle, ProjectV2, Quality, Track, TrackKind};
use clipscribe_domain::time::{to_secs, TickRange, Ticks};
use clipscribe_domain::timeline::{export_range_tick, timeline_duration_tick};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
}

/// 质量预设：与旧 Electron `QUALITY_PRESETS` 完全一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QualityPreset {
    pub crf: u8,
    pub preset: &'static str,
    pub abr: &'static str,
}

pub fn quality_preset(quality: Quality) -> QualityPreset {
    match quality {
        Quality::High => QualityPreset { crf: 18, preset: "slow", abr: "192k" },
        Quality::Medium => QualityPreset { crf: 22, preset: "medium", abr: "128k" },
        Quality::Low => QualityPreset { crf: 26, preset: "veryfast", abr: "96k" },
    }
}

/// 画布尺寸：原画幅取源尺寸偶数化；方屏 1080×1080；竖屏 1080×1920；横屏 1920×1080。
pub fn canvas_for(aspect: Aspect, source_width: u32, source_height: u32) -> Canvas {
    match aspect {
        Aspect::Origin => Canvas {
            width: source_width - (source_width % 2),
            height: source_height - (source_height % 2),
        },
        Aspect::Square => Canvas { width: 1080, height: 1080 },
        Aspect::Vertical => Canvas { width: 1080, height: 1920 },
        Aspect::Horizontal => Canvas { width: 1920, height: 1080 },
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlanSegment {
    pub source_start: f64,
    pub source_end: f64,
    /// 片段时间线范围（用于诊断，不直接进 FFmpeg）。
    pub timeline_start_tick: Ticks,
    pub timeline_end_tick: Ticks,
    pub speed: f64,
    pub volume: f64,
}

impl PlanSegment {
    pub fn output_duration(&self) -> f64 {
        (self.source_end - self.source_start) / self.speed
    }
}

#[derive(Debug, Clone)]
pub struct RenderPlan {
    pub source_path: PathBuf,
    pub media: MediaInfo,
    pub aspect: Aspect,
    pub blurred_background: bool,
    pub quality: Quality,
    pub canvas: Canvas,
    pub video_segments: Vec<PlanSegment>,
    pub audio_segments: Vec<PlanSegment>,
    pub export_scope: TickRange,
    pub output_duration: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub caption_style: CaptionStyle,
    pub cues: Vec<AssCue>,
}

impl RenderPlan {
    pub fn to_ass(&self) -> String {
        to_ass(&self.cues, &self.caption_style, self.canvas.width, self.canvas.height)
    }

    pub fn quality(&self) -> QualityPreset {
        quality_preset(self.quality)
    }

    /// 只有素材本身有音轨且工程对白轨在该导出范围内有片段时才输出音频。
    pub fn will_have_audio(&self) -> bool {
        self.media.has_audio && !self.audio_segments.is_empty()
    }
}

/// 把工程转换为可执行的渲染计划；只读，不写文件、不启动 FFmpeg 渲染。
pub fn build_render_plan(ffmpeg: &Path, project: &ProjectV2) -> Result<RenderPlan> {
    let video_track = project
        .primary_video_track()
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;

    // 1) P0 只支持单一素材。
    let mut referenced: HashSet<&clipscribe_domain::ids::SourceId> = HashSet::new();
    for track in &project.tracks {
        for clip in &track.clips {
            referenced.insert(&clip.source_id);
        }
    }
    if referenced.len() > 1 {
        return Err(AppError::new(
            ErrorCode::UnsupportedMultiSource,
            format!("P0 渲染引擎只支持单一素材，当前引用了 {} 个素材", referenced.len()),
        )
        .with_hint("把工程整理为单素材后再导出"));
    }
    let source = match project.sources.first() {
        Some(s) => s,
        None => {
            return Err(AppError::new(
                ErrorCode::SourceNotFound,
                "工程没有任何素材",
            ))
        }
    };
    if let Some(other) = referenced.iter().find(|id| ***id != source.id) {
        return Err(AppError::new(
            ErrorCode::UnsupportedMultiSource,
            format!("片段引用了不存在的素材 {other}"),
        ));
    }
    if source.path.trim().is_empty() {
        return Err(AppError::invalid("素材路径为空"));
    }
    if video_track.clips.iter().all(|c| !c.enabled) {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前序列为空，无法导出成片",
        ));
    }

    let scope = export_range_tick(project);
    if scope.duration() <= 0 {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前导出范围内没有可导出的内容",
        ));
    }

    // 2) 探测素材。
    let source_path = PathBuf::from(&source.path);
    let media = n::probe(ffmpeg, &source_path).map_err(|e| {
        AppError::new(ErrorCode::UnsupportedMedia, format!("无法读取素材信息：{e}"))
    })?;
    if media.duration <= 0.0 || !media.duration.is_finite() {
        return Err(AppError::new(
            ErrorCode::UnsupportedMedia,
            "素材时长无效，无法导出",
        ));
    }

    // 3) 把主视频/主音频片段按导出范围裁出。
    let video_segments = collect_segments(video_track, scope);
    if video_segments.is_empty() {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前导出范围内没有视频片段",
        ));
    }
    let audio_segments = project
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Audio)
        .map(|t| collect_segments(t, scope))
        .unwrap_or_default();

    let output_duration = to_secs(scope.duration()).max(0.0);
    if output_duration <= 0.0 {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "成片时长无效",
        ));
    }

    // 4) 字幕：v2 字幕已经是时间线时间，按导出范围裁剪并平移到导出时间轴。
    let mut ordered: Vec<(Ticks, usize, &clipscribe_domain::project::Caption)> = project
        .captions
        .iter()
        .enumerate()
        .map(|(i, c)| (c.start_tick, i, c))
        .collect();
    ordered.sort_by_key(|(start, i, _)| (*start, *i));
    let mut cues = Vec::new();
    for (_, _, caption) in ordered {
        let start = caption.start_tick.max(scope.start_tick);
        let end = caption.end_tick.min(scope.end_tick);
        if end <= start {
            continue;
        }
        cues.push(AssCue {
            index: cues.len() + 1,
            start: to_secs(start - scope.start_tick).max(0.0),
            end: to_secs(end - scope.start_tick).max(0.0),
            text: caption.text.clone(),
        });
    }

    // 5) 淡入淡出：不超过成片时长。
    let fade_in = to_secs(project.settings.fade_in_tick).clamp(0.0, output_duration);
    let fade_out = to_secs(project.settings.fade_out_tick).clamp(0.0, output_duration);

    let canvas = canvas_for(project.settings.aspect, media.width, media.height);
    if project.settings.aspect != Aspect::Origin && (canvas.width == 0 || canvas.height == 0) {
        return Err(AppError::new(
            ErrorCode::UnsupportedMedia,
            "素材尺寸无效",
        ));
    }

    Ok(RenderPlan {
        source_path,
        media,
        aspect: project.settings.aspect,
        blurred_background: project.settings.blurred_background,
        quality: project.settings.quality,
        canvas,
        video_segments,
        audio_segments,
        export_scope: scope,
        output_duration,
        fade_in,
        fade_out,
        caption_style: project.caption_style.clone(),
        cues,
    })
}

fn collect_segments(track: &Track, scope: TickRange) -> Vec<PlanSegment> {
    let mut out = Vec::new();
    for clip in &track.clips {
        if !clip.enabled {
            continue;
        }
        let start = clip.timeline_start_tick.max(scope.start_tick);
        let end = clip.timeline_end_tick().min(scope.end_tick);
        if end <= start {
            continue;
        }
        let local_start = start - clip.timeline_start_tick;
        let local_end = end - clip.timeline_start_tick;
        let a = (clip.source_in_tick + (local_start as f64 * clip.speed).round() as Ticks)
            .clamp(clip.source_in_tick, clip.source_out_tick);
        let b = (clip.source_in_tick + (local_end as f64 * clip.speed).round() as Ticks)
            .clamp(a, clip.source_out_tick);
        if b <= a {
            continue;
        }
        out.push(PlanSegment {
            source_start: to_secs(a),
            source_end: to_secs(b),
            timeline_start_tick: start,
            timeline_end_tick: end,
            speed: clip.speed,
            volume: clip.volume,
        });
    }
    out
}

/// 诊断辅助：导出范围与时间线时长关系。
pub fn scope_summary(project: &ProjectV2) -> (Ticks, Ticks) {
    (timeline_duration_tick(project), export_range_tick(project).duration())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{ClipId, ProjectId, SourceId};
    use clipscribe_domain::project::{
        Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia,
    };
    use clipscribe_domain::time::from_secs_f64;

    fn sec(n: f64) -> Ticks {
        from_secs_f64(n).unwrap()
    }

    fn project_with(clips_v: Vec<Clip>, clips_a: Vec<Clip>, settings: ProjectSettings) -> ProjectV2 {
        let sid = SourceId::new("src_1");
        let mut p = ProjectV2::empty(ProjectId::new("prj_p"), "计划测试", "now");
        p.sources.push(Source {
            id: sid,
            path: "D:/nonexistent.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(10.0))),
            legacy_detail: None,
        });
        p.tracks[0].clips = clips_v;
        p.tracks[1].clips = clips_a;
        p.settings = settings;
        p
    }

    fn clip(id: &str, a: Ticks, b: Ticks, start: Ticks, speed: f64, volume: f64, group: Option<&str>) -> Clip {
        Clip {
            id: ClipId::new(id),
            source_id: SourceId::new("src_1"),
            source_in_tick: a,
            source_out_tick: b,
            timeline_start_tick: start,
            speed,
            volume,
            link_group: group.map(str::to_owned),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        }
    }

    #[test]
    fn quality_presets_and_canvas_match_legacy() {
        let high = quality_preset(Quality::High);
        assert_eq!((high.crf, high.preset, high.abr), (18, "slow", "192k"));
        let medium = quality_preset(Quality::Medium);
        assert_eq!((medium.crf, medium.preset, medium.abr), (22, "medium", "128k"));
        let low = quality_preset(Quality::Low);
        assert_eq!((low.crf, low.preset, low.abr), (26, "veryfast", "96k"));

        assert_eq!(canvas_for(Aspect::Origin, 1281, 721), Canvas { width: 1280, height: 720 });
        assert_eq!(canvas_for(Aspect::Square, 640, 480), Canvas { width: 1080, height: 1080 });
        assert_eq!(canvas_for(Aspect::Vertical, 640, 480), Canvas { width: 1080, height: 1920 });
        assert_eq!(canvas_for(Aspect::Horizontal, 640, 480), Canvas { width: 1920, height: 1080 });
    }

    #[test]
    fn empty_and_multi_source_projects_are_rejected_before_probing() {
        let ff = Path::new("missing-ffmpeg");
        let empty = project_with(vec![], vec![], ProjectSettings::default());
        assert_eq!(build_render_plan(ff, &empty).unwrap_err().code, ErrorCode::EmptySequence);

        let mut multi = project_with(
            vec![clip("v1", 0, sec(2.0), 0, 1.0, 1.0, None)],
            vec![],
            ProjectSettings::default(),
        );
        let mut c2 = multi.tracks[0].clips[0].clone();
        c2.id = ClipId::new("v2");
        c2.source_id = SourceId::new("src_2");
        c2.source_in_tick = sec(2.0);
        c2.source_out_tick = sec(4.0);
        c2.timeline_start_tick = sec(2.0);
        multi.tracks[0].clips.push(c2);
        let err = build_render_plan(ff, &multi).unwrap_err();
        assert_eq!(err.code, ErrorCode::UnsupportedMultiSource);
    }

    #[test]
    fn probe_error_maps_to_unsupported_media() {
        let p = project_with(
            vec![clip("v1", 0, sec(2.0), 0, 1.0, 1.0, None)],
            vec![],
            ProjectSettings::default(),
        );
        let err = build_render_plan(Path::new("Z:/no/such/ffmpeg.exe"), &p).unwrap_err();
        assert_eq!(err.code, ErrorCode::UnsupportedMedia);
    }
}