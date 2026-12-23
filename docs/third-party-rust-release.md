# ClipScribe 3.0.0 · 第三方组件

ClipScribe 自有代码使用 MIT，全文在 `LICENSE`。本仓库/发布包不包含 Electron、Chromium、yt-dlp、FFmpeg、Python 或模型权重。

- Windows 使用系统安装的 Microsoft Edge WebView2。应用不随包分发该运行时。
- 随包的 `resources/asr/` 含已有 whisper.cpp/ggml 运行程序。上游 [whisper.cpp](https://github.com/ggml-org/whisper.cpp)；MIT 全文、版权声明见 `licenses/whisper.cpp-MIT.txt`。另外安装的模型资产有各自的条款，请以模型来源为准。
- 前端运行时依赖：React、React DOM、Zustand、Lucide（`lucide-react`）。旧版界面/工具链还使用 Tailwind CSS；其声明随包置于 `licenses/`。
- 3.0 新增 Rust 依赖：
  - `ts-rs` 12（MIT）：只在构建/测试期把 Rust 契约类型导出为 TypeScript 文件到 `src/shared/generated/`，不进入运行时（`clipscribe-domain` / `commands` / `app` / `engine` 的依赖）。
  - `ureq` 2（MIT / Apache-2.0）：内置 AI 的 OpenAI 兼容 HTTPS 客户端，以及 MCP 测试/代理的本地 HTTP 客户端。
  - `tiny_http` 0.12（MIT / Apache-2.0）：`clipscribe-mcp` 的回环 HTTP 桥。
  - `windows-sys` 0.61（MIT / Apache-2.0）：`clipscribe-storage` 在 Windows 上调用 Credential Manager 保存 AI API Key。
  - 其余 Rust crate 的完整版本、许可证、作者与仓库地址列表由打包脚本从 `cargo metadata` 生成到 `licenses/Rust-dependencies.txt`，许可证原文随包附上。
- 应用通过独立子进程调用用户提供的 FFmpeg；只在用户指定位置/PATH 找到后运行。它不随此 ZIP 或此版源代码树分发。请从 [FFmpeg 官方下载页](https://ffmpeg.org/download.html#build-windows) 选择构建并阅读其声明。历史 Electron 版使用另一个第三方声明文件。