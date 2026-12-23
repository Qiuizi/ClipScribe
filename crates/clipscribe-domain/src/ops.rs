//! 原子编辑操作：时间线、片段、序列、工程设置、字幕。
//!
//! 所有操作作用于 `ProjectV2` 并通过 `apply_op` 保证事务性：先克隆工作副本，
//! 成功且通过不变量校验后才写回；任何一步失败都不会留下半成品。

use crate::error::{AppError, ErrorCode, Result};
use crate::ids::{
    CaptionId, ClipId, IdGen, SourceId, TrackId, PREFIX_CAPTION, PREFIX_CLIP, PREFIX_LINK_GROUP,
    PREFIX_TRACK,
};
use crate::invariants::{
    ensure_valid, validate_caption_style, SPEED_MAX, SPEED_MIN, VOLUME_MAX, VOLUME_MIN,
};
use crate::project::{
    Aspect, Caption, CaptionSource, CaptionStyle, Clip, ClipOverlay, ProjectV2, Quality, Track,
    TrackKind, TransitionKind,
};
use crate::time::{
    format_timecode, scaled_duration, TickRange, Ticks, MIN_SEGMENT_TICKS, TICKS_PER_MILLISECOND,
};
use crate::timeline::timeline_duration_tick;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

fn default_true() -> bool {
    true
}

fn default_caption_source() -> CaptionSource {
    CaptionSource::Manual
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum RippleMode {
    ShiftFollowing,
}

impl Default for RippleMode {
    fn default() -> Self {
        Self::ShiftFollowing
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CaptionDraft {
    pub start_tick: Ticks,
    pub end_tick: Ticks,
    pub text: String,
}

/// 一条可序列化的编辑指令。字段命名与 P0 详细设计第 4 节保持一致。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "op")]
pub enum EditOp {
    #[serde(rename = "timeline.split", rename_all = "camelCase")]
    TimelineSplit {
        clip_id: ClipId,
        at_timeline_tick: Ticks,
        #[serde(default = "default_true")]
        linked: bool,
    },
    #[serde(rename = "timeline.remove_clips", rename_all = "camelCase")]
    TimelineRemoveClips {
        clip_ids: Vec<ClipId>,
        #[serde(default)]
        ripple: RippleMode,
    },
    #[serde(rename = "timeline.move", rename_all = "camelCase")]
    TimelineMove {
        clip_id: ClipId,
        to_index: usize,
    },
    #[serde(rename = "timeline.remove_source_ranges", rename_all = "camelCase")]
    TimelineRemoveSourceRanges {
        source_id: SourceId,
        ranges: Vec<TickRange>,
        #[serde(default)]
        ripple: RippleMode,
    },
    #[serde(rename = "timeline.set_export_range", rename_all = "camelCase")]
    TimelineSetExportRange {
        #[serde(default)]
        in_tick: Option<Ticks>,
        #[serde(default)]
        out_tick: Option<Ticks>,
    },
    #[serde(rename = "clip.set_speed", rename_all = "camelCase")]
    ClipSetSpeed {
        clip_id: ClipId,
        speed: f64,
        #[serde(default = "default_true")]
        linked: bool,
    },
    #[serde(rename = "clip.set_volume", rename_all = "camelCase")]
    ClipSetVolume {
        clip_id: ClipId,
        volume: f64,
        #[serde(default = "default_true")]
        linked: bool,
    },
    #[serde(rename = "sequence.set_fades", rename_all = "camelCase")]
    SequenceSetFades {
        #[serde(default)]
        fade_in_tick: Ticks,
        #[serde(default)]
        fade_out_tick: Ticks,
    },
    #[serde(rename = "project.set_aspect", rename_all = "camelCase")]
    ProjectSetAspect {
        aspect: Aspect,
    },
    #[serde(rename = "project.set_quality", rename_all = "camelCase")]
    ProjectSetQuality {
        quality: Quality,
    },
    #[serde(rename = "project.set_blurred_background", rename_all = "camelCase")]
    ProjectSetBlurredBackground {
        enabled: bool,
    },
    #[serde(rename = "captions.add", rename_all = "camelCase")]
    CaptionsAdd {
        start_tick: Ticks,
        end_tick: Ticks,
        text: String,
        #[serde(default = "default_caption_source")]
        source: CaptionSource,
    },
    #[serde(rename = "captions.update", rename_all = "camelCase")]
    CaptionsUpdate {
        caption_id: CaptionId,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        start_tick: Option<Ticks>,
        #[serde(default)]
        end_tick: Option<Ticks>,
    },
    #[serde(rename = "captions.delete", rename_all = "camelCase")]
    CaptionsDelete {
        caption_ids: Vec<CaptionId>,
    },
    #[serde(rename = "captions.replace_all", rename_all = "camelCase")]
    CaptionsReplaceAll {
        cues: Vec<CaptionDraft>,
        #[serde(default = "default_caption_source")]
        source: CaptionSource,
    },
    #[serde(rename = "captions.set_style", rename_all = "camelCase")]
    CaptionsSetStyle {
        style: CaptionStyle,
    },
    #[serde(rename = "track.add", rename_all = "camelCase")]
    TrackAdd {
        kind: TrackKind,
        #[serde(default)]
        name: String,
    },
    #[serde(rename = "clip.add", rename_all = "camelCase")]
    ClipAdd {
        track_id: TrackId,
        source_id: SourceId,
        source_in_tick: Ticks,
        source_out_tick: Ticks,
        timeline_start_tick: Ticks,
        #[serde(default)]
        speed: Option<f64>,
        #[serde(default)]
        volume: Option<f64>,
        #[serde(default)]
        audio_fade_in_tick: Option<Ticks>,
        #[serde(default)]
        audio_fade_out_tick: Option<Ticks>,
        #[serde(default)]
        overlay: Option<ClipOverlay>,
    },
    #[serde(rename = "clip.set_audio", rename_all = "camelCase")]
    ClipSetAudio {
        clip_id: ClipId,
        #[serde(default)]
        volume: Option<f64>,
        #[serde(default)]
        audio_fade_in_tick: Option<Ticks>,
        #[serde(default)]
        audio_fade_out_tick: Option<Ticks>,
    },
    #[serde(rename = "clip.set_overlay", rename_all = "camelCase")]
    ClipSetOverlay {
        clip_id: ClipId,
        #[serde(default)]
        overlay: Option<ClipOverlay>,
    },
    #[serde(rename = "sequence.set_transition", rename_all = "camelCase")]
    SequenceSetTransition {
        transition: TransitionKind,
        #[serde(default)]
        duration_tick: Option<Ticks>,
    },
    #[serde(rename = "project.set_audio_processing", rename_all = "camelCase")]
    ProjectSetAudioProcessing {
        #[serde(default)]
        voice_denoise: Option<bool>,
        #[serde(default)]
        loudness_normalize: Option<bool>,
        #[serde(default)]
        duck_music: Option<bool>,
    },
}

impl EditOp {
    /// 稳定操作名，用于日志、审计和回执。
    pub fn name(&self) -> &'static str {
        match self {
            Self::TimelineSplit { .. } => "timeline.split",
            Self::TimelineRemoveClips { .. } => "timeline.remove_clips",
            Self::TimelineMove { .. } => "timeline.move",
            Self::TimelineRemoveSourceRanges { .. } => "timeline.remove_source_ranges",
            Self::TimelineSetExportRange { .. } => "timeline.set_export_range",
            Self::ClipSetSpeed { .. } => "clip.set_speed",
            Self::ClipSetVolume { .. } => "clip.set_volume",
            Self::SequenceSetFades { .. } => "sequence.set_fades",
            Self::ProjectSetAspect { .. } => "project.set_aspect",
            Self::ProjectSetQuality { .. } => "project.set_quality",
            Self::ProjectSetBlurredBackground { .. } => "project.set_blurred_background",
            Self::CaptionsAdd { .. } => "captions.add",
            Self::CaptionsUpdate { .. } => "captions.update",
            Self::CaptionsDelete { .. } => "captions.delete",
            Self::CaptionsReplaceAll { .. } => "captions.replace_all",
            Self::CaptionsSetStyle { .. } => "captions.set_style",
            Self::TrackAdd { .. } => "track.add",
            Self::ClipAdd { .. } => "clip.add",
            Self::ClipSetAudio { .. } => "clip.set_audio",
            Self::ClipSetOverlay { .. } => "clip.set_overlay",
            Self::SequenceSetTransition { .. } => "sequence.set_transition",
            Self::ProjectSetAudioProcessing { .. } => "project.set_audio_processing",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AffectedRange {
    pub track_id: String,
    pub start_tick: Ticks,
    pub end_tick: Ticks,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct OpEffect {
    pub summary: String,
    #[serde(default)]
    pub affected_ranges: Vec<AffectedRange>,
    #[serde(default)]
    pub removed_source_ticks: Ticks,
}

/// 事务性应用一条编辑操作。失败时 `project` 保持不变。
pub fn apply_op(project: &mut ProjectV2, op: &EditOp, id_gen: &dyn IdGen) -> Result<OpEffect> {
    let before = project.clone();
    let mut working = project.clone();
    let effect = apply_op_inner(&mut working, &before, op, id_gen)?;
    ensure_valid(&working)?;
    *project = working;
    Ok(effect)
}

fn apply_op_inner(
    work: &mut ProjectV2,
    before: &ProjectV2,
    op: &EditOp,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    match op {
        EditOp::TimelineSplit {
            clip_id,
            at_timeline_tick,
            linked,
        } => op_split(work, before, clip_id, *at_timeline_tick, *linked, id_gen),
        EditOp::TimelineRemoveClips { clip_ids, .. } => {
            op_remove_clips(work, before, clip_ids, id_gen)
        }
        EditOp::TimelineMove { clip_id, to_index } => {
            op_move(work, before, clip_id, *to_index, id_gen)
        }
        EditOp::TimelineRemoveSourceRanges {
            source_id, ranges, ..
        } => op_remove_source_ranges(work, before, source_id, ranges, id_gen),
        EditOp::TimelineSetExportRange { in_tick, out_tick } => {
            op_set_export_range(work, *in_tick, *out_tick)
        }
        EditOp::ClipSetSpeed {
            clip_id,
            speed,
            linked,
        } => op_set_speed(work, before, clip_id, *speed, *linked, id_gen),
        EditOp::ClipSetVolume {
            clip_id,
            volume,
            linked,
        } => op_set_volume(work, clip_id, *volume, *linked),
        EditOp::SequenceSetFades {
            fade_in_tick,
            fade_out_tick,
        } => op_set_fades(work, *fade_in_tick, *fade_out_tick),
        EditOp::ProjectSetAspect { aspect } => {
            work.settings.aspect = *aspect;
            Ok(effect("已更新画幅设置"))
        }
        EditOp::ProjectSetQuality { quality } => {
            work.settings.quality = *quality;
            Ok(effect("已更新导出质量预设"))
        }
        EditOp::ProjectSetBlurredBackground { enabled } => {
            work.settings.blurred_background = *enabled;
            Ok(effect(if *enabled {
                "已开启模糊背景"
            } else {
                "已关闭模糊背景"
            }))
        }
        EditOp::CaptionsAdd {
            start_tick,
            end_tick,
            text,
            source,
        } => op_caption_add(work, *start_tick, *end_tick, text, *source, id_gen),
        EditOp::CaptionsUpdate {
            caption_id,
            text,
            start_tick,
            end_tick,
        } => op_caption_update(work, caption_id, text.as_deref(), *start_tick, *end_tick),
        EditOp::CaptionsDelete { caption_ids } => op_caption_delete(work, caption_ids),
        EditOp::CaptionsReplaceAll { cues, source } => {
            op_caption_replace_all(work, cues, *source, id_gen)
        }
        EditOp::CaptionsSetStyle { style } => {
            validate_caption_style(style)?;
            work.caption_style = style.clone();
            Ok(effect("已更新字幕样式"))
        }
        EditOp::TrackAdd { kind, name } => op_track_add(work, *kind, name, id_gen),
        EditOp::ClipAdd {
            track_id,
            source_id,
            source_in_tick,
            source_out_tick,
            timeline_start_tick,
            speed,
            volume,
            audio_fade_in_tick,
            audio_fade_out_tick,
            overlay,
        } => op_clip_add(
            work,
            track_id,
            source_id,
            *source_in_tick,
            *source_out_tick,
            *timeline_start_tick,
            *speed,
            *volume,
            *audio_fade_in_tick,
            *audio_fade_out_tick,
            overlay.clone(),
            id_gen,
        ),
        EditOp::ClipSetAudio {
            clip_id,
            volume,
            audio_fade_in_tick,
            audio_fade_out_tick,
        } => op_clip_set_audio(
            work,
            clip_id,
            *volume,
            *audio_fade_in_tick,
            *audio_fade_out_tick,
        ),
        EditOp::ClipSetOverlay { clip_id, overlay } => {
            op_clip_set_overlay(work, clip_id, overlay.clone())
        }
        EditOp::SequenceSetTransition {
            transition,
            duration_tick,
        } => op_set_transition(work, *transition, *duration_tick),
        EditOp::ProjectSetAudioProcessing {
            voice_denoise,
            loudness_normalize,
            duck_music,
        } => op_set_audio_processing(work, *voice_denoise, *loudness_normalize, *duck_music),
    }
}

fn effect(summary: impl Into<String>) -> OpEffect {
    OpEffect {
        summary: summary.into(),
        affected_ranges: Vec::new(),
        removed_source_ticks: 0,
    }
}

fn clip_not_found(id: &ClipId) -> AppError {
    AppError::new(ErrorCode::ClipNotFound, format!("找不到片段 {id}"))
}

fn find_clip<'a>(project: &'a ProjectV2, id: &ClipId) -> Option<(usize, usize, &'a Clip)> {
    for (ti, track) in project.tracks.iter().enumerate() {
        if let Some(ci) = track.clips.iter().position(|c| &c.id == id) {
            return Some((ti, ci, &track.clips[ci]));
        }
    }
    None
}

fn primary_video_track_index(project: &ProjectV2) -> Option<usize> {
    project
        .tracks
        .iter()
        .position(|t| t.kind == TrackKind::Video)
}

fn primary_audio_track_index(project: &ProjectV2) -> Option<usize> {
    project
        .tracks
        .iter()
        .position(|t| t.kind == TrackKind::Audio)
}

fn repack_track(track: &mut Track) {
    let mut cursor: Ticks = 0;
    for clip in &mut track.clips {
        clip.timeline_start_tick = cursor;
        cursor += clip.timeline_duration_tick();
    }
}

fn clamp_export_range(project: &mut ProjectV2) {
    let duration = timeline_duration_tick(project);
    if let (Some(start), Some(end)) = (
        project.settings.export_in_tick,
        project.settings.export_out_tick,
    ) {
        let new_start = start.clamp(0, duration);
        let new_end = end.clamp(0, duration);
        if new_end > new_start {
            project.settings.export_in_tick = Some(new_start);
            project.settings.export_out_tick = Some(new_end);
        } else {
            project.settings.export_in_tick = None;
            project.settings.export_out_tick = None;
        }
    }
}

// ---------------------------------------------------------------------------
// 时间线映射：编辑后把已有字幕（时间线坐标）重映射到新时间线
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct MapPiece {
    old_start: Ticks,
    old_end: Ticks,
    new_start: Ticks,
    new_end: Ticks,
}

fn timeline_map(before: &ProjectV2, after: &ProjectV2) -> Vec<MapPiece> {
    let (Some(old_track), Some(new_track)) = (
        before.primary_video_track(),
        after.primary_video_track(),
    ) else {
        return Vec::new();
    };
    let mut pieces = Vec::new();
    for old in &old_track.clips {
        if !old.enabled || old.timeline_duration_tick() <= 0 {
            continue;
        }
        for new in &new_track.clips {
            if !new.enabled || new.source_id != old.source_id {
                continue;
            }
            let a = old.source_in_tick.max(new.source_in_tick);
            let b = old.source_out_tick.min(new.source_out_tick);
            if b <= a {
                continue;
            }
            let os = old.timeline_start_tick + scaled_duration(a - old.source_in_tick, old.speed);
            let oe = old.timeline_start_tick + scaled_duration(b - old.source_in_tick, old.speed);
            let ns = new.timeline_start_tick + scaled_duration(a - new.source_in_tick, new.speed);
            let ne = new.timeline_start_tick + scaled_duration(b - new.source_in_tick, new.speed);
            if oe > os && ne > ns {
                pieces.push(MapPiece {
                    old_start: os,
                    old_end: oe,
                    new_start: ns,
                    new_end: ne,
                });
            }
        }
    }
    pieces.sort_by_key(|p| (p.old_start, p.new_start, p.old_end, p.new_end));

    // 合并「旧时间线连续 + 新时间线连续 + 缩放斜率相同」的相邻片段；
    // 这样 split 只是多了片段边界时不会把一条字幕切碎。
    let mut merged: Vec<MapPiece> = Vec::with_capacity(pieces.len());
    for piece in pieces {
        if let Some(last) = merged.last_mut() {
            if last.old_end == piece.old_start && last.new_end == piece.new_start {
                let old1 = last.old_end - last.old_start;
                let old2 = piece.old_end - piece.old_start;
                let new1 = last.new_end - last.new_start;
                let new2 = piece.new_end - piece.new_start;
                if old1 > 0
                    && old2 > 0
                    && (new1 as i128) * (old2 as i128) == (new2 as i128) * (old1 as i128)
                {
                    last.old_end = piece.old_end;
                    last.new_end = piece.new_end;
                    continue;
                }
            }
        }
        merged.push(piece);
    }
    merged
}

fn remap_captions(before: &ProjectV2, project: &mut ProjectV2, id_gen: &dyn IdGen) {
    let pieces = timeline_map(before, project);
    let min_overlap = 10 * TICKS_PER_MILLISECOND;
    let old_captions = std::mem::take(&mut project.captions);
    let mut ordered: Vec<(Ticks, usize, Caption)> = Vec::new();
    let mut order = 0usize;

    for caption in old_captions {
        let mut parts: Vec<Caption> = Vec::new();
        for piece in &pieces {
            let overlap_start = caption.start_tick.max(piece.old_start);
            let overlap_end = caption.end_tick.min(piece.old_end);
            if overlap_end <= overlap_start || overlap_end - overlap_start < min_overlap {
                continue;
            }
            let old_len = piece.old_end - piece.old_start;
            let new_len = piece.new_end - piece.new_start;
            if old_len <= 0 || new_len <= 0 {
                continue;
            }
            let map_tick = |t: Ticks| -> Ticks {
                let rel = (t - piece.old_start) as f64;
                piece.new_start + (rel * new_len as f64 / old_len as f64).round() as Ticks
            };
            let new_start = map_tick(overlap_start);
            let new_end = map_tick(overlap_end);
            if new_end <= new_start {
                continue;
            }
            // 同一条字幕被片段边界切开但映射后仍首尾相接时，合并回一条。
            if let Some(last) = parts.last_mut() {
                if last.end_tick == new_start {
                    last.end_tick = new_end;
                    continue;
                }
            }
            let id = if parts.is_empty() {
                caption.id.clone()
            } else {
                CaptionId::new(id_gen.next(PREFIX_CAPTION))
            };
            parts.push(Caption {
                id,
                start_tick: new_start,
                end_tick: new_end,
                text: caption.text.clone(),
                source: caption.source,
                sentence_id: caption.sentence_id.clone(),
            });
        }
        for part in parts {
            ordered.push((part.start_tick, order, part));
            order += 1;
        }
    }
    ordered.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    project.captions = ordered.into_iter().map(|(_, _, c)| c).collect();
}

// ---------------------------------------------------------------------------
// 时间线操作
// ---------------------------------------------------------------------------

fn op_split(
    work: &mut ProjectV2,
    before: &ProjectV2,
    clip_id: &ClipId,
    at: Ticks,
    linked: bool,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    let (track_idx, clip_idx, target) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    if Some(track_idx) != primary_video_track_index(work)
        && Some(track_idx) != primary_audio_track_index(work)
    {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "B-roll / 画中画 / 音乐轨上的片段暂不支持分割",
        ));
    }
    let target = target.clone();
    if at <= target.timeline_start_tick || at >= target.timeline_end_tick() {
        return Err(AppError::invalid("分割点必须在片段内部（不含首尾）"));
    }
    let local = at - target.timeline_start_tick;
    let source_at = target.source_in_tick + (local as f64 * target.speed).round() as Ticks;
    if source_at - target.source_in_tick < MIN_SEGMENT_TICKS
        || target.source_out_tick - source_at < MIN_SEGMENT_TICKS
    {
        return Err(AppError::new(
            ErrorCode::MinDuration,
            "分割后的两段都不能短于 0.05 秒",
        ));
    }
    let group = target.link_group.clone();
    if group.is_some() && !linked {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "P0 不支持只分割链接组中的单个片段，请保持 linked=true",
        ));
    }
    let new_group = group.as_ref().map(|_| id_gen.next(PREFIX_LINK_GROUP));
    let mut touched_tracks = Vec::new();

    for (ti, track) in work.tracks.iter_mut().enumerate() {
        let mut matched = false;
        let mut new_clips = Vec::with_capacity(track.clips.len() + 1);
        for clip in &track.clips {
            let belongs = match &group {
                Some(g) => clip.link_group.as_deref() == Some(g.as_str()),
                None => &clip.id == clip_id,
            };
            if !belongs {
                new_clips.push(clip.clone());
                continue;
            }
            if clip.timeline_start_tick != target.timeline_start_tick
                || clip.source_in_tick != target.source_in_tick
                || clip.source_out_tick != target.source_out_tick
                || clip.speed != target.speed
            {
                return Err(AppError::new(
                    ErrorCode::InvariantViolation,
                    "链接组内的片段时间不一致，无法同步分割",
                ));
            }
            matched = true;
            let mut left = clip.clone();
            left.source_out_tick = source_at;
            let mut right = clip.clone();
            right.id = ClipId::new(id_gen.next(PREFIX_CLIP));
            right.source_in_tick = source_at;
            if let (Some(old_group), Some(new_group)) = (&group, &new_group) {
                left.link_group = Some(old_group.clone());
                right.link_group = Some(new_group.clone());
            }
            new_clips.push(left);
            new_clips.push(right);
        }
        if matched {
            track.clips = new_clips;
            repack_track(track);
            touched_tracks.push(ti);
        }
    }
    let _ = track_idx;
    let _ = clip_idx;
    clamp_export_range(work);
    remap_captions(before, work, id_gen);

    let summary = format!(
        "在 {} 处分割片段 {}（{}）",
        format_timecode(at),
        clip_id,
        if group.is_some() { "同步音视频" } else { "单片段" }
    );
    let mut out = effect(summary);
    if let Some(ti) = touched_tracks.first() {
        out.affected_ranges.push(AffectedRange {
            track_id: work.tracks[*ti].id.to_string(),
            start_tick: at,
            end_tick: at,
        });
    }
    Ok(out)
}

fn op_remove_clips(
    work: &mut ProjectV2,
    before: &ProjectV2,
    clip_ids: &[ClipId],
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    if clip_ids.is_empty() {
        return Err(AppError::invalid("clipIds 不能为空"));
    }
    let mut removed_ids: HashSet<ClipId> = HashSet::new();
    let mut removed_groups: HashSet<String> = HashSet::new();
    for id in clip_ids {
        let (_, _, clip) = find_clip(work, id).ok_or_else(|| clip_not_found(id))?;
        if let Some(group) = &clip.link_group {
            removed_groups.insert(group.clone());
        } else {
            removed_ids.insert(id.clone());
        }
    }

    let mut removed_old_ranges = Vec::new();
    if let Some(v_idx) = primary_video_track_index(work) {
        let track_id = work.tracks[v_idx].id.to_string();
        for clip in &work.tracks[v_idx].clips {
            let by_group = clip
                .link_group
                .as_ref()
                .is_some_and(|g| removed_groups.contains(g));
            if by_group || removed_ids.contains(&clip.id) {
                removed_old_ranges.push(AffectedRange {
                    track_id: track_id.clone(),
                    start_tick: clip.timeline_start_tick,
                    end_tick: clip.timeline_end_tick(),
                });
            }
        }
    }

    let primary_video = primary_video_track_index(work);
    let primary_audio = primary_audio_track_index(work);
    let mut removed_count = 0usize;
    for (ti, track) in work.tracks.iter_mut().enumerate() {
        let before_len = track.clips.len();
        track.clips.retain(|clip| {
            let by_group = clip
                .link_group
                .as_ref()
                .is_some_and(|g| removed_groups.contains(g));
            !(by_group || removed_ids.contains(&clip.id))
        });
        removed_count += before_len - track.clips.len();
        // 只有主视频/主对白轨需要 ripple 重排；B-roll/音乐轨保留各自时间位置。
        if Some(ti) == primary_video || Some(ti) == primary_audio {
            repack_track(track);
        }
    }
    clamp_export_range(work);
    remap_captions(before, work, id_gen);
    let mut out = effect(format!(
        "移除 {} 个片段（含链接音频共 {} 个对象），后续片段前移",
        clip_ids.len(),
        removed_count
    ));
    out.affected_ranges = removed_old_ranges;
    Ok(out)
}

fn linked_audio_groups_match(project: &ProjectV2) -> Result<()> {
    let Some(v_idx) = primary_video_track_index(project) else {
        return Err(AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"));
    };
    let Some(a_idx) = primary_audio_track_index(project) else {
        return Ok(());
    };
    let audio = &project.tracks[a_idx].clips;
    if audio.is_empty() {
        return Ok(());
    }
    let video = &project.tracks[v_idx].clips;
    let mut video_groups: HashSet<&str> = HashSet::new();
    for clip in video {
        let Some(group) = clip.link_group.as_deref() else {
            return Err(AppError::new(
                ErrorCode::NotSupported,
                "主视频轨存在未链接片段，但音频轨非空；P0 暂不支持这种混合结构",
            ));
        };
        video_groups.insert(group);
    }
    let mut audio_groups: HashSet<&str> = HashSet::new();
    for clip in audio {
        let Some(group) = clip.link_group.as_deref() else {
            return Err(AppError::new(
                ErrorCode::NotSupported,
                "音频轨存在未链接片段，P0 仅支持与主视频成对链接的音频",
            ));
        };
        audio_groups.insert(group);
    }
    if video_groups != audio_groups {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "主视频与主音频的链接组不一一对应，P0 暂不支持",
        ));
    }
    Ok(())
}

fn op_move(
    work: &mut ProjectV2,
    before: &ProjectV2,
    clip_id: &ClipId,
    to_index: usize,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    let (clip_track_idx, _, clip) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    let clip = clip.clone();
    let v_idx = primary_video_track_index(work)
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;

    let from_index = if work.tracks[clip_track_idx].kind == TrackKind::Video && clip_track_idx == v_idx {
        work.tracks[v_idx]
            .clips
            .iter()
            .position(|c| c.id == *clip_id)
            .ok_or_else(|| clip_not_found(clip_id))?
    } else if let Some(group) = clip.link_group.as_deref() {
        work.tracks[v_idx]
            .clips
            .iter()
            .position(|c| c.link_group.as_deref() == Some(group))
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotSupported,
                    "该片段没有对应的主视频片段，P0 暂不支持单独移动音频",
                )
            })?
    } else {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "P0 只支持移动主视频序列中的片段",
        ));
    };

    let len = work.tracks[v_idx].clips.len();
    if to_index >= len {
        return Err(AppError::invalid(format!(
            "目标位置 {to_index} 越界，当前片段数为 {len}"
        )));
    }
    if from_index == to_index {
        return Ok(effect(format!("片段已在第 {} 位，无需移动", to_index + 1)));
    }
    linked_audio_groups_match(work)?;

    let moved = work.tracks[v_idx].clips.remove(from_index);
    work.tracks[v_idx].clips.insert(to_index, moved);
    repack_track(&mut work.tracks[v_idx]);

    let new_order: Vec<String> = work.tracks[v_idx]
        .clips
        .iter()
        .filter_map(|c| c.link_group.clone())
        .collect();
    let position_by_group: HashMap<String, usize> = new_order
        .into_iter()
        .enumerate()
        .map(|(pos, group)| (group, pos))
        .collect();

    if let Some(a_idx) = primary_audio_track_index(work) {
        if !work.tracks[a_idx].clips.is_empty() {
            let mut audio_clips = std::mem::take(&mut work.tracks[a_idx].clips);
            audio_clips.sort_by_key(|c| {
                c.link_group
                    .as_ref()
                    .and_then(|g| position_by_group.get(g).copied())
                    .unwrap_or(usize::MAX)
            });
            work.tracks[a_idx].clips = audio_clips;
            repack_track(&mut work.tracks[a_idx]);
        }
    }

    clamp_export_range(work);
    remap_captions(before, work, id_gen);
    let mut out = effect(format!(
        "将片段 {} 从第 {} 位移到第 {} 位",
        clip_id,
        from_index + 1,
        to_index + 1
    ));
    out.affected_ranges.push(AffectedRange {
        track_id: work.tracks[v_idx].id.to_string(),
        start_tick: 0,
        end_tick: timeline_duration_tick(work),
    });
    Ok(out)
}

fn normalize_source_ranges(ranges: &[TickRange]) -> Result<Vec<TickRange>> {
    if ranges.is_empty() {
        return Err(AppError::invalid("ranges 不能为空"));
    }
    let mut sorted: Vec<TickRange> = Vec::with_capacity(ranges.len());
    for r in ranges {
        if r.start_tick < 0 || r.end_tick <= r.start_tick {
            return Err(AppError::invalid(format!(
                "待删除源区间无效：[{}, {})",
                r.start_tick, r.end_tick
            )));
        }
        sorted.push(*r);
    }
    sorted.sort_by_key(|r| (r.start_tick, r.end_tick));
    let mut merged: Vec<TickRange> = Vec::with_capacity(sorted.len());
    for r in sorted {
        if let Some(last) = merged.last_mut() {
            if r.start_tick <= last.end_tick {
                last.end_tick = last.end_tick.max(r.end_tick);
                continue;
            }
        }
        merged.push(r);
    }
    Ok(merged)
}

fn subtract_ranges(in_tick: Ticks, out_tick: Ticks, ranges: &[TickRange]) -> Vec<(Ticks, Ticks)> {
    let mut chunks = Vec::new();
    let mut cursor = in_tick;
    for r in ranges {
        if r.end_tick <= cursor {
            continue;
        }
        if r.start_tick >= out_tick {
            break;
        }
        if r.start_tick > cursor {
            let end = r.start_tick.min(out_tick);
            if end > cursor {
                chunks.push((cursor, end));
            }
        }
        cursor = cursor.max(r.end_tick);
        if cursor >= out_tick {
            break;
        }
    }
    if cursor < out_tick {
        chunks.push((cursor, out_tick));
    }
    chunks.retain(|(a, b)| b - a >= MIN_SEGMENT_TICKS);
    chunks
}

fn op_remove_source_ranges(
    work: &mut ProjectV2,
    before: &ProjectV2,
    source_id: &SourceId,
    ranges: &[TickRange],
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    if !work.sources.iter().any(|s| &s.id == source_id) {
        return Err(AppError::new(
            ErrorCode::SourceNotFound,
            format!("找不到素材 {source_id}"),
        ));
    }
    let ranges = normalize_source_ranges(ranges)?;
    let v_idx = primary_video_track_index(work)
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;
    // 只约束主视频/主对白轨引用同一素材；B-roll、音乐轨允许引用其他素材。
    let primary_audio_for_check = primary_audio_track_index(work);
    for (ti, track) in work.tracks.iter().enumerate() {
        if Some(ti) != Some(v_idx) && Some(ti) != primary_audio_for_check {
            continue;
        }
        if track.kind != TrackKind::Video && track.kind != TrackKind::Audio {
            continue;
        }
        for clip in &track.clips {
            if &clip.source_id != source_id {
                return Err(AppError::new(
                    ErrorCode::UnsupportedMultiSource,
                    "主轨片段必须引用同一素材才能按源区间删除；B-roll / 音乐请直接移除片段",
                )
                .with_details(serde_json::json!({ "trackIndex": ti })));
            }
        }
    }
    // 校验音频配对关系（链接组集合一致且一一对应）。
    linked_audio_groups_match(work)?;

    let a_idx = primary_audio_track_index(work);
    let audio_empty = a_idx
        .map(|i| work.tracks[i].clips.is_empty())
        .unwrap_or(true);
    let audio_by_group: HashMap<String, Clip> = if let (Some(ai), false) = (a_idx, audio_empty) {
        work.tracks[ai]
            .clips
            .iter()
            .filter_map(|c| c.link_group.clone().map(|g| (g, c.clone())))
            .collect()
    } else {
        HashMap::new()
    };

    let old_video = work.tracks[v_idx].clips.clone();
    let mut new_video: Vec<Clip> = Vec::new();
    let mut new_audio: Vec<Clip> = Vec::new();
    let mut removed_source_ticks: Ticks = 0;

    for clip in &old_video {
        let chunks = subtract_ranges(clip.source_in_tick, clip.source_out_tick, &ranges);
        let covered: Ticks = chunks.iter().map(|(a, b)| b - a).sum();
        removed_source_ticks += clip.source_duration_tick() - covered;
        let audio_partner = clip
            .link_group
            .as_ref()
            .and_then(|g| audio_by_group.get(g))
            .cloned();
        if clip.link_group.is_some() && !audio_empty && audio_partner.is_none() {
            return Err(AppError::new(
                ErrorCode::InvariantViolation,
                "链接组缺少对应的音频片段",
            ));
        }

        for (chunk_index, (chunk_in, chunk_out)) in chunks.into_iter().enumerate() {
            let mut v = clip.clone();
            v.source_in_tick = chunk_in;
            v.source_out_tick = chunk_out;
            if chunk_index == 0 {
                new_video.push(v);
                if let Some(partner) = &audio_partner {
                    let mut a = partner.clone();
                    a.source_in_tick = chunk_in;
                    a.source_out_tick = chunk_out;
                    new_audio.push(a);
                }
            } else {
                v.id = ClipId::new(id_gen.next(PREFIX_CLIP));
                match &clip.link_group {
                    Some(_) => {
                        let new_group = id_gen.next(PREFIX_LINK_GROUP);
                        v.link_group = Some(new_group.clone());
                        new_video.push(v);
                        if let Some(partner) = &audio_partner {
                            let mut a = partner.clone();
                            a.id = ClipId::new(id_gen.next(PREFIX_CLIP));
                            a.source_in_tick = chunk_in;
                            a.source_out_tick = chunk_out;
                            a.link_group = Some(new_group);
                            new_audio.push(a);
                        }
                    }
                    None => {
                        v.link_group = None;
                        new_video.push(v);
                    }
                }
            }
        }
    }

    work.tracks[v_idx].clips = new_video;
    repack_track(&mut work.tracks[v_idx]);
    if let Some(ai) = a_idx {
        if !audio_empty {
            work.tracks[ai].clips = new_audio;
            repack_track(&mut work.tracks[ai]);
        }
    }
    clamp_export_range(work);
    remap_captions(before, work, id_gen);

    let mut out = effect(format!(
        "删除 {} 处源区间，重排后保留 {} 个片段，受影响素材 {}",
        ranges.len(),
        work.tracks[v_idx].clips.len(),
        source_id
    ));
    out.removed_source_ticks = removed_source_ticks.max(0);
    out.affected_ranges.push(AffectedRange {
        track_id: work.tracks[v_idx].id.to_string(),
        start_tick: 0,
        end_tick: timeline_duration_tick(work),
    });
    Ok(out)
}

fn op_set_export_range(
    work: &mut ProjectV2,
    in_tick: Option<Ticks>,
    out_tick: Option<Ticks>,
) -> Result<OpEffect> {
    match (in_tick, out_tick) {
        (None, None) => {
            work.settings.export_in_tick = None;
            work.settings.export_out_tick = None;
            Ok(effect("已清除导出入出点，导出整条时间线"))
        }
        (Some(start), Some(end)) => {
            let duration = timeline_duration_tick(work);
            if duration <= 0 {
                return Err(AppError::new(
                    ErrorCode::EmptySequence,
                    "时间线为空，无法设置导出范围",
                ));
            }
            if start < 0 || end <= start {
                return Err(AppError::invalid("导出起点必须小于终点，且起点不能为负"));
            }
            if end > duration {
                return Err(AppError::invalid(format!(
                    "导出终点超出时间线时长 {}",
                    format_timecode(duration)
                )));
            }
            work.settings.export_in_tick = Some(start);
            work.settings.export_out_tick = Some(end);
            Ok(effect(format!(
                "导出范围设为 {} – {}",
                format_timecode(start),
                format_timecode(end)
            )))
        }
        _ => Err(AppError::invalid("导出起点与终点必须同时提供或同时为空")),
    }
}

fn op_set_speed(
    work: &mut ProjectV2,
    before: &ProjectV2,
    clip_id: &ClipId,
    speed: f64,
    linked: bool,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    if !speed.is_finite() || !(SPEED_MIN..=SPEED_MAX).contains(&speed) {
        return Err(AppError::invalid(format!(
            "速度必须在 {SPEED_MIN}–{SPEED_MAX} 之间"
        )));
    }
    let (_, _, clip) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    let group = clip.link_group.clone();
    if group.is_some() && !linked {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "P0 不支持只修改链接组中的单个片段，请保持 linked=true",
        ));
    }
    let target_ids: HashSet<ClipId> = match &group {
        Some(g) => work
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .filter(|c| c.link_group.as_deref() == Some(g.as_str()))
            .map(|c| c.id.clone())
            .collect(),
        None => HashSet::from([clip_id.clone()]),
    };
    let primary_video = primary_video_track_index(work);
    let primary_audio = primary_audio_track_index(work);
    let mut touched_tracks = Vec::new();
    for (ti, track) in work.tracks.iter_mut().enumerate() {
        let mut touched = false;
        for c in &mut track.clips {
            if target_ids.contains(&c.id) {
                c.speed = speed;
                touched = true;
            }
        }
        if touched {
            if Some(ti) == primary_video || Some(ti) == primary_audio {
                repack_track(track);
            }
            touched_tracks.push(ti);
        }
    }
    clamp_export_range(work);
    remap_captions(before, work, id_gen);

    let mut out = effect(format!(
        "将片段 {} 的速度设为 {:.2}×{}",
        clip_id,
        speed,
        if group.is_some() { "（同步链接音频）" } else { "" }
    ));
    if let Some(ti) = touched_tracks.first() {
        out.affected_ranges.push(AffectedRange {
            track_id: work.tracks[*ti].id.to_string(),
            start_tick: 0,
            end_tick: timeline_duration_tick(work),
        });
    }
    Ok(out)
}

fn op_set_volume(
    work: &mut ProjectV2,
    clip_id: &ClipId,
    volume: f64,
    linked: bool,
) -> Result<OpEffect> {
    if !volume.is_finite() || !(VOLUME_MIN..=VOLUME_MAX).contains(&volume) {
        return Err(AppError::invalid(format!(
            "音量必须在 {VOLUME_MIN}–{VOLUME_MAX} 之间"
        )));
    }
    let (_, _, clip) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    let group = clip.link_group.clone();
    if group.is_some() && !linked {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "P0 不支持只修改链接组中的单个片段，请保持 linked=true",
        ));
    }
    let target_ids: HashSet<ClipId> = match &group {
        Some(g) => work
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .filter(|c| c.link_group.as_deref() == Some(g.as_str()))
            .map(|c| c.id.clone())
            .collect(),
        None => HashSet::from([clip_id.clone()]),
    };
    for track in &mut work.tracks {
        for c in &mut track.clips {
            if target_ids.contains(&c.id) {
                c.volume = volume;
            }
        }
    }
    Ok(effect(format!(
        "将片段 {} 的音量设为 {:.2}×{}",
        clip_id,
        volume,
        if group.is_some() { "（同步链接音频）" } else { "" }
    )))
}

fn op_set_fades(work: &mut ProjectV2, fade_in_tick: Ticks, fade_out_tick: Ticks) -> Result<OpEffect> {
    if fade_in_tick < 0 || fade_out_tick < 0 {
        return Err(AppError::invalid("淡入淡出时长不能为负"));
    }
    work.settings.fade_in_tick = fade_in_tick;
    work.settings.fade_out_tick = fade_out_tick;
    Ok(effect(format!(
        "淡入 {} / 淡出 {}",
        format_timecode(fade_in_tick),
        format_timecode(fade_out_tick)
    )))
}

// ---------------------------------------------------------------------------
// 多轨（B-roll / 画中画 / 音乐 / 转场 / 音频处理）操作
// ---------------------------------------------------------------------------

fn op_track_add(
    work: &mut ProjectV2,
    kind: TrackKind,
    name: &str,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    if !matches!(kind, TrackKind::Video | TrackKind::Audio) {
        return Err(AppError::invalid("只能添加视频或音频辅助轨（B-roll / 画中画 / 音乐）"));
    }
    if work.tracks.len() >= 12 {
        return Err(AppError::invalid("轨道数量已达上限（最多 12 条）"));
    }
    let default_name = match kind {
        TrackKind::Video => "B-roll",
        TrackKind::Audio => "音乐",
        _ => "辅助轨",
    };
    let name = if name.trim().is_empty() {
        default_name.to_owned()
    } else {
        name.trim().chars().take(40).collect()
    };
    let id = TrackId::new(id_gen.next(PREFIX_TRACK));
    work.tracks.push(Track {
        id: id.clone(),
        kind,
        name: name.clone(),
        clips: Vec::new(),
    });
    Ok(effect(format!("新增{name}轨道")))
}

#[allow(clippy::too_many_arguments)]
fn op_clip_add(
    work: &mut ProjectV2,
    track_id: &TrackId,
    source_id: &SourceId,
    source_in_tick: Ticks,
    source_out_tick: Ticks,
    timeline_start_tick: Ticks,
    speed: Option<f64>,
    volume: Option<f64>,
    audio_fade_in_tick: Option<Ticks>,
    audio_fade_out_tick: Option<Ticks>,
    overlay: Option<ClipOverlay>,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    let track_idx = work
        .tracks
        .iter()
        .position(|t| &t.id == track_id)
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, format!("找不到轨道 {track_id}")))?;
    let kind = work.tracks[track_idx].kind;
    if !matches!(kind, TrackKind::Video | TrackKind::Audio) {
        return Err(AppError::invalid("只能向视频或音频辅助轨添加片段"));
    }
    if primary_video_track_index(work) == Some(track_idx)
        || primary_audio_track_index(work) == Some(track_idx)
    {
        return Err(AppError::new(
            ErrorCode::NotSupported,
            "主视频/主对白轨请使用切分、移除、移动等时间线操作；clip.add 仅用于 B-roll、画中画与音乐轨",
        ));
    }
    if !work.sources.iter().any(|s| &s.id == source_id) {
        return Err(AppError::new(
            ErrorCode::SourceNotFound,
            format!("找不到素材 {source_id}"),
        ));
    }
    if source_in_tick < 0 || source_out_tick <= source_in_tick {
        return Err(AppError::invalid("片段源范围无效：必须满足 0 ≤ 入点 < 出点"));
    }
    if source_out_tick - source_in_tick < MIN_SEGMENT_TICKS {
        return Err(AppError::new(ErrorCode::MinDuration, "片段太短（至少 0.05 秒）"));
    }
    if timeline_start_tick < 0 {
        return Err(AppError::invalid("片段的时间线起点不能为负"));
    }
    let speed = speed.unwrap_or(1.0);
    if !speed.is_finite() || !(SPEED_MIN..=SPEED_MAX).contains(&speed) {
        return Err(AppError::invalid(format!(
            "片段速度必须在 {SPEED_MIN} 到 {SPEED_MAX} 之间"
        )));
    }
    let volume = volume.unwrap_or(1.0);
    if !volume.is_finite() || !(VOLUME_MIN..=VOLUME_MAX).contains(&volume) {
        return Err(AppError::invalid(format!(
            "片段音量必须在 {VOLUME_MIN} 到 {VOLUME_MAX} 之间"
        )));
    }
    let fade_in = audio_fade_in_tick.unwrap_or(0);
    let fade_out = audio_fade_out_tick.unwrap_or(0);
    if fade_in < 0 || fade_out < 0 {
        return Err(AppError::invalid("音频淡入淡出不能为负"));
    }
    if kind == TrackKind::Audio && overlay.is_some() {
        return Err(AppError::invalid("音频片段不支持画中画叠加几何"));
    }
    let clip = Clip {
        id: ClipId::new(id_gen.next(PREFIX_CLIP)),
        source_id: source_id.clone(),
        source_in_tick,
        source_out_tick,
        timeline_start_tick,
        speed,
        volume,
        link_group: None,
        enabled: true,
        audio_fade_in_tick: fade_in,
        audio_fade_out_tick: fade_out,
        overlay: if kind == TrackKind::Video { overlay } else { None },
    };
    let end = clip.timeline_end_tick();
    if fade_in > clip.timeline_duration_tick() || fade_out > clip.timeline_duration_tick() {
        return Err(AppError::invalid("音频淡入淡出不能超过片段时长"));
    }
    let track = &mut work.tracks[track_idx];
    for existing in &track.clips {
        if timeline_start_tick < existing.timeline_end_tick()
            && existing.timeline_start_tick < end
        {
            return Err(AppError::invalid(format!(
                "与轨道 {} 上的片段 {} 时间重叠",
                track.id, existing.id
            )));
        }
    }
    let clip_id = clip.id.clone();
    track.clips.push(clip);
    track.clips.sort_by_key(|c| c.timeline_start_tick);
    let mut out = effect(format!(
        "在轨道 {} 添加{}片段（{} – {}）",
        track.name,
        if kind == TrackKind::Video { "画面" } else { "音频" },
        format_timecode(timeline_start_tick),
        format_timecode(end)
    ));
    out.affected_ranges.push(AffectedRange {
        track_id: track.id.to_string(),
        start_tick: timeline_start_tick,
        end_tick: end,
    });
    let _ = clip_id;
    Ok(out)
}

fn op_clip_set_audio(
    work: &mut ProjectV2,
    clip_id: &ClipId,
    volume: Option<f64>,
    audio_fade_in_tick: Option<Ticks>,
    audio_fade_out_tick: Option<Ticks>,
) -> Result<OpEffect> {
    if volume.is_none() && audio_fade_in_tick.is_none() && audio_fade_out_tick.is_none() {
        return Err(AppError::invalid("至少需要提供 volume、audioFadeInTick、audioFadeOutTick 之一"));
    }
    let (track_idx, _, _) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    if work.tracks[track_idx].kind != TrackKind::Audio {
        return Err(AppError::invalid("clip.set_audio 只作用于音频轨片段"));
    }
    if let Some(v) = volume {
        if !v.is_finite() || !(VOLUME_MIN..=VOLUME_MAX).contains(&v) {
            return Err(AppError::invalid(format!(
                "音量必须在 {VOLUME_MIN}–{VOLUME_MAX} 之间"
            )));
        }
    }
    let track_id_text = work.tracks[track_idx].id.to_string();
    let clip = work.tracks[track_idx]
        .clips
        .iter_mut()
        .find(|c| &c.id == clip_id)
        .ok_or_else(|| clip_not_found(clip_id))?;
    let new_fade_in = audio_fade_in_tick.unwrap_or(clip.audio_fade_in_tick);
    let new_fade_out = audio_fade_out_tick.unwrap_or(clip.audio_fade_out_tick);
    if new_fade_in < 0 || new_fade_out < 0 {
        return Err(AppError::invalid("音频淡入淡出不能为负"));
    }
    if new_fade_in > clip.timeline_duration_tick() || new_fade_out > clip.timeline_duration_tick() {
        return Err(AppError::invalid("音频淡入淡出不能超过片段时长"));
    }
    if let Some(v) = volume {
        clip.volume = v;
    }
    clip.audio_fade_in_tick = new_fade_in;
    clip.audio_fade_out_tick = new_fade_out;
    let start_tick = clip.timeline_start_tick;
    let end_tick = clip.timeline_end_tick();
    let volume_pct = clip.volume * 100.0;
    let mut out = effect(format!(
        "调整音频片段 {}：音量 {:.0}%，淡入 {:.1}s，淡出 {:.1}s",
        clip_id,
        volume_pct,
        new_fade_in as f64 / 10_000_000.0,
        new_fade_out as f64 / 10_000_000.0
    ));
    out.affected_ranges.push(AffectedRange {
        track_id: track_id_text,
        start_tick,
        end_tick,
    });
    Ok(out)
}

fn op_clip_set_overlay(
    work: &mut ProjectV2,
    clip_id: &ClipId,
    overlay: Option<ClipOverlay>,
) -> Result<OpEffect> {
    let (track_idx, _, _) = find_clip(work, clip_id).ok_or_else(|| clip_not_found(clip_id))?;
    if work.tracks[track_idx].kind != TrackKind::Video
        || primary_video_track_index(work) == Some(track_idx)
    {
        return Err(AppError::invalid(
            "只有 B-roll / 画中画辅助视频轨上的片段才能设置叠加位置",
        ));
    }
    let clip = work.tracks[track_idx]
        .clips
        .iter_mut()
        .find(|c| &c.id == clip_id)
        .ok_or_else(|| clip_not_found(clip_id))?;
    let had_overlay = clip.overlay.is_some();
    clip.overlay = overlay;
    Ok(effect(if clip.overlay.is_some() {
        format!("已将片段 {clip_id} 设为画中画叠加")
    } else if had_overlay {
        format!("已移除片段 {clip_id} 的画中画位置（恢复全屏 B-roll）")
    } else {
        format!("片段 {clip_id} 保持全屏 B-roll")
    }))
}

fn op_set_transition(
    work: &mut ProjectV2,
    transition: TransitionKind,
    duration_tick: Option<Ticks>,
) -> Result<OpEffect> {
    if let Some(duration) = duration_tick {
        if duration < 0 || duration > 5_000 * TICKS_PER_MILLISECOND {
            return Err(AppError::invalid("转场时长必须在 0 到 5 秒之间"));
        }
        work.settings.transition_duration_tick = duration;
    }
    work.settings.transition = transition;
    let label = match transition {
        TransitionKind::None => "无转场",
        TransitionKind::DipToBlack => "黑场过渡",
        TransitionKind::FlashWhite => "闪白过渡",
    };
    Ok(effect(format!(
        "转场设为{label}（{}）",
        format_timecode(work.settings.transition_duration_tick)
    )))
}

fn op_set_audio_processing(
    work: &mut ProjectV2,
    voice_denoise: Option<bool>,
    loudness_normalize: Option<bool>,
    duck_music: Option<bool>,
) -> Result<OpEffect> {
    if voice_denoise.is_none() && loudness_normalize.is_none() && duck_music.is_none() {
        return Err(AppError::invalid(
            "至少需要提供 voiceDenoise、loudnessNormalize、duckMusic 之一",
        ));
    }
    if let Some(v) = voice_denoise {
        work.settings.voice_denoise = v;
    }
    if let Some(v) = loudness_normalize {
        work.settings.loudness_normalize = v;
    }
    if let Some(v) = duck_music {
        work.settings.duck_music = v;
    }
    Ok(effect(format!(
        "音频处理：人声降噪{} · -14 LUFS 响度{} · 音乐闪避{}",
        if work.settings.voice_denoise { "开" } else { "关" },
        if work.settings.loudness_normalize { "开" } else { "关" },
        if work.settings.duck_music { "开" } else { "关" }
    )))
}

// ---------------------------------------------------------------------------
// 字幕操作
// ---------------------------------------------------------------------------

fn validate_caption_times(start: Ticks, end: Ticks) -> Result<()> {
    if start < 0 || end <= start {
        return Err(AppError::invalid("字幕起点不能为负，且终点必须大于起点"));
    }
    Ok(())
}

fn sort_captions(project: &mut ProjectV2) {
    project.captions.sort_by_key(|c| c.start_tick);
}

fn op_caption_add(
    work: &mut ProjectV2,
    start_tick: Ticks,
    end_tick: Ticks,
    text: &str,
    source: CaptionSource,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    validate_caption_times(start_tick, end_tick)?;
    let id = CaptionId::new(id_gen.next(PREFIX_CAPTION));
    work.captions.push(Caption {
        id,
        start_tick,
        end_tick,
        text: text.to_owned(),
        source,
        sentence_id: None,
    });
    sort_captions(work);
    let mut out = effect(format!(
        "新增字幕 {}–{}：{}",
        format_timecode(start_tick),
        format_timecode(end_tick),
        text
    ));
    out.affected_ranges.push(AffectedRange {
        track_id: "captions".to_owned(),
        start_tick,
        end_tick,
    });
    Ok(out)
}

fn op_caption_update(
    work: &mut ProjectV2,
    caption_id: &CaptionId,
    text: Option<&str>,
    start_tick: Option<Ticks>,
    end_tick: Option<Ticks>,
) -> Result<OpEffect> {
    if text.is_none() && start_tick.is_none() && end_tick.is_none() {
        return Err(AppError::invalid("至少需要提供 text、startTick、endTick 之一"));
    }
    let caption = work
        .captions
        .iter_mut()
        .find(|c| &c.id == caption_id)
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::CaptionNotFound,
                format!("找不到字幕 {caption_id}"),
            )
        })?;
    let new_start = start_tick.unwrap_or(caption.start_tick);
    let new_end = end_tick.unwrap_or(caption.end_tick);
    validate_caption_times(new_start, new_end)?;
    caption.start_tick = new_start;
    caption.end_tick = new_end;
    if let Some(t) = text {
        caption.text = t.to_owned();
    }
    sort_captions(work);
    let mut out = effect(format!("已更新字幕 {caption_id}"));
    out.affected_ranges.push(AffectedRange {
        track_id: "captions".to_owned(),
        start_tick: new_start,
        end_tick: new_end,
    });
    Ok(out)
}

fn op_caption_delete(work: &mut ProjectV2, caption_ids: &[CaptionId]) -> Result<OpEffect> {
    if caption_ids.is_empty() {
        return Err(AppError::invalid("captionIds 不能为空"));
    }
    for id in caption_ids {
        if !work.captions.iter().any(|c| &c.id == id) {
            return Err(AppError::new(
                ErrorCode::CaptionNotFound,
                format!("找不到字幕 {id}"),
            ));
        }
    }
    let targets: HashSet<&CaptionId> = caption_ids.iter().collect();
    work.captions.retain(|c| !targets.contains(&c.id));
    Ok(effect(format!("已删除 {} 条字幕", caption_ids.len())))
}

fn op_caption_replace_all(
    work: &mut ProjectV2,
    cues: &[CaptionDraft],
    source: CaptionSource,
    id_gen: &dyn IdGen,
) -> Result<OpEffect> {
    for (i, cue) in cues.iter().enumerate() {
        validate_caption_times(cue.start_tick, cue.end_tick).map_err(|e| {
            AppError::invalid(format!("第 {} 条字幕时间无效：{}", i + 1, e.message))
        })?;
    }
    let mut captions: Vec<Caption> = cues
        .iter()
        .map(|cue| Caption {
            id: CaptionId::new(id_gen.next(PREFIX_CAPTION)),
            start_tick: cue.start_tick,
            end_tick: cue.end_tick,
            text: cue.text.clone(),
            source,
            sentence_id: None,
        })
        .collect();
    captions.sort_by_key(|c| c.start_tick);
    let count = captions.len();
    work.captions = captions;
    Ok(effect(format!("已整体替换为 {count} 条字幕")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::{ProjectId, SeqIdGen, SourceId};
    use crate::invariants::validate_project;
    use crate::project::{MigrationInfo, ProjectSettings, Source, SourceFingerprint, SourceMedia, Track};
    use serde_json::json;

    fn sec(n: f64) -> Ticks {
        crate::time::from_secs_f64(n).unwrap()
    }

    fn test_project() -> ProjectV2 {
        let src_id = SourceId::new("src_1");
        let clips_v: Vec<Clip> = (0..3)
            .map(|i| Clip {
                id: ClipId::new(format!("v{}", i + 1)),
                source_id: src_id.clone(),
                source_in_tick: sec(i as f64 * 2.0),
                source_out_tick: sec((i + 1) as f64 * 2.0),
                timeline_start_tick: 0,
                speed: 1.0,
                volume: 1.0,
                link_group: Some(format!("g{}", i + 1)),
                enabled: true,
                audio_fade_in_tick: 0,
                audio_fade_out_tick: 0,
                overlay: None,
            })
            .collect();
        let clips_a: Vec<Clip> = clips_v
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let mut a = c.clone();
                a.id = ClipId::new(format!("a{}", i + 1));
                a
            })
            .collect();
        let mut p = ProjectV2 {
            app: "ClipScribe".into(),
            schema_version: 2,
            project_id: ProjectId::new("prj_test"),
            name: "测试".into(),
            revision: 3,
            created_at: "now".into(),
            updated_at: "now".into(),
            sources: vec![Source {
                id: src_id,
                path: "D:/media/a.mp4".into(),
                fingerprint: SourceFingerprint::default(),
                media: Some(SourceMedia::duration_only(sec(6.0))),
                legacy_detail: None,
            }],
            tracks: vec![
                Track {
                    id: "v1".into(),
                    kind: TrackKind::Video,
                    name: "主视频".into(),
                    clips: clips_v,
                },
                Track {
                    id: "a1".into(),
                    kind: TrackKind::Audio,
                    name: "对白".into(),
                    clips: clips_a,
                },
            ],
            captions: vec![
                Caption {
                    id: CaptionId::new("c1"),
                    start_tick: sec(1.0),
                    end_tick: sec(2.5),
                    text: "第一句".into(),
                    source: CaptionSource::Manual,
                    sentence_id: None,
                },
                Caption {
                    id: CaptionId::new("c2"),
                    start_tick: sec(3.0),
                    end_tick: sec(4.0),
                    text: "第二句".into(),
                    source: CaptionSource::Manual,
                    sentence_id: None,
                },
            ],
            caption_style: CaptionStyle::default(),
            settings: ProjectSettings::default(),
            transcript: None,
            migration: Some(MigrationInfo {
                from_version: 1,
                migrated_at: "now".into(),
                legacy_options: None,
            }),
        };
        p.tracks[0].clips[1].timeline_start_tick = sec(2.0);
        p.tracks[0].clips[2].timeline_start_tick = sec(4.0);
        p.tracks[1].clips[1].timeline_start_tick = sec(2.0);
        p.tracks[1].clips[2].timeline_start_tick = sec(4.0);
        p
    }

    fn ids() -> SeqIdGen {
        SeqIdGen::new()
    }

    #[test]
    fn split_linked_clip_creates_paired_right_group() {
        let mut p = test_project();
        let g = ids();
        let out = apply_op(
            &mut p,
            &EditOp::TimelineSplit {
                clip_id: ClipId::new("v2"),
                at_timeline_tick: sec(3.0),
                linked: true,
            },
            &g,
        )
        .unwrap();
        assert!(out.summary.contains("分割"));
        assert!(validate_project(&p).is_empty());
        let v = &p.tracks[0].clips;
        let a = &p.tracks[1].clips;
        assert_eq!(v.len(), 4);
        assert_eq!(a.len(), 4);
        assert_eq!(v[1].id, ClipId::new("v2"));
        assert_eq!(v[1].source_out_tick, sec(3.0));
        assert_eq!(v[2].source_in_tick, sec(3.0));
        assert_eq!(v[2].source_out_tick, sec(4.0));
        assert_eq!(v[1].link_group.as_deref(), Some("g2"));
        assert_eq!(v[2].link_group.as_deref(), Some("lg_0001"));
        assert_eq!(a[2].link_group.as_deref(), Some("lg_0001"));
        assert_eq!(v[3].timeline_start_tick, sec(4.0));
        // 字幕留在原时间位置：c2 在 3–4s 仍覆盖右半段
        let c2 = p.captions.iter().find(|c| c.id.as_str() == "c2").unwrap();
        assert_eq!(c2.start_tick, sec(3.0));
        assert_eq!(c2.end_tick, sec(4.0));
    }

    #[test]
    fn split_respects_min_duration_and_bounds() {
        let mut p = test_project();
        let g = ids();
        let before = p.clone();
        let err = apply_op(
            &mut p,
            &EditOp::TimelineSplit {
                clip_id: ClipId::new("v1"),
                at_timeline_tick: sec(0.01),
                linked: true,
            },
            &g,
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::MinDuration);
        assert_eq!(p, before);
        let err = apply_op(
            &mut p,
            &EditOp::TimelineSplit {
                clip_id: ClipId::new("v1"),
                at_timeline_tick: sec(2.0),
                linked: true,
            },
            &g,
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
        assert_eq!(p, before);
    }

    #[test]
    fn remove_clip_ripples_and_remaps_captions() {
        let mut p = test_project();
        let g = ids();
        // 删除第二段（2–4s），第三段前移到 2–4s。
        // c2 原先在 3–4s 落在被删段内 → 删除；c1 结束于 2.5s，被裁到 2.0s。
        let out = apply_op(
            &mut p,
            &EditOp::TimelineRemoveClips {
                clip_ids: vec![ClipId::new("v2")],
                ripple: RippleMode::ShiftFollowing,
            },
            &g,
        )
        .unwrap();
        assert_eq!(out.affected_ranges.len(), 1);
        assert_eq!(out.affected_ranges[0].start_tick, sec(2.0));
        assert_eq!(out.affected_ranges[0].end_tick, sec(4.0));
        assert!(validate_project(&p).is_empty());
        assert_eq!(p.tracks[0].clips.len(), 2);
        assert_eq!(p.tracks[1].clips.len(), 2);
        assert_eq!(p.tracks[0].clips[1].id, ClipId::new("v3"));
        assert_eq!(p.tracks[0].clips[1].timeline_start_tick, sec(2.0));
        assert_eq!(p.tracks[1].clips[1].id, ClipId::new("a3"));
        assert_eq!(p.tracks[1].clips[1].timeline_start_tick, sec(2.0));
        // 字幕：c1 1.0–2.0，c2（3–4s）落在空档被移除
        assert_eq!(p.captions.len(), 1);
        assert_eq!(p.captions[0].id, CaptionId::new("c1"));
        assert_eq!(p.captions[0].start_tick, sec(1.0));
        assert_eq!(p.captions[0].end_tick, sec(2.0));
    }

    #[test]
    fn removing_middle_interval_keeps_caption_continuous_after_ripple() {
        let mut p = test_project();
        p.captions.push(Caption {
            id: CaptionId::new("long"),
            start_tick: sec(1.0),
            end_tick: sec(5.0),
            text: "跨段字幕".into(),
            source: CaptionSource::Manual,
            sentence_id: None,
        });
        let g = ids();
        // 删除中间的 v2（2–4s）：long 在 1–2 与 4–5 两段保留，顺移后首尾相接（1–2 与 2–3），合并为 1–3。
        apply_op(
            &mut p,
            &EditOp::TimelineRemoveClips {
                clip_ids: vec![ClipId::new("v2")],
                ripple: RippleMode::ShiftFollowing,
            },
            &g,
        )
        .unwrap();
        let long_parts: Vec<_> = p
            .captions
            .iter()
            .filter(|c| c.text == "跨段字幕")
            .collect();
        assert_eq!(long_parts.len(), 1);
        assert_eq!(long_parts[0].id, CaptionId::new("long"));
        assert_eq!((long_parts[0].start_tick, long_parts[0].end_tick), (sec(1.0), sec(3.0)));
    }

    #[test]
    fn move_reorders_video_audio_and_captions() {
        let mut p = test_project();
        let g = ids();
        // 把第 1 段（0–2s）移到末尾：新顺序 2,3,1 → 字幕 c1(1–2.5) 跟随原片段 1 被拆/移到末尾？ 
        // c1 1–2.5 覆盖旧片段1(0–2) 的 1–2 与旧片段2(2–4) 的 2–2.5；移动后旧片段1在 4–6s，旧片段2在 0–2s。
        apply_op(
            &mut p,
            &EditOp::TimelineMove {
                clip_id: ClipId::new("v1"),
                to_index: 2,
            },
            &g,
        )
        .unwrap();
        assert!(validate_project(&p).is_empty());
        let v_ids: Vec<&str> = p.tracks[0].clips.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(v_ids, vec!["v2", "v3", "v1"]);
        let a_ids: Vec<&str> = p.tracks[1].clips.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(a_ids, vec!["a2", "a3", "a1"]);
        assert_eq!(p.tracks[0].clips[0].timeline_start_tick, 0);
        assert_eq!(p.tracks[0].clips[1].timeline_start_tick, sec(2.0));
        assert_eq!(p.tracks[0].clips[2].timeline_start_tick, sec(4.0));
        // c2（3–4s，位于旧片段2）移到 1–2s
        let c2 = p.captions.iter().find(|c| c.id.as_str() == "c2").unwrap();
        assert_eq!((c2.start_tick, c2.end_tick), (sec(1.0), sec(2.0)));
        // c1 拆成两片：旧片段1的 1–2s → 5–6s；旧片段2的 2–2.5s → 0–0.5s
        let c1_parts: Vec<_> = p.captions.iter().filter(|c| c.id.as_str() == "c1" || c.text == "第一句").collect();
        assert_eq!(c1_parts.len(), 2);
        let ranges: Vec<(i64, i64)> = c1_parts.iter().map(|c| (c.start_tick, c.end_tick)).collect();
        assert_eq!(ranges, vec![(sec(0.0), sec(0.5)), (sec(5.0), sec(6.0))]);
    }

    #[test]
    fn remove_source_ranges_trims_and_remaps() {
        let mut p = test_project();
        let g = ids();
        // 删除源 1.0–2.5s：v1(0–2) 只剩 0–1；v2(2–4) 只剩 2.5–4；v3 不变。
        let out = apply_op(
            &mut p,
            &EditOp::TimelineRemoveSourceRanges {
                source_id: SourceId::new("src_1"),
                ranges: vec![TickRange::new(sec(1.0), sec(2.5))],
                ripple: RippleMode::ShiftFollowing,
            },
            &g,
        )
        .unwrap();
        assert!(validate_project(&p).is_empty());
        assert_eq!(out.removed_source_ticks, sec(1.5));
        let v = &p.tracks[0].clips;
        let a = &p.tracks[1].clips;
        assert_eq!(v.len(), 3);
        assert_eq!(a.len(), 3);
        assert_eq!((v[0].source_in_tick, v[0].source_out_tick), (0, sec(1.0)));
        assert_eq!(v[0].id, ClipId::new("v1"));
        assert_eq!(v[0].link_group.as_deref(), Some("g1"));
        assert_eq!((v[1].source_in_tick, v[1].source_out_tick), (sec(2.5), sec(4.0)));
        assert_eq!(v[1].link_group.as_deref(), Some("g2"));
        assert_eq!(a[1].id, ClipId::new("a2"));
        assert_eq!(a[1].link_group.as_deref(), Some("g2"));
        // 新时间线：v1 0–1；v2 1–2.5；v3 2.5–4.5
        assert_eq!(timeline_duration_tick(&p), sec(4.5));
        assert_eq!(v[1].timeline_start_tick, sec(1.0));
        assert_eq!(v[2].timeline_start_tick, sec(2.5));
        assert_eq!(a[1].timeline_start_tick, sec(1.0));
        assert_eq!(a[2].timeline_start_tick, sec(2.5));
        // c1(1–2.5) 整条落在被删区间 → 移除；c2(3–4) 在旧 v2 中映射为 1.5–2.5
        assert_eq!(p.captions.len(), 1);
        assert_eq!(p.captions[0].id, CaptionId::new("c2"));
        assert_eq!((p.captions[0].start_tick, p.captions[0].end_tick), (sec(1.5), sec(2.5)));
    }

    #[test]
    fn remove_source_ranges_splits_one_clip_into_two_linked_pairs() {
        let mut p = test_project();
        let g = ids();
        // 在 v1 中间挖掉 0.5–1.0s：v1 拆成 0–0.5 与 1.0–2.0 两段，A1 同步拆分并新建链接组。
        apply_op(
            &mut p,
            &EditOp::TimelineRemoveSourceRanges {
                source_id: SourceId::new("src_1"),
                ranges: vec![TickRange::new(sec(0.5), sec(1.0))],
                ripple: RippleMode::ShiftFollowing,
            },
            &g,
        )
        .unwrap();
        assert!(validate_project(&p).is_empty());
        let v = &p.tracks[0].clips;
        let a = &p.tracks[1].clips;
        assert_eq!(v.len(), 4);
        assert_eq!(a.len(), 4);
        assert_eq!(v[0].id, ClipId::new("v1"));
        assert_eq!((v[0].source_in_tick, v[0].source_out_tick), (0, sec(0.5)));
        assert_eq!(v[1].source_in_tick, sec(1.0));
        assert_eq!(v[1].source_out_tick, sec(2.0));
        assert_ne!(v[1].id, ClipId::new("v1"));
        assert_ne!(v[1].link_group.as_deref(), Some("g1"));
        assert_eq!(v[1].link_group, a[1].link_group);
        assert_eq!(a[0].id, ClipId::new("a1"));
        assert_eq!(a[1].link_group.as_deref(), Some("lg_0001"));
        assert_eq!(v[2].id, ClipId::new("v2"));
        assert_eq!(a[2].id, ClipId::new("a2"));
        assert_eq!(v[2].timeline_start_tick, sec(1.5));
        assert_eq!(v[3].timeline_start_tick, sec(3.5));
        assert_eq!(timeline_duration_tick(&p), sec(5.5));
    }

    #[test]
    fn speed_change_scales_captions_and_repacks() {
        let mut p = test_project();
        let g = ids();
        apply_op(
            &mut p,
            &EditOp::ClipSetSpeed {
                clip_id: ClipId::new("v1"),
                speed: 2.0,
                linked: true,
            },
            &g,
        )
        .unwrap();
        assert!(validate_project(&p).is_empty());
        assert_eq!(p.tracks[0].clips[0].speed, 2.0);
        assert_eq!(p.tracks[0].clips[0].timeline_duration_tick(), sec(1.0));
        assert_eq!(p.tracks[1].clips[0].speed, 2.0);
        assert_eq!(p.tracks[0].clips[1].timeline_start_tick, sec(1.0));
        assert_eq!(p.tracks[0].clips[2].timeline_start_tick, sec(3.0));
        // c1 原 1–2.5s：1–2 在片段1 缩为 0.5–1.0；2–2.5 在片段2 变 1.0–1.5 → 合并 0.5–1.5
        assert_eq!(p.captions.len(), 2);
        let c1 = &p.captions[0];
        assert_eq!(c1.text, "第一句");
        assert_eq!((c1.start_tick, c1.end_tick), (sec(0.5), sec(1.5)));
        let c2 = &p.captions[1];
        assert_eq!((c2.start_tick, c2.end_tick), (sec(2.0), sec(3.0)));
    }

    #[test]
    fn volume_and_settings_are_updated() {
        let mut p = test_project();
        let g = ids();
        apply_op(
            &mut p,
            &EditOp::ClipSetVolume {
                clip_id: ClipId::new("v2"),
                volume: 0.5,
                linked: true,
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.tracks[0].clips[1].volume, 0.5);
        assert_eq!(p.tracks[1].clips[1].volume, 0.5);
        assert_eq!(p.tracks[0].clips[0].volume, 1.0);
        apply_op(
            &mut p,
            &EditOp::SequenceSetFades {
                fade_in_tick: sec(0.5),
                fade_out_tick: sec(0.25),
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.settings.fade_in_tick, sec(0.5));
        assert_eq!(p.settings.fade_out_tick, sec(0.25));
        apply_op(&mut p, &EditOp::ProjectSetAspect { aspect: Aspect::Vertical }, &g).unwrap();
        apply_op(&mut p, &EditOp::ProjectSetQuality { quality: Quality::High }, &g).unwrap();
        apply_op(&mut p, &EditOp::ProjectSetBlurredBackground { enabled: true }, &g).unwrap();
        assert_eq!(p.settings.aspect, Aspect::Vertical);
        assert_eq!(p.settings.quality, Quality::High);
        assert!(p.settings.blurred_background);
    }

    #[test]
    fn export_range_validation_and_clamping() {
        let mut p = test_project();
        let g = ids();
        apply_op(
            &mut p,
            &EditOp::TimelineSetExportRange {
                in_tick: Some(sec(1.0)),
                out_tick: Some(sec(5.0)),
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.settings.export_in_tick, Some(sec(1.0)));
        assert_eq!(p.settings.export_out_tick, Some(sec(5.0)));
        assert!(apply_op(
            &mut p,
            &EditOp::TimelineSetExportRange {
                in_tick: Some(sec(1.0)),
                out_tick: None,
            },
            &g
        )
        .is_err());
        assert!(apply_op(
            &mut p,
            &EditOp::TimelineSetExportRange {
                in_tick: Some(sec(1.0)),
                out_tick: Some(sec(7.0)),
            },
            &g
        )
        .is_err());
        // 加速第 1 段后总时长 5s，导出终点 5s 仍合法；再删掉第 3 段后总时长变 3s → 导出范围自动夹到 [1,3]
        apply_op(
            &mut p,
            &EditOp::ClipSetSpeed {
                clip_id: ClipId::new("v1"),
                speed: 2.0,
                linked: true,
            },
            &g,
        )
        .unwrap();
        apply_op(
            &mut p,
            &EditOp::TimelineRemoveClips {
                clip_ids: vec![ClipId::new("v3")],
                ripple: RippleMode::ShiftFollowing,
            },
            &g,
        )
        .unwrap();
        assert_eq!(timeline_duration_tick(&p), sec(3.0));
        assert_eq!(p.settings.export_in_tick, Some(sec(1.0)));
        assert_eq!(p.settings.export_out_tick, Some(sec(3.0)));
    }

    #[test]
    fn caption_crud_operations() {
        let mut p = test_project();
        let g = SeqIdGen::new();
        apply_op(
            &mut p,
            &EditOp::CaptionsAdd {
                start_tick: sec(0.2),
                end_tick: sec(0.8),
                text: "新字幕".into(),
                source: CaptionSource::Manual,
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.captions.len(), 3);
        assert_eq!(p.captions[0].text, "新字幕");
        let new_id = p.captions[0].id.clone();
        apply_op(
            &mut p,
            &EditOp::CaptionsUpdate {
                caption_id: new_id.clone(),
                text: Some("改过".into()),
                start_tick: Some(sec(0.1)),
                end_tick: None,
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.captions[0].text, "改过");
        assert_eq!(p.captions[0].start_tick, sec(0.1));
        apply_op(
            &mut p,
            &EditOp::CaptionsDelete {
                caption_ids: vec![new_id],
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.captions.len(), 2);
        apply_op(
            &mut p,
            &EditOp::CaptionsReplaceAll {
                cues: vec![
                    CaptionDraft { start_tick: sec(2.0), end_tick: sec(3.0), text: "B".into() },
                    CaptionDraft { start_tick: sec(1.0), end_tick: sec(2.0), text: "A".into() },
                ],
                source: CaptionSource::Asr,
            },
            &g,
        )
        .unwrap();
        assert_eq!(p.captions.len(), 2);
        assert_eq!(p.captions[0].text, "A");
        assert_eq!(p.captions[1].source, CaptionSource::Asr);
        let mut style = CaptionStyle::default();
        style.font_size = 72.0;
        apply_op(&mut p, &EditOp::CaptionsSetStyle { style: style.clone() }, &g).unwrap();
        assert_eq!(p.caption_style, style);
        let mut bad = CaptionStyle::default();
        bad.font_size = 0.0;
        assert!(apply_op(&mut p, &EditOp::CaptionsSetStyle { style: bad }, &g).is_err());
    }

    #[test]
    fn op_json_matches_documented_shape() {
        let op: EditOp = serde_json::from_value(json!({
            "op": "timeline.split",
            "clipId": "clp_0001",
            "atTimelineTick": 508032000
        }))
        .unwrap();
        assert_eq!(
            op,
            EditOp::TimelineSplit {
                clip_id: ClipId::new("clp_0001"),
                at_timeline_tick: 508032000,
                linked: true
            }
        );
        let op: EditOp = serde_json::from_value(json!({
            "op": "clip.set_speed",
            "clipId": "clp_0001",
            "speed": 1.5
        }))
        .unwrap();
        assert!(matches!(op, EditOp::ClipSetSpeed { speed, linked: true, .. } if speed == 1.5));
        let target: EditOp = serde_json::from_value(json!({
            "op": "project.set_aspect",
            "aspect": "vertical"
        }))
        .unwrap();
        assert_eq!(target.name(), "project.set_aspect");
    }
}