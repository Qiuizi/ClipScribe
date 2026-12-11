# ClipScribe 2.0.0 · 第三方组件

ClipScribe 自有代码使用 MIT，全文在 `LICENSE`。本 ZIP 不含 Electron、Chromium、yt-dlp、FFmpeg、Python 或模型权重。

- Windows 使用系统安装的 Microsoft Edge WebView2。应用不随包分发该运行时。
- 随包的 `resources/asr/` 含已有 whisper.cpp/ggml 运行程序。上游 [whisper.cpp](https://github.com/ggml-org/whisper.cpp)；MIT 全文、版权声明见 `licenses/whisper.cpp-MIT.txt`。另外安装的模型资产有各自的条款，请以模型来源为准。
- React、React DOM、Zustand、Lucide、Tailwind 与 Rust 依赖的声明随包置于 `licenses/`。
- 应用通过独立子进程调用用户提供的 FFmpeg；只在用户指定位置/PATH 找到后运行。它不随此 ZIP 或此版源代码树分发。请从 [FFmpeg 官方下载页](https://ffmpeg.org/download.html#build-windows) 选择构建并阅读其声明。历史 Electron 版使用另一个第三方声明文件。
