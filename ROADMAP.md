# Roadmap

ClipScribe 4.0 的目标是做一个**本地优先、AI 可操作、能自检成片、每一步可审阅**的剪辑器。当前代码版本 `4.0.0` 在 3.1.0 基础上加入预览即成片、Agent 审片自检、Skills 2.0、无界面 CLI 与 MCP 2.0。计划不是承诺日期，优先级会随反馈调整。

## 已落地

### P0 · Rust 核心（2026-12）

- 根 Cargo workspace：`domain / commands / engine / storage / app / ai / mcp / core` 八个 crate 分层，`AppService` 不依赖 Tauri。
- `ProjectV2` 领域模型、tick 时间基准、不变量与 v1 工程迁移（保留 `.v1.bak`）。
- 40 条网关命令、22 种 `EditOp`、快照式撤销/重做（100 步）、`EditSession` 草稿与结构化 `SessionReview`。
- 导出引擎：单源多段拼接、变速、音量、淡入淡出、画幅（原画幅/16:9/9:16/1:1）、竖屏模糊背景、ASS 字幕样式、质量预设、导出范围、后台任务与协作式取消。
- 本地存储、滚动 autosave、最近工程、脱敏设置、Windows Credential Manager 凭据库。
- 旧 Tauri 命令保留，新增 `gateway_execute` 与 `clipscribe://task` / `project-changed` / `mcp-session` / `setup-progress` 事件。

### P1 · 新界面与 AI（2026-12）

- **03 文稿剪辑室主壳**：逐句编辑、剪掉这一句（`timeline.remove_source_ranges`）、剪口播（语气词/碎句）、加句子、内联 AI 批注、预览与检查器。
- **01 剪辑台精剪**：素材库、源/节目双监视器、V2/V1/A1 多轨、切分/删除/移动/联动、入出点、缩放、波形、字幕样式、声音与画面检查器。
- **开剪前准备**：`app.diagnostics` 统一检测 FFmpeg、whisper-cli 与 Whisper 模型；欢迎页准备卡片支持选择路径并热刷新，设置 → 转写与输出同步展示状态。
- **内置 AI 搭档（BYOK）**：OpenAI 兼容接口、8 个工具、密钥存系统凭据库、变更单草稿与工具轨迹（3.1 已扩到 11 个工具与 Skills）。
- **外部 Agent（MCP）**：回环 HTTP 桥 + 随机令牌 + Origin 拒绝 + stdio 代理 `clipscribe-mcp`，9 个只读/草稿命令（3.1 已扩到 12 条），外部变更单进入「变更单」等待确认。
- 导出弹窗：MP4/M4A/MP3/WAV 与 SRT/Markdown/纯文本/AI Markdown 文稿导出。
- 本地转写：`asr.start` / `asr.cancel` 后台任务，完成后自动落库并可撤销。
- `ts-rs` 契约绑定与校验、GitHub Actions CI、开源文档与界面截图。

### 3.1 · 成片版（2026-12）

- **高光切片 → 竖屏成片**：`highlights.suggest` 生成 12–60 秒候选（评分/标题/封面/hook/理由），`highlights.create` 生成独立子工程：自动清理停顿、口癖与重录句，按画幅放大字幕/开启模糊背景，可选短语字幕（每屏 ≤12 字）；父工程保持不变。文稿页新增高光入口与模态框。
- **多轨成片引擎**：`multitrack.rs` 构建 FFmpeg `filter_complex`，支持多视频/图片 B-roll、画中画、黑场/闪白转场、音乐淡入淡出与 ducking、`afftdn` 降噪、`-14 LUFS` 响度统一、ASS 字幕；新增 `timeline.add_broll` / `timeline.add_music` 与 6 个 `EditOp`。剪辑台新增三按钮，检查器新增转场与音频处理，真实 FFmpeg 多轨渲染测试覆盖。
- **依赖一键下载与示例短片**：Tauri `setup_download` / `setup_cancel_download` 流式下载 FFmpeg 与 Whisper 模型（可选国内镜像、模型规格、进度与取消）；`app.sample_project` 运行时生成 18 秒示例短片与 7 句字幕工程。
- **Agent 2.0 与评测**：`media.inspect`（镜头/静音/响度分析）、`ai.skills`（4 个剪辑 Skills）、`ai_chat.skill_id`、11 个内置工具与 12 条 MCP 白名单；`evals/highlights-30.json` 固定 30 条评测集，测试输出质量指标当前全部 100%。
- UI：开剪前准备下载面板、示例入口、高光模态框、多轨按钮、转场/音频检查器、AI Skills 选择条；3.1 浏览器验收脚本与 8 张新截图。

### 4.0 · 预览即成片 + 审片自检 + Skills/CLI 生态（2026-12）

- **预览即成片**：`clipscribe-engine::preview` 按 4 秒分片（2–8 秒可调）复用多轨 `filter_complex` 生成低清代理，缓存键含 revision/素材/设置/字幕/活跃层并清理旧 revision；新命令 `preview.plan` / `preview.prepare`；桌面端 `PreviewPane` 播放代理、编辑/撤销后自动刷新、失败回退单源；浏览器演示按同构 `PreviewPlan` 叠加 B-roll/画中画/模糊背景/字幕。`verify-v4-preview.cjs` 覆盖。
- **Agent 审片自检**：`render.check`（静态空轨/字幕溢出 + 真实 FFmpeg 时长/黑场/静音/削波/响度）、`media.filmstrip`（1–12 帧联系表）、`render.capture`（单帧/多帧抓取）；`QaPanel` 审片卡片、问题列表与时间码、音频问题一键转变更单并复审；内置 AI 增 `filmstrip_media` / `review_render`。`verify-v4-agent-check.cjs` 覆盖。
- **Skills 2.0**：内置技能 4 → 8（新增播客切片、产品测评、课程笔记、活动快剪）；数据目录 `skills/*.SKILL.md` 自定义技能与覆盖规则；`ai.skills` 返回自定义数量与目录；固定技能评测随测试运行；桌面端 `ai_chat` 读取同一技能库。
- **`clipscribe` CLI 与 MCP 2.0**：无界面 CLI 复用 `AppService` 网关（capabilities/skills/sample/plan/preview/check/capture/filmstrip/export/call），发布包新增 `clipscribe-cli.exe`（源码构建产物为 `clipscribe.exe`）；集成测试跑通示例工程 headless 链路；MCP 白名单 12 → 15（新增三个只读审片命令），工具加入只读/破坏性标注与 4.0 指引。
- **版本与验收**：版本号统一 4.0.0；45 条命令、13 个 AI 工具、15 条 MCP 白名单；`cargo test --workspace --locked` 222 项通过；`v4-ui` 六张截图归档；`sop-4.0.md`、`ADR-005`、release notes 4.0.0、quick start 4.0.0、README 与官网同步。

## 接下来

### 旧能力回迁与下一版本（4.x）

- 在线链接导入（B 站/YouTube/抖音等，旧版通过 yt-dlp）在新壳中的安全接入与任务中心。
- 无损导出 / 智能导出（关键帧对齐、码流复制、CFR/VFR 处理）的 Rust 命令化。
- 时间线真实缩略图条与更细的波形/关键帧交互。
- 多素材性能基线与更复杂的调色/滤镜能力。

### AI 与自动化

- 长文稿摘要、按主题选段、多轮修改的差异讲解与更多口播风格预设。
- 审片自检 2.0：画面抖动/黑边/音画不同步检测；字幕溢出、空镜等更多问题可一键转为变更单；审片历史对比。
- 预览管线 2.0：只重渲染受影响的脏分片、硬件解码代理与更高分辨率预览档位。
- 评测集扩展（素材理解、多轨编辑、审片规则、Skills 采纳率）与 CI 指标看板。
- 可选流式响应与工具调用中断/重试；更多 Provider 适配。
- MCP 能力扩展：带审批回调的 apply、资源订阅、审片工具结果结构化；仍不开放危险命令。
- CLI 打包跨平台二进制与 `clipscribe call` 管道模式；Skill 市场 / 分享链接。

### 工程与体验

- 统一 `PathPolicy`：读/写目录授权、按命令区分只读与可写。
- 一键下载增加可验证的 SHA-256 校验清单与断点续传。
- 横屏/方屏/原画幅导出与旧 Electron 抽帧目检；性能基线（打开/命令/多轨导出/预览代理耗时）。
- 浏览器验收脚本纳入 CI（`verify-v3-*` 与 `verify-v4-*`）；Windows 签名安装包、自动更新与发布流水线自动化。
- macOS / Linux 适配与验证。
- P0 验收清单中剩余的黄金对照（`gen-edit-golden.mts` + Rust 对照）与文档同步。

## 不做什么

- 不做必须登录的云端工程；素材与密钥默认只在本机。
- 不让 AI 跳过人工确认直接改工程或直接导出。
- 不把视频上传到模型；内置 AI 只看结构化工程视图与文稿文本。
- 不为了“全能”把核心能力拆成一堆不可测的脚本。