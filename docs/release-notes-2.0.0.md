## ClipScribe 2.0.0

Windows x64 · Rust/Tauri 便携版。把本地音视频剪成要的片段，也能从同一个窗口转写、校对和导出文稿。

- 「导出 → 文稿」可直接启动本地语音转文字，显示进度，可取消再试。
- 字幕跟随播放、查找替换、拆句合句、检查重叠；重新转写不会自动覆盖校对过的字幕。
- 支持 TXT、SRT、Markdown，和 MP4、MP3、M4A、WAV 导出。字幕可导入；剪辑项目和草稿保存在本地。

安装方式：解压，打开 `Open-ClipScribe.cmd`，按包内快速开始配置 WebView2、FFmpeg 和 Whisper 模型。FFmpeg 和模型不随包提供。ZIP 未签名，请核对同页的 `SHA256SUMS.txt`。

这是以本地编辑和转写为主的新桌面版，不是旧版全部功能的等价替换。在线导入、云端 AI、智能无损导出仍需 [0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)。本次没有宣称识别速度提升。
