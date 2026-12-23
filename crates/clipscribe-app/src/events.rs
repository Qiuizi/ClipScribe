//! 应用事件出口：应用服务不依赖 Tauri，通过该 trait 把任务进度与工程变更推给桌面端。

use crate::tasks::TaskInfo;
use clipscribe_domain::ids::ProjectId;

pub trait EventSink: Send + Sync {
    /// 任务创建、开始、进度变化或结束。实现方应全量发送 `TaskInfo`，便于前端直接替换。
    fn task_updated(&self, task: &TaskInfo);
    /// 工程正式状态发生变化（提交编辑、撤销、重做、导入字幕等）或从注册表移除。
    fn project_changed(&self, project_id: &ProjectId, revision: u64, reason: &str);
}