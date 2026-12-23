# ADR-004：ProjectV2 工程格式与 v1 迁移

- 状态：已采纳（2026-12-23）
- 适用范围：工程文件（`.clipscribe` / `.clipscribe.json`）、`clipscribe-domain::migration`、`clipscribe-storage`

## 背景

v1 工程以单个 `segments[]` 加全局 `clip` 选项描述剪辑，字幕是源时间；它无法表达多轨、链接组、草稿会话与按时间线重排后的字幕。P0 需要在不破坏旧前端读写 v1 的前提下，引入新的权威模型。

## 决策

### v2 结构（schemaVersion = 2）

- 顶层：`app: "ClipScribe"`、`schemaVersion: 2`、`projectId`、`name`、`revision`、`createdAt`、`updatedAt`、`sources[]`、`tracks[]`、`captions[]`、`captionStyle`、`settings`、`transcript: null | Transcript`、`migration: { fromVersion, migratedAt, legacyOptions? }`。
- `Source`：`id`、`path`、`fingerprint { size?, mtimeMs? }`、`media { durationTick, width?, height?, fps?, hasAudio?, videoCodec?, audioCodec?, bitrate? }`、`legacyDetail?`。
- `Track`：`id`、`kind (video|audio|text|overlay)`、`name`、`clips[]`。空工程默认创建 `v1`（主视频）与 `a1`（对白）。
- `Clip`：`id`、`sourceId`、`sourceInTick`、`sourceOutTick`、`timelineStartTick`、`speed`、`volume`、`linkGroup?`、`enabled`。同原片片段的视频与音频片段共享 `linkGroup`，切分/变速/音量/删除默认联动。
- `Caption`：`id`、`startTick`、`endTick`、`text`、`source (asr|imported|manual)`、`sentenceId?`；时间始终是**当前时间线时间**。
- `CaptionStyle` 默认值对齐旧 Electron：`Microsoft YaHei`、字号 64、`#FFFFFF` 主色、`#000000` 描边、`outlineWidth 4`、`shadow 1`、`alignment bottom`、`marginV 220`、`bold true`。
- `ProjectSettings`：`aspect (origin|vertical|horizontal|square)`、`blurredBackground`、`quality (high|medium|low)`、`exportInTick?`、`exportOutTick?`、`fadeInTick`、`fadeOutTick`。

完整字段以 Rust `crates/clipscribe-domain/src/project.rs` 与生成类型 `src/shared/generated/ProjectV2.ts` 为准。

### 不变量与序列化

- 写入、提交会话、打开工程前都执行 `ensure_valid(&ProjectV2)`；可变操作在克隆副本上执行，成功校验后才替换原对象，失败不留半成品。
- 所有 ID 以 `prj_/src_/v1/trk_/clp_/cap_/lg_/es_` 为前缀并由 `IdGen` 生成；split 左半保留旧 ID，右半取新 ID。
- JSON 持久化使用 camelCase，文件以 pretty JSON + 末尾换行保存；`save_project_atomic` 先写同目录 `NamedTempFile` 并 `sync_all`，再原子替换；若覆盖已有且内容不同的文件，先把旧字节备份为 `<path>.bak`。

### v1 → v2 迁移

1. 校验 `app == "ClipScribe"` 且 `version == 1`；BOM 去除、非法 JSON/缺字段返回 `InvalidArgument`。
2. `segments` 与 `clip.start/end`（缺省 `0/duration`）求交并 clamp 到 `source.duration`，过滤 `< 0.05s`；有效段按原顺序在 `v1`/`a1` 各生成一个同 `linkGroup` 的 Clip，时间线起点按前段时长（源时长 ÷ speed 四舍五入到 tick）累计。
3. v1 `speed` 必须在 0.25–3.0、`volume` 0–4.0、`fade` 非负、`aspect/quality` 枚举合法，否则报 `InvalidArgument`。
4. 旧 `clip` 原始 JSON 存入 `migration.legacyOptions`；`detail` 存入 `sources[0].legacyDetail`；`subtitleStyle` 反序列化为 `CaptionStyle`（缺省默认值）。
5. 字幕是源时间：先按旧 `mapCuesToRanges(segments, cues)` 语义映射到新时间线秒值（与有效范围交集 `< 0.01s` 丢弃、按开始时间稳定排序、毫秒取整），再转 tick；全部被剪掉时给 `W_CAPTION_CLIPPED`；有效片段为空时给 `W_EMPTY_SEQUENCE`。
6. 打开 v1 不覆盖原文件；保存到原路径时按上面的 `<path>.bak` 规则备份旧字节。旧 Tauri 命令与旧前端保存路径不变。

## 后果

- 旧项目可无损迁移并保留无法映射的选项；新核心只读写 v2，旧核心继续读写 v1，二者通过 `.bak` 与独立 autosave 目录（`<data_dir>/v3/autosave/<projectId>.json`）隔离。
- 不变量对软问题（字幕空文本、字幕越界、源时长未知、空序列）只产出 warning，不阻止打开或保存；导出由引擎返回结构化错误。
- 后续扩展字段（多素材、B-roll、效果）只需在 v2 上追加可选字段并提升 `schemaVersion`；P0 引擎明确只支持单素材，多源返回 `E_UNSUPPORTED_MULTI_SOURCE`。