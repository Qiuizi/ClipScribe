//! 内置 BYOK Agent：OpenAI 兼容 Chat Completions + 工具调用循环。
//!
//! 设计边界（与 P0 网关一致）：
//! - 只给模型“读取工程 / 起草编辑 / 审阅 / 丢弃”的工具；
//! - 模型永远不能直接 `edit.apply`、`export.submit` 或修改设置；
//! - 工具执行错误会作为结构化结果回传给模型，让它修正或向用户解释。

pub mod openai;
pub mod skills;
pub mod tools;

use clipscribe_domain::time::TICKS_PER_SECOND;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub use openai::OpenAiClient;
pub use skills::{
    builtin_skills, evaluate_skill, library_with_custom, load_skill_dir, parse_skill_markdown,
    run_skill_evals, skill_by_id, skill_prompt, skill_prompt_from, AiSkill, SKILL_EVAL_CASES,
};
pub use tools::{
    builtin_tools, gateway_command_for_tool, ToolSpec, BUILTIN_AI_COMMANDS,
};

/// 内置 AI 的生效配置（api_key 来自系统凭据库，不进设置文件）。
#[derive(Debug, Clone)]
pub struct AiConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub temperature: f64,
    pub max_tokens: u32,
}

impl AiConfig {
    /// 从 `settings.get` 同构的原始设置对象构造配置。
    pub fn from_settings(raw: &Value, api_key: &str) -> Result<Self> {
        let ai = &raw["ai"];
        let base_url = ai["baseUrl"].as_str().unwrap_or("").trim().to_owned();
        let model = ai["model"].as_str().unwrap_or("").trim().to_owned();
        let temperature = ai["temperature"]
            .as_f64()
            .unwrap_or(0.3)
            .clamp(0.0, 2.0);
        let max_tokens = ai["maxTokens"]
            .as_u64()
            .unwrap_or(2048)
            .clamp(256, 8192) as u32;
        let config = Self {
            base_url,
            api_key: api_key.trim().to_owned(),
            model,
            temperature,
            max_tokens,
        };
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<()> {
        let base = self.base_url.trim();
        if base.is_empty() {
            return Err(AppError::new(ErrorCode::Ai, "尚未配置 AI Base URL")
                .with_hint("在设置 → AI 中填写，例如 https://api.openai.com/v1 或 https://api.deepseek.com"));
        }
        if !(base.starts_with("http://") || base.starts_with("https://")) {
            return Err(AppError::invalid(
                "AI Base URL 必须以 http:// 或 https:// 开头",
            ));
        }
        if self.api_key.trim().is_empty() {
            return Err(AppError::new(ErrorCode::Ai, "尚未配置 AI API Key")
                .with_hint("在设置 → AI 中保存密钥（存入系统凭据库）"));
        }
        if self.model.trim().is_empty() {
            return Err(AppError::new(ErrorCode::Ai, "尚未配置 AI 模型名")
                .with_hint("例如 gpt-4o-mini、deepseek-chat、qwen2.5:7b"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionCall {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: FunctionCall,
}

/// 发给 Chat Completions 的消息（`content`/`tool_calls`/`tool_call_id` 按需出现）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<WireToolCall>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system".into(),
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: None,
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".into(),
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: None,
        }
    }

    pub fn assistant(content: Option<String>, tool_calls: Vec<WireToolCall>) -> Self {
        Self {
            role: "assistant".into(),
            content,
            tool_calls: (!tool_calls.is_empty()).then_some(tool_calls),
            tool_call_id: None,
        }
    }

    pub fn tool(tool_call_id: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: "tool".into(),
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: Some(tool_call_id.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantTurn {
    pub content: Option<String>,
    #[serde(default)]
    pub tool_calls: Vec<WireToolCall>,
}

/// 抽象 Chat 客户端，便于离线测试 Agent 循环。
pub trait ChatClient: Send + Sync {
    fn complete(&self, messages: &[ChatMessage], tools: &[ToolSpec]) -> Result<AssistantTurn>;
}

/// 工具执行器（桌面端用网关 + 白名单实现；测试用脚本化实现）。
pub trait ToolRuntime {
    fn execute(&mut self, name: &str, args: Value) -> Result<Value>;
}

/// 前端传给后端的历史消息（只保留用户/助手纯文本）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTurn {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolTrace {
    pub name: String,
    pub arguments: Value,
    pub ok: bool,
    pub result: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOutcome {
    pub reply: String,
    pub tool_trace: Vec<ToolTrace>,
    pub steps: usize,
}

fn error_to_json(err: &AppError) -> Value {
    json!({
        "error": {
            "code": err.code.as_str(),
            "message": err.message,
            "hint": err.hint,
        }
    })
}

pub fn system_prompt(project_id: Option<&str>, project_summary_hint: Option<&str>) -> String {
    let project_line = match project_id {
        Some(id) => format!("当前打开的工程 projectId 是 `{id}`。所有工具都要带这个 ID。"),
        None => "当前没有打开任何工程。若用户要求剪辑，请让用户先在界面导入素材/打开工程。".to_owned(),
    };
    let hint_line = project_summary_hint
        .map(|hint| format!("\n\n## 当前工程速览（打开工程时生成，可能过期，以 get_project 为准）\n{hint}"))
        .unwrap_or_default();
    format!(
        r#"你是 ClipScribe 里的剪辑搭档，用中文与用户交流。你可以通过工具读取工程、在草稿里起草剪辑操作、审阅变更；你不能直接把草稿写回工程，真正的“应用/放弃”由用户在界面右侧的变更单里点击确认。

## 工作方式
1. 回答或修改前，先用 `get_project` 读取工程（工程 ID 要原样使用，不能猜测）。要通读字幕时再用 `get_captions_markdown`；想了解镜头切换、静音区间和响度时用 `inspect_media`。
2. 需要改剪辑/字幕时：`begin_edit` 开启草稿 → `apply_ops` 提交一组操作 → `review_edit` 确认没有警告 → 最后用简洁中文说明改了什么，并提醒用户点“应用”。不要声称“已经改好了”。
2b. 用户想做高光切片/竖屏短片时，先用 `suggest_clips` 给出候选（标题、时长、理由），让用户挑选；不要自行直接创建或导出。
2c. 需要查看可复用的剪辑流程模板时用 `get_skills`。
3. 工具返回 error 时读懂错误码与 hint，修正参数后重试；无法修正就如实告诉用户。
4. 一次只做用户要求的事，不要顺手改动其他片段、字幕或设置。用户描述模糊时先按最保守方案起草，并在回复中说明你的假设。
5. 如果用户只是聊天/询问，不需要改工程，直接回答即可。

## 时间与操作（EditOp）
- 1 秒 = {ticks} tick，所有时间是整数 tick；可用小数秒乘以 {ticks} 并四舍五入。
- 片段字段：clipId、sourceId、sourceInTick、sourceOutTick、timelineStartTick、speed、volume、linkGroup、enabled。
- 不变量：视频轨/音频轨必须从 0 开始连续无空洞；`timeline.remove_clips`、`timeline.remove_source_ranges` 的 ripple 用 "shift_following" 自动前移；同一 linkGroup 的片段源区间/时间线位置/速度必须一致（linked:true 时同步）；最小片段 0.05 秒；speed ∈ [0.25, 3]，volume ∈ [0, 4]；字幕时间必须落在时间线内且 start < end。
- 常用操作形状：
  - 按字幕删口播（推荐用源时间范围）：`{{"op":"timeline.remove_source_ranges","sourceId":"src_...","ranges":[{{"startTick":...,"endTick":...}}],"ripple":"shift_following"}}`。ranges 用源时间轴。若只删某段且知道 clipId，也可 `timeline.remove_clips`。
  - 切一刀：`{{"op":"timeline.split","clipId":"clp_...","atTimelineTick":...,"linked":true}}`
  - 改字幕文本：`{{"op":"captions.update","captionId":"cap_...","text":"新文本"}}`（startTick/endTick 为可选，不传就保持不变）。
  - 批量替换全部字幕：`{{"op":"captions.replace_all","cues":[{{"startTick":...,"endTick":...,"text":"..."}}],"source":"manual"}}`。
  - 加字幕：`{{"op":"captions.add","startTick":...,"endTick":...,"text":"...","source":"manual"}}`
  - 删除字幕：`{{"op":"captions.delete","captionIds":["cap_..."]}}`
  - 改速度/音量：`{{"op":"clip.set_speed","clipId":"...","speed":1.25,"linked":true}}`、`{{"op":"clip.set_volume","clipId":"...","volume":1.2,"linked":true}}`
  - 导出范围：`{{"op":"timeline.set_export_range","inTick":0,"outTick":...}}`（清空用 null）
  - 画面：`project.set_aspect`（aspect: "origin"|"vertical"|"horizontal"|"square"）、`project.set_quality`（"high"|"medium"|"low"）、`project.set_blurred_background`（enabled: bool）、`sequence.set_fades`（fadeInTick/fadeOutTick）。
  - 字幕样式：`captions.set_style` 需要完整 CaptionStyle 对象（先用 get_project 读取现有 captionStyle 再改）。
  - 多轨成片（3.1）：`track.add`（kind: "video"|"audio", name）新建辅助轨；`clip.add`（trackId、sourceId、sourceInTick、sourceOutTick、timelineStartTick、speed/volume、audioFadeInTick/audioFadeOutTick、overlay）向辅助轨加 B-roll/画中画/音乐；`clip.set_audio`（clipId、volume/audioFadeInTick/audioFadeOutTick）、`clip.set_overlay`（clipId、overlay 或 null 恢复全屏 B-roll）；`sequence.set_transition`（transition: "none"|"dip_to_black"|"flash_white", durationTick）；`project.set_audio_processing`（voiceDenoise/loudnessNormalize/duckMusic）。辅助视频轨可用 overlay `{{x,y,width,height,opacity,fit}}`（归一化 0..1 的 ClipOverlay，x+width≤1、y+height≤1）；主视频/主对白轨仍必须从 0 连续，辅助轨可以有空洞但不能重叠；split 只支持主轨片段。
- 写 ops 前先算一遍：源范围和目标 clip 是否存在、时间是否合法、是否会造成空序列。

## 当前上下文
{project_line}{hint_line}"#,
        ticks = TICKS_PER_SECOND
    )
}

/// 运行一轮带工具调用的 Agent 循环，最多 `max_steps` 次模型调用。
pub fn run_agent_turn(
    client: &dyn ChatClient,
    runtime: &mut dyn ToolRuntime,
    system_prompt: &str,
    history: &[ChatTurn],
    user_message: &str,
    max_steps: usize,
) -> Result<AgentOutcome> {
    let user_message = user_message.trim();
    if user_message.is_empty() {
        return Err(AppError::invalid("消息不能为空"));
    }
    let max_steps = max_steps.clamp(1, 12);
    let mut messages = vec![ChatMessage::system(system_prompt)];
    for turn in history {
        let content = turn.content.trim();
        if content.is_empty() {
            continue;
        }
        if turn.role == "assistant" {
            messages.push(ChatMessage::assistant(Some(content.to_owned()), Vec::new()));
        } else if turn.role == "user" {
            messages.push(ChatMessage::user(content.to_owned()));
        }
    }
    messages.push(ChatMessage::user(user_message.to_owned()));
    let tools = builtin_tools();
    let mut trace: Vec<ToolTrace> = Vec::new();
    for step in 1..=max_steps {
        let assistant = client.complete(&messages, &tools)?;
        let calls = assistant.tool_calls.clone();
        messages.push(ChatMessage::assistant(assistant.content.clone(), calls.clone()));
        if calls.is_empty() {
            let reply = assistant.content.unwrap_or_default().trim().to_owned();
            if reply.is_empty() {
                return Err(AppError::new(ErrorCode::Ai, "AI 没有给出任何答复"));
            }
            return Ok(AgentOutcome {
                reply,
                tool_trace: trace,
                steps: step,
            });
        }
        for call in calls {
            let name = call.function.name.clone();
            let raw_args = call.function.arguments.trim();
            let parsed = if raw_args.is_empty() {
                Ok(json!({}))
            } else {
                serde_json::from_str::<Value>(raw_args)
            };
            let (args_value, result): (Value, std::result::Result<Value, AppError>) = match parsed {
                Ok(value) if value.is_object() => {
                    let result = runtime.execute(&name, value.clone());
                    (value, result)
                }
                Ok(value) => (
                    value.clone(),
                    Err(AppError::invalid(format!("工具 {name} 的参数必须是 JSON 对象"))),
                ),
                Err(err) => (
                    Value::String(raw_args.to_owned()),
                    Err(AppError::invalid(format!(
                        "工具 {name} 的参数不是合法 JSON：{err}"
                    ))),
                ),
            };
            let (ok, payload) = match result {
                Ok(value) => (true, value),
                Err(err) => (false, error_to_json(&err)),
            };
            trace.push(ToolTrace {
                name: name.clone(),
                arguments: args_value,
                ok,
                result: payload.clone(),
            });
            messages.push(ChatMessage::tool(&call.id, payload.to_string()));
        }
    }
    Err(AppError::new(
        ErrorCode::Ai,
        format!("AI 在 {max_steps} 轮工具调用内没有给出最终答复"),
    )
    .with_hint("可以直接重试，或把需求描述得更具体"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    struct ScriptedClient {
        turns: Mutex<VecDeque<AssistantTurn>>,
        seen_tool_results: Mutex<Vec<String>>,
    }

    impl ScriptedClient {
        fn new(turns: Vec<AssistantTurn>) -> Self {
            Self {
                turns: Mutex::new(turns.into()),
                seen_tool_results: Mutex::new(Vec::new()),
            }
        }
    }

    impl ChatClient for ScriptedClient {
        fn complete(&self, messages: &[ChatMessage], tools: &[ToolSpec]) -> Result<AssistantTurn> {
            assert!(!tools.is_empty());
            for message in messages.iter().filter(|m| m.role == "tool") {
                self.seen_tool_results
                    .lock()
                    .unwrap()
                    .push(message.content.clone().unwrap_or_default());
            }
            self.turns
                .lock()
                .unwrap()
                .pop_front()
                .ok_or_else(|| AppError::new(ErrorCode::Ai, "mock exhausted"))
        }
    }

    struct RecordingRuntime {
        calls: Vec<(String, Value)>,
        fail_on: Option<&'static str>,
    }

    impl ToolRuntime for RecordingRuntime {
        fn execute(&mut self, name: &str, args: Value) -> Result<Value> {
            self.calls.push((name.to_owned(), args.clone()));
            if self.fail_on == Some(name) {
                return Err(AppError::new(ErrorCode::InvalidArgument, "mock failure")
                    .with_hint("fix args"));
            }
            if name == "begin_edit" {
                Ok(json!({ "sessionId": "es_1", "baseRevision": 3 }))
            } else {
                Ok(json!({ "ok": true }))
            }
        }
    }

    fn call(id: &str, name: &str, arguments: &str) -> WireToolCall {
        WireToolCall {
            id: id.into(),
            kind: "function".into(),
            function: FunctionCall {
                name: name.into(),
                arguments: arguments.into(),
            },
        }
    }

    #[test]
    fn agent_loop_executes_tool_calls_and_returns_final_text() {
        let client = ScriptedClient::new(vec![
            AssistantTurn {
                content: None,
                tool_calls: vec![
                    call("c1", "begin_edit", r#"{"projectId":"prj_1"}"#),
                    call("c2", "apply_ops", r#"{"sessionId":"es_1","ops":[{"op":"captions.delete","captionIds":["cap_1"]}]}"#),
                ],
            },
            AssistantTurn {
                content: Some("已起草删除第 1 条字幕，请在右侧确认应用。".into()),
                tool_calls: vec![],
            },
        ]);
        let mut runtime = RecordingRuntime { calls: vec![], fail_on: None };
        let outcome = run_agent_turn(
            &client,
            &mut runtime,
            "sys",
            &[ChatTurn { role: "user".into(), content: "删掉第一句".into() }],
            "删掉第一句",
            4,
        )
        .unwrap();
        assert_eq!(outcome.reply, "已起草删除第 1 条字幕，请在右侧确认应用。");
        assert_eq!(outcome.steps, 2);
        assert_eq!(outcome.tool_trace.len(), 2);
        assert!(outcome.tool_trace.iter().all(|t| t.ok));
        assert_eq!(runtime.calls.len(), 2);
        assert_eq!(runtime.calls[0].0, "begin_edit");
        assert_eq!(runtime.calls[1].1["sessionId"], "es_1");
        let seen = client.seen_tool_results.lock().unwrap();
        assert!(seen.iter().any(|s| s.contains("es_1")));
    }

    #[test]
    fn tool_error_and_bad_arguments_are_fed_back_without_aborting() {
        let client = ScriptedClient::new(vec![
            AssistantTurn {
                content: None,
                tool_calls: vec![
                    call("c1", "begin_edit", "not-json"),
                    call("c2", "apply_ops", r#"{"sessionId":"es_1","ops":[]}"#),
                ],
            },
            AssistantTurn {
                content: Some("参数写错了，已停止。".into()),
                tool_calls: vec![],
            },
        ]);
        let mut runtime = RecordingRuntime { calls: vec![], fail_on: Some("apply_ops") };
        let outcome = run_agent_turn(&client, &mut runtime, "sys", &[], "试试", 4).unwrap();
        assert_eq!(outcome.reply, "参数写错了，已停止。");
        assert_eq!(outcome.tool_trace.len(), 2);
        assert!(!outcome.tool_trace[0].ok);
        assert_eq!(outcome.tool_trace[0].result["error"]["code"], "E_INVALID_ARGUMENT");
        assert!(!outcome.tool_trace[1].ok);
        assert_eq!(outcome.tool_trace[1].result["error"]["message"], "mock failure");
        let seen = client.seen_tool_results.lock().unwrap();
        assert!(seen.iter().any(|s| s.contains("合法 JSON")));
        assert!(seen.iter().any(|s| s.contains("mock failure")));
    }

    #[test]
    fn agent_stops_after_max_steps_and_reports_ai_error() {
        let looping = AssistantTurn {
            content: None,
            tool_calls: vec![call("c", "get_project", r#"{"projectId":"prj_1"}"#)],
        };
        let client = ScriptedClient::new(vec![looping.clone(), looping]);
        let mut runtime = RecordingRuntime { calls: vec![], fail_on: None };
        let err = run_agent_turn(&client, &mut runtime, "sys", &[], "一直调用", 2).unwrap_err();
        assert_eq!(err.code, ErrorCode::Ai);
        assert_eq!(runtime.calls.len(), 2);
    }

    #[test]
    fn config_from_settings_validates_and_clamps() {
        let raw = json!({ "ai": { "baseUrl": "https://api.deepseek.com", "model": "deepseek-chat", "temperature": 9, "maxTokens": 10 } });
        let config = AiConfig::from_settings(&raw, "sk-test").unwrap();
        assert_eq!(config.base_url, "https://api.deepseek.com");
        assert_eq!(config.temperature, 2.0);
        assert_eq!(config.max_tokens, 256);
        let raw = json!({ "ai": { "baseUrl": "", "model": "m" } });
        assert_eq!(AiConfig::from_settings(&raw, "sk").unwrap_err().code, ErrorCode::Ai);
        let raw = json!({ "ai": { "baseUrl": "https://x", "model": "m" } });
        assert_eq!(AiConfig::from_settings(&raw, "  ").unwrap_err().code, ErrorCode::Ai);
    }

    #[test]
    fn system_prompt_contains_project_and_tick_guidance() {
        let prompt = system_prompt(Some("prj_42"), None);
        assert!(prompt.contains("prj_42"));
        assert!(prompt.contains(&TICKS_PER_SECOND.to_string()));
        assert!(prompt.contains("apply_ops"));
    }
}