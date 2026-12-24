//! 外部 Agent MCP 桥：
//!
//! - `McpHandler`：与传输无关的 JSON-RPC 2.0 处理（initialize / tools/list / tools/call / ping）；
//! - `start_bridge`：仅监听 `127.0.0.1` 的 HTTP 桥，要求 `Authorization: Bearer <token>`；
//! - `clipscribe-mcp` 可执行文件：把 stdio 的 MCP 行协议代理到桌面端的本地 HTTP 桥。
//!
//! 安全边界：外部 Agent 只能调用白名单里的读取/草稿命令，不能直接 `edit.apply`、
//! `export.submit` 或改设置；`captions.export` 不允许自带 `path`。

use clipscribe_commands::command_spec;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde_json::{json, Value};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

pub const PROTOCOL_VERSION: &str = "2025-06-18";
pub const SERVER_NAME: &str = "clipscribe-mcp";
pub const MAX_BODY_BYTES: u64 = 1024 * 1024;

/// 外部 MCP 允许调用的网关命令（白名单）。高危写回命令一律不在其中。
pub const EXTERNAL_MCP_COMMANDS: &[&str] = &[
    "app.capabilities",
    "project.view",
    "project.summary",
    "captions.export",
    "history.status",
    "edit.begin",
    "edit.apply_ops",
    "edit.review",
    "edit.discard",
    "media.inspect",
    "media.filmstrip",
    "render.capture",
    "render.check",
    "highlights.suggest",
    "ai.skills",
];

pub trait CommandExecutor: Send + Sync {
    fn execute(&self, command: &str, payload: Value) -> Result<Value>;
}

impl<F> CommandExecutor for F
where
    F: Fn(&str, Value) -> Result<Value> + Send + Sync,
{
    fn execute(&self, command: &str, payload: Value) -> Result<Value> {
        self(command, payload)
    }
}

/// 检查外部 MCP 发来的命令与参数；不允许的调用返回结构化 `AppError`。
pub fn authorize_external_command(command: &str, payload: &Value) -> Result<()> {
    if !EXTERNAL_MCP_COMMANDS.contains(&command) {
        return Err(AppError::new(
            ErrorCode::UnsupportedCommand,
            format!("外部 MCP 不允许调用命令 {command}"),
        )
        .with_hint("外部 Agent 只能读取工程与起草编辑，应用/导出需要用户在界面确认"));
    }
    if !payload.is_object() && !payload.is_null() {
        return Err(AppError::invalid("payload 必须是 JSON 对象"));
    }
    if command == "captions.export" {
        if let Some(path) = payload.get("path").and_then(Value::as_str) {
            if !path.trim().is_empty() {
                return Err(AppError::new(
                    ErrorCode::PathNotAllowed,
                    "外部 MCP 调用 captions.export 时不允许写入任意路径",
                )
                .with_hint("去掉 path，直接读取返回的 content"));
            }
        }
    }
    Ok(())
}

pub struct McpHandler {
    executor: Arc<dyn CommandExecutor>,
}

impl McpHandler {
    pub fn new(executor: Arc<dyn CommandExecutor>) -> Self {
        Self { executor }
    }

    /// 处理单条 JSON-RPC 消息或批量数组；通知（无 id）返回 `None`。
    pub fn handle_json(&self, request: &Value) -> Option<Value> {
        match request {
            Value::Array(items) => {
                let responses: Vec<Value> = items
                    .iter()
                    .filter_map(|item| self.handle_single(item))
                    .collect();
                (!responses.is_empty()).then_some(Value::Array(responses))
            }
            _ => self.handle_single(request),
        }
    }

    fn handle_single(&self, request: &Value) -> Option<Value> {
        let id = request.get("id").cloned();
        let method = request.get("method").and_then(Value::as_str);
        let Some(method) = method else {
            return id.map(|id| rpc_error(id, -32600, "Invalid Request: 缺少 method"));
        };
        let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        // 通知没有 id：不需要响应体。
        if id.is_none() && method.starts_with("notifications/") {
            return None;
        }
        let id = match id {
            Some(id) => id,
            None => return None,
        };
        let response = match method {
            "initialize" => {
                let requested = params["protocolVersion"]
                    .as_str()
                    .unwrap_or(PROTOCOL_VERSION);
                json!({
                    "protocolVersion": requested,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "ClipScribe 外部剪辑桥（MCP 2.0）：用 clipscribe_capabilities 查看允许的命令，用 clipscribe_command 执行读取、草稿编辑或只读审片（render.check / media.filmstrip / render.capture）。草稿需用户在 ClipScribe 界面点击“应用”才会写回工程；外部 Agent 不能应用、导出或改设置。"
                })
            }
            "ping" => json!({}),
            "tools/list" => json!({ "tools": tool_definitions() }),
            "tools/call" => self.call_tool(&params),
            other => {
                return Some(rpc_error(
                    id,
                    -32601,
                    &format!("Method not found: {other}"),
                ))
            }
        };
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": response }))
    }

    fn call_tool(&self, params: &Value) -> Value {
        let name = params["name"].as_str().unwrap_or("");
        let arguments = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        match name {
            "clipscribe_capabilities" => {
                let mut commands = Vec::new();
                for command in EXTERNAL_MCP_COMMANDS {
                    if let Some(spec) = command_spec(command) {
                        commands.push(json!({
                            "command": spec.name,
                            "access": spec.access,
                            "description": spec.description,
                        }));
                    }
                }
                tool_ok(json!({
                    "server": SERVER_NAME,
                    "version": env!("CARGO_PKG_VERSION"),
                    "allowedCommands": commands,
                    "notes": [
                        "edit.begin → edit.apply_ops → edit.review 只会生成草稿，不会修改工程",
                        "用户在 ClipScribe 界面点击“应用”后草稿才会写回并产生 revision+1",
                        "媒体审片（只读）：render.check 检查成片黑场/静音/削波/响度与字幕溢出；media.filmstrip 抽帧联系表；render.capture 抓取工程单帧",
                        "不允许 edit.apply / export.submit / preview.prepare / settings.update / 任意写入路径"
                    ]
                }))
            }
            "clipscribe_command" => {
                let command = arguments["command"].as_str().unwrap_or("").trim().to_owned();
                if command.is_empty() {
                    return tool_error(AppError::invalid("缺少 command 字段"));
                }
                let payload = arguments
                    .get("payload")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                if let Err(err) = authorize_external_command(&command, &payload) {
                    return tool_error(err);
                }
                match self.executor.execute(&command, payload) {
                    Ok(data) => tool_ok(data),
                    Err(err) => tool_error(err),
                }
            }
            other => tool_error(
                AppError::invalid(format!("未知工具 {other}"))
                    .with_hint("可用工具：clipscribe_capabilities、clipscribe_command"),
            ),
        }
    }
}

fn tool_ok(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": false
    })
}

fn tool_error(err: AppError) -> Value {
    let payload = json!({
        "ok": false,
        "error": err,
    });
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": true
    })
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
}

fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "clipscribe_capabilities",
            "description": "列出 ClipScribe 外部 MCP 允许调用的网关命令与访问级别（只读/草稿编辑/只读审片）。",
            "annotations": {
                "title": "ClipScribe 命令白名单",
                "readOnlyHint": true,
                "destructiveHint": false,
                "openWorldHint": false
            },
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "clipscribe_command",
            "description": "执行一个 ClipScribe 网关命令。command 必须在 clipscribe_capabilities 返回的白名单内；payload 为对应命令的 JSON 参数。典型流程：project.view → edit.begin → edit.apply_ops（EditOp 数组）→ edit.review，然后提示用户在 ClipScribe 界面点击“应用”；审片用 render.check（可带 mediaPath），抽帧用 media.filmstrip / render.capture。外部 Agent 不能调用 edit.apply、export.submit 或改设置。",
            "annotations": {
                "title": "执行 ClipScribe 命令",
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "例如 project.view、edit.begin、edit.apply_ops、edit.review、render.check、media.filmstrip、render.capture" },
                    "payload": { "type": "object", "description": "命令参数对象" }
                },
                "required": ["command"]
            }
        }),
    ]
}

/// 生成一个本地桥的 Bearer Token（时间 + 进程 + 计数器混合哈希，足够本机防误连）。
pub fn generate_token() -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let counter = COUNTER.fetch_add(1, Ordering::SeqCst);
    let mut out = String::new();
    for seed in 0u64..2 {
        let mut hasher = DefaultHasher::new();
        nanos.hash(&mut hasher);
        std::process::id().hash(&mut hasher);
        counter.hash(&mut hasher);
        seed.hash(&mut hasher);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out
}

pub struct BridgeHandle {
    pub port: u16,
    pub url: String,
    pub token: String,
    shutdown: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl BridgeHandle {
    pub fn base_url(&self) -> &str {
        &self.url
    }
}

impl Drop for BridgeHandle {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn header_value<'a>(request: &'a tiny_http::Request, name: &str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str())
}

fn respond_json(request: tiny_http::Request, status: u16, body: Option<Value>) {
    let bytes = match body {
        Some(value) => value.to_string().into_bytes(),
        None => Vec::new(),
    };
    let response = tiny_http::Response::from_data(bytes).with_status_code(status);
    let response = response.with_header(
        tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..])
            .expect("static header"),
    );
    let _ = request.respond(response);
}

fn handle_http_request(handler: &McpHandler, mut request: tiny_http::Request, token: &str) {
    let method = request.method().as_str().to_ascii_uppercase();
    let path = request.url().split('?').next().unwrap_or("").to_owned();
    if path != "/mcp" && path != "/" {
        respond_json(
            request,
            404,
            Some(json!({ "error": "not_found", "message": "POST /mcp" })),
        );
        return;
    }
    // 本地桥只服务 stdio 代理等原生客户端；浏览器页面一定带 Origin，直接拒绝以防 DNS rebinding / CSRF。
    if header_value(&request, "Origin").is_some() {
        respond_json(
            request,
            403,
            Some(json!({ "error": "forbidden", "message": "不接受浏览器跨源请求" })),
        );
        return;
    }
    if method == "OPTIONS" {
        let response = tiny_http::Response::empty(204)
            .with_header(
                tiny_http::Header::from_bytes(&b"Allow"[..], &b"POST, OPTIONS"[..]).unwrap(),
            );
        let _ = request.respond(response);
        return;
    }
    if method != "POST" {
        respond_json(
            request,
            405,
            Some(json!({ "error": "method_not_allowed", "message": "仅支持 POST" })),
        );
        return;
    }
    let authorized = header_value(&request, "Authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|value| value.trim() == token)
        .unwrap_or(false);
    if !authorized {
        respond_json(
            request,
            401,
            Some(json!({ "error": "unauthorized", "message": "缺少或错误的 Bearer Token" })),
        );
        return;
    }
    let declared = request
        .body_length()
        .unwrap_or(0)
        .min(u64::MAX as usize) as u64;
    if declared > MAX_BODY_BYTES {
        respond_json(
            request,
            413,
            Some(json!({ "error": "payload_too_large", "message": "请求体超过 1 MiB" })),
        );
        return;
    }
    let mut body = String::new();
    {
        let mut reader = request.as_reader().take(MAX_BODY_BYTES + 1);
        if let Err(err) = reader.read_to_string(&mut body) {
            respond_json(
                request,
                400,
                Some(json!({ "error": "bad_request", "message": format!("读取请求体失败：{err}") })),
            );
            return;
        }
    }
    if body.len() as u64 > MAX_BODY_BYTES {
        respond_json(
            request,
            413,
            Some(json!({ "error": "payload_too_large", "message": "请求体超过 1 MiB" })),
        );
        return;
    }
    let parsed: Value = match serde_json::from_str(&body) {
        Ok(value) => value,
        Err(err) => {
            respond_json(
                request,
                400,
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Parse error: {err}") }
                })),
            );
            return;
        }
    };
    match handler.handle_json(&parsed) {
        Some(response) => respond_json(request, 200, Some(response)),
        None => respond_json(request, 202, None),
    }
}

/// 启动本地 HTTP 桥（随机端口 + Bearer Token）。
pub fn start_bridge(handler: Arc<McpHandler>) -> std::result::Result<BridgeHandle, String> {
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| format!("无法监听本地 MCP 端口：{e}"))?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|addr| addr.port())
        .ok_or_else(|| "无法获取本地 MCP 端口".to_owned())?;
    let token = generate_token();
    let shutdown = Arc::new(AtomicBool::new(false));
    let thread_shutdown = shutdown.clone();
    let thread_token = token.clone();
    let thread = std::thread::Builder::new()
        .name("clipscribe-mcp-bridge".into())
        .spawn(move || {
            while !thread_shutdown.load(Ordering::SeqCst) {
                match server.recv_timeout(Duration::from_millis(200)) {
                    Ok(Some(request)) => handle_http_request(&handler, request, &thread_token),
                    Ok(None) => {}
                    Err(_) => break,
                }
            }
        })
        .map_err(|e| format!("无法启动 MCP 桥线程：{e}"))?;
    Ok(BridgeHandle {
        port,
        url: format!("http://127.0.0.1:{port}/mcp"),
        token,
        shutdown,
        thread: Some(thread),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_commands::Access;
    use std::sync::Mutex;

    struct MockExecutor {
        calls: Mutex<Vec<(String, Value)>>,
    }

    impl CommandExecutor for MockExecutor {
        fn execute(&self, command: &str, payload: Value) -> Result<Value> {
            self.calls.lock().unwrap().push((command.to_owned(), payload.clone()));
            match command {
                "project.view" => Ok(json!({ "projectId": payload["projectId"], "revision": 2 })),
                "edit.apply_ops" => Err(AppError::invalid("bad op")),
                other => Ok(json!({ "echo": other })),
            }
        }
    }

    fn handler() -> (Arc<MockExecutor>, Arc<McpHandler>) {
        let executor = Arc::new(MockExecutor { calls: Mutex::new(vec![]) });
        let handler = Arc::new(McpHandler::new(executor.clone()));
        (executor, handler)
    }

    #[test]
    fn initialize_lists_tools_and_ignores_notifications() {
        let (_exec, handler) = handler();
        let init = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }
            }))
            .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "clipscribe-mcp");
        assert_eq!(init["result"]["capabilities"]["tools"]["listChanged"], false);
        let notification = handler.handle_json(&json!({
            "jsonrpc": "2.0", "method": "notifications/initialized"
        }));
        assert!(notification.is_none());
        let list = handler
            .handle_json(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
            .unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0]["name"], "clipscribe_capabilities");
        assert_eq!(tools[1]["name"], "clipscribe_command");
        let ping = handler
            .handle_json(&json!({ "jsonrpc": "2.0", "id": 3, "method": "ping" }))
            .unwrap();
        assert_eq!(ping["result"], json!({}));
        let missing = handler
            .handle_json(&json!({ "jsonrpc": "2.0", "id": 4, "method": "nope" }))
            .unwrap();
        assert_eq!(missing["error"]["code"], -32601);
    }

    #[test]
    fn capabilities_and_allowlist_block_high_risk_commands() {
        let (exec, handler) = handler();
        let caps = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "clipscribe_capabilities", "arguments": {} }
            }))
            .unwrap();
        assert_eq!(caps["result"]["isError"], false);
        let text = caps["result"]["content"][0]["text"].as_str().unwrap();
        let payload: Value = serde_json::from_str(text).unwrap();
        let commands: Vec<&str> = payload["allowedCommands"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["command"].as_str().unwrap())
            .collect();
        assert!(commands.contains(&"edit.apply_ops"));
        assert!(commands.contains(&"render.check"));
        assert!(commands.contains(&"media.filmstrip"));
        assert!(commands.contains(&"render.capture"));
        assert!(!commands.contains(&"edit.apply"));
        assert!(!commands.contains(&"export.submit"));
        assert!(!commands.contains(&"preview.prepare"));
        assert!(!commands.contains(&"settings.update"));

        for command in ["edit.apply", "settings.update", "export.submit", "preview.prepare", "project.open", "media.probe"] {
            let blocked = handler
                .handle_json(&json!({
                    "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                    "params": { "name": "clipscribe_command", "arguments": { "command": command, "payload": {} } }
                }))
                .unwrap();
            assert_eq!(blocked["result"]["isError"], true, "{command} should be blocked");
            assert!(blocked["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("UNSUPPORTED_COMMAND"));
        }
        assert!(exec.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn allowed_commands_execute_and_errors_are_tool_results() {
        let (exec, handler) = handler();
        let ok = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "clipscribe_command", "arguments": { "command": "project.view", "payload": { "projectId": "prj_1" } } }
            }))
            .unwrap();
        assert_eq!(ok["result"]["isError"], false);
        let text = ok["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("prj_1"));
        assert_eq!(exec.calls.lock().unwrap().len(), 1);

        let failed = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": "clipscribe_command", "arguments": { "command": "edit.apply_ops", "payload": { "sessionId": "es_1", "ops": [] } } }
            }))
            .unwrap();
        assert_eq!(failed["result"]["isError"], true);
        assert!(failed["result"]["content"][0]["text"].as_str().unwrap().contains("bad op"));

        // captions.export 不允许写任意路径
        let blocked_path = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": { "name": "clipscribe_command", "arguments": { "command": "captions.export", "payload": { "projectId": "prj_1", "path": "C:/Windows/evil.srt" } } }
            }))
            .unwrap();
        assert_eq!(blocked_path["result"]["isError"], true);
        assert!(blocked_path["result"]["content"][0]["text"].as_str().unwrap().contains("PATH_NOT_ALLOWED"));
        let allowed = handler
            .handle_json(&json!({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": { "name": "clipscribe_command", "arguments": { "command": "captions.export", "payload": { "projectId": "prj_1", "format": "aiMarkdown" } } }
            }))
            .unwrap();
        assert_eq!(allowed["result"]["isError"], false);
    }

    #[test]
    fn http_bridge_requires_token_and_serves_jsonrpc() {
        let (_exec, handler) = handler();
        let bridge = start_bridge(handler).unwrap();
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(5))
            .build();
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }).to_string();
        let unauthorized = agent
            .post(&bridge.url)
            .set("Content-Type", "application/json")
            .send_string(&body);
        match unauthorized {
            Err(ureq::Error::Status(code, _)) => assert_eq!(code, 401),
            other => panic!("expected 401, got {other:?}"),
        }
        let response = agent
            .post(&bridge.url)
            .set("Authorization", &format!("Bearer {}", bridge.token))
            .set("Content-Type", "application/json")
            .send_string(&body)
            .unwrap();
        let text = response.into_string().unwrap();
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["jsonrpc"], "2.0");
        assert_eq!(value["id"], 1);
        assert_eq!(value["result"], json!({}));
        // 错误 token
        let wrong = agent
            .post(&bridge.url)
            .set("Authorization", "Bearer wrong")
            .set("Content-Type", "application/json")
            .send_string(&body);
        match wrong {
            Err(ureq::Error::Status(code, _)) => assert_eq!(code, 401),
            other => panic!("expected 401, got {other:?}"),
        }
        // 带 Origin 的浏览器请求即使持有正确令牌也会被拒绝
        let cross_origin = agent
            .post(&bridge.url)
            .set("Authorization", &format!("Bearer {}", bridge.token))
            .set("Origin", "https://evil.example")
            .set("Content-Type", "application/json")
            .send_string(&body);
        match cross_origin {
            Err(ureq::Error::Status(code, _)) => assert_eq!(code, 403),
            other => panic!("expected 403 for cross-origin, got {other:?}"),
        }
    }

    #[test]
    fn token_is_non_trivial_and_unique() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 32);
        assert_ne!(a, b);
    }

    #[test]
    fn access_metadata_serializes_for_capabilities() {
        if let Some(spec) = command_spec("edit.begin") {
            assert_eq!(spec.access, Access::Draft);
            assert_eq!(serde_json::to_value(spec.access).unwrap(), json!("draft"));
        }
    }

    #[test]
    fn whitelist_is_minimal_and_only_contains_read_or_draft_commands() {
        assert_eq!(EXTERNAL_MCP_COMMANDS.len(), 15);
        let mut seen = std::collections::HashSet::new();
        for command in EXTERNAL_MCP_COMMANDS {
            assert!(seen.insert(*command), "duplicate MCP command {command}");
            let spec = command_spec(command).unwrap_or_else(|| panic!("MCP command {command} missing from COMMAND_SPECS"));
            // edit.discard 的元数据是 Commit，但它只丢弃外部 Agent 自己的草稿会话，不改工程；
            // 其余白名单命令必须是 Read（只读）或 Draft（只起草）。
            let allowed = matches!(spec.access, Access::Read | Access::Draft) || *command == "edit.discard";
            assert!(
                allowed,
                "MCP command {command} has forbidden access {:?}",
                spec.access
            );
        }
        assert!(!EXTERNAL_MCP_COMMANDS.contains(&"edit.apply"));
        assert!(!EXTERNAL_MCP_COMMANDS.contains(&"export.render"));
        assert!(!EXTERNAL_MCP_COMMANDS.contains(&"preview.prepare"));
        for command in ["media.filmstrip", "render.capture", "render.check", "ai.skills"] {
            assert_eq!(command_spec(command).unwrap().access, Access::Read, "{command}");
        }
        let tools = tool_definitions();
        assert_eq!(tools[0]["annotations"]["readOnlyHint"], true);
        assert_eq!(tools[1]["annotations"]["destructiveHint"], false);
    }
}