# ADR-002：Rust 工作区与 crate 边界

- 状态：已采纳（2026-12-23）
- 适用范围：整个 `ClipScribe-Rust` 仓库

## 背景

P0 之前核心逻辑集中在 `src-tauri/src/backend.rs` 与 `clip-core`，工程模型、编辑语义、渲染、文件访问和 Tauri 命令相互纠缠；AI 与 MCP 无法在不依赖 Tauri 的情况下复用同一套编辑核心，也难以做无窗口集成测试。

## 决策

根目录建立 Cargo workspace，依赖方向固定为单向（下层不依赖上层）：

```text
clipscribe-core      底层 FFmpeg/探测/SRT/ASR 调用，无工程与业务模型
    ↑
clipscribe-domain    纯领域：tick、ID、ProjectV2、不变量、v1 迁移、EditOp 语义、ProjectView
    ↑                （只依赖 serde / serde_json / ts-rs）
clipscribe-commands  网关信封 GatewayRequest/Response、命令元数据、参数读取
clipscribe-engine    RenderPlan、ASS 字幕、FFmpeg 滤镜图、渲染校验、导出进度
clipscribe-storage   .clipscribe 读写、原子保存、.bak、v3 autosave、UTC 时钟
    ↑
clipscribe-app       AppService：项目注册表、EditSession、History、统一网关分发
    ↑
src-tauri            薄适配：旧 25 个 Tauri 命令保持原样；新增 gateway_execute 封装 AppService
```

约束：

1. `clipscribe-domain` 不做文件 IO、不启动进程、不依赖 Tauri。
2. `clipscribe-engine` 复用 `clipscribe-core::native` 的低层调用，但“工程 → 导出参数”的推导只存在于引擎。
3. `clipscribe-app` 不依赖 `tauri` crate，可用普通 `cargo test -p clipscribe-app` 跑完整流程；所有入口（旧 UI 以外的 UI、内置 AI、外部 MCP、测试）最终都通过 `GatewayRequest` 进入。
4. Tauri 层不承载业务规则：`src-tauri/src/gateway.rs` 只负责取 State、调用 `AppService::execute_with_origin` 与序列化信封。
5. 未完成能力不会提前注册进 `COMMAND_SPECS`，避免 AI/前端调用半成品命令。

## 后果

- 新增依赖必须登记在根 `Cargo.toml` 的 `[workspace.dependencies]`，由各 crate 按需引用，避免重复版本。
- 当前旧前端仍使用旧 Tauri 命令与旧 v1 保存格式；新核心通过 `gateway_execute` 并行存在，直到 P1 新 UI 验证完成（并行绞杀）。
- `clipscribe-core` 保持旧的 `render.rs` 预览导出不变，旧命令行为不被新引擎替换；新引擎由 `export.render` 与测试使用。