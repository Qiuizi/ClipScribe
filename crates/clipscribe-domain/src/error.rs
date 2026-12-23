use serde::{Deserialize, Serialize};
use std::fmt;

/// 稳定错误码。前端、AI 工具与 MCP 只依赖这些 code，不解析中文 message。
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    // 会话与并发
    StaleRevision,
    SessionNotFound,
    SessionExpired,
    SessionLimitReached,
    SessionNotEditable,
    // 参数与领域不变量
    InvalidArgument,
    InvariantViolation,
    ClipNotFound,
    TrackNotFound,
    SourceNotFound,
    CaptionNotFound,
    ProjectNotFound,
    MinDuration,
    EmptySequence,
    UnsupportedMultiSource,
    UnsupportedCommand,
    NotSupported,
    // 文件与媒体
    PathNotAllowed,
    FileStale,
    UnsupportedMedia,
    Io,
    Ffmpeg,
    Asr,
    Ai,
    RenderVerify,
    Cancelled,
    // 兜底
    NotImplemented,
    Internal,
}

impl ErrorCode {
    /// 对外的稳定前缀码，例如 `E_STALE_REVISION`。
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaleRevision => "E_STALE_REVISION",
            Self::SessionNotFound => "E_SESSION_NOT_FOUND",
            Self::SessionExpired => "E_SESSION_EXPIRED",
            Self::SessionLimitReached => "E_SESSION_LIMIT_REACHED",
            Self::SessionNotEditable => "E_SESSION_NOT_EDITABLE",
            Self::InvalidArgument => "E_INVALID_ARGUMENT",
            Self::InvariantViolation => "E_INVARIANT_VIOLATION",
            Self::ClipNotFound => "E_CLIP_NOT_FOUND",
            Self::TrackNotFound => "E_TRACK_NOT_FOUND",
            Self::SourceNotFound => "E_SOURCE_NOT_FOUND",
            Self::CaptionNotFound => "E_CAPTION_NOT_FOUND",
            Self::ProjectNotFound => "E_PROJECT_NOT_FOUND",
            Self::MinDuration => "E_MIN_DURATION",
            Self::EmptySequence => "E_EMPTY_SEQUENCE",
            Self::UnsupportedMultiSource => "E_UNSUPPORTED_MULTI_SOURCE",
            Self::UnsupportedCommand => "E_UNSUPPORTED_COMMAND",
            Self::NotSupported => "E_NOT_SUPPORTED",
            Self::PathNotAllowed => "E_PATH_NOT_ALLOWED",
            Self::FileStale => "E_FILE_STALE",
            Self::UnsupportedMedia => "E_UNSUPPORTED_MEDIA",
            Self::Io => "E_IO",
            Self::Ffmpeg => "E_FFMPEG",
            Self::Asr => "E_ASR",
            Self::Ai => "E_AI",
            Self::RenderVerify => "E_RENDER_VERIFY",
            Self::Cancelled => "E_CANCELLED",
            Self::NotImplemented => "E_NOT_IMPLEMENTED",
            Self::Internal => "E_INTERNAL",
        }
    }

    /// 同一错误再次提交是否可能成功（用于回执与 AI 重试策略）。
    pub const fn retryable(self) -> bool {
        matches!(self, Self::FileStale | Self::Ffmpeg | Self::Io | Self::Asr | Self::Ai)
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 应用统一错误。序列化进网关响应时由 `code`、`message`、`hint`、`retryable`、`details` 组成。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(default)]
    pub retryable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            hint: None,
            retryable: code.retryable(),
            details: None,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Internal, message)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        Self::new(ErrorCode::Io, value.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(value: serde_json::Error) -> Self {
        Self::new(ErrorCode::InvalidArgument, format!("JSON 解析失败：{value}"))
    }
}

pub type Result<T> = std::result::Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_serializes_with_stable_fields() {
        let err = AppError::new(ErrorCode::StaleRevision, "草稿已过期").with_hint("重新打开审阅");
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["code"], "STALE_REVISION");
        assert_eq!(value["message"], "草稿已过期");
        assert_eq!(value["hint"], "重新打开审阅");
        assert_eq!(value["retryable"], false);
        assert!(value.get("details").is_none());
        assert_eq!(err.code.as_str(), "E_STALE_REVISION");
    }

    #[test]
    fn retryable_is_derived_from_code() {
        assert!(AppError::new(ErrorCode::FileStale, "x").retryable);
        assert!(!AppError::new(ErrorCode::PathNotAllowed, "x").retryable);
    }
}