//! ASS 字幕生成：逐字段对齐旧 Electron `src/main/core/subtitle.ts` 的 `toAss`。

use clipscribe_domain::project::{Alignment, CaptionStyle};

#[derive(Debug, Clone, PartialEq)]
pub struct AssCue {
    pub index: usize,
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// `#RRGGBB` → ASS 的 `&HAABBGGRR`（BGR 顺序，旧实现固定 alpha=00）。
pub fn ass_color(hex: &str) -> String {
    let raw: String = hex
        .trim_start_matches('#')
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_lowercase();
    let mut padded = raw;
    while padded.len() < 6 {
        padded.push('0');
    }
    padded.truncate(6);
    let r = &padded[0..2];
    let g = &padded[2..4];
    let b = &padded[4..6];
    format!("&H00{}{}{}", b, g, r).to_ascii_uppercase()
}

/// 秒 → ASS 时间 `H:MM:SS.cc`（1/100 秒四舍五入）。
pub fn ass_time(sec: f64) -> String {
    let ticks = (sec.max(0.0) * 100.0).round() as i64;
    format!(
        "{}:{:02}:{:02}.{:02}",
        ticks / 360_000,
        (ticks / 6_000) % 60,
        (ticks / 100) % 60,
        ticks % 100
    )
}

fn alignment_code(alignment: Alignment) -> u8 {
    match alignment {
        Alignment::Bottom => 2,
        Alignment::Top => 8,
        Alignment::Middle => 5,
    }
}

/// 生成带样式的 track.ass 文本。`width`/`height` 同时写入 PlayResX/PlayResY。
pub fn to_ass(cues: &[AssCue], style: &CaptionStyle, width: u32, height: u32) -> String {
    let primary = ass_color(&style.primary_color);
    let outline = ass_color(&style.outline_color);
    let bold = if style.bold { -1 } else { 0 };
    let alignment = alignment_code(style.alignment);

    let mut out = String::new();
    out.push_str("[Script Info]\n");
    out.push_str("ScriptType: v4.00+\n");
    out.push_str(&format!("PlayResX: {width}\n"));
    out.push_str(&format!("PlayResY: {height}\n"));
    out.push_str("WrapStyle: 2\n");
    out.push_str("ScaledBorderAndShadow: yes\n\n");
    out.push_str("[V4+ Styles]\n");
    out.push_str("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n");
    out.push_str(&format!(
        "Style: Default,{},{},{primary},{primary},{outline},{outline},{bold},0,0,0,100,100,0,0,1,{},{},{alignment},60,60,{},1\n\n",
        style.font_family,
        style.font_size,
        style.outline_width,
        style.shadow,
        style.margin_v,
    ));
    out.push_str("[Events]\n");
    out.push_str("Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");

    let body = cues
        .iter()
        .map(|cue| {
            format!(
                "Dialogue: 0,{},{},Default,,0,0,0,,{}",
                ass_time(cue.start),
                ass_time(cue.end),
                cue.text.replace('\n', "\\N")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    out.push_str(&body);
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_follow_ass_bgr_order() {
        assert_eq!(ass_color("#FFFFFF"), "&H00FFFFFF");
        assert_eq!(ass_color("#000000"), "&H00000000");
        assert_eq!(ass_color("#112233"), "&H00332211");
        assert_eq!(ass_color("ff0000"), "&H000000FF");
    }

    #[test]
    fn time_formats_centiseconds_like_legacy() {
        assert_eq!(ass_time(0.0), "0:00:00.00");
        assert_eq!(ass_time(1.005), "0:00:01.00"); // 100.4999 → 100
        assert_eq!(ass_time(1.006), "0:00:01.01");
        assert_eq!(ass_time(61.25), "0:01:01.25");
        assert_eq!(ass_time(3661.994), "1:01:01.99");
        assert_eq!(ass_time(-3.0), "0:00:00.00");
    }

    #[test]
    fn default_style_matches_legacy_header() {
        let cues = vec![AssCue {
            index: 1,
            start: 0.5,
            end: 2.0,
            text: "第一行\n第二行".into(),
        }];
        let text = to_ass(&cues, &CaptionStyle::default(), 1080, 1920);
        assert!(text.contains("PlayResX: 1080\n"));
        assert!(text.contains("PlayResY: 1920\n"));
        assert!(text.contains("WrapStyle: 2\n"));
        assert!(text.contains("ScaledBorderAndShadow: yes\n\n[V4+ Styles]\n"));
        assert!(text.contains(
            "Style: Default,Microsoft YaHei,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,2,60,60,220,1\n"
        ));
        assert!(text.ends_with(
            "Dialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,第一行\\N第二行\n"
        ));
    }

    #[test]
    fn alignment_and_non_bold_style() {
        let mut style = CaptionStyle::default();
        style.alignment = Alignment::Top;
        style.bold = false;
        style.primary_color = "#112233".into();
        let text = to_ass(&[], &style, 1920, 1080);
        assert!(text.contains("PlayResX: 1920\nPlayResY: 1080\n"));
        assert!(text.contains(",&H00332211,&H00332211,"));
        assert!(text.contains(",&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,4,1,8,60,60,220,1\n"));
        style.alignment = Alignment::Middle;
        let text = to_ass(&[], &style, 1080, 1080);
        assert!(text.contains(",1,4,1,5,60,60,220,1\n"));
    }
}