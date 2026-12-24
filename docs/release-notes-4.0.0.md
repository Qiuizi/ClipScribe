# ClipScribe 4.0.0 更新说明

发布日期：代码版本 4.0.0（Windows x64，未签名）。4.0 的主题是**预览即成片、AI 审片自检、Skills / CLI 可扩展**：在 3.1 的多轨成片引擎、高光切片与内置 Agent 之上，把「改完才能看到成片效果」「导出后才发现黑场/静音/字幕溢出」「只有 4 个写死的 Skill」这三件事一次补齐。

## 新增

### 1. 预览即成片：分片代理预览

- 新命令：`preview.plan`（只读计算当前时间片的预览计划）、`preview.prepare`（准备低清合成代理）。
- 引擎新增 `clipscribe-engine/src/preview.rs`：按 4 秒分片（2–8 秒可调）复用多轨 `filter_complex` 渲染低清 MP4 代理；缓存键包含工程 revision、素材、画幅/转场/音频设置、字幕与活跃层，缓存落在数据目录 `preview-cache/<工程>/rev..-key.mp4`，自动清理旧 revision；失败返回结构化降级原因，不阻断编辑。
- 桌面端 `PreviewPane` 播放合成代理并按时间线映射播放头与音量；编辑提交、撤销/重做后自动刷新；代理加载失败回退旧单源预览。
- 浏览器演示后端按与 Rust 同构的 `PreviewPlan` 叠加 B-roll 全屏层、画中画浮窗、模糊背景与字幕，显示「多轨合成预览」徽标；`preview.plan` / `preview.prepare` 在浏览器演示中也可用。
- Tauri 仅放行 `preview-cache/`（及审片缓存）下的媒体文件，不扩大文件访问面。

### 2. Agent 审片自检与抽帧工具

- 新命令：`media.filmstrip`（均匀抽 1–12 帧拼成联系表）、`render.capture`（抓取工程时间线或成片指定时刻单帧）、`render.check`（审片自检）。
- 审片报告 `RenderReport`：
  - 静态检查：空时间线、空轨道、字幕按画幅加权字宽超限（竖屏 12 / 方屏 16 / 其余 24）或时长过短。
  - 成片检查（真实 FFmpeg）：缺失文件、时长偏差 > 0.35s、黑场 ≥ 0.5s、长静音 ≥ 1.5s、音频削波（0 dB / true peak）、整体响度偏离 -14 LUFS 超过 3 LU。
  - 报告包含问题级别、类型、中文说明、修改建议与起止时间码，以及可直接展示的联系表/抓帧路径。
- 右侧预览/画面面板新增「审片自检」卡片：一键运行，问题列表按类型标注；音频削波或响度偏差可一键「转为变更单」（开启响度统一），应用后再审片可看到对应问题消失；字幕溢出保留给用户手动精简。
- 内置 AI 工具扩展到 **13 个**（新增 `filmstrip_media`、`review_render`）；MCP 白名单扩展到 **15 条**（新增 3 个只读审片命令）。

### 3. Skills 2.0：8 个内置技能 + 自定义 `SKILL.md`

- 内置 Skills 从 4 个扩展到 **8 个**：口播精剪、访谈高光、教程切片、旅行 Vlog、播客切片、产品测评、课程笔记、活动快剪。
- 自定义技能目录：`<数据目录>/skills/*.SKILL.md`（或 `.md`），front matter 填 `id / name / icon / description`，正文即提示词；同 id 覆盖内置技能，解析失败的文件自动忽略。`ai.skills` 返回内置 + 自定义技能、数量与目录说明。
- 内置 AI 桌面端读取同一技能库，自定义技能也能用于 `ai_chat`。
- 新增固定技能评测：每条内置技能检查 id 合法性、提示词长度、是否引用至少 2 个只读/起草工具、是否包含禁止的直接提交/导出指令，以及固定关键词集，随 `cargo test` 每次运行。

### 4. `clipscribe` 无界面 CLI 与 MCP 2.0

- 新增 `clipscribe` CLI（与 `clipscribe-app` 同源，复用 `AppService` 统一命令网关与 `Origin::Cli`），随发布包提供 `clipscribe-cli.exe`（源码构建产物名为 `clipscribe.exe`）：
  - 子命令：`capabilities`、`skills`、`diagnostics`、`sample`、`plan`、`preview`、`check`、`capture`、`filmstrip`、`export`、`call <command> [json]`。
  - 全局选项：`--data-dir`、`--ffmpeg`、`--project-file`、`--compact`；统一输出 `{ ok, data | error }` JSON 信封与稳定退出码。
  - `sample` 可在无窗口环境生成/复用示例工程并执行 `preview.plan` + `render.check`；`--project-file` 可对任意工程执行预览代理、审片、抓帧、联系表与同步导出。集成测试覆盖 headless 示例工程链路。
- 外部 MCP 升级为 MCP 2.0：保留「只读 + 草稿」最小白名单（15 条；只允许 Read / Draft，`edit.discard` 仅丢弃外部 Agent 自己的草稿会话），新增 `render.check` / `media.filmstrip` / `render.capture` 只读审片能力；工具描述加入只读/破坏性标注与 4.0 流程指引；仍禁止 `edit.apply`、`export.submit`、`preview.prepare` 与任意写入路径。

## 命令与契约

- 网关命令总数：40 → **45**。
- 内置 AI 工具：11 → **13**；外部 MCP 白名单：12 → **15**。
- 新增 TS 绑定：`PreviewLayer`、`PreviewLayerKind`、`PreviewMode`、`PreviewPlan`、`PreviewPrepareResult`、`CheckIssue`、`CheckKind`、`CheckSeverity`、`RenderReport`。
- 版本号：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 统一为 **4.0.0**。

## 验收记录

- `cargo check --workspace --all-targets --locked` 通过（含 Tauri 适配层）。
- `cargo test --workspace --locked`：**222 项通过，0 失败，1 项忽略**（真实模型 ASR 手动测试）；覆盖预览分片缓存/复用、审片规则与真实 FFmpeg 问题素材、Skills 固定评测、CLI 冒烟与示例工程 headless 链路、MCP 白名单与本地桥。
- `npm run typecheck`、`npm run build:renderer`、`npm run verify:bindings` 通过；`npm test` 130 通过 / 1 跳过 / 0 失败。
- 浏览器验收全部通过：
  - `node scripts/verify-v4-preview.cjs`（多轨合成预览、画中画、撤销/重做刷新、900px 无溢出）
  - `node scripts/verify-v4-agent-check.cjs`（审片报告、转变更单、应用后复审）
  - `node scripts/verify-v3-setup.cjs`、`node scripts/verify-v3-31.cjs`（3.1 回归，8 个 Skills）
- 截图归档：`docs/design/screenshots/v4-ui/`（01–06）。

## 升级与兼容

- 旧工程与 3.x 工程直接打开，无 schema 破坏性变更；预览缓存与审片缓存只是派生数据，不写入工程文件。
- 3.1 的文稿剪辑室、剪辑台、高光切片、多轨成片、一键下载、示例短片、内置 BYOK AI、MCP 桥与旧版 v1 迁移全部保留。
- 浏览器演示后端会模拟预览合成与审片；真实代理渲染、抽帧与成片检查以桌面端 / CLI + Rust 引擎为准。

## 已知限制

- 预览代理是低清（默认 1280 宽上限内）分片渲染，首个分片首次生成需要 1 秒左右，之后命中缓存；桌面端若未配置 FFmpeg 会回退单源预览。
- 内置 AI 仍只起草变更单，不会自动应用或导出；审片报告目前仅对音频削波/响度偏差提供一键变更单，字幕溢出给出建议由用户手动处理。
- 自定义 `SKILL.md` 只解析 front matter 与正文，不执行脚本或外部工具；支持 id / name / icon / description 四个字段。
- `clipscribe` CLI 为本地命令行工具，拥有完整网关命令调用权限（`Origin::Cli`），请只运行可信脚本；发布包仍只包含 Windows x64 未签名二进制。
- 旧版在线链接导入、无损/智能导出与多素材性能基线仍在路线图中。