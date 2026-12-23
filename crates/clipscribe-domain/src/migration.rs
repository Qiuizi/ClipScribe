use crate::error::{AppError, Result};
use crate::ids::{
    CaptionId, ClipId, IdGen, ProjectId, SourceId, TrackId, PREFIX_CAPTION, PREFIX_CLIP,
    PREFIX_LINK_GROUP, PREFIX_SOURCE,
};
use crate::invariants::ensure_valid;
use crate::project::{
    Aspect, Caption, CaptionSource, CaptionStyle, Clip, MigrationInfo, ProjectSettings, ProjectV2,
    Quality, Source, SourceFingerprint, SourceMedia, Track, TrackKind, PROJECT_APP,
    PROJECT_SCHEMA_VERSION,
};
use crate::time::{
    from_secs_f64, scaled_duration, Ticks, MIN_SEGMENT_TICKS, TICKS_PER_MILLISECOND,
    TICKS_PER_SECOND,
};
use crate::warning::{codes, Warning};
use serde_json::Value;

const V1_MIN_INTERSECTION_SEC: f64 = 0.01;

/// 迁移上下文：项目 ID、可选名称、时间与 ID 生成器全部由调用方注入，保证可测试。
pub struct MigrationContext<'a> {
    pub project_id: ProjectId,
    pub name: Option<String>,
    pub now: String,
    pub id_gen: &'a dyn IdGen,
}

#[derive(Debug, Clone)]
pub struct MigrationOutcome {
    pub project: ProjectV2,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone)]
struct RawSegment {
    start: f64,
    end: f64,
}

#[derive(Debug, Clone)]
struct RawCue {
    start: f64,
    end: f64,
    text: String,
}

#[derive(Debug, Clone)]
struct EffectiveRange {
    start: f64,
    end: f64,
}

#[derive(Debug, Clone)]
struct MappedCue {
    start: f64,
    end: f64,
    text: String,
}

#[derive(Debug, Clone)]
struct ClipOptionsV1 {
    start: Option<f64>,
    end: Option<f64>,
    speed: f64,
    volume: f64,
    fade_in: f64,
    fade_out: f64,
    aspect: Aspect,
    blurred_background: bool,
    quality: Quality,
}

/// 读取 JSON 文本并迁移；自动去掉 UTF-8 BOM。
pub fn migrate_v1_text(text: &str, ctx: &MigrationContext<'_>) -> Result<MigrationOutcome> {
    let clean = text.trim_start_matches('\u{feff}');
    let value: Value = serde_json::from_str(clean).map_err(|_| {
        AppError::invalid("项目文件不是有效的 JSON")
    })?;
    migrate_v1_value(&value, ctx)
}

/// 把 v1 项目 JSON 迁移成 v2 工程。
///
/// 规则见 `docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md` 第 3.5 节：
/// 先用入出点与 segments 求交得到有效片段，再建立 V1/A1 链接片段；
/// 字幕先按旧 `mapCuesToRanges` 语义映射到成片时间，再转成 tick。
pub fn migrate_v1_value(value: &Value, ctx: &MigrationContext<'_>) -> Result<MigrationOutcome> {
    let obj = value.as_object().ok_or_else(|| AppError::invalid("项目文件顶层必须是对象"))?;
    if obj.get("app").and_then(Value::as_str) != Some(PROJECT_APP) {
        return Err(AppError::invalid("这不是 ClipScribe 项目文件"));
    }
    let version = obj
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| AppError::invalid("项目文件缺少版本号"))?;
    if version != 1 {
        return Err(AppError::invalid(format!(
            "旧版迁移只接受 version 1，实际是 {version}"
        )));
    }

    let source_obj = obj
        .get("source")
        .and_then(Value::as_object)
        .ok_or_else(|| AppError::invalid("项目文件缺少原片路径"))?;
    let source_path = source_obj
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| AppError::invalid("项目文件缺少原片路径"))?
        .to_owned();
    let duration_sec = match source_obj.get("duration").and_then(Value::as_f64) {
        Some(v) if v.is_finite() && v >= 0.0 => v,
        Some(_) => return Err(AppError::invalid("v1 项目中的原片时长无效")),
        None => 0.0,
    };
    let duration_tick = from_secs_f64(duration_sec).ok_or_else(|| AppError::invalid("原片时长超出范围"))?;

    let clip_value = obj.get("clip").filter(|v| v.is_object());
    let options = parse_clip_options(clip_value)?;
    let effective = effective_ranges(obj, &options, duration_sec)?;

    let source_id = SourceId::new(ctx.id_gen.next(PREFIX_SOURCE));
    let source = Source {
        id: source_id.clone(),
        path: source_path,
        fingerprint: SourceFingerprint::default(),
        media: Some(SourceMedia::duration_only(duration_tick)),
        legacy_detail: obj.get("detail").filter(|v| !v.is_null()).cloned(),
    };

    let mut video_clips = Vec::new();
    let mut audio_clips = Vec::new();
    let mut timeline_cursor: Ticks = 0;
    for range in &effective {
        let source_in_tick = from_secs_f64(range.start)
            .ok_or_else(|| AppError::invalid(format!("片段起点无效：{}", range.start)))?;
        let source_out_tick = from_secs_f64(range.end)
            .ok_or_else(|| AppError::invalid(format!("片段终点无效：{}", range.end)))?;
        let source_duration_tick = source_out_tick - source_in_tick;
        if source_duration_tick < MIN_SEGMENT_TICKS {
            continue;
        }
        let link_group = ctx.id_gen.next(PREFIX_LINK_GROUP);
        let build = |id: String| Clip {
            id: ClipId::new(id),
            source_id: source_id.clone(),
            source_in_tick,
            source_out_tick,
            timeline_start_tick: timeline_cursor,
            speed: options.speed,
            volume: options.volume,
            link_group: Some(link_group.clone()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        let video = build(ctx.id_gen.next(PREFIX_CLIP));
        let audio = build(ctx.id_gen.next(PREFIX_CLIP));
        timeline_cursor += scaled_duration(source_duration_tick, options.speed);
        video_clips.push(video);
        audio_clips.push(audio);
    }

    let raw_cues = parse_cues(obj.get("subtitles"));
    let mapped = map_cues_to_ranges(&raw_cues, &effective, options.speed);
    let mapped_count = mapped.len();
    let mut captions = Vec::with_capacity(mapped.len());
    for cue in mapped {
        let start_tick = from_secs_f64(cue.start)
            .ok_or_else(|| AppError::invalid("字幕时间超出范围"))?;
        let end_tick = from_secs_f64(cue.end)
            .ok_or_else(|| AppError::invalid("字幕时间超出范围"))?;
        if start_tick < 0 || end_tick <= start_tick {
            continue;
        }
        captions.push(Caption {
            id: CaptionId::new(ctx.id_gen.next(PREFIX_CAPTION)),
            start_tick,
            end_tick,
            text: cue.text,
            source: CaptionSource::Imported,
            sentence_id: None,
        });
    }

    let caption_style = parse_caption_style(obj.get("subtitleStyle"))?;
    let captions_len = captions.len();

    let project_id = ctx.project_id.clone();
    let name = ctx
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "未命名项目".to_owned());
    let now = ctx.now.clone();
    let project = ProjectV2 {
        app: PROJECT_APP.to_owned(),
        schema_version: PROJECT_SCHEMA_VERSION,
        project_id,
        name,
        revision: 0,
        created_at: now.clone(),
        updated_at: now.clone(),
        sources: vec![source],
        tracks: vec![
            Track {
                id: TrackId::new("v1"),
                kind: TrackKind::Video,
                name: "主视频".to_owned(),
                clips: video_clips,
            },
            Track {
                id: TrackId::new("a1"),
                kind: TrackKind::Audio,
                name: "对白".to_owned(),
                clips: audio_clips,
            },
        ],
        captions,
        caption_style,
        settings: ProjectSettings {
            aspect: options.aspect,
            blurred_background: options.blurred_background,
            quality: options.quality,
            export_in_tick: None,
            export_out_tick: None,
            fade_in_tick: fade_secs_to_ticks(options.fade_in, "fadeIn")?,
            fade_out_tick: fade_secs_to_ticks(options.fade_out, "fadeOut")?,
            ..ProjectSettings::default()
        },
        transcript: None,
        migration: Some(MigrationInfo {
            from_version: 1,
            migrated_at: now,
            legacy_options: clip_value.cloned(),
        }),
    };

    ensure_valid(&project)?;

    let mut warnings = Vec::new();
    if raw_cues.is_empty() || effective.is_empty() {
        // 没有字幕或没有有效片段时无需裁剪提示。
    } else if mapped_count == 0 {
        warnings.push(Warning::new(
            codes::W_CAPTION_CLIPPED,
            "原有字幕均不在有效片段内，已随剪辑移除",
        ));
    } else if mapped_count > captions_len {
        warnings.push(Warning::new(
            codes::W_CAPTION_CLIPPED,
            "部分字幕时间无效，未写入新工程",
        ));
    }
    if project
        .primary_video_track()
        .is_none_or(|t| t.clips.is_empty())
    {
        warnings.push(Warning::new(codes::W_EMPTY_SEQUENCE, "当前序列为空，无法导出成片"));
    }

    Ok(MigrationOutcome { project, warnings })
}

fn fade_secs_to_ticks(value: f64, field: &str) -> Result<Ticks> {
    if !value.is_finite() || value < 0.0 {
        return Err(AppError::invalid(format!("v1 项目中的 {field} 无效")));
    }
    from_secs_f64(value).ok_or_else(|| AppError::invalid(format!("{field} 超出范围")))
}

fn parse_clip_options(clip: Option<&Value>) -> Result<ClipOptionsV1> {
    let Some(clip) = clip else {
        return Ok(ClipOptionsV1 {
            start: None,
            end: None,
            speed: 1.0,
            volume: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            aspect: Aspect::Origin,
            blurred_background: false,
            quality: Quality::Medium,
        });
    };
    let obj = clip
        .as_object()
        .ok_or_else(|| AppError::invalid("v1 项目的 clip 必须是对象"))?;

    let optional_number = |key: &str| -> Result<Option<f64>> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => match value.as_f64() {
                Some(n) if n.is_finite() => Ok(Some(n)),
                _ => Err(AppError::invalid(format!("v1 项目中的 clip.{key} 不是有效数字"))),
            },
        }
    };

    let start = optional_number("start")?;
    let end = optional_number("end")?;
    if let (Some(a), Some(b)) = (start, end) {
        if a < 0.0 || b <= a {
            return Err(AppError::invalid("v1 项目的入点/出点无效"));
        }
    }
    let speed = optional_number("speed")?.unwrap_or(1.0);
    if !(crate::invariants::SPEED_MIN..=crate::invariants::SPEED_MAX).contains(&speed) {
        return Err(AppError::invalid(format!(
            "v1 项目的 speed 超出支持范围（{}–{}）",
            crate::invariants::SPEED_MIN,
            crate::invariants::SPEED_MAX
        )));
    }
    let volume = optional_number("volume")?.unwrap_or(1.0);
    if !(crate::invariants::VOLUME_MIN..=crate::invariants::VOLUME_MAX).contains(&volume) {
        return Err(AppError::invalid("v1 项目的 volume 超出支持范围"));
    }
    let fade_in = optional_number("fadeIn")?.unwrap_or(0.0);
    let fade_out = optional_number("fadeOut")?.unwrap_or(0.0);
    if fade_in < 0.0 || fade_out < 0.0 {
        return Err(AppError::invalid("v1 项目的淡入淡出不能为负"));
    }
    let aspect = match obj.get("aspect").and_then(Value::as_str) {
        None | Some("origin") => Aspect::Origin,
        Some("vertical") => Aspect::Vertical,
        Some("horizontal") => Aspect::Horizontal,
        Some("square") => Aspect::Square,
        Some(other) => {
            return Err(AppError::invalid(format!("v1 项目的画幅无效：{other}")));
        }
    };
    let quality = match obj.get("quality").and_then(Value::as_str) {
        None | Some("medium") => Quality::Medium,
        Some("high") => Quality::High,
        Some("low") => Quality::Low,
        Some(other) => {
            return Err(AppError::invalid(format!("v1 项目的质量预设无效：{other}")));
        }
    };
    let blurred_background = match obj.get("blurredBackground") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(v)) => *v,
        Some(_) => return Err(AppError::invalid("v1 项目的 blurredBackground 必须是布尔值")),
    };

    Ok(ClipOptionsV1 {
        start,
        end,
        speed,
        volume,
        fade_in,
        fade_out,
        aspect,
        blurred_background,
        quality,
    })
}

fn effective_ranges(obj: &serde_json::Map<String, Value>, options: &ClipOptionsV1, duration: f64) -> Result<Vec<EffectiveRange>> {
    let in_point = options.start.unwrap_or(0.0);
    let out_point = options.end.unwrap_or(duration);
    let mut raw = Vec::new();
    if let Some(segments) = obj.get("segments").and_then(Value::as_array) {
        for seg in segments {
            let Some(seg) = seg.as_object() else { continue };
            let Some(start) = seg.get("start").and_then(Value::as_f64) else { continue };
            let Some(end) = seg.get("end").and_then(Value::as_f64) else { continue };
            if !start.is_finite() || !end.is_finite() || end <= start {
                continue;
            }
            raw.push(RawSegment { start, end });
        }
    }

    let mut out = Vec::new();
    for seg in raw {
        let a = seg.start.max(in_point).max(0.0);
        let mut b = seg.end.min(out_point);
        if duration > 0.0 {
            b = b.min(duration);
        }
        if b - a + 1e-9 >= 0.05 && b > a {
            out.push(EffectiveRange { start: a, end: b });
        }
    }
    Ok(out)
}

fn parse_cues(value: Option<&Value>) -> Vec<RawCue> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut cues = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else { continue };
        let Some(start) = obj.get("start").and_then(Value::as_f64) else { continue };
        let Some(end) = obj.get("end").and_then(Value::as_f64) else { continue };
        let Some(text) = obj.get("text").and_then(Value::as_str) else { continue };
        if !start.is_finite() || !end.is_finite() || end <= start {
            continue;
        }
        cues.push(RawCue {
            start,
            end,
            text: text.to_owned(),
        });
    }
    cues
}

fn r3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// 与旧 `mapCuesToRanges` 对齐：按 ranges 顺序 + 倍速映射字幕，输出四舍五入到毫秒。
fn map_cues_to_ranges(cues: &[RawCue], ranges: &[EffectiveRange], speed: f64) -> Vec<MappedCue> {
    let mut out = Vec::new();
    if cues.is_empty() || ranges.is_empty() || !(speed > 0.0) {
        return out;
    }
    let mut offset = 0.0_f64;
    for range in ranges {
        for cue in cues {
            if cue.end <= range.start || cue.start >= range.end {
                continue;
            }
            let start = cue.start.max(range.start);
            let end = cue.end.min(range.end);
            if end - start < V1_MIN_INTERSECTION_SEC {
                continue;
            }
            let mapped_start = r3((start - range.start + offset) / speed);
            let mapped_end = r3((end - range.start + offset) / speed);
            if mapped_end > mapped_start {
                out.push(MappedCue {
                    start: mapped_start,
                    end: mapped_end,
                    text: cue.text.clone(),
                });
            }
        }
        offset += range.end - range.start;
    }
    out.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn parse_caption_style(value: Option<&Value>) -> Result<CaptionStyle> {
    match value {
        None | Some(Value::Null) => Ok(CaptionStyle::default()),
        Some(v) => serde_json::from_value::<CaptionStyle>(v.clone())
            .map_err(|e| AppError::invalid(format!("v1 项目的字幕样式无效：{e}"))),
    }
}

/// 毫秒取整可能导致映射后的字幕时间与 tick 常量不一致；此函数仅用于测试/诊断。
pub fn ticks_from_millis(millis: i64) -> Ticks {
    millis.saturating_mul(TICKS_PER_MILLISECOND)
}

/// 校验素材时长与 tick 常量的一致性（测试辅助）。
pub fn assert_tick_base() {
    debug_assert_eq!(TICKS_PER_SECOND % TICKS_PER_MILLISECOND, 0);
    debug_assert_eq!(TICKS_PER_SECOND / TICKS_PER_MILLISECOND, 1000);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;
    use crate::ids::SeqIdGen;
    use crate::invariants::validate_project;
    use serde_json::json;

    fn migrate(value: Value) -> MigrationOutcome {
        let ids = SeqIdGen::new();
        let ctx = MigrationContext {
            project_id: ProjectId::new("prj_test"),
            name: Some("迁移测试".into()),
            now: "2026-12-23T00:00:00Z".into(),
            id_gen: &ids,
        };
        migrate_v1_value(&value, &ctx).unwrap()
    }

    fn v1(segments: Value, clip: Value, subtitles: Value) -> Value {
        json!({
            "app": "ClipScribe",
            "version": 1,
            "savedAt": "2026-01-01T00:00:00Z",
            "source": { "path": "D:/media/road.mp4", "duration": 10 },
            "segments": segments,
            "clip": clip,
            "subtitles": subtitles,
            "subtitleStyle": {
                "fontFamily": "Microsoft YaHei",
                "fontSize": 64,
                "primaryColor": "#FFFFFF",
                "outlineColor": "#000000",
                "outlineWidth": 4,
                "shadow": 1,
                "alignment": "bottom",
                "marginV": 220,
                "bold": true
            },
            "detail": { "awemeId": "123", "desc": "测试作品" }
        })
    }

    #[test]
    fn single_segment_maps_source_tracks_and_captions() {
        let value = v1(
            json!([{ "id": "seg-1", "start": 0, "end": 10 }]),
            json!({
                "aspect": "origin",
                "speed": 1.2,
                "volume": 0.8,
                "fadeIn": 0.5,
                "fadeOut": 0.25,
                "quality": "high",
                "blurredBackground": true,
                "smart": true
            }),
            json!([{ "index": 1, "start": 1.2, "end": 2.4, "text": "开场" }]),
        );
        let out = migrate(value);
        let p = &out.project;
        assert!(validate_project(p).is_empty());
        assert_eq!(p.revision, 0);
        assert_eq!(p.sources.len(), 1);
        assert_eq!(p.sources[0].id.as_str(), "src_0001");
        assert_eq!(p.sources[0].media.as_ref().unwrap().duration_tick, 10 * TICKS_PER_SECOND);
        assert_eq!(p.sources[0].legacy_detail.as_ref().unwrap()["awemeId"], "123");

        let v1_track = p.primary_video_track().unwrap();
        let a1_track = p.primary_audio_track().unwrap();
        assert_eq!(v1_track.clips.len(), 1);
        assert_eq!(a1_track.clips.len(), 1);
        let vc = &v1_track.clips[0];
        let ac = &a1_track.clips[0];
        assert_eq!(vc.source_in_tick, 0);
        assert_eq!(vc.source_out_tick, 10 * TICKS_PER_SECOND);
        assert_eq!(vc.timeline_start_tick, 0);
        assert_eq!(vc.timeline_duration_tick(), scaled_duration(10 * TICKS_PER_SECOND, 1.2));
        assert_eq!(vc.speed, 1.2);
        assert_eq!(vc.volume, 0.8);
        assert_eq!(vc.link_group, ac.link_group);
        assert_eq!(ac.source_id, vc.source_id);
        assert_eq!(ac.timeline_start_tick, vc.timeline_start_tick);
        assert_eq!(p.settings.aspect, Aspect::Origin);
        assert_eq!(p.settings.quality, Quality::High);
        assert!(p.settings.blurred_background);
        assert_eq!(p.settings.fade_in_tick, TICKS_PER_SECOND / 2);
        assert_eq!(p.settings.fade_out_tick, TICKS_PER_SECOND / 4);
        assert_eq!(
            p.migration.as_ref().unwrap().legacy_options.as_ref().unwrap()["smart"],
            true
        );

        assert_eq!(p.captions.len(), 1);
        let cap = &p.captions[0];
        assert_eq!(cap.text, "开场");
        // 1.2s / 1.2 = 1.0s；2.4s / 1.2 = 2.0s
        assert_eq!(cap.start_tick, TICKS_PER_SECOND);
        assert_eq!(cap.end_tick, 2 * TICKS_PER_SECOND);
        assert_eq!(cap.source, CaptionSource::Imported);
    }

    #[test]
    fn multi_segment_with_in_out_reorders_captions_and_remaps() {
        let mut value = v1(
            json!([
                { "id": "a", "start": 0, "end": 6 },
                { "id": "b", "start": 6, "end": 12 },
                { "id": "c", "start": 12, "end": 20 }
            ]),
            json!({ "start": 2, "end": 18, "speed": 1.5, "aspect": "vertical", "quality": "low" }),
            json!([
                { "index": 1, "start": 1, "end": 3, "text": "A" },
                { "index": 2, "start": 7, "end": 8, "text": "B" },
                { "index": 3, "start": 18.5, "end": 19.5, "text": "剪掉" },
                { "index": 4, "start": 2.5, "end": 6, "text": "C" }
            ]),
        );
        value["source"]["duration"] = json!(20.0);
        let out = migrate(value);
        let p = &out.project;
        assert!(validate_project(p).is_empty());
        let clips = &p.primary_video_track().unwrap().clips;
        // 有效源区间：2–6 (4s), 6–12 (6s), 12–18 (6s)，共 16 源秒 / 1.5 = 10.6667s
        assert_eq!(clips.len(), 3);
        assert_eq!(clips[0].source_in_tick, 2 * TICKS_PER_SECOND);
        assert_eq!(clips[0].source_out_tick, 6 * TICKS_PER_SECOND);
        assert_eq!(clips[1].timeline_start_tick, clips[0].timeline_duration_tick());
        assert_eq!(clips[2].timeline_start_tick, clips[1].timeline_end_tick());
        assert_eq!(p.settings.aspect, Aspect::Vertical);
        assert_eq!(p.settings.quality, Quality::Low);
        // 旧字幕映射：A 在 2–3s → 0–0.667s；C 在 2.5–6 → 0.333–2.667s；B 在 7–8s（第二段偏移 4s）→ 3.333–4.0s；"剪掉" 被移除
        let texts: Vec<&str> = p.captions.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["A", "C", "B"]);
        let a = &p.captions[0];
        assert_eq!(a.start_tick, 0);
        assert_eq!(a.end_tick, from_secs_f64(0.667).unwrap());
        assert_eq!(p.captions[1].start_tick, from_secs_f64(0.333).unwrap());
        assert_eq!(p.captions[2].start_tick, from_secs_f64(3.333).unwrap());
        assert_eq!(p.captions[2].end_tick, 4 * TICKS_PER_SECOND);
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
    }

    #[test]
    fn empty_effective_ranges_produces_warning_but_valid_project() {
        let value = v1(
            json!([{ "id": "s", "start": 0, "end": 4 }]),
            json!({ "start": 10, "end": 20 }),
            json!([{ "index": 1, "start": 0.5, "end": 1, "text": "x" }]),
        );
        let out = migrate(value);
        assert!(validate_project(&out.project).is_empty());
        assert_eq!(out.project.primary_video_track().unwrap().clips.len(), 0);
        assert_eq!(out.project.primary_audio_track().unwrap().clips.len(), 0);
        assert!(out.project.captions.is_empty());
        assert!(out
            .warnings
            .iter()
            .any(|w| w.code == codes::W_EMPTY_SEQUENCE));
    }

    #[test]
    fn short_segments_and_invalid_cues_are_filtered() {
        let value = v1(
            json!([
                { "id": "tiny", "start": 0, "end": 0.04 },
                { "id": "keep", "start": 0, "end": 5 },
                { "id": "bad", "start": 5, "end": 4 }
            ]),
            json!({ "aspect": "square" }),
            json!([
                { "index": 1, "start": 1, "end": 1, "text": "零长度" },
                { "index": 2, "start": 2, "end": 4, "text": "保留" },
                { "start": 3, "text": "缺时间" }
            ]),
        );
        let out = migrate(value);
        assert_eq!(out.project.primary_video_track().unwrap().clips.len(), 1);
        assert_eq!(out.project.captions.len(), 1);
        assert_eq!(out.project.captions[0].text, "保留");
        assert_eq!(out.project.captions[0].start_tick, 2 * TICKS_PER_SECOND);
        assert_eq!(out.project.captions[0].end_tick, 4 * TICKS_PER_SECOND);
        assert_eq!(out.project.settings.aspect, Aspect::Square);
    }

    #[test]
    fn missing_style_and_clip_use_defaults() {
        let value = json!({
            "app": "ClipScribe",
            "version": 1,
            "source": { "path": "D:/a.mp4", "duration": 2 },
            "segments": [{ "id": "s", "start": 0, "end": 2 }]
        });
        let out = migrate(value);
        let p = &out.project;
        assert_eq!(p.caption_style, CaptionStyle::default());
        assert_eq!(p.settings.aspect, Aspect::Origin);
        assert_eq!(p.settings.quality, Quality::Medium);
        assert!(!p.settings.blurred_background);
        assert!(p.migration.is_some());
        assert!(p.migration.as_ref().unwrap().legacy_options.is_none());
    }

    #[test]
    fn rejects_non_v1_and_invalid_options() {
        let ids = SeqIdGen::new();
        let ctx = MigrationContext {
            project_id: ProjectId::new("prj"),
            name: None,
            now: "now".into(),
            id_gen: &ids,
        };
        let v2 = json!({ "app": "ClipScribe", "version": 2, "source": { "path": "x" } });
        assert_eq!(migrate_v1_value(&v2, &ctx).unwrap_err().code, ErrorCode::InvalidArgument);

        let bad_speed = v1(
            json!([{ "id": "s", "start": 0, "end": 5 }]),
            json!({ "speed": 4.0 }),
            json!([]),
        );
        let err = migrate_v1_value(&bad_speed, &ctx).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
        assert!(err.message.contains("speed"));

        let bad_aspect = v1(
            json!([{ "id": "s", "start": 0, "end": 5 }]),
            json!({ "aspect": "portrait" }),
            json!([]),
        );
        assert!(migrate_v1_value(&bad_aspect, &ctx).is_err());
    }

    #[test]
    fn text_input_with_bom_is_accepted() {
        let ids = SeqIdGen::new();
        let ctx = MigrationContext {
            project_id: ProjectId::new("prj"),
            name: None,
            now: "now".into(),
            id_gen: &ids,
        };
        let raw = v1(
            json!([{ "id": "s", "start": 0, "end": 1 }]),
            json!({}),
            json!([]),
        )
        .to_string();
        let with_bom = format!("\u{feff}{raw}");
        assert!(migrate_v1_text(&with_bom, &ctx).is_ok());
    }

    #[test]
    fn timing_is_deterministic_for_same_ids() {
        let value = v1(
            json!([{ "id": "s", "start": 0, "end": 5 }]),
            json!({ "speed": 1.25 }),
            json!([{ "index": 1, "start": 0.5, "end": 1.5, "text": "hi" }]),
        );
        let a = migrate(value.clone());
        let b = migrate(value);
        assert_eq!(a.project, b.project);
    }
}