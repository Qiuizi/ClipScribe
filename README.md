# ClipScribe 2.0

**在 Windows 上，把音视频剪成片段，把声音转成可编辑的文字。**

ClipScribe 是一款本地音视频编辑器。打开文件后，可以用时间轴剪辑，用离线语音识别生成字幕，再导出成片、音频或文稿。

[下载 Windows x64](https://github.com/Qiuizi/ClipScribe/releases/download/v2.0.0/ClipScribe-2.0.0-Windows-x64.zip) · [官网](https://clipscribe-khaki.vercel.app/) · [27 秒演示](https://github.com/Qiuizi/ClipScribe/releases/download/v2.0.0/ClipScribe-2.0.0-Trailer.mp4) · [版本说明与校验文件](https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0)

<img src="site/2.0.0-workbench.webp" alt="ClipScribe 2.0 转写工作台、时间轴及文稿导出，使用合成演示素材" width="960">

## 开始使用

1. **运行。** 解压下载的 ZIP，双击 `Open-ClipScribe.cmd`。需要 Windows x64 和 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。压缩包不包含 FFmpeg，首次使用前请按下方说明加入 `ffmpeg.exe`。
2. **转写并校对。** 打开音视频，在「字幕」里点「语音转写」，也可以直接在「导出」选择 TXT/SRT 并点「语音转文字」。首次请在字幕页选择本地 whisper.cpp GGML 模型（`.bin`，不随包分发）。已有字幕可以直接导入 SRT，不必下载模型。
3. **编辑与导出。** 在时间轴上定入点、出点，分割或调整片段顺序。字幕可跟随播放、逐句编辑；在导出面板选择 MP4、MP3/M4A/WAV，或者 TXT、SRT、Markdown 文稿。

### 首次使用

- **FFmpeg**：从 [FFmpeg 官方下载页](https://ffmpeg.org/download.html#build-windows)进入 Windows 构建，解压后将里面的 `ffmpeg.exe` 加入 Windows `PATH`，或放到 ClipScribe 解压目录的 `resources\ffmpeg\ffmpeg.exe`。探测、转写前的音频提取及视频/音频导出都用它。
- **语音模型**：从 [whisper.cpp 模型仓库](https://huggingface.co/ggerganov/whisper.cpp/tree/main)选择标准 GGML 模型，例如 `ggml-base.bin`。中文请选择名称不带 `.en` 的多语言模型。下载后从字幕页选择，后续可离线使用。
- **项目文件**：`.clipscribe` 保存选区、字幕与原片路径，不复制素材。移动项目时请保留原片，并另留一份备份。

### 2.0 的范围

2.0 采用 **Rust + Tauri**，以本地剪辑、离线转写和文稿导出为主。在线链接导入、云端 AI、时间轴缩略图和智能无损导出尚未迁移。如果依赖这些功能，可继续使用 [0.6.0 旧版](https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0)（[Windows 安装包](https://github.com/Qiuizi/ClipScribe/releases/download/v0.6.0/ClipScribe-Setup-0.6.0.exe)）。新版可与旧版并存，不需要卸载旧版。

本地剪辑和语音转写不上传素材。切片和播放能否直接支持某个文件取决于本地媒体编码；优先使用常见的 H.264/AAC MP4 或 PCM WAV。

## 开发

在 Windows x64 配好 Node.js、Rust MSVC 工具链、Microsoft C++ Build Tools、PowerShell 7 和 WebView2。已有环境的情况下，在仓库根目录执行：

```powershell
npm ci
npm run dist:rust
```

产物目录：`release\staged-<时间>\`。Rust 媒体核心在 `clip-core/`，桌面桥接在 `src-tauri/`，界面在 `src/renderer/`，官网源码在 `site/`。

```powershell
npm run typecheck
cargo test --locked --manifest-path clip-core/Cargo.toml
```

ClipScribe 源码使用 [MIT 许可证](LICENSE)。FFmpeg、whisper.cpp 与模型使用各自的许可证，见[第三方组件声明](docs/third-party-rust-release.md)。问题与建议请提到 [GitHub Issues](https://github.com/Qiuizi/ClipScribe/issues)。
