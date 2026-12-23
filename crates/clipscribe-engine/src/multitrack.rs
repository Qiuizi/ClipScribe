//! 多轨成片渲染（3.1）：在多素材、B-roll / 画中画、音乐音效、转场、降噪与响度归一化
//! 等扩展能力下构建 FFmpeg filter_complex。只有一个素材且无扩展能力时仍走 `render.rs` 的旧路径。

use crate::ass::to_ass;
use crate::plan::{canvas_for, quality_preset, Canvas};
use crate::render::{
    build_audio_filters, fmt_num, run_ffmpeg, verify_output_expect, ExportFormat, RenderOutcome,
    RENDER_TIMEOUT,
};
use clipscribe_core::native as n;
use clipscribe_domain::error::{AppError, ErrorCode, Result};
use clipscribe_domain::project::{
    Aspect, ClipOverlay, OverlayFit, ProjectV2, Track, TrackKind, TransitionKind,
};
use clipscribe_domain::time::{to_secs, TickRange, Ticks};
use clipscribe_domain::timeline::{export_range_tick, timeline_duration_tick};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone)]
struct InputInfo {
    source_id: String,
    path: PathBuf,
    is_image: bool,
    media: n::MediaInfo,
}

#[derive(Debug, Clone)]
struct Seg {
    input: usize,
    source_start: f64,
    source_end: f64,
    timeline_start: f64,
    output_duration: f64,
    speed: f64,
    volume: f64,
    overlay: Option<ClipOverlay>,
    fade_in: f64,
    fade_out: f64,
}

struct GraphBuild {
    inputs: Vec<InputInfo>,
    filter: String,
    output_duration: f64,
    canvas: Option<Canvas>,
    has_video: bool,
    has_audio: bool,
    has_subtitles: bool,
    cues: Vec<crate::ass::AssCue>,
}

fn is_image_path(path: &Path) -> bool {
    matches!(
        n::ext(path).as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif"
    )
}

fn even_dim(value: f64) -> u32 {
    let mut n = value.round().max(2.0) as u32;
    if n % 2 != 0 {
        n -= 1;
    }
    n.max(2)
}

fn finite_sec(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        0.0
    }
}

/// 是否必须走多轨扩展渲染。简单单素材工程继续走旧的 `build_render_plan`，保持历史行为不变。
pub fn requires_multitrack(project: &ProjectV2) -> bool {
    let mut sources = HashSet::new();
    for track in &project.tracks {
        for clip in &track.clips {
            if !clip.enabled {
                continue;
            }
            sources.insert(clip.source_id.as_str());
            if clip.overlay.is_some()
                || clip.audio_fade_in_tick > 0
                || clip.audio_fade_out_tick > 0
            {
                return true;
            }
        }
    }
    if sources.len() > 1 {
        return true;
    }
    let video_tracks = project
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .count();
    let audio_tracks = project
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Audio)
        .count();
    if video_tracks > 1 || audio_tracks > 1 {
        return true;
    }
    let s = &project.settings;
    s.transition != TransitionKind::None
        || s.transition_duration_tick > 0 && s.transition != TransitionKind::None
        || s.voice_denoise
        || s.loudness_normalize
}

fn collect_inputs(
    ffmpeg: &Path,
    project: &ProjectV2,
    scope: TickRange,
) -> Result<(Vec<InputInfo>, HashMap<String, usize>)> {
    let mut inputs: Vec<InputInfo> = Vec::new();
    let mut map: HashMap<String, usize> = HashMap::new();
    // 先按用户时间线轨道顺序收集被导出范围引用到的素材，保证输入顺序稳定可预测。
    for track in &project.tracks {
        for clip in &track.clips {
            if !clip.enabled
                || clip.timeline_start_tick >= scope.end_tick
                || clip.timeline_end_tick() <= scope.start_tick
            {
                continue;
            }
            let source_id = clip.source_id.as_str().to_owned();
            if map.contains_key(&source_id) {
                continue;
            }
            let source = project.source(&clip.source_id).ok_or_else(|| {
                AppError::new(
                    ErrorCode::SourceNotFound,
                    format!("片段引用了不存在的素材 {}", clip.source_id),
                )
            })?;
            if source.path.trim().is_empty() {
                return Err(AppError::invalid(format!("素材 {} 路径为空", source.id)));
            }
            let path = PathBuf::from(&source.path);
            let image = is_image_path(&path);
            let media = if image {
                n::MediaInfo {
                    duration: 3600.0,
                    width: 0,
                    height: 0,
                    fps: 30.0,
                    bitrate: 0,
                    has_audio: false,
                    video_codec: "image".to_owned(),
                    audio_codec: String::new(),
                }
            } else {
                n::probe(ffmpeg, &path).map_err(|e| {
                    AppError::new(
                        ErrorCode::UnsupportedMedia,
                        format!("无法读取素材信息（{}）：{e}", source.id),
                    )
                })?
            };
            let index = inputs.len();
            map.insert(source_id.clone(), index);
            inputs.push(InputInfo {
                source_id,
                path,
                is_image: image,
                media,
            });
        }
    }
    if inputs.is_empty() {
        // 没有交集片段时，如果只是轨道为空仍按旧规则报 EmptySequence。
        if timeline_duration_tick(project) <= 0 {
            return Err(AppError::new(
                ErrorCode::EmptySequence,
                "当前序列为空，无法导出成片",
            ));
        }
    }
    Ok((inputs, map))
}

fn collect_segments(
    track: &Track,
    scope: TickRange,
    input_map: &HashMap<String, usize>,
    inputs: &[InputInfo],
) -> Vec<Seg> {
    let mut out = Vec::new();
    for clip in &track.clips {
        if !clip.enabled {
            continue;
        }
        let clip_end = clip.timeline_end_tick();
        let start = clip.timeline_start_tick.max(scope.start_tick);
        let end = clip_end.min(scope.end_tick);
        if end <= start {
            continue;
        }
        let Some(&input) = input_map.get(clip.source_id.as_str()) else {
            continue;
        };
        let local_start = to_secs(start - clip.timeline_start_tick).max(0.0);
        let local_end = to_secs(end - clip.timeline_start_tick).max(0.0);
        let source_start = to_secs(clip.source_in_tick) + local_start * clip.speed;
        let source_end = (to_secs(clip.source_in_tick) + local_end * clip.speed)
            .min(inputs[input].media.duration.max(0.0));
        if source_end <= source_start {
            continue;
        }
        let output_duration = (source_end - source_start) / clip.speed;
        if output_duration <= 0.0 {
            continue;
        }
        out.push(Seg {
            input,
            source_start,
            source_end,
            timeline_start: to_secs(start - scope.start_tick).max(0.0),
            output_duration,
            speed: clip.speed,
            volume: clip.volume,
            overlay: clip.overlay.clone(),
            fade_in: finite_sec(to_secs(clip.audio_fade_in_tick)),
            fade_out: finite_sec(to_secs(clip.audio_fade_out_tick)),
        });
    }
    out
}

fn audio_filters(speed: f64, volume: f64, extra: &[String]) -> String {
    let mut all = build_audio_filters(speed, volume);
    all.extend(extra.iter().cloned());
    if all.is_empty() {
        String::new()
    } else {
        format!(",{}", all.join(","))
    }
}

fn primary_video_transform(
    label_in: &str,
    label_out: &str,
    suffix: &str,
    canvas: Canvas,
    aspect: Aspect,
    blurred: bool,
    transition_filters: &str,
) -> Vec<String> {
    let w = canvas.width;
    let h = canvas.height;
    if aspect != Aspect::Origin && blurred {
        vec![
            format!("[{label_in}]split=2[{suffix}_bg][{suffix}_fg]"),
            format!(
                "[{suffix}_bg]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},gblur=sigma=28[{suffix}_blur]"
            ),
            format!("[{suffix}_fg]scale={w}:{h}:force_original_aspect_ratio=decrease[{suffix}_front]"),
            format!(
                "[{suffix}_blur][{suffix}_front]overlay=(W-w)/2:(H-h)/2,setsar=1{transition_filters}[{label_out}]"
            ),
        ]
    } else {
        let geometry = if aspect == Aspect::Origin {
            format!("scale={w}:{h}:flags=bicubic")
        } else if aspect == Aspect::Square {
            format!(
                "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2"
            )
        } else {
            format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}")
        };
        vec![format!(
            "[{label_in}]{geometry},setsar=1{transition_filters}[{label_out}]"
        )]
    }
}

fn primary_trim_chain(seg: &Seg) -> String {
    let pts = if (seg.speed - 1.0).abs() > 1e-9 {
        format!("(PTS-STARTPTS)/{}", fmt_num(seg.speed))
    } else {
        "PTS-STARTPTS".to_owned()
    };
    format!(
        "trim=start={}:end={},setpts={},fps=30",
        fmt_num(seg.source_start),
        fmt_num(seg.source_end),
        pts
    )
}

fn transition_filters_for(
    seg: &Seg,
    index: usize,
    count: usize,
    transition: TransitionKind,
    td: f64,
) -> String {
    if transition == TransitionKind::None || count < 2 || td <= 0.0 {
        return String::new();
    }
    let td = td.min(seg.output_duration * 0.45);
    if td <= 0.0 {
        return String::new();
    }
    let color = match transition {
        TransitionKind::FlashWhite => ":color=white",
        _ => "",
    };
    let mut out = String::new();
    if index > 0 {
        out.push_str(&format!(
            ",fade=t=in:st=0:d={}{color}",
            fmt_num(td)
        ));
    }
    if index + 1 < count {
        let start = (seg.output_duration - td).max(0.0);
        out.push_str(&format!(
            ",fade=t=out:st={}:d={}{color}",
            fmt_num(start),
            fmt_num(td)
        ));
    }
    out
}

fn build_video_graph(
    project: &ProjectV2,
    scope: TickRange,
    inputs: &[InputInfo],
    input_map: &HashMap<String, usize>,
    canvas: Canvas,
    has_subtitles: bool,
) -> Result<(Vec<String>, String, bool)> {
    let filters = &mut Vec::<String>::new();
    let primary = project
        .primary_video_track()
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;
    let primary_segs = collect_segments(primary, scope, input_map, inputs);
    if primary_segs.is_empty() {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前导出范围内没有视频片段",
        ));
    }
    let settings = &project.settings;
    let td = finite_sec(to_secs(settings.transition_duration_tick));
    for (i, seg) in primary_segs.iter().enumerate() {
        let tf = transition_filters_for(
            seg,
            i,
            primary_segs.len(),
            settings.transition,
            td,
        );
        let raw_label = format!("p{i}_src");
        filters.push(format!(
            "[{}:v:0]{}[{raw_label}]",
            seg.input,
            primary_trim_chain(seg)
        ));
        let out_label = format!("p{i}");
        filters.extend(primary_video_transform(
            &raw_label,
            &out_label,
            &format!("p{i}"),
            canvas,
            settings.aspect,
            settings.blurred_background,
            &tf,
        ));
    }
    let concat_inputs: String = (0..primary_segs.len())
        .map(|i| format!("[p{i}]"))
        .collect();
    filters.push(format!(
        "{concat_inputs}concat=n={}:v=1:a=0[vcat]",
        primary_segs.len()
    ));
    let mut current = "vcat".to_owned();

    // B-roll / 画中画：按辅助视频轨从下层到上层逐层叠加。
    let mut overlay_index = 0usize;
    for track in project.overlay_video_tracks() {
        let segs = collect_segments(track, scope, input_map, inputs);
        for seg in segs {
            let start = seg.timeline_start;
            let end = start + seg.output_duration;
            let pts = if (seg.speed - 1.0).abs() > 1e-9 {
                format!(
                    "(PTS-STARTPTS)/{}+{}/TB",
                    fmt_num(seg.speed),
                    fmt_num(start)
                )
            } else if start > 0.0 {
                format!("PTS-STARTPTS+{}/TB", fmt_num(start))
            } else {
                "PTS-STARTPTS".to_owned()
            };
            let base = format!(
                "[{}:v:0]trim=start={}:end={},setpts={},fps=30",
                seg.input,
                fmt_num(seg.source_start),
                fmt_num(seg.source_end),
                pts
            );
            let ov_label = format!("ov{overlay_index}");
            if let Some(overlay) = &seg.overlay {
                let tw = even_dim(canvas.width as f64 * overlay.width.clamp(0.02, 1.0));
                let th = even_dim(canvas.height as f64 * overlay.height.clamp(0.02, 1.0));
                let geometry = match overlay.fit {
                    OverlayFit::Cover => format!(
                        "scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th}"
                    ),
                    OverlayFit::Contain => format!(
                        "scale={tw}:{th}:force_original_aspect_ratio=decrease,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:color=black"
                    ),
                };
                let alpha = if overlay.opacity < 0.999 {
                    format!(",format=rgba,colorchannelmixer=aa={}", fmt_num(overlay.opacity.clamp(0.0, 1.0)))
                } else {
                    String::new()
                };
                filters.push(format!(
                    "{base},{geometry},setsar=1{alpha}[{ov_label}]"
                ));
                let x = (canvas.width as f64 * overlay.x).round() as i64;
                let y = (canvas.height as f64 * overlay.y).round() as i64;
                let next = format!("vov{overlay_index}");
                filters.push(format!(
                    "[{current}][{ov_label}]overlay=x={x}:y={y}:enable='gte(t,{})*lt(t,{})'[{next}]",
                    fmt_num(start),
                    fmt_num(end)
                ));
                current = next;
            } else {
                filters.push(format!(
                    "{base},scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[{ov_label}]",
                    canvas.width, canvas.height, canvas.width, canvas.height
                ));
                let next = format!("vov{overlay_index}");
                filters.push(format!(
                    "[{current}][{ov_label}]overlay=x=0:y=0:enable='gte(t,{})*lt(t,{})'[{next}]",
                    fmt_num(start),
                    fmt_num(end)
                ));
                current = next;
            }
            overlay_index += 1;
        }
    }

    // 全片淡入淡出 + ASS 字幕。
    let mut post: Vec<String> = Vec::new();
    let output_duration = to_secs(scope.duration()).max(0.0);
    let fade_in = to_secs(settings.fade_in_tick).clamp(0.0, output_duration);
    let fade_out = to_secs(settings.fade_out_tick).clamp(0.0, output_duration);
    if fade_in > 0.0 {
        post.push(format!("fade=t=in:st=0:d={}", fmt_num(fade_in)));
    }
    if fade_out > 0.0 {
        let st = (output_duration - fade_out).max(0.0);
        post.push(format!("fade=t=out:st={}:d={}", fmt_num(st), fmt_num(fade_out)));
    }
    if has_subtitles {
        post.push("subtitles=track.ass:charenc=UTF-8".to_owned());
    }
    let post_chain = if post.is_empty() {
        "null".to_owned()
    } else {
        post.join(",")
    };
    filters.push(format!("[{current}]{post_chain}[vout]"));
    Ok((filters.clone(), "vout".to_owned(), overlay_index > 0))
}

fn build_audio_graph(
    project: &ProjectV2,
    scope: TickRange,
    inputs: &[InputInfo],
    input_map: &HashMap<String, usize>,
    output_duration: f64,
) -> Result<Option<Vec<String>>> {
    let filters = &mut Vec::<String>::new();
    let settings = &project.settings;
    let primary = project.primary_audio_track();
    let primary_segs = primary
        .map(|track| collect_segments(track, scope, input_map, inputs))
        .unwrap_or_default();
    let has_dialogue = !primary_segs.is_empty();
    if has_dialogue {
        for (i, seg) in primary_segs.iter().enumerate() {
            let input = &inputs[seg.input];
            if !input.media.has_audio {
                return Err(AppError::new(
                    ErrorCode::UnsupportedMedia,
                    format!("素材 {} 没有音频轨道", input.source_id),
                ));
            }
            let chain = format!(
                "[{}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS{}[da{i}]",
                seg.input,
                fmt_num(seg.source_start),
                fmt_num(seg.source_end),
                audio_filters(seg.speed, seg.volume, &[])
            );
            filters.push(chain);
        }
        let labels: String = (0..primary_segs.len()).map(|i| format!("[da{i}]")).collect();
        if primary_segs.len() == 1 {
            filters.push(format!("{labels}anull[da_raw]"));
        } else {
            filters.push(format!(
                "{labels}concat=n={}:v=0:a=1[da_raw]",
                primary_segs.len()
            ));
        }
        let mut post: Vec<String> = Vec::new();
        let fade_in = to_secs(settings.fade_in_tick).clamp(0.0, output_duration);
        let fade_out = to_secs(settings.fade_out_tick).clamp(0.0, output_duration);
        if fade_in > 0.0 {
            post.push(format!("afade=t=in:st=0:d={}", fmt_num(fade_in)));
        }
        if fade_out > 0.0 {
            let st = (output_duration - fade_out).max(0.0);
            post.push(format!(
                "afade=t=out:st={}:d={}",
                fmt_num(st),
                fmt_num(fade_out)
            ));
        }
        if settings.voice_denoise {
            post.push("afftdn=nf=-25".to_owned());
        }
        let post_chain = if post.is_empty() {
            "anull".to_owned()
        } else {
            post.join(",")
        };
        filters.push(format!("[da_raw]{post_chain}[adlg]"));
    }

    // 音乐 / 音效轨：每个片段独立裁剪、变速、音量、淡入淡出并延迟到时间线位置。
    let mut aux_labels: Vec<String> = Vec::new();
    let mut aux_count = 0usize;
    for track in project.aux_audio_tracks() {
        for seg in collect_segments(track, scope, input_map, inputs) {
            let input = &inputs[seg.input];
            if !input.media.has_audio {
                return Err(AppError::new(
                    ErrorCode::UnsupportedMedia,
                    format!("音频轨素材 {} 没有音频数据", input.source_id),
                ));
            }
            let mut extra: Vec<String> = Vec::new();
            let fade_in = seg.fade_in.min(seg.output_duration);
            let fade_out = seg.fade_out.min(seg.output_duration);
            if fade_in > 0.0 {
                extra.push(format!("afade=t=in:st=0:d={}", fmt_num(fade_in)));
            }
            if fade_out > 0.0 {
                let st = (seg.output_duration - fade_out).max(0.0);
                extra.push(format!("afade=t=out:st={}:d={}", fmt_num(st), fmt_num(fade_out)));
            }
            let delay_ms = (seg.timeline_start.max(0.0) * 1000.0).round() as u64;
            if delay_ms > 0 {
                extra.push(format!("adelay={delay_ms}:all=1"));
            }
            let label = format!("aux{aux_count}");
            filters.push(format!(
                "[{}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS{}[{label}]",
                seg.input,
                fmt_num(seg.source_start),
                fmt_num(seg.source_end),
                audio_filters(seg.speed, seg.volume, &extra)
            ));
            aux_labels.push(format!("[{label}]"));
            aux_count += 1;
        }
    }
    if aux_count > 0 {
        if aux_count == 1 {
            filters.push(format!(
                "{}apad=whole_dur={},atrim=0:{}[auxmix]",
                aux_labels[0],
                fmt_num(output_duration),
                fmt_num(output_duration)
            ));
        } else {
            filters.push(format!(
                "{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0[auxraw]",
                aux_labels.concat(),
                aux_count
            ));
            filters.push(format!(
                "[auxraw]apad=whole_dur={},atrim=0:{}[auxmix]",
                fmt_num(output_duration),
                fmt_num(output_duration)
            ));
        }
    }

    let mixed_label = match (has_dialogue, aux_count > 0) {
        (false, false) => return Ok(None),
        (true, false) => {
            filters.push("[adlg]anull[mixraw]".to_owned());
            "mixraw"
        }
        (false, true) => {
            filters.push("[auxmix]anull[mixraw]".to_owned());
            "mixraw"
        }
        (true, true) => {
            if settings.duck_music {
                filters.push("[adlg]asplit=2[adlg_main][adlg_sc]".to_owned());
                filters.push(
                    "[auxmix][adlg_sc]sidechaincompress=threshold=0.05:ratio=8:attack=20:release=300[aux_duck]"
                        .to_owned(),
                );
                filters.push(
                    "[adlg_main][aux_duck]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[mixraw]"
                        .to_owned(),
                );
            } else {
                filters.push(
                    "[adlg][auxmix]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[mixraw]"
                        .to_owned(),
                );
            }
            "mixraw"
        }
    };
    let mut final_filters: Vec<String> = Vec::new();
    if settings.loudness_normalize {
        final_filters.push("loudnorm=I=-14:TP=-1.5:LRA=11".to_owned());
    }
    final_filters.push(format!("atrim=0:{}", fmt_num(output_duration)));
    final_filters.push("asetpts=PTS-STARTPTS".to_owned());
    filters.push(format!(
        "[{mixed_label}]{}[aout]",
        final_filters.join(",")
    ));
    Ok(Some(std::mem::take(filters)))
}

fn build_graph(
    ffmpeg: &Path,
    project: &ProjectV2,
    include_video: bool,
    scope: TickRange,
) -> Result<GraphBuild> {
    let output_duration = to_secs(scope.duration()).max(0.0);
    if !output_duration.is_finite() || output_duration <= 0.0 {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前导出范围内没有可导出的内容",
        ));
    }
    let (inputs, input_map) = collect_inputs(ffmpeg, project, scope)?;

    let mut cues = Vec::new();
    if include_video {
        let mut ordered: Vec<(Ticks, usize, &clipscribe_domain::project::Caption)> = project
            .captions
            .iter()
            .enumerate()
            .map(|(i, c)| (c.start_tick, i, c))
            .collect();
        ordered.sort_by_key(|(start, i, _)| (*start, *i));
        for (_, _, caption) in ordered {
            let start = caption.start_tick.max(scope.start_tick);
            let end = caption.end_tick.min(scope.end_tick);
            if end <= start {
                continue;
            }
            cues.push(crate::ass::AssCue {
                index: cues.len() + 1,
                start: to_secs(start - scope.start_tick).max(0.0),
                end: to_secs(end - scope.start_tick).max(0.0),
                text: caption.text.clone(),
            });
        }
    }

    let mut canvas: Option<Canvas> = None;
    let mut video_filters = Vec::new();
    let has_video = include_video && !inputs.is_empty();
    if include_video {
        let primary = project
            .primary_video_track()
            .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;
        let primary_segs = collect_segments(primary, scope, &input_map, &inputs);
        if primary_segs.is_empty() {
            return Err(AppError::new(
                ErrorCode::EmptySequence,
                "当前导出范围内没有视频片段",
            ));
        }
        let first = &inputs[primary_segs[0].input];
        if first.media.video_codec.is_empty() || first.media.width == 0 || first.media.height == 0 {
            return Err(AppError::new(
                ErrorCode::UnsupportedMedia,
                "主视频素材没有可用画面，无法导出 MP4",
            ));
        }
        let c = canvas_for(project.settings.aspect, first.media.width, first.media.height);
        if c.width == 0 || c.height == 0 || c.width % 2 != 0 || c.height % 2 != 0 {
            return Err(AppError::invalid(format!(
                "输出画布尺寸无效：{}x{}",
                c.width, c.height
            )));
        }
        canvas = Some(c);
        let (vf, _, _) =
            build_video_graph(project, scope, &inputs, &input_map, c, !cues.is_empty())?;
        video_filters = vf;
    }

    let audio_filters = build_audio_graph(project, scope, &inputs, &input_map, output_duration)?;
    let has_audio = audio_filters.is_some();
    let mut filters = video_filters;
    if let Some(af) = audio_filters {
        filters.extend(af);
    }
    Ok(GraphBuild {
        inputs,
        filter: filters.join(";"),
        output_duration,
        canvas,
        has_video,
        has_audio,
        has_subtitles: include_video && !cues.is_empty(),
        cues,
    })
}

fn add_graph_input(cmd: &mut Command, input: &InputInfo, output_duration: f64) {
    if input.is_image {
        let dur = (output_duration + 2.0).max(1.0);
        cmd.args([
            "-loop",
            "1",
            "-framerate",
            "30",
            "-t",
            &fmt_num(dur),
            "-protocol_whitelist",
            "file",
            "-i",
        ])
        .arg(&input.path);
    } else {
        n::add_input(cmd, &input.path);
    }
}

/// 多轨扩展渲染入口：支持多素材、B-roll/画中画、音乐、转场、降噪与 -14 LUFS 响度归一化。
pub fn render_project_multitrack(
    ffmpeg: &Path,
    project: &ProjectV2,
    target: &Path,
    format: ExportFormat,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(u8),
) -> Result<RenderOutcome> {
    let include_video = format == ExportFormat::Mp4;
    let scope = export_range_tick(project);
    let build = build_graph(ffmpeg, project, include_video, scope)?;
    if target.as_os_str().is_empty() {
        return Err(AppError::invalid("输出路径为空"));
    }
    for input in &build.inputs {
        if input.path.exists() {
            if let (Ok(a), Ok(b)) = (
                std::fs::canonicalize(&input.path),
                std::fs::canonicalize(parent_or_dot(target)),
            ) {
                if b.join(target.file_name().unwrap_or_default()) == a {
                    return Err(AppError::invalid("导出位置不能与原片相同"));
                }
            }
        }
    }
    if include_video {
        if !build.has_video || build.canvas.is_none() {
            return Err(AppError::new(
                ErrorCode::EmptySequence,
                "当前导出范围内没有视频片段",
            ));
        }
    } else if !build.has_audio {
        return Err(AppError::new(
            ErrorCode::EmptySequence,
            "当前导出范围内没有可导出的音频",
        ));
    }
    let include_audio = build.has_audio;
    let parent = parent_or_dot(target);
    std::fs::create_dir_all(parent)?;

    let preset = quality_preset(project.settings.quality);
    let work = tempfile::tempdir().map_err(|e| {
        AppError::new(ErrorCode::Io, format!("创建渲染临时目录失败：{e}"))
    })?;
    if build.has_subtitles {
        let canvas = build.canvas.unwrap_or(Canvas {
            width: 1920,
            height: 1080,
        });
        let ass = to_ass(&build.cues, &project.caption_style, canvas.width, canvas.height);
        let ass_path = work.path().join("track.ass");
        std::fs::write(&ass_path, ass).map_err(|e| {
            AppError::new(ErrorCode::Io, format!("写入字幕临时文件失败：{e}"))
        })?;
    }

    let mut command = n::ffmpeg(ffmpeg);
    command.current_dir(work.path());
    command.args(["-loglevel", "error", "-progress", "pipe:1"]);
    for input in &build.inputs {
        add_graph_input(&mut command, input, build.output_duration);
    }
    command.arg("-filter_complex").arg(&build.filter);
    if include_video {
        command.args(["-map", "[vout]"]);
        if include_audio {
            command.args([
                "-map",
                "[aout]",
                "-c:a",
                "aac",
                "-b:a",
                preset.abr,
            ]);
        } else {
            command.arg("-an");
        }
        command.args([
            "-c:v",
            "libx264",
            "-preset",
            preset.preset,
            "-crf",
            &preset.crf.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ]);
    } else {
        command.args(["-map", "[aout]", "-vn", "-sn", "-dn"]);
        match format {
            ExportFormat::Mp3 => {
                command.args(["-c:a", "libmp3lame", "-b:a", preset.abr]);
            }
            ExportFormat::M4a => {
                command.args([
                    "-c:a",
                    "aac",
                    "-b:a",
                    preset.abr,
                    "-movflags",
                    "+faststart",
                ]);
            }
            ExportFormat::Wav => {
                command.args(["-c:a", "pcm_s16le"]);
            }
            ExportFormat::Mp4 => unreachable!(),
        }
    }

    let temp = tempfile::Builder::new()
        .prefix(".clipscribe-render-")
        .suffix(&format!(".{}", format.as_str()))
        .tempfile_in(parent)
        .map_err(|e| AppError::new(ErrorCode::Io, format!("创建输出临时文件失败：{e}")))?;
    // 用明确的输出时长兜底：画中画图片输入会循环到 scope 之外，而音频混合链的
    // 中间时长可能比 scope 长，最终以 `-t` 精确截断，避免容器时长被最长流撑大。
    command
        .arg("-t")
        .arg(fmt_num(build.output_duration))
        .arg("-y")
        .arg(temp.path());

    on_progress(0);
    run_ffmpeg(
        &mut command,
        build.output_duration,
        cancel,
        RENDER_TIMEOUT,
        on_progress,
    )?;

    let bytes = temp
        .as_file()
        .metadata()
        .map_err(|e| AppError::new(ErrorCode::Io, format!("读取输出信息失败：{e}")))?
        .len();
    if bytes == 0 {
        return Err(AppError::new(
            ErrorCode::RenderVerify,
            "FFmpeg 输出为空，目标文件未被修改",
        ));
    }
    verify_output_expect(
        ffmpeg,
        temp.path(),
        build.output_duration,
        if include_video { build.canvas } else { None },
        format,
        include_video,
        include_audio,
        0.25,
    )?;
    temp.as_file().sync_all()?;
    temp.persist(target).map_err(|e| {
        AppError::new(
            ErrorCode::Io,
            format!("输出文件落盘失败：{}", e.error),
        )
    })?;
    on_progress(100);

    let canvas = build.canvas.unwrap_or(Canvas {
        width: 0,
        height: 0,
    });
    Ok(RenderOutcome {
        path: target.to_string_lossy().into_owned(),
        bytes,
        duration_seconds: build.output_duration,
        width: if include_video { canvas.width } else { 0 },
        height: if include_video { canvas.height } else { 0 },
        format: format.as_str().to_owned(),
        has_audio: include_audio,
    })
}

fn parent_or_dot(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{ClipId, ProjectId, SourceId, TrackId};
    use clipscribe_domain::project::{
        Clip, ProjectSettings, Source, SourceFingerprint, SourceMedia, Track,
    };
    use clipscribe_domain::time::from_secs_f64;

    fn sec(v: f64) -> Ticks {
        from_secs_f64(v).unwrap()
    }

    fn sample_project() -> ProjectV2 {
        let mut p = ProjectV2::empty(ProjectId::new("prj_multi"), "多轨测试", "now");
        p.sources.push(Source {
            id: SourceId::new("src_main"),
            path: "D:/media/main.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(10.0))),
            legacy_detail: None,
        });
        p.sources.push(Source {
            id: SourceId::new("src_broll"),
            path: "D:/media/broll.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(8.0))),
            legacy_detail: None,
        });
        p.sources.push(Source {
            id: SourceId::new("src_music"),
            path: "D:/media/music.mp3".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(12.0))),
            legacy_detail: None,
        });
        let mk = |id: &str,
                  src: &str,
                  a: Ticks,
                  b: Ticks,
                  start: Ticks,
                  group: Option<&str>| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new(src),
            source_in_tick: a,
            source_out_tick: b,
            timeline_start_tick: start,
            speed: 1.0,
            volume: 1.0,
            link_group: group.map(str::to_owned),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        p.tracks[0].clips.push(mk("v1", "src_main", 0, sec(6.0), 0, Some("lg1")));
        p.tracks[1].clips.push(mk("a1", "src_main", 0, sec(6.0), 0, Some("lg1")));
        p.tracks.push(Track {
            id: TrackId::new("v2"),
            kind: TrackKind::Video,
            name: "画中画".into(),
            clips: vec![Clip {
                overlay: Some(ClipOverlay {
                    x: 0.6,
                    y: 0.05,
                    width: 0.35,
                    height: 0.3,
                    opacity: 0.9,
                    fit: OverlayFit::Cover,
                }),
                ..mk("b1", "src_broll", sec(1.0), sec(3.0), sec(1.0), None)
            }],
        });
        p.tracks.push(Track {
            id: TrackId::new("a2"),
            kind: TrackKind::Audio,
            name: "音乐".into(),
            clips: vec![Clip {
                volume: 0.25,
                audio_fade_in_tick: sec(0.5),
                audio_fade_out_tick: sec(0.5),
                ..mk("m1", "src_music", 0, sec(10.0), 0, None)
            }],
        });
        p.settings = ProjectSettings {
            aspect: Aspect::Vertical,
            blurred_background: true,
            transition: TransitionKind::DipToBlack,
            transition_duration_tick: sec(0.2),
            duck_music: true,
            loudness_normalize: true,
            voice_denoise: true,
            ..ProjectSettings::default()
        };
        p
    }

    #[test]
    fn detects_extended_projects_and_leaves_simple_ones_on_legacy_path() {
        assert!(requires_multitrack(&sample_project()));
        let mut simple = ProjectV2::empty(ProjectId::new("prj_s"), "简单", "now");
        simple.sources.push(Source {
            id: SourceId::new("src_1"),
            path: "D:/media/a.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(4.0))),
            legacy_detail: None,
        });
        simple.tracks[0].clips.push(Clip {
            id: ClipId::new("c1"),
            source_id: SourceId::new("src_1"),
            source_in_tick: 0,
            source_out_tick: sec(4.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: None,
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        });
        assert!(!requires_multitrack(&simple));
    }

    #[test]
    fn graph_contains_multitrack_filters() {
        let project = sample_project();
        let inputs = vec![
            InputInfo {
                source_id: "src_main".into(),
                path: PathBuf::from("D:/media/main.mp4"),
                is_image: false,
                media: n::MediaInfo {
                    duration: 10.0,
                    width: 1280,
                    height: 720,
                    fps: 30.0,
                    has_audio: true,
                    video_codec: "h264".into(),
                    audio_codec: "aac".into(),
                    ..Default::default()
                },
            },
            InputInfo {
                source_id: "src_broll".into(),
                path: PathBuf::from("D:/media/broll.mp4"),
                is_image: false,
                media: n::MediaInfo {
                    duration: 8.0,
                    width: 1280,
                    height: 720,
                    fps: 30.0,
                    has_audio: false,
                    video_codec: "h264".into(),
                    ..Default::default()
                },
            },
            InputInfo {
                source_id: "src_music".into(),
                path: PathBuf::from("D:/media/music.mp3"),
                is_image: false,
                media: n::MediaInfo {
                    duration: 12.0,
                    has_audio: true,
                    audio_codec: "mp3".into(),
                    ..Default::default()
                },
            },
        ];
        let input_map: HashMap<String, usize> = inputs
            .iter()
            .enumerate()
            .map(|(i, x)| (x.source_id.clone(), i))
            .collect();
        let scope = export_range_tick(&project);
        let canvas = Canvas {
            width: 1080,
            height: 1920,
        };
        let (vf, _, has_overlay) =
            build_video_graph(&project, scope, &inputs, &input_map, canvas, true).unwrap();
        let graph = vf.join(";");
        assert!(has_overlay);
        assert!(graph.contains("concat=n=1:v=1:a=0[vcat]"));
        assert!(graph.contains("overlay=x=648:y=96:enable='gte(t,1)*lt(t,3)'"));
        assert!(graph.contains("subtitles=track.ass:charenc=UTF-8[vout]"));
        assert!(graph.contains("scale=1080:1920:force_original_aspect_ratio=decrease"));
        let af = build_audio_graph(&project, scope, &inputs, &input_map, 6.0)
            .unwrap()
            .unwrap()
            .join(";");
        assert!(af.contains("afade=t=in:st=0:d=0.5"));
        assert!(af.contains("afftdn=nf=-25"));
        assert!(af.contains("sidechaincompress=threshold=0.05:ratio=8"));
        assert!(af.contains("loudnorm=I=-14:TP=-1.5:LRA=11"));
        assert!(af.contains("volume=0.25"));
        assert!(!af.contains("adelay=0"));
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
                std::process::Command::new(p)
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

    fn run_ffmpeg_gen(ff: &Path, args: &[&str]) {
        let status = Command::new(ff)
            .args(["-v", "error", "-y"])
            .args(args)
            .status()
            .expect("spawn ffmpeg");
        assert!(status.success(), "ffmpeg generate failed: {args:?}");
    }

    #[test]
    fn actual_multitrack_render_with_broll_pip_image_music_and_mastering() {
        let Some(ff) = bundled_ffmpeg() else {
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main.mp4");
        let broll = tmp.path().join("broll.mp4");
        let image = tmp.path().join("still.png");
        let music = tmp.path().join("music.m4a");
        run_ffmpeg_gen(
            &ff,
            &[
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=320x180:rate=30:duration=4",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=4",
                "-shortest",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                main.to_str().unwrap(),
            ],
        );
        run_ffmpeg_gen(
            &ff,
            &[
                "-f",
                "lavfi",
                "-i",
                "smptebars=size=320x180:rate=30:duration=3",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                broll.to_str().unwrap(),
            ],
        );
        run_ffmpeg_gen(
            &ff,
            &[
                "-f",
                "lavfi",
                "-i",
                "color=c=orange:size=320x180:duration=1",
                "-frames:v",
                "1",
                image.to_str().unwrap(),
            ],
        );
        run_ffmpeg_gen(
            &ff,
            &[
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=220:duration=6",
                "-c:a",
                "aac",
                music.to_str().unwrap(),
            ],
        );

        let mut p = ProjectV2::empty(ProjectId::new("prj_multi_render"), "多轨成片", "now");
        for (id, path, dur) in [
            ("src_main", &main, 4.0),
            ("src_broll", &broll, 3.0),
            ("src_img", &image, 3600.0),
            ("src_music", &music, 6.0),
        ] {
            p.sources.push(Source {
                id: SourceId::new(id),
                path: path.to_string_lossy().into_owned(),
                fingerprint: SourceFingerprint::default(),
                media: Some(SourceMedia::duration_only(sec(dur))),
                legacy_detail: None,
            });
        }
        let mk = |id: &str,
                  src: &str,
                  a: Ticks,
                  b: Ticks,
                  start: Ticks,
                  group: Option<&str>| Clip {
            id: ClipId::new(id),
            source_id: SourceId::new(src),
            source_in_tick: a,
            source_out_tick: b,
            timeline_start_tick: start,
            speed: 1.0,
            volume: 1.0,
            link_group: group.map(str::to_owned),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        p.tracks[0].clips = vec![
            mk("v1", "src_main", 0, sec(2.0), 0, Some("g1")),
            mk("v2", "src_main", sec(2.0), sec(4.0), sec(2.0), Some("g2")),
        ];
        p.tracks[1].clips = vec![
            mk("a1", "src_main", 0, sec(2.0), 0, Some("g1")),
            mk("a2", "src_main", sec(2.0), sec(4.0), sec(2.0), Some("g2")),
        ];
        p.tracks.push(Track {
            id: TrackId::new("v2"),
            kind: TrackKind::Video,
            name: "画中画".into(),
            clips: vec![
                Clip {
                    overlay: Some(ClipOverlay {
                        x: 0.62,
                        y: 0.06,
                        width: 0.32,
                        height: 0.28,
                        opacity: 0.9,
                        fit: OverlayFit::Cover,
                    }),
                    ..mk("b1", "src_broll", 0, sec(2.0), sec(1.0), None)
                },
                Clip {
                    overlay: None,
                    ..mk("img1", "src_img", 0, sec(1.0), sec(2.3), None)
                },
            ],
        });
        p.tracks.push(Track {
            id: TrackId::new("a2"),
            kind: TrackKind::Audio,
            name: "音乐".into(),
            clips: vec![Clip {
                volume: 0.25,
                audio_fade_in_tick: sec(0.4),
                audio_fade_out_tick: sec(0.4),
                ..mk("m1", "src_music", 0, sec(6.0), 0, None)
            }],
        });
        p.settings = ProjectSettings {
            aspect: Aspect::Vertical,
            blurred_background: true,
            transition: TransitionKind::DipToBlack,
            transition_duration_tick: sec(0.2),
            duck_music: true,
            loudness_normalize: true,
            voice_denoise: true,
            ..ProjectSettings::default()
        };
        // 字幕用 ASCII，避免测试环境字体缺字导致意外；验证 ASS 字幕链确实参与渲染。
        p.captions.push(clipscribe_domain::project::Caption {
            id: clipscribe_domain::ids::CaptionId::new("cap1"),
            start_tick: sec(0.3),
            end_tick: sec(1.5),
            text: "ClipScribe multitrack".into(),
            source: clipscribe_domain::project::CaptionSource::Manual,
            sentence_id: None,
        });

        let out_mp4 = tmp.path().join("out.mp4");
        let cancel = AtomicBool::new(false);
        let mut last = 0u8;
        let outcome = render_project_multitrack(
            &ff,
            &p,
            &out_mp4,
            ExportFormat::Mp4,
            &cancel,
            &mut |pct| last = pct,
        )
        .unwrap_or_else(|e| panic!("multitrack mp4 failed: {} {:?}", e.message, e.details));
        assert_eq!(outcome.width, 1080);
        assert_eq!(outcome.height, 1920);
        assert!(outcome.has_audio);
        assert_eq!(last, 100);
        assert!(out_mp4.is_file());
        let info = n::probe(&ff, &out_mp4).unwrap();
        assert!((info.duration - 4.0).abs() < 0.3, "duration {}", info.duration);
        assert_eq!((info.width, info.height), (1080, 1920));
        assert!(info.has_audio);

        let out_m4a = tmp.path().join("out.m4a");
        let cancel = AtomicBool::new(false);
        let audio_outcome = render_project_multitrack(
            &ff,
            &p,
            &out_m4a,
            ExportFormat::M4a,
            &cancel,
            &mut |_| {},
        )
        .unwrap_or_else(|e| panic!("multitrack m4a failed: {} {:?}", e.message, e.details));
        assert!(audio_outcome.has_audio);
        let audio_info = n::probe(&ff, &out_m4a).unwrap();
        assert!(audio_info.has_audio);
        assert!(audio_info.video_codec.is_empty());
    }
}