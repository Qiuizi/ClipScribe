# ClipScribe

Windows 上的轻量剪辑工具。把视频或音频拖进窗口，或粘贴哔哩哔哩、YouTube、抖音、快手、微博等平台的链接；在底部时间轴上选段、分割成多个片段、删掉或重排，导出视频、音频或文字；不需要改画面时可以「无损快速导出」，不重新编码，几秒完成。语音转写在本机完成。

![新版界面：预览、时间轴选区和导出](site/screenshots/hero-v040.png)

## 下载

- 安装包：<https://github.com/Qiuizi/ClipScribe/releases/download/v0.4.0/ClipScribe-Setup-0.4.0.exe>
- Release 页：<https://github.com/Qiuizi/ClipScribe/releases/tag/v0.4.0>
- 仓库：<https://github.com/Qiuizi/ClipScribe>
- 宣传页：<https://clipscribe-qiuizis-projects.vercel.app>

安装包是 Windows x64 的 NSIS 安装程序，文件名为 `ClipScribe-Setup-0.4.0.exe`。安装时可以选择目录，并创建桌面快捷方式。安装包暂未做代码签名，Windows SmartScreen 可能提示「未知发布者」。宣传页源码在 `site/`。

## 怎么用

1. **导入。** 把文件拖进窗口，或点「打开」。也可以点「粘贴链接」，贴入视频链接或整段分享文案，下载完自动载入（见下文「链接导入」）。
2. **选段。** 拖时间轴两端的手柄，或把播放头移到位置后按 `I` / `O`。滚轮缩放，也可以点「缩放到选区」。空格播放。选区以外仍然可以定位。
3. **导出。** 点「导出」，选择视频、音频或文字。成片会按当前入点、出点和速度生成。

![新版界面：第一次打开](site/screenshots/darkroom-import.png)

![新版界面：放大后的选区](site/screenshots/darkroom-select.png)

![新版界面：导出](site/screenshots/darkroom-export.png)

### 多片段剪辑

- 播放头移到位置，按 `S` 或点「分割」，在这里切一刀。点片段条上的某一段选中它，按 `Delete` 或「删除片段」删掉。
- 片段条可以拖动重排，也可以用左右箭头按钮前移、后移。导出时按片段条上的顺序拼接，视频和音频都一样；入点、出点仍然生效。
- 字幕跟着拼接后的成片重新计时（烧录进视频，或文本导出选「跟随剪辑选区」时）。
- `Ctrl+Z` 撤销，`Ctrl+Shift+Z`（或 `Ctrl+Y`）重做，片段、选区和字幕都能撤回。
- 按字幕文字剪：在「字幕」页勾选句子点「剪掉选中句」，或点某一句后面的剪刀，这句对应的画面和声音就从成片里去掉。

![多片段：分割、删掉中间一段、按字幕文字剪](site/screenshots/darkroom-edit.png)

### 无损快速导出

导出面板里勾「无损快速导出」：用 FFmpeg `-c copy` 直接拷贝音视频流，不重新编码，几乎不占 CPU，画质和声音零损失，输出容器和原片一致（MP4→MP4、MKV→MKV、MOV→MOV、WebM→WebM、AVI→AVI、FLV→FLV；音频 MP3、M4A、WAV、FLAC、OGG 保持原格式）。

- **切点会贴关键帧。** 视频只能在关键帧处开始，所以入点会前移到它之前最近的一个关键帧，出点保持你选的位置。面板会在导出前显示实际切点和「入点比所选早 X 秒」，导出完成的提示里也会再报一次。报告的入点可能和真实关键帧差几十毫秒，成片时长相对实际切点约有 0.4 秒以内的误差。
- **多个片段**逐段拷贝后用 concat 拼接。
- **字幕**不能烧录进无损视频：有字幕时会在成片旁边另存一份按实际切点重新计时的 `.srt`。
- **倍速、画幅、音量**必须重新编码，设置了任何一项时这个开关会禁用并说明；淡入淡出和字幕烧录在无损模式下不会应用。
- 音频没有「前移到关键帧」：按帧或页粒度切，OGG 约 ±1 秒；FLAC 本身无损，是重新封装（样本逐位一致）。

实测（打包版，5 分钟 1280×720 H.264，截取 180 秒）：普通导出 15.6–31.7 秒，无损导出 0.84–1.39 秒，约快 18–23 倍（不同次运行受机器负载影响）。无损文件按源码率拷贝，所以可能比普通导出大（这次 163.6 MB 对 71.8 MB）。

### 预览代理

Chromium 播不了的素材（AVI、FLV、H.265 等）导入时会先生成 360p H.264 小文件用于预览，缓存在 `userData/cache/proxy`（上限 2 GB，按最近使用清理）。转写、普通导出和无损导出始终使用原文件。

### 项目文件

「项目」菜单里可以保存、另存、打开 `.clipscribe` 项目（`Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+O`）。项目是 JSON，记着原片路径、片段、选区参数和字幕，不复制原片；原片挪走后打开会提示找不到。保存过的项目改动后自动写回；没保存过的编辑自动存在用户目录，下次打开时可以「恢复上次未保存的编辑」。首页列出最近的项目。

### 链接导入

点「粘贴链接」，贴入链接或带链接的分享文案。下载用随包的 yt-dlp，显示进度，可以取消；需要登录、地区限制、不支持的链接会给出中文提示，可选用浏览器 cookies 或 cookies.txt。下载完直接进入上面的流程。

随包 yt-dlp 版本 2026.11.23。完整平台表（含状态和说明）见 [docs/supported-platforms.md](docs/supported-platforms.md)，数据在 `src/shared/platforms.json`。

- **已在打包版实测下载 → 选段 → 转写 → 导出：** 抖音、哔哩哔哩、快手、微博、知乎、腾讯视频（仅公开预告、花絮）、YouTube、TikTok、X / Twitter、Instagram（公开 Reels）、Facebook（公开页面）、Twitch（剪辑）。
- **需要登录（没有用登录后的 cookies 实测）：** 小红书、西瓜视频、Vimeo、Reddit。可以在「粘贴链接」里选从浏览器读取 cookies，或导入 cookies.txt。
- **实验性：** Dailymotion（能解析，但实测一条 87 秒的视频 8 分钟没下完）。
- **暂不支持：** 爱奇艺（yt-dlp 读不出视频流）、优酷（风控）；会员正片的 DRM 内容不会做。
- 抖音走应用内置通路：解析要先在内置浏览器里取详情，较慢（通常 1–3 分钟，界面显示「正在解析抖音链接」），下载时先测速、再 4 路分块下载，某块 20 秒没有数据会换线路，整体 60 秒没有数据会中止并提示；抖音接口不稳定，网络差时可能失败。
- yt-dlp 支持的其他网站没有逐一核对。

![粘贴链接](site/screenshots/darkroom-link.png)

### AI 模型

「设置 → AI 模型」可以填任意 OpenAI 兼容接口的 Base URL、模型名和 API Key（有 DeepSeek、OpenAI、通义千问、Moonshot、本机 Ollama 预设）。Key 用系统加密（Electron safeStorage）存在本机，界面上只显示占位符。AI 校对、AI 助手和「AI 建议删句」都走这个设置。「AI 建议删句」会列出模型挑出的口头禅、重复句，勾选确认后才剪，可以撤销。

右侧可以改速度、音量、画幅，也可以导入 SRT 或做本地语音转写，再编辑每一句。字幕时间始终相对原片开头。单独导出文稿时保留原片时间；选择「跟随剪辑选区」或烧录进视频时，会按入点和速度换算。例如原片第 12–14 秒的一句，从第 10 秒起以 2 倍速导出，在成片里是第 1–2 秒。

## 格式

文件选择器按扩展名接收素材；能不能预览、转写和导出，还取决于文件里的编码，应用用 FFmpeg 探测。

| 格式 | 导入 | 预览 | 转写 | 普通导出 | 无损快速导出 |
| --- | --- | --- | --- | --- | --- |
| MP4（H.264） | ✅ | 直接播放 | ✅ | ✅ | ✅ 仍为 MP4 |
| MP4（H.265 / HEVC） | ✅ | 预览代理 | ✅ | ✅ | ✅ 仍为 MP4 |
| MOV（H.264） | ✅ | 直接播放 | ✅ | ✅ | ✅ 仍为 MOV |
| MKV（H.264） | ✅ | 直接播放 | ✅ | ✅ | ✅ 仍为 MKV |
| AVI（MPEG-4 + MP3） | ✅ | 预览代理 | ✅ | ✅ | ✅ 仍为 AVI |
| WebM（VP9 + Opus） | ✅ | 直接播放 | ✅ | ✅ | ✅ 仍为 WebM |
| FLV（H.264 + AAC） | ✅ | 预览代理 | ✅ | ✅ | ✅ 仍为 FLV |
| MP3 / WAV / M4A / FLAC / OGG（Vorbis） | ✅ | 直接播放 | ✅ | ✅ | ✅ 保持原格式 |

以上 12 种组合都在打包版里用 4 秒左右的样例逐项实测通过（见 [docs/supported-formats.md](docs/supported-formats.md)，数据在 `src/shared/formats.json`）。其他扩展名（M4V、Opus、AAC、WMA、AIFF 等）可以选择导入，但没有逐一核对。

普通导出：视频 MP4（H.264；素材有音轨时附 AAC，否则只有画面）；音频 MP3、M4A（AAC）、WAV（16 位 PCM），使用当前选区、速度和导出音量；文字 UTF-8 的 TXT、SRT、Markdown，以及带段级时间戳的 AI Markdown。导入字幕支持 SRT，项目文件是 `.clipscribe`（JSON）。

没有视频轨时不能导出 MP4，没有音轨时不能导出音频，没有稿件时不能导出文字，对话框会说明原因。音量设为 0 时仍然可以导出，结果是静音音轨。播放器上的试听静音不影响导出。

转写使用安装包里的 whisper.cpp。模型不在安装包和 Git 仓库里，首次使用需要在应用内下载。

## 许可证与第三方组件

ClipScribe 以 MIT 协议发布，见 [LICENSE](LICENSE)。链接下载用随包的 yt-dlp（`resources/yt-dlp/yt-dlp.exe`，Unlicense）。安装包里随带的 FFmpeg（`resources/ffmpeg/ffmpeg.exe`，gyan.dev 6.0 essentials 构建）是 **GPL v3** 构建，以独立可执行文件的方式被调用；whisper.cpp / ggml 为 MIT。版本、来源、源码获取地址和许可证全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [licenses/](licenses/)，安装后在 `resources\licenses\`。

## 从源码构建

需要 Windows x64、Node.js 和 npm。仓库里的 `resources/ffmpeg/ffmpeg.exe` 和 `resources/asr/whisper-cli.exe` 是 Windows 程序，构建时不要删掉，也不要把模型大文件提交进来。

```powershell
npm ci
npm test
npm run dist
```

`npm run dist` 会先构建，再打出 `release/ClipScribe-Setup-0.4.0.exe`。开发时用 `npm run build` 然后 `npm start`。

`npm test` 覆盖文稿时间、素材切换、下载恢复，以及用 FFmpeg 回读 MP4 / MP3 / M4A / WAV。在非 Windows 环境里，如果带的 `ffmpeg.exe` 不能执行，测试会改用系统 `ffmpeg`。

图标源文件有三份：`build/icons/icon.svg`（64 及以上）、`build/icons/icon-24.svg`（24、32、48）、`build/icons/icon-small.svg`（16，单独画在 16 栅格上）。PNG 与 `build/icon.ico` 由 `node scripts/build-icons.mjs` 从这三份 SVG 栅格化得到，16 和 24 不从大图缩放。安装包、窗口和宣传页 favicon 用的是同一套。

## 宣传页

`site/` 是静态页面。在 Vercel 把项目的 Root Directory 设为 `site` 即可，目录里有 `site/vercel.json`。如果从仓库根目录部署，根上的 `vercel.json` 会把输出目录指到 `site`，并且不运行安装和构建。

## v0.4.0 核对过的范围

在 Windows 上用打包版（`release/win-unpacked`）核对：

- `npm test` 75 项通过（0 跳过，包含用真实 FFmpeg 回读的无损导出、波形和缩略图测试）；`verify:packaged-flow`、`verify:edit-flow`、`verify:lossless` 通过。
- `npm run verify:lossless`：5 分钟 720p H.264 在界面里选 62.4–242 秒，先看到实际切点 62.00–242.00 秒（入点比所选早 0.40 秒），导出的 MP4 仍是 H.264 + AAC、时长 180.0 秒；旁挂 SRT 里 100 秒的字幕落在成片第 38 秒；两段拼接的时长与计划一致；M4A 无损导出 10 秒仍是 AAC；AVI 经预览代理能播，无损导出的 AVI 仍是 MPEG-4 + MP3。
- `scripts/verify-formats.cjs`：12 种格式组合的 导入 → 预览 → 转写 → 普通导出 → 无损导出 全部通过。
- `npm run verify:edit-flow`：30 秒测试片在 10 秒、20 秒分割（键盘 S 和按钮），删中间一段，撤销 / 重做（快捷键和按钮），导出 MP4、MP3 用 FFmpeg 回读都是 20 秒；导出 SRT 时第 25 秒的字幕落在成片第 15 秒。拖动重排后 SRT 时间随之改变、MP4 仍是 20 秒。按字幕文字剪掉一句，成片少 1 秒。保存项目、关掉重开、从「最近项目」打开，片段和成片时长一致；之后再分一刀会自动写回项目文件。
- AI 模型层：设置里的 Key 落盘为加密内容；「AI 建议删句」只用本机假接口（OpenAI 兼容格式）核对了请求路径、鉴权头和确认后剪切。
- 链接导入：平台表见 `docs/supported-platforms.md`，只有标「已实测」的才算核对过。

已知限制 / 尚未核对：

- 无损导出的实际入点可能与真实关键帧差几十毫秒；OGG 无损按页切，约 ±1 秒；智能模式（只重编首尾 GOP）没做。
- 格式表里的样例只有约 4 秒，耗时只能说明链路可用；H.265 的「直接播放」取决于用户电脑有没有硬解，所以统一走预览代理。
- 没有用真实的 AI 模型账号核对 AI 校对、AI 助手和「AI 建议删句」，只做了单元测试和本机假接口。
- 需要登录的平台（小红书、西瓜视频、Vimeo、Reddit）没有用登录后的 cookies 实测；抖音通路慢且不稳定。
- 片段拖动重排用 Playwright 合成的拖放事件核对，没有用真实鼠标。
- 转写偶尔输出繁体字。
- 安装包未签名；转写模型需首次在应用内下载，这一步没有在本版重新核对。
