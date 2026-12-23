use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 时间刻度：所有权威时间均以整数 tick 表示。
///
/// 254,016,000 可被 24/25/30/50/60 fps 以及 44.1kHz/48kHz 整除；
/// 仅在 FFmpeg 参数、v1 项目与 UI 展示边界转换为秒。
pub const TICKS_PER_SECOND: i64 = 254_016_000;
pub const TICKS_PER_MILLISECOND: i64 = TICKS_PER_SECOND / 1_000;

pub type Ticks = i64;

/// 旧剪辑模型的最短片段（0.05 秒）。
pub const MIN_SEGMENT_TICKS: Ticks = TICKS_PER_SECOND / 20;
/// 旧渲染函数实际接受的最短源片段（0.03 秒），只用于导出计划校验。
pub const MIN_RENDER_TICKS: Ticks = TICKS_PER_SECOND * 3 / 100;

/// 秒 -> tick。非有限数值返回 `None`。
pub fn from_secs_f64(seconds: f64) -> Option<Ticks> {
    if !seconds.is_finite() {
        return None;
    }
    let ticks = seconds * TICKS_PER_SECOND as f64;
    if ticks < i64::MIN as f64 || ticks > i64::MAX as f64 {
        return None;
    }
    Some(ticks.round() as Ticks)
}

/// 秒 -> tick，向下取整；仅用于对边界敏感的只读计算。
pub fn floor_secs(seconds: f64) -> Option<Ticks> {
    if !seconds.is_finite() {
        return None;
    }
    let ticks = seconds * TICKS_PER_SECOND as f64;
    if ticks < i64::MIN as f64 || ticks > i64::MAX as f64 {
        return None;
    }
    Some(ticks.floor() as Ticks)
}

/// tick -> 秒。用于 FFmpeg 参数和展示，不可再写回工程作为权威时间。
pub fn to_secs(ticks: Ticks) -> f64 {
    ticks as f64 / TICKS_PER_SECOND as f64
}

/// 按播放速度换算成片时间线时长（四舍五入到最近 tick）。
pub fn scaled_duration(source_duration: Ticks, speed: f64) -> Ticks {
    if source_duration <= 0 || !speed.is_finite() || speed <= 0.0 {
        return 0;
    }
    ((source_duration as f64) / speed).round() as Ticks
}

/// 无漂移的 `(a / b)` tick 除法，四舍五入；`b > 0`。
pub fn div_round(a: i128, b: i128) -> i64 {
    if b <= 0 {
        return 0;
    }
    let negative = a < 0;
    let magnitude = a.unsigned_abs();
    let divisor = b as u128;
    let rounded = (magnitude + divisor / 2) / divisor;
    let signed = if negative {
        -(rounded as i128)
    } else {
        rounded as i128
    };
    signed.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

/// 毫秒级时间码 `HH:MM:SS.mmm`（回执/日志用，不是工程存储格式）。
pub fn format_timecode(ticks: Ticks) -> String {
    let millis = ticks.max(0) / TICKS_PER_MILLISECOND;
    let h = millis / 3_600_000;
    let m = (millis / 60_000) % 60;
    let s = (millis / 1_000) % 60;
    format!("{h:02}:{m:02}:{s:02}.{:03}", millis % 1_000)
}

/// 序列化友好的时间范围（单位 tick）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TickRange {
    pub start_tick: Ticks,
    pub end_tick: Ticks,
}

impl TickRange {
    pub const fn new(start_tick: Ticks, end_tick: Ticks) -> Self {
        Self {
            start_tick,
            end_tick,
        }
    }

    pub const fn duration(&self) -> Ticks {
        self.end_tick - self.start_tick
    }

    pub const fn is_empty(&self) -> bool {
        self.end_tick <= self.start_tick
    }

    pub const fn contains(&self, tick: Ticks) -> bool {
        tick >= self.start_tick && tick < self.end_tick
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_base_divides_common_rates() {
        for fps in [24, 25, 30, 50, 60] {
            assert_eq!(TICKS_PER_SECOND % fps, 0, "fps {fps}");
        }
        for rate in [44_100, 48_000] {
            assert_eq!(TICKS_PER_SECOND % rate, 0, "audio rate {rate}");
        }
    }

    #[test]
    fn secs_roundtrip_and_rejects_non_finite() {
        assert_eq!(from_secs_f64(1.0), Some(TICKS_PER_SECOND));
        assert_eq!(from_secs_f64(0.05), Some(MIN_SEGMENT_TICKS));
        assert_eq!(from_secs_f64(f64::NAN), None);
        assert_eq!(from_secs_f64(f64::INFINITY), None);
        let t = from_secs_f64(2.345).unwrap();
        assert!((to_secs(t) - 2.345).abs() < 1e-9);
    }

    #[test]
    fn scaled_duration_rounds_to_nearest_tick() {
        assert_eq!(scaled_duration(TICKS_PER_SECOND, 2.0), TICKS_PER_SECOND / 2);
        assert_eq!(
            scaled_duration(TICKS_PER_SECOND, 1.2),
            (TICKS_PER_SECOND as f64 / 1.2).round() as i64
        );
        assert_eq!(scaled_duration(0, 1.0), 0);
        assert_eq!(scaled_duration(100, 0.0), 0);
    }

    #[test]
    fn format_timecode_is_millisecond_based() {
        assert_eq!(format_timecode(0), "00:00:00.000");
        assert_eq!(format_timecode(92_310 * TICKS_PER_MILLISECOND), "00:01:32.310");
    }
}