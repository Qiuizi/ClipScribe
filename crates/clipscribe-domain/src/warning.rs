use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 非阻断提示。警告不改变工程数据，由视图或迁移结果返回给调用方。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: String,
    pub message: String,
}

impl Warning {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

pub mod codes {
    pub const W_SOURCE_MISSING: &str = "W_SOURCE_MISSING";
    pub const W_SOURCE_DURATION_UNKNOWN: &str = "W_SOURCE_DURATION_UNKNOWN";
    pub const W_EMPTY_SEQUENCE: &str = "W_EMPTY_SEQUENCE";
    pub const W_CAPTION_OUT_OF_BOUNDS: &str = "W_CAPTION_OUT_OF_BOUNDS";
    pub const W_CAPTION_EMPTY_TEXT: &str = "W_CAPTION_EMPTY_TEXT";
    pub const W_CAPTION_CLIPPED: &str = "W_CAPTION_CLIPPED";
}