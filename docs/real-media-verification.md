# 智能模式：真实手机素材核对

v0.5.0 的智能模式只在合成片和 ffmpeg 生成的测试片上测过。这一轮用 5 段真实手机拍的原始文件（下载的原文件，没有转码）核对切点、接缝、音画同步和回退，并修了其中暴露的问题。素材**不进仓库**，下面是来源和许可，想复现自己去下载。

核对脚本：`npx tsx scripts/verify-realmedia.mts <素材目录> [--out <截图和报告目录>]`（打包版同款 FFmpeg 6.0，ffprobe 用系统里的）。

## 素材

| 文件 | 来源 | 许可 | 编码 | 位深 | 帧率 | 旋转 | 音频 |
|---|---|---|---|---|---|---|---|
| `android_h264_vfr.mp4` | [facebookresearch/VC-1K](https://github.com/facebookresearch/VC-1K/blob/main/video_with_jitter_fps/android_outdoor_mediummotion_goodlight_1280x720_30_3687141262.mp4)（安卓手机拍） | CC BY-NC 4.0 | H.264 High，yuvj420p（全范围） | 8 | **VFR**（帧间隔 33.0 / 33.3 / 166.7 ms） | 90° | AAC 48 kHz，**音频比视频晚 1.2 秒开始** |
| `ios_h264_vfr.mov` | [facebookresearch/VC-1K](https://github.com/facebookresearch/VC-1K/blob/main/video_with_jitter_fps/ios_indoor_slowmotion_mediumlight_720x1280_30_3685120570.mov)（iPhone 拍） | CC BY-NC 4.0 | H.264 High，yuv420p | 8 | **VFR**（33.3 / 33.3 / 41.7 ms） | −90° | AAC 44.1 kHz |
| `iphone12pm_hevc_dv_hlg.mov` | [sagz/files 的 IMG_5858.MOV](https://github.com/sagz/files/releases/download/v0.1/IMG_5858.MOV)（iPhone 12 Pro Max 拍） | 仓库没有写明许可（只在本机测试，没有再分发） | HEVC Main 10，4K，**Dolby Vision / HLG**（bt2020 / arib-std-b67） | **10** | VFR（31.7–35.0 ms） | 0° | AAC 44.1 kHz |
| `s9_landscape_r0.mp4` | [shotstack/test-media](https://github.com/shotstack/test-media/blob/main/orientation/h1080_w1920_f30_a16-9_r0.mp4)（三星 Galaxy S9 横拍） | CC0 | H.264 High，yuv420p | 8 | VFR（33.3–37.1 ms） | 0° | AAC 48 kHz |
| `s9_portrait_r90.mp4` | [shotstack/test-media](https://github.com/shotstack/test-media/blob/main/orientation/h1920_w1080_f30_a9-16_r90.mp4)（同一台手机竖拍） | CC0 | H.264 High，yuv420p | 8 | 接近恒定（33.3–35.1 ms） | −90° | AAC 48 kHz |

CC BY-NC 4.0 的两段只用于本机验证，没有提交、没有再分发；署名：Meta AI / FAIR VC-1K 数据集。

## 怎么测

每个文件、每种区间（单段、两段拼接、安卓那份再加一个「起点在音频开始之前」）都做智能模式导出，然后：

1. **切点**：输出首尾帧和源里相邻 ±4 帧逐一比对（灰度缩略图 MSE），报告偏移的帧数；并且逐帧核对输出是不是源里连续的帧。
2. **接缝**：原样拷贝（copy）的那一段必须和源逐帧逐像素一致；重编码的头尾段测 PSNR；接缝处相邻音频采样的最大跳变除以源里同位置的跳变（≈1 表示没有咔哒声）。
3. **时间**：输出的帧间隔和源里对应帧的帧间隔逐帧比较（VFR 不能被拉成恒定帧率），旋转标记、分辨率保持。
4. **音画同步**：输出音频和源里同一段互相关，求偏移（毫秒）。
5. **色彩标记**：和同区间的「普通无损」输出比较（普通无损是原样拷贝，是基线；有些手机文件的容器 `colr` 和码流里的 VUI 本来就不一致，不同版本的 ffprobe 读出来不一样，所以不拿源文件直接比）。
6. **回退**：不支持的必须回退普通无损、说明原因，并且输出能解码、有视频。

## 结果（打包版 FFmpeg 6.0，Windows）

| 文件 | 智能模式 | 切点误差 | 逐帧对应 / copy 段一致 | 重编码 PSNR | 帧间隔偏差 | 音频偏移 | 接缝跳变 | 旋转 |
|---|---|---|---|---|---|---|---|---|
| android_h264_vfr | 启用（三个区间） | 0 帧 | 217/217、236/236、96/96 · 180/180、180/180、60/60 | 49.4–50.2 dB | 0.00 ms | 0.0 / 0.0 / −0.4 ms | 0.82–0.97× | 90° 保持 |
| ios_h264_vfr | 启用（两个区间） | 0 帧 | 282/282、272/272 · 261/261、213/213 | 49.9–50.0 dB | 0.00 ms | 0.0 / 0.1 ms | 0.47–0.89× | −90° 保持 |
| iphone12pm_hevc_dv_hlg | **回退普通无损**：像素格式 yuv420p10le（非 8-bit 4:2:0） | 贴前一个关键帧（普通无损的行为） | — | — | — | — | — | 0° |
| s9_landscape_r0 | 启用（两个区间） | 0 帧 | 166/166、172/172 · 150/150、120/120 | 51.8–51.9 dB | 0.00 ms | 0.0 / −0.1 ms | 0.96–0.98× | 0° |
| s9_portrait_r90 | 启用（两个区间） | 0 帧 | 158/158、166/166 · 120/120、90/90 | 52.1 dB | 0.00 ms | 0.0 ms | 0.20–1.14× | −90° 保持 |

11 个用例，失败 0。智能模式耗时 1.3–3.0 秒（含 FFmpeg 启动、两次分段编码和拼接），同区间普通无损 0.08–0.31 秒。

**回退的 HEVC 手机文件**（10-bit / HDR）按预期回退，面板里说明原因。那份文件的两段普通无损输出，解码时会报 `Could not find ref with POC 188`：这是普通无损在 HEVC open-GOP 素材上多段拼接的老问题（后一段开头的前导帧引用了不在输出里的参考帧），和智能模式无关，v0.5.0 就有，这里只是第一次在真实 HEVC 素材上看到。播放器通常会跳过这几帧，但没有在硬件播放器上验证。

## 这一轮发现并修好的问题

合成片测不出来，真实素材一上就暴露：

1. **旋转丢失 / 方向混乱**（iPhone、安卓、S9 竖拍）：手机把画面横着编码、用旋转标记告诉播放器转过来。头尾重编码时 ffmpeg 自动转正了像素，而中间 `-c copy` 的片段没转，拼起来方向不一致。现在头尾用 `-noautorotate` 重编码，最后封装时用 `-display_rotation` 写回原来的旋转标记，输出和源的旋转一致。
2. **VFR 时间被拉成恒定帧率**：重编码头尾时时间戳被吸附到 1/30 秒网格（最大 25 ms 偏差）。现在 `-enc_time_base:v 1/90000`，帧间隔和源逐帧一致（偏差 0.00 ms），同时消掉了安卓文件上的「DTS 不单调」警告。**所以 VFR 不需要加进回退，支持。**
3. **音频晚于视频开始**（安卓文件，音频 1.2 秒才开始）：入点早于音频起点时，输出音频整体提前，音画差 ~90 ms。现在读首个音频包的时间，用 `adelay` 补回，偏移 −0.4 ms。
4. 色彩标记「变化」的误报：见上面「色彩标记」一项，改成和普通无损比较。
5. VFR 判定阈值 10% 会漏掉 iPhone 和竖拍文件（只有 3–8% 的帧间隔抖动），降到 3%（只影响报告，不影响导出）。

6. 修 2 的副作用（被已有的 mkv 真实文件测试抓到）：恒定帧率的 mkv（时间基是毫秒，33.33 ms 写成 33 / 34 ms）重编码后，输出的帧率被读成 29.97，`ffmpeg -f null` 解码会报「dts 不单调」；另外 libx264 在 `-enc_time_base 1/90000` 下会把 SPS 里的帧率写成 90000。现在：恒定帧率（所有帧间隔都在中位数 ±1.5 ms 内）的素材不指定编码时间基，保持 v0.5.0 的整齐网格；只有真正的变帧率（手机素材）才用 1/90000，并用 `h264_metadata=tick_rate` 把 SPS 里的帧率改回真实值（x265 不受影响）。`tests/smartcut.test.mjs` 里加了对应的单元测试。

对应测试：`tests/smartcut.test.mjs`（旋转解析、`audioFilter` 的 `adelay`、真实 H.264 VFR 文件的两个用例，在有打包版 FFmpeg 的机器上运行）。

## 没覆盖到的

- 只有 5 个文件、2 个 App 来源（iOS / 安卓）加 1 台 Galaxy S9；没有相机直出的 H.264/HEVC（索尼、佳能、大疆等），也没有 8-bit HEVC 的手机文件（iPhone 默认就是 10-bit HLG 或 8-bit SDR，这里只拿到 10-bit 的）。8-bit HEVC 的智能模式只在合成片上测过。
- 没有在硬件播放器 / 电视 / 剪映 / Premiere 里打开验证，只验证了 ffmpeg 解码、逐帧比对和互相关。
- 切点比对用的是灰度缩略图 MSE，不是逐像素；copy 段才是逐像素一致。
- 竖屏以外的旋转值（180°、270°）靠同一个 `-display_rotation` 路径，没有真实文件测过。
