//! 可复用剪辑 Skills 2.0：8 个内置工作流 + 本地 `SKILL.md` 自定义目录。
//!
//! 自定义技能放在应用数据目录的 `skills/` 下，命名 `*.SKILL.md` 或 `*.md`：
//! ```markdown
//! ---
//! id: my-workflow
//! name: 我的工作流
//! icon: ✨
//! description: 一句话说明
//! ---
//! 这里写给 AI 的提示词正文……
//! ```
//! 只解析 front matter 与正文，不执行任何外部代码；同 id 的自定义技能覆盖内置技能。

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub prompt: String,
    pub icon: String,
}

fn skill(id: &str, name: &str, icon: &str, description: &str, prompt: &str) -> AiSkill {
    AiSkill {
        id: id.to_owned(),
        name: name.to_owned(),
        description: description.to_owned(),
        prompt: prompt.to_owned(),
        icon: icon.to_owned(),
    }
}

/// 内置 8 个可复用 Skills：口播精剪、访谈高光、教程切片、旅行 Vlog、
/// 播客切片、产品测评、课程笔记、活动快剪。
pub fn builtin_skills() -> Vec<AiSkill> {
    vec![
        skill(
            "oral-polish",
            "口播精剪",
            "✂️",
            "剪掉停顿、口癖、重录和重复句，保留完整观点与节奏。",
            "你是口播精剪师。先用 project.summary 和 captions.export 阅读字幕，必要时用 inspect_media 查看静音与镜头切换。\n\
             目标：删除句间停顿、纯口癖句（嗯/呃/啊/那个/就是说/然后呢/你知道吗）、重录与高度重复句，同时保留完整观点和开头钩子。\n\
             方法：优先使用 edit.begin → edit.apply_ops 起草，可用 timeline.remove_source_ranges 按源区间删除，或 timeline.split + timeline.remove_clips（ripple=shift_following）精确剪切；一次只处理一处或几处，提交前用 edit.review 核对时长变化。\n\
             完成后用中文简述删掉了哪些内容、成片缩短了多少秒，并提醒用户可以撤销。",
        ),
        skill(
            "interview-highlights",
            "访谈高光",
            "🎙️",
            "从长访谈中挑出 3–5 个 12–60 秒、有冲突或金句的竖屏高光。",
            "你是短视频访谈编导。先用 project.summary / captions.export 通读对话，再用 suggest_clips 获取高光候选，并用 inspect_media 检查静音与镜头切换。\n\
             挑选标准：12–60 秒、开头有设问或强钩子、包含明确观点/数字/反差/金句、首尾完整；避免重复和寒暄。\n\
             输出：给每个候选一句标题、封面短句和入选理由，并告诉用户可以在「高光切片」里一键生成竖屏成片；如需手动调整则用 edit.begin / edit.apply_ops 起草剪切。不要直接导出成片，所有改动等用户确认。",
        ),
        skill(
            "tutorial-clips",
            "教程切片",
            "📚",
            "把长教程拆成步骤清晰的短片段，保留结论与关键操作。",
            "你是知识教程剪辑师。先用 captions.export 读取字幕，按「第一步 / 接下来 / 最后 / 注意」等步骤边界把长教程拆成 20–45 秒的短片。\n\
             每段必须包含一个完整步骤或一个可独立理解的结论；标题用动词开头（例如「三步搞定…」「别再这样…」）；删掉重复演示、口头禅和与主题无关的插话。\n\
             用 edit.begin → edit.apply_ops 起草切分（timeline.split / timeline.remove_clips / timeline.remove_source_ranges），并用 edit.review 检查每段时长；最后列出每段标题和时长建议用户逐段导出。",
        ),
        skill(
            "travel-vlog",
            "旅行 Vlog",
            "🌄",
            "按地点与节奏压缩旅行素材，保留转场和高光画面。",
            "你是旅行 Vlog 剪辑师。先用 inspect_media 了解镜头切换点、静音段和整体响度，再结合 captions.export 的字幕判断到达、出发、转场和高光时刻。\n\
             目标：剪掉重复镜头、过长空镜与无意义的口头禅，保留地点转换、情绪高点与实用信息；成片节奏轻快（单个镜头不超过 6–8 秒）。\n\
             建议：需要背景音乐时提醒用户可以添加音乐（音量约 0.25，开启人声闪避）；需要补充画面时使用 B-roll 或画中画。用 edit.begin / edit.apply_ops 起草修改并用 edit.review 核对，不要直接导出。",
        ),
        skill(
            "podcast-clips",
            "播客切片",
            "🎧",
            "从长播客里挑出可独立传播的观点和金句，压成 3–5 条竖屏切片。",
            "你是播客短视频编导。先读 project.summary 与 captions.export 通读对话，再用 suggest_clips 找候选，用 inspect_media 看停顿与响度。\n\
             每条切片 20–60 秒，必须包含完整观点、反常识结论或金句，开头 3 秒要有钩子；删掉寒暄、重复举例和播客口癖（嗯、对、是的）。\n\
             用 edit.begin → edit.apply_ops 起草剪切，提交前用 edit.review 核对时长；提醒用户可把切片设为 9:16 竖屏并加短语字幕，不要直接导出。",
        ),
        skill(
            "product-review",
            "产品测评",
            "🛍️",
            "按「痛点—展示—对比—结论」压缩测评，保留关键参数、价格与真实体验。",
            "你是产品测评剪辑师。先用 project.summary、captions.export 理清「痛点—展示—对比—结论」结构，再用 inspect_media 查看开箱、特写与镜头切换点。\n\
             保留真实参数、价格、使用场景、优缺点和购买建议；剪掉重复开箱、口头禅与跑题段落，单镜头不超过 5 秒时节奏更利落。\n\
             用 edit.begin → edit.apply_ops 起草删减或调序，用 edit.review 核对时长与受影响片段；最后用 review_render 做一次审片自检并提醒用户确认后再导出。",
        ),
        skill(
            "course-notes",
            "课程笔记",
            "📝",
            "把长课程整理成 3–5 分钟的知识点短片，步骤清楚、结论先行。",
            "你是课程内容剪辑师。先用 captions.export 按章节边界梳理知识点，再用 project.view 查看片段与时间线。\n\
             目标：把长课压成 3–5 分钟的知识点短片，开头先给结论，再按「定义—步骤—例子—注意」展开；删掉重复板书、调试过程、长时间沉默和无关提问。\n\
             用 edit.begin → edit.apply_ops 起草 timeline.split 与 timeline.remove_clips（ripple=shift_following），用 edit.review 核对；最后用 review_render 检查字幕溢出并建议用户精简长句或拆句。",
        ),
        skill(
            "event-recap",
            "活动快剪",
            "🎉",
            "把活动素材按入场—高潮—收尾剪成 30–60 秒快剪，节奏紧凑有记忆点。",
            "你是活动快剪编导。先用 inspect_media 找镜头切换、静音与响度，再结合 captions.export 识别入场、致辞、互动、高潮与收尾。\n\
             目标成片 30–60 秒：开头 3 秒给最强画面或口号，中段保留 2–3 个情绪高点，结尾落在合影、掌声或金句；剪掉重复镜头、调试等待与冗长致辞。\n\
             用 edit.begin → edit.apply_ops 起草剪辑并 edit.review 核对；建议在音乐处加背景音乐并开启人声闪避，需要时用画中画补充特写，不要直接导出。",
        ),
    ]
}

fn default_prompt_tools() -> &'static [&'static str] {
    &[
        "project.summary",
        "project.view",
        "captions.export",
        "inspect_media",
        "suggest_clips",
        "edit.begin",
        "edit.apply_ops",
        "edit.review",
        "review_render",
    ]
}

/// 技能固定评测：声明必须出现的工具工作流与安全边界关键词。
pub fn evaluate_skill(skill: &AiSkill) -> Result<(), String> {
    if skill.id.trim().is_empty() || !skill.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_') {
        return Err(format!("技能 id 不合法：{}", skill.id));
    }
    if skill.name.trim().is_empty() || skill.description.trim().is_empty() {
        return Err(format!("技能 {} 缺少名称或描述", skill.id));
    }
    if skill.prompt.chars().count() < 60 {
        return Err(format!("技能 {} 的提示词过短", skill.id));
    }
    let tools_hit = default_prompt_tools()
        .iter()
        .filter(|tool| skill.prompt.contains(**tool))
        .count();
    if tools_hit < 2 {
        return Err(format!("技能 {} 至少需要引用 2 个只读/起草工具", skill.id));
    }
    if skill.prompt.contains("调用 edit.apply") || skill.prompt.contains("调用 export.submit") {
        return Err(format!("技能 {} 不应要求直接提交或导出", skill.id));
    }
    Ok(())
}

/// 固定评测集：内置技能的预期 id 与必须包含的关键词。
pub const SKILL_EVAL_CASES: &[(&str, &[&str])] = &[
    ("oral-polish", &["口癖", "edit.review"]),
    ("interview-highlights", &["suggest_clips", "高光"]),
    ("tutorial-clips", &["步骤", "timeline.split"]),
    ("travel-vlog", &["inspect_media", "音乐"]),
    ("podcast-clips", &["suggest_clips", "9:16"]),
    ("product-review", &["review_render", "价格"]),
    ("course-notes", &["review_render", "字幕"]),
    ("event-recap", &["inspect_media", "背景音乐"]),
];

/// 运行固定评测集，返回失败项（为空表示全部通过）。
pub fn run_skill_evals() -> Vec<String> {
    let skills = builtin_skills();
    let mut failures = Vec::new();
    for (id, keywords) in SKILL_EVAL_CASES {
        let Some(skill) = skills.iter().find(|s| s.id == *id) else {
            failures.push(format!("缺少技能 {id}"));
            continue;
        };
        if let Err(err) = evaluate_skill(skill) {
            failures.push(err);
            continue;
        }
        if let Some(missing) = keywords.iter().find(|kw| !skill.prompt.contains(**kw)) {
            failures.push(format!("技能 {id} 缺少关键词 {missing}"));
        }
    }
    let expected: std::collections::HashSet<&str> = SKILL_EVAL_CASES.iter().map(|(id, _)| *id).collect();
    for skill in &skills {
        if !expected.contains(skill.id.as_str()) {
            failures.push(format!("技能 {} 未纳入固定评测", skill.id));
        }
    }
    failures
}

pub fn skill_by_id(id: &str) -> Option<AiSkill> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return None;
    }
    builtin_skills().into_iter().find(|s| s.id == trimmed)
}

fn parse_front_matter(content: &str) -> Option<(std::collections::HashMap<String, String>, String)> {
    let normalized = content.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let rest = normalized.strip_prefix("---\n")?;
    let end = rest.find("\n---")?;
    let header = &rest[..end];
    let body = rest[end + 4..].trim();
    let mut map = std::collections::HashMap::new();
    for line in header.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim().trim_matches('"').trim_matches('\'').trim();
        map.insert(key.trim().to_ascii_lowercase(), value.to_owned());
    }
    Some((map, body.to_owned()))
}

/// 解析单个 `SKILL.md` 文本；格式不合法返回 None。
pub fn parse_skill_markdown(content: &str, fallback_id: &str) -> Option<AiSkill> {
    let (header, body) = match parse_front_matter(content) {
        Some(parts) => parts,
        None => (std::collections::HashMap::new(), content.trim().to_owned()),
    };
    let id = header
        .get("id")
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_id.trim().to_ascii_lowercase().replace(' ', "-"));
    let name = header
        .get("name")
        .cloned()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| id.clone());
    let icon = header
        .get("icon")
        .cloned()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "✨".to_owned());
    let description = header.get("description").cloned().unwrap_or_default();
    let skill = AiSkill {
        id,
        name,
        description: if description.is_empty() { "自定义剪辑工作流".to_owned() } else { description },
        prompt: body,
        icon,
    };
    evaluate_skill(&skill).ok().map(|_| skill)
}

/// 读取目录里的自定义技能（`*.md`，忽略解析失败的文件），按 id 排序。
pub fn load_skill_dir(dir: &Path) -> Vec<AiSkill> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_markdown = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_markdown {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom-skill")
            .trim_end_matches(".SKILL")
            .trim_end_matches(".skill");
        let Ok(content) = std::fs::read_to_string(&path) else {
            continue;
        };
        if let Some(skill) = parse_skill_markdown(&content, stem) {
            out.push(skill);
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    out
}

/// 内置技能 + 自定义目录技能（同 id 时自定义覆盖内置）。
pub fn library_with_custom(dir: Option<&Path>) -> Vec<AiSkill> {
    let custom = dir.map(load_skill_dir).unwrap_or_default();
    let custom_ids: std::collections::HashSet<String> = custom.iter().map(|s| s.id.clone()).collect();
    let mut all: Vec<AiSkill> = builtin_skills()
        .into_iter()
        .filter(|s| !custom_ids.contains(&s.id))
        .collect();
    all.extend(custom);
    all
}

/// 把 skill 提示词拼进系统提示；未知 id 返回 None。
pub fn skill_prompt(id: &str) -> Option<String> {
    skill_by_id(id).map(prompt_for_skill)
}

/// 带自定义技能库的提示词查找（内置 AI 对话用）。
pub fn skill_prompt_from(id: &str, library: &[AiSkill]) -> Option<String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return None;
    }
    library
        .iter()
        .find(|s| s.id == trimmed)
        .cloned()
        .or_else(|| skill_by_id(trimmed))
        .map(prompt_for_skill)
}

fn prompt_for_skill(skill: AiSkill) -> String {
    format!(
        "\n\n【当前启用的剪辑 Skill：{}】\n{}\n",
        skill.name, skill.prompt
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_skills_are_unique_and_promptable() {
        let skills = builtin_skills();
        assert_eq!(skills.len(), 8);
        let mut ids: Vec<&str> = skills.iter().map(|s| s.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 8);
        assert!(skill_prompt("oral-polish").unwrap().contains("口播精剪师"));
        assert!(skill_prompt("podcast-clips").unwrap().contains("播客短视频编导"));
        assert!(skill_prompt("missing").is_none());
    }

    #[test]
    fn builtin_skills_pass_fixed_eval_suite() {
        let failures = run_skill_evals();
        assert!(failures.is_empty(), "skill eval failures: {failures:?}");
    }

    #[test]
    fn custom_skill_directory_parses_overrides_and_skips_invalid() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("my-workflow.SKILL.md"),
            "---\nid: my-workflow\nname: 我的工作流\nicon: ✨\ndescription: 自定义流程\n---\n先用 project.summary 读工程，再用 edit.begin 和 edit.apply_ops 起草修改，最后用 edit.review 核对时长，不要直接导出。\n",
        )
        .unwrap();
        std::fs::write(
            tmp.path().join("override.md"),
            "---\nid: oral-polish\nname: 口播精剪 Pro\ndescription: 覆盖内置\n---\n先用 captions.export 和 inspect_media 找出停顿，再用 edit.begin 起草剪切并用 edit.review 核对，不要直接导出。\n",
        )
        .unwrap();
        std::fs::write(tmp.path().join("broken.md"), "太短").unwrap();
        std::fs::write(tmp.path().join("notes.txt"), "not a skill").unwrap();

        let custom = load_skill_dir(tmp.path());
        assert_eq!(custom.len(), 2);
        assert!(custom.iter().any(|s| s.id == "my-workflow" && s.icon == "✨"));
        let library = library_with_custom(Some(tmp.path()));
        assert_eq!(library.len(), 9);
        assert_eq!(library.iter().filter(|s| s.id == "oral-polish").count(), 1);
        let override_skill = library.iter().find(|s| s.id == "oral-polish").unwrap();
        assert_eq!(override_skill.name, "口播精剪 Pro");
        assert!(skill_prompt_from("my-workflow", &library).unwrap().contains("我的工作流"));
        assert!(skill_prompt_from("missing", &library).is_none());
    }
}