# ClipScribe 4.0

[![CI](https://github.com/Qiuizi/ClipScribe/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Qiuizi/ClipScribe/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Qiuizi/ClipScribe?label=release)](https://github.com/Qiuizi/ClipScribe/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-f4ab50)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-1e2019)](#下载与校验)

**让剪辑回到文字与故事。一个 AI 可以动手、能自检成片、但每一步都由你确认的本地剪辑器。**

ClipScribe 把「逐句改文稿」「多轨精剪」「所见即所得的成片预览」「AI 审片自检」放进同一个工程：说一句“把开场剪紧一点”，AI 起草一张**变更单**，你看到删了哪几秒、成片会短多少，点「应用」才真正落地；剪辑台加 B-roll / 画中画 / 音乐时，节目监视器直接播放 Rust 引擎合成的**低清预览代理**；导出前后可以运行**审片自检**，发现黑场、长静音、削波、响度偏差或字幕溢出，音频问题还能一键转为变更单。每一次应用都是可撤销的一步历史。

底层是纯 Rust 工作区（领域模型、命令总线、渲染与预览引擎、审片引擎、AI Agent、MCP 桥、CLI），外壳是 Tauri 2 + React 19。没有云端账号，素材、工程与密钥都留在本机。

> **下载 ClipScribe 4.0.0（Windows x64，未签名预览包）**
>
> [便携包 ZIP](https://github.com/Qiuizi/ClipScribe/releases/download/v4.0.0/ClipScribe-4.0.0-Windows-x64.zip) · [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v4.0.0/SHA256SUMS.txt) · [版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v4.0.0) · [快速开始](docs/quick-start-4.0.0.md) · [更新说明](docs/release-notes-4.0.0.md) · [官网](https://clipscribe-khaki.vercel.app/)
>
> 大小 `11,398,809` 字节（约 `10.9` MiB） · SHA-256 `481032b9490efd5bf3a54b36a1d63f1b3ec2f1a18a9a0ded9c0f9c7fd50ca49d` · [校验方法](#下载与校验)

4.0 在 3.1 的多轨成片引擎、高光切片、一键下载与内置 Agent 之上，加入**预览即成片（4 秒分片低清合成代理，编辑/撤销后自动刷新）、Agent 审片自检（空轨道 / 字幕溢出 / 黑场 / 长静音 / 削波 / 响度 / 时长偏差，支持抽帧联系表与单帧抓取）、Skills 2.0（8 个内置技能 + 本地 `SKILL.md` 自定义目录 + 固定评测）、`clipscribe` 无界面 CLI 与 MCP 2.0**。旧版链接导入、无损/智能导出等仍在后续计划，见 [路线图](ROADMAP.md)。

![文稿剪辑室：预览、逐句修改与审片自检同屏](docs/design/screenshots/v4-ui/03-qa-report.png)

![剪辑台：多轨合成预览、画中画与 AI Skills 2.0](docs/design/screenshots/v4-ui/06-ai-skills.png)

## 4.0 能做什么

- **预览即成片**：`preview.plan` 计算当前 4 秒分片（2–8 秒可调）的活跃视频/音频层、字幕与设置；`preview.prepare` 复用多轨 `filter_complex` 渲染低清 MP4 代理并缓存到 `preview-cache/<工程>/rev..-key.mp4`。缓存键包含 revision、素材、画幅/转场/音频处理、字幕与活跃层；编辑提交或撤销/重做后自动重新准备，旧代理加载期间保持画面，代理失败自动回退旧单源预览。浏览器演示后端按同构 `PreviewPlan` 叠加 B-roll 全屏层、画中画浮窗、模糊背景与字幕，并显示「多轨合成预览」徽标。
- **Agent 审片自检**：`render.check` 先做静态检查（空时间线、空轨道、按画幅加权字宽的字幕溢出——竖屏 12 / 方屏 16 / 其余 24），再对成片做真实 FFmpeg 检查（缺失文件、时长偏差 >0.35s、黑场 ≥0.5s、静音 ≥1.5s、0 dB / true peak 削波、整体响度偏离 -14 LUFS 超过 3 LU）。右侧「审片自检」卡片展示问题列表、时间码与修改建议；削波或响度偏差可一键「转为变更单」（开启响度统一），应用到工程后再审片即可看到对应问题消失；字幕溢出给出精简建议由用户手动处理。配套只读工具 `media.filmstrip`（均匀抽 1–12 帧拼联系表）与 `render.capture`（抓取工程或成片指定时刻单帧）。
- **Skills 2.0**：内置技能从 4 个扩到 **8 个**（口播精剪 / 访谈高光 / 教程切片 / 旅行 Vlog / 播客切片 / 产品测评 / 课程笔记 / 活动快剪）。在数据目录 `skills/` 放入 `*.SKILL.md`（front matter 填 `id / name / icon / description`，正文为提示词）即可扩展自己的工作流，同 id 覆盖内置技能；AI 面板与桌面端 `ai_chat` 共用同一技能库。技能随 `cargo test` 跑固定评测：id 合法性、提示词长度、只读/起草工具引用数、禁止直接提交/导出、固定关键词集。
- **`clipscribe` 无界面 CLI**：复用 `AppService` 统一命令网关（`Origin::Cli`），子命令包括 `capabilities / skills / diagnostics / sample / plan / preview / check / capture / filmstrip / export / call`，支持 `--data-dir`、`--ffmpeg`、`--project-file`、`--compact`，统一输出 `{ ok, data | error }` JSON 信封。`sample` 能在无窗口环境生成示例工程并跑通 `preview.plan` + `render.check`；`--project-file` 可对任意工程执行预览代理、审片、抓帧、联系表与同步导出。发布包同时提供 `clipscribe-cli.exe`。
- **Agent 2.1 与 MCP 2.0**：内置 AI 工具扩到 **13 个**（新增 `filmstrip_media`、`review_render`）；桌面端 `ai_chat` 支持 8 个内置 Skills 与自定义 `SKILL.md`。外部 MCP 保留「只读 + 草稿」最小白名单 **15 条**，新增 `render.check` / `media.filmstrip` / `render.capture` 三个只读审片命令；白名单只含 `Read` / `Draft`（`edit.discard` 仅丢弃外部 Agent 自己的草稿会话），仍禁止 `edit.apply`、`export.submit`、`preview.prepare` 与任意写入路径；工具描述带只读/破坏性标注与 4.0 工作流指引。
- **3.1 的能力全部保留**：高光切片 → 竖屏成片工作流、多轨成片引擎（B-roll / 画中画 / 音乐 / ducking / 转场 / -14 LUFS / 降噪 / ASS 字幕）、FFmpeg & Whisper 一键下载与 18 秒内置示例短片、03 文稿剪辑室 + 01 剪辑台、内置 BYOK AI 变更单、本地离线转写、文稿导出与成片导出、v1 工程迁移。
- **旧功能保留**：2.0 的 v1 工程可打开并自动迁移（首次保存留 `.v1.bak`）；旧的 Tauri 命令保持原名与返回结构，旧界面代码留在仓库中可对照。

<p>
  <img src="docs/design/screenshots/v4-ui/02-preview-pip.png" width="49%" alt="多轨合成预览：B-roll 背景、画中画浮窗与模式徽标">
  <img src="docs/design/screenshots/v4-ui/04-qa-draft.png" width="49%" alt="审片报告转为变更单：在变更单面板确认后应用">
</p>
<p>
  <img src="docs/design/screenshots/v4-ui/01-preview-broll.png" width="49%" alt="加入 B-roll 后的多轨合成预览">
  <img src="docs/design/screenshots/v4-ui/05-qa-after.png" width="49%" alt="应用变更单后重新审片：响度偏差消失">
</p>

> 截图来自浏览器演示后端（与桌面端共用同一套界面与命令契约），为 **Studio Dark + Paper Desk** 主题；全部 4.0 截图见 [`docs/design/screenshots/v4-ui/`](docs/design/screenshots/v4-ui/)，历史 3.x 截图见 [`docs/design/screenshots/v3-ui/`](docs/design/screenshots/v3-ui/)，五套概念稿见 [`docs/design/ClipScribe-3.0-UI概念板.html`](docs/design/ClipScribe-3.0-UI概念板.html)。

## 为什么不是“又一个套壳剪辑器”

- **一份领域模型，两套界面**：文稿、时间线、字幕、导出都建立在 `ProjectV2` 上。删一句话不是改字幕，而是 `timeline.remove_source_ranges` 一次可撤销提交；文稿会变、时间线会变、字幕会跟着重映射。
- **草稿 → 回执 → 应用**：AI 与外部 Agent 都只能往 `EditSession` 里写草稿，拿到的是结构化 `SessionReview`（增删了什么、时长从多少到多少、有哪些警告）。工程 revision 变了，旧草稿会被标为过期并拒绝应用，不会静默覆盖你的手动修改。
- **预览与成片同源**：预览代理不是另一套播放器逻辑，直接复用多轨成片渲染链生成低清分片；改完就能看到 B-roll、画中画、转场、模糊背景与字幕的真实合成结果，缓存按 revision + 设置隔离，过期自动清理。
- **AI 能自检，而不是“我觉得剪好了”**：审片引擎用真实 FFmpeg 探测黑场、静音、削波与响度，配合静态字幕宽度与空轨检查生成结构化 `RenderReport`；问题和建议可直接进入变更单流转，仍由用户确认落地。
- **纯 Rust 核心与多种自动化入口**：9 个 crate 分层，`AppService` 不依赖 Tauri，可以在无窗口环境跑完整流程；桌面端、浏览器演示、内置 AI、外部 MCP 与 `clipscribe` CLI 共用同一套 45 条命令注册表；前端类型由 Rust 用 `ts-rs` 直接生成，契约漂移有 `npm run verify:bindings` 拦着。
- **可回归的“剪得好不好”**：高光候选有 `evals/highlights-30.json` 30 条固定评测；8 个 Skills 有固定技能评测；审片规则有合成问题素材（黑场 + 静音 + 0 dB 方波）的真实 FFmpeg 测试；CLI 有 headless 示例工程集成测试。
- **本地优先与最小权限**：FFmpeg 只用结构化参数调用；MCP 只监听回环地址并校验令牌与 Origin；外部 Agent 白名单只读/草稿且禁止导出与写入路径；API Key 只进系统凭据库。

## 架构

```text
src/renderer/v3 (React 19 + Zustand)
        │  gateway_execute / ai_chat / mcp_status / setup_download / events
        ▼
src-tauri (Tauri 2 薄适配：窗口、对话框、事件、一键下载器、资源路径、MCP 桥启动)
        │
        ├── clipscribe CLI（无界面复用同一网关，Origin::Cli）
        ▼
clipscribe-app (AppService：项目注册表、历史、编辑会话、任务队列、设置、高光/素材分析、预览/审片缓存)
   ├── clipscribe-commands (45 条命令注册表 + 22 种 EditOp + 校验/回执)
   ├── clipscribe-domain   (ProjectV2 / tick / 不变量 / 迁移 / ProjectView)
   ├── clipscribe-engine   (RenderPlan / 多轨 filter_complex / 预览分片代理与缓存 / 审片与抽帧 / ASS 字幕 / 文稿导出)
   ├── clipscribe-storage  (原子保存 / autosave / 设置 / 最近项目 / 凭据库)
   ├── clipscribe-ai       (OpenAI 兼容客户端 + 13 个工具 Agent 循环 + 8 个内置 Skills + 自定义 SKILL.md)
   ├── clipscribe-mcp      (MCP 2.0：15 条只读/草稿白名单 + 回环 HTTP 桥 + stdio 代理)
   └── clipscribe-core     (FFmpeg/whisper 低层进程、探测、图片尺寸、SRT、原生文件工具)
```

另外仓库根目录的 [`evals/highlights-30.json`](evals/highlights-30.json) 是高光切片固定评测集（30 条），由 `clipscribe-app` 测试直接读取并输出聚合指标。

更细的边界与决策见 [`docs/design/adr/`](docs/design/adr/)，4.0 执行 SOP 与预览决策见 [`docs/design/sop-4.0.md`](docs/design/sop-4.0.md) 与 [`ADR-005-preview-pipeline.md`](docs/design/adr/ADR-005-preview-pipeline.md)，完整设计见 [`docs/design/ClipScribe-3.0-AI剪辑器初版方案.md`](docs/design/ClipScribe-3.0-AI剪辑器初版方案.md) 与 [`docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md`](docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md)。

## 下载与校验

当前版本 **4.0.0** 为 Windows x64 便携预览包（未签名，需要 Windows 10/11 x64 与 Microsoft Edge WebView2 Runtime；FFmpeg 与 Whisper 模型不随包提供，可在应用内「开剪前准备」一键下载）。包内包含 `ClipScribe.exe`（桌面端）、`clipscribe-mcp.exe`（MCP stdio 代理）与 `clipscribe-cli.exe`（无界面 CLI）。

| 文件 | 平台 | 大小 | SHA-256 |
|---|---|---|---|
| [ClipScribe-4.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v4.0.0/ClipScribe-4.0.0-Windows-x64.zip) | Windows x64 便携版（未签名） | 11,398,809 字节（约 10.9 MiB） | `481032b9490efd5bf3a54b36a1d63f1b3ec2f1a18a9a0ded9c0f9c7fd50ca49d` |
| [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v4.0.0/SHA256SUMS.txt) | 校验和文件 | 100 字节 | - |

```powershell
Get-FileHash .\ClipScribe-4.0.0-Windows-x64.zip -Algorithm SHA256
```

发布包 SHA-256、`SHA256SUMS.txt` 与公开下载链接已交叉核对一致；下载后校验值与上表不一致时请勿运行。安装：解压 ZIP → 双击 `Open-ClipScribe.cmd` → 按[快速开始](docs/quick-start-4.0.0.md)完成 FFmpeg / 模型准备，或点「先看示例成片」零素材体验。未签名包可能触发 Windows SmartScreen 提示；官网与宣传页源码在 [`site/`](site/)。

## 开发与运行

需要 Windows 10/11 x64、Node.js 22+、Rust 1.85+（MSVC 工具链）、Microsoft C++ Build Tools、PowerShell 7 与 WebView2 Runtime。

```powershell
npm ci
npm run dev:renderer          # 浏览器演示后端：http://localhost:5173
# 另开一个终端运行桌面端（Tauri 2）
cargo run --manifest-path src-tauri/Cargo.toml
```

- **浏览器里能直接体验 UI**：没有 Tauri 时前端自动切到演示工程「成都周末 · 第 3 稿」与内存后端，能跑文稿剪辑、AI 粗剪、高光切片、剪辑台 B-roll/画中画/音乐多轨、多轨合成预览、审片自检与变更单流转、Inspector 转场与音频处理、8 个 Skills 选择、导出弹窗等完整交互；`?welcome=1` 查看欢迎页，`?setup=missing` 演示缺失环境与一键下载进度，`?welcome=1` 下可点「先看示例成片」。
- **桌面端**：先 `npm run build:renderer`（或开发时保持 Vite），再 `cargo run --manifest-path src-tauri/Cargo.toml`，走真实的 Rust 网关与 FFmpeg/whisper；预览代理、抓帧与成片审片使用真实引擎，欢迎页的一键下载会调用 `setup_download` / `setup_cancel_download` 并监听 `clipscribe://setup-progress`。
- **CLI**：`cargo build -p clipscribe-app --bin clipscribe` 生成 `target/debug/clipscribe.exe`（发布包内重命名为 `clipscribe-cli.exe`，避免与 `ClipScribe.exe` 在 Windows 不区分大小写的文件系统上冲突）；`--help` 查看全部子命令。示例：
  ```powershell
  .\clipscribe-cli.exe --data-dir .\cli-data --ffmpeg .\resources\ffmpeg\ffmpeg.exe sample
  .\clipscribe-cli.exe --project-file .\cli-data\samples\sample.clipscribe preview --tick 0
  .\clipscribe-cli.exe --project-file .\cli-data\samples\sample.clipscribe check --media .\out.mp4
  ```
- **FFmpeg**：在首页「开剪前准备」一键下载，或选择 `ffmpeg.exe`；也可放到 `resources/ffmpeg/ffmpeg.exe`、加入 PATH，或设置 `CLIPSCRIBE_FFMPEG_PATH` 覆盖。
- **转写模型**：在首页「开剪前准备」一键下载 tiny/base/small（支持 hf-mirror 国内镜像），或把 whisper.cpp 的 GGML 模型（如 `ggml-base.bin`，中文需选多语言模型）放到 `resources/asr/models/` 或手动选择。
- **示例短片**：`app.sample_project` 首次运行会用本地 FFmpeg 生成 18 秒 720p 示例视频并创建工程，缓存到数据目录 `samples/`，无需仓库内置大文件。
- **自定义 Skills**：把 `*.SKILL.md` 放进应用数据目录 `skills/`，AI 面板与 `clipscribe skills` 会立即列出；格式见[快速开始](docs/quick-start-4.0.0.md)。
- **MCP 代理**：`cargo build --release -p clipscribe-mcp`，产物 `target/release/clipscribe-mcp.exe` 与 `ClipScribe.exe` 放在同一目录时，设置页会自动填入绝对路径。

### 测试与校验

```powershell
cargo test --workspace --locked                 # 222 项通过（含预览/审片/CLI/Skills/MCP）
cargo check --workspace --all-targets --locked
npm run typecheck
npm run build:renderer
npm run verify:bindings       # Rust 导出 TS 契约后工作区必须无 diff
npm test                      # 旧前端回归测试（含 FFmpeg 真实用例）
node scripts/verify-v3-setup.cjs   # 首次启动准备 / 环境检测浏览器验收
node scripts/verify-v3-31.cjs      # 3.1 高光 / 多轨 / Skills 回归
node scripts/verify-v4-preview.cjs       # 4.0 多轨合成预览验收
node scripts/verify-v4-agent-check.cjs   # 4.0 审片自检 / 变更单流转验收
```

高光评测集（30 条）可单独运行并查看指标：

```powershell
cargo test -p clipscribe-app evals_highlights_30 --locked -- --nocapture
```

CLI 无界面集成测试：

```powershell
cargo test -p clipscribe-app --test cli_smoke --locked
```

真实 FFmpeg 测试默认会尝试仓库自带或 PATH 中的 `ffmpeg`；也可以显式指定：

```powershell
$env:CLIPSCRIBE_TEST_FFMPEG = (Resolve-Path "resources\ffmpeg\ffmpeg.exe").Path
cargo test --workspace
```

CI 配置见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。本地浏览器 UI 冒烟由脚本截图并记录 console error / broken image（见 `docs/design/screenshots/v3-ui/` 与 `v4-ui/`）。

## 文档地图

| 文档 | 内容 |
|---|---|
| [快速开始 4.0.0](docs/quick-start-4.0.0.md) | 便携包运行、预览即成片、审片自检、Skills 2.0、CLI 与 MCP 2.0 |
| [4.0.0 更新说明](docs/release-notes-4.0.0.md) | 预览代理、审片自检、Skills 2.0、CLI、MCP 2.0、验收记录与升级须知 |
| [4.0 执行 SOP](docs/design/sop-4.0.md) | M0–M5 阶段门槛、验收命令与回退策略 |
| [ADR-005 预览管线](docs/design/adr/ADR-005-preview-pipeline.md) | 预览分片、缓存键与降级策略 |
| [3.1.0 更新说明](docs/release-notes-3.1.0.md) | 高光切片、多轨成片、一键下载、Agent 2.0 与 30 条高光评测集 |
| [初版方案](docs/design/ClipScribe-3.0-AI剪辑器初版方案.md) | 调研、产品定位、领域模型、命令系统、AI/MCP 与五套 UI 设计 |
| [P0 详细设计与任务拆分](docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md) | 每个 crate、命令、数据不变量、验收清单与落地记录 |
| [ADR-001..005](docs/design/adr/) | tick 时间基准、crate 边界、ts-rs 绑定、v2 工程 schema、预览管线 |
| [AI 与 MCP 指南](docs/AI-AND-MCP.md) | BYOK 配置、13 个工具、Skills 2.0、MCP 2.0 白名单、CLI 与安全模型 |
| [路线图](ROADMAP.md) | 已落地能力与长期方向 |
| [贡献指南](CONTRIBUTING.md) | 开发约定、提交与测试要求 |
| [安全策略](SECURITY.md) | 漏洞报告与本地数据/密钥说明 |
| [第三方组件](docs/third-party-rust-release.md) | Rust/前端依赖与 FFmpeg、whisper.cpp 许可 |

## 历史版本

- **3.1.0（高光切片 + 多轨成片 + 一键下载 + Agent 2.0）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0) · [下载 ClipScribe-3.1.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/ClipScribe-3.1.0-Windows-x64.zip) · [使用说明](docs/quick-start-3.1.0.md)
- **3.0.0（文稿剪辑室 + 剪辑台）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v3.0.0) · [下载 ClipScribe-3.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/ClipScribe-3.0.0-Windows-x64.zip) · [使用说明](docs/quick-start-3.0.0.md)
- **2.0.0（自带 Rust 核心的便携版）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0) · [下载 ClipScribe-2.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v2.0.0/ClipScribe-2.0.0-Windows-x64.zip) · [使用说明](docs/quick-start-2.0.0.md)
- **0.6.0（Electron 旧版，支持链接导入与无损导出）**：[v0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)
- 官网：<https://clipscribe-khaki.vercel.app/>

## 许可

ClipScribe 自有代码使用 [MIT 许可证](LICENSE)。FFmpeg、whisper.cpp 与模型使用各自许可证，见[第三方组件声明](docs/third-party-rust-release.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。问题与建议请提到 [GitHub Issues](https://github.com/Qiuizi/ClipScribe/issues)。