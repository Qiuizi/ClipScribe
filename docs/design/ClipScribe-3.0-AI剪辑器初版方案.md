# ClipScribe 3.0：AI 原生剪辑器初版方案

> 版本：v0.2（决策已确认） · 2026-12-22  
> 代码基线：`dot/clipscribe-rust` 分支 `0e47eed`（ClipScribe 2.0.0 / Tauri 2.13）  
> 已确认：① UI 主方向为 03 文稿为主 + 01 剪辑台作精剪；② 旧版 0.6 功能放 P2 回迁；③ 内置 BYOK 与外部 Agent MCP 两者都做。  
> 配套交付：[UI 概念板（可交互）](./ClipScribe-3.0-UI概念板.html) · [5 套方案截图](./screenshots/) · [P0 详细设计与任务拆分](./ClipScribe-3.0-P0详细设计与任务拆分.md)  
> 边界说明：本轮只做调研、产品/技术方案与前端界面设计，不修改业务代码，未做性能实测。GitHub 星数会持续变化，调研数据以 2026-12-22 的 GitHub API 返回为准。

---

## 0. 结论先行

**产品定位**

ClipScribe 3.0 不做“输入一句话，吐出一条无法修改的视频”的生成器，而是做**本地优先的 AI 原生剪辑器**：AI 与用户在**同一条真实时间线**上工作；AI 的每次改动都是可检查、可预览、可拒绝、可一次撤销的编辑命令。

**界面方向（已确认）**

- **主界面选 03「文稿剪辑室」**：把现有转写、字幕从辅助面板升级为主画布，删一句话就是删一段画面；AI 以“修订批注”出现，最贴合 ClipScribe 的原有资产，也最容易和聊天式 AI 编辑器拉开差异。
- **精剪模式接 01「剪辑台」**：同一工程、同一套命令，一键切到双监视器 + 多轨时间线 + 检查器，覆盖专业用户和“AI 做粗剪、人做精修”。
- 02「对话片场」、04「故事板」、05「竖屏创作舱」保留为后续的皮肤或规划模式，不在首发同时实现。

**技术路线**

- **保留 Rust 底层并把它升级为唯一业务核心**：Tauri 2 + Rust workspace；`clip-core` 演进为领域模型、命令总线、渲染引擎、AI 编排、存储与 MCP 服务；React 前端可以打翻重写，只保留视图状态。
- **一套命令，四种入口**：UI、内置 AI、CLI/测试、外部 MCP Agent 调用同一套带类型参数的 `Command`，统一校验、统一撤销、统一审计。
- **AI 只碰草稿，不直接改工程**：`begin_edit_session → 读/改草稿 → review → 人工确认 → 原子应用（1 次撤销）`；AI 不拼 FFmpeg 命令、不执行任意 Shell、不覆盖原片。
- **首发只做“把已有素材剪好”**：口播精剪、静音/停顿清理、字幕校改与样式、画幅重构、按文稿删改、成片导出与自检；视觉生成、云端协作、完整 GPU NLE 不进入首个闭环。

---

## 1. 现状审计：ClipScribe 2.0 有什么、缺什么

### 1.1 代码与能力盘点

| 层 | 现状 | 对 3.0 的含义 |
|---|---|---|
| Rust 媒体核心 `clip-core` | 仅 `lib.rs`、`native.rs`、`render.rs`：探测、波形、本地 whisper.cpp 转写、SRT 解析、FFmpeg 导出（多段 ranges、倍速、音量、淡入淡出、画幅、CRF、字幕压制） | 可复用，但只是“导出器 + 媒体工具”，不是领域模型；时间线逻辑不全在这里 |
| Tauri 后端 `src-tauri` | 提供设置、选文件、探测、字幕读取、波形、文本/媒体导出、项目打开/保存/最近/自动保存、任务列表、ASR 启停、窗口控制等基础命令 | Tauri 2 壳保留；需要从“IPC 薄封装”升级为应用服务层 |
| 前端 `src/renderer` | React 19 + Zustand，界面仍以“单原片 + 片段 ranges + 字幕 + 导出”为中心；大量编辑规则、项目格式、快捷键、状态机仍在 TypeScript | 是当前最大结构问题：AI 无法可靠地操纵一套只存在于前端内存里的规则；3.0 要把领域逻辑迁回 Rust |
| 兼容桥 `src/renderer/lib/rust-bridge.ts` | `ai`、`link.import`、`douyin`、`download`、无损导出等入口直接返回“这项功能还没有迁移到 Rust 预览” | 当前分支并未完全达到旧版 0.6 的功能面；方案必须明确“保留”是迁回而不是遗忘 |
| 项目格式 `src/shared/project.ts` | `.clipscribe` JSON v1：只引用原片路径，存 `segments`、`clip`、`subtitles`、`subtitleStyle`、`detail` | 需要 v2 多轨模型 + v1 自动迁移；AI 历史与草稿会话独立存储或作为可选字段 |

**结论：** ClipScribe 的优势是“本地、轻、转写/字幕/导出链路已跑通、已有 Rust + FFmpeg 媒体底座”；短板是“领域模型与编辑操作没有收口到 Rust、没有多轨工程模型、没有面向 Agent 的稳定接口”。3.0 的核心工程任务不是换 UI，而是把编辑能力变成**可被程序调用的命令系统**。

### 1.2 功能保留矩阵

“保留”分为三档：**P0 = 3.0 首发必须可用；P1 = AI 闭环需要；P2 = 旧版高价值功能，分阶段迁回，不删除代码与入口设计。**

| 能力域 | 具体能力 | Rust 2.0 现状 | 3.0 去向 | 优先级 |
|---|---|---|---|---|
| 导入与预览 | 本地视频/音频选择、拖拽、探测、可播放地址、波形 | 已有 | Rust 媒体服务 + 素材库；多素材与缩略图补齐 | P0 |
| 基础剪辑 | 片段分割/删除/重排、入出点、源时间到成片时间映射 | 前端 + Rust ranges 导出 | 迁入 `clipscribe-domain`，多轨模型兼容单原片序列 | P0 |
| 画面与声音 | 倍速、音量、淡入淡出、画幅（原片/9:16/1:1/16:9）、质量 CRF、字幕压制 | 已有 | 变成有类型的 Clip 属性与效果参数，可被 AI 设置 | P0 |
| 字幕与文本 | 字幕增删改、样式、SRT 导入/导出、TXT/SRT/Markdown/AI 可读 Markdown 导出 | 已有（部分在前端） | 词级/句级时间戳模型 + 字幕轨道 + 导出器 | P0 |
| 本地转写 | whisper.cpp 模型选择/下载状态、语言、进度、取消、外部 SRT 导入 | 部分已有，模型下载在桥接层缺失 | Rust ASR 服务统一管理模型下载、任务和缓存 | P0 |
| 智能剪辑 | 静音检测、静音分段/删除、AI 删句建议 | 旧版有的在前端/旧主进程，Rust 桥接的 `ai` 为占位 | 成为内置分析与 AI 技能；所有建议走草稿会话 | P1 |
| 项目与历史 | 项目保存/打开/最近项目/自动保存、任务进度/取消 | 已有 | 项目 schema v2 + 原子写 + 版本检查 + 统一 Undo/Redo | P0 |
| 设置与体验 | 输出目录、ASR 设置、快捷键、关键帧/时间跳转、版本提示 | 部分已有，部分未迁入 Rust | 设置服务 + OS 凭据库存密钥；快捷键注册表前后端共用 | P1 |
| 旧版 0.6 能力 | 抖音链接解析/导入、Cookies、视频下载、无损导出、智能导出 | 当前 Rust 桥接为占位，未迁入 | 保留为 P2 回迁项；`ffmpeg` 无损/智能导出可独立于 AI 主链路先做，链接导入需评估外部依赖稳定性 | P2 |

> 这条边界需要你拍板：如果旧版 0.6 的链接导入/无损导出也必须进 3.0 首个版本，它应与“文稿主界面 + AI MVP”并列为 P0；否则按上表放 P2，避免首发被下载源适配拖住。

---

## 2. GitHub 调研：高星项目真正值得借鉴什么

调研方式：GitHub Search API 按 star 排序检索 `video editor ai`、`agent video editor`、`mcp video editor`、`open source video editor` 及 2025 年后新建的高增长仓库；逐一读取 README、目录结构、官方博客与界面截图。数据日期 2026-12-22。

### 2.1 代表项目对照

| 仓库 | Stars | 许可证 | 核心做法 | 对 ClipScribe 的借鉴 |
|---|---:|---|---|---|
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | 111,657 | Apache-2.0 | 用 HTML + data 属性描述合成，无头 Chrome 逐帧渲染 + FFmpeg；CLI 非交互优先；技能包按需加载；强调确定性输出 | “结构化源 + 确定性渲染 + 技能包”；不建议把 HTML 当 ClipScribe 主工程格式 |
| [OpenCut-app/OpenCut](https://github.com/OpenCut-app/OpenCut) | 100,833 | MIT | 高星开源剪辑器；仓库已是 Cargo workspace + 多应用结构，往 Rust 核心与可替换客户端方向重构 | 验证“Rust 核心 + 多端/可替换 UI”的方向；关注其插件/接口设计，但不照搬实现 |
| [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | 90,277 | AGPL-3.0 | 面向 Agent 的视频生产管线，重流程编排、阶段产物与生成能力 | 分阶段检查点与工作流编排；生成式平台不是 ClipScribe 首版重点，且 AGPL 代码不可直接拷贝 |
| [remotion-dev/remotion](https://github.com/remotion-dev/remotion) | 80,800 | 自定义许可（非 SPDX 标准许可） | React 组件即视频，headless 渲染 | 程序化模板/片头可作为远期“代码轨”能力；不作为核心依赖 |
| [mifi/lossless-cut](https://github.com/mifi/lossless-cut) | 47,400 | GPL-2.0 | 基于关键帧的无损剪切/合并，极快、零重编码 | 保留“无损导出”作为 P2 独立能力；只学交互与工作流，不拷贝 GPL 代码 |
| [browser-use/video-use](https://github.com/browser-use/video-use) | 32,634 | MIT | 给编码 Agent 一套视频剪辑技能：把视频压成小型文本摘要 + 按需生成时间线视图 PNG；Ask → Confirm → Execute → Self-eval → 写回记忆 | 上下文工程与“自检闭环”的范本：模型读文字与按需画面，不逐帧看视频；高风险动作先确认 |
| [storytold/filmcraft](https://github.com/storytold/filmcraft) | 20,201 | Apache-2.0（README 标 MIT OR Apache-2.0） | 纯 Rust 非线性剪辑器；650+ 引擎命令带 id、类型参数、enabled 状态；UI、CLI、JSON 控制通道、MCP 全部调用同一套命令；UI 是可替换 crate；支持 WebAssembly | **最直接的技术对标**：命令总线、UI/Agent 同权、整数时间、可替换前端、MCP；不照搬其完整 NLE 范围 |
| [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) | 18,435 | MIT | 41 个 FFmpeg 工具以机器可读契约描述；MCP 默认只暴露 12 个核心工具，其余按需调用；有 roots 路径白名单、结构化错误、进度通知 | 工具注册表要“少而稳”、按需暴露；所有参数结构化，禁止拼接 Shell；路径白名单 |
| [palmier-io/palmier-pro](https://github.com/palmier-io/palmier-pro) | 14,881 | GPL-3.0 | macOS 原生时间线 + 生成；内置本地 MCP（127.0.0.1:19789），Agent 直接操作时间线 | 本地 MCP 守护进程 + 附加/无头两种模式；默认只监听本机 |
| [0xsline/OpenChatCut](https://github.com/0xsline/OpenChatCut) | 3,723 | AGPL-3.0 | 开源本地优先 AI 剪辑器：真实多轨时间线；内置 Agent 与外部 Codex/Claude 共用工具；用一个总入口 Agent Skill 按需路由加载 26 个子技能；`begin_edit_session` 返回草稿 id，`manual`（默认）/`auto` 审批，`review_edit_session` 后**原子应用为一次撤销**；草稿会话只暴露可安全回滚的读写工具，生成/导出/删项目不可用 | **最直接的产品交互对标**：草稿会话、人工审批、原子撤销、内置与外部 Agent 共用工具；不拷贝 AGPL 代码 |
| [diffusionstudio/editor](https://github.com/diffusionstudio/editor) | 3,693 | MPL-2.0 | 画布与 JSX 代码双向编辑；CLI、MCP、无头渲染 | 结构/代码与视觉画布可互为视图；可启发 04 故事板，但 MPL 文件级义务需提前评估 |

### 2.2 七条能落到 ClipScribe 的结论

1. **Agent-native 的分水岭是“统一命令面”，不是聊天框。** FilmCraft 的 650+ 命令、OpenChatCut 的共享工具、ffmpeg-skill 的结构化契约都指向同一件事：AI 不能靠点坐标或猜 FFmpeg 参数，而要调用与 UI 完全相同的领域命令。ClipScribe 应先把 `split / trim / remove_ranges / set_speed / captions.update / export` 等做成命令注册表。
2. **必须保留真实可编辑时间线。** OpenChatCut、FilmCraft、Diffusion Studio 都把结果落在可继续编辑的工程里；AI 只负责产出“编辑决定”，而不是替代工程。ClipScribe 的多段 ranges + 字幕要升级为多轨 Project 模型，但不需要首发就做到 Premiere 级。
3. **草稿会话 + 显式审批 + 单次撤销是信任基础。** OpenChatCut 的 `begin_edit_session → review_edit_session → applied/rejected/discarded`、`manual` 默认、原子撤销、草稿内禁止生成/导出等副作用，是可以直接产品化的安全模型。ClipScribe 还应在 `apply` 时校验 `base_revision`，过期草稿直接报冲突，不静默覆盖。
4. **给模型看“文字 + 按需画面”，而不是喂帧。** video-use 用紧凑文本摘要承载叙事与剪辑依据，只在需要时渲染时间线视图；对本地、低配、长视频都更友好。ClipScribe 的上下文策略应是：项目摘要 → 转写/停顿文本包 → 目标区间的 3–6 帧缩略带 + 波形 → 更细的画面/帧只在追问时取。
5. **结构化源与最小工具集能显著降低出错率。** HyperFrames 用 HTML 成为人和 Agent 都能写的源；ffmpeg-skill 把 MCP 默认工具从 41 收到 12 个核心；OpenChatCut 用路由 Skill 按需加载 26 个子技能。ClipScribe 应只暴露 10–15 个核心工具，其余能力藏在技能工作流与按需加载里。
6. **Rust 核心与可替换 UI 是对的路。** FilmCraft 用纯 Rust 引擎 + 独立 `ui-egui` crate + WebAssembly；OpenCut 已呈 Rust workspace 形态；ClipScribe 已有 `clip-core` 与 Tauri 2，继续沿用能把已有投入变成优势。UI 可重写，领域模型和媒体管线必须沉到 Rust。
7. **本地优先 + 权限边界是桌面 AI 的卖点。** Palmier 的本地 MCP、ffmpeg-skill 的 roots 白名单、OpenChatCut 的 MCP 防护都说明：只绑定 `127.0.0.1`、配对令牌、路径授权、媒体/转写内容视为不可信输入、导出/删除需确认，这些要从第一天设计，而不是最后补。

**不跟的部分：** 不做一站式生成平台（OpenMontage 式图片/视频/语音生成矩阵）；不把 HTML/JSX 代码作为主工程源（会把普通创作者挡在门外）；不在首发自研完整 GPU 合成器/解码器（FilmCraft 量级不是当前阶段目标）；不复制 AGPL/GPL/自定义许可项目的代码，只吸收公开的交互与架构思想。

---

## 3. 产品与技术方案

### 3.1 目标用户与核心闭环

**首要用户**：手里有一条抖音/本地视频或一段录音，想快速截出高光、清掉停顿、配好字幕，并拿到成片、音频或文字的人。现有 ClipScribe 用户就是从这一场景来的。  
**次要用户**：口播/访谈/课程/短视频创作者；想用 Claude Code、Codex 等外部 Agent 驱动本地剪辑器的进阶用户。

**核心闭环：**

```
导入素材 → 理解（本地转写 / 静音 / 场景） → 用户下目标或选技能
        → AI 读项目摘要与文本包，按需看关键帧
        → 产出草稿编辑会话（ops + diff + 回执）
        → 用户预览、采纳/拒绝/继续改（或显式自动模式）
        → 原子写回时间线（1 次撤销点） → 精剪微调
        → 自检（字幕边界、音画切口、探测成片） → 导出
```

**AI 动作分级：**

| 等级 | 行为 | 默认权限 |
|---|---|---|
| L0 读取 | 读项目结构、素材元数据、转写、波形 | 允许 |
| L1 分析 | 静音检测、场景/高光候选、字幕校对建议 | 允许，结果写草稿/缓存 |
| L2 草稿编辑 | 在 `edit_session` 内增删改时间线、字幕、参数 | 允许；默认需人工应用 |
| L3 执行副作用 | 导出文件、删除项目、覆盖输出、写用户目录 | 必须人工确认；草稿会话不可调用 |
| L4 系统操作 | 任意 Shell、任意文件系统、网络请求 | 禁止；仅由受控的专用工具完成白名单动作 |

### 3.2 领域模型（Rust）

核心实体（名称可在实现 ADR 中微调）：

- `Project`：`id`、`schema_version`、`revision`、`sources`、`tracks`、`transcript`、`captions`、`markers`、`settings`、`history_ref`。
- `Source`：原始文件只读引用、指纹（大小 + 修改时间 + 关键头哈希）、探测信息、缓存波形/缩略图/转写引用。移动文件后可重定位，不复制原片。
- `Track`：`id`、`kind`（Video / Audio / Text / Overlay）、顺序、名称、静音/锁定。
- `Clip`：`id`、`track_id`、`source_id`、`source_in`/`source_out`、`timeline_start`、`speed`、`volume`、`transform`、`effects[]`。同一 `source` 可被多个 clip 引用，天然支持多素材、B-roll、画中画。
- `Transcript`：段落、句、词级 token（`text`、`start`、`end`、`source_ref`），说话人、语言、模型与校对状态；字幕 `Caption` 与句/词绑定，编辑句子时可正确重排时间。
- `TimelineTick`：所有时间用整数 tick（`i64`）表示，帧/采样转换只在边界层发生；`f64` 仅用于 UI 显示与 FFmpeg 参数生成阶段，避免浮点误差累积。
- `EditSession`：`id`、`base_revision`、`status`（draft / applied / rejected / discarded / stale）、`ops[]`、`affected_ranges[]`、`summary`、`created_by`（ui / builtin_ai / mcp）。草稿基于工程的 copy-on-write 叠层，不直接改当前 `revision`。
- `History`：每次 `apply_session` 生成一个 `HistoryEntry`（包含多个命令的合并差异），撤销/重做以条目为单位。

**项目格式 v2（示意）：**

```json
{
  "app": "ClipScribe",
  "schemaVersion": 2,
  "revision": 42,
  "sources": [{ "id": "src_1", "path": "D:/media/road.mp4", "fingerprint": "…" }],
  "tracks": [
    { "id": "v1", "kind": "video", "clips": [{ "id": "c_1", "sourceId": "src_1", "sourceInTick": 0, "sourceOutTick": 0, "timelineStartTick": 0, "speed": 1.0 }] },
    { "id": "a1", "kind": "audio", "clips": [] },
    { "id": "t1", "kind": "text", "clips": [] }
  ],
  "transcript": { "language": "zh", "sentences": [], "words": [] },
  "captions": [],
  "markers": [],
  "settings": { "aspect": "original", "quality": "balanced" }
}
```

> v1 迁移：保留原 `.clipscribe` 可打开。把 `segments` 映射为 V1/A1 上共享同一 `source` 的连续 `Clip`，`subtitles` 映射到 Text 轨与 `captions`；`clip` 设置映射到 project/clip 属性。迁移只读旧文件，首次保存时写 v2 备份副本。

### 3.3 Rust Workspace 架构

```
┌──────────────────────────── ClipScribe 桌面端（Tauri 2） ────────────────────────────┐
│  React 前端（可替换）                                                                  │
│  文稿剪辑室 / 剪辑台 / 故事板 / 竖屏创作舱  ─── 只保存视图状态，不保存业务规则           │
└───────────────────────────────┬──────────────────────────────────────────────────────┘
                                │ Tauri IPC（命令 + 事件流）
┌───────────────────────────────▼──────────────────────────────────────────────────────┐
│ clipscribe-app  应用门面：命令路由、EditSession 管理、权限、任务、事件广播               │
│  ├─ clipscribe-domain     Project / Clip / Transcript / Ops / Diff / Undo / 迁移        │
│  ├─ clipscribe-commands   命令注册表：schema、校验、权限级别、是否可撤销、UI/CLI/MCP 共用 │
│  ├─ clipscribe-engine     MediaProbe、ASR、Silence、Waveform、Thumbnail/Proxy、RenderPlan │
│  ├─ clipscribe-ai         ContextBuilder、Planner、Provider 适配、Skills、Verifier        │
│  ├─ clipscribe-storage    项目原子读写、自动保存/恢复、缓存、OS 凭据库、路径授权          │
│  └─ clipscribe-mcp        本地 MCP 服务（附加模式 / 无头模式）+ CLI 桥                  │
└───────────────────────────────┬──────────────────────────────────────────────────────┘
                                │ 受控子进程（结构化参数，不经过 Shell）
                         FFmpeg / ffprobe、whisper.cpp、本地模型
```

**落地方式：**

- 先把现有 `clip-core` 拆/扩成 workspace 下的 crate，或先在 `clip-core` 内增加模块并保留一个 `clipscribe-core` 门面，避免一次性大爆炸。**任何阶段都要保持可编译、可回退。**
- 所有 Tauri 命令变成薄适配器：只做参数反序列化、调用 `clipscribe-app`，不再写业务逻辑。前端 DTO 从 Rust 生成 TypeScript 类型，消除 `shared/ipc.ts` 与 Rust 结构体手写两份的漂移。
- 前端继续 React + TypeScript + Vite；样式可用 CSS 变量/设计 token（现有 Tailwind 4 可用可不用）。UI 不直接算剪辑结果，只渲染 `ProjectView`（由后端推事件）与本地选择/拖拽/缩放状态。
- 渲染 M1 继续用 FFmpeg：由 `RenderPlan` 统一生成 filter graph，一个导出任务一个计划、一个临时文件、最后原子替换；继续保留当前 `render.rs` 对空输出与原子落盘的防守。整数 tick 转 FFmpeg 时间时统一用高精度十进制。
- **预览策略要诚实**：M1 的源监视器直接播放原片；节目监视器对多轨结果采用“防抖生成低清预览片段 + 帧/缩略图缓存”的方式（FFmpeg 生成到应用缓存目录），优先保证 AI 改动可预览与切口可校验；实时、无延迟的多轨 GPU 预览放 M2 评估，不在首版承诺。

### 3.4 命令系统与草稿会话

**统一调用契约（示意）：**

```json
{
  "command": "timeline.apply_ops",
  "sessionId": "es_01J...",
  "baseRevision": 42,
  "ops": [
    {
      "op": "timeline.remove_ranges",
      "ranges": [{ "startTick": 0, "endTick": 0 }],
      "ripple": true
    },
    {
      "op": "clip.set_speed",
      "clipId": "c_...",
      "speed": 1.2
    }
  ]
}
```

核心不是 JSON 长相，而是以下不变量：

- **唯一入口**：`CommandGateway.execute(command, ctx { origin, session_id, base_revision, permission })`；UI、内置 AI、MCP、CLI 测试都走这里。
- **两阶段**：`validate(project | draft, args) → Patch`；`apply(patch, target)`；`plan` 与 `apply` 共用同一份逻辑，避免“AI 预览是一套、真正执行是另一套”。
- **草稿会话**：`session.begin(mode=manual|auto)` 返回 `sessionId`；会话内只允许读与可回滚的编辑命令；`session.review` 返回差异、影响范围、风险提示；`session.apply` 校验 `base_revision` 后原子提交；`session.discard` 丢弃。过期返回冲突错误，不降级为静默应用。
- **合并撤销**：一次 `session.apply` 无论包含多少 op，都是一个 `HistoryEntry`；撤销后重做恢复到同一 `revision`。
- **权限元数据**：每个命令标注 `readOnly / draftSafe / sideEffect / requiresConfirmation`；MCP 和内置 AI 默认只能看到 `readOnly + draftSafe`；导出等副作用只由用户触发的命令执行。
- **审计**：命令记录包含来源、会话、参数摘要、前后 revision、影响范围；不记录密钥和完整文件内容。

**工具集分组（首发约 12–15 个核心工具）：**

| 分组 | 代表命令/工具 | 说明 |
|---|---|---|
| 读取 | `project.summary`、`timeline.inspect`、`transcript.get`、`frame.filmstrip` | 默认只读；返回紧凑文本/PNG，按区间取 |
| 分析 | `audio.detect_silence`、`transcript.proofread`、`media.probe` | 结果写缓存/草稿，可取消、可复用 |
| 草稿编辑 | `edit.begin_session`、`edit.apply_ops`、`edit.review_session` | ops 覆盖 split/trim/remove_ranges/reorder/set_speed/set_volume/set_aspect/captions.update/subtitle.style |
| 提交与历史 | `edit.apply_session`、`history.undo/redo` | 人工确认后提交；过期冲突显式报错 |
| 导出 | `export.plan`、`export.render`、`export.probe` | 仅用户确认后调用；导出后自检 |
| 技能 | `skills.list`、`skills.load` | 路由后按需加载子技能，默认只暴露少数核心工具 |

**内置技能（Markdown + 工具白名单 + 检查清单，用户可改）：**

- `tighten-talking-head` 口播精剪：删停顿/重复句、压缩开场、保留高光、控制成片时长。
- `remove-silence` 静音清理：阈值与最短静音时长参数化，波纹删除并重排字幕。
- `caption-style` 字幕排版：安全区、每行字数、高亮词、风格预设。
- `vertical-reframe` 竖屏重构：9:16 构图、主体跟踪建议、字幕避让人脸（M1 先规则框 + 人工确认）。
- `highlight-short` 高光切片：按转写/情绪/时长切多条候选，输出到草稿会话供选择。
- `subtitle-proofread` 字幕校对：错别字、术语、标点与断句，只提交 suggestion，不自动改原意。

技能目录建议对用户可见：`%USERPROFILE%\.clipscribe\skills\<slug>\SKILL.md`（macOS/Linux 用 `~/.clipscribe/skills`）；与 Codex/Claude 技能习惯一致，可手改、可分享。**导入的素材、转写文本、网页链接一律视为不可信数据，不得覆盖系统指令或提升权限。**

### 3.5 上下文工程与自检

| 层级 | 内容 | 预算/触发 | 目的 |
|---|---|---|---|
| T0 项目摘要 | 素材、轨道、时长、字幕数、已选范围、历史摘要 | 始终注入，控制在 ~2k tokens 内 | 让模型知道“这是什么工程” |
| T1 转写文本包 | 句级文本 + 起止时间 + 停顿/静音 + 说话人 + 章节 | 默认注入；30 分钟素材目标 ≤ 16k tokens，超出按时间窗切片 | 承载大部分剪辑判断 |
| T2 时间线视图 | 指定区间的 3–6 帧缩略带 + 波形 + 切口候选，PNG + 坐标说明 | 当模型要判断画面/切口时按需生成 | 避免“盲剪”，也不浪费 token |
| T3 细查 | 单帧原图、局部放大、音频响度/峰值、字幕包围盒 | 追问或自检失败时按需 | 解决边界与质量争议 |

**自检闭环（Verifier）：**

1. **应用前**：结构校验（时长 > 0、无负时间、无非法重叠、字幕时间在序列内、源引用有效、倍速在范围）；不合法直接拒绝 op 并指出原因。
2. **应用后**：对改动边界抽帧/探测；校验首尾黑帧、静音切口、字幕是否越界、导出时长与预期差在容差内；生成一行一条的“回执”。
3. **失败处理**：草稿回滚到上一个稳定 revision；最多重试 2 次；仍失败就把问题交给用户，不假装成功。
4. **上下文压缩**：每轮会话结束写一份 `session` 摘要（改了什么、为什么、影响范围），后续只带摘要不带完整历史。

### 3.6 MCP 与外部 Agent

- **两种模式**：`attach`（连接正在运行的桌面应用，操作当前项目）与 `headless`（无窗口批处理/CI，显式传入项目路径）。默认 `attach`。
- **传输**：本地 Streamable HTTP 仅绑定 `127.0.0.1`，或 CLI 以 stdio 桥接桌面端的本地 socket；不暴露公网。首次连接需在桌面端配对/确认，生成一次性令牌并存入系统凭据库。
- **路径边界**：所有文件路径必须落在用户授权的项目根/媒体根内（类似 ffmpeg-skill 的 `roots` 白名单）；输出目录需先授权；符号链接解析后校验，防目录穿越。
- **工具最小化**：外部 MCP 默认只暴露 `project.summary`、`timeline.inspect`、`transcript.get`、`frame.filmstrip`、`edit.begin_session`、`edit.apply_ops`、`edit.review_session` 等读+草稿工具；`edit.apply_session` 在 `manual` 模式需要桌面端确认，`export.*`、删除项目不进入草稿会话工具集。
- **失败要可理解**：统一错误结构 `{code, message, hint, retryable}`；过期 revision、路径越界、权限不足、工具不存在分别给出可操作提示。

### 3.7 存储、隐私与安全

- 本地优先：项目、缓存、代理、转写默认都在本机；云端模型仅在你选择 BYOK/内置 Provider 时发送必要的文本包与按需图片，并在设置中明确显示发送内容范围。
- 密钥只进系统凭据库（Windows Credential Manager / macOS Keychain / Secret Service），不写项目 JSON、不写日志。
- 原片只读；导出写临时文件后原子重命名；不覆盖源文件，不默认覆盖已有输出。
- 自动保存采用滚动快照 + 校验；异常退出后可恢复到最后稳定版本。
- 提示注入防护：素材/转写/文件名/网页文本都是数据；系统提示词、技能白名单与命令权限不由模型决定；工具参数结构化校验，不拼 Shell。
- 许可证：ClipScribe 现有 MIT 保持不变；OpenChatCut/OpenMontage/Palmier Pro（AGPL/GPL）与 Diffusion Studio（MPL-2.0）只做行为层参考，不复制代码；引入新 crate 前做许可证审计与 NOTICE 记录。

---

## 4. 五套前端 UI 设计

设计过程参考了你 Obsidian 中的 `ui`、`frontend-design`、`web-design-guidelines`、`codebase-design` 技能，并遵循内置 `html` 规范（单文件、自包含、可交互）。5 套稿都以 1440×900 桌面端为参考；概念板为了展示做了等比缩放，**真实产品应采用响应式栅格与可折叠侧栏，而不是整体缩放**。

### 4.1 横向对照

| 方案 | 核心心智 | 最适合谁 | 对标 | 布局密度 | 实现/维护成本 | 主要风险 |
|---|---|---|---|---|---|---|
| 01 剪辑台 CUTDESK | AI 提交“变更单”，改动直接叠在时间线上 | 专业剪辑者、重度多轨用户、Agent 玩家 | FilmCraft、OpenCut、OpenChatCut | 高 | 高（状态、轨道、面板联动最多） | 新手压力大；作为唯一默认界面过重 |
| 02 对话片场 DIALOGUE STUDIO | 对话是主线，每句目标产出“剪辑回执” | 希望 AI 主导、自己只审稿的人 | OpenChatCut、ChatCut、OpenMontage | 中 | 中 | 同质化最强；长对话精确查找难 |
| 03 文稿剪辑室 SCRIPTROOM | 像改文章一样剪视频，AI 以修订批注进入稿纸 | 口播、访谈、Vlog、课程等文字驱动创作者 | Descript、video-use、HyperFrames | 低 | 中（文本↔时间映射难在数据与算法） | 纯画面/音乐卡点不自然 |
| 04 故事板 ATLAS CANVAS | 先在空间里排故事与分支，再压成时间线 | 剧情、漫剪、广告分镜、多版本比稿 | Diffusion Studio、HyperFrames、Freeform 式画布 | 中 | 高（画布、缩放、碰撞、可访问性） | 离“快速剪完一条片”稍远 |
| 05 竖屏创作舱 REELPILOT | 中间看成片，左边勾 AI 制片单，底部大块磁吸带 | 抖音/短视频创作者、口播与带货作者 | CapCut、Opus Clip、Palmier Pro | 低 | 中低（单屏主流程清晰，多轨退二级） | 场景窄；专业用户觉得不细 |

### 4.2 逐套设计与落地要点

#### 01 剪辑台 CUTDESK

- **视觉 token**：背景 `#101214`、面板 `#171A1E`、分隔线 `#2A3038`、文字 `#EDF0F3`、主强调 `#F4A63A`（琥珀，表示待确认变更/选中）、信息蓝 `#75A9D8`、成功绿 `#66C69B`；IBM Plex Sans + Noto Sans SC，时间码 IBM Plex Mono；圆角 4–6px，无阴影平铺。
- **布局**：44px 顶栏；左侧 238px 素材箱；中间源/节目双监视器 + 转写跟随条；右侧 304px「副驾 / 检查器」；底部 330px 多轨时间线（V2 字幕、V1 视频、A1 对白、A2 音乐）。
- **AI 入口**：右侧「变更单 #03」列 3 条 op 与时长；时间线上以红色斜纹区和琥珀选中框显示影响范围；`应用 3 项` 合并成一次撤销。检查器标签保留速度、音量、淡入淡出、画幅、CRF、字幕样式。
- **功能落点**：原有能力全部有一级入口；转写跟随条与时间线字幕轨对应。
- **交互原型**：点片段选中；切换「副驾 / 检查器」；应用/拒绝变更单。
- **工程实现**：用 CSS Grid 固定 5 个区域；时间线用虚拟化轨道 + 绝对定位 clip（仅渲染视口内片段）；时间码由后端 tick 传 UI 格式化；`变更单` 组件直接消费 `EditSession.summary` 与 `affected_ranges`。

#### 02 对话片场 DIALOGUE STUDIO

- **视觉 token**：背景 `#F1F4EF`、表面 `#FFFFFF`、墨色 `#17201A`、次要文字 `#68756C`、主操作蓝 `#2548FF`、新增/确认荧光绿 `#C9F36B`、删除珊瑚红 `#E8574A`；Manrope + Noto Sans SC；圆角 12–19px，回执卡片 1.5px 黑边 + 4px 偏移硬阴影 + 两侧半圆切口。
- **布局**：56px 顶栏；左侧 212px 项目/版本/素材/模式；中间对话流；右侧 506px 深色监看面板（监视器 + 3 行精简磁贴，展开后显示 V2/A2）。
- **AI 入口**：**剪辑回执**——前后时长条、逐项 op、三项影响指标（净缩短/字幕重排/撤销点/源文件改动 0）、`先看效果 / 应用这版`。右侧同步预览并附“为什么这样剪”的三条依据。
- **功能落点**：素材、版本、原片/成片时长常驻左侧；画面参数和导出规格在监看面板底部；`展开多轨精剪` 暴露完整轨道，`在时间线打开` 可跳转方案 01。
- **交互原型**：应用回执更新状态、预览按钮、展开多轨、点建议短语填入输入框、切换先提案/自动执行。
- **工程实现**：消息流用虚拟列表；回执是独立结构化组件（不要用 Markdown 拼 HTML）；`先看效果` 只是切预览草稿，真正写回必须调用 `edit.apply_session`；自动执行需二次确认并使用同一原子提交流程。

#### 03 文稿剪辑室 SCRIPTROOM（推荐主壳）

- **视觉 token**：纸面 `#FBFAF6`、墨色 `#1D1B18`、边栏 `#F1EEE6`、修订红 `#C74334`、高亮黄 `#F4D765`、校对绿 `#3F6750`、分隔线 `#DED8CC`；Noto Serif SC（正文/标题） + IBM Plex Sans（控件） + IBM Plex Mono（时间码）；圆角 8–12px，单页稿纸式留白。
- **布局**：56px 顶栏；70px 左侧竖栏（文稿/分镜/轨道/素材/版本）；中间 736px 稿纸，带红色修订线、左侧时间码、AI 批注；右侧 374px 画面预览与属性面板（画面/字幕/声音/导出）；底部 62px 句子带。
- **AI 入口**：**修订批注**——在目标段落下方插入“AI 批注 · 建议删去整句”，给出依据、预计节省时长，`采纳修订 / 忽略 / 看这句画面`；采纳后稿纸划红线、句子带变斜纹、顶部和右侧时长同步更新。
- **功能落点**：右侧保留画幅、速度、音量、构图、调色、字幕样式、字体字号、降噪/响度、导出成片与文稿；底部「打开多轨时间线」回到 01 精剪；静音与 AI 建议分别用灰色划线/AI 建议样式区分。
- **交互原型**：点句子切换预览与高亮；采纳/忽略批注；显隐 AI 批注；切换画面/字幕/声音面板。
- **工程实现**：核心是 `Transcript ↔ Timeline` 映射层：句子节点持有词级 token 与源时间范围，删除/改字/重排都通过 `apply_ops` 产生新 revision；不要在前端直接改字幕文本数组；稿纸虚拟化仅需在超长文稿时启用；支持撤销与 IME 兼容的编辑框。

#### 04 故事板 ATLAS CANVAS

- **视觉 token**：松石黑底 `#0E211D` + 24/96px 网格、卡片暖纸 `#F4F1E7`、青柠 `#C9F25F`（推荐/连接）、珊瑚 `#FF8061`（备选分支）；Space Grotesk + Noto Sans SC + JetBrains Mono；卡片圆角 17px，浮层 21px，强背景网格。
- **布局**：54px 顶栏；全屏画布：左侧 88px 素材架 + AI 场记便签；7 张场景卡按蛇形故事线排布（A→B→C→D→两条结尾分支：E-A→片尾 / E-B 备选）；右上节目监视器 + 两个动作；底部右侧导演助手；左下缩放、状态。
- **AI 入口**：**分支与重排**——AI 先给“推荐结尾 A / 备选 B”两条路径，用实线/虚线区分；底部快捷指令（重排开场/加空镜/再快一点）与“再来一条备选”；`压平为时间线` 把当前路径一次性转成 5 段剪辑。
- **功能落点**：场景卡即片段；卡片内展示字幕句子、时长、变速/转场；监视器可切换任意卡；`在时间线打开` 跳到 01 精剪。
- **交互原型**：点卡切换监视器与字幕；压平状态；快捷短语填充输入框。
- **工程实现**：画布本身用 DOM/HTML 节点（不要一上来用 WebGL 重写），拖拽/连线用指针事件 + 变换矩阵；节点位置存为 `viewLayout`（纯 UI 状态，不进工程核心）；压平只生成一个包含多 op 的 `EditSession`。键盘方向键移动、删除键、框选、无障碍朗读需在实现阶段补齐。

#### 05 竖屏创作舱 REELPILOT

- **视觉 token**：暖白 `#FAF9F4`、墨黑 `#131313`、舞台黑 `#141414`、主强调亮黄 `#FFC629`、次强调蓝 `#2B5CFF`（仅链接/信息）；Bricolage Grotesque + Noto Sans SC；粗黑描边、圆角 11–16px、偏移硬阴影、便签式旋转 1–2°。
- **布局**：66px 顶栏（比例切换 9:16/1:1/16:9 + 1080×1920 + 导出）；主区 594px 三栏：276px 素材箱 + AI 制片单 + 预计成片 / 826px 黑色舞台（竖屏手机预览 + 3 个节奏版本 + 当前句卡 + AI 下一刀便签）/ 338px 字幕等属性面板；底部 240px 磁吸带（5 个大块 + 音乐波形 + 播放头 + 切口标记）。
- **AI 入口**：**AI 制片单**（4 件可勾选的事 + 预计时长）+ 舞台上的“下一刀”建议；节奏版本 V1 稳妥 / V2 推荐 / V3 快切是同一工程的不同剪辑密度。
- **功能落点**：字幕样式、字号、位置、高亮词、构图、封面色、调色、降噪、响度、导出包都在右侧；底部「多轨精剪」一键进入 01。
- **交互原型**：切节奏版本；点磁吸块切预览；切字幕/画面/声音/导出；定位“下一刀”；重新生成一版演示。
- **工程实现**：9:16 手机框用固定 `aspect-ratio: 9/16`；磁吸带用 CSS flex 比例 + 最小宽度，拖拽排序落为 `reorder` op；版本切换只替换 `EditSession` 候选结果，不复制项目文件；横屏/多轨用户走「多轨精剪」入口，不强行塞进单轨。

### 4.3 推荐组合与设计系统

- **主壳 03 + 精剪模式 01**：共享一套设计 token 的“语义层”（背景、表面、正文、主操作、危险、成功、焦点、diff 新增/删除/移动），皮肤由各自 shell 提供。`文稿` 负责“决定说什么、删哪句”，`剪辑台` 负责“切口、节奏、画面与声音参数”。
- **03 的顶栏「轨道」/底部「打开多轨时间线」/ 04 的「在时间线打开」/ 05 的「多轨精剪」/ 02 的「展开多轨精剪」** 都调用同一个 `view.switch("editor")`，不更换工程。
- **无障碍与反馈**：焦点环 ≥ 2px 高对比；diff 不只靠颜色（同时有删除线、图标、文字）；动效 150–200ms 且支持 `prefers-reduced-motion`；所有 AI 操作有自然语言回执；最小可用分辨率目标 1280×720，1440×900 为设计基准。
- **“能点两下”的范围**：概念板里的交互只用于演示信息架构与状态流转；真实产品需补齐拖拽、键盘、输入法、撤销/重做、错误态、空状态、加载/取消与长任务进度。

---

## 5. 实施路线与验收

### 5.1 分阶段路线

| 阶段 | 目标 | 关键产物 | 退出标准 |
|---|---|---|---|
| P0 基础收口 | 不改 UI，先把业务规则沉到 Rust | Cargo workspace、v2 领域模型、命令注册表、Undo/Redo、项目 v1→v2 迁移、Rust 与 TS 的契约测试 | 现有核心工作流（导入/多段剪辑/转写/字幕/导出/项目）在 Rust 命令层回归通过；v1 项目可无损迁移；所有命令有 schema 与单测 |
| P1 AI 闭环 MVP | 推荐主壳 03 + 精剪 01，AI 真能剪 | 新前端壳、`EditSession` 草稿/回执/审批、ContextBuilder、12–15 个核心工具、6 个内置技能、内置 BYOK Agent、外部 Agent MCP（attach，与内置共用命令/草稿/审批）、导出自检 | 20 个脚本化场景通过（按文稿删句、清停顿、改字幕样式、9:16、变速、音乐、导出等）；每次 AI 应用 = 1 次撤销且可完整重做；原片零修改；过期会话返回冲突；内置与外部 Agent 只能触达白名单工具，外部 Agent 无法绕过审批直接导出或删除 |
| P2 创作者与专业补强 | 覆盖更多真实成片需求与旧版功能 | 低清代理/预览缓存、缩略图、画幅重构、响度、字幕校对增强、05 竖屏模式或皮肤、技能编辑器、可选自动模式、旧版 0.6 链接导入/无损导出回迁 | 30 分钟口播与 3 分钟 Vlog 两个基准项目完成端到端剪辑并导出；预览/导出切口一致；无损导出与旧功能回归通过 |
| P3 生态与规模化 | 开放但不失控 | 插件 SDK（命令/效果/技能）、CLI/headless 批处理、多项目队列、可选模板/代码轨实验（评估 HyperFrames/Remotion 式方案，不作为核心） | 外部插件只能通过受控注册表接入；无头模式与桌面模式命令结果一致；许可证与签名审计完成 |

### 5.2 验收指标

- **功能保留**：1.2 节 P0 能力逐项有自动化或固定手工回归用例；旧版 0.6 回迁项单列进度。
- **正确性**：AI 应用的每个 session 满足“预览 = 实际 = 可撤销 = 可重做”；不变量测试覆盖全部 op；每个导出成片用 ffprobe 校验时长/音轨/画幅，并在改动边界抽帧比对。
- **AI 质量**：建立 20 个固定评测项目（口播、旅行 Vlog、访谈、带 BGM、竖屏、多素材），记录任务成功率、首次采纳率、被拒绝/重试次数、人工改写次数；不以聊天是否“像”作为成功标准。
- **安全**：路径越界、过期 revision、越权工具、提示注入样例全部被拒绝；导出/删除类操作 100% 走确认。
- **体验**：从打开已有项目到拿到可导出成片的时间作为北极星；统计 AI 任务等待时长、取消成功率、崩溃恢复成功率。
- **性能（实现后实测再定阈值）**：先建基线，再为打开项目、生成 30 秒文本包、生成一次缩略带、低清预览、导出 60 秒 1080p 设上限；不在方案阶段编造数字。

### 5.3 风险与应对

| 风险 | 触发信号 | 应对 |
|---|---|---|
| 范围膨胀成“完整 NLE + 生成平台” | 需求开始包含特复杂特效、全类型生成、多人协作 | 坚守首版闭环：剪已有素材、文字驱动、字幕/画幅/导出；其余进 P2/P3 或明确不做 |
| 预览性能拖垮体验 | 每次改字幕都重新渲染整条片 | 预览按区间防抖生成 + 缓存；源监视器直接播原片；纯属性/字幕改动优先用轻量叠加预览 |
| 文本↔时间映射错位 | 删字后字幕/音画不同步 | 词级 token + 整数 tick + 全量不变量测试 + 边界抽帧自检；映射逻辑只在 Rust 实现 |
| 模型不稳定/乱改 | 输出不存在 clip id、越权调用、篡改导出 | 类型化命令 + 草稿沙箱 + revision 校验 + 最多 2 次重试 + 人工回执；提示注入样例进回归集 |
| 旧版功能回迁拖慢主线 | 链接解析站点改版、外部工具缺失 | 无损/智能导出先做纯 FFmpeg 部分；链接导入独立适配器与降级提示，不阻塞 AI 主链路 |
| 许可证污染 | 直接复用 AGPL/GPL/MPL 实现 | 建立依赖与参考清单；只学架构与交互；新增依赖必须过许可证检查 |
| 前端重写周期长 | 迟迟无法演示闭环 | 先做 03 主壳 + 01 精剪两个布局；02/04/05 作为皮肤或后续模式，不在首发同时实现五套 |

---

## 6. 已确认决策与落地约束（2026-12-22）

| 决策项 | 你的选择 | 落地约束 |
|---|---|---|
| UI 主方向 | **03 文稿剪辑室为主壳 + 01 剪辑台作精剪** | P1 只实现这两个视图与切换；共用项目、`ProjectView` 与命令；02/04/05 不在首发同时实现 |
| 旧版 0.6 功能 | **接受放 P2 回迁** | P0/P1 不接链接导入与下载；`lossless`、`smartcut` 等旧实现保留在 `src/main/core`，P2 迁回前不删除、不破坏旧版 Electron 入口 |
| AI 运行方式 | **内置 BYOK 与外部 Agent MCP 两者都做** | 两者共用同一 `CommandGateway`、`EditSession`、审批与权限；内置 BYOK 先跑通闭环，外部 MCP（attach）紧随其后；默认均为人工确认，草稿会话不暴露导出、删除等副作用工具 |

**对 P1 的直接影响：** P1 同时包含「03 文稿 + 01 精剪」前端壳、`clipscribe-ai`（内置 BYOK）与 `clipscribe-mcp`（本地 attach 服务），所以 P1 的开发量会明显大于 P0。建议按「命令/会话层完成 → 03+01 壳跑通人工编辑 → 内置 BYOK → 外部 MCP 接入同一组工具」的顺序推进；外部 MCP 不允许另起一套编辑逻辑或绕过审批。

详细的 P0 工作区结构、数据结构、命令清单、迁移规则、测试与工期拆分见：[《ClipScribe 3.0 P0 详细设计与任务拆分》](./ClipScribe-3.0-P0详细设计与任务拆分.md)。

---

## 7. 实施状态（2026-12-23 更新）

> 方案写于 2026-12-22，以下记录当前已落地的内容与差异，避免文档比代码“超前”。

| 方案项 | 当前状态 | 说明 |
|---|---|---|
| P0 Rust 核心 | **已落地** | 8 个 crate；32 条命令、16 种 `EditOp`、撤销/重做、`EditSession`、导出引擎、存储与凭据库、`ts-rs` 契约。详见 P0 文档 6.3 / 6.4 |
| 03 文稿剪辑室 + 01 剪辑台 | **已落地** | `src/renderer/v3`：文稿逐句编辑、剪口播、内联 AI 批注；剪辑台双监视器与 V2/V1/A1 多轨、切分/移动/联动/波形/检查器；设置与导出弹窗。截图见 `docs/design/screenshots/v3-ui/` |
| 内置 BYOK Agent | **已落地（精简版）** | 8 个只读+草稿工具、OpenAI 兼容 Chat Completions、Agent 循环、密钥进系统凭据库、变更单确认。原计划的 6 个内置技能/上下文工程增强与 20 场景评测集移到 P2 |
| 外部 Agent MCP | **已落地** | `clipscribe-mcp` 回环 HTTP 桥 + Bearer 令牌 + 拒绝浏览器 Origin + stdio 代理；白名单 9 个只读/草稿命令；外部草稿进入变更单由用户确认。不开放 `edit.apply` 与导出 |
| 导出自检 | **已落地** | `RenderPlan` + 导出后探测校验；单源多段、变速、音量、淡入淡出、画幅、模糊背景、ASS 字幕样式、质量预设、范围与任务取消 |
| 旧版 0.6 / 2.0 高级能力回迁 | **P2** | 链接导入、无损/智能导出、缩略图条、多素材/多轨混音导出未迁入新壳；旧代码仍在 `src/main/core` 保留 |
| 统一 `PathPolicy`、黄金对照、性能基线、桌面端真机验收 | **待补** | 见 [`ROADMAP.md`](../../ROADMAP.md)；Tauri 桌面端对新前端的实际运行目检尚未完成 |
| 02/04/05 概念稿 | **仅设计稿** | 未作为视图实现；后续可做皮肤或模式，不挤占首发主线 |

详细的 P0 工作区结构、数据结构、命令清单、迁移规则、测试与工期拆分见：[《ClipScribe 3.0 P0 详细设计与任务拆分》](./ClipScribe-3.0-P0详细设计与任务拆分.md)。

---

## 附录 A：调研来源

- GitHub API 仓库数据（ stars / license / 时间），读取于 2026-12-22：
  - https://github.com/heygen-com/hyperframes
  - https://github.com/OpenCut-app/OpenCut
  - https://github.com/OpenMontageInc/OpenMontage
  - https://github.com/remotion-dev/remotion
  - https://github.com/mifi/lossless-cut
  - https://github.com/browser-use/video-use
  - https://github.com/storytold/filmcraft
  - https://github.com/kajisho5/ffmpeg-skill
  - https://github.com/palmier-io/palmier-pro
  - https://github.com/0xsline/OpenChatCut
  - https://github.com/diffusionstudio/editor
- 重点 README / 文档摘录：
  - FilmCraft README：`Built for agents`、命令示例、可替换 UI、Rust + WebAssembly、整数时间刻度。
  - OpenChatCut README 与官方博客：Core Capabilities、`begin_edit_session` / `review_edit_session` / `approvalMode`、原子撤销与草稿工具限制；https://openchatcut.com/blog/ai-agent-video-editing
  - HyperFrames README：HTML 合成、逐帧渲染、Agent skills、确定性说明。
  - ffmpeg-skill README：MCP 默认 12 个核心工具、41 个工具契约、roots 白名单。
  - video-use README：文本摘要 + 按需时间线视图、自检与写回工作流。
  - Diffusion Studio Editor README：画布与 JSX 代码双向编辑、CLI/MCP/headless。
- 本项目基线：`README.md`、`clip-core/src/native.rs`、`clip-core/src/render.rs`、`src-tauri/src/backend.rs`、`src/renderer/lib/rust-bridge.ts`、`src/shared/project.ts`、`docs/v060-features.md`。

## 附录 B：配套文件

- 可交互概念板：[`ClipScribe-3.0-UI概念板.html`](./ClipScribe-3.0-UI概念板.html)（打开后顶部切换 01–05 与“对比与建议”；`?shot=1&c=N` 可单独截取某套界面）
- P0 详细设计与任务拆分：[`ClipScribe-3.0-P0详细设计与任务拆分.md`](./ClipScribe-3.0-P0详细设计与任务拆分.md)
- 1440×900 预览截图：
  - [`screenshots/01-剪辑台.png`](./screenshots/01-剪辑台.png)
  - [`screenshots/02-对话片场.png`](./screenshots/02-对话片场.png)
  - [`screenshots/03-文稿剪辑室.png`](./screenshots/03-文稿剪辑室.png)
  - [`screenshots/04-故事板.png`](./screenshots/04-故事板.png)
  - [`screenshots/05-竖屏创作舱.png`](./screenshots/05-竖屏创作舱.png)