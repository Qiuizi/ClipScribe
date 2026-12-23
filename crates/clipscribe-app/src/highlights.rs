//! 长视频高光切片：候选发现、自动清理停顿/口癖/重录与竖屏短语字幕成片。

use clipscribe_domain::ids::{
    CaptionId, ClipId, IdGen, PREFIX_CAPTION, PREFIX_CLIP, PREFIX_LINK_GROUP,
};
use clipscribe_domain::ops::{apply_op, EditOp, RippleMode};
use clipscribe_domain::project::{
    Aspect, Caption, Clip, HighlightInfo, ProjectV2, Transcript, TranscriptSentence,
};
use clipscribe_domain::time::{to_secs, TickRange, Ticks, TICKS_PER_SECOND};
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const MIN_DURATION_SECS: f64 = 12.0;
const MAX_DURATION_SECS: f64 = 60.0;
const PAUSE_GAP_SECS: f64 = 0.8;
const PAUSE_MARGIN_TICKS: Ticks = TICKS_PER_SECOND / 6; // 保留约 0.17s 呼吸感

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightCandidate {
    pub candidate_id: String,
    pub start_tick: Ticks,
    pub end_tick: Ticks,
    pub duration_tick: Ticks,
    pub score: f64,
    pub title: String,
    pub cover_text: String,
    pub hook: String,
    pub reasons: Vec<String>,
    pub preview_text: String,
    pub caption_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightOptions {
    #[serde(default = "default_vertical")]
    pub aspect: Aspect,
    #[serde(default = "default_true")]
    pub auto_clean: bool,
    #[serde(default = "default_true")]
    pub phrase_captions: bool,
}

fn default_vertical() -> Aspect {
    Aspect::Vertical
}
fn default_true() -> bool {
    true
}
impl Default for HighlightOptions {
    fn default() -> Self {
        Self {
            aspect: Aspect::Vertical,
            auto_clean: true,
            phrase_captions: true,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanStats {
    pub removed_pauses: u32,
    pub removed_fillers: u32,
    pub removed_retakes: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightMeta {
    pub candidate_id: String,
    pub title: String,
    pub cover_text: String,
    pub hook: String,
}

#[derive(Debug, Clone)]
struct Segment {
    start: Ticks,
    end: Ticks,
    text: String,
}

const FILLER_TOKENS: &[&str] = &[
    "你知道吗",
    "怎么说呢",
    "就是说",
    "然后呢",
    "那个那个",
    "这个这个",
    "对吧",
    "然后",
    "那个",
    "这个",
    "嗯嗯",
    "呃呃",
    "啊啊",
    "嗯",
    "呃",
    "额",
    "啊",
    "哦",
    "诶",
];

const HOOK_WORDS: &[&str] = &[
    "为什么",
    "怎么",
    "千万",
    "一定",
    "别再",
    "别小看",
    "其实",
    "真相",
    "秘密",
    "技巧",
    "方法",
    "第一",
    "最后",
    "最",
    "免费",
    "错误",
    "关键",
    "注意",
    "原来",
    "居然",
    "竟然",
    "如果",
    "只要",
    "记住",
];

fn segments_from(project: &ProjectV2) -> Vec<Segment> {
    let mut raw: Vec<Segment> = project
        .captions
        .iter()
        .filter_map(|c| {
            let text = c.text.trim().to_owned();
            (c.end_tick > c.start_tick && !text.is_empty()).then_some(Segment {
                start: c.start_tick,
                end: c.end_tick,
                text,
            })
        })
        .collect();
    if raw.is_empty() {
        if let Some(transcript) = &project.transcript {
            raw = transcript
                .sentences
                .iter()
                .filter_map(|s| {
                    let text = s.text.trim().to_owned();
                    (s.source_end_tick > s.source_start_tick && !text.is_empty()).then_some(
                        Segment {
                            start: s.source_start_tick,
                            end: s.source_end_tick,
                            text,
                        },
                    )
                })
                .collect();
        }
    }
    raw.sort_by_key(|s| (s.start, s.end));
    raw
}

fn normalize_for_match(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn is_filler_caption(text: &str) -> bool {
    let normalized = normalize_for_match(text);
    if normalized.is_empty() {
        return true;
    }
    let mut rest = normalized.clone();
    for token in FILLER_TOKENS {
        while rest.contains(token) {
            rest = rest.replace(token, "");
        }
    }
    if rest.is_empty() {
        return true;
    }
    let len = normalized.chars().count();
    len <= 10 && rest.chars().count() * 2 <= len
}

fn bigram_similarity(a: &str, b: &str) -> f64 {
    let na = normalize_for_match(a);
    let nb = normalize_for_match(b);
    let ca: Vec<char> = na.chars().collect();
    let cb: Vec<char> = nb.chars().collect();
    if ca.is_empty() || cb.is_empty() {
        return 0.0;
    }
    if ca.len() <= 2 || cb.len() <= 2 {
        return if na == nb { 1.0 } else { 0.0 };
    }
    let bigrams = |chars: &[char]| -> HashSet<(char, char)> {
        chars.windows(2).map(|w| (w[0], w[1])).collect()
    };
    let sa = bigrams(&ca);
    let sb = bigrams(&cb);
    let inter = sa.intersection(&sb).count() as f64;
    let union = sa.union(&sb).count().max(1) as f64;
    inter / union
}

fn strip_punct(text: &str) -> String {
    text.trim()
        .trim_matches(|c: char| {
            c.is_whitespace()
                || "，,。.！!？?；;：:、~～…—-·\"'“”‘’（）()【】[]".contains(c)
        })
        .to_owned()
}

fn short_text(text: &str, max_chars: usize) -> String {
    let clean = strip_punct(text).replace('\n', " ");
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= max_chars {
        clean
    } else {
        let mut out: String = chars.into_iter().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

struct WindowScore {
    score: f64,
    reasons: Vec<String>,
    title: String,
    cover_text: String,
    hook: String,
    preview_text: String,
}

fn score_window(segments: &[Segment], start: Ticks, end: Ticks) -> WindowScore {
    let duration = to_secs(end - start).max(0.1);
    let mut all_text = String::new();
    for seg in segments {
        if !all_text.is_empty() {
            all_text.push(' ');
        }
        all_text.push_str(&seg.text);
    }
    let first = segments.first().map(|s| s.text.as_str()).unwrap_or("");
    let last = segments.last().map(|s| s.text.as_str()).unwrap_or("");
    let mut reasons: Vec<String> = Vec::new();

    // 1. 时长适中：18–42 秒最理想。
    let duration_score = if (18.0..=42.0).contains(&duration) {
        34.0
    } else if duration < 18.0 {
        let ratio = ((duration - MIN_DURATION_SECS) / 6.0).clamp(0.0, 1.0);
        22.0 + 12.0 * ratio
    } else {
        let ratio = (1.0 - (duration - 42.0) / 18.0).clamp(0.0, 1.0);
        18.0 + 16.0 * ratio
    };
    if (18.0..=42.0).contains(&duration) {
        reasons.push("时长达标".to_owned());
    }

    // 2. 开头钩子。
    let mut hook_score: f64 = 0.0;
    let trimmed_first = strip_punct(first);
    if first.contains('？') || first.contains('?') || trimmed_first.starts_with("为什么")
        || trimmed_first.starts_with("怎么")
    {
        hook_score += 10.0;
        reasons.push("开场设问".to_owned());
    }
    if first.contains('！') || first.contains('!') {
        hook_score += 5.0;
    }
    if first.chars().any(|c| c.is_ascii_digit()) {
        hook_score += 6.0;
        reasons.push("数字开场".to_owned());
    }
    if HOOK_WORDS.iter().any(|w| trimmed_first.starts_with(w)) {
        hook_score += 10.0;
        reasons.push("强钩子开头".to_owned());
    }
    if trimmed_first.chars().count() >= 6 {
        hook_score += 4.0;
    }
    if !first.trim_start().starts_with(['，', ',', '。', '.']) {
        hook_score += 2.0;
    }
    hook_score = hook_score.min(26.0);

    // 3. 信息密度与口癖惩罚。
    let chars = all_text
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
        .count() as f64;
    let density = chars / duration;
    let mut density_score = 0.0;
    if (3.2..=7.5).contains(&density) {
        density_score = 14.0;
        reasons.push("信息密度高".to_owned());
    } else if density >= 1.5 {
        density_score = 8.0;
    }
    let filler_hits: f64 = FILLER_TOKENS
        .iter()
        .map(|t| all_text.matches(t).count() as f64)
        .sum();
    let filler_penalty = (filler_hits * 3.0).min(20.0);

    // 4. 情绪与数字亮点。
    let mut highlight = 0.0;
    let questions = all_text.matches('？').count() + all_text.matches('?').count();
    let exclaims = all_text.matches('！').count() + all_text.matches('!').count();
    let digits = all_text.chars().filter(|c| c.is_ascii_digit()).count();
    if questions > 0 {
        highlight += (questions as f64 * 4.0).min(8.0);
        reasons.push("连续提问".to_owned());
    }
    if exclaims > 0 {
        highlight += (exclaims as f64 * 2.0).min(5.0);
    }
    if digits > 0 {
        highlight += (digits as f64 * 0.8).min(4.0);
    }
    highlight = highlight.min(12.0);

    // 5. 收尾完整性。
    let tail = last.trim();
    let tail_score = if tail.ends_with(['。', '.', '！', '!', '？', '?']) {
        reasons.push("收尾完整".to_owned());
        4.0
    } else {
        0.0
    };

    let raw = duration_score + hook_score + density_score + highlight + tail_score - filler_penalty;
    let score = ((raw.clamp(0.0, 100.0)) * 10.0).round() / 10.0;

    // 标题优先取信息量最大的一句，封面更短更有冲击力。
    let title_source = segments
        .iter()
        .max_by_key(|s| {
            let mut v = s.text.chars().count().min(40);
            if s.text.contains('？') || s.text.contains('?') {
                v += 12;
            }
            if s.text.chars().any(|c| c.is_ascii_digit()) {
                v += 6;
            }
            if HOOK_WORDS.iter().any(|w| s.text.contains(w)) {
                v += 10;
            }
            v
        })
        .map(|s| s.text.as_str())
        .unwrap_or(first);
    let title = short_text(title_source, 20);
    let cover_text = short_text(title_source, 12);
    let hook = short_text(first, 32);
    let preview_chars: String = all_text.chars().take(90).collect();
    let preview_text = if all_text.chars().count() > 90 {
        format!("{preview_chars}…")
    } else {
        preview_chars
    };
    // 理由去重并保留高价值前 4 条。
    let mut seen = HashSet::new();
    reasons.retain(|r| seen.insert(r.clone()));
    reasons.truncate(4);

    WindowScore {
        score,
        reasons,
        title,
        cover_text,
        hook,
        preview_text,
    }
}

/// 从工程字幕/转写中找 3–5 个 12–60 秒的高光候选。
pub fn suggest_candidates(project: &ProjectV2, max_candidates: usize) -> Result<Vec<HighlightCandidate>> {
    let segments = segments_from(project);
    if segments.is_empty() {
        return Err(AppError::invalid(
            "工程还没有字幕或转写文本，无法生成高光候选",
        )
        .with_hint("先在文稿页完成本地转写，或导入 SRT 字幕后再试"));
    }
    let total_start = segments.first().map(|s| s.start).unwrap_or(0);
    let total_end = segments.iter().map(|s| s.end).max().unwrap_or(0);
    if total_end <= total_start || to_secs(total_end - total_start) < 1.0 {
        return Err(AppError::invalid("字幕时长过短，无法切出高光片段"));
    }
    let max_candidates = max_candidates.clamp(1, 5);
    let min_ticks = (MIN_DURATION_SECS * TICKS_PER_SECOND as f64) as Ticks;
    let max_ticks = (MAX_DURATION_SECS * TICKS_PER_SECOND as f64) as Ticks;
    let total_duration = total_end - total_start;

    let mut raw: Vec<(Ticks, Ticks, usize, usize)> = Vec::new();
    if total_duration < min_ticks {
        raw.push((total_start, total_end, 0, segments.len() - 1));
    } else {
        for i in 0..segments.len() {
            let start = segments[i].start;
            for j in i..segments.len() {
                let end = segments[j].end;
                let dur = end - start;
                if dur > max_ticks && j > i {
                    break;
                }
                if dur >= min_ticks && dur <= max_ticks {
                    raw.push((start, end, i, j));
                }
                // 对齐到下一个片段开头，避免窗口结束在语句中间。
                if j + 1 < segments.len() {
                    let end_at_next = segments[j + 1].start;
                    let dur2 = end_at_next - start;
                    if dur2 >= min_ticks && dur2 <= max_ticks {
                        raw.push((start, end_at_next, i, j));
                    }
                }
            }
        }
        if raw.is_empty() {
            // 极端情况（字幕间隙极大或边界零碎）：退化为整段。
            raw.push((total_start, total_end.min(total_start + max_ticks), 0, segments.len() - 1));
        }
    }
    // 去掉首尾完全相同 / 重复窗口。
    let mut keyed: HashMap<(Ticks, Ticks), usize> = HashMap::new();
    for (idx, (s, e, _, _)) in raw.iter().enumerate() {
        keyed.insert((*s, *e), idx);
    }

    let mut scored: Vec<HighlightCandidate> = Vec::new();
    for (s, e, i, j) in raw {
        let slice = if j >= i && j < segments.len() {
            &segments[i..=j]
        } else {
            &segments[..]
        };
        let w = score_window(slice, s, e);
        let candidate_id = format!("hlc_{s}_{e}");
        scored.push(HighlightCandidate {
            candidate_id,
            start_tick: s,
            end_tick: e,
            duration_tick: e - s,
            score: w.score,
            title: if w.title.is_empty() { "高光片段".to_owned() } else { w.title },
            cover_text: if w.cover_text.is_empty() {
                "高光片段".to_owned()
            } else {
                w.cover_text
            },
            hook: w.hook,
            reasons: w.reasons,
            preview_text: w.preview_text,
            caption_count: j.saturating_sub(i) + 1,
        });
    }
    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.start_tick.cmp(&b.start_tick))
    });
    // 去重并尽量避免候选之间高度重叠。
    let mut selected: Vec<HighlightCandidate> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    for cand in scored {
        if selected.len() >= max_candidates {
            break;
        }
        if !seen_ids.insert(cand.candidate_id.clone()) {
            continue;
        }
        let overlap_conflict = selected.iter().any(|old| {
            let overlap_start = old.start_tick.max(cand.start_tick);
            let overlap_end = old.end_tick.min(cand.end_tick);
            let overlap = (overlap_end - overlap_start).max(0);
            let shorter = old.duration_tick.min(cand.duration_tick).max(1);
            overlap as f64 / shorter as f64 > 0.55
        });
        if overlap_conflict {
            continue;
        }
        selected.push(cand);
    }
    // 热门片段重叠严重时（例如长篇朗读），允许用低重叠重叠阈值再补足到至少 3 个。
    if selected.len() < 3 {
        let mut fallback = segments.clone();
        let mut seen: HashSet<(Ticks, Ticks)> = selected
            .iter()
            .map(|c| (c.start_tick, c.end_tick))
            .collect();
        let mut cursor = total_start;
        while selected.len() < 3 && cursor < total_end {
            let end = (cursor + 24 * TICKS_PER_SECOND).min(total_end);
            if end - cursor >= min_ticks.min(total_duration).max(1)
                && seen.insert((cursor, end))
            {
                let slice: Vec<Segment> = fallback
                    .drain(..)
                    .collect::<Vec<_>>();
                // 不破坏原片段列表；用过滤方式重新取窗口。
                let in_window: Vec<Segment> = segments
                    .iter()
                    .filter(|s| s.end > cursor && s.start < end)
                    .cloned()
                    .collect();
                if !in_window.is_empty() {
                    let w = score_window(&in_window, cursor, end);
                    selected.push(HighlightCandidate {
                        candidate_id: format!("hlc_{cursor}_{end}"),
                        start_tick: cursor,
                        end_tick: end,
                        duration_tick: end - cursor,
                        score: w.score,
                        title: w.title,
                        cover_text: w.cover_text,
                        hook: w.hook,
                        reasons: w.reasons,
                        preview_text: w.preview_text,
                        caption_count: in_window.len(),
                    });
                }
                let _ = slice;
            }
            cursor += 24 * TICKS_PER_SECOND;
        }
    }
    selected.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(selected)
}

fn map_timeline_to_source(project: &ProjectV2, tick: Ticks, prefer_left: bool) -> Option<(String, Ticks)> {
    let track = project.primary_video_track()?;
    let mut chosen: Option<&Clip> = None;
    for clip in &track.clips {
        let end = clip.timeline_end_tick();
        if (tick >= clip.timeline_start_tick && tick < end)
            || (tick == end && prefer_left)
            || (tick == clip.timeline_start_tick && !prefer_left)
        {
            chosen = Some(clip);
            if tick < end || prefer_left {
                break;
            }
        }
    }
    let clip = chosen?;
    let delta = tick - clip.timeline_start_tick;
    let source_tick = clip.source_in_tick + (delta as f64 * clip.speed).round() as Ticks;
    Some((
        clip.source_id.as_str().to_owned(),
        source_tick.clamp(clip.source_in_tick, clip.source_out_tick),
    ))
}

struct CleanPlan {
    ranges: Vec<(Ticks, Ticks)>,
    pauses: u32,
    fillers: u32,
    retakes: u32,
}

fn plan_cleanup(project: &ProjectV2, start: Ticks, end: Ticks) -> CleanPlan {
    let mut caps: Vec<&Caption> = project
        .captions
        .iter()
        .filter(|c| c.end_tick > start && c.start_tick < end && !c.text.trim().is_empty())
        .collect();
    caps.sort_by_key(|c| (c.start_tick, c.end_tick));
    let mut ranges: Vec<(Ticks, Ticks)> = Vec::new();
    let mut pauses = 0u32;
    let mut fillers = 0u32;
    let mut retakes = 0u32;
    if caps.is_empty() {
        return CleanPlan {
            ranges,
            pauses,
            fillers,
            retakes,
        };
    }
    let clamp_range = |a: Ticks, b: Ticks| -> Option<(Ticks, Ticks)> {
        let a = a.max(start);
        let b = b.min(end);
        (b > a).then_some((a, b))
    };
    // 1) 句间停顿（>0.8s）与首尾过长静音。
    if caps[0].start_tick - start > (PAUSE_GAP_SECS * TICKS_PER_SECOND as f64) as Ticks {
        if let Some(r) = clamp_range(start, caps[0].start_tick - PAUSE_MARGIN_TICKS) {
            ranges.push(r);
            pauses += 1;
        }
    }
    for pair in caps.windows(2) {
        let prev = pair[0];
        let next = pair[1];
        let gap = next.start_tick - prev.end_tick;
        if gap as f64 / TICKS_PER_SECOND as f64 > PAUSE_GAP_SECS {
            if let Some(r) = clamp_range(
                prev.end_tick + PAUSE_MARGIN_TICKS,
                next.start_tick - PAUSE_MARGIN_TICKS,
            ) {
                if r.1 - r.0 > TICKS_PER_SECOND / 5 {
                    ranges.push(r);
                    pauses += 1;
                }
            }
        }
    }
    if end - caps.last().map(|c| c.end_tick).unwrap_or(end)
        > (PAUSE_GAP_SECS * TICKS_PER_SECOND as f64) as Ticks
    {
        if let Some(r) = clamp_range(
            caps.last().unwrap().end_tick + PAUSE_MARGIN_TICKS,
            end,
        ) {
            ranges.push(r);
            pauses += 1;
        }
    }
    // 2) 纯口癖/语气词句整句去掉。
    let mut removed = vec![false; caps.len()];
    for (i, cap) in caps.iter().enumerate() {
        if is_filler_caption(&cap.text) {
            if let Some(r) = clamp_range(cap.start_tick, cap.end_tick) {
                ranges.push(r);
                fillers += 1;
                removed[i] = true;
            }
        }
    }
    // 3) 重录/重复句：相邻有效句高度相似时去掉前一句。
    for i in 0..caps.len().saturating_sub(1) {
        if removed[i] || removed[i + 1] {
            continue;
        }
        let a = normalize_for_match(&caps[i].text);
        if a.chars().count() >= 4
            && bigram_similarity(&caps[i].text, &caps[i + 1].text) >= 0.7
        {
            if let Some(r) = clamp_range(caps[i].start_tick, caps[i].end_tick) {
                ranges.push(r);
                retakes += 1;
                removed[i] = true;
            }
        }
    }
    // 合并相邻区间，避免 0.8s 停顿同时被算到两个片段间隙时重复。
    ranges.sort_by_key(|r| r.0);
    let mut merged: Vec<(Ticks, Ticks)> = Vec::new();
    for r in ranges {
        if let Some(last) = merged.last_mut() {
            if r.0 <= last.1 + TICKS_PER_SECOND / 20 {
                last.1 = last.1.max(r.1);
                continue;
            }
        }
        merged.push(r);
    }
    // 最多剪掉 45% 时长，防止把内容剪空。
    let budget = ((end - start) as f64 * 0.45) as Ticks;
    let mut used = 0;
    let mut kept = Vec::new();
    for r in merged {
        let len = r.1 - r.0;
        if len > 0 && used + len <= budget {
            used += len;
            kept.push(r);
        }
    }
    CleanPlan {
        ranges: kept,
        pauses,
        fillers,
        retakes,
    }
}

fn split_phrases(text: &str) -> Vec<String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= 12 {
        return vec![clean.to_owned()];
    }
    // 先按标点切，再合并/拆分到 6–12 字。
    let mut parts: Vec<String> = Vec::new();
    let mut current = String::new();
    for c in chars {
        let is_break = "，,。.！!？?；;：:、\n".contains(c);
        if is_break {
            let trimmed = strip_punct(&current);
            if !trimmed.is_empty() {
                parts.push(trimmed);
            }
            current.clear();
        } else {
            current.push(c);
        }
    }
    let trimmed = strip_punct(&current);
    if !trimmed.is_empty() {
        parts.push(trimmed);
    }
    let mut out: Vec<String> = Vec::new();
    let mut buffer = String::new();
    let flush = |buf: &mut String, out: &mut Vec<String>| {
        let t = buf.trim().to_owned();
        if !t.is_empty() {
            out.push(t);
        }
        buf.clear();
    };
    for part in parts {
        let plen = part.chars().count();
        if plen <= 12 && buffer.chars().count() + plen <= 12 {
            buffer.push_str(&part);
            if buffer.chars().count() >= 6 {
                flush(&mut buffer, &mut out);
            }
        } else {
            flush(&mut buffer, &mut out);
            if plen <= 12 {
                out.push(part);
            } else {
                let pc: Vec<char> = part.chars().collect();
                let mut idx = 0;
                while idx < pc.len() {
                    let remaining = pc.len() - idx;
                    let take = if remaining <= 12 { remaining } else { 8 };
                    let chunk: String = pc[idx..idx + take].iter().collect();
                    let chunk = strip_punct(&chunk);
                    if !chunk.is_empty() {
                        out.push(chunk);
                    }
                    idx += take;
                }
            }
        }
    }
    flush(&mut buffer, &mut out);
    if out.is_empty() {
        out.push(short_text(clean, 12));
    }
    out
}

/// 基于父工程构建高光子工程（不修改父工程）：裁剪到候选区间、可选自动清理与短语字幕。
pub fn build_highlight_project(
    parent: &ProjectV2,
    start: Ticks,
    end: Ticks,
    meta: HighlightMeta,
    options: &HighlightOptions,
    id_gen: &dyn IdGen,
    now: &str,
) -> Result<(ProjectV2, CleanStats)> {
    if start < 0 || end <= start {
        return Err(AppError::invalid("高光候选的时间区间无效"));
    }
    let parent_video = parent
        .primary_video_track()
        .ok_or_else(|| AppError::new(ErrorCode::TrackNotFound, "找不到主视频轨"))?;
    let parent_audio = parent.primary_audio_track();
    let title = if meta.title.trim().is_empty() {
        "高光成片".to_owned()
    } else {
        meta.title.trim().to_owned()
    };
    let project_id = clipscribe_domain::ids::ProjectId::new(id_gen.next("prj"));
    let mut child = ProjectV2::empty(project_id, title.clone(), now);
    child.sources = parent.sources.clone();
    let mut group_map: HashMap<String, String> = HashMap::new();

    let collect = |track: &clipscribe_domain::project::Track,
                       new_group: &mut HashMap<String, String>,
                       out: &mut Vec<Clip>| {
        for clip in &track.clips {
            if !clip.enabled {
                continue;
            }
            let clip_end = clip.timeline_end_tick();
            let os = clip.timeline_start_tick.max(start);
            let oe = clip_end.min(end);
            if oe <= os {
                continue;
            }
            let source_in = clip.source_in_tick
                + ((os - clip.timeline_start_tick) as f64 * clip.speed).round() as Ticks;
            let source_out = clip.source_in_tick
                + ((oe - clip.timeline_start_tick) as f64 * clip.speed).round() as Ticks;
            if source_out <= source_in {
                continue;
            }
            let link_group = clip.link_group.as_ref().map(|g| {
                new_group
                    .entry(g.clone())
                    .or_insert_with(|| id_gen.next(PREFIX_LINK_GROUP))
                    .clone()
            });
            out.push(Clip {
                id: ClipId::new(id_gen.next(PREFIX_CLIP)),
                source_id: clip.source_id.clone(),
                source_in_tick: source_in,
                source_out_tick: source_out,
                timeline_start_tick: os - start,
                speed: clip.speed,
                volume: clip.volume,
                link_group,
                enabled: true,
                audio_fade_in_tick: 0,
                audio_fade_out_tick: 0,
                overlay: None,
            });
        }
        out.sort_by_key(|c| c.timeline_start_tick);
    };
    let mut video_clips = Vec::new();
    collect(parent_video, &mut group_map, &mut video_clips);
    if video_clips.is_empty() {
        return Err(AppError::invalid("候选区间内没有可用视频片段"));
    }
    child.tracks[0].clips = video_clips;
    if let Some(audio_track) = parent_audio {
        let mut audio_clips = Vec::new();
        collect(audio_track, &mut group_map, &mut audio_clips);
        child.tracks[1].clips = audio_clips;
    }

    // 字幕：裁剪并平移到子工程时间线。
    for cap in &parent.captions {
        let s = cap.start_tick.max(start);
        let e = cap.end_tick.min(end);
        if e <= s || cap.text.trim().is_empty() {
            continue;
        }
        child.captions.push(Caption {
            id: CaptionId::new(id_gen.next(PREFIX_CAPTION)),
            start_tick: s - start,
            end_tick: e - start,
            text: cap.text.trim().to_owned(),
            source: cap.source,
            sentence_id: cap.sentence_id.clone(),
        });
    }
    // 转写：保留与候选区间相交的句子，源时间坐标保持不变。
    child.transcript = parent.transcript.as_ref().map(|transcript| Transcript {
        language: transcript.language.clone(),
        model: transcript.model.clone(),
        edited: transcript.edited,
        sentences: transcript
            .sentences
            .iter()
            .filter(|s| s.source_end_tick > start && s.source_start_tick < end)
            .cloned()
            .collect::<Vec<TranscriptSentence>>(),
    });
    child.settings = parent.settings.clone();
    child.settings.aspect = options.aspect;
    child.settings.export_in_tick = None;
    child.settings.export_out_tick = None;
    child.settings.transition = clipscribe_domain::project::TransitionKind::None;
    child.settings.transition_duration_tick = 0;
    child.settings.fade_in_tick = 0;
    child.settings.fade_out_tick = 0;
    child.settings.loudness_normalize = false;
    child.settings.voice_denoise = false;
    child.settings.duck_music = true;
    child.caption_style = parent.caption_style.clone();
    match options.aspect {
        Aspect::Vertical => {
            child.settings.blurred_background = true;
            child.caption_style.font_size = child.caption_style.font_size.max(72.0);
            child.caption_style.margin_v = 300.0;
            child.caption_style.bold = true;
        }
        Aspect::Square => {
            child.settings.blurred_background = true;
            child.caption_style.font_size = child.caption_style.font_size.max(64.0);
            child.caption_style.margin_v = 240.0;
            child.caption_style.bold = true;
        }
        Aspect::Horizontal | Aspect::Origin => {}
    }

    let mut stats = CleanStats::default();
    if options.auto_clean {
        let plan = plan_cleanup(parent, start, end);
        // 把时间线区间映射回主视频素材的源坐标区间。
        let mut source_ranges: Vec<TickRange> = Vec::new();
        let mut source_id: Option<String> = None;
        for (a, b) in &plan.ranges {
            if let (Some((sa, ta)), Some((sb, tb))) = (
                map_timeline_to_source(parent, *a, false),
                map_timeline_to_source(parent, *b, true),
            ) {
                if sa == sb && tb > ta {
                    source_ranges.push(TickRange::new(ta, tb));
                    source_id = Some(sa);
                }
            }
        }
        if !source_ranges.is_empty() {
            if let Some(sid) = source_id {
                let op = EditOp::TimelineRemoveSourceRanges {
                    source_id: clipscribe_domain::ids::SourceId::new(sid),
                    ranges: source_ranges,
                    ripple: RippleMode::ShiftFollowing,
                };
                match apply_op(&mut child, &op, id_gen) {
                    Ok(_) => {
                        stats = CleanStats {
                            removed_pauses: plan.pauses,
                            removed_fillers: plan.fillers,
                            removed_retakes: plan.retakes,
                        };
                    }
                    Err(_) => {
                        // 多素材工程或链接关系不满足按源区间删除时，保持未清理版本，不阻塞成片。
                    }
                }
            }
        }
    }

    if options.phrase_captions {
        let mut new_captions: Vec<Caption> = Vec::new();
        let mut caps = child.captions.clone();
        caps.sort_by_key(|c| (c.start_tick, c.end_tick));
        for cap in caps {
            let phrases = split_phrases(&cap.text);
            if phrases.len() <= 1 {
                new_captions.push(Caption {
                    id: CaptionId::new(id_gen.next(PREFIX_CAPTION)),
                    text: phrases.into_iter().next().unwrap_or_else(|| cap.text.clone()),
                    ..cap
                });
                continue;
            }
            let total_chars: usize = phrases.iter().map(|p| p.chars().count().max(1)).sum();
            let total_ticks = (cap.end_tick - cap.start_tick).max(1);
            let mut cursor = cap.start_tick;
            for (idx, phrase) in phrases.iter().enumerate() {
                let chars = phrase.chars().count().max(1);
                let dur = if idx + 1 == phrases.len() {
                    (cap.end_tick - cursor).max(1)
                } else {
                    ((total_ticks as f64 * chars as f64 / total_chars as f64).round() as Ticks)
                        .max(1)
                        .min((cap.end_tick - cursor).max(1))
                };
                let end_tick = (cursor + dur).min(cap.end_tick).max(cursor + 1);
                new_captions.push(Caption {
                    id: CaptionId::new(id_gen.next(PREFIX_CAPTION)),
                    start_tick: cursor,
                    end_tick,
                    text: phrase.clone(),
                    source: cap.source,
                    sentence_id: cap.sentence_id.clone(),
                });
                cursor = end_tick;
                if cursor >= cap.end_tick {
                    break;
                }
            }
        }
        child.captions = new_captions;
    }

    child.settings.highlight = Some(HighlightInfo {
        source_project_id: parent.project_id.to_string(),
        candidate_id: meta.candidate_id.clone(),
        title: title.clone(),
        cover_text: meta.cover_text.clone(),
        hook: meta.hook.clone(),
        removed_pauses: stats.removed_pauses,
        removed_fillers: stats.removed_fillers,
        removed_retakes: stats.removed_retakes,
    });
    child.name = title;
    child.updated_at = now.to_owned();
    child.revision = 0;
    clipscribe_domain::invariants::ensure_valid(&child)?;
    Ok((child, stats))
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{ProjectId, SourceId, StdIdGen};
    use clipscribe_domain::project::{
        CaptionSource, CaptionStyle, ProjectSettings, Source, SourceFingerprint, SourceMedia,
    };
    use clipscribe_domain::time::from_secs_f64;
    use serde_json::Value;

    fn sec(value: f64) -> Ticks {
        from_secs_f64(value).unwrap()
    }

    fn eval_case_project(case: &Value) -> ProjectV2 {
        let id = case["id"].as_str().unwrap();
        let duration = case["durationSeconds"].as_f64().unwrap();
        let mut p = ProjectV2::empty(
            ProjectId::new(format!("prj_{id}")),
            format!("eval {id}"),
            "2026-12-23T00:00:00Z",
        );
        p.settings = ProjectSettings::default();
        p.caption_style = CaptionStyle::default();
        let source_id = SourceId::new("src_eval");
        p.sources.push(Source {
            id: source_id.clone(),
            path: "D:/eval/source.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(duration))),
            legacy_detail: None,
        });
        let group = "g_eval".to_owned();
        for track_index in [0usize, 1usize] {
            p.tracks[track_index].clips.push(Clip {
                id: ClipId::new(format!("clp_eval_{track_index}")),
                source_id: source_id.clone(),
                source_in_tick: 0,
                source_out_tick: sec(duration),
                timeline_start_tick: 0,
                speed: 1.0,
                volume: 1.0,
                link_group: Some(group.clone()),
                enabled: true,
                audio_fade_in_tick: 0,
                audio_fade_out_tick: 0,
                overlay: None,
            });
        }
        if let Some(caps) = case.get("captions").and_then(Value::as_array) {
            for (index, cap) in caps.iter().enumerate() {
                let text = cap["text"].as_str().unwrap_or("").to_owned();
                p.captions.push(Caption {
                    id: CaptionId::new(format!("cap_eval_{index}")),
                    start_tick: sec(cap["start"].as_f64().unwrap()),
                    end_tick: sec(cap["end"].as_f64().unwrap()),
                    text,
                    source: CaptionSource::Manual,
                    sentence_id: None,
                });
            }
        }
        if case.get("source").and_then(Value::as_str) == Some("transcript") {
            let mut sentences = Vec::new();
            for (index, seg) in case["transcript"].as_array().unwrap().iter().enumerate() {
                sentences.push(TranscriptSentence {
                    id: format!("s{}", index + 1),
                    source_start_tick: sec(seg["start"].as_f64().unwrap()),
                    source_end_tick: sec(seg["end"].as_f64().unwrap()),
                    text: seg["text"].as_str().unwrap().to_owned(),
                    words: Vec::new(),
                });
            }
            p.transcript = Some(Transcript {
                language: "zh".to_owned(),
                model: None,
                edited: false,
                sentences,
            });
        }
        p
    }

    #[test]
    fn evals_highlights_30_case_set_meets_quality_bars() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../evals/highlights-30.json");
        let raw = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("读取评测集 {} 失败：{e}", path.display()));
        let data: Value = serde_json::from_str(&raw).expect("评测集 JSON 无效");
        let cases = data["cases"].as_array().expect("cases 数组缺失");
        assert_eq!(cases.len(), 30, "评测集必须固定为 30 条");

        let mut expected_candidates = 0usize;
        let mut candidate_valid = 0usize;
        let mut duration_checked = 0usize;
        let mut duration_valid = 0usize;
        let mut title_valid = 0usize;
        let mut captions_checked = 0usize;
        let mut captions_valid = 0usize;
        let mut flagged_checked = 0usize;
        let mut flagged_hit = 0usize;
        let mut parent_untouched = 0usize;
        let mut total_candidates = 0usize;
        let mut errors_ok = 0usize;

        for case in cases {
            let id = case["id"].as_str().unwrap();
            let duration_secs = case["durationSeconds"].as_f64().unwrap();
            let parent = eval_case_project(case);
            let parent_snapshot = parent.clone();
            let expect_error = case
                .get("expectError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if expect_error {
                assert!(
                    suggest_candidates(&parent, 5).is_err(),
                    "{id}: 无字幕案例应返回明确错误"
                );
                errors_ok += 1;
                continue;
            }
            expected_candidates += 1;
            let candidates = suggest_candidates(&parent, 5)
                .unwrap_or_else(|e| panic!("{id}: 生成候选失败：{e:?}"));
            if !candidates.is_empty() && candidates.len() <= 5 {
                candidate_valid += 1;
            } else {
                panic!("{id}: 候选数量异常 {}", candidates.len());
            }
            total_candidates += candidates.len();
            for cand in &candidates {
                duration_checked += 1;
                let dur = to_secs(cand.duration_tick);
                let ok = if duration_secs >= MIN_DURATION_SECS {
                    dur >= MIN_DURATION_SECS - 1e-6 && dur <= MAX_DURATION_SECS + 1e-6
                } else {
                    dur > 0.0 && dur <= duration_secs + 0.01
                };
                if ok {
                    duration_valid += 1;
                } else {
                    panic!(
                        "{id}: 候选时长 {dur:.2}s 越界（源 {duration_secs}s，{}）",
                        cand.candidate_id
                    );
                }
                if !cand.title.trim().is_empty()
                    && !cand.cover_text.trim().is_empty()
                    && !cand.hook.trim().is_empty()
                    && !cand.preview_text.trim().is_empty()
                    && cand.caption_count > 0
                    && cand.score > 0.0
                {
                    title_valid += 1;
                } else {
                    panic!("{id}: 候选缺少标题/封面/钩子/预览：{:?}", cand);
                }
            }
            // 用覆盖最完整的长候选生成成片（带标记的案例一定覆盖所有问题句）。
            let chosen = candidates
                .iter()
                .max_by_key(|c| c.duration_tick)
                .expect("at least one candidate");
            let meta = HighlightMeta {
                candidate_id: chosen.candidate_id.clone(),
                title: chosen.title.clone(),
                cover_text: chosen.cover_text.clone(),
                hook: chosen.hook.clone(),
            };
            let id_gen = StdIdGen::new();
            let (child, stats) = build_highlight_project(
                &parent,
                chosen.start_tick,
                chosen.end_tick,
                meta,
                &HighlightOptions::default(),
                &id_gen,
                "2026-12-23T00:00:01Z",
            )
            .unwrap_or_else(|e| panic!("{id}: 生成高光成片失败：{e:?}"));
            if parent == parent_snapshot {
                parent_untouched += 1;
            } else {
                panic!("{id}: 生成高光子工程时修改了父工程");
            }
            assert!(
                clipscribe_domain::invariants::validate_project(&child).is_empty(),
                "{id}: 子工程不变量校验失败"
            );
            assert!(child.settings.highlight.is_some(), "{id}: 缺少高光元信息");
            assert_eq!(child.settings.aspect, Aspect::Vertical, "{id}: 默认应为竖屏");
            assert!(child.settings.blurred_background, "{id}: 竖屏高光应开启模糊背景");
            let child_duration = clipscribe_domain::timeline::timeline_duration_tick(&child);
            captions_checked += 1;
            let mut ordered = true;
            let mut prev_end = 0;
            for cap in &child.captions {
                let len = cap.text.trim().chars().count();
                if len == 0 || len > 12 {
                    ordered = false;
                    eprintln!("{id}: 字幕长度异常 {len}: {}", cap.text);
                }
                if cap.start_tick < prev_end || cap.end_tick <= cap.start_tick || cap.end_tick > child_duration {
                    ordered = false;
                    eprintln!(
                        "{id}: 字幕时间异常 {:?} prev_end={} child_dur={}",
                        (cap.start_tick, cap.end_tick),
                        prev_end,
                        child_duration
                    );
                }
                prev_end = cap.end_tick;
            }
            if ordered {
                captions_valid += 1;
            } else {
                panic!("{id}: 字幕顺序/长度校验失败");
            }
            if let Some(flags) = case.get("flags").and_then(Value::as_array) {
                flagged_checked += 1;
                let mut hit = true;
                for flag in flags {
                    match flag.as_str().unwrap_or("") {
                        "pause" if stats.removed_pauses == 0 => hit = false,
                        "filler" if stats.removed_fillers == 0 => hit = false,
                        "retake" if stats.removed_retakes == 0 => hit = false,
                        _ => {}
                    }
                }
                if hit {
                    flagged_hit += 1;
                } else {
                    panic!("{id}: 预期清理标记 {flags:?} 未命中，实际 {stats:?}");
                }
            }
        }

        let rate = |hit: usize, checked: usize| -> f64 {
            if checked == 0 {
                1.0
            } else {
                hit as f64 / checked as f64
            }
        };
        let candidate_rate = rate(candidate_valid, expected_candidates);
        let duration_rate = rate(duration_valid, duration_checked);
        let title_rate = rate(title_valid, duration_checked);
        let caption_rate = rate(captions_valid, captions_checked);
        let clean_rate = rate(flagged_hit, flagged_checked);
        let untouched_rate = rate(parent_untouched, expected_candidates);
        eprintln!(
            "highlights eval: cases={}, candidate_validity={:.0}%, duration_validity={:.0}%, title_cover_rate={:.0}%, caption_order_rate={:.0}%, clean_hit_rate={:.0}% ({}/{}), parent_untouched={:.0}%, avg_candidates={:.2}",
            cases.len(),
            candidate_rate * 100.0,
            duration_rate * 100.0,
            title_rate * 100.0,
            caption_rate * 100.0,
            clean_rate * 100.0,
            flagged_hit,
            flagged_checked,
            untouched_rate * 100.0,
            total_candidates as f64 / expected_candidates.max(1) as f64
        );
        assert_eq!(errors_ok, 1, "无字幕案例应返回错误");
        assert!(candidate_rate >= 0.95);
        assert_eq!(duration_rate, 1.0);
        assert_eq!(title_rate, 1.0);
        assert_eq!(caption_rate, 1.0);
        assert!(clean_rate >= 0.8);
        assert_eq!(untouched_rate, 1.0);
    }
}