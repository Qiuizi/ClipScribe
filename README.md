# ClipScribe

Windows 上的轻量剪辑工具。把视频或音频拖进窗口，在底部时间轴上选出一段，导出视频、音频或文字。语音转写在本机完成。

![主界面：预览、时间轴选区和导出](site/screenshots/hero.png)

## 下载

- 安装包：<https://github.com/Qiuizi/ClipScribe/releases/download/v1.0.0/ClipScribe-Setup-1.0.0.exe>
- Release 页：<https://github.com/Qiuizi/ClipScribe/releases/tag/v1.0.0>
- 仓库：<https://github.com/Qiuizi/ClipScribe>

安装包是 Windows x64 的 NSIS 安装程序，文件名为 `ClipScribe-Setup-1.0.0.exe`。安装时可以选择目录，并创建桌面快捷方式。宣传页在 `site/`。

## 怎么用

1. **导入。** 把文件拖进窗口，或点「打开」。抖音分享链接可以点标题栏「粘贴链接」，也可以在空状态的输入框里导入（需要网络；图文作品会提示无法下载）。
2. **选段。** 拖时间轴两端的手柄，或把播放头移到位置后按 `I` / `O`。滚轮缩放，也可以点「缩放到选区」。空格播放。选区以外仍然可以定位。
3. **导出。** 点「导出」，选择视频、音频或文字。成片会按当前入点、出点和速度生成。

![第一次打开](site/screenshots/import.png)

![放大后的选区](site/screenshots/select.png)

![导出 MP4](site/screenshots/export.png)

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

转写默认使用安装包里的 whisper.cpp。模型不在安装包和 Git 仓库里，首次在字幕页下载。设置里可以改用本机已有的 Faster-Whisper。调用 DeepSeek 时，只会发送你主动提交的文本。

## 从源码构建

需要 Windows x64、Node.js 和 npm。仓库里的 `resources/ffmpeg/ffmpeg.exe` 和 `resources/asr/whisper-cli.exe` 是 Windows 程序，构建时不要删掉，也不要把模型大文件提交进来。

```powershell
npm ci
npm test
npm run dist
```

`npm run dist` 会先构建，再打出 `release/ClipScribe-Setup-1.0.0.exe`。开发时用 `npm run build` 然后 `npm start`。

`npm test` 覆盖文稿时间、素材切换、下载恢复，以及用 FFmpeg 回读 MP4 / MP3 / M4A / WAV。在非 Windows 环境里，如果带的 `ffmpeg.exe` 不能执行，测试会改用系统 `ffmpeg`。

图标源文件有三份：`build/icons/icon.svg`（64 及以上）、`build/icons/icon-24.svg`（24、32、48）、`build/icons/icon-small.svg`（16，单独画在 16 栅格上）。PNG 与 `build/icon.ico` 由 `node scripts/build-icons.mjs` 从这三份 SVG 栅格化得到，16 和 24 不从大图缩放。安装包、窗口和宣传页 favicon 用的是同一套。

## 宣传页

`site/` 是静态页面。在 Vercel 把项目的 Root Directory 设为 `site` 即可，目录里有 `site/vercel.json`。如果从仓库根目录部署，根上的 `vercel.json` 会把输出目录指到 `site`，并且不运行安装和构建。

## 本次核对过的范围

界面流程在 Linux 上用系统 FFmpeg 和一段本地测试视频跑过：打开 MP4、拖动手柄把选区设到 4–12 秒、播放头定位、缩放时间轴、导出 MP4（H.264 + AAC，时长 8 秒）和 WAV（PCM 16 位，时长 8 秒）、导入 SRT 并改字后导出 TXT。MP3、M4A 和 2 倍速字幕时间由 `npm test` 用 FFmpeg 回读。

还没在这台机器上核对的部分：Windows 安装包本身、whisper.cpp / Faster-Whisper 的真实识别、抖音公网解析和下载。这些依赖 Windows 程序或外部网络，需要在 Windows 上用 `npm run dist` 之后再确认。
