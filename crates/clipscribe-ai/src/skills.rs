//! 可复用剪辑 Skills：把常见创作流程沉淀为提示词模板，内置 AI 与界面共用。

use serde::{Deserialize, Serialize};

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

/// 内置 4 个可复用 Skills：口播精剪、访谈高光、教程切片、旅行 Vlog。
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
            "你是短视频访谈编导。先用 project.summary / captions.export 通读对话，再用 suggest_clips 获取高光候选，并用 inspect_media 检查静音与响度。\n\
             挑选标准：12–60 秒、开头有设问或强钩子、包含明确观点/数字/反差/金句、首尾完整；避免重复和寒暄。\n\
             输出：给每个候选一句标题、封面短句和入选理由，并告诉用户可以在「高光切片」里一键生成竖屏成片；如需手动调整则用 edit.* 起草剪切。不要在没有确认前直接应用或导出。",
        ),
        skill(
            "tutorial-clips",
            "教程切片",
            "📚",
            "把长教程拆成步骤清晰的短片段，保留结论与关键操作。",
            "你是知识教程剪辑师。先读取字幕，按「第一步 / 接下来 / 最后 / 注意」等步骤边界把长教程拆成 20–45 秒的短片。\n\
             每段必须包含一个完整步骤或一个可独立理解的结论；标题用动词开头（例如「三步搞定…」「别再这样…」）；删掉重复演示、口头禅和与主题无关的插话。\n\
             用 edit.begin → edit.apply_ops 起草切分（timeline.split / timeline.remove_clips / timeline.remove_source_ranges），并用 edit.review 检查每段时长；最后列出每段标题和时长建议用户逐段导出。",
        ),
        skill(
            "travel-vlog",
            "旅行 Vlog",
            "🌄",
            "按地点与节奏压缩旅行素材，保留转场和高光画面。",
            "你是旅行 Vlog 剪辑师。先用 inspect_media 了解镜头切换点、静音段和整体响度，再结合字幕判断到达、出发、转场和高光时刻。\n\
             目标：剪掉重复镜头、过长空镜与无意义的口头禅，保留地点转换、情绪高点与实用信息；成片节奏轻快（单个镜头不超过 6–8 秒）。\n\
             建议：需要背景音乐时提醒用户可以添加音乐（音量约 0.25，开启人声闪避）；需要补充画面时使用 B-roll 或画中画。用 edit.* 起草修改并用 edit.review 核对，不要直接导出。",
        ),
    ]
}

pub fn skill_by_id(id: &str) -> Option<AiSkill> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return None;
    }
    builtin_skills().into_iter().find(|s| s.id == trimmed)
}

/// 把 skill 提示词拼进系统提示；未知 id 返回 None。
pub fn skill_prompt(id: &str) -> Option<String> {
    skill_by_id(id).map(|s| {
        format!(
            "\n\n【当前启用的剪辑 Skill：{}】\n{}\n",
            s.name, s.prompt
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_skills_are_unique_and_promptable() {
        let skills = builtin_skills();
        assert_eq!(skills.len(), 4);
        let mut ids: Vec<&str> = skills.iter().map(|s| s.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 4);
        assert!(skill_prompt("oral-polish").unwrap().contains("口播精剪师"));
        assert!(skill_prompt("missing").is_none());
    }
}