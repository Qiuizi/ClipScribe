//! 暴露给内置 AI 的工具清单与“工具名 → 网关命令”的白名单映射。
//!
//! 内置 Agent 永远拿不到 `edit.apply`（写回工程）与 `export.submit` 这类高风险命令：
//! 它只能读取工程、起草编辑（`edit.begin`/`edit.apply_ops`/`edit.review`），
//! 真正的应用/拒绝由用户在界面上点击完成。

use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
}

impl ToolSpec {
    /// OpenAI Chat Completions `tools` 数组中的元素。
    pub fn wire(&self) -> Value {
        json!({
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            }
        })
    }
}

pub const TOOL_GET_PROJECT: &str = "get_project";
pub const TOOL_GET_CAPTIONS: &str = "get_captions_markdown";
pub const TOOL_BEGIN_EDIT: &str = "begin_edit";
pub const TOOL_APPLY_OPS: &str = "apply_ops";
pub const TOOL_REVIEW_EDIT: &str = "review_edit";
pub const TOOL_DISCARD_EDIT: &str = "discard_edit";
pub const TOOL_HISTORY_STATUS: &str = "history_status";
pub const TOOL_CAPABILITIES: &str = "get_capabilities";

/// 工具名 → 网关命令。返回 `None` 表示该工具不允许内置 AI 调用。
pub fn gateway_command_for_tool(tool: &str) -> Option<&'static str> {
    match tool {
        TOOL_GET_PROJECT => Some("project.view"),
        TOOL_GET_CAPTIONS => Some("captions.export"),
        TOOL_BEGIN_EDIT => Some("edit.begin"),
        TOOL_APPLY_OPS => Some("edit.apply_ops"),
        TOOL_REVIEW_EDIT => Some("edit.review"),
        TOOL_DISCARD_EDIT => Some("edit.discard"),
        TOOL_HISTORY_STATUS => Some("history.status"),
        TOOL_CAPABILITIES => Some("app.capabilities"),
        _ => None,
    }
}

/// 实际进入网关的命令白名单（供 Tauri 适配层做二次防线）。
pub const BUILTIN_AI_COMMANDS: &[&str] = &[
    "app.capabilities",
    "project.view",
    "captions.export",
    "edit.begin",
    "edit.apply_ops",
    "edit.review",
    "edit.discard",
    "history.status",
];

pub fn builtin_tools() -> Vec<ToolSpec> {
    let project_id = json!({
        "type": "string",
        "description": "工程 ID（projectId，形如 prj_...）"
    });
    vec![
        ToolSpec {
            name: TOOL_GET_PROJECT,
            description: "读取当前工程完整视图：sources、tracks/clips（含 clipId、sourceInTick/sourceOutTick/timelineStartTick、speed、volume、linkGroup）、captions、captionStyle、settings、transcript 与时间线总时长。编辑前必须先调用。",
            parameters: json!({
                "type": "object",
                "properties": { "projectId": project_id },
                "required": ["projectId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_GET_CAPTIONS,
            description: "把当前工程的字幕/文稿导出为紧凑的 AI Markdown（带时间码与 source 标记），适合通读并规划字幕修改。",
            parameters: json!({
                "type": "object",
                "properties": {
                    "projectId": project_id,
                    "format": { "type": "string", "enum": ["aiMarkdown", "md", "txt", "srt"], "description": "默认 aiMarkdown" },
                    "scope": { "type": "string", "enum": ["all", "export"], "description": "默认 export" }
                },
                "required": ["projectId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_BEGIN_EDIT,
            description: "开启一个编辑草稿会话（不会改动工程）。返回 sessionId，后续 apply_ops/review_edit/discard_edit 都使用它。可选 baseRevision 防止覆盖用户刚做的修改。",
            parameters: json!({
                "type": "object",
                "properties": {
                    "projectId": project_id,
                    "baseRevision": { "type": "integer", "description": "可选：读取工程时的 revision" }
                },
                "required": ["projectId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_APPLY_OPS,
            description: "把一组 EditOp 应用到草稿会话（仍不会改工程）。整批原子执行，任何一条失败整批回滚。时间单位是 tick：1 秒 = 254016000 tick。",
            parameters: json!({
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string" },
                    "ops": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "op": {
                                    "type": "string",
                                    "enum": [
                                        "timeline.split",
                                        "timeline.remove_clips",
                                        "timeline.move",
                                        "timeline.remove_source_ranges",
                                        "timeline.set_export_range",
                                        "clip.set_speed",
                                        "clip.set_volume",
                                        "sequence.set_fades",
                                        "project.set_aspect",
                                        "project.set_quality",
                                        "project.set_blurred_background",
                                        "captions.add",
                                        "captions.update",
                                        "captions.delete",
                                        "captions.replace_all",
                                        "captions.set_style"
                                    ]
                                }
                            },
                            "required": ["op"]
                        }
                    }
                },
                "required": ["sessionId", "ops"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_REVIEW_EDIT,
            description: "审阅草稿会话相对工程的变更清单（摘要、受影响范围、警告、是否可应用），不会应用。",
            parameters: json!({
                "type": "object",
                "properties": { "sessionId": { "type": "string" } },
                "required": ["sessionId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_DISCARD_EDIT,
            description: "丢弃草稿会话（不修改工程）。",
            parameters: json!({
                "type": "object",
                "properties": { "sessionId": { "type": "string" } },
                "required": ["sessionId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_HISTORY_STATUS,
            description: "查看工程撤销/重做栈状态与 revision。",
            parameters: json!({
                "type": "object",
                "properties": { "projectId": project_id },
                "required": ["projectId"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TOOL_CAPABILITIES,
            description: "获取 ClipScribe 网关能力与命令清单（含访问级别）。",
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_maps_to_whitelisted_read_or_draft_command() {
        for tool in builtin_tools() {
            let command = gateway_command_for_tool(tool.name).expect("mapped");
            assert!(BUILTIN_AI_COMMANDS.contains(&command), "{command} not whitelisted");
            assert_ne!(command, "edit.apply");
            assert_ne!(command, "export.submit");
            assert_ne!(command, "settings.update");
        }
        assert!(gateway_command_for_tool("edit.apply").is_none());
        assert!(gateway_command_for_tool("unknown").is_none());
    }

    #[test]
    fn tool_wire_shape_matches_openai_function_schema() {
        let wire = builtin_tools()[0].wire();
        assert_eq!(wire["type"], "function");
        assert!(wire["function"]["name"].is_string());
        assert_eq!(wire["function"]["parameters"]["type"], "object");
    }
}