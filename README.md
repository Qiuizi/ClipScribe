# ClipScribe 项目文档

ClipScribe 是 Windows 本地音视频转写与轻剪辑工具。打开一段录音可以直接得到可编辑的转写稿。打开视频或导入抖音素材后，可以把同一份稿件烧录到剪辑成片，也可以单独导出文字与时间轴。普通转写和渲染在本机执行。调用 DeepSeek 时，应用会将该次操作需要的描述、对话或字幕文本发送到设置中的接口。

## 打开和使用

1. 在本机的 `release/win-unpacked` 目录双击 `ClipScribe.exe`。需要安装时使用 `release` 下的 Windows x64 安装包。
2. 点“打开音视频”，或把 WAV、MP3、M4A、MP4 等文件拖入窗口。本地素材会直接打开字幕页。抖音素材沿用“粘贴分享链接 → 解析 → 下载”的入口。
3. 选择自动检测、中文或英文，点“语音转写”。识别中可以取消。点击字幕行可修改文本和起止时间。切换素材会开始一份新稿，切换或关闭前请先导出需要保留的编辑。
4. 在字幕页选 TXT、SRT、Markdown 或 AI Markdown，点“导出”选择位置。AI Markdown 带段级时间戳，选中该格式也可直接复制 AI 稿。视频可以设置裁剪区间、画幅、速度和音量，再点“渲染导出”。纯音频保留转写与文稿导出的操作。

默认引擎是内置的 **whisper.cpp**。本机开发目录已备有 base 和 small。模型文件独立于 Git 和安装包，新机器可在字幕页按需下载。应用检查新模型的大小和 SHA-256，优先使用新应用的模型目录，也能读取旧版 `%LOCALAPPDATA%\DouyinVideoVert\models`。需要指定 GGML 目录时使用 `CLIPSCRIBE_MODELS_DIR`。同一目录内优先选 small，再选 base 和 tiny。

**Faster-Whisper** 供已有 Python 环境或 large-v3-turbo 等模型的用户选择。在“设置 → 转写引擎”选 Faster-Whisper，填写装有 `faster-whisper`、`ctranslate2`、`av` 的 Python 可执行文件及包含 `model.bin` 的本地模型目录。也可以在首次启动前设置 `CLIPSCRIBE_PYTHON` 和 `CLIPSCRIBE_MODEL`。原 Whisper 的这两个值可以从其设置窗口查看。两个引擎使用不同的模型格式。

## 合并后由谁负责什么

原剪辑项目已经有素材获取、FFmpeg、播放器和字幕时间轴，原 Whisper 有音频工作流、可复用的 Python 识别进程和经过测试的导出格式。合并选择保留 Electron + React 桌面入口，将 Whisper 的 worker、导出代码及其回归样例迁入同一个包。维护者只需维护一份 IPC 契约、一个设置入口和一套 Windows 构建。

| 边界 | 负责的事 | 新仓库入口 |
| --- | --- | --- |
| 编辑器 | 当前素材、裁剪参数、字幕和成片预览。更换素材时一起重置关联状态 | `src/renderer/store.ts` 的 `replaceSource`、`src/renderer/App.tsx` |
| 桌面主进程 | 选择文件、授权预览、启动和取消任务、保存设置 | `src/shared/ipc.ts`、`src/main/preload.ts`、`src/main/main.ts` |
| 转写 | 内置引擎先抽取 16 kHz 单声道音频。Faster-Whisper 直接解码素材，以作业 ID 接收 worker 事件，相同配置复用已加载模型 | `src/main/core/asr.ts`、`src/main/core/faster-worker.ts`、`resources/python/worker.py` |
| 播放与渲染 | 主进程按已登记素材的令牌流式响应 Range。FFmpeg 使用独立临时目录，成功后才替换目标成片 | `src/main/core/media-library.ts`、`src/main/core/ffmpeg.ts` |
| 文稿与字幕 | 编辑后的原始时间轴负责 TXT、SRT 和两种 Markdown。渲染时派生一份与裁剪、变速对应的字幕 | `src/shared/exportFormat.ts`、`src/main/core/subtitle.ts` |
| 外部服务 | 抖音负责素材入口，DeepSeek 负责用户主动触发的文字处理。服务错误由相应任务显示 | `src/main/core/douyin-link.ts`、`src/main/core/downloader.ts`、`src/main/core/deepseek.ts` |

**最重要的设计约定是字幕时间的含义。** 编辑器里的起止时间始终是相对原媒体开头的秒数。假设原字幕在第 12～14 秒，用户从第 10 秒开始裁剪，再以 2 倍速导出，它在成片中的位置就是第 1～2 秒。单独导出原稿时仍写第 12～14 秒。两个 ASR 引擎、SRT 导入、手动编辑和 AI 校对都要遵循这一约定。

这个项目适合继续做成进程内分模块的桌面应用。下载、探测和转写各自输出已有的数据结构，渲染器只消费当前素材和时间轴。引入第三个识别引擎时，扩展转写适配层即可。如果以后需要恢复未完成的工作，最先值得持久化的是素材引用、编辑稿和剪辑参数。目前它们保存在内存里。

## 原项目审查

P1 表示会产生错误交付、影响本机文件或凭据，或使主要操作无法完成。P2 表示可移植性、资源使用或异常恢复问题。原位置以 `douyingVideoVert` 或 `Whisper` 原目录为基准。标为“代码审查”的项目给出触发条件，实测项目给出实际输出。

| 优先级 | 原位置与触发条件 | 后果与证据 | ClipScribe 的处理 |
| --- | --- | --- | --- |
| P1 | 剪辑 `src/main/core/ffmpeg.ts:182`，音量设为 0 | 原构建调用 `anull`。用 1 秒正弦波复现，解码后 32,768 个 PCM 字节中有 32,081 个非零 | 使用 `volume=0`。回归测试逐字节检查成片音轨静音 |
| P1 | 剪辑 `src/main/core/ffmpeg.ts:184`，选择 0.25 倍速 | 原构建使用单个 `atempo=0.25`，随附 FFmpeg 报参数超出范围并以 1 退出 | 分段变速。实测同时启用 0.25 倍速、静音、方形模糊背景和字幕 |
| P1 | 剪辑 `src/main/core/ffmpeg.ts:148`、`:193`，裁剪后变速 | 代码审查发现字幕只减去入点，淡出按整条原片时长计算。短片上的字幕或淡出时刻可能错误 | 用输出时长计算淡出，用同一速度换算字幕。新测试在“应有字幕”和“应无字幕”的时刻读取帧像素 |
| P1 | 剪辑 `src/renderer/App.tsx:73`，处理 A 后解析 B | 代码审查发现只替换作品详情和部分剪辑参数。界面可能显示 B，仍向渲染器传 A 的文件和字幕 | 以一次状态更新替换素材、时间轴和成片引用。测试覆盖 A → B 及真实窗口切换 |
| P1 | 剪辑 `src/main/core/downloader.ts:150`、`:187`，失败重试 | 代码审查发现旧文件可能在新下载成功前被删除，服务端返回 416 时仍报告成功 | 下载到独立临时文件，校验响应区间、资源标识与长度后提交。用本机 HTTP 服务验证中断续传、304 缓存和 416 保留旧文件 |
| P1 | 剪辑 `src/main/main.ts:121`，预览长视频 | 代码审查发现每次范围请求都会同步读完整文件，路径编码也未限定到已打开的素材 | 按实际字节区间创建文件流，使用独立令牌。覆盖尾部范围、越界和未知素材；多 GB 文件峰值内存尚未测量 |
| P1 | 剪辑 `src/main/core/settings.ts:50`、`src/main/main.ts:494` | 代码审查发现设置直接写入含 API Key 的 JSON，生产入口也保留环境变量指定脚本的测试钩子 | 凭据由 Electron safeStorage 加密；设置界面只收到占位值。测试从应用外驱动，桌面窗口启用沙箱、上下文隔离和 IPC 来源检查 |
| P2 | 剪辑 `src/main/core/subtitle.ts:74`，秒数为 2.9996 | 原构建实际输出 `00:00:02,1000`，毫秒进位错误 | 复用 Whisper 的格式化器，结果为 `00:00:03,000` |
| P2 | 剪辑 `src/main/core/asr.ts:103`、`:116`、`:188`，模型下载中断 | 代码审查发现直接写最终文件，下载可接受标称大小的 98%，发现模型时只检查文件存在 | 下载到临时文件后校验上游哈希与精确长度。发现已有模型时要求精确长度。本机 base 和 small 的 SHA-256 已与上游文件记录核对 |
| P2 | Whisper `src/config/initial-settings.json:2`，换账号或电脑 | 默认 Python 和模型路径包含原开发者的账户与缓存快照。原转写进程要求路径确实存在 | 默认内置引擎；Faster-Whisper 运行环境由本机设置指定 |
| P2 | Whisper `src-tauri/python/worker.py:183`、`:203`，加载大模型时取消 | 代码审查发现加载和接收取消指令共用输入线程。原 Rust 端有约 5 秒的强杀兜底 | 取消直接结束当前识别子进程。正常结束的模型继续复用；取消后的下一次任务重新加载 |

FFmpeg 滤镜语义和 Electron 的进程隔离取舍可分别对照官方资料。模型下载校验值来自模型仓库的 LFS 文件记录。[FFmpeg 滤镜手册](https://ffmpeg.org/ffmpeg-filters.html) · [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security) · [whisper.cpp 模型文件](https://huggingface.co/ggerganov/whisper.cpp/tree/main)

## 开发与验证

本次环境为 Windows x64、Node 26.14.0、npm 11.21.3。运行应用内置的 FFmpeg 和 whisper.cpp 无需 Python。Python 回归测试需要本地 Python，真实 Faster-Whisper 验收还需要已配置的依赖与模型。

```powershell
npm ci
npm run build
npm start
```

| 命令 | 检查范围 |
| --- | --- |
| `npm test` | 导出格式、时间进位、素材切换、媒体 Range、HTTP 下载恢复、真实 FFmpeg 渲染和音轨/像素检查 |
| `npm run test:worker` | 使用可控的模型替身检查 worker 取消后停止输出片段 |
| `npm run verify:all` | 类型检查、上述两组测试、生产构建、开发版 Electron 窗口的离线全流程。需要一个可用 GGML 模型 |
| `npm run verify:ui`、`npm run verify:ui-asr` | Chrome 界面与预览桥冒烟；ASR 面板脚本使用替身 |
| `npm run dist` | 构建 Windows x64 的解包目录和 NSIS 安装包 |
| `npm run verify:packaged` | 从解包目录启动实际 EXE，执行本地导入、取消、转写、编辑、四种导出及视频渲染 |
| `node scripts/verify-desktop.cjs --packaged --faster --zh` | 用 Faster-Whisper 检查中文样例。测试以临时配置启动，需通过上述两个环境变量提供路径 |
| `npm run verify:online` | 旧项目的公网素材链路检查，依赖外部平台及网络条件 |

测试媒体位于 `tests/fixtures`。桌面脚本替代文件选择框，以便自动指定输入和输出路径；界面按钮、preload、IPC、推理子进程、渲染和磁盘导出均使用实际实现。旧项目历史验收记录留在原目录，未计为本次验收。

## 本次验收结果（2026-12-01）

| 实际运行 | 结果 |
| --- | --- |
| 旧项目基线 | 原剪辑项目通过 TypeScript 检查；原 Whisper 通过 9 个导出测试和 1 个模拟取消测试。旧剪辑构建仍复现静音、0.25 倍速和毫秒进位三个错误，说明只验证编译和导出字符串覆盖不到成片质量 |
| 新仓库自动化 | `npm run verify:all` 退出码 0。15 个 Node 测试、1 个 Python 测试、类型检查、生产构建和开发版 Electron 流程通过。另跑 Chrome 冒烟 17 项、ASR 面板替身检查 7 项，全部通过 |
| 打包版 · whisper.cpp | 实际打开英文样例，用 small 模型得到 “Hello, this is a local speech recognition test.”。取消后重试、手动编辑、四种文件回读通过。带字幕视频输出 42,282 字节 |
| 打包版 · Faster-Whisper | 使用本机 large-v3-turbo 模型，中文样例实际输出“这是本地语音识别测试,今天的天气很好。”。同一套窗口操作通过，带字幕视频输出 54,763 字节 |
| 播放、素材切换与设置 | 两次打包版流程都等到视频元素读出媒体元数据。换回音频后旧字幕清空，视频渲染按钮禁用。用测试占位凭据验证了设置接口脱敏和落盘加密 |
| Windows 构建 | `ClipScribe Setup 0.1.0.exe` 为 134,688,119 字节，SHA-256 为 `ccfb53097cca5c1670edf1eb87cd80f26704b72216c168761778017b85eef650`。安装包未签名；本次运行了解包目录中的 EXE，尚未验证安装与卸载 |

Faster-Whisper 验收环境为 Python 3.12.10、faster-whisper 1.2.1、CTranslate2 4.8.2、PyAV 18.1.0。渲染测试使用随附的 FFmpeg 6.0 essentials Windows 构建。两段短样例验证了打包后的完整操作链；识别准确率、长录音运行时间及峰值内存尚未测量。

### 仍需关注的边界

- **公网素材与 AI 服务。** 本次下载回归使用本机 HTTP 服务，覆盖字节传输与文件完整性。抖音公网解析、实际作品下载和 DeepSeek 真实请求尚未验证。接口返回变化会影响这两个入口。
- **长任务与恢复。** 窗口关闭后需要重新打开素材，目前没有自动保存草稿；下载可在本次操作的网络重试之间续传，重启后需重新下载未完成的文件。长录音工作流应先补充草稿恢复和长素材测量。
- **媒体探测与清晰度。** `probeMedia` 从 FFmpeg 的文本输出读取流信息，复杂多轨、带封面的音频和特殊编码仍需样例验证。下载 IPC 的 `qualityIndex` 目前未接入处理函数，产品实际使用最高码率候选。后续增加手选清晰度时应同步修改契约、下载端和测试。

## 迁移与数据范围

两个原项目根目录在审查时均无 Git 历史。新仓库根目录为 `D:\Qiuizi\project\ClipScribe`。旧 Vue/Tauri 外壳的用户能力已接入新的桌面入口。新仓库收录源码、依赖锁、必要的 Windows 运行时以及两段短测试音频。模型、历史安装包、浏览器配置、旧用户数据和构建缓存不进入版本控制。原两个目录保留原位，供查阅原始代码、作品和历史验收。

已经导出的音频、视频或 SRT 可通过文件选择器继续使用。新应用使用自己的设置目录，原 DeepSeek 密钥需要在新应用中填写。安装包中的 FFmpeg 和 whisper.cpp 沿用原项目提供的 Windows 二进制；正式再分发前仍需核对其构建来源与随附第三方许可。当前包面向本机使用。
