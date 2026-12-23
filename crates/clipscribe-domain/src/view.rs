use crate::project::{
    Caption, CaptionStyle, ProjectSettings, ProjectV2, Source, Track, Transcript,
};
use crate::time::Ticks;
use crate::timeline::{export_duration_tick, timeline_duration_tick};
use crate::warning::{codes, Warning};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 给前端/工具渲染的只读工程视图；不包含业务规则，全部由领域层计算。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub project_id: String,
    pub name: String,
    pub revision: u64,
    pub created_at: String,
    pub updated_at: String,
    pub sources: Vec<Source>,
    pub tracks: Vec<Track>,
    pub captions: Vec<Caption>,
    pub caption_style: CaptionStyle,
    pub settings: ProjectSettings,
    pub transcript: Option<Transcript>,
    /// 完整时间线时长（未计入入出点）。
    pub timeline_duration_tick: Ticks,
    /// 当前成片时长（计入入出点）。
    pub export_duration_tick: Ticks,
    pub warnings: Vec<Warning>,
}

impl ProjectView {
    pub fn from_project(project: &ProjectV2) -> Self {
        let timeline_duration_tick = timeline_duration_tick(project);
        let export_duration_tick = export_duration_tick(project);
        let mut warnings = Vec::new();

        for source in &project.sources {
            let duration = source.media.as_ref().map(|m| m.duration_tick).unwrap_or(0);
            if duration <= 0 {
                warnings.push(Warning::new(
                    codes::W_SOURCE_DURATION_UNKNOWN,
                    format!("素材时长未知：{}", source.path),
                ));
            }
        }

        if export_duration_tick <= 0 {
            warnings.push(Warning::new(
                codes::W_EMPTY_SEQUENCE,
                "当前序列为空，无法导出成片",
            ));
        }

        for caption in &project.captions {
            if caption.text.trim().is_empty() {
                warnings.push(Warning::new(
                    codes::W_CAPTION_EMPTY_TEXT,
                    format!("字幕 {} 没有文本", caption.id),
                ));
            }
            if timeline_duration_tick > 0 && caption.end_tick > timeline_duration_tick {
                warnings.push(Warning::new(
                    codes::W_CAPTION_OUT_OF_BOUNDS,
                    format!("字幕 {} 超出成片时间线范围", caption.id),
                ));
            }
        }

        Self {
            project_id: project.project_id.0.clone(),
            name: project.name.clone(),
            revision: project.revision,
            created_at: project.created_at.clone(),
            updated_at: project.updated_at.clone(),
            sources: project.sources.clone(),
            tracks: project.tracks.clone(),
            captions: project.captions.clone(),
            caption_style: project.caption_style.clone(),
            settings: project.settings.clone(),
            transcript: project.transcript.clone(),
            timeline_duration_tick,
            export_duration_tick,
            warnings,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::ProjectId;

    #[test]
    fn empty_project_view_reports_empty_sequence_warning() {
        let p = ProjectV2::empty(ProjectId::new("prj_1"), "空工程", "now");
        let view = ProjectView::from_project(&p);
        assert_eq!(view.export_duration_tick, 0);
        assert!(view
            .warnings
            .iter()
            .any(|w| w.code == codes::W_EMPTY_SEQUENCE));
    }
}