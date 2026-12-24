# ADR-005：预览即成片（分片代理预览管线）

- 状态：已采纳（2026-12-24）
- 适用范围：`clipscribe-engine`、`clipscribe-app`、`src-tauri`、`src/renderer/v3`

## 背景

3.1 的 `PreviewPane` 只用 HTML `<video>` 播放“当前片段对应的原始素材”，再用 DOM 叠当前句字幕：

- 多轨 B-roll、画中画、转场、音乐闪避、降噪、响度归一化、画幅/模糊背景都只在导出时由 FFmpeg 合成，预览看不到最终效果；
- 浏览器演示模式只能显示静态演示画面，无法验证多轨预览状态；
- 编辑后没有“预览即结果”的验证手段，用户对多轨精剪处于半盲剪状态。

对标项目（OpenChatCut 用 Remotion 预览、OpenCut/HyperFrames 用浏览器合成、Diffusion Studio 提供 `capture/check`）都把“预览与成片同源”当作底线。

## 决策

1. **同一份多轨滤镜图同时服务导出与预览**：新增 `clipscribe-engine::preview`，以当前 `ProjectV2` 为输入，生成短分片代理：
   - 分片时长默认 4 秒（允许 2–8 秒），按时间线对齐；
   - 克隆工程并把 `settings.export_in_tick` / `export_out_tick` 设为当前分片，去掉跨越分片边界的淡入淡出；
   - 降低质量到 `Low` 并复用 `render_project_multitrack` 生成 H.264 MP4 到 `data/preview-cache/`；
   - 代理渲染包含画面、画幅、模糊背景、B-roll/画中画、转场、字幕、音频混音。
2. **契约先于实现**：`clipscribe-engine::preview` 导出 ts-rs 类型：
   - `PreviewPlan`：当前时间点的画布、分片范围、活跃视频/音频层、当前字幕、是否多轨、缓存键；
   - `PreviewPrepareResult`：`mode`（`proxy` / `demo` / `fallback`）、计划、代理路径、是否命中缓存、耗时、降级原因。
3. **缓存键**：`revision + source 路径/修改时间 + 分片起止 + 画幅/模糊背景/画质/转场/音频开关 + 字幕样式/文本 + 输出范围` 的稳定哈希；文件名按 `projectId` 分目录，写入前清理同工程旧 revision 的代理，最多保留 24 个分片。
4. **网关命令**：
   - `preview.plan`（Read）：纯计算，不写文件、不调用 FFmpeg；
   - `preview.prepare`（Read）：生成或读取分片代理；FFmpeg 缺失/无素材/空时间线时返回 `fallback` 结果而不是命令错误。
5. **安全边界**：Tauri `preview_media` 只额外放行 `data/preview-cache/` 下的 `.mp4`；缓存文件不可由前端指定路径，必须由 `preview.prepare` 返回。
6. **前端降级**：`PreviewPane` 优先播放代理；代理不可用时回退旧的单源 `<video>`（桌面）或演示多轨合成层（浏览器演示）。演示后端依据 `PreviewPlan` 渲染 B-roll/画中画/模糊背景/字幕，用于 Playwright 验收。
7. **审片契约**（M3，先定义类型）：`RenderReport` / `CheckIssue` / `CheckKind` / `CheckSeverity`，检查项固定为黑场、长静音、削波、响度偏差、字幕溢出、空轨道/时长不一致。

## 后果

- 每次拖动到新分片或编辑提交后都会触发一次低清代理渲染（FFmpeg 进程启动 + 4 秒 veryfast 编码）；代理生成期间继续显示旧预览/占位，完成后无缝替换。
- 代理只是预览派生文件，不写入工程，不影响导出；时间线导出仍走原路径。
- 分片代理的响度归一化/闪避按分片计算，听感可能与整片导出略有差异，属于预览可接受误差；帧级构图/字幕/画中画一致。
- 后续优化空间：可把代理渲染合批/缓存更长时间线、预取下一分片、复用 FFmpeg 子进程，或改为 WebGL/Canvas 帧合成；当前先保证“同源、可验证、可回退”。

## 验收

- `cargo test -p clipscribe-engine preview`：计划生成、缓存键变化、FFmpeg 代理生成与命中缓存。
- `cargo test -p clipscribe-app preview`：网关参数校验、空工程降级、B-roll 工程代理结果。
- `node scripts/verify-v4-preview.cjs`：浏览器演示下添加 B-roll/画中画/音乐、切换画幅、撤销后，预览层与 `data-preview-mode` 正确变化且无控制台错误。