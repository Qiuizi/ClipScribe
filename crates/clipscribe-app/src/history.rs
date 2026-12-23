//! 快照式撤销/重做历史。
//!
//! 每次成功提交（一批编辑操作）记录一个完整工程快照；上限为 `HISTORY_LIMIT` 步。
//! 快照中不保存 revision 语义：恢复时由调用方生成新的 revision 与 updatedAt。

use clipscribe_domain::project::ProjectV2;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use ts_rs::TS;

/// 最多可撤销的步数；超过后丢弃最旧的快照。
pub const HISTORY_LIMIT: usize = 100;

#[derive(Debug, Clone)]
struct Snapshot {
    state: ProjectV2,
    /// 进入该快照的操作摘要（基线快照为“初始状态”）。
    summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatus {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_depth: usize,
    pub redo_depth: usize,
    pub limit: usize,
}

#[derive(Debug, Clone)]
pub struct UndoOutcome {
    pub snapshot: ProjectV2,
    /// 被撤销的那一步的摘要。
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct RedoOutcome {
    pub snapshot: ProjectV2,
    /// 被重做的那一步的摘要。
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct History {
    snapshots: VecDeque<Snapshot>,
    cursor: usize,
    limit: usize,
}

impl History {
    /// 以给定状态作为基线（不可再撤销）。
    pub fn new(initial: &ProjectV2) -> Self {
        Self::with_limit(initial, HISTORY_LIMIT)
    }

    pub fn with_limit(initial: &ProjectV2, limit: usize) -> Self {
        let limit = limit.max(1);
        let mut snapshots = VecDeque::new();
        snapshots.push_back(Snapshot {
            state: initial.clone(),
            summary: "初始状态".to_owned(),
        });
        Self {
            snapshots,
            cursor: 0,
            limit,
        }
    }

    /// 记录一次已提交的修改，并丢弃当前光标之后的重做分支。
    pub fn record(&mut self, state: &ProjectV2, summary: impl Into<String>) {
        while self.snapshots.len() > self.cursor + 1 {
            self.snapshots.pop_back();
        }
        self.snapshots.push_back(Snapshot {
            state: state.clone(),
            summary: summary.into(),
        });
        while self.snapshots.len() > self.limit + 1 {
            self.snapshots.pop_front();
        }
        self.cursor = self.snapshots.len().saturating_sub(1);
    }

    pub fn can_undo(&self) -> bool {
        self.cursor > 0
    }

    pub fn can_redo(&self) -> bool {
        self.cursor + 1 < self.snapshots.len()
    }

    pub fn status(&self) -> HistoryStatus {
        HistoryStatus {
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            undo_depth: self.cursor,
            redo_depth: self.snapshots.len().saturating_sub(self.cursor + 1),
            limit: self.limit,
        }
    }

    /// 当前快照内容（用于测试/诊断；正常编辑请读取 ProjectSlot.project）。
    pub fn current(&self) -> &ProjectV2 {
        &self.snapshots[self.cursor].state
    }

    pub fn undo(&mut self) -> Option<UndoOutcome> {
        if !self.can_undo() {
            return None;
        }
        let undone = self.snapshots.get(self.cursor)?;
        let summary = undone.summary.clone();
        self.cursor -= 1;
        let snapshot = self.snapshots[self.cursor].state.clone();
        Some(UndoOutcome { snapshot, summary })
    }

    pub fn redo(&mut self) -> Option<RedoOutcome> {
        if !self.can_redo() {
            return None;
        }
        self.cursor += 1;
        let snapshot_at = self.snapshots.get(self.cursor)?;
        let summary = snapshot_at.summary.clone();
        let snapshot = snapshot_at.state.clone();
        Some(RedoOutcome { snapshot, summary })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::ProjectId;

    fn state(name: &str) -> ProjectV2 {
        ProjectV2::empty(ProjectId::new("prj_h"), name, "2026-12-23T00:00:00Z")
    }

    #[test]
    fn undo_redo_roundtrip_and_status() {
        let base = state("v0");
        let mut h = History::new(&base);
        assert!(!h.can_undo());
        assert!(!h.can_redo());
        assert!(h.undo().is_none());
        assert!(h.redo().is_none());

        h.record(&state("v1"), "第一步");
        h.record(&state("v2"), "第二步");
        let st = h.status();
        assert_eq!(st.undo_depth, 2);
        assert_eq!(st.redo_depth, 0);
        assert_eq!(st.limit, HISTORY_LIMIT);

        let u = h.undo().unwrap();
        assert_eq!(u.snapshot.name, "v1");
        assert_eq!(u.summary, "第二步");
        assert_eq!(h.status().redo_depth, 1);
        let u = h.undo().unwrap();
        assert_eq!(u.snapshot.name, "v0");
        assert_eq!(u.summary, "第一步");
        assert!(!h.can_undo());

        let r = h.redo().unwrap();
        assert_eq!(r.snapshot.name, "v1");
        assert_eq!(r.summary, "第一步");
        let r = h.redo().unwrap();
        assert_eq!(r.snapshot.name, "v2");
        assert_eq!(r.summary, "第二步");
        assert!(!h.can_redo());
    }

    #[test]
    fn record_after_undo_drops_redo_branch() {
        let mut h = History::new(&state("v0"));
        h.record(&state("v1"), "A");
        h.record(&state("v2"), "B");
        h.undo().unwrap(); // 回到 v1，redo 分支 B 可见
        assert!(h.can_redo());
        h.record(&state("v3"), "C");
        assert!(!h.can_redo());
        assert_eq!(h.status().undo_depth, 2);
        assert_eq!(h.current().name, "v3");
        assert_eq!(h.undo().unwrap().snapshot.name, "v1");
    }

    #[test]
    fn history_is_capped_at_limit() {
        let mut h = History::with_limit(&state("v0"), 3);
        for i in 1..=5 {
            h.record(&state(&format!("v{i}")), format!("step {i}"));
        }
        let st = h.status();
        assert_eq!(st.undo_depth, 3);
        assert_eq!(st.limit, 3);
        assert_eq!(h.current().name, "v5");
        assert_eq!(h.undo().unwrap().snapshot.name, "v4");
        assert_eq!(h.undo().unwrap().snapshot.name, "v3");
        assert_eq!(h.undo().unwrap().snapshot.name, "v2");
        assert!(!h.can_undo());
    }

    #[test]
    fn default_limit_is_one_hundred() {
        let mut h = History::new(&state("v0"));
        for i in 1..=120 {
            h.record(&state(&format!("v{i}")), format!("step {i}"));
        }
        assert_eq!(h.status().undo_depth, 100);
        assert_eq!(h.status().limit, 100);
    }
}