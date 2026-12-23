//! 最近项目列表：沿用旧 `recent.json` 字段（`path/name/savedAt`），最多 8 条。

use clipscribe_domain::{AppError, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const RECENT_FILE: &str = "recent.json";
pub const MAX_RECENT: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    pub saved_at: String,
}

pub fn recent_path(data_dir: &Path) -> PathBuf {
    data_dir.join(RECENT_FILE)
}

/// 读取最近项目；文件缺失或损坏返回空列表。
pub fn load_recent(data_dir: &Path) -> Vec<RecentProject> {
    let Ok(text) = std::fs::read_to_string(recent_path(data_dir)) else {
        return Vec::new();
    };
    let Ok(mut list) = serde_json::from_str::<Vec<RecentProject>>(&text) else {
        return Vec::new();
    };
    list.retain(|entry| !entry.path.trim().is_empty());
    list.truncate(MAX_RECENT);
    list
}

/// 把项目置顶到最近列表并写回；同一路径去重，超出 8 条丢弃最旧。
pub fn touch_recent(
    data_dir: &Path,
    path: &Path,
    name: &str,
    saved_at: &str,
) -> Result<Vec<RecentProject>> {
    let path_text = path.to_string_lossy().into_owned();
    if path_text.trim().is_empty() {
        return Err(AppError::invalid("最近项目路径不能为空"));
    }
    let mut list = load_recent(data_dir);
    list.retain(|entry| entry.path != path_text);
    list.insert(
        0,
        RecentProject {
            path: path_text,
            name: if name.trim().is_empty() {
                "未命名项目".to_owned()
            } else {
                name.trim().to_owned()
            },
            saved_at: saved_at.to_owned(),
        },
    );
    list.truncate(MAX_RECENT);
    let mut text = serde_json::to_string_pretty(&list)
        .map_err(|e| AppError::new(ErrorCode::Internal, format!("序列化最近项目失败：{e}")))?;
    text.push('\n');
    std::fs::create_dir_all(data_dir)?;
    crate::write_atomic_raw(&recent_path(data_dir), text.as_bytes())?;
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touch_dedupes_and_caps_at_eight() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..10 {
            touch_recent(
                dir.path(),
                Path::new(&format!("D:/media/p{i}.clipscribe.json")),
                &format!("项目 {i}"),
                "2026-12-23T00:00:00Z",
            )
            .unwrap();
        }
        let list = load_recent(dir.path());
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0].path, "D:/media/p9.clipscribe.json");

        // 再次打开已有路径 → 去重置顶，不增加长度
        let list = touch_recent(
            dir.path(),
            Path::new("D:/media/p5.clipscribe.json"),
            "改名项目",
            "2026-12-23T00:00:01Z",
        )
        .unwrap();
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0].path, "D:/media/p5.clipscribe.json");
        assert_eq!(list[0].name, "改名项目");
        assert_eq!(list.iter().filter(|e| e.path == list[0].path).count(), 1);
    }

    #[test]
    fn damaged_recent_file_is_treated_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(recent_path(dir.path()), "{not json").unwrap();
        assert!(load_recent(dir.path()).is_empty());
    }
}