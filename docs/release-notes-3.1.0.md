# ClipScribe 3.1.0 更新说明

发布日期：代码版本 3.1.0（Windows x64，未签名）。本次更新把 ClipScribe 从「文稿剪辑 + 单轨导出」推进到可以直接产出多轨与竖屏成片的 AI 剪辑器。

## 新增

### 1. 高光切片 → 竖屏成片工作流

- 新命令：`highlights.suggest`（只读候选）、`highlights.create`（生成独立子工程）。
- 候选来自字幕或转写：12–60 秒窗口、按句首/句末对齐、评分包含时长、开头钩子、信息密度、句末完整度；返回标题、封面文案、hook、理由、预览与句数，按分数排序并去重（重叠 >55% 跳过）。
- `highlights.create` 创建子工程并保存到数据目录 `highlights/` 或指定 `savePath`：**父工程保持不变**；自动清理首尾长静音（>0.8s）、句中长停顿、纯口癖句与相邻重录句（总删除预算 ≤45%）；支持竖屏 / 方屏 / 横屏 / 原画幅，竖屏与方屏自动放大字幕并开启模糊背景；可选短语字幕（每屏 ≤12 字，按字符数重配时间）。
- UI：文稿页「高光切片」按钮与 `HighlightsModal`（候选卡片、画幅、标题、自动清理、短语字幕、预览）；生成后进入子工程，文稿顶部显示高光来源与清理计数。

### 2. 多轨成片引擎

- 领域模型新增 6 个 `EditOp`：`track.add`、`clip.add`、`clip.set_audio`、`clip.set_overlay`、`sequence.set_transition`、`project.set_audio_processing`；`ProjectSettings` 新增 `transition / transitionDurationTick / duckMusic / loudnessNormalize / voiceDenoise / highlight`，`Clip` 新增 `audioFadeInTick / audioFadeOutTick / overlay`。共 **22 种 EditOp**。
- 新增 `clipscribe-engine/src/multitrack.rs`：按需构建完整 FFmpeg `filter_complex`，支持多视频/图片 B-roll、画中画（归一化几何、Cover/Contain、透明度）、黑场/闪白转场、音乐淡入淡出与 `amix`、对白侧链 ducking、`afftdn` 降噪、`loudnorm` 统一到 -14 LUFS、UTF-8 ASS 字幕，并限制输出时长，目标文件原子落盘。
- 图片素材（png/jpg/jpeg/webp/bmp/gif）可作为 B-roll / 画中画输入：`clipscribe-core::native` 扩展媒体探测。
- 新命令：`timeline.add_broll`、`timeline.add_music`（自动寻找或新建辅助轨、记录历史、返回新快照）。
- UI：剪辑台工具栏新增「加 B-roll」「画中画」「加音乐」；检查器新增片段转场与时长、整片音频处理（降噪 / -14 LUFS 响度统一 / 音乐自动闪避）、片段淡入淡出；时间线支持多轨与画中画标记。

### 3. 一键下载依赖与示例短片

- Tauri 新命令：`setup_download`（`kind = ffmpeg | model`，可选 `mirror`、`model = tiny | base | small`）、`setup_cancel_download`；通过 `clipscribe://setup-progress` 推送下载/解压/完成/错误/取消进度。
- FFmpeg：从 gyan.dev 下载 essentials zip 到数据目录，校验 zip 魔数，解压并自动定位 `ffmpeg.exe`、运行 `-version` 验证后写入设置。
- Whisper 模型：默认从 Hugging Face 下载 `ggml-{tiny|base|small}.bin`，`mirror=true` 走 `hf-mirror.com`；校验大小下限与首字节，原子重命名后写入设置。**未做 SHA-256 校验**（不编造官方哈希），依赖 HTTPS 传输与来源域名。
- UI：开剪前准备卡片新增「一键下载 FFmpeg」「一键下载模型」、模型规格选择、国内镜像开关、进度条、取消与完成提示。
- 新命令：`app.sample_project`（首次运行用本地 FFmpeg 生成 18 秒 720p 示例短片，含 4 段转场与 7 句中文字幕，缓存后复用）；欢迎页新增「先看示例成片」。

### 4. Agent 2.0、Skills 与评测集

- 新命令：`media.inspect`（离线分析镜头切点、静音段、响度与中文摘要；当前 FFmpeg 构建不含 `facedetect`，已如实说明未做人脸区域检测）、`ai.skills`（4 个内置 Skills：口播精剪 / 访谈高光 / 教程切片 / 旅行 Vlog）。
- 内置 AI 工具集扩展到 **11 个工具**；MCP 白名单扩展到 **12 条只读/草稿命令**；桌面端 `ai_chat` 支持 `skill_id` 并把 Skill 提示词拼进系统提示。
- 聊天面板显示 Skills 选择条；所有 AI 改动仍走变更单，由用户确认后应用。
- 新增固定评测集 `evals/highlights-30.json`（30 条案例），由 Rust 测试读取并输出聚合指标：候选有效性、时长合法性、标题覆盖、字幕顺序、清理命中率、父工程未修改率。当前实测全部 100%。

## 命令与契约

- 网关命令总数：33 → **40**。
- `EditOp` 总数：16 → **22**。
- 内置 AI 工具：8 → **11**；MCP 白名单：9 → **12**。
- 新增/更新 TS 绑定：`ClipOverlay`、`TransitionKind`、`OverlayFit`、`HighlightInfo`，以及 `Clip` / `ProjectSettings` / `EditOp` 扩展字段。

## 验收记录

- `cargo check --workspace --all-targets --locked` 与 `cargo check --manifest-path src-tauri/Cargo.toml` 通过（无警告）。
- `clipscribe-domain` 76 项、`clipscribe-engine` 27 项（含真实 FFmpeg 多轨渲染）、`clipscribe-app` 44 项（含多轨、高光、示例/分析、30 条评测集）测试通过；全量 `npm run verify` 见 CI。
- 浏览器验收：`node scripts/verify-v3-setup.cjs` 与 `node scripts/verify-v3-31.cjs` 全部通过，截图归档在 `docs/design/screenshots/v3-ui/`（10–17）。

## 升级与兼容

- 旧工程自动迁移，新增设置字段均有默认值（不转场、默认 ducking 开启、不强制响度/降噪）。
- 既有单轨导出路径保持可用；只有存在多素材、多视频/音频轨、overlay、音频淡入淡出、转场、降噪或响度统一时才进入扩展多轨渲染。
- `src-tauri` 新增 `ureq` 依赖；`clipscribe-app` 新增对 `clipscribe-ai` 的路径依赖。

## 已知限制

- 媒体分析不包含人脸位置检测（当前 FFmpeg 构建无 `facedetect`）。
- 浏览器演示后端仅模拟高光生成与多轨操作，真实导出以桌面端 Rust 引擎为准。
- Windows 发布包仍未签名；在线链接导入、无损/智能导出与多素材性能基线仍在路线图中。