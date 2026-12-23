//! `clipscribe-mcp`：把 MCP 的 stdio 行协议代理到运行中的 ClipScribe 桌面端本地桥。
//!
//! 用法：
//!   CLIPSCRIBE_MCP_URL=http://127.0.0.1:PORT/mcp \
//!   CLIPSCRIBE_MCP_TOKEN=... clipscribe-mcp
//! 或：
//!   clipscribe-mcp --url http://127.0.0.1:PORT/mcp --token ...
//!
//! MCP 客户端配置示例（Claude Desktop / Codex / Cursor 等支持 stdio MCP 的客户端）：
//!   { "mcpServers": { "clipscribe": { "command": "clipscribe-mcp",
//!       "args": ["--url", "...", "--token", "..."] } } }

use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::time::Duration;

struct ProxyConfig {
    url: String,
    token: String,
}

fn parse_args() -> Result<ProxyConfig, String> {
    let mut url = std::env::var("CLIPSCRIBE_MCP_URL").ok();
    let mut token = std::env::var("CLIPSCRIBE_MCP_TOKEN").ok();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--url" => url = args.next(),
            "--token" => token = args.next(),
            "--help" | "-h" => {
                return Err("用法：clipscribe-mcp [--url <本地桥 URL>] [--token <Bearer Token>]（或设置 CLIPSCRIBE_MCP_URL / CLIPSCRIBE_MCP_TOKEN）".into());
            }
            other => return Err(format!("未知参数：{other}")),
        }
    }
    let url = url.filter(|s| !s.trim().is_empty()).ok_or("缺少 --url 或 CLIPSCRIBE_MCP_URL")?;
    let token = token.filter(|s| !s.trim().is_empty()).ok_or("缺少 --token 或 CLIPSCRIBE_MCP_TOKEN")?;
    Ok(ProxyConfig { url, token })
}

fn write_response(out: &mut impl Write, value: &Value) -> std::io::Result<()> {
    let text = serde_json::to_string(value).unwrap_or_else(|_| "{}".into());
    writeln!(out, "{text}")?;
    out.flush()
}

fn main() {
    let config = match parse_args() {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(2);
        }
    };
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout(Duration::from_secs(120))
        .build();
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(err) => {
                let _ = write_response(
                    &mut stdout,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    }),
                );
                continue;
            }
        };
        // 通知（无 id）不需要响应：转发给桌面端但不等待输出。
        let is_notification = request.get("id").is_none();
        let result = agent
            .post(&config.url)
            .set("Authorization", &format!("Bearer {}", config.token))
            .set("Content-Type", "application/json")
            .send_string(trimmed);
        match result {
            Ok(response) => {
                if is_notification {
                    continue;
                }
                let text = response.into_string().unwrap_or_default();
                if text.trim().is_empty() {
                    let _ = write_response(
                        &mut stdout,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": request.get("id").cloned().unwrap_or(Value::Null),
                            "error": { "code": -32603, "message": "ClipScribe 本地桥返回空响应（应用是否仍在运行？）" }
                        }),
                    );
                } else {
                    match serde_json::from_str::<Value>(&text) {
                        Ok(value) => {
                            let _ = write_response(&mut stdout, &value);
                        }
                        Err(_) => {
                            let _ = write_response(
                                &mut stdout,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": request.get("id").cloned().unwrap_or(Value::Null),
                                    "error": { "code": -32603, "message": "ClipScribe 本地桥返回了非 JSON 响应" }
                                }),
                            );
                        }
                    }
                }
            }
            Err(err) => {
                if is_notification {
                    continue;
                }
                let detail = match err {
                    ureq::Error::Status(code, _) => format!("ClipScribe 本地桥返回 HTTP {code}（Token 失效或应用已重启）"),
                    ureq::Error::Transport(t) => format!("无法连接 ClipScribe 本地桥：{t}"),
                };
                let _ = write_response(
                    &mut stdout,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": request.get("id").cloned().unwrap_or(Value::Null),
                        "error": { "code": -32603, "message": detail }
                    }),
                );
            }
        }
    }
}