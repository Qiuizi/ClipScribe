# ADR-001：权威时间使用整数 tick

- 状态：已采纳（2026-12-23）
- 适用范围：`clipscribe-domain`、`ProjectV2`、命令/事件协议、渲染引擎

## 背景

旧 Electron 以秒（浮点数）记录入出点与字幕时间，编辑操作反复做加减与乘除后容易产生 `0.30000000000000004` 一类漂移；不同入口（UI、AI、导出）各自 `toFixed(3)` 也会出现边界不一致。旧 Rust 预览与旧 TS 逻辑还各自保留了一套时间换算。

## 决策

1. 领域层、工程文件（v2）、命令与事件协议中的权威时间一律使用 `i64` tick，单位常量 `TICKS_PER_SECOND = 254_016_000`。该数可被 24/25/30/50/60 fps 以及 44.1kHz/48kHz 整除，兼顾视频帧与音频采样边界。
2. 秒 → tick 使用 `from_secs_f64`（`round` 到最近整数），tick → 秒只允许在边界发生：FFmpeg 参数编译、v1 迁移、UI 展示（`format_timecode`）。任何编辑操作内部都不使用浮点秒。
3. 时间线投影统一走 `clipscribe-domain::timeline`：`timeline_duration_tick`、`export_range_tick`、`timeline_to_source_tick`、`clip_at_timeline_tick`、`effective_export_ranges`。命令层、迁移器、渲染引擎不得各写一份换算。
4. 变速片段的输出时长按 `scaled_duration(source_ticks, speed) = (source_ticks / speed).round()` 计算；同一规则用于 split、波纹重排、字幕重映射与渲染计划。
5. 最短片段：领域 `MIN_SEGMENT_TICKS = TPS / 20`（0.05s）；引擎允许的最小渲染时长 `MIN_RENDER_TICKS = 0.03s`。两项常量分开，编辑层更严格。
6. TS 绑定通过 `.cargo/config.toml` 设置 `TS_RS_LARGE_INT = "number"`，tick 在 TypeScript 中为 `number`；在 2^53 安全整数内可表示约 410 天的工程时长，足够短片剪辑使用。

## 后果

- 工程 JSON 可读性略低于秒，但跨入口、跨保存的数值完全确定，便于快照与黄金对照。
- 所有新增时间相关逻辑都必须使用 tick，并在边界显式换算；代码评审把“在领域层出现秒浮点”视为需要说明的例外。
- v1 迁移必须在转 tick 之前先按旧 `mapCuesToRanges` 的秒语义映射字幕，否则会与旧行为产生毫秒级偏差（已在迁移器处理）。