# ClipScribe 4.0 执行 SOP

> 主题：从“AI 能起草”到“预览即成片、AI 能自检、Skills/CLI 能扩展”。
> 适用分支：`feat/4.0-preview-pipeline`（从 `main` 切出，不合入前不推送 `main`）。

## 原则

1. 先契约、后引擎、再 UI；每个垂直切片必须同时带 Rust 测试、前端验收脚本、截图与文档。
2. 默认人工确认：AI 只起草变更单，不自动应用；预览缓存只是派生数据，不进入工程文件。
3. 任何回退都要安全：新预览失败时回退旧单源预览，不让用户白屏或无法播放。
4. 不把旧的 `build/icon.ico`、`build/icons/*` 删除噪声纳入提交，不恢复它们。

## 阶段与门槛

| 阶段 | 产出 | 关键动作 | 通过门槛 |
|---|---|---|---|
| **M0 基线与契约** | 分支、基线记录、`ADR-005`、`PreviewPlan`/`PreviewCacheKey`/`RenderReport` | 跑全量 Rust/前端测试；落盘契约与 ADR；登记 ts-rs 类型 | 现有测试全绿；`npm run verify:bindings` 无未提交 diff |
| **M1 预览代理引擎** | `clipscribe-engine::preview`、缓存、`preview.plan`/`preview.prepare` 命令 | 以 4 秒分片克隆工程导出范围，复用多轨 filter_complex 生成低清代理；按 revision+分片+设置哈希缓存；Tauri 仅放行 `preview-cache/` 下的 mp4 | FFmpeg 集成测试生成代理；缓存命中不重复渲染；编辑提交/撤销后缓存键变化；失败返回结构化降级原因 |
| **M2 前端预览即成片** | `PreviewPane` 接入代理、演示后端多轨合成层 | 桌面端播放 `preview.prepare` 返回的合成代理；浏览器演示按 `PreviewPlan` 叠 B-roll/画中画/模糊背景/字幕；分片边界自动续播；旧单源回退保留 | `scripts/verify-v4-preview.cjs` 通过；改 B-roll/画幅/撤销后预览刷新；900px 无溢出、无控制台错误 |
| **M3 Agent 审片自检** | `media.filmstrip`、`render.capture`、`render.check`、审片报告 UI | 抽帧联系表；导出后检查黑场/长静音/削波/响度偏差/字幕溢出/空轨道；报告转变更单；工具只读、MCP 白名单最小化 | 合成问题素材全部命中；报告 schema 单测；`scripts/verify-v4-agent-check.cjs` 通过 |
| **M4 Skills 2.0 与 CLI** | 自定义 `SKILL.md` 目录、6–8 个技能、`clipscribe` CLI、MCP 2.0 | CLI 复用 AppService 命令注册表；技能带固定评测；MCP 仍只开放只读/草稿命令 | CLI headless 跑通示例工程；技能评测通过；现有 MCP 测试通过 |
| **M5 发布验收** | 截图、README/官网、Release | 全套验收脚本；刷新 `v4-ui` 截图与 `site/screenshots/`；按 `github-release-workflow` 走确认与哈希复核 | CI 绿；线上截图哈希一致；用户确认后才打 tag / 公开 Release |

## 当前切片（M0 + M1 + M2）验收清单

```powershell
npm run typecheck
npm run build:renderer
cargo check --workspace --all-targets --locked
cargo test --workspace --locked
npm test
node scripts/verify-v3-setup.cjs
node scripts/verify-v3-31.cjs
node scripts/verify-v4-preview.cjs
```

- 截图归档：`docs/design/screenshots/v4-ui/`（欢迎/默认文稿/多轨合成预览/画中画）。
- 文档：`README.md`、`ROADMAP.md` 更新 4.0 进展；正式发布前再写 release notes。

## 故障与回退

- 预览代理失败：`preview.prepare` 返回 `{ mode: "fallback", reason }`，前端继续用旧单源预览并显示轻提示，不阻断编辑。
- 缓存损坏：加载失败自动删除该缓存文件并重试一次，第二次失败走回退。
- 导出失败：保持现有原子落盘与 `.bak` 策略；审片失败不阻断导出，只展示警告。