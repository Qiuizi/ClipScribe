use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use ts_rs::TS;

/// ID 生成端口；测试可注入确定序列，生产实现可用轻量可排序 ID 或替换为 UUID v7。
pub trait IdGen: Send + Sync {
    fn next(&self, prefix: &str) -> String;
}

macro_rules! string_id {
    ($name:ident) => {
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
        #[ts(export)]
        #[serde(transparent)]
        pub struct $name(pub String);

        impl $name {
            pub fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl From<String> for $name {
            fn from(value: String) -> Self {
                Self(value)
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                Self(value.to_owned())
            }
        }
    };
}

string_id!(ProjectId);
string_id!(SourceId);
string_id!(TrackId);
string_id!(ClipId);
string_id!(CaptionId);
string_id!(SessionId);

/// 固定前缀的快捷生成器。
pub const PREFIX_PROJECT: &str = "prj";
pub const PREFIX_SOURCE: &str = "src";
pub const PREFIX_TRACK: &str = "trk";
pub const PREFIX_CLIP: &str = "clp";
pub const PREFIX_CAPTION: &str = "cap";
pub const PREFIX_LINK_GROUP: &str = "lg";
pub const PREFIX_SESSION: &str = "es";

/// 确定性 ID 生成器：同一个前缀独立计数，适合快照测试与黄金用例。
#[derive(Debug, Default)]
pub struct SeqIdGen {
    counters: Mutex<HashMap<String, u64>>,
}

impl SeqIdGen {
    pub fn new() -> Self {
        Self::default()
    }
}

impl IdGen for SeqIdGen {
    fn next(&self, prefix: &str) -> String {
        let mut counters = self.counters.lock().unwrap_or_else(|e| e.into_inner());
        let counter = counters.entry(prefix.to_owned()).or_insert(0);
        *counter += 1;
        format!("{prefix}_{:04}", *counter)
    }
}

/// 轻量可排序 ID：毫秒时间戳 + 进程号低位 + 进程内单调计数。
///
/// 不依赖额外随机库；同一工程内的唯一性由单调计数保证，跨进程碰撞概率可忽略。
pub struct StdIdGen {
    seed: u128,
    pid_part: u64,
    counter: AtomicU64,
}

impl Default for StdIdGen {
    fn default() -> Self {
        Self::new()
    }
}

impl StdIdGen {
    pub fn new() -> Self {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let pid_part = (std::process::id() as u64) & 0xffff;
        Self {
            seed: millis,
            pid_part,
            counter: AtomicU64::new(0),
        }
    }
}

impl IdGen for StdIdGen {
    fn next(&self, prefix: &str) -> String {
        let counter = self.counter.fetch_add(1, Ordering::Relaxed) & 0xffff_ffff;
        format!(
            "{prefix}_{:x}_{:04x}_{:08x}",
            self.seed, self.pid_part, counter
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sequential_ids_are_deterministic_and_prefix_isolated() {
        let ids = SeqIdGen::new();
        assert_eq!(ids.next(PREFIX_CLIP), "clp_0001");
        assert_eq!(ids.next(PREFIX_CAPTION), "cap_0001");
        assert_eq!(ids.next(PREFIX_CLIP), "clp_0002");
    }

    #[test]
    fn std_ids_are_unique_and_keep_prefix() {
        let ids = StdIdGen::new();
        let a = ids.next(PREFIX_SOURCE);
        let b = ids.next(PREFIX_SOURCE);
        assert!(a.starts_with("src_"));
        assert!(b.starts_with("src_"));
        assert_ne!(a, b);
    }
}