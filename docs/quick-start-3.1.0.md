# ClipScribe 3.1 便携包快速开始

> 这是 ClipScribe 3.1.0 的 Windows x64 便携预览包（未签名），新增高光切片到竖屏成片、多轨成片（B-roll / 画中画 / 音乐 / 转场 / 响度统一 / 降噪）、FFmpeg 与 Whisper 一键下载、内置示例短片、剪辑 Skills 与 30 条高光评测集。在线链接导入、无损/智能导出等旧版功能仍在路线图中（见 `ROADMAP.md`）。ZIP 未签名，Windows 可能提示风险；请用 Release 页的 `SHA256SUMS.txt` 核对 SHA-256。

1. **运行**：解压 ZIP，双击 `Open-ClipScribe.cmd`。需要 Windows 10/11 x64 与 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. **一键补齐依赖（推荐）**：在欢迎页「开剪前准备」点「一键下载 FFmpeg」；需要本地转写可再选模型规格（tiny / base / small）并点「一键下载模型」，国内网络可勾选镜像。也可以手动选择 `ffmpeg.exe`、把 `ffmpeg.exe` 放到 `resources\ffmpeg\ffmpeg.exe` 或加入系统 `PATH`；Whisper 模型可放到 `models\` 目录后重启。
3. **零素材体验**：欢迎页点「先看示例成片」，首次运行会用本地 FFmpeg 生成一段 18 秒示例短片（4 段转场 + 7 句中文字幕）并打开工程。
4. **高光切片**：打开有字幕或转写的工程，在文稿页点「高光切片」，选择候选与画幅（9:16 / 1:1 / 16:9 / 原画幅）、自动清理与短语字幕，生成一个独立的子工程；父工程保持不变。清理会删除首尾长静音、句中停顿、纯口癖句与重录句，并在结果横幅里显示计数。
5. **多轨成片**：在「剪辑台」工具栏点「加 B-roll」「画中画」「加音乐」；在「画面」检查器调整片段转场，在「声音」检查器开关人声降噪、响度统一（-14 LUFS）与音乐自动闪避，并调整音量、淡入淡出。
6. **AI 搭档与 Skills**：右侧「AI 搭档」聊天可选「口播精剪 / 访谈高光 / 教程切片 / 旅行 Vlog」Skill；内置 AI 需在「设置 → 内置 AI（BYOK）」填写 OpenAI 兼容接口。AI 只起草变更单，点「应用变更」才生效，`Ctrl+Z` 可撤销。
7. **外部 Agent（可选）**：设置 → 外部 Agent（MCP），复制 JSON 配置给 Claude Desktop / Cursor 等 MCP 客户端；`clipscribe-mcp.exe` 已放在 `ClipScribe.exe` 同目录。外部 Agent 的修改同样需要在变更单里确认。
8. **导出**：右上角「导出」生成 MP4/M4A/MP3/WAV，或同时导出 SRT / Markdown / 纯文本 / AI Markdown 文稿。

**已知限制**：Windows 包未签名；`media.inspect` 暂不包含人脸区域检测（当前 FFmpeg 构建不含 `facedetect`）；Whisper 模型下载未做 SHA-256 校验，依赖来源域名 HTTPS 传输。本地剪辑与转写不上传素材；内置 AI 仅发送结构化工程视图、文稿文本与你输入的文字到你自己配置的模型接口。源码与许可证见应用目录的 `LICENSE`、`README.md` 与 `third-party-rust-release.md`。问题反馈：<https://github.com/Qiuizi/ClipScribe/issues>。