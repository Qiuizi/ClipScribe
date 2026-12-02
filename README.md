# ClipScribe

Windows 上的轻量剪辑工具。把视频或音频拖进窗口，在底部时间轴上选出一段，导出视频、音频或文字。语音转写在本机完成。

![新版界面：预览、时间轴选区和导出](site/screenshots/darkroom-hero.png)

## 下载

- 安装包：<https://github.com/Qiuizi/ClipScribe/releases/download/v0.2.0/ClipScribe-Setup-0.2.0.exe>
- Release 页：<https://github.com/Qiuizi/ClipScribe/releases/tag/v0.2.0>
- 仓库：<https://github.com/Qiuizi/ClipScribe>
- 宣传页：<https://clipscribe-qiuizis-projects.vercel.app>

安装包是 Windows x64 的 NSIS 安装程序，文件名为 `ClipScribe-Setup-0.2.0.exe`。安装时可以选择目录，并创建桌面快捷方式。安装包暂未做代码签名，Windows SmartScreen 可能提示「未知发布者」。宣传页源码在 `site/`。

## 怎么用

1. **导入。** 把文件拖进窗口，或点「打开」。
2. **选段。** 拖时间轴两端的手柄，或把播放头移到位置后按 `I` / `O`。滚轮缩放，也可以点「缩放到选区」。空格播放。选区以外仍然可以定位。
3. **导出。** 点「导出」，选择视频、音频或文字。成片会按当前入点、出点和速度生成。

![新版界面：第一次打开](site/screenshots/darkroom-import.png)

![新版界面：放大后的选区](site/screenshots/darkroom-select.png)

![新版界面：导出](site/screenshots/darkroom-export.png)

右侧可以改速度、音量、画幅，也可以导入 SRT 或做本地语音转写，再编辑每一句。字幕时间始终相对原片开头。单独导出文稿时保留原片时间；选择「跟随剪辑选区」或烧录进视频时，会按入点和速度换算。例如原片第 12–14 秒的一句，从第 10 秒起以 2 倍速导出，在成片里是第 1–2 秒。

## 格式

文件选择器按扩展名接收素材。能不能预览、转写和导出，还取决于文件里的编码；应用用 FFmpeg 探测。

| | 格式 |
| --- | --- |
| 导入视频 | MP4、MOV、M4V、WebM、MKV、AVI |
| 导入音频 | MP3、M4A、WAV、FLAC、OGG、Opus、AAC、WMA、AIFF |
| 导入字幕 | SRT |
| 导出视频 | MP4（H.264；素材有音轨时附 AAC，否则只有画面） |
| 导出音频 | MP3、M4A（AAC）、WAV（16 位 PCM）。使用当前选区、速度和导出音量 |
| 导出文字 | UTF-8 的 TXT、SRT、Markdown，以及带段级时间戳的 AI Markdown |

没有视频轨时不能导出 MP4，没有音轨时不能导出音频，没有稿件时不能导出文字，对话框会说明原因。音量设为 0 时仍然可以导出，结果是静音音轨。播放器上的试听静音不影响导出。

转写使用安装包里的 whisper.cpp。模型不在安装包和 Git 仓库里，首次使用需要在应用内下载。

## 许可证与第三方组件

ClipScribe 以 MIT 协议发布，见 [LICENSE](LICENSE)。安装包里随带的 FFmpeg（`resources/ffmpeg/ffmpeg.exe`，gyan.dev 6.0 essentials 构建）是 **GPL v3** 构建，以独立可执行文件的方式被调用；whisper.cpp / ggml 为 MIT。版本、来源、源码获取地址和许可证全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [licenses/](licenses/)，安装后在 `resources\licenses\`。

## 从源码构建

需要 Windows x64、Node.js 和 npm。仓库里的 `resources/ffmpeg/ffmpeg.exe` 和 `resources/asr/whisper-cli.exe` 是 Windows 程序，构建时不要删掉，也不要把模型大文件提交进来。

```powershell
npm ci
npm test
npm run dist
```

`npm run dist` 会先构建，再打出 `release/ClipScribe-Setup-0.2.0.exe`。开发时用 `npm run build` 然后 `npm start`。

`npm test` 覆盖文稿时间、素材切换、下载恢复，以及用 FFmpeg 回读 MP4 / MP3 / M4A / WAV。在非 Windows 环境里，如果带的 `ffmpeg.exe` 不能执行，测试会改用系统 `ffmpeg`。

图标源文件有三份：`build/icons/icon.svg`（64 及以上）、`build/icons/icon-24.svg`（24、32、48）、`build/icons/icon-small.svg`（16，单独画在 16 栅格上）。PNG 与 `build/icon.ico` 由 `node scripts/build-icons.mjs` 从这三份 SVG 栅格化得到，16 和 24 不从大图缩放。安装包、窗口和宣传页 favicon 用的是同一套。

## 宣传页

`site/` 是静态页面。在 Vercel 把项目的 Root Directory 设为 `site` 即可，目录里有 `site/vercel.json`。如果从仓库根目录部署，根上的 `vercel.json` 会把输出目录指到 `site`，并且不运行安装和构建。

## v0.2.0 核对过的范围

在 Windows 11 上用打包版（`release/win-unpacked` 和 NSIS 安装到临时目录）核对：

- `npm test` 29 项通过；`npm run verify:packaged` 与 `npm run verify:packaged-flow` 通过。
- 打开 30 秒 1280×720 H.264/AAC 的 MP4，拖两端手柄和按 `I` / `O` 设置选区；导出 MP4（H.264 + AAC）、WAV（PCM 16 位）、MP3，用 FFmpeg 回读时长和选区一致（10 秒选区导出约 10 秒）。
- M4A、TXT、SRT、Markdown、AI Markdown 在 `verify:packaged` 中导出并检查内容。
- 用 whisper.cpp 和 `ggml-small` 模型转写一段英文语音，改字后导出 SRT 与 TXT。
- 安装包静默安装、启动、卸载均正常，快捷方式和卸载项随之创建、清除。

已知限制 / 尚未核对：

- 安装包未签名。
- 转写模型需要首次在应用内下载；这一步的下载流程没有核对。
- 抖音链接导入、DeepSeek 相关的 AI 功能以及 Faster-Whisper 引擎只在代码里存在，没有在公网或真实账号下核对，不作为本版承诺的能力。
- 只实测了 MP4 和 WAV 的导入，其他扩展名按 FFmpeg 能否解码为准。
- 「拖入文件」只用 Chromium 拖放事件加真实文件路径模拟过，没有做真实鼠标从资源管理器拖放。
