# ClipScribe 3.0 便携包快速开始

> 这是 ClipScribe 3.0.0 的 Windows x64 便携预览包（未签名），包含文稿剪辑、剪辑台、AI 变更单与 MCP。在线链接导入、无损/智能导出等旧版功能尚未迁移（见 `ROADMAP.md`）。ZIP 未签名，Windows 可能提示风险；请用 Release 页的 `SHA256SUMS.txt` 核对 SHA-256。

1. **运行**：解压 ZIP，双击 `Open-ClipScribe.cmd`。需要 Windows 10/11 x64 与 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. **FFmpeg**：把 `ffmpeg.exe` 放到 `resources\ffmpeg\ffmpeg.exe`，或加入系统 `PATH`。探测、转写音频提取与成片导出都依赖它（不随包分发）。
3. **语音模型**：从 [whisper.cpp 模型仓库](https://huggingface.co/ggerganov/whisper.cpp/tree/main)下载 GGML 模型（中文选不带 `.en` 的，如 `ggml-base.bin`），在应用「设置 → 转写与输出」中选择，或放到 `models\` 目录后重启。
4. **开始剪辑**：
   - 首页「导入视频 / 打开工程 / 新建空工程」。旧版 `.clipscribe` 工程会迁移为 v2，首次保存留下 `.v1.bak`。
   - 「文稿」里直接改字、剪掉一句或点「剪口播」；「剪辑台」里多轨切分、删除、移动、调声音与画幅。
   - 右侧「AI 搭档」聊天，AI 只会起草变更单；在「变更单」或句子内联批注里点「应用变更」才生效，`Ctrl+Z` 可撤销。
5. **内置 AI（可选）**：设置 → 内置 AI（BYOK），填 OpenAI 兼容 Base URL、模型名与 API Key。密钥保存在系统凭据库。
6. **外部 Agent（可选）**：设置 → 外部 Agent（MCP），复制 JSON 配置给 Claude Desktop / Cursor 等 MCP 客户端；`clipscribe-mcp.exe` 已随本包放在 `ClipScribe.exe` 同目录。外部 Agent 的修改同样需要你在变更单里确认。
7. **导出**：右上角「导出」生成 MP4/M4A/MP3/WAV，或同时导出 SRT / Markdown / 纯文本 / AI Markdown 文稿。

本地剪辑与转写不上传素材；内置 AI 仅发送结构化工程视图与你输入的文字到你自己配置的模型接口。源码与许可证见应用目录的 `LICENSE`、`README.md` 与 `third-party-rust-release.md`。问题反馈：<https://github.com/Qiuizi/ClipScribe/issues>。