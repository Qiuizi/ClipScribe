//! 命令层：网关信封、命令元数据、参数校验与操作执行。
//!
//! UI、内置 AI、外部 MCP 与测试最终都通过这里的 `GatewayRequest` 进入应用服务。

use clipscribe_domain::{AppError, Result};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct GatewayRequest {
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default)]
    pub payload: Value,
}

impl GatewayRequest {
    pub fn new(command: impl Into<String>, payload: Value) -> Self {
        Self {
            command: command.into(),
            request_id: None,
            payload,
        }
    }

    /// 按命令参数类型反序列化 `payload`；失败时给出统一的中文参数错误。
    pub fn parse_payload<T: DeserializeOwned>(&self) -> Result<T> {
        serde_json::from_value::<T>(self.payload.clone()).map_err(|e| {
            AppError::invalid(format!("命令 {} 参数不正确：{e}", self.command))
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct GatewayResponse {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

impl GatewayResponse {
    pub fn ok(data: Value) -> Self {
        Self {
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn err(error: AppError) -> Self {
        Self {
            ok: false,
            data: None,
            error: Some(error),
        }
    }

    /// 反序列化成功分支的数据，失败时返回类型化的参数错误。
    pub fn into_result(self) -> Result<Value> {
        if self.ok {
            Ok(self.data.unwrap_or(Value::Null))
        } else {
            Err(self
                .error
                .unwrap_or_else(|| AppError::internal("网关返回失败但缺少错误详情")))
        }
    }
}

/// 命令权限级别，和 `SessionReview` / MCP 工具过滤共用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    Read,
    Draft,
    Commit,
    SideEffect,
    Forbidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Ui,
    BuiltinAi,
    ExternalMcp,
    Cli,
    Test,
}

/// 命令元数据：给 UI 命令面板、内置 AI 与外部 MCP 工具列表共用同一份来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CommandSpec {
    pub name: &'static str,
    pub access: Access,
    pub description: &'static str,
}

/// 当前已经接入 AppService 的命令清单（未实现的命令不会出现在这里，避免 AI 误调用）。
pub const COMMAND_SPECS: &[CommandSpec] = &[
    CommandSpec { name: "app.capabilities", access: Access::Read, description: "列出当前可调用的命令及权限级别" },
    CommandSpec { name: "app.diagnostics", access: Access::Read, description: "检测 FFmpeg、whisper-cli 与 Whisper 模型的真实可用性及版本，用于首次启动引导" },
    CommandSpec { name: "app.sample_project", access: Access::SideEffect, description: "生成（首次）并打开内置示例工程：18 秒示例短片、字幕转写与四段切分，可一键体验全部功能" },
    CommandSpec { name: "project.create", access: Access::Commit, description: "新建空工程并放入当前会话注册表" },
    CommandSpec { name: "project.open", access: Access::Read, description: "打开 v1/v2 项目文件（v1 自动迁移为 v2）" },
    CommandSpec { name: "project.view", access: Access::Read, description: "读取工程只读视图、时长与警告" },
    CommandSpec { name: "project.save", access: Access::SideEffect, description: "保存工程到当前路径或指定路径（原子写入并保留 .bak）" },
    CommandSpec { name: "project.save_as", access: Access::SideEffect, description: "另存为新路径并设为当前路径" },
    CommandSpec { name: "project.autosave", access: Access::SideEffect, description: "把工程写入 v3 自动保存目录" },
    CommandSpec { name: "project.recover", access: Access::Read, description: "从自动保存恢复工程到注册表" },
    CommandSpec { name: "edit.begin", access: Access::Draft, description: "以当前 revision 为基线开启编辑会话" },
    CommandSpec { name: "edit.apply_ops", access: Access::Draft, description: "在会话草稿上事务性试排一组编辑操作" },
    CommandSpec { name: "edit.review", access: Access::Read, description: "审阅会话草稿相对基线的差异与警告" },
    CommandSpec { name: "edit.apply", access: Access::Commit, description: "把会话草稿提交到正式工程并记入历史" },
    CommandSpec { name: "edit.discard", access: Access::Commit, description: "丢弃编辑会话，不修改正式工程" },
    CommandSpec { name: "history.undo", access: Access::Commit, description: "撤销上一次已提交的修改" },
    CommandSpec { name: "history.redo", access: Access::Commit, description: "重做上一次被撤销的修改" },
    CommandSpec { name: "history.status", access: Access::Read, description: "查看撤销/重做深度与当前 revision" },
    CommandSpec { name: "timeline.add_broll", access: Access::Commit, description: "导入 B-roll 或画中画素材到辅助视频轨，默认 4 秒、可指定叠加几何" },
    CommandSpec { name: "timeline.add_music", access: Access::Commit, description: "导入背景音乐/音效到辅助音频轨，自动设置音量淡入淡出并支持人声闪避" },
    CommandSpec { name: "highlights.suggest", access: Access::Read, description: "基于字幕/转写给出 3–5 个 12–60 秒的高光候选及评分、标题与封面文案" },
    CommandSpec { name: "highlights.create", access: Access::SideEffect, description: "把高光候选生成为独立竖屏成片子工程（自动清理停顿/口癖/重录与短语字幕）并落盘" },
    CommandSpec { name: "export.render", access: Access::SideEffect, description: "按当前工程快照同步渲染导出成片（mp4/mp3/m4a/wav），原子落盘并探测校验" },
    CommandSpec { name: "export.submit", access: Access::SideEffect, description: "提交后台导出任务并立即返回 taskId；进度与结果通过任务事件通知" },
    CommandSpec { name: "project.close", access: Access::Commit, description: "关闭已打开工程并释放其编辑会话（不自动保存）" },
    CommandSpec { name: "project.recent", access: Access::Read, description: "读取最近打开/保存的工程列表（最多 8 条）" },
    CommandSpec { name: "project.summary", access: Access::Read, description: "返回工程的结构化与文本摘要，供 AI 与命令面板快速了解项目" },
    CommandSpec { name: "media.probe", access: Access::Read, description: "使用内置 FFmpeg 探测媒体时长、分辨率、音轨与编码信息" },
    CommandSpec { name: "media.waveform", access: Access::Read, description: "读取音频波形峰值桶（默认 512 桶），用于时间线与素材预览" },
    CommandSpec { name: "media.inspect", access: Access::Read, description: "离线分析素材的镜头切换、静音区间、响度与缩略图，供 AI 与界面理解内容" },
    CommandSpec { name: "preview.plan", access: Access::Read, description: "只读推导当前时间点的预览层计划（画幅、活跃视频/音频层、字幕、分片与缓存键）" },
    CommandSpec { name: "preview.prepare", access: Access::Read, description: "生成或命中当前分片的低清合成代理预览（B-roll/画中画/转场/字幕/混音与导出一致）；不可用时返回 fallback，不修改工程" },
    CommandSpec { name: "media.filmstrip", access: Access::Read, description: "只读抽帧：对指定素材或成片均匀抽 1–12 帧并拼成联系表，返回带时间点的帧路径与摘要，供 Agent 审片" },
    CommandSpec { name: "render.capture", access: Access::Read, description: "只读抽帧：抓取工程在指定时间线时刻（或成片指定时刻）的单帧画面并落盘到 qa-cache，不修改工程" },
    CommandSpec { name: "render.check", access: Access::Read, description: "只读审片自检：检查空轨道、字幕溢出、时长偏差，以及成片的黑场、长静音、音频削波与响度偏差，返回结构化 RenderReport" },
    CommandSpec { name: "ai.skills", access: Access::Read, description: "列出内置可复用剪辑 Skills（口播精剪、访谈高光、教程切片、旅行 Vlog）" },
    CommandSpec { name: "captions.import_srt", access: Access::Commit, description: "读取 SRT 文本或文件并整体替换工程字幕（一次可撤销提交）" },
    CommandSpec { name: "captions.export", access: Access::Read, description: "按格式导出字幕/文稿（txt/srt/md/aiMarkdown），可选写入目标文件" },
    CommandSpec { name: "settings.get", access: Access::Read, description: "读取应用设置（密钥以占位符返回，不暴露明文或旧密文）" },
    CommandSpec { name: "settings.update", access: Access::Commit, description: "原子更新非密钥设置字段；明文 API Key 写入会被拒绝" },
    CommandSpec { name: "task.status", access: Access::Read, description: "查询单个后台任务的状态、进度、错误与结果" },
    CommandSpec { name: "task.list", access: Access::Read, description: "列出本次运行中的全部后台任务" },
    CommandSpec { name: "task.cancel", access: Access::Commit, description: "协作式取消排队/运行中的导出或转写任务" },
    CommandSpec { name: "asr.start", access: Access::SideEffect, description: "启动本地 whisper.cpp 转写任务；完成后自动写入 transcript 与字幕（一次可撤销提交）" },
    CommandSpec { name: "asr.cancel", access: Access::Commit, description: "取消指定或当前运行中的转写任务" },
];

/// 按名称查找命令元数据。
pub fn command_spec(name: &str) -> Option<&'static CommandSpec> {
    COMMAND_SPECS.iter().find(|spec| spec.name == name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ErrorCode;

    #[test]
    fn gateway_envelope_matches_wire_shape() {
        let ok = GatewayResponse::ok(serde_json::json!({"revision": 1}));
        let value = serde_json::to_value(&ok).unwrap();
        assert_eq!(value["ok"], true);
        assert_eq!(value["data"]["revision"], 1);
        assert!(value.get("error").is_none());

        let err = GatewayResponse::err(AppError::new(ErrorCode::StaleRevision, "过期"));
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["ok"], false);
        assert_eq!(value["error"]["code"], "STALE_REVISION");
        assert!(value.get("data").is_none());
    }

    #[test]
    fn request_roundtrip_preserves_defaults() {
        let request: GatewayRequest = serde_json::from_value(serde_json::json!({
            "command": "history.undo",
            "payload": {"projectId": "prj_1"}
        }))
        .unwrap();
        assert_eq!(request.command, "history.undo");
        assert!(request.request_id.is_none());
        assert_eq!(request.payload["projectId"], "prj_1");
    }

    #[test]
    fn catalog_contains_milestone_one_commands_and_is_unique() {
        let mut names = std::collections::HashSet::new();
        for spec in COMMAND_SPECS {
            assert!(names.insert(spec.name), "duplicate command {}", spec.name);
            assert!(!spec.description.is_empty());
        }
        assert_eq!(command_spec("edit.apply").unwrap().access, Access::Commit);
        assert_eq!(command_spec("edit.review").unwrap().access, Access::Read);
        assert!(command_spec("edit.unknown").is_none());
    }

    #[test]
    fn parse_payload_reports_command_name_on_bad_shape() {
        let req = GatewayRequest::new("edit.begin", serde_json::json!({ "wrong": 1 }));
        #[derive(Debug, Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Payload {
            #[allow(dead_code)]
            project_id: String,
        }
        let err = req.parse_payload::<Payload>().unwrap_err();
        assert!(err.message.contains("edit.begin"));
        assert!(err.message.contains("projectId"));
    }
}