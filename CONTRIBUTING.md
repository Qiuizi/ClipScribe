# 贡献指南

感谢你愿意改进 ClipScribe。3.0 是一次从 Electron 到 **Tauri 2 + Rust workspace** 的重写；3.1 继续加入多轨成片、高光切片、一键下载与 Agent 2.0。开始之前请先读 [`README.md`](README.md)、[`docs/AI-AND-MCP.md`](docs/AI-AND-MCP.md) 和 [`docs/design/`](docs/design/) 里的设计文档。

## 开发环境

- Windows 10/11 x64（当前首发验收平台；macOS/Linux 可编译但未列入验收）
- Node.js 22+、Rust stable（MSVC 工具链）、Microsoft C++ Build Tools、PowerShell 7、WebView2 Runtime
- FFmpeg（放到 `resources/ffmpeg/ffmpeg.exe`，或加入 `PATH`，或设置 `CLIPSCRIBE_FFMPEG_PATH`）
- 可选：whisper.cpp GGML 模型放到 `resources/asr/models/`，用于本地转写测试

```powershell
npm ci
npm run dev:renderer                                   # 浏览器演示后端（不需要 Tauri）
cargo run --manifest-path src-tauri/Cargo.toml         # 桌面端
```

## 仓库地图

| 路径 | 职责 |
|---|---|
| `crates/clipscribe-domain` | 纯领域模型 `ProjectV2`、tick、不变量、v1→v2 迁移、`ProjectView` |
| `crates/clipscribe-commands` | 网关信封、命令注册表、40 条命令契约、权限元数据、22 种 `EditOp` |
| `crates/clipscribe-engine` | `RenderPlan`、多轨 `filter_complex` 渲染、ASS 字幕、转写与媒体适配、文稿导出 |
| `crates/clipscribe-storage` | 原子保存、备份、autosave、settings、recent、Windows 凭据库 |
| `crates/clipscribe-app` | `AppService` 门面：项目注册表、历史、编辑会话、任务队列、后台导出与 ASR、高光/素材分析模块 |
| `crates/clipscribe-ai` | OpenAI 兼容客户端 + 内置 Agent 循环（11 个工具、4 个内置 Skills） |
| `crates/clipscribe-mcp` | MCP JSON-RPC 处理器、12 条白名单、回环 HTTP 桥、stdio 代理二进制 |
| `crates/clipscribe-core` | FFmpeg/whisper 进程、探测（含图片尺寸）、SRT、原子写等低层能力 |
| `evals/` | 固定评测集（`highlights-30.json`，由 `clipscribe-app` 测试读取并输出指标） |
| `src-tauri` | Tauri 薄适配：`gateway_execute`、`ai_chat`、对话框、事件、一键下载器、MCP 桥启动 |
| `src/renderer/v3` | 3.x 前端（React 19 + Zustand）：03 文稿剪辑室 + 01 剪辑台 + 高光模态框/下载/Skills |
| `src/shared/generated` | `ts-rs` 从 Rust 导出的 TS 契约（提交到仓库，不要手改） |
| `src/renderer` 其余文件 | 2.0 旧界面与共享纯函数，保留用于回归测试 |

## 修改规则

- **契约在 Rust**：新增或修改领域类型/命令时，先改 Rust，再运行绑定导出：

  ```powershell
  cargo test -p clipscribe-domain -p clipscribe-commands -p clipscribe-app -p clipscribe-engine export_bindings
  npm run verify:bindings
  ```

  `src/shared/generated/*.ts` 必须随 Rust 改动一起提交，CI 会检查是否有 diff。
- **命令必须完整**：新命令要同时具备 schema、handler、权限元数据、成功与失败测试；编辑操作必须走 `EditOp` 与 `EditSession`，不要在 UI 或 AI 层直接改工程 JSON。
- **所有 AI 改动必须可审阅**：AI/MCP 只能起草；应用必须由用户在「变更单」点击确认。不要把 `edit.apply`、`export.*`、`project.save*` 加进 MCP 白名单。
- **外部进程安全**：调用 FFmpeg/whisper 一律用参数数组，禁止字符串拼接 Shell；路径先规范化并校验范围；密钥只进系统凭据库。
- **前端**：新功能写在 `src/renderer/v3`，复用 `styles.css` 里的设计变量（03 暖纸 / 01 深色 NLE），保持 `npm run typecheck` 与 `npm run build:renderer` 通过。不要引入第二套组件库；图标用 `lucide-react`。
- **不要提交**：`resources/ffmpeg/*.exe`、`resources/asr/models/*`、`target/`、`dist/`、`release/`、任何 API Key、`mcp.json`。
- **提交信息**：建议使用 Conventional Commits 前缀（`feat:`、`fix:`、`docs:`、`test:`、`refactor:`、`chore:`），一次提交聚焦一件事。

## 提交前检查

```powershell
npm run typecheck
npm run build:renderer
cargo check --workspace --all-targets --locked
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --workspace --locked
npm run verify:bindings
npm test
node scripts/verify-v3-setup.cjs
node scripts/verify-v3-31.cjs
```

如果改了 MCP 或安全相关逻辑，请同时更新 [`docs/AI-AND-MCP.md`](docs/AI-AND-MCP.md) 与 [`SECURITY.md`](SECURITY.md)；如果改了架构边界或数据格式，请新增/更新 `docs/design/adr/` 下的 ADR。

## 报告问题

- 普通 Bug 与功能建议：GitHub Issues，附复现步骤、系统版本、是否使用真实素材/FFmpeg。
- 安全漏洞：不要公开开 Issue，按 [`SECURITY.md`](SECURITY.md) 私下报告。

提交 PR 即表示你同意以 [MIT 许可证](LICENSE) 授权你的贡献。