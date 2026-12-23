# ClipScribe 3.0 P0 详细设计与任务拆分

> 版本：v0.2 · 2026-12-23  
> 依据：[《ClipScribe 3.0 AI 剪辑器初版方案》](./ClipScribe-3.0-AI剪辑器初版方案.md) 第 6 节已确认决策  
> 代码基线：`dot/clipscribe-rust` 分支 `0e47eed`（ClipScribe 2.0.0 / Tauri 2.13 / Rust 1.99.1）  
> 本文是实施设计基线；P0 落地进展与未完成项见第 6.3 节，不修改前述历史设计结论。

---

## 0. P0 一句话目标

**在不改现有界面的前提下，把“项目、时间线、编辑操作、撤销、导出计划”收口为 Rust 的唯一业务核心，并证明它与现有行为一致，为 P1 的 03 文稿 + 01 精剪和两类 AI 入口准备好稳定底座。**

已确认的三条前提直接约束本文：

- 前端首发只做 **03 文稿剪辑室（主壳）+ 01 剪辑台（精剪）**，P0 不重写 UI。
- 旧版 0.6 的链接导入、下载、无损/智能导出 **放 P2**，P0 不迁，也不删旧实现。
- **内置 BYOK 与外部 Agent MCP 两者都做**，都从 P1 起接入同一个命令/草稿/审批系统；P0 只需要把命令元数据与权限级别预留好，不实现 AI 与 MCP。

**P0 不是“继续给 clip-core 加函数”。** 它要解决当前最大的结构问题：`src/shared/edit.ts`、`store.ts`、`project.ts` 与 `rust-bridge.ts` 之间存在两套编辑语义，AI 没有一套可依赖的稳定命令面。

---

## 1. P0 范围与原则

### 1.1 做

1. 根目录 Cargo workspace：`clip-core`、`src-tauri` 与新的领域/命令/引擎/存储/应用 crate 共存，旧 Tauri 应用照常运行。
2. `Project` v2 多轨模型、整数 tick 时间、稳定 ID；v1 `.clipscribe` 自动迁移；统一不变量校验。
3. 命令注册表与全部 P0 编辑操作（对应现有分割/删除/排序/静音区间删除/变速/音量/淡入淡出/画幅/质量/入出点/字幕/样式）。
4. 快照式 Undo/Redo、`revision` 单调递增、`EditSession` 草稿生命周期（begin / apply_ops / review / apply / discard）与过期冲突。
5. `RenderPlan`：从 v2 工程编译导出计划，**以旧 Electron 渲染链路（`src/main/core/ffmpeg.ts` + `subtitle.ts`）为行为对照基准**，补齐 Rust 预览缺失的 ASS 样式字幕、模糊背景、质量预设与输出画布尺寸；导出任务有进度与取消，并与旧行为做对照测试。
6. 存储与应用服务：项目原子保存、最近项目、新版自动保存、设置补丁真正持久化（密文/密钥留到 P1 接系统凭据库）。
7. 旧 Tauri IPC 全部保留；新增单一入口 `gateway_execute` 与事件流，给 P1 新前端和 AI 使用。
8. 黄金用例与迁移、渲染、命令一致性的自动化回归；TypeScript DTO 从 Rust 生成。

### 1.2 不做（守住 P0 边界）

- 不写新 UI、不做 03/01 布局、不删 `src/renderer` 里的旧逻辑。
- 不接大模型、不写提示词、不实现内置 Agent、MCP 服务、技能系统（P1）。
- 不迁链接导入/下载、无损导出、智能导出（P2）。
- 不做实时多轨 GPU 预览、低清代理、缩略图缓存、词级文本编辑器（P1/P2）。
- 不新增剪辑效果（滤镜、转场、关键帧动画等）。

### 1.3 迁移原则

**并行绞杀，而不是推倒重写。** P0 新核心与旧 Tauri 命令并行存在；旧界面继续使用旧命令，旧工作流不能被破坏。P1 新界面切到 `gateway_execute`，等 03/01 跑通并验收后，再移除旧 UI 对旧命令的依赖。这样每一步都可编译、可回退、可比对。

---

## 2. 目标工作区

### 2.1 目录与 crate

```text
ClipScribe-Rust/
├─ Cargo.toml                         # [workspace] members = ["crates/*", "src-tauri"]
├─ Cargo.lock                         # 工作区唯一 lockfile
├─ crates/
│  ├─ clipscribe-core/                # 由 clip-core 机械迁入；保留 FFmpeg/ffprobe/ASR/SRT/waveform 低层函数与原 render
│  ├─ clipscribe-domain/              # 纯数据与规则：tick、ID、Project v2、Clip/Caption/Transcript、v1 迁移、不变量、差异
│  ├─ clipscribe-commands/            # 命令/操作枚举、注册表元数据、参数校验、执行器、权限级别、DTO
│  ├─ clipscribe-engine/              # 面向领域对象的服务：探针、导入、字幕读写、ASR 任务、RenderPlan 编译、FFmpeg 导出
│  ├─ clipscribe-storage/             # 项目文件原子读写、备份、最近项目、新版自动保存、设置文件
│  ├─ clipscribe-app/                 # AppService 门面、项目注册表、EditSession 管理、历史、任务、端口 trait
│  └─ （P1 新增）clipscribe-ai / clipscribe-mcp
├─ src-tauri/                         # 薄适配器：旧命令保留 + gateway_execute + 事件/对话框/asset protocol
└─ src/                               # 旧前端暂不改；P0 只新增 src/shared/generated/ 绑定文件
```

**依赖方向（只允许向下）：**

```text
src-tauri ──► clipscribe-app ──► clipscribe-commands ──► clipscribe-domain
                    ├──────────► clipscribe-engine ────► clipscribe-domain / clipscribe-core
                    ├──────────► clipscribe-storage ───► clipscribe-domain
                    └──────────► clipscribe-core（低层媒体函数）
```

- `clipscribe-domain` 不依赖 Tauri、FFmpeg、文件系统、时钟或随机数；ID 与时间都可通过 trait 注入，测试完全确定。
- `clipscribe-commands` 不直接跑 FFmpeg；需要媒体信息的命令从上下文读取已缓存的 `Source` 元数据，或由 app 编排后再校验。
- `src-tauri` 里不写业务规则；每个命令只做反序列化、`spawn_blocking` 与错误映射。
- `clip-core` 改名迁到 `crates/clipscribe-core`（包名保持 `clipscribe-core`），`src-tauri/Cargo.toml` 更新 path 即可，`use clipscribe_core::...` 不变，降低第一步风险。P1 再把 `engine` 的 FFmpeg 代码逐步吃进去，不要求 P0 清空 `clipscribe-core`。
- 使用 Rust edition 2021 与现有代码一致；MSRV 随本机 1.99.1，不额外追新特性。

### 2.2 新增依赖约束

- 优先 `serde`、`serde_json`、`thiserror`、`uuid`（v7，若采用）或自写确定性 ID、`tempfile` 等在现有 `Cargo.lock` 已出现或 MIT/Apache-2.0 双许可的库。
- TypeScript 类型生成推荐 `ts-rs`（MIT/Apache-2.0），通过 `#[ts(export, export_to = "../../src/shared/generated/")]` 输出；若试用不顺，退回“手写 DTO + 一个生成校验测试”，不要两套并存。
- 每次新增依赖在 `THIRD_PARTY_NOTICES.md` 登记；不引入 AGPL/GPL 库。

---

## 3. 时间、ID 与数据模型

### 3.1 时间

- `pub type Ticks = i64;`
- 默认 `pub const TICKS_PER_SECOND: i64 = 254_016_000;`：可被 24/25/30/50/60 fps 以及 44.1kHz/48kHz 整除，足够做整数帧/采样换算；如果 ADR 评审发现与某些 NTSC 帧率或外部交换格式不合，可在 P0.1 调整常量，但**全项目只能有一个时间基准**。
- `v2` 工程文件中的时间字段一律存 `…Tick` 整数；`f64` 秒只出现在 v1 文件、FFmpeg 参数、UI 展示与旧导出函数边界。
- 转换函数集中在 `domain::time`：`from_secs_f64` 检查有限值并四舍五入；`to_secs` 只用于非权威展示/导出；加减乘法使用 `i128` 中间值防溢出。
- 对应 `Track/Caption/Source` 的时间语义要写进类型名，禁止裸 `start/end`：`source_in_tick`、`source_out_tick`、`timeline_start_tick`、`export_range.start_tick`。

### 3.2 ID

- 前缀 + 随机体：`src_` 素材、`clp_` 片段、`trk_` 轨道、`cap_` 字幕、`trs_` 转写句/词、`es_` 编辑会话。
- ID 生成通过 `IdGen` 注入；生产用 UUID v7 或同类可排序 ID，测试用固定序列（`clp_0001`…），保证快照测试稳定。
- ID 在工程内唯一且一经生成不复用；分割产生的新 clip 取新 ID，旧 clip 保留其 ID 作为左半段。

### 3.3 v2 工程结构

Rust 结构以 `ProjectV2` 为核心，serde wire format 用 camelCase（TS 同名字段）；下列为协议示意，具体字段名在 P0.2 冻结并生成 TS 类型：

```json
{
  "app": "ClipScribe",
  "schemaVersion": 2,
  "projectId": "prj_...",
  "name": "成都周末",
  "revision": 42,
  "createdAt": "2026-12-22T10:00:00Z",
  "updatedAt": "2026-12-22T10:05:00Z",
  "sources": [
    {
      "id": "src_1",
      "path": "D:/media/road.mp4",
      "fingerprint": { "size": 12345678, "mtimeMs": 1790000000000 },
      "media": { "durationTick": 0, "width": 1920, "height": 1080, "fps": 30.0, "hasAudio": true },
      "legacyDetail": null
    }
  ],
  "tracks": [
    { "id": "v1", "kind": "video", "name": "主视频", "clips": [] },
    { "id": "a1", "kind": "audio", "name": "对白", "clips": [] }
  ],
  "captions": [],
  "captionStyle": {
    "fontFamily": "Microsoft YaHei",
    "fontSize": 64,
    "primaryColor": "#ffffff",
    "outlineColor": "#000000",
    "outlineWidth": 4,
    "shadow": 1,
    "alignment": "bottom",
    "marginV": 220,
    "bold": true
  },
  "settings": {
    "aspect": "origin",
    "blurredBackground": false,
    "quality": "medium",
    "exportInTick": null,
    "exportOutTick": null,
    "fadeInTick": 0,
    "fadeOutTick": 0
  },
  "transcript": null,
  "migration": { "fromVersion": 1, "migratedAt": "2026-12-22T10:00:00Z" }
}
```

**规则：**

- `tracks` 至少一条视频轨（无视频时允许纯音频场景，按素材类型决定）；P0 只用 `v1`（video）与 `a1`（audio）；`text` 轨保留给 P1 字幕视图，由 `captions` 投影生成，不把字幕复制进 `tracks`。
- `Clip` 字段：`id`、`sourceId`、`sourceInTick`、`sourceOutTick`、`timelineStartTick`、`speed`、`volume`、`linkGroup`（同一原片片段对应的 V/A 片段共用一个组 id）以及 `enabled`。`transform`、`effects` 留到 P1，不在 P0 假造。
- `Caption` 字段：`id`、`startTick`、`endTick`、`text`、`source`（asr / imported / manual）、`sentenceId?`。`startTick/endTick` 是**当前时间线时间**，由命令层在波纹删除、排序、变速后重算；不要在 UI 重算。
- `Transcript` 字段：`language`、`sentences[]`、`words[]`、`model`、`edited`；句子和词保留源时间 `sourceStartTick/sourceEndTick`。P0 允许 `null`，旧项目迁移后仍为空，ASR 完成后写入；词级编辑在 P1 接 UI。
- `captionStyle` 保留旧 `subtitleStyle` 全字段；枚举字符串值保持 v1 兼容（`origin|vertical|horizontal|square`、`high|medium|low`、`bottom|top|middle`）。
- `legacyDetail` 仅用于无损保留旧 v1 的 `detail` 元数据，不参与编辑；迁移信息只写一次，之后保持不变。
- 每个工程有一个单调递增的 `revision`；新工程从 0 开始，每次成功提交命令/会话 +1（撤销/重做也各自 +1）。过期比较只看 revision，不比较时间戳。

### 3.4 不变量（每次应用命令、提交会话、打开项目后都要过一遍）

| 编号 | 不变量 |
|---|---|
| I1 | `sourceInTick >= 0`、`sourceOutTick > sourceInTick`、时长 ≥ `MIN_CLIP_TICKS`（当前 0.05s 对应 tick 取整，最终按旧行为定） |
| I2 | 有 `media` 元数据的素材，clip 范围不得超出 `durationTick`（导入时先探测，再建初始 clip） |
| I3 | 同轨 clip 不得重叠，且按 `timelineStartTick` 升序；P0 单原片序列要求连续无空洞（允许用户显式留空仅在后续多轨版本） |
| I4 | `speed ∈ [0.25, 3.0]`（按旧 Electron 的实际校验，比 Rust 预览的 4.0 更严格）、`volume ∈ [0.0, 4.0]`、`fadeInTick/fadeOutTick >= 0`；领域校验只要求非负，渲染编译时按旧导出行为把淡入淡出各自 clamp 到成片时长（`min(fade, outputDuration)`），不因淡入淡出超过成片时长而拒绝工程 |
| I5 | `exportInTick/exportOutTick` 必须成对或都为空，且 `in < out`；单独设置由命令返回校验错误 |
| I6 | `caption.startTick >= 0`、`caption.endTick > caption.startTick`，非空文本按旧行为 trim；字幕不因不变量失败而丢字，只报告 warning |
| I7 | `revision` 只能单调 +1；任何命令失败、会话 discard、过期应用都**不得**改变工程与 revision |
| I8 | 所有 ID 在工程内唯一；`clip.sourceId` 必须指向存在的素材 |
| I9 | 单原片序列最多 128 个片段（延续旧导出的上限；超限在编辑阶段就给出明确错误，而不是等导出） |

不变量检查返回 `Vec<Violation>`；写操作返回 `Err` 并拒绝提交；只读/打开时遇到“软问题”（例如素材丢失、字幕略越界）作为带 code 的 warning 随 `ProjectView` 返回，不自动修改用户数据。

### 3.5 v1 → v2 迁移规则

迁移必须**结果可解释、可测试**，不做“尽量猜”：

1. 解析 v1 `app: "ClipScribe"`、`version: 1`；`source.path` → `sources[0]`，`source.duration`（缺省 0）→ `durationTick`。P0 迁移不读取原片、不计算 fingerprint；`durationTick <= 0` 时 `ProjectView` 附带 `W_SOURCE_DURATION_UNKNOWN` warning，工程仍可打开与保存，导出由引擎报错。
2. 先按现有 `effectiveRanges(segments, clip.start, clip.end)` 语义：把每条 segment 与 `[clip.start ?? 0, clip.end ?? duration]`（缺省为 `0..duration`）求交并 clamp 到素材时长，去掉 `< 0.05s` 的结果，得到有效片段列表 `R`；若 `R` 为空，项目仍可打开但 `v1/a1` 轨道为空，并附带 `W_EMPTY_SEQUENCE` warning，不允许直接导出。
3. 对 `R` 的每一项按原数组顺序，在 `v1` 和 `a1` 各生成一个同 `linkGroup` 的 Clip：`sourceInTick/sourceOutTick` 来自 segment 秒数转 tick，`timelineStartTick` 按前序累计（源时长 ÷ speed，四舍五入到 tick），`speed = clip.speed ?? 1`、`volume = clip.volume ?? 1`；speed 必须在 0.25–3.0、volume 0–4.0，其余 v1 选项（aspect/quality/fade 非负等）非法时迁移返回 `InvalidArgument`。
4. `clip.fadeIn/fadeOut` → `settings.fadeInTick/fadeOutTick`（旧导出是整条成片淡入淡出，不是单 clip 效果）；`clip.aspect`、`clip.blurredBackground`、`clip.quality` → `settings`；`clip` 原始 JSON（含 `clip.smart` 等无损/智能字段）整体保存到 `migration.legacyOptions` 中一份只读 JSON，避免信息丢失（P2 回迁可参考）。
5. `subtitles[]`（**源时间**秒）先按旧 `mapCuesToRanges` 语义映射成新时间线时间（与有效片段交集 `< 0.01s` 丢弃、按开始时间稳定排序、毫秒精度取整），再换算为 tick 写入 `captions[]`；`subtitleStyle` → `captionStyle`（详细默认值 `Microsoft YaHei / 64 / #FFFFFF / #000000 / outlineWidth 4 / shadow 1 / bottom / marginV 220 / bold`）；`index` 不保留，顺序即数组顺序。全部字幕都被剪掉时返回 `W_CAPTION_CLIPPED` 警告。
6. `detail` → `sources[0].legacyDetail`。
7. 打开 v1 后**不立即覆盖原文件**。保存到已存在的目标路径且内容不同时：先在同目录把旧文件字节原子备份为 `<path>.bak`，再原子写入 v2；另存为新路径直接写 v2。`save_project_atomic` 同样适用于 v2→v2 覆盖保存。
8. 迁移输出需与旧逻辑逐字段对照：`effectiveRanges`、顺序、时长、速度、字幕映射结果一致；旧版导出仍是旧代码路径，P0 不切换旧 UI 的保存格式。

**v1 兼容边界：** `project_open` 旧命令仍返回原 v1 文本给旧前端，行为完全不变；新 `clipscribe-app` 的 `open_project` 返回 `ProjectV2` + `warnings`。旧界面保存后新核心再次打开能重新迁移，二者不共享内存状态，直到 P1 切换。

---

## 4. 命令系统与草稿会话

### 4.1 统一信封

新前端与 AI 只通过一个 Tauri 命令进入：

```json
{
  "command": "edit.apply_ops",
  "requestId": "req_...",
  "payload": {
    "sessionId": "es_...",
    "baseRevision": 42,
    "ops": [
      { "op": "timeline.split", "clipId": "clp_...", "atTimelineTick": 254016000000 },
      { "op": "timeline.remove_clips", "clipIds": ["clp_..."], "ripple": "shift_following" },
      { "op": "clip.set_speed", "clipId": "clp_...", "speed": 1.2 }
    ]
  }
}
```

返回统一信封：`{ ok: true, data }` 或 `{ ok: false, error: { code, message, hint?, retryable, details? } }`。Tauri 命令本身叫 `gateway_execute`；长任务通过 `gateway_submit` 或命令内异步任务返回 `taskId`，进度走 Tauri 事件 `clipscribe://task`，工程变化通知走 `clipscribe://project-changed`。事件负载也由 Rust 类型生成 TS。

**命令元数据（注册表里每个命令必须有）：**

| 字段 | 含义 |
|---|---|
| `name` | 稳定点分名，如 `clip.set_speed`、`edit.apply_session` |
| `argsSchemaVersion` | 参数结构版本；破坏性改动递增 |
| `mutatesProject` | 是否改变工程 |
| `sessionSafe` | 是否允许在 `EditSession` 草稿内调用（读、可回滚编辑为 true；导出、删除项目为 false） |
| `requiresConfirmation` | 是否必须人在 UI 确认（导出、覆盖、删除等） |
| `toolsExposed` | 是否进入 P1 AI 工具目录；P0 只填元数据，不暴露 |
| `summary` | 给审阅/回执用的一句话模板；P1 可本地化 |

外部 MCP 与内置 AI 最终只能看到 `sessionSafe = true` 且 `toolsExposed = true` 的工具；`edit.apply_session` 是否对 AI 暴露由审批模式决定（P1 默认 manual，只能发起申请，由用户在桌面确认）。

### 4.2 命令清单（P0 必须实现）

**会话与历史：**

| 命令 | 参数 | 行为 |
|---|---|---|
| `edit.begin_session` | `{ projectId, label?, mode? }` | 基于当前 revision 克隆草稿；每个工程最多 3 个活跃 session；`mode` P0 只接受 `manual`，`auto` 预留但返回不支持 |
| `edit.apply_ops` | `{ sessionId, baseRevision, ops[] }` | 整批 ops 在草稿副本上依次校验+应用，任一失败整批回滚；不改变工程 revision；返回 `affectedRanges` 与警告 |
| `edit.review_session` | `{ sessionId }` | 返回结构化 diff/回执：前后时长、改动项、影响范围、警告；只读 |
| `edit.apply_session` | `{ sessionId }` | 若 `project.revision != baseRevision` 返回 `E_STALE_REVISION`；否则以草稿替换工程，revision +1，写 1 条历史，失效该工程其他 session |
| `edit.discard_session` | `{ sessionId }` | 丢弃草稿，工程不变 |
| `history.undo` / `history.redo` | `{ projectId }` | 按快照切换，revision 各 +1，新操作清空 redo 栈 |
| `history.status` | `{ projectId }` | 返回 `canUndo/canRedo/undoLabel/redoLabel` |

**项目、读取与导出：**

| 命令 | 参数 | 行为 |
|---|---|---|
| `project.create` | `{ name, sourcePath? }` | 建空工程/单原片工程；探测与指纹由 app/engine 完成 |
| `project.open` / `project.save` / `project.close` | `{ path? }` / `{ path? }` / `{}` | 新核心的打开（含迁移）、保存、关闭；保存带 revision 冲突检查（文件若被其他实例改过，返回 `E_FILE_STALE`） |
| `project.view` | `{ projectId }` | 返回 `ProjectView`：轨道/片段/字幕/时长/历史状态/warnings，供 P1 前端渲染 |
| `project.summary` | `{ projectId }` | 紧凑文本/结构化摘要（P1 给 AI 的 T0 底座，P0 先返回结构体与基础文本） |
| `media.probe` / `media.waveform` | `{ projectId?, sourceId }` 等 | 走 engine；返回 MediaInfo / 波形桶 |
| `captions.import_srt` / `captions.export` | `{ projectId, path? / format, scope }` | 沿用现有 SRT 解析与文本导出（txt/srt/md/aiMarkdown）能力，文本格式映射在 app/engine |
| `asr.start` / `asr.cancel` | `{ projectId, sourceId, language?, threads? }` | 启动/取消转写任务；完成后写入 `transcript` 与 `captions`（一次提交，可撤销） |
| `export.render` | `{ projectId, category, preset, destinationPath? }` | 从当前工程编译 `RenderPlan`，在用户确认后导出；返回文件路径、字节数、ffprobe 摘要 |
| `settings.get` / `settings.update` | `{ patch }` | 非密钥字段原子写回 settings.json；`ai.apiKey` 只返回占位，P1 接系统凭据库 |
| `task.cancel` | `{ taskId }` | 取消正在进行的 ASR/导出等任务 |

**草稿内编辑 ops（`edit.apply_ops` 的 `ops[].op`）：**

| op | 参数 | 说明 |
|---|---|---|
| `timeline.split` | `{ clipId, atTimelineTick, linked? }` | 在时间线点切所在 clip 映射到源时间；`linked` 默认 true，同组 V/A 一起切；切口离两端 < 0.05s 返回 `E_MIN_DURATION` |
| `timeline.remove_clips` | `{ clipIds[], ripple }` | 删除片段；`ripple: "shift_following"` 时后续（同组轨道）整体左移补洞；`linked` 组自动展开；不允许删空后超过边界，空序列允许存在但给出 warning |
| `timeline.move` | `{ clipId, toIndex }` | 在单原片序列的片段顺序中移动到目标位置，重排后顺序重新计算 `timelineStartTick`；索引越界报参数错误 |
| `timeline.remove_source_ranges` | `{ sourceId, ranges[], ripple: true }` | 从所有引用该源的 clip 中挖掉源区间（保留被切开的右半段），按新序列重排；P0 只支持单源序列，多源返回 `E_UNSUPPORTED_MULTI_SOURCE` |
| `timeline.set_export_range` | `{ inTick?, outTick? }` | 设置/清空入出点（对应旧 `clip.start/end`）；导出时对序列求交 |
| `clip.set_speed` / `clip.set_volume` | `{ clipId, speed, linked? }` / `{ clipId, volume, linked? }` | 校验范围并更新；`linked` 默认 true 同步同组 V/A；变速后重算后续 `timelineStartTick` 与受影响的字幕时间 |
| `sequence.set_fades` | `{ fadeInTick, fadeOutTick }` | 对应旧全局淡入淡出 |
| `project.set_aspect` / `project.set_quality` | `{ aspect }` / `{ quality }` | 只接受旧枚举值 |
| `project.set_blurred_background` | `{ enabled }` | 画幅为竖屏/方屏时是否用模糊背景替代裁切；仅影响导出与预览编译 |
| `captions.add` / `captions.update` / `captions.delete` | 相应字段 | 更新字幕文本/时间；文本编辑不动时间线，时间编辑做合法性校验 |
| `captions.replace_all` | `{ cues[], source }` | ASR 完成、SRT 导入时整体替换；一次操作可撤销；source 记录 asr/imported/manual |
| `captions.set_style` | `{ style }` | 全量样式校验（对齐枚举、颜色、字号范围）后写入 `captionStyle` |

**未实现命令的约定：** 不注册半成品；注册表测试断言“所有注册命令都有 schema、handler、至少一个测试”；P1 新增 `frame.filmstrip`、`audio.detect_silence` 等分析命令走同一套机制。

> **落地命名说明（2026-12-23，T0.15 后）：** 已注册命令以 `crates/clipscribe-commands/src/lib.rs` 的 `COMMAND_SPECS` 与生成文件 `src/shared/generated/CommandSpec.ts` 为准，共 30 条（T0.16 增补 `asr.start` / `asr.cancel` 后共 32 条，见 6.4）`app.capabilities`、`project.create/open/view/save/save_as/autosave/recover/close/recent/summary`、`edit.begin/apply_ops/review/apply/discard`、`history.undo/redo/status`、`export.render/submit`、`media.probe/waveform`、`captions.import_srt/export`、`settings.get/update`、`task.status/list/cancel`。落地差异：会话命令为短名（`edit.begin` 而非 `edit.begin_session`），每工程活跃会话上限 8（`MAX_OPEN_SESSIONS_PER_PROJECT`）；`edit.apply` 只移除当前会话，其他会话保留但因 revision 变化在 `edit.review` 标为 `stale`，在 `apply_ops`/`apply` 返回 `E_STALE_REVISION`；`export.render` 入参 `{ projectId, format?, destinationPath }` 同步返回 `RenderOutcome + projectId + revision` 并同步探测校验；`export.submit` 入参相同，立即返回 `{ taskId, projectId, kind:"export", format, destinationPath }`，后台线程通过 `EventSink` 推送 `TaskInfo`（Tauri 事件 `clipscribe://task`），可用 `task.status/list/cancel` 查询与协作式取消；`settings.get` 返回脱敏设置对象，`settings.update` 入参 `{ patch }` 写入非密钥字段，`ai.apiKey` 明文只转入系统凭据库、空串清除、占位符忽略（见 6.4）；`media.probe/waveform` 接受 `{ path }` 或 `{ projectId, sourceId }`，`media.waveform` 可带 `buckets`（默认 512，clamp 16..4096）；`captions.import_srt` 接受 `{ projectId, path? | text? }` 并作为一次可撤销提交替换全部字幕；`captions.export` 接受 `{ projectId, format?: "srt"|"txt"|"md"|"aiMarkdown", scope?: "all"|"export", path? }`，返回 `content`/`cueCount`/`bytes`/`path`；`project.close` 只释放注册表槽位不自动保存；`project.recent` 读取 `recent.json`（最多 8 条）；`project.summary` 返回结构化统计与中文 `text` 摘要。`asr.start/asr.cancel` 尚未注册（见 6.3）。

### 4.3 op 语义与同步规则

- **时间线坐标与源坐标分离**：`timeline.split` 接收 `atTimelineTick`，由 `source_tick = source_in_tick + (timeline_tick - timeline_start_tick) * speed` 求源位置；所有命令只能通过 `domain::timeline` 的投影函数换算，禁止 UI/engine 各写一份。
- **波纹删除保持字幕同步**：按旧 `mapCuesToRanges` 语义，把字幕从源时间映射到新的成片时间；crossing 删除区间的字幕被裁剪到切后剩余部分，完全落在删除区间的字幕删除。变速时字幕时间除以新速度（`captions` 是成片时间）。这些规则做黄金对照，不能“凭感觉差不多”。
- **`move` 重排**：重排改变片段顺序但不改变各片段源范围/倍速；字幕映射必须按新顺序重算（与旧 `mapCuesToRanges` 使用相同 ranges 顺序）。V/A 链接组必须一起移动，禁止只动视频不动音频造成不同步。
- **撤销/重做**：P0 使用不可变 `Arc<ProjectV2>` 快照栈，最多 100 条（沿用旧 `HISTORY_LIMIT`），每条记录 `label`、`revisionBefore/After`、`sessionId?`；`undo` 不弹出新历史，而是把当前状态放入 redo 栈并恢复前一个快照，且 `revision` 继续 +1（不能用旧 revision 覆盖，否则外部会话校验会误判）。实现简单、不会出现“逆操作写错”类 bug；内存开销在轻量项目上可接受，P1 再评估差分优化。
- **`EditSession` 的草稿**：`ProjectV2` + `ops[]` 全量克隆；每个 session 记录 `baseRevision`、`baseSnapshot`（用于 diff）、`draft`、`appliedOps`、`affectedRanges`、`status`。草稿只存内存，不写入 `.clipscribe`；关闭工程/退出时丢弃。已应用会话的摘要（label、ops 数、结果）可作为 P1 审计日志的数据来源，但 P0 不持久化。
- **原子性**：`edit.apply_ops` 先克隆草稿，全部 op 成功后一次替换为新的草稿；任何一步失败原草稿保持不变。`edit.apply_session` 只做“revision 校验 + 指针替换 + 历史条目 + 事件 + 自动保存标记”，不再重新执行 ops，保证“审阅的就是应用的”。
- **并发/顺序**：`AppService` 内每个工程一把 `Mutex`（或 actor 串行队列）；所有写命令串行执行；读 `project.view` 用快照 `Arc`，不阻塞导出。`apply_session` 失败（stale）时草稿保留供用户决定重新基于新版本，还是直接 discard；P0 不提供自动 rebase（P1 最多在重新审阅后重建会话）。

### 4.4 结构化回执 `SessionReview`

`edit.review` 返回（字段在 P0 冻结并生成 TS，**以 `src/shared/generated/SessionReview.ts` 为准**）：`sessionId`、`projectId`、`baseRevision`、`draftRevision`、`summary: string[]`（已试排操作的逐条中文摘要）、`changes: ChangeSummary`（`clipsAdded/clipsRemoved/clipsChanged/captionsAdded/captionsRemoved/captionsChanged/settingsChanged/timelineChanged/durationBeforeTick/durationAfterTick/exportDurationBeforeTick/exportDurationAfterTick/hasChanges`）、`warnings: Warning[]`、`canApply`、`draft: ProjectView`；AppService 还会附加 `stale` 与 `currentRevision` 供 UI 判断过期。下面的 JSON 是早期的回执示意，字段以生成 TS 为准：

```json
{
  "sessionId": "es_...",
  "baseRevision": 42,
  "label": "收紧开场，保留垭口高光",
  "ops": [
    { "op": "timeline.remove_source_ranges", "summary": "删去 2 处停顿", "removedTick": 0 },
    { "op": "clip.set_speed", "summary": "垭口镜头提速至 1.2×", "clipId": "clp_..." },
    { "op": "captions.replace_all", "summary": "18 句字幕已重排", "count": 18 }
  ],
  "durationBeforeTick": 0,
  "durationAfterTick": 0,
  "affectedRanges": [{ "trackId": "v1", "fromTick": 0, "toTick": 0 }],
  "captionChanges": { "added": 0, "removed": 2, "moved": 4, "retimed": 0 },
  "warnings": [{ "code": "W_CAPTION_CLIPPED", "message": "…" }]
}
```

回执的 `summary` 用人类可读摘要而不是把完整参数塞给用户；具体文案模板由 Rust 生成，P1 前端不再自己拼字幕/时长逻辑。

---

## 5. 应用服务、引擎与 Tauri 适配

### 5.1 `clipscribe-app` 门面与端口

```rust
pub trait FileGateway {
    fn pick_media(&self) -> Result<Option<PathBuf>>;
    fn pick_project(&self) -> Result<Option<PathBuf>>;
    fn pick_output(&self, suggested: &str, ext: &str) -> Result<Option<PathBuf>>;
}
pub trait EventSink { fn emit(&self, event: AppEvent); }
pub trait IdGen { fn next(&self, prefix: &str) -> String; }
pub trait SecretStore { /* P0 只定义，供 P1 接 Windows Credential Manager 等 */ }

pub struct AppService { /* projects, sessions, history, tasks, settings, engine, storage */ }
impl AppService {
    pub fn execute(&self, request: GatewayRequest) -> GatewayResponse;
    pub fn open_project(&self, path: &Path) -> Result<ProjectView>;
    // ...
}
```

- `AppService` 不依赖 `tauri` crate，可用 `cargo test -p clipscribe-app` 在无窗口环境跑完整流程。
- `FileGateway` / `EventSink` / `IdGen` 在 `src-tauri` 中提供实现；测试提供内存实现。
- 路径授权沿用现有“只处理用户通过对话框/最近项目授权过的路径”思路，提升为 `PathPolicy`：规范化路径、校验扩展名（媒体/SRT/项目）、输出目录单独授权；FFmpeg 永远用结构化参数（`Command::args`），禁用 Shell 拼接。
- 任务模型：`TaskRegistry` 支持多个任务（当前旧后端只有一个 `task: Mutex<Option<Value>>` 槽位），每个任务有 `id/kind/status/progress/stage/cancelled` 与 `CancellationToken`（`Arc<AtomicBool>` 即可）。事件字段与旧 `clipscribe-task` 兼容，新事件用独立的 `clipscribe://task` 结构。
- 日志：结构化 `tracing` 或最小 `log` 文件日志（若新增依赖需审计）；禁止写 API key、完整转写文本；只记录命令名、耗时、结果码、任务 id。

### 5.2 引擎与 `RenderPlan`

P0 复用 `clipscribe-core` 的 `native` 低层能力（FFmpeg 调用、探测、SRT 解析、原子写），但把“工程 → 导出参数”的推导与旧 Electron 的完整渲染行为收进 `clipscribe-engine`。**基线审计发现：当前 Rust 预览的 `render.rs` 是简版导出——只写 SRT、竖屏/方屏画布为 720p、质量只改 CRF、没有 `blurredBackground`；而旧 Electron 的 `ffmpeg.ts` 会生成带样式的 `track.ass`、支持模糊背景、1080p 竖屏/横屏画布以及 `crf + preset + 音频码率` 质量预设。P0 必须补齐这些差距，否则“保留原有功能”会在切换到 Rust 核心时悄悄缩水。**

1. `RenderPlan::from_project(project, category, preset, destination)`：
   - 读取 V1 有效 clip 列表（与 `exportInTick/exportOutTick` 求交后的成片顺序），校验单源约束（P0 引擎只接受单视频源 + 对白音轨；多源导出返回 `E_UNSUPPORTED_MULTI_SOURCE`，UI/AI 不会在 P0 遇到，因为还没多源导入入口）；
   - 生成与旧 `ffmpeg.ts` 等价的导出参数：`ranges`（源秒）、`speed`、`volume`、`fadeIn/Out`、`aspect`、`blurredBackground`、`quality`、字幕与样式；
   - 保留旧上限：1–128 段、单段 ≥ 0.03s（编辑层更严 0.05s）、输出临时文件 + 原子落盘；
   - `export.render` 通过 `native::run` 的进度回调上报真实进度（旧 `render.rs` 目前传 `|_|{}`；P0 在 `clipscribe-engine` 改造导出函数并接上 callback，不改变旧命令行为）。
2. **字幕样式必须进入导出**：把旧 `subtitle.ts` 的 `toAss` / `trimCues` 规则与 `DEFAULT_SUBTITLE_STYLE` 迁到 Rust，按目标画布生成 `track.ass`，调用 `subtitles=track.ass:charenc=UTF-8` 烧录，而不是只写 `timeline.srt`。`captionStyle` 的字体、字号、主色、描边、阴影、对齐、边距、粗体逐项对照；`blurredBackground` 的滤镜图（背景放大 + 模糊 + 前景叠加）与 `quality` 预设（`high: crf 18/preset slow/abr 192k`、`medium: 22/medium/128k`、`low: 26/veryfast/96k`）一并从旧实现移植并测试。旧 TS 实现只作为**行为规范**，Rust 代码独立重写，不照抄文件结构。
3. 导出前自检：`validate_render_plan` 校验输出路径非空且不是源文件、分辨率/方向枚举合法、字幕与片段组合不超过旧上限（`cues.len() * ranges.len() <= 2_000_000`），把计划摘要（ranges 数、成片预计时长、字幕条数）返回给 UI/P1 回执。
4. 导出后探测：复用 `native::probe` 读取成片时长/流信息，与计划时长差在 0.1s 内且字节数 > 0 才算成功；失败返回结构化 `E_RENDER_VERIFY`，清理临时文件，不留下半成品目标文件。

**P0 不实现多轨混合滤镜图**：领域模型已经是多轨，但引擎在 P0 明确只支持单视频源 + 对白，错误码明确，不假装支持多素材。P1 再扩 B-roll、音乐轨与字幕叠加。

### 5.3 Tauri 薄适配器

- 保留 `src-tauri/src/main.rs` 现有 `generate_handler!` 全部旧命令；`backend.rs` 在 P0 可基本不动，只做两件事：`State` 初始化时创建新的 `AppService`（或懒加载）、注册 `gateway_execute` / `gateway_submit` / `task.cancel` 新命令。
- 新增命令：
  - `gateway_execute(request: GatewayRequest) -> GatewayResponse`：通过 `tauri::async_runtime::spawn_blocking` 调 `AppService`；错误不进 panic。
  - `gateway_events` 不需要命令，Tauri `event.listen("clipscribe://project-changed" | "clipscribe://task" | "clipscribe://session")` 由 P1 前端订阅。
  - 文件对话框：P1 前端通过 `gateway_execute` 里的 `file.pick_*` 或保留旧 `pick_*` Tauri 命令均可；P0 若尚未接新端口，先保留旧命令，P1 再统一。关键是**不改变旧命令的返回结构**。
- `settings_set`：修掉当前 `drop(patch)` 的问题；新逻辑走 `SettingsService::update`，非密钥字段原子写入同一 `settings.json`，并保持 `cfg()` 返回全字段（apiKey 仍为占位空串，避免把密钥回传渲染进程）。
- 事件：`clipscribe-task` 旧事件名保留给旧 UI；新任务事件用 `clipscribe://task`，结构不同但字段可映射，避免旧前端误收新负载。

### 5.4 存储细节

- 项目保存：`write_atomic` 到同目录临时文件 + `fsync`（复用 `native::write_atomic`；如它已经做了原子替换与 fsync，沿用并在测试验证）；写前检查目录可写；失败不破坏原文件。
- 首次迁移备份：`xxx.clipscribe.v1.bak`；已存在则 `xxx.clipscribe.v1.<timestamp>.bak`。
- 最近项目：沿用 `recent.json` 路径与字段（`path/name/savedAt`），最多 8 条；新核心读写它，旧 UI 仍可读。
- 新版自动保存：写入 `app_local_data_dir()/v3/autosave/<projectId>.json`（滚动 3 份 + 校验和或 JSON 可解析性校验），**不覆盖旧 `draft.clipscribe`**，避免两套 UI 互相踩。
- 设置：沿用 `settings.json` 原路径与旧 key（`model`、`folder` 等）；新字段放 `v3` 命名空间或顶层新增字段，读取时兼容旧文件；密钥字段永不写入该文件（P1 接系统凭据库后只返回 `hasApiKey`）。
- 项目路径丢失：打开时素材不存在 → `warnings` 含 `W_SOURCE_MISSING`，工程仍可打开、只读查看字幕/结构；导出前报 `E_SOURCE_MISSING`。

---

## 6. 测试与验收

### 6.1 测试分层

| 层 | 内容 | 工具/位置 |
|---|---|---|
| 领域单测 | tick 换算、ID、split/merge 边界、波纹删除、字幕重映射、排序、变速、不变量 | `crates/clipscribe-domain` `#[cfg(test)]` |
| 命令测试 | 每个命令的合法/非法参数、权限元数据完整性、注册表 handler 全覆盖 | `crates/clipscribe-commands` |
| 迁移黄金用例 | v1 fixture → v2 快照；与旧 TS `effectiveRanges`/`mapCuesToRanges`/`splitAt` 等输出对照 | `crates/clipscribe-domain/tests/fixtures/*.json` + `tests/golden/*.json` |
| 会话/历史测试 | begin→ops→review→apply 全流程；stale 冲突不改工程；失败 op 整批回滚；一次 apply 一次 undo；discard；redo 清空 | `crates/clipscribe-app` |
| 存储测试 | 原子保存、备份命名、recent、autosave 恢复、settings 补丁持久化、旧 settings 兼容 | 临时目录 + `tempfile` |
| 引擎/导出一致性 | 固定小视频 + 静音样本：旧导出 vs 新 RenderPlan 导出，ffprobe 校验时长/分辨率/流/字幕条数/文件非空；另测空输出、太短、取消 | 需要 FFmpeg；无 FFmpeg 的机器跳过并明示 `SKIPPED` |
| 旧功能回归 | `npm run verify`（现有 typecheck/test/build/desktop 脚本）保持通过 | 仓库现有脚本 |
| 契约防漂移 | `cargo test -p clipscribe-commands export_bindings` 后 `git diff --exit-code src/shared/generated`；生成失败阻断 | 新 npm 脚本 `verify:bindings` |

**第一步生成 TS 黄金对照**：在改任何 TS 逻辑之前，新增 `scripts/gen-edit-golden.mts`，导入现有 `src/shared/edit.ts` 的纯函数，对一组固定输入（空序列、单段、多段乱序、入出点裁剪、静音区间切分、speed 1.5、字幕跨剪辑点、字幕完全落在删除区）输出 JSON 存入 `tests/golden/edit-parity.json`；Rust 测试反向读取并逐项比对。这样“和旧行为一致”是可执行的，而不是回忆。

### 6.2 P0 Definition of Done（逐条打勾）

- [ ] 根 workspace 建立，`cargo test --workspace` 通过；`npm run verify` 仍通过；旧 Tauri 命令名称与返回不变。
- [ ] 打开任意合法 v1 工程得到 v2 视图：有效片段数/顺序/起止时间/倍速/音量/画幅/质量/字幕/样式与旧规则一致；首次保存生成 `.v1.bak`，不改原片。
- [ ] 旧 `edit.ts` 的 7 个核心行为（`splitAt`、`removeSegment`、`moveSegment`、`removeSourceRange`、`effectiveRanges`、`mapCuesToRanges`、`removedRegions`）在 Rust 中有对应实现并与黄金用例全一致。
- [ ] 命令注册表覆盖第 4.2 节所有命令/ops；每个命令有参数校验、错误码、至少一个成功与一个失败测试；权限元数据完备。
- [ ] `EditSession`：`begin → apply_ops → review → apply` 在工程上只产生 +1 revision、1 条历史、可一次 `undo` 完整恢复并可 `redo`；过期 `baseRevision` 返回 `E_STALE_REVISION` 且工程字节级不变。
- [ ] `edit.apply_ops` 中任一非法 op 导致整批回滚，草稿与提交前相同；`discard` 不改变工程与 revision。
- [ ] 导出：单源多段 + 变速 + 音量 + 入出点，以及画幅/模糊背景/ASS 样式字幕/质量预设（含 1080p 竖屏与横屏画布）场景由 `RenderPlan` 产出与旧 Electron 导出可比的结果（ffprobe 摘要一致/在声明容差内，样式与模糊背景抽帧目检）；任务可取消、目标文件原子落盘。
- [ ] 设置补丁真正持久化（当前 `settings_set` 忽略 patch 的问题已修）；无密钥明文写入项目或设置文件。
- [ ] 路径策略：未授权的 probe/read/export、源目录外写输出均被拒绝；FFmpeg 调用无 Shell 拼接。
- [ ] Rust 生成的 TS 类型已提交，生成后工作区无 diff；新增依赖全部登记许可证。
- [ ] 技术文档：更新后的架构图、v2 schema 样例、迁移规则、命令表、P1 接口清单（`ProjectView`、`SessionReview`、`GatewayRequest/Response`、事件）。

### 6.3 P0 落地进展（2026-12-23）

> 本节记录实际落地状态；上面 6.2 的勾选保持原样，未全部满足的项不提前打勾。

**已完成并通过验证**（2026-12-23 T0.15 后 `cargo test --workspace` 全绿：app 35、commands 9、core 6、domain 72、engine 23、storage 17，共 162 项通过；`clipscribe-core` 真实 ASR 模型测试 1 项按设计 ignored；`cargo check --workspace --all-targets` 无警告；`npm run verify:bindings` 通过）：

- **T0.1 / T0.2**：根 Cargo workspace 建立，`clipscribe-core` 迁入 `crates/clipscribe-core`，`src-tauri` 改为 path 依赖；新增 domain / commands / engine / storage / app 五个 crate 与统一 `AppError`/`ErrorCode`。
- **T0.4 / T0.5**：`ProjectV2` 领域模型、tick/ID 工具、不变量校验、`ProjectView`、`EditOp` 与 v1→v2 迁移（含入出点求交、V/A 链接、速度校验、字幕按 `mapCuesToRanges` 语义映射、`W_EMPTY_SEQUENCE`/`W_CAPTION_CLIPPED`）。
- **T0.6**：`clipscribe-storage` 的原子保存、`<path>.bak` 备份、v1/v2 加载、v3 autosave（最新 + 2 份历史滚动槽位，最新损坏自动回退）、设置读写（兼容旧 `model/folder/deepseek` 键、同步新旧别名、脱敏视图、拒绝明文密钥、保留旧 `protected:` 密文）、最近项目 `recent.json`（最多 8 条去重置顶）与 UTC 时钟。
- **T0.7–T0.10**：16 条 `EditOp`（时间线/片段/序列/工程/字幕）事务化应用与字幕重映射；快照式 `History`（100 条）；`EditSession`（begin → apply_ops → review → apply/discard、批量失败回滚、过期 `StaleRevision`、每工程 8 个活跃会话上限）。
- **T0.11 / T0.13（大幅补齐）**：`AppService` 统一网关已注册 30 条命令（旧 17 条 + `project.close/recent/summary`、`media.probe/waveform`、`captions.import_srt/export`、`settings.get/update`、`export.submit`、`task.status/list/cancel`）；新增 `events::EventSink` 与 `tasks::TaskRegistry`（任务 queued/running/succeeded/failed/cancelled、进度单调、协作式取消且工作线程不覆盖终态）；`export.submit` 后台线程渲染并推送事件，`task.cancel` 取消后不产出目标文件；`project.open/save/save_as` 更新最近项目；`edit.apply`/`history.*`/`captions.import_srt` 广播工程变更；旧 25 个 Tauri 命令保持原名，新增 `gateway_execute`（阻塞线程池执行）与 `TauriEventSink`（`clipscribe://task`、`clipscribe://project-changed`），旧 `settings_set` 不再忽略 patch，`cfg` 改走归一化/脱敏视图；内置 FFmpeg 路径注入 `AppService`。端到端测试覆盖真实 FFmpeg 的同步 `export.render` 与异步 `export.submit`（含进度事件、取消）以及探测/波形。
- **T0.12（渲染基线 + 媒体/文本适配）**：`clipscribe-engine` 的 `ass.rs`、`plan.rs`、`render.rs` 完成 ASS 样式字幕、模糊背景/方屏/横竖屏 1080p 画布、质量预设、每段 `trim`/`atrim` + 变速/音量/concat 滤镜图、`-progress pipe:1` 进度解析、取消/超时、临时文件渲染后探测校验再原子落盘；新增 `media.rs`（`probe_media`/`waveform_media`/`parse_srt_cues`/`read_text_file` 领域错误适配）与 `text.rs`（SRT/纯文稿/Markdown/AI Markdown 对齐旧 `exportFormat.ts`）。真实 FFmpeg 测试覆盖多段重排竖屏+模糊背景+字幕导出与 M4A 音频导出。
- **T0.3（文档与绑定部分）**：新增 `docs/design/adr/ADR-001..004`；`ts-rs` 从 Rust 类型生成 49 个 `.ts` 契约文件到 `src/shared/generated/`（含 `ProjectView`、`SessionReview`、`EditOp`、`RenderOutcome`、`TaskInfo/TaskKind/TaskStatus` 等），`package.json` 的 `verify:bindings` 已通过。

**尚未完成（后续排期）**：

- `asr.start/asr.cancel` 命令与 `clipscribe-engine` 的 ASR 封装尚未接入新核心（后台任务完成后自动写入 transcript/captions 并作为一次可撤销提交的流程待做）；新核心还没有“新建/导入素材并写入 `sources`”的专用命令（目前依赖打开 v1 文件或外部保存 v2 工程）。
- `PathPolicy` 路径授权（按来源区分、只读/可写目录授权）尚未接入新网关；旧 Tauri 的 grant 表仍只服务旧命令。
- 渲染取消已补应用层运行中取消测试，但横屏/方屏/原画幅导出与旧 Electron 抽帧目检、输出性能基线尚未补齐。
- T0.14：`gen-edit-golden.mts` 与 Rust 黄金对照脚本未写（旧 `edit.ts` 的 7 个纯函数对照仍缺可执行证据）。
- 旧前端 `npm run verify` 未执行（当前环境无 `node_modules`）；新增依赖（`ts-rs`）许可证登记与 P1 接口清单/遗留项文档未完成。

### 6.4 P0 收尾（T0.16）与 P1 落地进展（2026-12-23 晚）

> 6.3 是 T0.15 时点的记录，保留作历史。以下为后续完成项，最终以仓库当前代码与 `cargo test --workspace` 结果为准。

**T0.16 后端收官**

- `asr.start` / `asr.cancel` 已注册：后台线程提取音频并调用 whisper.cpp，任务进度/取消走 `TaskRegistry` 与 `clipscribe://task` 事件；完成后由 `drain_asr_completions` 自动写入 transcript/captions（一次可撤销提交），界面刷新工程即可看到新文稿。
- `project.create` 支持 `{ name? , sourcePath? }`：传入 `sourcePath` 时自动探测媒体、建立 source 与首段视频/音频片段，实现「单素材导入即建工程」。
- AI 凭据接入 Windows Credential Manager（`clipscribe-storage::credential`）；`settings.get` 只返回 `hasApiKey`，`settings.update` 中 `ai.apiKey` 明文写入凭据库、空串清除、占位符忽略；`settings.json` 仍不落明文。
- `clipscribe-mcp` 默认命令 `project.view/edit.begin/edit.apply_ops/edit.review/edit.discard` 等 9 个白名单命令；桥增加 `Origin` 拒绝，配置写入应用数据目录 `mcp.json`。

**P1 已落地（2026-12-23）**

- 新增 `clipscribe-ai`（8 个工具、OpenAI 兼容客户端、Agent 循环、工具轨迹）与 `clipscribe-mcp`（MCP JSON-RPC 处理器、回环 HTTP 桥、stdio 代理二进制）。
- Tauri 新增 `ai_chat` / `ai_status` / `mcp_status` / `preview_media` / `pick_path` 命令；启动时拉起 MCP 本地桥，`clipscribe://mcp-session` 事件通知前端。
- 新前端 `src/renderer/v3` 取代旧入口：03 文稿剪辑室（逐句编辑、剪掉这一句、剪口播、加句子、内联 AI 批注）+ 01 剪辑台（素材库、双监视器、V2/V1/A1 多轨、切分/删除/移动/联动、入出点、波形、检查器）+ AI 搭档 + 变更单 + 设置（BYOK/转写输出/MCP）+ 导出弹窗 + 素材/版本视图。旧 `App.tsx` 等文件保留用于回归。
- 浏览器演示后端（不依赖 Tauri）可跑完整 UI 流程；已用 CDP 截图验证文稿、AI 粗剪变更单、应用/撤销、剪辑台切分/播放、设置、MCP、导出弹窗，console error 为 0。
- 契约：32 条命令、16 种 EditOp、49 个 `ts-rs` 生成文件；`npm run typecheck` 与 `npm run build:renderer` 通过。
- 打包与桌面真机冒烟（2026-12-23）：`scripts/package-rust-release.ps1` 已升级为 3.0.0，构建 `ClipScribe.exe` + `clipscribe-mcp.exe` 并生成带 SHA256 与依赖许可证清单的 `ClipScribe-3.0.0-Windows-x64.zip`。解压启动实测：新前端欢迎页正常渲染、应用数据目录生成 `mcp.json`（`command` 已解析为同目录 `clipscribe-mcp.exe` 的绝对路径）；对运行中的本地桥 `tools/list` 返回 `clipscribe_capabilities` / `clipscribe_command`，带 `Origin` 的请求返回 403。
- 最终验证：`cargo test --workspace --locked` 共 184 项通过、1 项真实 ASR 模型测试按设计 ignored；`npm test` 129 项通过、1 项 skipped；`npm run test:worker` 通过；`npm run verify:bindings` 通过。

**仍未完成（见 ROADMAP.md）**

- `PathPolicy` 统一路径授权 crate；`gen-edit-golden.mts` 与 Rust 黄金对照；横屏/方屏/原画幅导出与旧 Electron 抽帧目检、性能基线。
- 旧版链接导入、无损/智能导出、时间线缩略图（P2）；macOS/Linux 验收；正式安装包签名与自动更新。
- 内置 AI 的 6 个技能与 20 场景评测集（原方案 P1 扩展，移至 P2）。

---

## 7. 任务拆分与里程碑

> 粗估单位为“人日”，只用于排期量级判断，不是承诺；不含需求反复、环境问题和 FFmpeg 平台差异的缓冲。单人串行约 6–8 周；可按“领域 + 存储/引擎”两条线并行缩短。

### M0.1 工作区与契约地基（3–5 人日）

| ID | 任务 | 交付物 / 完成标志 | 粗估 |
|---|---|---|---|
| T0.1 | 建根 Cargo workspace，`clip-core` 迁入 `crates/clipscribe-core`，`src-tauri` 改 path，合并 lockfile | `cargo check --workspace` 与 `cargo test -p clipscribe-core` 通过；Tauri 能启动 | 1–2 |
| T0.2 | 新建 `domain/commands/engine/storage/app` 五个 crate 骨架与依赖约束；统一 `AppError` / 错误码 | `cargo test --workspace` 空测试通过；crate 依赖图与第 2.1 节一致 | 1–2 |
| T0.3 | 写 ADR-001（tick）、ADR-002（crate 边界）、ADR-003（ts-rs 绑定导出）、ADR-004（v2 schema）；接入绑定导出脚本 | 4 篇短 ADR + `src/shared/generated/` 首版类型；`verify:bindings` 可运行 | 1 |

### M0.2 领域模型、迁移与存储（6–9 人日）

| ID | 任务 | 交付物 / 完成标志 | 粗估 |
|---|---|---|---|
| T0.4 | `time`、`ids`、`ProjectV2` 及子结构、`ProjectView`、`validate()` 不变量、`IdGen` | 领域单测覆盖 I1–I9；固定 ID 下序列化快照稳定 | 2–3 |
| T0.5 | v1 解析与迁移器（含入出点求交、V/A 链接、字幕/样式、legacy 字段、missing 素材、备份策略） | 6 个 v1 fixture（单段/多段/变速/竖屏/有字幕/空结果）迁移快照通过；无原片也可解析 | 2–3 |
| T0.6 | 项目存储、最近项目、新版 autosave 滚动恢复、settings 文件读写与旧格式兼容 | 临时目录测试通过；`settings_set` 不再是空实现（旧命令适配新服务） | 2–3 |

### M0.3 命令层、历史与草稿会话（8–12 人日）

| ID | 任务 | 交付物 / 完成标志 | 粗估 |
|---|---|---|---|
| T0.7 | 命令注册表/信封/元数据；实现 `timeline.*`、`clip.*`、`sequence.*`、`project.*` 的编辑 ops；跑通 TS 黄金对照 | 第 4.2 节时间线 ops 全有成功/失败测试；`split/move/remove/remove_source_ranges` 与旧黄金一致 | 3–4 |
| T0.8 | 字幕 ops 与重映射：`captions.*`、变速/波纹/排序后的时间重算、样式校验；`captions.replace_all` 可撤销 | 字幕跨切点/落在删除区/变速三类黄金用例全通过 | 2–3 |
| T0.9 | 快照式 `History`（Undo/Redo，100 条，revision 单调） | 连续 20 步随机操作 + 撤销到空 + 重做到底后状态一致；新操作清空 redo | 1–2 |
| T0.10 | `EditSession` 生命周期、过期冲突、整批原子回滚、`SessionReview` diff/回执 | 会话/历史集成测试覆盖 begin/apply_ops/review/apply/discard/stale；一次会话一条历史 | 2–3 |

### M0.4 应用服务、引擎与 Tauri 适配（6–9 人日）

| ID | 任务 | 交付物 / 完成标志 | 粗估 |
|---|---|---|---|
| T0.11 | `AppService` 门面、端口 trait、项目注册表、每工程串行锁、TaskRegistry 与取消 | 无 Tauri 的端到端集成测试：新建→导出→关闭；两个任务并发时互不覆盖 | 2–3 |
| T0.12 | `RenderPlan` 编译；把 ASS 样式字幕、`blurredBackground`、质量预设/1080p 画布从旧 `ffmpeg.ts`/`subtitle.ts` 迁到 Rust；导出进度/取消与导出后 probe 校验；probe/waveform/SRT/文本导出/ASR 接入 engine | 对照导出测试通过（含竖屏、模糊背景、ASS 样式、质量预设、字幕重映射）；取消后无半成品目标文件；错误码统一 | 3–4 |
| T0.13 | Tauri 薄适配器：保留旧命令；新增 `gateway_execute`、`clipscribe://*` 事件桥；`settings_set` 接新服务；路径策略接入 | 旧 `npm run verify` 通过；新命令可从 DevTools/集成测试调用；旧前端回归无变化 | 1–2 |

### M0.5 回归、文档与交付（3–5 人日）

| ID | 任务 | 交付物 / 完成标志 | 粗估 |
|---|---|---|---|
| T0.14 | 黄金对照脚本 `gen-edit-golden.mts`、迁移/导出/边界回归补齐；性能粗测基线（打开/命令耗时） | 对照测试全绿；记录基准数据与机器配置；已知差异清单 | 2–3 |
| T0.15 | 更新架构/schema/命令文档，归档 ADR，新增依赖许可证登记，写 P1 接口清单与遗留项 | P0 验收清单全部勾选；P1 backlog 可直接排期 | 1–2 |

**关键路径：** T0.1 → T0.2 → T0.4 → T0.7 → T0.9/T0.10 → T0.14。T0.3 的绑定导出可等 T0.4 类型稳定后并行；T0.5/T0.6 与 T0.7 可并行；T0.11/T0.12 在 T0.7 的 ops 模型稳定后开始最省返工。

### 7.1 建议的实际推进批次

1. **批次 A（先锁协议）**：T0.1、T0.2、T0.4（先写 tick、ID、`ProjectV2` 最小结构、不变量接口）→ 评审 ADR-001/004 后再写迁移和命令，避免改字段牵一发动全身。
2. **批次 B（先保证旧能力等价）**：T0.5、T0.7、T0.8、T0.14 前半（黄金对照）→ 这是 P0 最核心的价值，先把“和旧行为一样”证明出来。
3. **批次 C（加信任层）**：T0.9、T0.10、T0.11 → 让命令、历史、草稿成为可测试的闭环。
4. **批次 D（接回系统）**：T0.6、T0.12、T0.13、T0.3、T0.15 → 引擎、存储、Tauri 适配与文档收尾。

---

## 8. P1 接口预留（P0 不写实现）

P0 的每一次类型选择都要让 P1 的“两者都做”不需要推倒重来：

| P1 组件 | 依赖 P0 的什么 | P0 必须预留 |
|---|---|---|
| 03 文稿主壳 | `ProjectView`（含 `captions`、句子/词投影、时长）、`gateway_execute`、`history.*` | `ProjectView` 一次返回前端所需全部只读数据；字幕/时长由 Rust 计算；事件含 revision |
| 01 剪辑台精剪 | 同上 + 素材/波形/检查器更新命令 | 所有参数命令化（set_speed/volume/fades/aspect/quality 等）；`history.status` 供工具栏按钮态 |
| 内置 BYOK Agent | `EditSession`、`SessionReview`、命令元数据 `toolsExposed/sessionSafe`、`project.summary` | `SessionReview` 稳定；注册表能导出 JSON Schema 风格工具清单；`edit.begin_session(mode=manual)` |
| 外部 MCP（attach） | 同一 `Gateway` 与 session 服务；只读+草稿工具子集；审批回调 | 命令元数据完整；`AppService` 提供 `tool_catalog(filter)`；可注入事件/确认端口，MCP 层不直接从 Tauri 调命令 |
| 导出自检 | `RenderPlan`、`export.render`、ffprobe 校验结果 | `export.render` 返回可比较的计划摘要与导出后 probe 摘要；导出不出现在 sessionSafe 工具 |
| 权限与安全 | `PathPolicy`、`TaskRegistry` 取消、结构化错误 | 所有错误带 code；文件访问统一走授权表；无 Shell 调用 |

**P1 建议拆分（供排期参考，不在本轮实施）：**

- **P1.0 新壳与人工编辑**：新建 `src/renderer` 新入口（React 19 + Vite，与旧入口可切换），实现 03 文稿主壳与 01 精剪，先接人工编辑与导出，跑通全部 P0 操作；旧入口保留到功能对照通过。
- **P1.1 内置 BYOK**：`clipscribe-ai`，Provider 适配（首发 OpenAI 兼容接口，能适配 DeepSeek/Qwen 等；Anthropic Messages 视需求加适配器）；工具调用循环只访问 `gateway` 的只读+草稿工具；ContextBuilder 文本优先；6 个内置技能；回执/人工确认；自检与失败回滚。密钥进系统凭据库。
- **P1.2 外部 MCP attach**：`clipscribe-mcp`，只绑定 `127.0.0.1`，配对令牌 + Origin 校验；工具目录与内置 Agent 同源、单独过滤；所有 edit 工具要求先 `edit.begin_session`；`apply_session` 在 manual 下向桌面发确认请求；导出/删除不在工具集；请求日志按 session 记录。
- **P1.3 质量**：20 个固定场景评测集（文稿删句、清停顿、字幕样式、9:16、变速、BGM、多素材等）、用户采纳率与撤销正确性统计、外部 Agent 越权测试、打包回归。

---

## 9. 风险、假设与待补清单

| 项 | 说明 / 应对 |
|---|---|
| 预览能力不代表最终渲染 | P0 只保证导出与旧行为一致；P1 03/01 的节目预览若用“低清代理 + 防抖生成”，必须显示“预览近似”，最终以导出结果为准；首版不承诺多轨实时预览 |
| FFmpeg 字幕样式与画幅等价性 | 已确认 Rust 预览 `render.rs` 是简版导出，不含 ASS 样式、模糊背景与 1080p 画布，而旧 Electron 的 `ffmpeg.ts`/`subtitle.ts` 有；P0 把旧 Electron 链路作为行为规范，先写“v1 options → FFmpeg/ASS 参数”对照表（T0.12），再在 Rust 实现并用导出 + 抽帧测试验证，禁止只做“看起来差不多”的降级 |
| 快照内存增长 | 100 步 × 轻量工程（通常 <1MB JSON）可接受；先测量再决定是否改差分；撤销栈不跨会话持久化 |
| 两个 UI 入口并存 | P0 新旧数据文件分开（旧 `draft.clipscribe` vs 新 `v3/autosave`）；项目文件通过 `.v1.bak` 保护；P1 切换后只保留一套入口 |
| 单人开发节奏 | P0 不写 UI 与 AI，是最小可信底座；若时间有限，可先完成 T0.1/T0.2/T0.4/T0.5/T0.7/T0.9 并保留其余任务清单，但不得在无黄金对照的情况下宣称“保留原有功能” |
| MCP / Provider 选型（P1） | P0 不锁死库；P1 开始前单独评审 Rust MCP SDK 的成熟度与许可证、各家工具调用兼容性，再定 ADR-008 |
| 平台 | 以 Windows 10/11 为首发验收平台（与当前打包脚本一致）；其他平台保持可编译，不纳入 P0 验收 |

### 9.1 P0 开始前需要准备的最小输入

- 一组 6 个 v1 测试工程（可用脚本生成，至少包含：单段无字幕、多段 + 变速、竖屏 + 画幅、入出点裁剪、带样式字幕、空片段结果）以及一条 3–10 秒带音轨的小视频样本（用于 FFmpeg 导出对照）。
- 一份确认后的 `ProjectV2` 字段冻结记录（T0.4 结束时产出）。
- 不需要模型 API Key、不需要联网；P0 全程离线可完成与验证。

---

## 10. 与其他文档的关系

- 产品定位、调研、5 套 UI、总体路线：见 [《ClipScribe 3.0 AI 剪辑器初版方案》](./ClipScribe-3.0-AI剪辑器初版方案.md)。
- 界面可交互稿与截图：见 [《UI 概念板》](./ClipScribe-3.0-UI概念板.html) 与 `docs/design/screenshots/`。
- 本文为 P0 的实施基线；代码实现完成后，回到第 6.2 节逐项勾选，并把实际耗时与发现更新到本文件（或新增 P0 完成记录），不修改历史结论。