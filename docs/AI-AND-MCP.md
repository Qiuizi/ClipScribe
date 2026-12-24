# AI 与 MCP 指南

ClipScribe 4.0 有两条 AI 通道，共用同一套只读命令、草稿编辑会话、剪辑 Skills 2.0 与只读审片工具：

1. **内置 AI 搭档（BYOK）**：在应用内聊天，由 Rust 里的 Agent 循环调用模型与工具。
2. **外部 Agent（MCP 2.0）**：Claude Desktop、Cursor 等 MCP 客户端连接应用内置的本地桥，像操作一个「可审阅的剪辑助手」一样操作当前工程。

此外还提供 `clipscribe` 无界面 CLI（见第 3 节），供脚本、CI 与外部 Agent 在本机复用同一套 45 条网关命令。

两条 AI 通道都**不能直接修改工程**：它们只能打开 `EditSession`、提交草稿操作、查看 `SessionReview`；真正落地必须由用户在「变更单」面板点「应用到工程」。外部 Agent 也不能调用导出、保存、删除工程等命令。

## 1. 内置 AI（BYOK）

### 配置

打开应用左下角「设置 → 内置 AI（BYOK）」：

| 字段 | 说明 | 示例 |
|---|---|---|
| Base URL | 任意 OpenAI 兼容 `chat/completions` 接口。填到 `/v1` 为止（或直接填完整的 `/chat/completions`） | `https://api.deepseek.com`、`https://api.openai.com/v1`、`http://127.0.0.1:11434/v1` |
| 模型 | 接口支持的模型名 | `deepseek-chat`、`gpt-4o-mini`、`qwen-plus` |
| Temperature | 0–2，低温度更适合稳定产出编辑操作 | `0.3` |
| Max tokens | 单次回复上限（可为 0 表示不传） | `2048` |
| API Key | 保存后只写进系统凭据库（Windows Credential Manager）；界面只显示「已配置」。留空表示不修改，点「清除」删除 | `sk-...` |

> 本地模型（Ollama 等）不校验 Key，但仍需填一个非空占位值（如 `ollama`）。Base URL 使用 `http://127.0.0.1:...` 时同样可用。

密钥不会写入 `settings.json`、工程文件或日志；`settings.get` 只返回 `hasApiKey`。

### Agent 工具（13 个）

| 工具 | 映射命令 | 作用 |
|---|---|---|
| `get_project` | `project.view` | 读取当前工程视图（字幕、片段、时长、设置） |
| `get_captions` | `captions.export` | 读取文稿文本（含时间码） |
| `begin_edit` | `edit.begin` | 打开编辑草稿会话，返回 `sessionId` 与当前 revision |
| `apply_ops` | `edit.apply_ops` | 向草稿提交一批 `EditOp` |
| `review_edit` | `edit.review` | 获取结构化回执：摘要、增删统计、时长变化、警告、是否过期 |
| `discard_edit` | `edit.discard` | 丢弃草稿，不改工程 |
| `history_status` | `history.status` | 查询撤销/重做深度与 revision |
| `capabilities` | `app.capabilities` | 查询命令与能力清单 |
| `inspect_media` | `media.inspect` | 只读分析素材：镜头切点、静音区间、响度与中文摘要（当前不包含人脸区域检测） |
| `suggest_clips` | `highlights.suggest` | 只读生成 12–60 秒高光候选与评分、标题、封面、理由 |
| `get_skills` | `ai.skills` | 读取内置 + 自定义剪辑 Skills（4.0 内置 8 个） |
| `filmstrip_media` | `media.filmstrip` | 只读抽帧：均匀抽 1–12 帧并拼成联系表，用于 AI 目检画面 |
| `review_render` | `render.check` | 只读审片自检：空轨道、字幕溢出、时长偏差 + 成片黑场/长静音/削波/响度偏差 |

Agent 循环会记录每一步工具调用，界面在聊天气泡下折叠展示。一次对话最多允许有限轮工具调用（见 `crates/clipscribe-ai`），模型不返回最终文本或工具参数不合法时以错误卡片收尾，不会静默改动任何内容。

**剪辑 Skills 2.0**：内置 8 个技能（口播精剪、访谈高光、教程切片、旅行 Vlog、播客切片、产品测评、课程笔记、活动快剪），聊天面板顶部可选择，桌面端 `ai_chat` 会把对应提示词拼进系统提示。每个 Skill 规定 AI 的工作方式（例如口播精剪优先删停顿/口癖/重录，教程切片保证每条只讲一个完整知识点）。

自定义技能放在应用数据目录 `skills/*.SKILL.md`（或 `.md`）：

```markdown
---
id: my-workflow
name: 我的工作流
icon: ✨
description: 一句话说明
---
先用 project.summary 读工程，再用 edit.begin 与 edit.apply_ops 起草修改，最后用 edit.review 核对，不要直接导出。
```

`ai.skills` 会返回 `skills / count / builtinCount / customCount / directory / format`；同 id 的自定义技能覆盖内置技能，解析失败的文件自动忽略。技能随 `cargo test` 跑固定评测（`clipscribe-ai` 的 `run_skill_evals`）：id 合法性、提示词长度、至少引用 2 个只读/起草工具、不得要求直接提交或导出，以及固定关键词集。Skills 只是提示词预设，不授予额外权限，仍然只能起草变更单。

支持的 `EditOp` 共 22 种：`timeline.split`、`timeline.remove_clips`、`timeline.move`、`timeline.remove_source_ranges`、`timeline.set_export_range`、`clip.set_speed`、`clip.set_volume`、`sequence.set_fades`、`project.set_aspect`、`project.set_quality`、`project.set_blurred_background`、`captions.add`、`captions.update`、`captions.delete`、`captions.replace_all`、`captions.set_style`、`track.add`、`clip.add`、`clip.set_audio`、`clip.set_overlay`、`sequence.set_transition`、`project.set_audio_processing`。多轨渲染支持图片/B-roll/画中画、背景音乐、淡入淡出、sidechain ducking、`-14 LUFS` 响度统一与降噪；人脸位置检测未实现（FFmpeg 构建不含 `facedetect`），`media.inspect` 会在 warnings 中说明。

### 高光评测集

`evals/highlights-30.json` 固定包含 30 条案例（停顿、口癖、重录、数字钩子、长/短视频、无字幕、仅转写、中英混排等）。`cargo test -p clipscribe-app evals_highlights_30 --locked -- --nocapture` 会输出候选有效性、时长合法性、标题覆盖、字幕顺序、清理命中率与父工程未修改率；当前全部为 100%。

### 推荐提示词

- 「帮我粗剪开场，删掉重复和拖沓」
- 「把第 2 句剪掉，后面的字幕跟着前移」
- 「把语气词和太短的碎句清理一下」
- 「把成片压到 1 分钟以内」
- 「检查字幕里有没有明显的错别字」
- 「巡检这条素材，告诉我哪里停顿太久、响度差多少」
- 「帮我找 3 个 12–60 秒的高光候选，再按访谈高光 Skill 精剪第一条」

## 2. 外部 Agent（MCP 2.0）

### 工作方式

```text
MCP 客户端 (Claude Desktop / Cursor / ...)
        │  stdio (JSON-RPC)
        ▼
clipscribe-mcp.exe  ── HTTP + Bearer Token ──▶  127.0.0.1:<随机端口>/mcp
                                                   ClipScribe 桌面端
```

- 桌面端启动时自动启动本地桥，只监听 `127.0.0.1`，端口随机；访问令牌每次启动重新生成，写入应用数据目录的 `mcp.json`。
- 桥提供 `POST /mcp`（JSON-RPC：`initialize`、`tools/list`、`tools/call`、`ping`）；校验 `Authorization: Bearer <token>`，并拒绝任何带 `Origin` 头的浏览器跨源请求。
- `clipscribe-mcp` 是一个 stdio 代理：把 MCP 客户端通过 stdin 发来的 JSON-RPC 转发到本地桥，再把结果写回 stdout。它不直接读工程文件。
- 每次外部会话调用 `edit.begin` / `edit.apply_ops` / `edit.review`，桌面端会广播 `clipscribe://mcp-session` 事件；前端自动拉取 `edit.review`，有变化就生成一张来源为 MCP 的变更单，等待你确认。

### 工具与白名单命令

MCP 侧只暴露两个工具：`clipscribe_capabilities`（列出当前可用命令与权限级别）和 `clipscribe_command`（按命令名调用下方白名单中的命令）。这样外部客户端的工具列表不会随命令增减而频繁变化，真正的权限边界由白名单控制：

```text
app.capabilities  project.view  project.summary  captions.export  history.status
edit.begin  edit.apply_ops  edit.review  edit.discard
media.inspect  media.filmstrip  render.capture  render.check
highlights.suggest  ai.skills
```

白名单共 15 条，只包含 `Read`（只读）与 `Draft`（只起草）命令；`edit.discard` 的元数据是 Commit，但它只丢弃外部 Agent 自己的草稿会话，不改工程。MCP 2.0 的工具描述带只读/破坏性标注，并提示先 `project.view`、再起草、最后用 `render.check` / `media.filmstrip` / `render.capture` 做只读审片。

不开放：`edit.apply`、`preview.prepare`、`history.undo/redo`、`export.*`、`project.open/save/save_as/close`、`settings.update`、`asr.*`、`task.cancel` 等。

### 接入步骤

1. 运行 ClipScribe 桌面端，打开一个工程。
2. 在「设置 → 外部 Agent（MCP）」确认状态为「运行中」，点「复制 JSON 配置」。
3. 把配置合并进 MCP 客户端的配置文件（例如 Claude Desktop 的 `claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "clipscribe": {
      "command": "C:/path/to/clipscribe-mcp.exe",
      "args": ["--url", "http://127.0.0.1:47821/mcp", "--token", "<本次启动的令牌>"]
    }
  }
}
```

> 开发时可直接用 `cargo run -p clipscribe-mcp -- --url ... --token ...` 或先 `cargo build --release -p clipscribe-mcp`。把 `clipscribe-mcp.exe` 放在 `ClipScribe.exe` 同目录时，桌面端会自动把配置里的 `command` 写成它的绝对路径；不在同目录时配置里写 `clipscribe-mcp`，需要保证它在 `PATH` 中。

4. 重启 MCP 客户端。让 Agent 先调用 `project.view` 了解工程，再 `edit.begin` → `edit.apply_ops` → `edit.review`。
5. 回到 ClipScribe，在「变更单」面板审阅并「应用到工程」或「拒绝」。

令牌、端口在每次应用启动后都会变化，**不要提交 `mcp.json` 或把令牌贴到公开渠道**。桥不监听公网地址，也不提供跨域访问。

### 常见问题

| 现象 | 排查 |
|---|---|
| 设置页显示「本地 MCP 桥未能启动」 | 端口绑定失败或本机安全软件拦截；重启应用后重试，或查看应用日志输出 |
| MCP 客户端报 `command not found` | 把 `clipscribe-mcp.exe` 放到 `ClipScribe.exe` 同目录并重新复制配置，或把它加入 `PATH` |
| 客户端返回 401/403 | 令牌或 `mcp.json` 过期：应用重启过，请重新复制配置 |
| 客户端能读工程但应用后没变化 | 这是预期行为：外部 Agent 只能起草，必须在「变更单」里点应用 |
| AI 聊天提示未配置 | 到「设置 → 内置 AI（BYOK）」填 Base URL、模型与 API Key 并保存 |

## 3. `clipscribe` 无界面 CLI

`clipscribe-cli.exe`（发布包内与 `ClipScribe.exe` 同目录，避免与桌面端同名冲突）复用 `AppService` 统一命令网关，调用来源标记为 `Origin::Cli`。所有子命令输出统一 JSON 信封 `{ "ok": true, "data": ... }` 或 `{ "ok": false, "error": ... }`，成功退出码 0、失败 1。

```powershell
clipscribe --help
clipscribe [--data-dir DIR] [--ffmpeg PATH] [--compact] capabilities
clipscribe skills
clipscribe --data-dir .\cli-data --ffmpeg .\ffmpeg.exe sample [--regenerate]
clipscribe --project-file .\demo.clipscribe plan [--tick N] [--chunk 4]
clipscribe --project-file .\demo.clipscribe preview --tick 0
clipscribe --project-file .\demo.clipscribe check [--media .\out.mp4]
clipscribe --project-file .\demo.clipscribe capture [--tick N] [--ticks a,b]
clipscribe --project-file .\demo.clipscribe filmstrip [--count 6] [--source src_...]
clipscribe --project-file .\demo.clipscribe export --out .\out.mp4 [--format mp4]
clipscribe call <command> '{"projectId":"prj_..."}'
```

- `--project-file` 先执行 `project.open`，后续子命令自动带入 `projectId`；`sample` 会在无窗口环境生成/复用示例工程，并跑 `preview.plan` + `render.check` 返回结果。
- `--data-dir` 默认 `CLIPSCRIBE_DATA_DIR` 或系统临时目录 `clipscribe-cli`；`--ffmpeg` 默认 `CLIPSCRIBE_FFMPEG_PATH` 或仓库/程序 `resources/ffmpeg/`。
- 与外部 MCP 不同，本地 CLI 拥有完整网关命令权限（可调用 `project.open`、`export.render` 等），请只运行可信脚本；它不经过 MCP 白名单。

## 4. 安全模型小结

- **人工在环**：任何 AI 改动都先成为 `PendingEdit`，带摘要、时长变化与警告；不点应用不落地。
- **过期保护**：变更单记录基于的工程 revision；期间你手动编辑过，旧变更单会被标为过期并拒绝应用。
- **最小暴露**：MCP 仅回环、随机端口、随机令牌；白名单只读+草稿，4.0 新增的审片命令全部只读，禁止 `preview.prepare`、应用、导出与任意写入路径。
- **审片不变量**：AI 只读取 `RenderReport` 与抽帧结果；审片建议转为变更单后仍需用户点「应用」，不会自动改工程或自动导出。
- **密钥隔离**：API Key 存系统凭据库；设置视图只给 `hasApiKey`；日志不打印密钥。
- **可回退**：应用一次变更单 = 一条撤销历史，`Ctrl+Z` 可完整恢复。