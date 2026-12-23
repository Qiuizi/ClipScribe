//! 字幕与文稿文本导出，行为对齐旧 `src/shared/exportFormat.ts` 与 `subtitle.ts`。

/// 一条用于文本导出的字幕/文稿片段（秒）。
#[derive(Debug, Clone, PartialEq)]
pub struct ExportCue<'a> {
    pub start: f64,
    pub end: f64,
    pub text: &'a str,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TranscriptMetadata {
    pub source: Option<String>,
    pub language: Option<String>,
    pub duration_seconds: Option<f64>,
    pub model: Option<String>,
}

/// 秒 → SRT 时间戳 `HH:MM:SS,mmm`（四舍五入到毫秒）。
pub fn srt_timestamp(seconds: f64) -> String {
    let milliseconds = (seconds * 1000.0).round().max(0.0) as u64;
    let hours = milliseconds / 3_600_000;
    let minutes = (milliseconds % 3_600_000) / 60_000;
    let secs = (milliseconds % 60_000) / 1000;
    let millis = milliseconds % 1000;
    format!("{hours:02}:{minutes:02}:{secs:02},{millis:03}")
}

/// 生成 SRT；空文本字幕跳过，多行文本压成单行，尾部不补换行。
pub fn make_srt(cues: &[ExportCue<'_>]) -> String {
    let mut blocks = Vec::new();
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        let start = cue.start.max(0.0);
        let end = cue.end.max(start);
        let flat = text.replace("\r\n", " ").replace(['\r', '\n'], " ");
        blocks.push(format!(
            "{}\n{} --> {}\n{}",
            blocks.len() + 1,
            srt_timestamp(start),
            srt_timestamp(end),
            flat
        ));
    }
    blocks.join("\n\n")
}

fn is_latin_digit(c: char) -> bool {
    if c.is_ascii_alphanumeric() {
        return true;
    }
    // 近似 JS 的 \p{Script=Latin}：非 ASCII 字母但排除 CJK/假名/谚文/西里尔等表意或全角文字。
    if !c.is_alphabetic() {
        return false;
    }
    let cp = c as u32;
    !matches!(
        cp,
        0x3040..=0x30FF // 假名
            | 0x3400..=0x4DBF // CJK 扩展 A
            | 0x4E00..=0x9FFF // CJK 统一表意
            | 0xAC00..=0xD7AF // 谚文
            | 0x0400..=0x04FF // 西里尔
            | 0x0600..=0x06FF // 阿拉伯
            | 0x3000..=0x303F // CJK 标点
            | 0xFF00..=0xFFEF // 全角
            | 0x20000..=0x2FA1F // CJK 扩展 B+
    )
}

fn needs_space(tail: &str, next: &str) -> bool {
    let Some(last) = tail.chars().last() else {
        return false;
    };
    let Some(first) = next.chars().next() else {
        return false;
    };
    let right_latin = is_latin_digit(last) || matches!(last, '.' | '!' | '?');
    let left_latin = is_latin_digit(first);
    right_latin && left_latin
}

/// 拼接纯文稿文本：中日韩直接相连，英文/数字之间按旧规则补空格。
pub fn transcript_text(cues: &[ExportCue<'_>]) -> String {
    let mut out = String::new();
    let mut tail = String::new();
    for cue in cues {
        if cue.text.is_empty() {
            continue;
        }
        if needs_space(&tail, cue.text) {
            out.push(' ');
        }
        out.push_str(cue.text);
        let last_four: String = cue
            .text
            .chars()
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        if cue.text.chars().count() >= 4 {
            tail = last_four;
        } else {
            tail.push_str(cue.text);
            let keep_from = tail.chars().count().saturating_sub(4);
            tail = tail.chars().skip(keep_from).collect();
        }
    }
    out.trim().to_owned()
}

fn metadata_value(value: Option<&str>) -> Option<String> {
    let normalized = value?
        .replace("\r\n", " ")
        .replace(['\r', '\n'], " ")
        .trim()
        .to_owned();
    (!normalized.is_empty()).then_some(normalized)
}

fn language_code(language: Option<&str>) -> Option<String> {
    let normalized = metadata_value(language)?;
    let lower = normalized.to_ascii_lowercase();
    (lower != "auto").then_some(lower)
}

fn language_name(language: Option<&str>) -> Option<String> {
    let code = language_code(language)?;
    if code == "zh" || code.starts_with("zh-") || code == "chinese" {
        return Some("中文".to_owned());
    }
    if code == "en" || code.starts_with("en-") || code == "english" {
        return Some("英文".to_owned());
    }
    metadata_value(Some(&code))
}

fn valid_duration(seconds: Option<f64>) -> Option<f64> {
    seconds.filter(|s| s.is_finite() && *s > 0.0)
}

fn format_duration(seconds: f64, always_hours: bool) -> String {
    let total = seconds.max(0.0).floor() as u64;
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let remainder = total % 60;
    if always_hours || hours > 0 {
        format!("{hours:02}:{minutes:02}:{remainder:02}")
    } else {
        format!("{:02}:{remainder:02}", total / 60)
    }
}

fn segment_time(seconds: f64) -> String {
    let total = if seconds.is_finite() {
        seconds.max(0.0).floor() as u64
    } else {
        0
    };
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let remainder = total % 60;
    format!("{hours:02}:{minutes:02}:{remainder:02}")
}

/// 人类可读 Markdown 转写稿（对齐旧 `makeMarkdownTranscript`）。
pub fn make_markdown(cues: &[ExportCue<'_>], metadata: &TranscriptMetadata) -> String {
    let mut details = Vec::new();
    if let Some(source) = metadata_value(metadata.source.as_deref()) {
        details.push(format!("- 文件：{source}"));
    }
    if let Some(language) = language_name(metadata.language.as_deref()) {
        details.push(format!("- 语言：{language}"));
    }
    if let Some(duration) = valid_duration(metadata.duration_seconds) {
        details.push(format!("- 时长：{}", format_duration(duration, false)));
    }
    if let Some(model) = metadata_value(metadata.model.as_deref()) {
        details.push(format!("- 转写模型：{model}"));
    }
    let body = cues
        .iter()
        .filter(|c| !c.text.trim().is_empty())
        .map(|c| c.text)
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut header = vec!["# 转写记录".to_owned(), String::new()];
    if !details.is_empty() {
        header.extend(details);
        header.push(String::new());
    }
    header.push("## 转写内容".to_owned());
    header.push(String::new());
    format!("{}\n{body}", header.join("\n"))
}

/// 面向 AI 的带时间戳 Markdown 转写稿（对齐旧 `makeAiReadableMarkdown`）。
pub fn make_ai_markdown(cues: &[ExportCue<'_>], metadata: &TranscriptMetadata) -> String {
    let mut details = Vec::new();
    if let Some(source) = metadata_value(metadata.source.as_deref()) {
        details.push(format!("- Source: {source}"));
    }
    if let Some(language) = language_code(metadata.language.as_deref()) {
        details.push(format!("- Language: {language}"));
    }
    if let Some(duration) = valid_duration(metadata.duration_seconds) {
        details.push(format!("- Duration: {}", format_duration(duration, true)));
    }
    details.push("- Generated by: ClipScribe".to_owned());
    let transcript = cues
        .iter()
        .filter(|c| !c.text.trim().is_empty())
        .map(|c| format!("### [{}]\n{}", segment_time(c.start), c.text))
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut lines = vec![
        "# Audio Transcript".to_owned(),
        String::new(),
        "## Metadata".to_owned(),
    ];
    lines.extend(details);
    lines.push(String::new());
    lines.push("## Transcript".to_owned());
    lines.push(String::new());
    lines.push(transcript);
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue<'a>(start: f64, end: f64, text: &'a str) -> ExportCue<'a> {
        ExportCue { start, end, text }
    }

    #[test]
    fn srt_timestamps_round_to_milliseconds_and_carry() {
        assert_eq!(srt_timestamp(0.0), "00:00:00,000");
        assert_eq!(srt_timestamp(1.2345), "00:00:01,235");
        assert_eq!(srt_timestamp(59.9996), "00:01:00,000");
        assert_eq!(srt_timestamp(3661.5), "01:01:01,500");
        assert_eq!(srt_timestamp(-5.0), "00:00:00,000");
    }

    #[test]
    fn make_srt_skips_empty_and_flattens_newlines() {
        let cues = vec![
            cue(0.0, 1.5, " 第一句 "),
            cue(1.5, 2.0, "   "),
            cue(2.0, 4.123, "line1\r\nline2"),
        ];
        let srt = make_srt(&cues);
        assert_eq!(
            srt,
            "1\n00:00:00,000 --> 00:00:01,500\n第一句\n\n2\n00:00:02,000 --> 00:00:04,123\nline1 line2"
        );
    }

    #[test]
    fn transcript_text_spaces_latin_only() {
        let cues = vec![
            cue(0.0, 1.0, "Hello"),
            cue(1.0, 2.0, "world."),
            cue(2.0, 3.0, "Next"),
            cue(3.0, 4.0, "中文"),
            cue(4.0, 5.0, "继续"),
            cue(5.0, 6.0, "end"),
        ];
        assert_eq!(transcript_text(&cues), "Hello world. Next中文继续end");
    }

    #[test]
    fn markdown_formats_match_legacy_shape() {
        let cues = vec![cue(1.0, 2.0, "第一句"), cue(3.0, 4.0, "Second")];
        let meta = TranscriptMetadata {
            source: Some("D:/media/road.mp4".into()),
            language: Some("zh".into()),
            duration_seconds: Some(125.0),
            model: Some("ggml-base".into()),
        };
        let md = make_markdown(&cues, &meta);
        assert!(md.starts_with("# 转写记录\n\n- 文件：D:/media/road.mp4\n- 语言：中文\n- 时长：02:05\n- 转写模型：ggml-base\n\n## 转写内容\n\n第一句\n\nSecond"));
        let ai = make_ai_markdown(&cues, &meta);
        assert!(ai.starts_with("# Audio Transcript\n\n## Metadata\n- Source: D:/media/road.mp4\n- Language: zh\n- Duration: 00:02:05\n- Generated by: ClipScribe\n\n## Transcript\n\n### [00:00:01]\n第一句\n\n### [00:00:03]\nSecond"));
        // auto 语言不写入元数据
        let auto = make_ai_markdown(&cues, &TranscriptMetadata { language: Some("auto".into()), ..Default::default() });
        assert!(!auto.contains("Language:"));
    }
}