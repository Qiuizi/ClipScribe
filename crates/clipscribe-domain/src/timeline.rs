use crate::project::{Clip, ProjectV2, Track, TrackKind};
use crate::time::{TickRange, Ticks};

/// 当前时间线总时长：优先取主视频轨末尾；没有视频片段时退回主音频轨。
pub fn timeline_duration_tick(project: &ProjectV2) -> Ticks {
    let video = project
        .primary_video_track()
        .and_then(|track| track.clips.last())
        .map(Clip::timeline_end_tick);
    if let Some(end) = video {
        return end.max(0);
    }
    project
        .primary_audio_track()
        .and_then(|track| track.clips.last())
        .map(Clip::timeline_end_tick)
        .unwrap_or(0)
        .max(0)
}

/// 成片导出范围（时间线坐标）。未设置入出点时返回整条时间线 `[0, duration)`。
pub fn export_range_tick(project: &ProjectV2) -> TickRange {
    let duration = timeline_duration_tick(project);
    match (project.settings.export_in_tick, project.settings.export_out_tick) {
        (Some(start), Some(end)) => TickRange::new(start.clamp(0, duration), end.clamp(0, duration)),
        _ => TickRange::new(0, duration),
    }
}

/// 主视频轨与成片导出范围求交后的有效区间（按时间线顺序，用于导出/时长计算）。
pub fn effective_export_ranges(project: &ProjectV2) -> Vec<TickRange> {
    let Some(track) = project.primary_video_track() else {
        return Vec::new();
    };
    let scope = export_range_tick(project);
    intersect_track_with_scope(track, scope)
}

fn intersect_track_with_scope(track: &Track, scope: TickRange) -> Vec<TickRange> {
    let mut out = Vec::new();
    for clip in &track.clips {
        if !clip.enabled {
            continue;
        }
        let start = clip.timeline_start_tick.max(scope.start_tick);
        let end = clip.timeline_end_tick().min(scope.end_tick);
        if end > start {
            out.push(TickRange::new(start, end));
        }
    }
    out
}

/// 成片时长（计入入出点裁剪）。没有视频时用主音频轨同样计算。
pub fn export_duration_tick(project: &ProjectV2) -> Ticks {
    let mut ranges = effective_export_ranges(project);
    if ranges.is_empty() {
        if let Some(track) = project.primary_audio_track() {
            ranges = intersect_track_with_scope(track, export_range_tick(project));
        }
    }
    ranges.iter().map(TickRange::duration).sum()
}

/// 把时间线时间（相对片段起点或绝对）换算为源时间；不在片段内返回 `None`。
pub fn timeline_to_source_tick(clip: &Clip, timeline_tick: Ticks) -> Option<Ticks> {
    if !clip.enabled {
        return None;
    }
    let local = timeline_tick.checked_sub(clip.timeline_start_tick)?;
    if local < 0 || local > clip.timeline_duration_tick() {
        return None;
    }
    let offset = (local as f64 * clip.speed).round() as i64;
    let source_tick = clip.source_in_tick.saturating_add(offset);
    (source_tick >= clip.source_in_tick && source_tick <= clip.source_out_tick).then_some(source_tick)
}

/// 找到包含给定时间线 tick 的主视频片段。
pub fn clip_at_timeline_tick(project: &ProjectV2, timeline_tick: Ticks) -> Option<&Clip> {
    project
        .primary_video_track()?
        .clips
        .iter()
        .find(|c| c.enabled && timeline_tick >= c.timeline_start_tick && timeline_tick < c.timeline_end_tick())
}

/// 该轨道是否是 P0 的序列轨（要求从 0 开始连续无空洞）。
pub fn is_sequence_track(kind: TrackKind) -> bool {
    matches!(kind, TrackKind::Video | TrackKind::Audio)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::{ClipId, ProjectId, SourceId};

    fn clip(id: &str, in_tick: Ticks, out_tick: Ticks, start: Ticks, speed: f64) -> Clip {
        Clip {
            id: ClipId::new(id),
            source_id: SourceId::new("src_1"),
            source_in_tick: in_tick,
            source_out_tick: out_tick,
            timeline_start_tick: start,
            speed,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        }
    }

    #[test]
    fn timeline_and_export_duration_respect_scope() {
        let mut p = ProjectV2::empty(ProjectId::new("prj"), "x", "now");
        let sec = crate::time::TICKS_PER_SECOND;
        p.primary_video_track_mut().unwrap().clips = vec![
            clip("c1", 0, 2 * sec, 0, 1.0),
            clip("c2", 2 * sec, 6 * sec, 2 * sec, 1.0),
        ];
        assert_eq!(timeline_duration_tick(&p), 6 * sec);
        assert_eq!(export_duration_tick(&p), 6 * sec);
        p.settings.export_in_tick = Some(sec);
        p.settings.export_out_tick = Some(4 * sec);
        assert_eq!(
            effective_export_ranges(&p),
            vec![TickRange::new(sec, 2 * sec), TickRange::new(2 * sec, 4 * sec)]
        );
        assert_eq!(export_duration_tick(&p), 3 * sec);
    }

    #[test]
    fn timeline_to_source_respects_speed() {
        let c = clip("c1", 10, 10 + 3_000_000, 0, 1.5);
        let source = timeline_to_source_tick(&c, 1_000_000).unwrap();
        assert_eq!(source, 10 + 1_500_000);
        assert!(timeline_to_source_tick(&c, 2_000_001).is_none());
    }
}