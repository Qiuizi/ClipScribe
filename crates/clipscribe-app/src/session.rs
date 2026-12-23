//! AI / UI 共用的编辑会话：在草稿副本上试排操作，审阅差异后再一次性提交。
//!
//! 会话不直接修改工程；`begin` 记录当前 revision，之后每次 `apply_ops` 都只在
//! 草稿副本上执行。若正式工程在此期间被其他入口修改（revision 变化），
//! 提交与继续编辑都会被 `StaleRevision` 拒绝，避免覆盖别人的修改。

use clipscribe_domain::ids::{CaptionId, ClipId, IdGen, ProjectId, SessionId};
use clipscribe_domain::ops::{apply_op, EditOp, OpEffect};
use clipscribe_domain::project::{Caption, Clip, ProjectV2, TrackKind};
use clipscribe_domain::time::Ticks;
use clipscribe_domain::timeline::{export_duration_tick, timeline_duration_tick};
use clipscribe_domain::view::ProjectView;
use clipscribe_domain::warning::Warning;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use ts_rs::TS;

/// 每个工程同时允许存在的未提交会话上限，防止 AI 频繁 begin 造成内存膨胀。
pub const MAX_OPEN_SESSIONS_PER_PROJECT: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    Draft,
    Applied,
    Discarded,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: SessionId,
    pub project_id: ProjectId,
    pub base_revision: u64,
    pub draft_revision: u64,
    pub state: SessionState,
}

#[derive(Debug, Clone)]
pub struct SessionApplyOutcome {
    pub draft_revision: u64,
    pub effects: Vec<OpEffect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummary {
    pub clips_added: usize,
    pub clips_removed: usize,
    pub clips_changed: usize,
    pub captions_added: usize,
    pub captions_removed: usize,
    pub captions_changed: usize,
    pub settings_changed: Vec<String>,
    pub timeline_changed: bool,
    pub duration_before_tick: Ticks,
    pub duration_after_tick: Ticks,
    pub export_duration_before_tick: Ticks,
    pub export_duration_after_tick: Ticks,
    pub has_changes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SessionReview {
    pub session_id: SessionId,
    pub project_id: ProjectId,
    pub base_revision: u64,
    pub draft_revision: u64,
    /// 已试排操作的逐条中文摘要。
    pub summary: Vec<String>,
    pub changes: ChangeSummary,
    /// 草稿当前应有的不变量/视图警告。
    pub warnings: Vec<Warning>,
    /// 是否可提交（仍有修改且草稿未被标记为不可编辑）。
    pub can_apply: bool,
    /// 草稿的只读视图，方便 UI 直接预览。
    pub draft: ProjectView,
}

#[derive(Debug, Clone)]
pub struct EditSession {
    pub id: SessionId,
    pub project_id: ProjectId,
    pub base_revision: u64,
    pub draft_revision: u64,
    pub state: SessionState,
    base: ProjectV2,
    draft: ProjectV2,
    summaries: Vec<String>,
}

impl EditSession {
    pub fn begin(id: SessionId, base: &ProjectV2) -> Self {
        Self {
            id,
            project_id: base.project_id.clone(),
            base_revision: base.revision,
            draft_revision: 0,
            state: SessionState::Draft,
            base: base.clone(),
            draft: base.clone(),
            summaries: Vec::new(),
        }
    }

    pub fn info(&self) -> SessionInfo {
        SessionInfo {
            session_id: self.id.clone(),
            project_id: self.project_id.clone(),
            base_revision: self.base_revision,
            draft_revision: self.draft_revision,
            state: self.state,
        }
    }

    pub fn draft(&self) -> &ProjectV2 {
        &self.draft
    }

    pub fn base(&self) -> &ProjectV2 {
        &self.base
    }

    /// 在草稿上依次应用一组操作；整批事务化，任何一条失败草稿都保持不变。
    pub fn apply_ops(
        &mut self,
        ops: &[EditOp],
        id_gen: &dyn IdGen,
    ) -> Result<SessionApplyOutcome> {
        if self.state != SessionState::Draft {
            return Err(AppError::new(
                ErrorCode::SessionNotEditable,
                "该编辑会话已结束，不能再修改草稿",
            ));
        }
        if ops.is_empty() {
            return Err(AppError::invalid("ops 不能为空"));
        }
        let mut working = self.draft.clone();
        let mut effects = Vec::with_capacity(ops.len());
        for (index, op) in ops.iter().enumerate() {
            match apply_op(&mut working, op, id_gen) {
                Ok(effect) => effects.push(effect),
                Err(mut err) => {
                    err.details = Some(merge_details(
                        err.details,
                        serde_json::json!({
                            "opIndex": index,
                            "opName": op.name(),
                        }),
                    ));
                    return Err(err);
                }
            }
        }
        self.draft = working;
        self.draft_revision += 1;
        self.summaries
            .extend(effects.iter().map(|e| e.summary.clone()));
        Ok(SessionApplyOutcome {
            draft_revision: self.draft_revision,
            effects,
        })
    }

    pub fn review(&self) -> SessionReview {
        let changes = diff_projects(&self.base, &self.draft);
        let draft = ProjectView::from_project(&self.draft);
        let warnings = draft.warnings.clone();
        let can_apply = self.state == SessionState::Draft && changes.has_changes;
        SessionReview {
            session_id: self.id.clone(),
            project_id: self.project_id.clone(),
            base_revision: self.base_revision,
            draft_revision: self.draft_revision,
            summary: self.summaries.clone(),
            changes,
            warnings,
            can_apply,
            draft,
        }
    }

    /// 是否存在与基线不同的实质修改（不计 revision / updatedAt）。
    pub fn has_changes(&self) -> bool {
        diff_projects(&self.base, &self.draft).has_changes
    }
}

fn merge_details(existing: Option<Value>, extra: Value) -> Value {
    match (existing, extra) {
        (Some(Value::Object(mut a)), Value::Object(b)) => {
            for (k, v) in b {
                a.entry(k).or_insert(v);
            }
            Value::Object(a)
        }
        (Some(v), _) => v,
        (None, extra) => extra,
    }
}

/// 计算基线 → 草稿的变更摘要。
pub fn diff_projects(base: &ProjectV2, draft: &ProjectV2) -> ChangeSummary {
    let base_clips = collect_clips(base);
    let draft_clips = collect_clips(draft);
    let mut clips_added = 0;
    let mut clips_removed = 0;
    let mut clips_changed = 0;
    for (id, clip) in &draft_clips {
        match base_clips.get(id) {
            None => clips_added += 1,
            Some(old) if old != clip => clips_changed += 1,
            Some(_) => {}
        }
    }
    for id in base_clips.keys() {
        if !draft_clips.contains_key(id) {
            clips_removed += 1;
        }
    }

    let base_captions = collect_captions(base);
    let draft_captions = collect_captions(draft);
    let mut captions_added = 0;
    let mut captions_removed = 0;
    let mut captions_changed = 0;
    for (id, cap) in &draft_captions {
        match base_captions.get(id) {
            None => captions_added += 1,
            Some(old) if old != cap => captions_changed += 1,
            Some(_) => {}
        }
    }
    for id in base_captions.keys() {
        if !draft_captions.contains_key(id) {
            captions_removed += 1;
        }
    }

    let mut settings_changed = Vec::new();
    if base.settings.aspect != draft.settings.aspect {
        settings_changed.push("aspect".to_owned());
    }
    if base.settings.blurred_background != draft.settings.blurred_background {
        settings_changed.push("blurredBackground".to_owned());
    }
    if base.settings.quality != draft.settings.quality {
        settings_changed.push("quality".to_owned());
    }
    if base.settings.export_in_tick != draft.settings.export_in_tick
        || base.settings.export_out_tick != draft.settings.export_out_tick
    {
        settings_changed.push("exportRange".to_owned());
    }
    if base.settings.fade_in_tick != draft.settings.fade_in_tick
        || base.settings.fade_out_tick != draft.settings.fade_out_tick
    {
        settings_changed.push("fade".to_owned());
    }
    if base.caption_style != draft.caption_style {
        settings_changed.push("captionStyle".to_owned());
    }
    if base.name != draft.name {
        settings_changed.push("name".to_owned());
    }
    if base.transcript != draft.transcript {
        settings_changed.push("transcript".to_owned());
    }
    if base.settings.transition != draft.settings.transition
        || base.settings.transition_duration_tick != draft.settings.transition_duration_tick
    {
        settings_changed.push("transition".to_owned());
    }
    if base.settings.voice_denoise != draft.settings.voice_denoise
        || base.settings.loudness_normalize != draft.settings.loudness_normalize
        || base.settings.duck_music != draft.settings.duck_music
    {
        settings_changed.push("audioProcessing".to_owned());
    }
    if base.settings.highlight != draft.settings.highlight {
        settings_changed.push("highlight".to_owned());
    }
    let base_track_ids: Vec<(&str, TrackKind)> = base
        .tracks
        .iter()
        .map(|t| (t.id.as_str(), t.kind))
        .collect();
    let draft_track_ids: Vec<(&str, TrackKind)> = draft
        .tracks
        .iter()
        .map(|t| (t.id.as_str(), t.kind))
        .collect();
    if base_track_ids != draft_track_ids {
        settings_changed.push("tracks".to_owned());
    }

    let duration_before_tick = timeline_duration_tick(base);
    let duration_after_tick = timeline_duration_tick(draft);
    let export_duration_before_tick = export_duration_tick(base);
    let export_duration_after_tick = export_duration_tick(draft);
    let timeline_changed = duration_before_tick != duration_after_tick
        || clips_added > 0
        || clips_removed > 0
        || clips_changed > 0;
    let has_changes = clips_added + clips_removed + clips_changed
        + captions_added
        + captions_removed
        + captions_changed
        > 0
        || !settings_changed.is_empty()
        || timeline_changed;

    ChangeSummary {
        clips_added,
        clips_removed,
        clips_changed,
        captions_added,
        captions_removed,
        captions_changed,
        settings_changed,
        timeline_changed,
        duration_before_tick,
        duration_after_tick,
        export_duration_before_tick,
        export_duration_after_tick,
        has_changes,
    }
}

fn collect_clips(project: &ProjectV2) -> HashMap<ClipId, &Clip> {
    let mut map = HashMap::new();
    for track in &project.tracks {
        for clip in &track.clips {
            map.insert(clip.id.clone(), clip);
        }
    }
    map
}

fn collect_captions(project: &ProjectV2) -> HashMap<CaptionId, &Caption> {
    let mut map = HashMap::new();
    for caption in &project.captions {
        map.insert(caption.id.clone(), caption);
    }
    map
}

/// 仅用于诊断：比较两个工程时忽略 revision/updatedAt 之外是否有差异。
pub fn same_ignoring_meta(a: &ProjectV2, b: &ProjectV2) -> bool {
    let mut ca = a.clone();
    let mut cb = b.clone();
    ca.revision = 0;
    cb.revision = 0;
    ca.updated_at.clear();
    cb.updated_at.clear();
    ca == cb
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{ClipId, ProjectId, SeqIdGen, SourceId, StdIdGen};
    use clipscribe_domain::ops::EditOp;
    use clipscribe_domain::project::{
        CaptionSource, Clip, Source, SourceFingerprint, SourceMedia,
    };
    use clipscribe_domain::time::{from_secs_f64, TickRange};

    fn sec(n: f64) -> Ticks {
        from_secs_f64(n).unwrap()
    }

    fn project() -> ProjectV2 {
        let source_id = SourceId::new("src_1");
        let mut p = ProjectV2::empty(ProjectId::new("prj_s"), "会话测试", "now");
        p.revision = 5;
        p.sources.push(Source {
            id: source_id.clone(),
            path: "D:/a.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(6.0))),
            legacy_detail: None,
        });
        let mk = |id: &str, src: &str, a: Ticks, b: Ticks, start: Ticks| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new(src),
            source_in_tick: a,
            source_out_tick: b,
            timeline_start_tick: start,
            speed: 1.0,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        p.tracks[0].clips = vec![
            mk("v1", "src_1", 0, sec(2.0), 0),
            mk("v2", "src_1", sec(2.0), sec(5.0), sec(2.0)),
        ];
        p
    }

    #[test]
    fn begin_apply_review_and_no_mutation_of_base() {
        let base = project();
        let base_copy = base.clone();
        let mut s = EditSession::begin(SessionId::new("es_1"), &base);
        assert_eq!(s.info().state, SessionState::Draft);
        assert_eq!(s.review().can_apply, false);
        assert!(!s.review().changes.has_changes);

        let ids = SeqIdGen::new();
        let out = s
            .apply_ops(
                &[EditOp::TimelineRemoveClips {
                    clip_ids: vec![ClipId::new("v2")],
                    ripple: Default::default(),
                }],
                &ids,
            )
            .unwrap();
        assert_eq!(out.draft_revision, 1);
        assert_eq!(out.effects.len(), 1);
        assert_eq!(base, base_copy, "草稿操作不得影响正式工程");

        let review = s.review();
        assert!(review.can_apply);
        assert_eq!(review.changes.clips_removed, 1);
        assert_eq!(review.changes.duration_before_tick, sec(5.0));
        assert_eq!(review.changes.duration_after_tick, sec(2.0));
        assert_eq!(review.draft.timeline_duration_tick, sec(2.0));
        assert_eq!(review.summary.len(), 1);
    }

    #[test]
    fn failed_batch_keeps_draft_unchanged_and_reports_op_index() {
        let mut s = EditSession::begin(SessionId::new("es_1"), &project());
        let ids = SeqIdGen::new();
        let before = s.draft().clone();
        let err = s
            .apply_ops(
                &[
                    EditOp::ProjectSetAspect {
                        aspect: clipscribe_domain::project::Aspect::Vertical,
                    },
                    EditOp::ClipSetSpeed {
                        clip_id: ClipId::new("missing"),
                        speed: 2.0,
                        linked: true,
                    },
                ],
                &ids,
            )
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::ClipNotFound);
        assert_eq!(err.details.as_ref().unwrap()["opIndex"], 1);
        assert_eq!(err.details.as_ref().unwrap()["opName"], "clip.set_speed");
        assert_eq!(s.draft(), &before);
        assert_eq!(s.draft_revision, 0);
    }

    #[test]
    fn review_counts_caption_and_settings_changes() {
        let mut s = EditSession::begin(SessionId::new("es_1"), &project());
        let ids = SeqIdGen::new();
        s.apply_ops(
            &[
                EditOp::ProjectSetQuality {
                    quality: clipscribe_domain::project::Quality::High,
                },
                EditOp::CaptionsAdd {
                    start_tick: sec(0.5),
                    end_tick: sec(1.5),
                    text: "新增".into(),
                    source: CaptionSource::Manual,
                },
                EditOp::TimelineRemoveSourceRanges {
                    source_id: SourceId::new("src_1"),
                    ranges: vec![TickRange::new(sec(0.5), sec(1.0))],
                    ripple: Default::default(),
                },
            ],
            &ids,
        )
        .unwrap();
        let review = s.review();
        assert!(review.can_apply);
        assert_eq!(review.changes.captions_added, 1);
        assert!(review.changes.settings_changed.contains(&"quality".to_owned()));
        // 源 0.5–1.0 被删除后，新增 0.5–1.5 的字幕收缩为 0.5–1.0
        let cap = review.draft.captions.first().unwrap();
        assert_eq!((cap.start_tick, cap.end_tick), (sec(0.5), sec(1.0)));
    }

    #[test]
    fn empty_ops_and_finished_session_are_rejected() {
        let mut s = EditSession::begin(SessionId::new("es_1"), &project());
        let ids = StdIdGen::new();
        assert_eq!(
            s.apply_ops(&[], &ids).unwrap_err().code,
            ErrorCode::InvalidArgument
        );
        s.state = SessionState::Applied;
        assert_eq!(
            s.apply_ops(
                &[EditOp::ProjectSetAspect {
                    aspect: clipscribe_domain::project::Aspect::Square
                }],
                &ids
            )
            .unwrap_err()
            .code,
            ErrorCode::SessionNotEditable
        );
    }

    #[test]
    fn diff_detects_added_and_changed_clips() {
        let base = project();
        let mut draft = base.clone();
        draft.tracks[0].clips[0].volume = 0.5;
        draft.tracks[0].clips.push(Clip {
            id: ClipId::new("v3"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(1.0),
            timeline_start_tick: sec(5.0),
            speed: 1.0,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        draft.captions.push(clipscribe_domain::project::Caption {
            id: clipscribe_domain::ids::CaptionId::new("c1"),
            start_tick: 0,
            end_tick: sec(1.0),
            text: "x".into(),
            source: CaptionSource::Manual,
            sentence_id: None,
        });
        let d = diff_projects(&base, &draft);
        assert_eq!(d.clips_added, 1);
        assert_eq!(d.clips_changed, 1);
        assert_eq!(d.clips_removed, 0);
        assert_eq!(d.captions_added, 1);
        assert!(d.has_changes);
        assert_eq!(d.duration_after_tick, sec(6.0));
    }
}