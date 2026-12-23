//! 后台任务注册表：导出、ASR 等长任务的状态、进度与协作式取消。
//!
//! 任务状态由工作线程更新；`cancel` 只置取消标志并立即把任务标为 Cancelled，
//! 工作线程随后因取消而结束时不会再覆盖终态。

use crate::events::EventSink;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum TaskKind {
    Export,
    Asr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl TaskStatus {
    fn is_terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TaskInfo {
    pub id: String,
    pub kind: TaskKind,
    pub status: TaskStatus,
    pub progress: u8,
    pub stage: String,
    pub created_at: String,
    pub updated_at: String,
    pub error: Option<AppError>,
    pub result: Option<Value>,
}

struct TaskEntry {
    info: TaskInfo,
    cancel: Arc<AtomicBool>,
}

/// 线程安全的任务表；`Arc` 克隆可随工作线程移动。
#[derive(Clone, Default)]
pub struct TaskRegistry {
    inner: Arc<Mutex<HashMap<String, TaskEntry>>>,
    next: Arc<AtomicU64>,
}

fn now() -> String {
    clipscribe_storage::clock::utc_now_iso8601()
}

fn emit(sink: &Option<Arc<dyn EventSink>>, info: &TaskInfo) {
    if let Some(sink) = sink {
        sink.task_updated(info);
    }
}

fn task_not_found(id: &str) -> AppError {
    AppError::new(ErrorCode::InvalidArgument, format!("找不到任务 {id}"))
        .with_hint("调用 task.list 查看当前任务")
}

fn task_number(id: &str) -> u64 {
    id.strip_prefix("task_")
        .and_then(|n| n.parse::<u64>().ok())
        .unwrap_or(0)
}

impl TaskRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// 新建排队任务，返回任务 id 与协作式取消标志。
    pub fn create(
        &self,
        kind: TaskKind,
        stage: &str,
        sink: Option<Arc<dyn EventSink>>,
    ) -> (String, Arc<AtomicBool>) {
        let seq = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let id = format!("task_{seq}");
        let timestamp = now();
        let info = TaskInfo {
            id: id.clone(),
            kind,
            status: TaskStatus::Queued,
            progress: 0,
            stage: stage.to_owned(),
            created_at: timestamp.clone(),
            updated_at: timestamp,
            error: None,
            result: None,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(
            id.clone(),
            TaskEntry {
                info: info.clone(),
                cancel: cancel.clone(),
            },
        );
        drop(guard);
        emit(&sink, &info);
        (id, cancel)
    }

    pub fn set_running(&self, id: &str, stage: &str, sink: Option<Arc<dyn EventSink>>) {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status != TaskStatus::Queued {
                return;
            }
            entry.info.status = TaskStatus::Running;
            entry.info.stage = stage.to_owned();
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    /// 只更新阶段文案（保持当前进度），用于“提取音频中”“识别中”等阶段切换。
    pub fn set_stage(&self, id: &str, stage: &str, sink: Option<Arc<dyn EventSink>>) {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status.is_terminal() || entry.info.stage == stage {
                return;
            }
            entry.info.stage = stage.to_owned();
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    /// 更新进度（0..=100）；状态已进入终态时忽略。
    pub fn set_progress(
        &self,
        id: &str,
        progress: u8,
        stage: Option<&str>,
        sink: Option<Arc<dyn EventSink>>,
    ) {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status.is_terminal() {
                return;
            }
            let next_progress = progress.min(100);
            let next_stage = stage.map(str::to_owned);
            let changed = entry.info.progress != next_progress
                || next_stage
                    .as_deref()
                    .map(|s| s != entry.info.stage)
                    .unwrap_or(false);
            if !changed {
                return;
            }
            entry.info.progress = next_progress;
            if let Some(stage) = next_stage {
                entry.info.stage = stage;
            }
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    /// 结束为成功；若已被取消则不覆盖终态。
    pub fn finish_ok(&self, id: &str, result: Value, sink: Option<Arc<dyn EventSink>>) {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status.is_terminal() {
                return;
            }
            entry.info.status = TaskStatus::Succeeded;
            entry.info.progress = 100;
            entry.info.stage = "已完成".to_owned();
            entry.info.error = None;
            entry.info.result = Some(result);
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    /// 结束时把 Cancelled 错误归一化为“已取消”；其他错误记为失败。
    pub fn finish_err(&self, id: &str, error: AppError, sink: Option<Arc<dyn EventSink>>) {
        if error.code == ErrorCode::Cancelled {
            self.finish_cancelled(id, sink);
            return;
        }
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status.is_terminal() {
                return;
            }
            entry.info.status = TaskStatus::Failed;
            entry.info.stage = "失败".to_owned();
            entry.info.error = Some(error);
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    pub fn finish_cancelled(&self, id: &str, sink: Option<Arc<dyn EventSink>>) {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(id) else {
                return;
            };
            if entry.info.status.is_terminal() {
                return;
            }
            entry.info.status = TaskStatus::Cancelled;
            entry.info.stage = "已取消".to_owned();
            entry.info.error = None;
            entry.info.result = None;
            entry.info.updated_at = now();
            entry.info.clone()
        };
        emit(&sink, &updated);
    }

    /// 请求取消任务：置取消标志并立即广播 Cancelled；对已取消任务幂等，对已完成/失败任务报参数错误。
    pub fn cancel(&self, id: &str, sink: Option<Arc<dyn EventSink>>) -> Result<TaskInfo> {
        let updated = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard.get_mut(id).ok_or_else(|| task_not_found(id))?;
            match entry.info.status {
                TaskStatus::Cancelled => return Ok(entry.info.clone()),
                TaskStatus::Succeeded | TaskStatus::Failed => {
                    return Err(AppError::invalid(format!(
                        "任务 {id} 已结束，无法取消"
                    )));
                }
                TaskStatus::Queued | TaskStatus::Running => {
                    entry.cancel.store(true, Ordering::SeqCst);
                    entry.info.status = TaskStatus::Cancelled;
                    entry.info.stage = "已取消".to_owned();
                    entry.info.error = None;
                    entry.info.result = None;
                    entry.info.updated_at = now();
                    entry.info.clone()
                }
            }
        };
        emit(&sink, &updated);
        Ok(updated)
    }

    pub fn status(&self, id: &str) -> Result<TaskInfo> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(id)
            .map(|entry| entry.info.clone())
            .ok_or_else(|| task_not_found(id))
    }

    /// 全部任务，按创建顺序排列。
    pub fn list(&self) -> Vec<TaskInfo> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut tasks: Vec<TaskInfo> = guard.values().map(|entry| entry.info.clone()).collect();
        drop(guard);
        tasks.sort_by_key(|t| task_number(&t.id));
        tasks
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex as StdMutex;

    #[derive(Default)]
    struct RecordingSink {
        tasks: StdMutex<Vec<TaskInfo>>,
    }

    impl EventSink for RecordingSink {
        fn task_updated(&self, task: &TaskInfo) {
            self.tasks.lock().unwrap().push(task.clone());
        }
        fn project_changed(&self, _: &clipscribe_domain::ids::ProjectId, _: u64, _: &str) {}
    }

    #[test]
    fn task_lifecycle_emits_progress_and_reaches_succeeded() {
        let registry = TaskRegistry::new();
        let sink = Arc::new(RecordingSink::default());
        let (id, cancel) = registry.create(TaskKind::Export, "排队中", Some(sink.clone()));
        assert!(!cancel.load(Ordering::SeqCst));
        registry.set_running(&id, "渲染中", Some(sink.clone()));
        registry.set_progress(&id, 10, None, Some(sink.clone()));
        registry.set_progress(&id, 10, None, Some(sink.clone())); // 重复进度不重复发事件
        registry.set_progress(&id, 55, Some("编码"), Some(sink.clone()));
        registry.finish_ok(&id, json!({"bytes": 123}), Some(sink.clone()));
        let info = registry.status(&id).unwrap();
        assert_eq!(info.status, TaskStatus::Succeeded);
        assert_eq!(info.progress, 100);
        assert_eq!(info.stage, "已完成");
        assert_eq!(info.result.unwrap()["bytes"], 123);
        let recorded = sink.tasks.lock().unwrap();
        // create + running + progress10 + progress55 + finish = 5 条
        assert_eq!(recorded.len(), 5);
        assert_eq!(recorded.last().unwrap().status, TaskStatus::Succeeded);
        // 终态后的进度被忽略，任务不可再取消
        drop(recorded);
        registry.set_progress(&id, 20, None, Some(sink.clone()));
        assert_eq!(registry.status(&id).unwrap().progress, 100);
        assert_eq!(
            registry.cancel(&id, Some(sink)).unwrap_err().code,
            ErrorCode::InvalidArgument
        );
    }

    #[test]
    fn cancel_sets_flag_marks_cancelled_and_worker_result_does_not_override() {
        let registry = TaskRegistry::new();
        let (id, cancel) = registry.create(TaskKind::Export, "排队中", None);
        registry.set_running(&id, "渲染中", None);
        let cancelled = registry.cancel(&id, None).unwrap();
        assert_eq!(cancelled.status, TaskStatus::Cancelled);
        assert!(cancel.load(Ordering::SeqCst));
        // 幂等
        assert_eq!(registry.cancel(&id, None).unwrap().status, TaskStatus::Cancelled);
        // 工作线程随后返回带取消错误的失败，不会覆盖 Cancelled
        registry.finish_err(
            &id,
            AppError::new(ErrorCode::Cancelled, "渲染已取消"),
            None,
        );
        let info = registry.status(&id).unwrap();
        assert_eq!(info.status, TaskStatus::Cancelled);
        assert!(info.error.is_none());
        assert!(info.result.is_none());
    }

    #[test]
    fn failure_and_list_ordering_are_reported() {
        let registry = TaskRegistry::new();
        let (a, _) = registry.create(TaskKind::Export, "排队中", None);
        let (b, _) = registry.create(TaskKind::Asr, "排队中", None);
        assert_eq!(a, "task_1");
        assert_eq!(b, "task_2");
        registry.finish_err(&a, AppError::invalid("坏参数"), None);
        let failed = registry.status(&a).unwrap();
        assert_eq!(failed.status, TaskStatus::Failed);
        assert_eq!(failed.error.unwrap().code, ErrorCode::InvalidArgument);
        let listed: Vec<String> = registry.list().into_iter().map(|t| t.id).collect();
        assert_eq!(listed, vec!["task_1", "task_2"]);
        assert_eq!(registry.status("task_404").unwrap_err().code, ErrorCode::InvalidArgument);
    }
}