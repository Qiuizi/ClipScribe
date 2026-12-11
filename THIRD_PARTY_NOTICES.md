# 第三方组件声明

> 本页对应历史 Electron 版。ClipScribe 2.0 Rust 版请见 [2.0 发布包组件声明](docs/third-party-rust-release.md)。

ClipScribe 本身以 MIT 协议发布（见 `LICENSE`）。安装包里还带有下列第三方程序和库，它们各自遵循自己的许可证。

安装后，这些文件位于安装目录的 `resources\licenses\` 下：

- `THIRD_PARTY_NOTICES.md`：本文件
- `LICENSE-ClipScribe-MIT.txt`：ClipScribe 的 MIT 许可证
- `GPL-3.0.txt`：GNU GPL v3 全文（适用于随包的 FFmpeg）
- `whisper.cpp-MIT.txt`：whisper.cpp / ggml 的 MIT 许可证
- `yt-dlp-Unlicense.txt`：yt-dlp 的 Unlicense
- `yt-dlp-THIRD_PARTY_LICENSES.txt`：yt-dlp.exe 内打包的 Python 及各依赖的许可证全文（来自 yt-dlp 官方发布）

## FFmpeg（GPL v3）

| | |
| --- | --- |
| 随包文件 | `resources\ffmpeg\ffmpeg.exe`（安装后在 `resources\app.asar.unpacked\resources\ffmpeg\ffmpeg.exe`） |
| 版本 | `ffmpeg version 6.0-essentials_build-www.gyan.dev`，gcc 12.2.0（MSYS2）编译 |
| 构建来源 | gyan.dev 的 Windows 预编译版，未经 ClipScribe 修改。下载页：<https://github.com/GyanD/codexffmpeg/releases/tag/6.0>（`ffmpeg-6.0-essentials_build.zip`） |
| 许可证 | 该构建带有 `--enable-gpl --enable-version3`，并链接了 libx264、libx265 等 GPL 组件，因此整体按 **GNU GPL v3** 分发。全文见 `GPL-3.0.txt` |
| 源代码 | FFmpeg 6.0 源码：<https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz>。构建脚本与说明：<https://github.com/GyanD/codexffmpeg>。FFmpeg 项目主页：<https://ffmpeg.org/> |

`ffmpeg -version` 输出的完整配置（节选）：

```
configuration: --enable-gpl --enable-version3 --enable-static --disable-w32threads --disable-autodetect
  --enable-libx264 --enable-libx265 --enable-libxvid --enable-libaom --enable-libvpx --enable-libwebp
  --enable-libmp3lame --enable-libopus --enable-libvorbis --enable-libass --enable-libfreetype ...
```

**使用方式。** ClipScribe 不把 FFmpeg 的代码或库链接进自己的程序，只是在需要探测媒体信息、导出视频和音频、无损快速导出（`-c copy`，不重新编码）、智能模式（只用随包的 libx264 / libx265 / 音频编码器重新编码头尾两小段，中间仍是 `-c copy`，再用 MPEG-TS 和 concat 拼接）、生成预览代理、转写前提取音频时，以独立的子进程方式运行 `ffmpeg.exe`，通过命令行参数和输出流通信。你可以用自己的 FFmpeg 替换随包的那个文件。

ClipScribe 的 MIT 许可证只覆盖 ClipScribe 自己的代码，不改变 FFmpeg 的 GPL v3 条款。如果你再分发带有 `ffmpeg.exe` 的安装包，需要同样遵守 GPL v3，包括提供上面的源码获取方式。

## whisper.cpp / ggml（MIT）

| | |
| --- | --- |
| 随包文件 | `resources\asr\whisper-cli.exe`、`whisper.dll`、`ggml.dll`、`ggml-base.dll`、`ggml-cpu.dll` |
| 来源 | whisper.cpp 的 Windows 预编译程序，未经 ClipScribe 修改，具体发布版本号没有写进二进制，仓库里也没有记录。项目地址：<https://github.com/ggml-org/whisper.cpp> |
| 许可证 | MIT，Copyright (c) 2023-2026 The ggml authors。全文见 `whisper.cpp-MIT.txt` |

识别模型（例如 `ggml-base.bin`、`ggml-small.bin`）**不在安装包里**，需要用户在应用内下载。模型文件有各自的来源和许可条款，请参阅模型发布页。

## yt-dlp（Unlicense）

| | |
| --- | --- |
| 随包文件 | `resources\yt-dlp\yt-dlp.exe`（安装后在 `resources\yt-dlp\yt-dlp.exe`） |
| 版本 | 2026.11.23（`yt-dlp.exe --version`） |
| 构建来源 | yt-dlp 官方发布的 Windows x64 单文件程序，未经 ClipScribe 修改：<https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.23>。SHA256 `622ED48023CAC1DAA52A3BF3A6AC38F03514DE214B5F0FA069389FD0F6D17E5C` |
| 许可证 | yt-dlp 本身是 **Unlicense**（公有领域），全文见 `yt-dlp-Unlicense.txt` |
| 内含组件 | 该单文件程序由 PyInstaller 打包，内含 Python 解释器（PSF-2.0）及 OpenSSL、curl_cffi、certifi（MPL-2.0）、requests、urllib3、websockets、mutagen（GPL-2.0-or-later）、yt-dlp-ejs 等依赖，各自的许可证全文见 `yt-dlp-THIRD_PARTY_LICENSES.txt`（取自同一版本的 `yt-dlp_win.zip`）。按该文件说明，这些组件的源码可从各项目获得，也可邮件 maintainers@yt-dlp.org 索取 |
| 源代码 | <https://github.com/yt-dlp/yt-dlp/archive/refs/tags/2026.11.23.tar.gz> |

**使用方式。** 粘贴链接导入时，ClipScribe 以独立子进程运行 `yt-dlp.exe` 下载视频，并通过 `--ffmpeg-location` 让它调用随包的 `ffmpeg.exe` 合并音视频；YouTube 的签名脚本由 yt-dlp 交给 ClipScribe 自带的 Electron（以 Node 模式运行）执行。ClipScribe 不链接 yt-dlp 的代码，你可以用新版 `yt-dlp.exe` 替换这个文件。

下载的内容受各网站的服务条款和版权约束，请只下载你有权使用的视频。

## Electron 与 Chromium

桌面外壳基于 Electron（MIT，<https://www.electronjs.org/>），其中的 Chromium 及其依赖遵循各自的许可证。安装目录下的 `LICENSE.electron.txt` 和 `LICENSES.chromium.html` 是 Electron 官方随包的许可证清单。

## 界面依赖（打包进应用）

| 库 | 许可证 |
| --- | --- |
| React、React DOM | MIT |
| zustand | MIT |
| lucide-react | ISC |
| Tailwind CSS | MIT |

构建工具（Vite、TypeScript、electron-builder 等）只在开发时使用，不随安装包分发。

## 其他

`resources\python\worker.py` 是 ClipScribe 自己的代码（MIT），安装包不包含 Python 运行环境或 Faster-Whisper。

如果发现这里漏了某个随包组件或写错了许可证，请到 <https://github.com/Qiuizi/ClipScribe/issues> 反馈。
