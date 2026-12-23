# Roadmap

ClipScribe 3.1 的目标是做一个**本地优先、AI 可操作、每一步可审阅、能直接产出成片**的剪辑器。当前代码版本 `3.1.0` 在 3.0.0 已发布基础上加入高光切片、多轨成片、依赖一键下载、示例短片、Agent 2.0 与固定评测集。计划不是承诺日期，优先级会随反馈调整。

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

## 接下来

### 旧能力回迁（对齐 0.6 / 2.0 的全部体验）

- 在线链接导入（B 站/YouTube/抖音等，旧版通过 yt-dlp）在新壳中的安全接入与任务中心。
- 无损导出 / 智能导出（关键帧对齐、码流复制、CFR/VFR 处理）的 Rust 命令化。
- 时间线真实缩略图条与更细的波形/关键帧交互。
- 多素材性能基线与更复杂的调色/滤镜能力。

### AI 与自动化

- 长文稿摘要、按主题选段、多轮修改的差异讲解与更多口播风格预设。
- 评测集扩展（素材理解、多轨编辑、Skills 采纳率）与 CI 指标看板。
- 可选流式响应与工具调用中断/重试；更多 Provider 适配。
- MCP 能力扩展：带审批回调的 apply、资源订阅；仍不开放危险命令。

### 工程与体验

- 统一 `PathPolicy`：读/写目录授权、按命令区分只读与可写。
- 一键下载增加可验证的 SHA-256 校验清单与断点续传。
- 横屏/方屏/原画幅导出与旧 Electron 抽帧目检；性能基线（打开/命令/多轨导出耗时）。
- 全量 `npm run verify` 与打包流水线定期回归；Windows 签名安装包、自动更新与发布流水线自动化。
- macOS / Linux 适配与验证。
- P0 验收清单中剩余的黄金对照（`gen-edit-golden.mts` + Rust 对照）与文档同步。

## 不做什么

- 不做必须登录的云端工程；素材与密钥默认只在本机。
- 不让 AI 跳过人工确认直接改工程或直接导出。
- 不把视频上传到模型；内置 AI 只看结构化工程视图与文稿文本。
- 不为了“全能”把核心能力拆成一堆不可测的脚本。