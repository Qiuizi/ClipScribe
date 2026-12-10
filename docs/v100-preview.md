# ClipScribe 1.0 Preview：长素材也能顺手剪

这是一份独立的 Windows x64 预览。0.6.0 的公开下载、原工作区、应用数据与正式安装不变。本预览不是已经发布的 1.0 正式版。

## 这版做什么

- **转写稿**：长 SRT 每页最多挂载 80 行；可搜索、就地编辑、按时间跳回素材。密集字幕时间轴绘成一条图层。字幕页可直接导出全文 TXT，编辑位置不变。统一导出仍支持全文/跟随剪辑、TXT、SRT、Markdown。
- **底层**：波形峰值用分块定长整数存储；缩略图缓存扫描改为异步，命中时复用图片地址。项目自动保存、读写和草稿清除按同一队列顺序执行，不在主线程做磁盘操作。多片段字幕用区间索引，不再每段扫全稿。
- **不改**：本地语音模型和默认识别方案不降级；保留字幕时间和无损/智能剪辑。未改平台登录流程，不要求上传音视频。

## 同机对比

对照原 Windows 0.6.0，测试素材均为仓库样例或合成，不读取个人音视频。结果取中位数；这些不是整机 RAM 或整套应用的综合倍率。

| 场景 | 0.6.0 | 预览 | 衡量位置 |
|---|---:|---:|---|
| 导入 10,000 句 SRT，点击到首批字幕排版 | 1,355 ms | 65 ms | Windows 打包版，三轮中位数 |
| 上述场景的前端 JS 堆（GC 后） | 37.95 MiB | 5.44 MiB | 仅渲染器 JS，约降 86% |
| 10,000 句合成为纯文本 | 1,598.579 ms | 1.511 ms | 合成中英混合长稿，TXT 内容逐字相同；不含识别、保存对话框和磁盘 |
| 7,200 句字幕重映射至 1,800 个剪辑区间 | 40.737 ms | 3.591 ms | 同样的字幕时间戳与顺序；不含编码 |
| 1 小时 PCM 波形峰值聚合 | 135.22 ms | 77.68 ms | 仅峰值计算，输出精度一致 |
| 扫描 4,000 条缩略图缓存时的事件循环等待 | 158.63 ms | 0.11 ms | 合成缓存场景，不是整应用响应时间 |

识别耗时取决于模型、语言和机器；不能把 TXT 合成的加速当作语音识别引擎的加速，也不能把渲染器 JS 堆当成整应用内存。安装包保留 Electron、FFmpeg 和本地转写依赖，没有为了变小而移除能力。

## 复现和发布门槛

- `npm test`、`npm run test:worker`、`npm run typecheck`、`npm run build`。
- `node scripts/verify-desktop.cjs --packaged --zh`，使用隔离测试档案和现有本地模型。
- `node scripts/verify-long-transcript.cjs`。将 `CLIPSCRIBE_VERIFY_EXE` 分别指向旧版和候选版可执行文件，旧版加 `--baseline`。
- `node --import tsx scripts/benchmark-transcript-text.mjs`、`node --import tsx scripts/benchmark-subtitle-remap.mjs`。
- `node --expose-gc --import tsx scripts/bench-media-pipeline.mts ..\ClipScribe`，原工作区保持 0.6.0。
- 正式发布前，再补 30–90 分钟的真实中英文素材对比、同配置识别准确性与峰值进程树内存，以及不同硬件上的解码/转写差异。不能用预览代替正式发布验收。

参考：[LosslessCut 快剪工作流](https://github.com/mifi/lossless-cut)、[Subtitle Edit 语音转写](https://github.com/SubtitleEdit/subtitleedit/blob/main/docs/features/speech-to-text.md)、[whisper.cpp](https://github.com/ggml-org/whisper.cpp)、[faster-whisper 基准与配置](https://github.com/SYSTRAN/faster-whisper)。


## 本地识别复核

默认 Whisper 参数保持不变。取消会等待子进程退出并清除临时输出，之后可以马上重试。
同一台机器、相同 ggml-small、同一中英文录音各跑三次，旧版和预览的文字及时间码相同。包含抽音的中位耗时，英文 6.962 → 7.171 秒、中文 8.243 → 8.367 秒。这组数据没有观察到首轮推理提速，不对外宣传推理更快。

免安装预览入口位于 release/preview/Open-ClipScribe-Preview.cmd，数据保存在同目录的 profile；本机现有模型会被复用，不复制模型，也不导入旧版设置。
