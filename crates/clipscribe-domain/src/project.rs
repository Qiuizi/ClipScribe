use crate::ids::{CaptionId, ClipId, ProjectId, SourceId, TrackId};
use crate::time::{scaled_duration, Ticks};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

pub const PROJECT_SCHEMA_VERSION: u32 = 2;
pub const PROJECT_APP: &str = "ClipScribe";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Aspect {
    Origin,
    Vertical,
    Horizontal,
    Square,
}

impl Default for Aspect {
    fn default() -> Self {
        Self::Origin
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Quality {
    High,
    Medium,
    Low,
}

impl Default for Quality {
    fn default() -> Self {
        Self::Medium
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    None,
    DipToBlack,
    FlashWhite,
}

impl Default for TransitionKind {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum OverlayFit {
    Cover,
    Contain,
}

impl Default for OverlayFit {
    fn default() -> Self {
        Self::Cover
    }
}

/// 画中画 / B-roll 叠加几何：x/y/width/height 都是画布宽高的归一化比例（0..1）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ClipOverlay {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub fit: OverlayFit,
}

fn default_opacity() -> f64 {
    1.0
}

/// 高光成片元信息：记录来源候选、封面标题文案与自动清理情况。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HighlightInfo {
    pub source_project_id: String,
    pub candidate_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub cover_text: String,
    #[serde(default)]
    pub hook: String,
    #[serde(default)]
    pub removed_pauses: u32,
    #[serde(default)]
    pub removed_fillers: u32,
    #[serde(default)]
    pub removed_retakes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Alignment {
    Bottom,
    Top,
    Middle,
}

impl Default for Alignment {
    fn default() -> Self {
        Self::Bottom
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Video,
    Audio,
    Text,
    Overlay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum CaptionSource {
    Asr,
    Imported,
    Manual,
}

impl Default for CaptionSource {
    fn default() -> Self {
        Self::Manual
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SourceFingerprint {
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub mtime_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SourceMedia {
    pub duration_tick: Ticks,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub has_audio: Option<bool>,
    #[serde(default)]
    pub video_codec: Option<String>,
    #[serde(default)]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub bitrate: Option<u64>,
}

impl SourceMedia {
    pub fn duration_only(duration_tick: Ticks) -> Self {
        Self {
            duration_tick,
            width: None,
            height: None,
            fps: None,
            has_audio: None,
            video_codec: None,
            audio_codec: None,
            bitrate: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: SourceId,
    pub path: String,
    #[serde(default)]
    pub fingerprint: SourceFingerprint,
    #[serde(default)]
    pub media: Option<SourceMedia>,
    /// 旧 v1 项目的作品元数据（详情、封面等），不参与编辑。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_detail: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: ClipId,
    pub source_id: SourceId,
    pub source_in_tick: Ticks,
    pub source_out_tick: Ticks,
    pub timeline_start_tick: Ticks,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_group: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub audio_fade_in_tick: Ticks,
    #[serde(default)]
    pub audio_fade_out_tick: Ticks,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay: Option<ClipOverlay>,
}

fn default_speed() -> f64 {
    1.0
}

fn default_volume() -> f64 {
    1.0
}

fn default_true() -> bool {
    true
}

impl Clip {
    pub fn source_duration_tick(&self) -> Ticks {
        self.source_out_tick - self.source_in_tick
    }

    /// 该片段在成片时间线上的时长（已计入变速）。
    pub fn timeline_duration_tick(&self) -> Ticks {
        scaled_duration(self.source_duration_tick(), self.speed)
    }

    pub fn timeline_end_tick(&self) -> Ticks {
        self.timeline_start_tick + self.timeline_duration_tick()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: TrackId,
    pub kind: TrackKind,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub clips: Vec<Clip>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub id: CaptionId,
    pub start_tick: Ticks,
    pub end_tick: Ticks,
    pub text: String,
    #[serde(default)]
    pub source: CaptionSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sentence_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CaptionStyle {
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_primary_color")]
    pub primary_color: String,
    #[serde(default = "default_outline_color")]
    pub outline_color: String,
    #[serde(default = "default_outline_width")]
    pub outline_width: f64,
    #[serde(default = "default_shadow")]
    pub shadow: f64,
    #[serde(default)]
    pub alignment: Alignment,
    #[serde(default = "default_margin_v")]
    pub margin_v: f64,
    #[serde(default = "default_true")]
    pub bold: bool,
}

fn default_font_family() -> String {
    "Microsoft YaHei".to_owned()
}
fn default_font_size() -> f64 {
    64.0
}
fn default_primary_color() -> String {
    "#FFFFFF".to_owned()
}
fn default_outline_color() -> String {
    "#000000".to_owned()
}
fn default_outline_width() -> f64 {
    4.0
}
fn default_shadow() -> f64 {
    1.0
}
fn default_margin_v() -> f64 {
    220.0
}

impl Default for CaptionStyle {
    fn default() -> Self {
        Self {
            font_family: default_font_family(),
            font_size: default_font_size(),
            primary_color: default_primary_color(),
            outline_color: default_outline_color(),
            outline_width: default_outline_width(),
            shadow: default_shadow(),
            alignment: Alignment::Bottom,
            margin_v: default_margin_v(),
            bold: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    #[serde(default)]
    pub aspect: Aspect,
    #[serde(default)]
    pub blurred_background: bool,
    #[serde(default)]
    pub quality: Quality,
    #[serde(default)]
    pub export_in_tick: Option<Ticks>,
    #[serde(default)]
    pub export_out_tick: Option<Ticks>,
    #[serde(default)]
    pub fade_in_tick: Ticks,
    #[serde(default)]
    pub fade_out_tick: Ticks,
    #[serde(default)]
    pub transition: TransitionKind,
    #[serde(default = "default_transition_duration_tick")]
    pub transition_duration_tick: Ticks,
    /// 有音乐轨时，是否用对白人声自动压低音乐（sidechain ducking）。
    #[serde(default = "default_true")]
    pub duck_music: bool,
    /// 导出时把混音归一到 -14 LUFS。
    #[serde(default)]
    pub loudness_normalize: bool,
    /// 对白轨做人声降噪（afftdn）。
    #[serde(default)]
    pub voice_denoise: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<HighlightInfo>,
}

fn default_transition_duration_tick() -> Ticks {
    crate::time::TICKS_PER_MILLISECOND * 200
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            aspect: Aspect::Origin,
            blurred_background: false,
            quality: Quality::Medium,
            export_in_tick: None,
            export_out_tick: None,
            fade_in_tick: 0,
            fade_out_tick: 0,
            transition: TransitionKind::None,
            transition_duration_tick: default_transition_duration_tick(),
            duck_music: true,
            loudness_normalize: false,
            voice_denoise: false,
            highlight: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptWord {
    pub text: String,
    pub source_start_tick: Ticks,
    pub source_end_tick: Ticks,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSentence {
    pub id: String,
    pub source_start_tick: Ticks,
    pub source_end_tick: Ticks,
    pub text: String,
    #[serde(default)]
    pub words: Vec<TranscriptWord>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub language: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default)]
    pub edited: bool,
    #[serde(default)]
    pub sentences: Vec<TranscriptSentence>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct MigrationInfo {
    pub from_version: u32,
    pub migrated_at: String,
    /// 旧 v1 的 `clip` 选项原始 JSON（包含 P2 的无损/智能字段），只读保留。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_options: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectV2 {
    #[serde(default = "default_app")]
    pub app: String,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub project_id: ProjectId,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub revision: u64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub sources: Vec<Source>,
    #[serde(default)]
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub captions: Vec<Caption>,
    #[serde(default)]
    pub caption_style: CaptionStyle,
    #[serde(default)]
    pub settings: ProjectSettings,
    #[serde(default)]
    pub transcript: Option<Transcript>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migration: Option<MigrationInfo>,
}

fn default_app() -> String {
    PROJECT_APP.to_owned()
}
fn default_schema_version() -> u32 {
    PROJECT_SCHEMA_VERSION
}

impl ProjectV2 {
    pub fn empty(project_id: ProjectId, name: impl Into<String>, now: impl Into<String>) -> Self {
        let now = now.into();
        Self {
            app: default_app(),
            schema_version: PROJECT_SCHEMA_VERSION,
            project_id,
            name: name.into(),
            revision: 0,
            created_at: now.clone(),
            updated_at: now,
            sources: Vec::new(),
            tracks: vec![
                Track {
                    id: TrackId::new("v1"),
                    kind: TrackKind::Video,
                    name: "主视频".to_owned(),
                    clips: Vec::new(),
                },
                Track {
                    id: TrackId::new("a1"),
                    kind: TrackKind::Audio,
                    name: "对白".to_owned(),
                    clips: Vec::new(),
                },
            ],
            captions: Vec::new(),
            caption_style: CaptionStyle::default(),
            settings: ProjectSettings::default(),
            transcript: None,
            migration: None,
        }
    }

    pub fn track(&self, id: &TrackId) -> Option<&Track> {
        self.tracks.iter().find(|t| &t.id == id)
    }

    pub fn track_mut(&mut self, id: &TrackId) -> Option<&mut Track> {
        self.tracks.iter_mut().find(|t| &t.id == id)
    }

    pub fn track_by_kind(&self, kind: TrackKind) -> Option<&Track> {
        self.tracks.iter().find(|t| t.kind == kind)
    }

    pub fn source(&self, id: &SourceId) -> Option<&Source> {
        self.sources.iter().find(|s| &s.id == id)
    }

    pub fn find_clip(&self, id: &ClipId) -> Option<(&Track, &Clip)> {
        self.tracks
            .iter()
            .find_map(|track| track.clips.iter().find(|c| &c.id == id).map(|clip| (track, clip)))
    }

    pub fn primary_video_track(&self) -> Option<&Track> {
        self.track_by_kind(TrackKind::Video)
    }

    pub fn primary_video_track_mut(&mut self) -> Option<&mut Track> {
        self.tracks.iter_mut().find(|t| t.kind == TrackKind::Video)
    }

    pub fn primary_audio_track(&self) -> Option<&Track> {
        self.track_by_kind(TrackKind::Audio)
    }

    pub fn primary_audio_track_mut(&mut self) -> Option<&mut Track> {
        self.tracks.iter_mut().find(|t| t.kind == TrackKind::Audio)
    }

    /// 除主视频（第一条 Video 轨）之外的 B-roll / 画中画叠加轨，按轨道顺序从下层到上层。
    pub fn overlay_video_tracks(&self) -> Vec<&Track> {
        let primary = self.tracks.iter().position(|t| t.kind == TrackKind::Video);
        self.tracks
            .iter()
            .enumerate()
            .filter(|(index, track)| track.kind == TrackKind::Video && Some(*index) != primary)
            .map(|(_, track)| track)
            .collect()
    }

    /// 除主音频（第一条 Audio 轨）之外的音乐 / 音效轨。
    pub fn aux_audio_tracks(&self) -> Vec<&Track> {
        let primary = self.tracks.iter().position(|t| t.kind == TrackKind::Audio);
        self.tracks
            .iter()
            .enumerate()
            .filter(|(index, track)| track.kind == TrackKind::Audio && Some(*index) != primary)
            .map(|(_, track)| track)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_project_has_expected_tracks_and_style_defaults() {
        let p = ProjectV2::empty(ProjectId::new("prj_1"), "测试", "2026-12-23T00:00:00Z");
        assert_eq!(p.schema_version, 2);
        assert_eq!(p.tracks.len(), 2);
        assert_eq!(p.tracks[0].id.as_str(), "v1");
        assert_eq!(p.tracks[1].kind, TrackKind::Audio);
        assert_eq!(p.caption_style.margin_v, 220.0);
        assert_eq!(p.caption_style.outline_width, 4.0);
        assert!(!p.settings.blurred_background);
    }

    #[test]
    fn clip_duration_is_scaled_by_speed() {
        let clip = Clip {
            id: ClipId::new("clp_1"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: crate::time::TICKS_PER_SECOND * 3,
            timeline_start_tick: 0,
            speed: 1.5,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        assert_eq!(clip.timeline_duration_tick(), crate::time::TICKS_PER_SECOND * 2);
    }
}