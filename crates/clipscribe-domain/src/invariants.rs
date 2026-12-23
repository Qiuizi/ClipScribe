use crate::error::{AppError, ErrorCode, Result};
use crate::project::{ProjectV2, TrackKind, PROJECT_APP, PROJECT_SCHEMA_VERSION};
use crate::time::{TICKS_PER_MILLISECOND, Ticks, MIN_SEGMENT_TICKS};
use crate::timeline::timeline_duration_tick;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const SPEED_MIN: f64 = 0.25;
pub const SPEED_MAX: f64 = 3.0;
pub const VOLUME_MIN: f64 = 0.0;
pub const VOLUME_MAX: f64 = 4.0;
pub const MAX_PRIMARY_CLIPS: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Violation {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

impl Violation {
    fn new(code: ErrorCode, message: impl Into<String>, scope: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            scope: Some(scope.into()),
        }
    }

    pub fn into_error(self) -> AppError {
        AppError::new(self.code, self.message).with_details(serde_json::json!({
            "scope": self.scope,
        }))
    }
}

/// 全量检查第 3.4 节不变量。返回空表示通过；写命令前调用它，失败则拒绝提交。
pub fn validate_project(project: &ProjectV2) -> Vec<Violation> {
    let mut violations = Vec::new();

    if project.app != PROJECT_APP {
        violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            format!("app 字段必须是 {PROJECT_APP}"),
            "project.app",
        ));
    }
    if project.schema_version != PROJECT_SCHEMA_VERSION {
        violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            format!("schemaVersion 必须是 {PROJECT_SCHEMA_VERSION}"),
            "project.schemaVersion",
        ));
    }
    if project.project_id.as_str().trim().is_empty() {
        violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            "projectId 不能为空",
            "project.projectId",
        ));
    }

    // 素材
    let mut source_ids = HashSet::new();
    for (index, source) in project.sources.iter().enumerate() {
        if !source_ids.insert(source.id.as_str().to_owned()) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("素材 ID 重复：{}", source.id),
                format!("sources[{index}].id"),
            ));
        }
        if source.path.trim().is_empty() {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("素材 {} 缺少路径", source.id),
                format!("sources[{index}].path"),
            ));
        }
        if let Some(media) = &source.media {
            if media.duration_tick < 0 {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("素材 {} 的时长不能为负", source.id),
                    format!("sources[{index}].media.durationTick"),
                ));
            }
        }
    }

    // 轨道与片段：全局 ID 唯一性
    let primary_video = project.tracks.iter().position(|t| t.kind == TrackKind::Video);
    let primary_audio = project.tracks.iter().position(|t| t.kind == TrackKind::Audio);
    let mut track_ids = HashSet::new();
    let mut clip_ids: HashSet<String> = HashSet::new();
    for (ti, track) in project.tracks.iter().enumerate() {
        if !track_ids.insert(track.id.as_str().to_owned()) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("轨道 ID 重复：{}", track.id),
                format!("tracks[{ti}].id"),
            ));
        }
        for clip in &track.clips {
            if !clip_ids.insert(clip.id.as_str().to_owned()) {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("片段 ID 重复：{}", clip.id),
                    format!("tracks[{ti}].clips[{}]", clip.id),
                ));
            }
        }
        let continuous = matches!(track.kind, TrackKind::Video | TrackKind::Audio)
            && (Some(ti) == primary_video || Some(ti) == primary_audio);
        check_track(track, &source_ids, project, ti, continuous, &mut violations);
    }

    // 主视频轨片段上限（旧导出一致限制）
    if let Some(video) = project.primary_video_track() {
        if video.clips.len() > MAX_PRIMARY_CLIPS {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("主视频轨最多 {MAX_PRIMARY_CLIPS} 个片段，当前 {}", video.clips.len()),
                "tracks[video].clips",
            ));
        }
    }

    check_link_groups(project, &mut violations);
    check_export_range(project, &mut violations);
    check_captions(project, &mut violations);
    check_settings(project, &mut violations);
    check_transcript(project, &mut violations);

    violations
}

/// 不变量失败则返回第一个违规错误（含代码与 scope）。
pub fn ensure_valid(project: &ProjectV2) -> Result<()> {
    match validate_project(project).into_iter().next() {
        Some(v) => Err(v.into_error()),
        None => Ok(()),
    }
}

fn check_track(
    track: &crate::project::Track,
    source_ids: &HashSet<String>,
    project: &ProjectV2,
    ti: usize,
    continuous: bool,
    violations: &mut Vec<Violation>,
) {
    let mut previous_end: Option<Ticks> = None;
    for (ci, clip) in track.clips.iter().enumerate() {
        let scope = format!("tracks[{ti}].clips[{ci}]");
        if !source_ids.contains(clip.source_id.as_str()) {
            violations.push(Violation::new(
                ErrorCode::SourceNotFound,
                format!("片段 {} 引用了不存在的素材 {}", clip.id, clip.source_id),
                scope.clone(),
            ));
        }
        if clip.source_in_tick < 0 {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("片段 {} 的源入点为负", clip.id),
                scope.clone(),
            ));
        }
        if clip.source_out_tick <= clip.source_in_tick {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("片段 {} 的源出点必须大于入点", clip.id),
                scope.clone(),
            ));
        } else if clip.source_duration_tick() < MIN_SEGMENT_TICKS {
            violations.push(Violation::new(
                ErrorCode::MinDuration,
                format!("片段 {} 太短（至少 0.05 秒）", clip.id),
                scope.clone(),
            ));
        }
        if let Some(source) = project.source(&clip.source_id) {
            if let Some(media) = &source.media {
                if media.duration_tick > 0
                    && clip.source_out_tick > media.duration_tick + TICKS_PER_MILLISECOND
                {
                    violations.push(Violation::new(
                        ErrorCode::InvariantViolation,
                        format!("片段 {} 超出素材 {} 的时长", clip.id, source.id),
                        scope.clone(),
                    ));
                }
            }
        }
        if clip.timeline_start_tick < 0 {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("片段 {} 的时间线起点为负", clip.id),
                scope.clone(),
            ));
        }
        if !clip.speed.is_finite() || !(SPEED_MIN..=SPEED_MAX).contains(&clip.speed) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!(
                    "片段 {} 的速度必须在 {SPEED_MIN} 到 {SPEED_MAX} 之间",
                    clip.id
                ),
                scope.clone(),
            ));
        }
        if !clip.volume.is_finite() || !(VOLUME_MIN..=VOLUME_MAX).contains(&clip.volume) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!(
                    "片段 {} 的音量必须在 {VOLUME_MIN} 到 {VOLUME_MAX} 之间",
                    clip.id
                ),
                scope.clone(),
            ));
        }

        if clip.audio_fade_in_tick < 0 || clip.audio_fade_out_tick < 0 {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("片段 {} 的音频淡入淡出不能为负", clip.id),
                scope.clone(),
            ));
        }
        let timeline_len = clip.timeline_duration_tick();
        if clip.audio_fade_in_tick > timeline_len.max(0) || clip.audio_fade_out_tick > timeline_len.max(0) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("片段 {} 的音频淡入淡出不能超过片段时长", clip.id),
                scope.clone(),
            ));
        }
        if let Some(overlay) = &clip.overlay {
            if track.kind != TrackKind::Video || continuous {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("片段 {} 的画中画/叠加只能放在辅助视频轨（B-roll / 画中画）", clip.id),
                    scope.clone(),
                ));
            }
            let valid_number = overlay.x.is_finite()
                && overlay.y.is_finite()
                && overlay.width.is_finite()
                && overlay.height.is_finite()
                && overlay.opacity.is_finite();
            let valid_geometry = valid_number
                && overlay.x >= 0.0
                && overlay.y >= 0.0
                && overlay.width > 0.0
                && overlay.width <= 1.0
                && overlay.height > 0.0
                && overlay.height <= 1.0
                && overlay.x + overlay.width <= 1.02
                && overlay.y + overlay.height <= 1.02
                && (0.0..=1.0).contains(&overlay.opacity);
            if !valid_geometry {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("片段 {} 的叠加几何无效：需要 0..1 范围内的 x/y/宽度/高度与 0..1 不透明度", clip.id),
                    scope.clone(),
                ));
            }
        }

        let end = clip.timeline_end_tick();
        if continuous {
            match previous_end {
                None => {
                    if clip.timeline_start_tick != 0 {
                        violations.push(Violation::new(
                            ErrorCode::InvariantViolation,
                            format!("轨道 {} 的第一个片段必须从 0 开始", track.id),
                            scope.clone(),
                        ));
                    }
                }
                Some(prev) => {
                    if clip.timeline_start_tick != prev {
                        violations.push(Violation::new(
                            ErrorCode::InvariantViolation,
                            format!(
                                "轨道 {} 的片段必须连续排列：期望起点 {prev}，实际 {}",
                                track.id, clip.timeline_start_tick
                            ),
                            scope.clone(),
                        ));
                    }
                }
            }
        } else if let Some(prev) = previous_end {
            if clip.timeline_start_tick < prev {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("轨道 {} 的片段 {} 与其他片段重叠", track.id, clip.id),
                    scope.clone(),
                ));
            }
        }
        previous_end = Some(end);
    }
}

fn check_link_groups(project: &ProjectV2, violations: &mut Vec<Violation>) {
    let mut groups: HashMap<&str, Vec<&crate::project::Clip>> = HashMap::new();
    for track in &project.tracks {
        for clip in &track.clips {
            if let Some(group) = clip.link_group.as_deref() {
                groups.entry(group).or_default().push(clip);
            }
        }
    }
    for (group, clips) in groups {
        let Some(first) = clips.first() else { continue };
        for other in clips.iter().skip(1) {
            let same_timing = other.source_id == first.source_id
                && other.source_in_tick == first.source_in_tick
                && other.source_out_tick == first.source_out_tick
                && other.timeline_start_tick == first.timeline_start_tick
                && (other.speed - first.speed).abs() < 1e-9;
            if !same_timing {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!(
                        "链接组 {group} 内片段 {} 与 {} 的源范围/时间/倍速不一致",
                        first.id, other.id
                    ),
                    format!("linkGroup[{group}]"),
                ));
            }
        }
    }
}

fn check_export_range(project: &ProjectV2, violations: &mut Vec<Violation>) {
    match (project.settings.export_in_tick, project.settings.export_out_tick) {
        (None, None) => {}
        (Some(_), None) | (None, Some(_)) => violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            "入点和出点必须同时设置或同时清空",
            "settings.exportRange",
        )),
        (Some(start), Some(end)) => {
            let duration = timeline_duration_tick(project);
            if start < 0 || end <= start {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    "导出范围无效：必须满足 0 ≤ 入点 < 出点",
                    "settings.exportRange",
                ));
            } else if end > duration {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("导出出点 {end} 超出时间线时长 {duration}"),
                    "settings.exportRange",
                ));
            }
        }
    }
}

fn check_captions(project: &ProjectV2, violations: &mut Vec<Violation>) {
    let mut ids = HashSet::new();
    for (index, caption) in project.captions.iter().enumerate() {
        let scope = format!("captions[{index}]");
        if !ids.insert(caption.id.as_str().to_owned()) {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("字幕 ID 重复：{}", caption.id),
                scope.clone(),
            ));
        }
        if caption.start_tick < 0 || caption.end_tick <= caption.start_tick {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("字幕 {} 的时间无效：必须满足 0 ≤ 开始 < 结束", caption.id),
                scope,
            ));
        }
    }
}

fn check_settings(project: &ProjectV2, violations: &mut Vec<Violation>) {
    let s = &project.settings;
    if s.fade_in_tick < 0 || s.fade_out_tick < 0 {
        violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            "淡入淡出时长不能为负",
            "settings.fade",
        ));
    }
    if s.transition_duration_tick < 0 || s.transition_duration_tick > 5_000 * TICKS_PER_MILLISECOND {
        violations.push(Violation::new(
            ErrorCode::InvariantViolation,
            "转场时长必须在 0 到 5 秒之间",
            "settings.transitionDurationTick",
        ));
    }
    let style = &project.caption_style;
    for (message, scope) in caption_style_problems(style) {
        violations.push(Violation::new(ErrorCode::InvariantViolation, message, scope));
    }
}

/// 字幕样式字段的合法范围检查；`captions.set_style` 与全量不变量共用同一份规则。
pub fn caption_style_problems(style: &crate::project::CaptionStyle) -> Vec<(String, &'static str)> {
    let mut out = Vec::new();
    if style.font_family.trim().is_empty() {
        out.push(("字幕字体不能为空".to_owned(), "captionStyle.fontFamily"));
    }
    if !style.font_size.is_finite() || style.font_size <= 0.0 || style.font_size > 400.0 {
        out.push(("字幕字号必须在 (0, 400] 范围内".to_owned(), "captionStyle.fontSize"));
    }
    if !style.outline_width.is_finite() || style.outline_width < 0.0 || style.outline_width > 50.0 {
        out.push(("字幕描边宽度必须在 0 到 50 之间".to_owned(), "captionStyle.outlineWidth"));
    }
    if !style.shadow.is_finite() || style.shadow < 0.0 || style.shadow > 50.0 {
        out.push(("字幕阴影必须在 0 到 50 之间".to_owned(), "captionStyle.shadow"));
    }
    if !style.margin_v.is_finite() || style.margin_v < 0.0 || style.margin_v > 2000.0 {
        out.push(("字幕边距必须在 0 到 2000 之间".to_owned(), "captionStyle.marginV"));
    }
    out
}

pub fn validate_caption_style(style: &crate::project::CaptionStyle) -> Result<()> {
    match caption_style_problems(style).into_iter().next() {
        Some((message, scope)) => Err(
            AppError::invalid(message).with_details(serde_json::json!({ "scope": scope })),
        ),
        None => Ok(()),
    }
}

fn check_transcript(project: &ProjectV2, violations: &mut Vec<Violation>) {
    let Some(transcript) = &project.transcript else {
        return;
    };
    for (index, sentence) in transcript.sentences.iter().enumerate() {
        if sentence.source_start_tick < 0
            || sentence.source_end_tick <= sentence.source_start_tick
        {
            violations.push(Violation::new(
                ErrorCode::InvariantViolation,
                format!("转写句 {} 的时间无效", sentence.id),
                format!("transcript.sentences[{index}]"),
            ));
        }
        for (wi, word) in sentence.words.iter().enumerate() {
            if word.source_start_tick < 0 || word.source_end_tick < word.source_start_tick {
                violations.push(Violation::new(
                    ErrorCode::InvariantViolation,
                    format!("转写句 {} 的词 {} 时间无效", sentence.id, wi),
                    format!("transcript.sentences[{index}].words[{wi}]"),
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::{ClipId, ProjectId, SourceId};
    use crate::project::{Caption, CaptionSource, Clip, Source, SourceMedia, TrackKind};
    use crate::time::TICKS_PER_SECOND;

    fn valid_project() -> ProjectV2 {
        let mut p = ProjectV2::empty(ProjectId::new("prj_1"), "测试", "now");
        let sec = TICKS_PER_SECOND;
        p.sources.push(Source {
            id: SourceId::new("src_1"),
            path: "D:/media/a.mp4".into(),
            fingerprint: Default::default(),
            media: Some(SourceMedia::duration_only(10 * sec)),
            legacy_detail: None,
        });
        let v_clip = Clip {
            id: ClipId::new("clp_v1"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: 5 * sec,
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg_1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        let mut a_clip = v_clip.clone();
        a_clip.id = ClipId::new("clp_a1");
        p.primary_video_track_mut().unwrap().clips.push(v_clip);
        p.primary_audio_track_mut().unwrap().clips.push(a_clip);
        p.captions.push(Caption {
            id: crate::ids::CaptionId::new("cap_1"),
            start_tick: sec,
            end_tick: 2 * sec,
            text: "你好".into(),
            source: CaptionSource::Imported,
            sentence_id: None,
        });
        p
    }

    #[test]
    fn valid_project_passes() {
        assert!(validate_project(&valid_project()).is_empty());
        assert!(ensure_valid(&valid_project()).is_ok());
    }

    #[test]
    fn rejects_overlap_and_gap_on_sequence_track() {
        let mut p = valid_project();
        let sec = TICKS_PER_SECOND;
        let extra = Clip {
            id: ClipId::new("clp_v2"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 5 * sec,
            source_out_tick: 8 * sec,
            timeline_start_tick: 5 * sec + 1,
            speed: 1.0,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        p.primary_video_track_mut().unwrap().clips.push(extra);
        let violations = validate_project(&p);
        assert!(violations.iter().any(|v| v.message.contains("连续排列")));
    }

    #[test]
    fn rejects_speed_outside_range_and_short_clip() {
        let mut p = valid_project();
        p.primary_video_track_mut().unwrap().clips[0].speed = 4.0;
        p.primary_audio_track_mut().unwrap().clips[0].speed = 4.0;
        p.primary_video_track_mut().unwrap().clips[0].source_out_tick =
            p.primary_video_track().unwrap().clips[0].source_in_tick + 1;
        p.primary_audio_track_mut().unwrap().clips[0].source_out_tick =
            p.primary_audio_track().unwrap().clips[0].source_in_tick + 1;
        let codes: Vec<ErrorCode> = validate_project(&p).into_iter().map(|v| v.code).collect();
        assert!(codes.contains(&ErrorCode::MinDuration));
        assert!(codes.iter().filter(|c| **c == ErrorCode::InvariantViolation).count() >= 2);
    }

    #[test]
    fn rejects_unpaired_export_range_and_bad_caption() {
        let mut p = valid_project();
        p.settings.export_in_tick = Some(0);
        p.captions[0].end_tick = p.captions[0].start_tick;
        let violations = validate_project(&p);
        assert!(violations.iter().any(|v| v.scope.as_deref() == Some("settings.exportRange")));
        assert!(violations.iter().any(|v| v.scope.as_deref() == Some("captions[0]")));
    }

    #[test]
    fn sequence_track_kind_is_exhaustive() {
        assert!(crate::timeline::is_sequence_track(TrackKind::Video));
        assert!(crate::timeline::is_sequence_track(TrackKind::Audio));
        assert!(!crate::timeline::is_sequence_track(TrackKind::Overlay));
    }
}