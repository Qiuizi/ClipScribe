# ClipScribe 3.1

[![CI](https://github.com/Qiuizi/ClipScribe/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Qiuizi/ClipScribe/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Qiuizi/ClipScribe?label=release)](https://github.com/Qiuizi/ClipScribe/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-f4ab50)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-1e2019)](#下载与校验)

**让剪辑回到文字与故事。一个 AI 可以动手、但每一步都由你确认的本地剪辑器。**

ClipScribe 把「逐句改文稿」「多轨成片」与「高光切片」放进同一个工程：说一句“把开场剪紧一点”，AI 起草一张**变更单**，你看到删了哪几秒、成片会短多少，点「应用」才真正落地；也可以从长视频里一键挑出高光片段，自动清理停顿/口癖/重录并生成竖屏成片。每一次应用都是可撤销的一步历史。

底层是纯 Rust 工作区（领域模型、命令总线、渲染引擎、AI Agent、MCP 桥），外壳是 Tauri 2 + React 19。没有云端账号，素材、工程与密钥都留在本机。

> **下载 ClipScribe 3.1.0（Windows x64，未签名预览包）**
>
> [便携包 ZIP](https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/ClipScribe-3.1.0-Windows-x64.zip) · [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/SHA256SUMS.txt) · [版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0) · [快速开始](docs/quick-start-3.1.0.md) · [更新说明](docs/release-notes-3.1.0.md) · [官网](https://clipscribe-khaki.vercel.app/)
>
> 大小 `9,130,436` 字节（约 8.7 MiB） · SHA-256 `108c8cf070bbe5f8ff06c242895b66d5d34790fe9c87435acb78246b80a79394` · [校验方法](#下载与校验)

3.1 在 3.0 的 Rust 核心、03 文稿剪辑室 + 01 剪辑台、内置 BYOK Agent 与 MCP 桥之上，加入**高光切片到竖屏成片工作流、多轨成片引擎（B-roll / 画中画 / 音乐 / ducking / 转场 / -14 LUFS / 降噪）、FFmpeg & Whisper 一键下载与内置示例短片、Agent 2.0（只读素材理解、4 个剪辑 Skills、30 条固定评测集）**。旧版链接导入、无损/智能导出等仍在后续计划，见 [路线图](ROADMAP.md)。

![文稿剪辑室：逐句修改，AI 批注内联在文稿中](docs/design/screenshots/v3-ui/02-script-pending.png)

![剪辑台：B-roll、画中画、音乐多轨与 AI Skills](docs/design/screenshots/v3-ui/15-stage-multitrack.png)

## 3.1 能做什么

- **高光切片 → 竖屏成片**：文稿页点「高光切片」，Rust 从字幕或转写里给出 12–60 秒候选（评分、标题、封面、开头钩子、理由、句数）。选定后生成一个**独立的子工程**（父工程保持不变）：自动清理首尾长静音、句中停顿、纯口癖句与重录句，按画幅（9:16 / 1:1 / 16:9 / 原画幅）调整字幕，并可选把长句拆成每屏 ≤12 字的短语字幕。实测流程：候选生成 → 清理 → 短语字幕 → 导出 1080×1920 MP4。
- **多轨成片引擎**：剪辑台工具栏可一键**加 B-roll、画中画、加音乐**，也支持多视频/图片素材（png/jpg/webp 等）。引擎按需走扩展多轨渲染：画幅规范与模糊背景、黑场/闪白转场、辅助视频轨叠层（PiP 归一化位置与 Cover/Contain、透明度、全屏 B-roll）、音乐淡入淡出与 `amix`、对白侧链 ducking（`sidechaincompress`）、`afftdn` 人声降噪、`loudnorm` 统一到 **-14 LUFS**，以及 UTF-8 ASS 字幕。检查器可调转场、音频处理、片段淡入淡出；时间线支持多轨与画中画标记。
- **一键下载依赖与示例短片**：欢迎页/开剪前准备里可直接下载 FFmpeg（gyan.dev essentials zip，校验 PK 魔数与解压后 `-version`）或 Whisper 模型（tiny/base/small，可选 hf-mirror 国内镜像），带进度条、取消与自动写入设置；也能一键打开运行时用 FFmpeg 生成的 **18 秒示例短片**（4 段转场 + 7 句中文字幕），不配置素材也能体验完整流程。
- **Agent 2.0**：内置 AI 与外部 MCP 的工具集扩展到 **11 个工具 / 12 条白名单命令**，新增只读的 `media.inspect`（镜头切点、静音段、响度分析与中文摘要；人脸区域检测因 FFmpeg 构建不含 `facedetect` 已如实标注未实现）、`highlights.suggest` 与 `ai.skills`。聊天面板提供 4 个可复用剪辑 Skills（口播精剪 / 访谈高光 / 教程切片 / 旅行 Vlog），桌面端 `ai_chat` 支持 `skillId`。仓库固定了 **`evals/highlights-30.json` 30 条高光评测集**，由 Rust 测试输出候选有效性、时长合法性、标题覆盖、字幕顺序、清理命中率与父工程未修改率（当前全部 100%）。
- **文稿剪辑室（主壳）**：左侧是整片文稿，每一句都带时间码与时长。直接改字、剪掉这一句（联动从原片裁掉对应区间，后续字幕与片段自动前移）、一键「剪口播」清理语气词与过短碎句、在播放头处加句子。选中某句时，AI 的改动会以批注卡片出现在这句话下面。
- **剪辑台（精剪）**：素材库、源监视器与节目监视器、V2 字幕 / V1 视频 / 辅助视频轨 / 主对白 / 音乐轨。支持播放头切分（`S`）、删除（`Delete`）、左右移动、V/A 联动、入出点、时间线缩放、字幕样式、音量/速度/淡入淡出与片段转场。所有操作都走同一套 Rust 命令，不是前端自己算的。
- **AI 搭档（内置，BYOK）**：在设置里填任意 OpenAI 兼容接口（DeepSeek、通义千问、OpenAI 等）。AI 通过只读 + 草稿工具工作：读工程、读文稿、素材理解、生成高光候选、读 Skills、开编辑会话、提交操作、审阅回执、丢弃会话、查历史、查能力清单。**它只能起草，不能直接改工程，也不能导出。** 密钥存进系统凭据库（Windows Credential Manager），不写进 `settings.json` 或工程文件。
- **外部 Agent（MCP）**：应用启动时在本机 `127.0.0.1` 起一个带随机访问令牌的 MCP 桥，附带 `clipscribe-mcp` stdio 代理。Claude Desktop、Cursor 等任何支持 MCP 的客户端都能接入；开放白名单只有 12 个只读/草稿命令，外部会话写的变更单会出现在「变更单」面板里，仍由你在界面里点应用或拒绝。
- **开剪前准备**：欢迎页自动检测 FFmpeg、whisper-cli 与 Whisper 模型（`app.diagnostics`），支持一键下载、手动选择文件并热刷新；FFmpeg 未就绪时主按钮会先引导配置。设置 → 转写与输出同步显示状态与路径。
- **本地能力**：离线语音转写（whisper.cpp，本地 GGML 模型）、SRT 导入导出、文稿导出（SRT / Markdown / 纯文本 / AI Markdown）、成片导出（MP4 / M4A / MP3 / WAV，支持画幅、模糊背景、ASS 字幕样式、质量预设、导出范围与后台任务取消）。
- **旧功能保留**：2.0 的 v1 工程可打开并自动迁移（首次保存留 `.v1.bak`）；旧的 Tauri 命令保持原名与返回结构，旧界面代码留在仓库中可对照。

<p>
  <img src="docs/design/screenshots/v3-ui/13-highlights-modal.png" width="49%" alt="高光切片：候选、画幅与自动清理选项">
  <img src="docs/design/screenshots/v3-ui/16-inspector-audio.png" width="49%" alt="声音检查器：降噪、响度统一与音乐闪避">
</p>
<p>
  <img src="docs/design/screenshots/v3-ui/17-ai-skills.png" width="49%" alt="AI 搭档：4 个剪辑 Skills">
  <img src="docs/design/screenshots/v3-ui/10-setup-downloading.png" width="49%" alt="开剪前准备：一键下载 FFmpeg 与 Whisper 模型">
</p>

<p>
  <img src="docs/design/screenshots/v3-ui/04-settings-ai.png" width="49%" alt="设置：内置 AI（BYOK）">
  <img src="docs/design/screenshots/v3-ui/05-settings-mcp.png" width="49%" alt="设置：外部 Agent（MCP）">
</p>

> 截图来自浏览器演示后端（与桌面端共用同一套界面与命令契约），已同步为 **Studio Dark + Paper Desk** 主题（暗色剪辑棚外壳 + 暖纸文稿台 + 深色多轨精剪）；仓库还有五套概念稿见 [`docs/design/ClipScribe-3.0-UI概念板.html`](docs/design/ClipScribe-3.0-UI概念板.html)，最终采用「03 文稿剪辑室主壳 + 01 剪辑台精剪」。全部 3.1 截图见 [`docs/design/screenshots/v3-ui/`](docs/design/screenshots/v3-ui/)。

## 为什么不是“又一个套壳剪辑器”

- **一份领域模型，两套界面**：文稿、时间线、字幕、导出都建立在 `ProjectV2` 上。删一句话不是改字幕，而是 `timeline.remove_source_ranges` 一次可撤销提交；文稿会变、时间线会变、字幕会跟着重映射。
- **草稿 → 回执 → 应用**：AI 与外部 Agent 都只能往 `EditSession` 里写草稿，拿到的是结构化 `SessionReview`（增删了什么、时长从多少到多少、有哪些警告）。工程 revision 变了，旧草稿会被标为过期并拒绝应用，不会静默覆盖你的手动修改。
- **纯 Rust 核心**：8 个 crate 分层，`AppService` 不依赖 Tauri，可以在无窗口环境跑完整流程测试；前端类型由 Rust 用 `ts-rs` 直接生成，契约漂移有 `npm run verify:bindings` 拦着。多轨渲染直接构建 FFmpeg `filter_complex`，有真实多轨渲染集成测试覆盖画中画、图片 B-roll、music ducking、-14 LUFS 与降噪。
- **可回归的“剪得好不好”**：高光候选不是拍脑袋调参——30 条固定评测集每次测试都会输出候选有效性、时长合法性、标题覆盖、字幕顺序、清理命中率与父工程未修改率。
- **本地优先与最小权限**：FFmpeg 只用结构化参数调用；MCP 只监听回环地址并校验令牌与 Origin；API Key 只进系统凭据库；外部 Agent 不开放导出、删除工程、保存等危险命令。

## 架构

```text
src/renderer/v3 (React 19 + Zustand)
        │  gateway_execute / ai_chat / mcp_status / setup_download / events
        ▼
src-tauri (Tauri 2 薄适配：窗口、对话框、事件、一键下载器、资源路径、MCP 桥启动)
        │
        ▼
clipscribe-app (AppService：项目注册表、历史、编辑会话、任务队列、设置、高光/素材分析)
   ├── clipscribe-commands (40 条命令注册表 + 22 种 EditOp + 校验/回执)
   ├── clipscribe-domain   (ProjectV2 / tick / 不变量 / 迁移 / ProjectView)
   ├── clipscribe-engine   (RenderPlan / 多轨 filter_complex / ASS 字幕 / 文稿导出 / 转写接入)
   ├── clipscribe-storage  (原子保存 / autosave / 设置 / 最近项目 / 凭据库)
   ├── clipscribe-ai       (OpenAI 兼容客户端 + 11 个工具 Agent 循环 + 4 个内置 Skills)
   ├── clipscribe-mcp      (MCP 12 条白名单处理器 + 回环 HTTP 桥 + stdio 代理)
   └── clipscribe-core     (FFmpeg/whisper 低层进程、探测、图片尺寸、SRT、原生文件工具)
```

另外仓库根目录的 [`evals/highlights-30.json`](evals/highlights-30.json) 是高光切片固定评测集（30 条），由 `clipscribe-app` 测试直接读取并输出聚合指标。

更细的边界与决策见 [`docs/design/adr/`](docs/design/adr/)，完整设计见 [`docs/design/ClipScribe-3.0-AI剪辑器初版方案.md`](docs/design/ClipScribe-3.0-AI剪辑器初版方案.md) 与 [`docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md`](docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md)。

## 下载与校验

当前版本 **3.1.0** 为 Windows x64 便携预览包（未签名，需要 Windows 10/11 x64 与 Microsoft Edge WebView2 Runtime；FFmpeg 与 Whisper 模型不随包提供，可在应用内「开剪前准备」一键下载）。

| 文件 | 平台 | 大小 | SHA-256 |
|---|---|---|---|
| [ClipScribe-3.1.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/ClipScribe-3.1.0-Windows-x64.zip) | Windows x64 便携版（未签名） | 9,130,436 字节（约 8.7 MiB） | `108c8cf070bbe5f8ff06c242895b66d5d34790fe9c87435acb78246b80a79394` |
| [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/SHA256SUMS.txt) | 校验和文件 | 100 字节 | - |

```powershell
Get-FileHash .\ClipScribe-3.1.0-Windows-x64.zip -Algorithm SHA256
```

发布包 SHA-256、`SHA256SUMS.txt` 与公开下载链接已交叉核对一致；下载后校验值与上表不一致时请勿运行。安装：解压 ZIP → 双击 `Open-ClipScribe.cmd` → 按[快速开始](docs/quick-start-3.1.0.md)完成 FFmpeg / 模型准备，或点「先看示例成片」零素材体验。未签名包可能触发 Windows SmartScreen 提示；官网与宣传页源码在 [`site/`](site/)。

## 开发与运行

需要 Windows 10/11 x64、Node.js 22+、Rust 1.85+（MSVC 工具链）、Microsoft C++ Build Tools、PowerShell 7 与 WebView2 Runtime。

```powershell
npm ci
npm run dev:renderer          # 浏览器演示后端：http://localhost:5173
# 另开一个终端运行桌面端（Tauri 2）
cargo run --manifest-path src-tauri/Cargo.toml
```

- **浏览器里能直接体验 UI**：没有 Tauri 时前端自动切到演示工程「成都周末 · 第 3 稿」与内存后端，能跑文稿剪辑、AI 粗剪、高光切片、剪辑台 B-roll/画中画/音乐多轨、Inspector 转场与音频处理、Skills 选择、导出弹窗等完整交互；`?welcome=1` 查看欢迎页，`?setup=missing` 演示缺失环境与一键下载进度，`?welcome=1` 下可点「先看示例成片」。
- **桌面端**：先 `npm run build:renderer`（或开发时保持 Vite），再 `cargo run --manifest-path src-tauri/Cargo.toml`，走真实的 Rust 网关与 FFmpeg/whisper；欢迎页的一键下载会调用 `setup_download` / `setup_cancel_download` 并监听 `clipscribe://setup-progress`。
- **FFmpeg**：在首页「开剪前准备」一键下载，或选择 `ffmpeg.exe`；也可放到 `resources/ffmpeg/ffmpeg.exe`、加入 PATH，或设置 `CLIPSCRIBE_FFMPEG_PATH` 覆盖。
- **转写模型**：在首页「开剪前准备」一键下载 tiny/base/small（支持 hf-mirror 国内镜像），或把 whisper.cpp 的 GGML 模型（如 `ggml-base.bin`，中文需选多语言模型）放到 `resources/asr/models/` 或手动选择。
- **示例短片**：`app.sample_project` 首次运行会用本地 FFmpeg 生成 18 秒 720p 示例视频并创建工程，缓存到数据目录 `samples/`，无需仓库内置大文件。
- **MCP 代理**：`cargo build --release -p clipscribe-mcp`，产物 `target/release/clipscribe-mcp.exe` 与 `ClipScribe.exe` 放在同一目录时，设置页会自动填入绝对路径。

### 测试与校验

```powershell
cargo test --workspace --locked
cargo check --workspace --all-targets --locked
cargo check --manifest-path src-tauri/Cargo.toml
npm run typecheck
npm run build:renderer
npm run verify:bindings       # Rust 导出 TS 契约后工作区必须无 diff
npm test                      # 旧前端回归测试（含 FFmpeg 真实用例）
node scripts/verify-v3-setup.cjs   # 首次启动准备 / 环境检测浏览器验收
node scripts/verify-v3-31.cjs      # 3.1 一键下载 / 高光 / 多轨 / Skills 浏览器验收
```

高光评测集（30 条）可单独运行并查看指标：

```powershell
cargo test -p clipscribe-app evals_highlights_30 --locked -- --nocapture
```

真实 FFmpeg 测试默认会尝试仓库自带或 PATH 中的 `ffmpeg`；也可以显式指定：

```powershell
$env:CLIPSCRIBE_TEST_FFMPEG = (Resolve-Path "resources\ffmpeg\ffmpeg.exe").Path
cargo test --workspace
```

CI 配置见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。本地浏览器 UI 冒烟由脚本截图并记录 console error / broken image（见 `docs/design/screenshots/v3-ui/`）；首次启动准备流程运行 `node scripts/verify-v3-setup.cjs`，3.1 成片版流程运行 `node scripts/verify-v3-31.cjs`。

## 文档地图

| 文档 | 内容 |
|---|---|
| [快速开始 3.1.0](docs/quick-start-3.1.0.md) | 便携包运行、一键下载依赖、示例成片与首次剪辑步骤 |
| [3.1.0 更新说明](docs/release-notes-3.1.0.md) | 高光切片、多轨成片、一键下载、Agent 2.0、评测集与升级须知 |
| [初版方案](docs/design/ClipScribe-3.0-AI剪辑器初版方案.md) | 调研、产品定位、领域模型、命令系统、AI/MCP 与五套 UI 设计 |
| [3.0.0 发布说明](docs/release-notes-3.0.0.md) | 3.0.0 更新内容、升级须知与下载校验 |
| [P0 详细设计与任务拆分](docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md) | 每个 crate、命令、数据不变量、验收清单与落地记录 |
| [ADR-001..004](docs/design/adr/) | tick 时间基准、crate 边界、ts-rs 绑定、v2 工程 schema |
| [AI 与 MCP 指南](docs/AI-AND-MCP.md) | BYOK 配置、工具清单、外部 Agent 接入与安全模型 |
| [路线图](ROADMAP.md) | P2 规划与长期方向 |
| [贡献指南](CONTRIBUTING.md) | 开发约定、提交与测试要求 |
| [安全策略](SECURITY.md) | 漏洞报告与本地数据/密钥说明 |
| [第三方组件](docs/third-party-rust-release.md) | Rust/前端依赖与 FFmpeg、whisper.cpp 许可 |

## 历史版本

- **3.0.0（文稿剪辑室 + 剪辑台）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v3.0.0) · [下载 ClipScribe-3.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/ClipScribe-3.0.0-Windows-x64.zip) · [使用说明](docs/quick-start-3.0.0.md)
- **2.0.0（自带 Rust 核心的便携版）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0) · [下载 ClipScribe-2.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v2.0.0/ClipScribe-2.0.0-Windows-x64.zip) · [使用说明](docs/quick-start-2.0.0.md)
- **0.6.0（Electron 旧版，支持链接导入与无损导出）**：[v0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)
- 官网：<https://clipscribe-khaki.vercel.app/>

## 许可

ClipScribe 自有代码使用 [MIT 许可证](LICENSE)。FFmpeg、whisper.cpp 与模型使用各自许可证，见[第三方组件声明](docs/third-party-rust-release.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。问题与建议请提到 [GitHub Issues](https://github.com/Qiuizi/ClipScribe/issues)。