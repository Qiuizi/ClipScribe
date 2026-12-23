# 安全策略

## 报告漏洞

请不要在公开 Issue 中披露未修复的漏洞。请通过本仓库 GitHub 页面 **Security → Report a vulnerability** 私下提交，并尽量包含：

- 受影响的版本/提交与操作系统
- 复现步骤或 PoC
- 影响评估（例如任意文件读写、MCP 越权、密钥泄露）
- 你希望公开披露的时间

我们会尽快确认并在修复后致谢。

## 支持范围

| 版本 | 状态 |
|---|---|
| 3.0.0（Windows x64 便携预览包） | 接受安全报告与修复 |
| 2.0.0 便携版 | 仅严重问题 |
| 0.6.0 Electron 旧版 | 不再维护 |

## 本地数据与隐私

ClipScribe 是本地应用，没有账号系统与遥测：

- 工程文件、设置、最近工程、autosave 只写入用户选择的位置与应用数据目录。
- 素材不会上传到 ClipScribe 服务器。内置 AI 只把结构化工程视图、字幕/文稿文本与你输入的消息发给你配置的模型接口（BYOK）；**不发送视频/音频文件本身**。
- FFmpeg 与 whisper.cpp 以本机子进程方式运行；模型与 FFmpeg 由用户自行提供，其许可与安全更新由上游负责。

## 密钥与令牌

- **AI API Key**：通过 Windows Credential Manager 保存（目标名见 `crates/clipscribe-storage`），不写入 `settings.json`、工程文件或日志。界面与 `settings.get` 只返回 `hasApiKey`。
- **MCP 访问令牌**：每次启动随机生成，只写入用户应用数据目录下的 `mcp.json`，用于本地桥 Bearer 鉴权；不写入工程或日志。请勿把 `mcp.json` 提交到公开仓库。
- 环境变量 `CLIPSCRIBE_RUST_PROFILE`、`CLIPSCRIBE_FFMPEG_PATH` 等只影响本机路径解析，不接受远程输入。

## MCP 本地桥威胁模型

- 只绑定 `127.0.0.1` 的随机端口，不对外网开放。
- 所有请求要求 `Authorization: Bearer <token>`；带任何 `Origin` 头的浏览器请求一律 `403`，防止网页通过跨源请求访问本地端口（DNS rebinding / CSRF）。
- 请求体上限 1 MiB，只支持 `POST /mcp` 与 `OPTIONS`。
- 命令白名单只有 12 条只读/草稿命令：`app.capabilities`、`project.view`、`project.summary`、`captions.export`、`history.status`、`edit.begin`、`edit.apply_ops`、`edit.review`、`edit.discard`、`media.inspect`、`highlights.suggest`、`ai.skills`。
- 外部 Agent **不能**直接应用变更（`edit.apply`）、撤销/重做、导出、保存、改设置、取消任务；其草稿需用户在「变更单」界面点击应用。
- 如果你的机器上有不受信任的本地进程，仍可能读取 `mcp.json` 冒充客户端——这是本机桌面应用的常见边界；不要把 ClipScribe 运行在高风险多用户终端上。

## 不受信任的输入

- 工程文件、字幕与媒体文件都可能来自外部。应用对路径、时长、字幕条数、请求大小、会话数量做上限校验；但请只打开你信任来源的媒体与工程。
- FFmpeg / whisper.cpp 解析媒体时的漏洞属于上游问题，请保持它们为较新版本。
- 通过 MCP 接入的第三方 Agent 输出属于不受信任输入：只能生成草稿操作，由 Rust 校验后才可能落地，且仍需要你确认。

## 不在范围内

- 需要先物理接触已解锁设备或已控制用户账号的攻击。
- 用户自行配置的第三方模型服务、MCP 客户端、FFmpeg/whisper 构建的漏洞。
- 社会工程学与对官方发布渠道的仿冒（但欢迎告知）。