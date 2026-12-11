# ClipScribe 2.0.0 · Windows x64

## 首次使用

1. 将整个 ZIP 解压到可以写入的目录，双击 `Open-ClipScribe.cmd`。不要在压缩软件里直接运行。需要 Windows 上的 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 从 [FFmpeg 官方下载页](https://ffmpeg.org/download.html#build-windows) 选择 Windows 构建（建议含 libx264、libmp3lame 和 libass），将解压得到的 `ffmpeg.exe` 放到本目录的 `resources/ffmpeg/`，或将它所在目录加入 PATH。重开 ClipScribe。压缩包不分发 FFmpeg。
3. 需要语音转文字时，从 [Whisper GGML 官方模型目录](https://huggingface.co/ggerganov/whisper.cpp/tree/main) 获取多语言 `ggml-base.bin` 或 `ggml-small.bin`。在应用里选择模型文件。包内有 Whisper 运行程序，没有模型权重。

打开音视频后，在「导出」选 TXT 或 SRT，再点「语音转文字」；完成后可保存。也可以先导入 SRT，跳过语音识别。音视频和文稿均在这台电脑上处理。项目文件引用原素材，移动旧项目时要保留原素材路径。便携数据写在本目录的 `profile`。

这是 Rust 版，不会替换你的 Electron 安装。2.0.0 不提供在线链接导入、云端 AI 或智能无损导出；需要这些功能可用 [0.6.0](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)。发布 ZIP 未签名；只通过项目官方发布页下载，并用同页提供的 SHA-256 核对。
