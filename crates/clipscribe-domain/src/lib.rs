//! 领域层：纯数据模型、时间、不变量与迁移规则。
//!
//! 本 crate 不依赖文件系统、FFmpeg、Tauri 或时钟；所有外部影响通过参数或 trait 注入。

pub mod error;
pub mod ids;
pub mod invariants;
pub mod migration;
pub mod ops;
pub mod project;
pub mod time;
pub mod timeline;
pub mod view;
pub mod warning;

pub use error::{AppError, ErrorCode, Result};
pub use ops::{apply_op, EditOp, OpEffect};
pub use project::ProjectV2;
pub use view::ProjectView;