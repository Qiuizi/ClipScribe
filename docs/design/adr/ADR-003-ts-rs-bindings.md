# ADR-003：用 ts-rs 从 Rust 类型导出 TypeScript 契约

- 状态：已采纳（2026-12-23）
- 适用范围：`src/shared/generated/`、P1 新前端、内置 AI 与外部 MCP 工具契约

## 背景

P1 的 03 文稿壳、01 精剪、内置 BYOK Agent 与 MCP 都需要消费 `ProjectView`、`SessionReview`、`GatewayRequest/Response`、`EditOp` 等结构；手写两份类型会随字段改名悄悄漂移（例如 `fadeInTick` 与 `sessionId` 命名）。

## 决策

1. 使用 `ts-rs` 12（启用 `serde-json-impl` 与 `no-serde-warnings`）在 Rust 源类型上派生 `TS`，并加 `#[ts(export)]`。派生覆盖：`ProjectV2` 及全部子结构/枚举、`ProjectView`、`TickRange`、`Warning`、`EditOp` 及辅助结构、`OpEffect`、`AppError`/`ErrorCode`、`GatewayRequest`/`GatewayResponse`、`Access`/`Origin`/`CommandSpec`、`SessionReview`/`ChangeSummary`/`SessionInfo`/`SessionState`、`HistoryStatus`、`RenderOutcome`/`ExportFormat`。
2. `.cargo/config.toml` 固定：
   - `TS_RS_EXPORT_DIR = { value = "src/shared/generated", relative = true }`
   - `TS_RS_LARGE_INT = "number"`
   `cargo test ... export_bindings` 会把每个类型写到 `src/shared/generated/<Type>.ts`，跨类型依赖自动生成 `import type`，包括 `serde_json::Value` 对应的 `serde_json/JsonValue.ts`。
3. 生成文件只读，不手改；如需改字段，改 Rust 类型后重新生成并把变更一起提交。`package.json` 增加 `verify:bindings`：重跑四个 crate 的 `export_bindings` 测试后执行 `git diff --exit-code -- src/shared/generated`。
4. ts-rs 解析 serde 属性：`camelCase` / `snake_case` / `SCREAMING_SNAKE_CASE` 重命名、内部标签 `#[serde(tag = "op")]`、`Option` 与 `skip_serializing_if` 均直接反映在 TS 中（可选字段生成 `?: T | null`）。
5. 新增依赖 `ts-rs` 只进入 `domain` / `commands` / `app` / `engine`；许可证（MIT）登记在 P0 依赖清单中（待 T0.15 汇总进第三方许可证表）。

## 后果

- 生成目录目前为 50 个 `.ts` 文件（含任务层的 `TaskKind` / `TaskStatus` / `TaskInfo`）；前端可以在 P1 直接 import 类型，不需要复制结构定义。
- `CommandSpec` 的 `&'static str` 字段在 TS 中表现为普通 `string`；命令名常量仍由运行时 `COMMAND_SPECS` 提供，P1 可按需生成字面量联合。
- 若未来某类型需要自定义 TS 形状（例如 `Ticks` 改为 branded type），在同一派生处使用 `#[ts(type = "...")]` 或 `#[ts(as = "...")]`，不改生成流程。