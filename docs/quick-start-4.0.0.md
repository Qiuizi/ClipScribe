# ClipScribe 4.0 便携包快速开始

> 这是 ClipScribe 4.0.0 的 Windows x64 便携预览包（未签名），新增**预览即成片（分片合成代理）、Agent 审片自检（render.check / filmstrip / capture）、Skills 2.0（8 个内置技能 + 自定义 SKILL.md）、`clipscribe` 无界面 CLI 与 MCP 2.0**。3.1 的文稿剪辑室、多轨成片、高光切片、一键下载与内置 AI 全部保留。ZIP 未签名，Windows 可能提示风险；请用 Release 页的 `SHA256SUMS.txt` 核对 SHA-256。

1. **运行**：解压 ZIP，双击 `Open-ClipScribe.cmd`。需要 Windows 10/11 x64 与 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. **补齐依赖**：在欢迎页「开剪前准备」点「一键下载 FFmpeg」或手动选择 `ffmpeg.exe`；需要本地转写可再下载 Whisper 模型。也可以点「先看示例成片」零素材体验。
3. **预览即成片**：在剪辑台加 B-roll / 画中画 / 音乐或修改字幕后，节目监视器会播放 Rust 引擎合成的低清预览代理（右上角显示「多轨合成预览」）；撤销/重做后自动刷新，代理失败时自动回退单源预览。
4. **Agent 审片自检**：右侧「预览」面板下方点「审片自检」→「运行审片自检」。报告会列出空轨道、字幕溢出、黑场、长静音、音频削波与响度偏差；音频问题可点「转为变更单」，在「变更单」里点「应用到工程」后再审片确认。导出后再审片会自动附带成片文件。
5. **AI 搭档与 Skills 2.0**：右侧「AI 搭档」可选 8 个内置 Skills（口播精剪 / 访谈高光 / 教程切片 / 旅行 Vlog / 播客切片 / 产品测评 / 课程笔记 / 活动快剪）。想定制自己的工作流：在数据目录 `skills/` 下新建 `my.SKILL.md`：
   ```markdown
   ---
   id: my-workflow
   name: 我的工作流
   icon: ✨
   description: 一句话说明
   ---
   先用 project.summary 读工程，再用 edit.begin 与 edit.apply_ops 起草修改，最后用 edit.review 核对。
   ```
   保存后重新打开 AI 面板即可看到；同 id 会覆盖内置技能。
6. **命令行 `clipscribe-cli.exe`**：与 `ClipScribe.exe` 同目录，适合脚本 / CI / 外部 Agent：
   ```powershell
   .\clipscribe-cli.exe --help
   .\clipscribe-cli.exe capabilities
   .\clipscribe-cli.exe skills
   .\clipscribe-cli.exe --data-dir .\cli-data --ffmpeg .\ffmpeg.exe sample
   .\clipscribe-cli.exe --project-file .\demo.clipscribe check --media .\out.mp4
   .\clipscribe-cli.exe --project-file .\demo.clipscribe preview --tick 0
   ```
   所有子命令输出统一 JSON 信封 `{ "ok": true, "data": ... }` / `{ "ok": false, "error": ... }`，成功退出码 0、失败 1。
7. **外部 Agent（MCP 2.0）**：设置 → 外部 Agent（MCP），复制 JSON 配置给 Claude Desktop / Cursor 等 MCP 客户端。外部 Agent 可读取工程、起草编辑、运行只读审片（`render.check` / `media.filmstrip` / `render.capture`），但仍不能在外部直接应用、导出或改设置；变更单由你在界面里确认。
8. **导出**：右上角「导出」生成 MP4/M4A/MP3/WAV，或导出 SRT / Markdown / 纯文本 / AI Markdown 文稿；导出后再运行审片可检查成片黑场、静音、削波与响度。

**已知限制**：Windows 包未签名；预览代理为低清分片渲染；自定义 `SKILL.md` 只解析 front matter 与正文、不执行脚本；`clipscribe` CLI 拥有本机完整网关权限，请只运行可信脚本；Whisper 模型下载未做 SHA-256 校验，依赖来源域名 HTTPS 传输。本地剪辑与转写不上传素材；内置 AI 仅发送结构化工程视图、文稿文本与你输入的文字到你自己配置的模型接口。源码与许可证见应用目录的 `LICENSE`、`README.md` 与 `third-party-rust-release.md`。问题反馈：<https://github.com/Qiuizi/ClipScribe/issues>。