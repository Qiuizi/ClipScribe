# ClipScribe 3.0

**让剪辑回到文字与故事。一个 AI 可以动手、但每一步都由你确认的本地剪辑器。**

ClipScribe 把「逐句改文稿」和「多轨精剪」放进同一个工程：说一句“把开场剪紧一点”，AI 起草一张**变更单**，你看到删了哪几秒、成片会短多少，点「应用」才真正落地；不应用就什么都不会改。每一次应用都是可撤销的一步历史。

底层是纯 Rust 工作区（领域模型、命令总线、渲染引擎、AI Agent、MCP 桥），外壳是 Tauri 2 + React 19。没有云端账号，素材、工程与密钥都留在本机。

> **当前版本：ClipScribe 3.0.0**（Windows x64 便携预览包，未签名）。P0（Rust 核心、33 条命令、16 种编辑操作、迁移/撤销/草稿会话/导出）与 P1（03 文稿剪辑室 + 01 剪辑台前端、开剪前准备与环境自检、内置 BYOK Agent、外部 Agent MCP 桥）已落地；旧版链接导入、无损/智能导出等放在 P2，见 [路线图](ROADMAP.md)。
>
> **下载与校验**：[Windows x64 便携包](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/ClipScribe-3.0.0-Windows-x64.zip) · [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/SHA256SUMS.txt) · [版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v3.0.0) · [快速开始](docs/quick-start-3.0.0.md)。2.0 的便携版仍可下载，见文末「历史版本」。

![文稿剪辑室：逐句修改，AI 批注内联在文稿中](docs/design/screenshots/v3-ui/02-script-pending.png)

![剪辑台：素材库、源/节目双监视器、多轨时间线与 AI 副驾](docs/design/screenshots/v3-ui/03-stage.png)

## 3.0 能做什么

- **文稿剪辑室（主壳）**：左侧是整片文稿，每一句都带时间码与时长。直接改字、剪掉这一句（联动从原片裁掉对应区间，后续字幕与片段自动前移）、一键「剪口播」清理语气词与过短碎句、在播放头处加句子。选中某句时，AI 的改动会以批注卡片出现在这句话下面。
- **剪辑台（精剪）**：素材库、源监视器与节目监视器、V2 字幕 / V1 视频 / A1 音频多轨。支持播放头切分（`S`）、删除（`Delete`）、左右移动、V/A 联动、入出点、时间线缩放、字幕样式、音量/速度/淡入淡出。所有操作都走同一套 Rust 命令，不是前端自己算的。
- **AI 搭档（内置，BYOK）**：在设置里填任意 OpenAI 兼容接口（DeepSeek、通义千问、OpenAI 等）。AI 通过 8 个只读/草稿工具工作：读工程、读文稿、开编辑会话、提交操作、审阅回执、丢弃会话、查历史、查能力清单。**它只能起草，不能直接改工程，也不能导出。** 密钥存进系统凭据库（Windows Credential Manager），不写进 `settings.json` 或工程文件。
- **外部 Agent（MCP）**：应用启动时在本机 `127.0.0.1` 起一个带随机访问令牌的 MCP 桥，附带 `clipscribe-mcp` stdio 代理。Claude Desktop、Cursor 等任何支持 MCP 的客户端都能接入；开放白名单只有 9 个只读/草稿命令，外部会话写的变更单会出现在「变更单」面板里，仍由你在界面里点应用或拒绝。配置 JSON 可在「设置 → 外部 Agent（MCP）」一键复制。
- **开剪前准备**：欢迎页自动检测 FFmpeg、whisper-cli 与 Whisper 模型（`app.diagnostics`），缺失时可直接选文件并热刷新；FFmpeg 未就绪时主按钮会先引导配置。设置 → 转写与输出同步显示状态与路径。
- **本地能力**：离线语音转写（whisper.cpp，本地 GGML 模型）、SRT 导入导出、文稿导出（SRT / Markdown / 纯文本 / AI Markdown）、成片导出（MP4 / M4A / MP3 / WAV，支持画幅、模糊背景、ASS 字幕样式、质量预设、导出范围与后台任务取消）。
- **旧功能保留**：2.0 的 v1 工程可打开并自动迁移（首次保存留 `.v1.bak`）；旧的 Tauri 命令保持原名与返回结构，旧界面代码留在仓库中可对照。

<p>
  <img src="docs/design/screenshots/v3-ui/01-script.png" width="49%" alt="文稿剪辑室首屏">
  <img src="docs/design/screenshots/v3-ui/04-settings-ai.png" width="49%" alt="设置：内置 AI（BYOK）">
</p>
<p>
  <img src="docs/design/screenshots/v3-ui/05-settings-mcp.png" width="49%" alt="设置：外部 Agent（MCP）">
  <img src="docs/design/screenshots/v3-ui/06-export.png" width="49%" alt="导出成片与文稿">
</p>

> 截图来自浏览器演示后端（与桌面端共用同一套界面与命令契约）；仓库还有五套概念稿见 [`docs/design/ClipScribe-3.0-UI概念板.html`](docs/design/ClipScribe-3.0-UI概念板.html)，最终采用「03 文稿剪辑室主壳 + 01 剪辑台精剪」。

## 为什么不是“又一个套壳剪辑器”

- **一份领域模型，两套界面**：文稿、时间线、字幕、导出都建立在 `ProjectV2` 上。删一句话不是改字幕，而是 `timeline.remove_source_ranges` 一次可撤销提交；文稿会变、时间线会变、字幕会跟着重映射。
- **草稿 → 回执 → 应用**：AI 与外部 Agent 都只能往 `EditSession` 里写草稿，拿到的是结构化 `SessionReview`（增删了什么、时长从多少到多少、有哪些警告）。工程 revision 变了，旧草稿会被标为过期并拒绝应用，不会静默覆盖你的手动修改。
- **纯 Rust 核心**：8 个 crate 分层，`AppService` 不依赖 Tauri，可以在无窗口环境跑完整流程测试；前端类型由 Rust 用 `ts-rs` 直接生成，契约漂移有 `npm run verify:bindings` 拦着。
- **本地优先与最小权限**：FFmpeg 只用结构化参数调用；MCP 只监听回环地址并校验令牌与 Origin；API Key 只进系统凭据库；外部 Agent 不开放导出、删除工程、保存等危险命令。

## 架构

```text
src/renderer/v3 (React 19 + Zustand)
        │  gateway_execute / ai_chat / mcp_status / events
        ▼
src-tauri (Tauri 2 薄适配：窗口、对话框、事件、资源路径、MCP 桥启动)
        │
        ▼
clipscribe-app (AppService：项目注册表、历史、编辑会话、任务队列、设置)
   ├── clipscribe-commands (33 条命令注册表 + 16 种 EditOp + 校验/回执)
   ├── clipscribe-domain   (ProjectV2 / tick / 不变量 / 迁移 / ProjectView)
   ├── clipscribe-engine   (RenderPlan / ASS 字幕 / FFmpeg 滤镜图 / 文稿导出 / 转写接入)
   ├── clipscribe-storage  (原子保存 / autosave / 设置 / 最近项目 / 凭据库)
   ├── clipscribe-ai       (OpenAI 兼容客户端 + 8 工具 Agent 循环)
   ├── clipscribe-mcp      (MCP 白名单处理器 + 回环 HTTP 桥 + stdio 代理)
   └── clipscribe-core     (FFmpeg/whisper 低层进程、探测、SRT、原生文件工具)
```

更细的边界与决策见 [`docs/design/adr/`](docs/design/adr/)，完整设计见 [`docs/design/ClipScribe-3.0-AI剪辑器初版方案.md`](docs/design/ClipScribe-3.0-AI剪辑器初版方案.md) 与 [`docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md`](docs/design/ClipScribe-3.0-P0详细设计与任务拆分.md)。

## 开发与运行

需要 Windows 10/11 x64、Node.js 22+、Rust 1.85+（MSVC 工具链）、Microsoft C++ Build Tools、PowerShell 7 与 WebView2 Runtime。

```powershell
npm ci
npm run dev:renderer          # 浏览器演示后端：http://localhost:5173
# 另开一个终端运行桌面端（Tauri 2）
cargo run --manifest-path src-tauri/Cargo.toml
```

- **浏览器里能直接体验 UI**：没有 Tauri 时前端自动切到演示工程「成都周末 · 第 3 稿」与内存后端，能跑文稿剪辑、AI 粗剪、变更单应用、剪辑台切分、导出弹窗等完整交互。
- **桌面端**：先 `npm run build:renderer`（或开发时保持 Vite），再 `cargo run --manifest-path src-tauri/Cargo.toml`，走真实的 Rust 网关与 FFmpeg/whisper。
- **FFmpeg**：在首页「开剪前准备」或「设置 → 转写与输出」选择 `ffmpeg.exe`；也可放到 `resources/ffmpeg/ffmpeg.exe`、加入 PATH，或设置 `CLIPSCRIBE_FFMPEG_PATH` 覆盖。
- **转写模型**：把 whisper.cpp 的 GGML 模型（如 `ggml-base.bin`，中文需选多语言模型）放到 `resources/asr/models/`，或在首页「开剪前准备」/设置里选择。
- **MCP 代理**：`cargo build --release -p clipscribe-mcp`，产物 `target/release/clipscribe-mcp.exe` 与 `ClipScribe.exe` 放在同一目录时，设置页会自动填入绝对路径。

### 测试与校验

```powershell
cargo test --workspace --locked
cargo check --workspace --all-targets
npm run typecheck
npm run build:renderer
npm run verify:bindings       # Rust 导出 TS 契约后工作区必须无 diff
npm test                      # 旧前端回归测试（含 FFmpeg 真实用例）
```

真实 FFmpeg 测试默认会尝试仓库自带或 PATH 中的 `ffmpeg`；也可以显式指定：

```powershell
$env:CLIPSCRIBE_TEST_FFMPEG = (Resolve-Path "resources\ffmpeg\ffmpeg.exe").Path
cargo test --workspace
```

CI 配置见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。本地浏览器 UI 冒烟由脚本截图并记录 console error / broken image（见 `docs/design/screenshots/v3-ui/`）；首次启动准备流程可单独运行 `node scripts/verify-v3-setup.cjs`（`?welcome=1` 查看欢迎页，`?setup=missing` 演示缺失环境）。

## 文档地图

| 文档 | 内容 |
|---|---|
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

- **2.0.0（自带 Rust 核心的便携版）**：[版本说明](https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0) · [下载 ClipScribe-2.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v2.0.0/ClipScribe-2.0.0-Windows-x64.zip) · [使用说明](docs/quick-start-2.0.0.md)
- **0.6.0（Electron 旧版，支持链接导入与无损导出）**：[v0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)
- 官网：<https://clipscribe-khaki.vercel.app/>

## 许可

ClipScribe 自有代码使用 [MIT 许可证](LICENSE)。FFmpeg、whisper.cpp 与模型使用各自许可证，见[第三方组件声明](docs/third-party-rust-release.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。问题与建议请提到 [GitHub Issues](https://github.com/Qiuizi/ClipScribe/issues)。