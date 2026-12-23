# ClipScribe 3.0.0

> 发布日期：2026-12-23 · Windows x64 便携预览包（未签名） · [快速开始](https://github.com/Qiuizi/ClipScribe/blob/v3.0.0/docs/quick-start-3.0.0.md) · [AI 与 MCP 指南](https://github.com/Qiuizi/ClipScribe/blob/v3.0.0/docs/AI-AND-MCP.md)

**让剪辑回到文字与故事。一个 AI 可以动手、但每一步都由你确认的本地剪辑器。**

ClipScribe 3.0 把「逐句改文稿」和「多轨精剪」放进同一个工程：AI 只能起草变更单，你在界面里看到删了哪几秒、成片会短多少，点「应用变更」才真正落地；每一步都可撤销。底层是纯 Rust 工作区（8 个 crate），外壳是 Tauri 2 + React 19。

## ✨ 亮点

- **文稿剪辑室（主壳）**：逐句改字、剪掉这一句、一键「剪口播」、加句子，字幕与时间线联动更新；AI 批注直接出现在对应句子下方。
- **剪辑台（精剪）**：素材库、源/节目双监视器、V2 字幕 / V1 视频 / A1 音频多轨，支持切分、删除、移动、联动、入出点、缩放、字幕样式与声音/画面检查器。
- **AI 双通道，都只起草不直接改**：内置 BYOK 搭档（8 个工具）与外部 Agent MCP 桥（9 个白名单只读/草稿命令、2 个 MCP 工具），所有修改进入「变更单」等待你确认。
- **本地优先**：素材、工程与密钥留在本机；API Key 只存 Windows 凭据库；MCP 桥只监听回环地址并校验令牌与 Origin。

## 🆕 新增

- Rust 工作区：`clipscribe-domain / commands / engine / storage / app / ai / mcp / core` 八个 crate，`AppService` 不依赖 Tauri。
- 32 条命令、16 种 `EditOp`、快照式撤销/重做（100 步）、`EditSession` 草稿会话与结构化 `SessionReview` 回执。
- 03 文稿剪辑室与 01 剪辑台两套界面，共用同一套 Rust 命令与领域模型。
- 内置 AI 搭档：任意 OpenAI 兼容接口（DeepSeek、通义千问、OpenAI 等），密钥存系统凭据库，不写入 `settings.json` 或工程文件。
- 外部 Agent（MCP）：本机回环 HTTP 桥 + `clipscribe-mcp` stdio 代理，Claude Desktop、Cursor 等 MCP 客户端可接入。
- 导出：成片 MP4 / M4A / MP3 / WAV（画幅、竖屏模糊背景、ASS 字幕样式、质量预设、导出范围与取消），文稿 SRT / Markdown / 纯文本 / AI Markdown。
- 本地语音转写（whisper.cpp）、SRT 导入导出、离线文稿编辑。

## 🛠 改进

- 2.0 的 v1 工程可自动迁移为 v2，首次保存留下 `.v1.bak`；旧 Tauri 命令保持原名与返回结构。
- 前端类型由 Rust 通过 `ts-rs` 生成（50 个 `.ts` 绑定文件），并用 `npm run verify:bindings` 防止契约漂移。
- Windows 凭据库读写串行化，避免并发清除/读取密钥时的状态不一致。
- 便携包同时附带 `ClipScribe.exe`、`clipscribe-mcp.exe`、许可证清单与完整第三方依赖说明。

## ⚠️ 升级须知

- **未签名便携包**：解压后运行 `Open-ClipScribe.cmd`；Windows 可能提示未知发布者风险，请先用同页 `SHA256SUMS.txt` 核对 SHA-256。
- **依赖自备**：需要 Windows 10/11 x64 与 Microsoft Edge WebView2 Runtime；FFmpeg 与 whisper.cpp GGML 模型不随包提供，按快速开始配置。
- **尚未回迁的旧能力**：在线链接导入、无损/智能导出、时间线缩略图仍在 P2；如现在就需要这些功能，可继续使用 [0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)。
- **平台范围**：本次仅提供 Windows x64 构建；macOS / Linux 尚未验证。

## 📦 下载与校验

| 文件 | 平台 | 大小 | SHA-256 |
|---|---|---|---|
| [ClipScribe-3.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/ClipScribe-3.0.0-Windows-x64.zip) | Windows x64 便携版（未签名） | 8,828,168 字节（约 8.4 MiB） | `c3f431eab694c31fe896a1a4487fb06c2151139146ebd3ba5776fe7637c3a9ea` |
| [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/SHA256SUMS.txt) | 校验和文件 | 100 字节 | - |

校验方法：

```powershell
# Windows PowerShell
Get-FileHash .\ClipScribe-3.0.0-Windows-x64.zip -Algorithm SHA256
```

```bash
# Linux / macOS
sha256sum -c SHA256SUMS.txt
```

## 🚀 安装

1. 下载并解压 `ClipScribe-3.0.0-Windows-x64.zip`。
2. 双击 `Open-ClipScribe.cmd`。
3. 按包内 `quick-start-3.0.0.md` 配置 FFmpeg、可选的语音模型，以及可选的内置 AI / 外部 MCP。
4. 反馈与问题：<https://github.com/Qiuizi/ClipScribe/issues>。

---

# ClipScribe 3.0.0 (English)

> Release date: 2026-12-23 · Windows x64 portable preview build (unsigned) · [Quick start](https://github.com/Qiuizi/ClipScribe/blob/v3.0.0/docs/quick-start-3.0.0.md) · [AI & MCP guide](https://github.com/Qiuizi/ClipScribe/blob/v3.0.0/docs/AI-AND-MCP.md)

ClipScribe 3.0 puts transcript editing and multi-track fine cutting in one project. AI can draft edits, but every change is a reviewable change-set that only lands after you click Apply — and every apply is undoable. The core is a pure Rust workspace (8 crates) wrapped in Tauri 2 + React 19.

## ✨ Highlights

- **Transcript editing room**: edit sentences, cut a sentence, clean filler words with one click, insert lines, and keep captions and timeline in sync; AI annotations appear inline under the relevant sentence.
- **Editing stage**: media library, source/program monitors, V2 captions / V1 video / A1 audio tracks, split/delete/move/link, in/out points, zoom, caption styles and audio/video inspectors.
- **Two AI paths that only draft**: built-in BYOK assistant (8 tools) and an external Agent MCP bridge (9 whitelisted read/draft commands, 2 MCP tools). Every change waits in the change-set panel for your confirmation.
- **Local-first**: media, projects and keys stay on your machine; API keys live in Windows Credential Manager; the MCP bridge binds loopback only and checks a random token plus Origin.

## 🆕 Added

- 8-crate Rust workspace (`domain / commands / engine / storage / app / ai / mcp / core`) with a Tauri-independent `AppService`.
- 32 gateway commands, 16 edit operations, 100-step snapshot undo/redo, `EditSession` drafts and structured review receipts.
- New transcript-first shell and fine-cut stage sharing the same Rust commands and project model.
- Built-in OpenAI-compatible AI assistant with 8 draft/read tools and keys stored outside `settings.json`.
- External MCP bridge with `clipscribe-mcp` stdio sidecar for Claude Desktop, Cursor and other MCP clients.
- Export to MP4 / M4A / MP3 / WAV (aspect ratios, blurred vertical background, ASS caption styling, quality presets, range export and cancellation) and SRT / Markdown / plain text / AI Markdown transcripts.
- Local whisper.cpp transcription, SRT import/export and offline transcript editing.

## ⚠️ Upgrade notes

- **Unsigned portable build**: unzip and run `Open-ClipScribe.cmd`. Verify the download with `SHA256SUMS.txt`; Windows may warn about an unknown publisher.
- **Bring your own runtime**: Windows 10/11 x64 and Microsoft Edge WebView2 Runtime are required; FFmpeg and whisper.cpp GGML models are not bundled.
- **Not yet ported**: online link import, lossless/smart export and timeline thumbnails remain on the roadmap (P2); use [0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0) if you need them today.
- **Platforms**: Windows x64 only in this release; macOS/Linux are not tested yet.

## 📦 Downloads & checksums

| File | Platform | Size | SHA-256 |
|---|---|---|---|
| [ClipScribe-3.0.0-Windows-x64.zip](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/ClipScribe-3.0.0-Windows-x64.zip) | Windows x64 portable (unsigned) | 8,828,168 bytes (~8.4 MiB) | `c3f431eab694c31fe896a1a4487fb06c2151139146ebd3ba5776fe7637c3a9ea` |
| [SHA256SUMS.txt](https://github.com/Qiuizi/ClipScribe/releases/download/v3.0.0/SHA256SUMS.txt) | Checksums | 100 bytes | - |

```powershell
Get-FileHash .\ClipScribe-3.0.0-Windows-x64.zip -Algorithm SHA256
```

Feedback: <https://github.com/Qiuizi/ClipScribe/issues> · License: MIT.