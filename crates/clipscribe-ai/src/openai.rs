//! OpenAI Chat Completions 兼容客户端（OpenAI / DeepSeek / Moonshot / Ollama / vLLM 等）。

use crate::{AiConfig, AssistantTurn, ChatClient, ChatMessage, ToolSpec};
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct OpenAiClient {
    endpoint: String,
    api_key: String,
    model: String,
    temperature: f64,
    max_tokens: u32,
    agent: ureq::Agent,
}

fn normalize_endpoint(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_owned()
    } else {
        format!("{base}/chat/completions")
    }
}

fn extract_error_message(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value["error"]["message"]
                .as_str()
                .or_else(|| value["message"].as_str())
                .or_else(|| value["error"].as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| body.trim().chars().take(300).collect())
}

impl OpenAiClient {
    pub fn new(config: &AiConfig) -> Result<Self> {
        config.validate()?;
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build();
        Ok(Self {
            endpoint: normalize_endpoint(&config.base_url),
            api_key: config.api_key.clone(),
            model: config.model.clone(),
            temperature: config.temperature,
            max_tokens: config.max_tokens,
            agent,
        })
    }
}

impl ChatClient for OpenAiClient {
    fn complete(&self, messages: &[ChatMessage], tools: &[ToolSpec]) -> Result<AssistantTurn> {
        let mut body = json!({
            "model": self.model,
            "messages": messages,
            "temperature": self.temperature,
            "stream": false,
        });
        if self.max_tokens > 0 {
            body["max_tokens"] = json!(self.max_tokens);
        }
        if !tools.is_empty() {
            body["tools"] = Value::Array(tools.iter().map(ToolSpec::wire).collect());
            body["tool_choice"] = json!("auto");
        }
        let payload = serde_json::to_string(&body)
            .map_err(|e| AppError::new(ErrorCode::Ai, format!("序列化 AI 请求失败：{e}")))?;
        let response = self
            .agent
            .post(&self.endpoint)
            .set("Authorization", &format!("Bearer {}", self.api_key))
            .set("Content-Type", "application/json")
            .set("Accept", "application/json")
            .send_string(&payload)
            .map_err(|err| match err {
                ureq::Error::Status(code, resp) => {
                    let text = resp.into_string().unwrap_or_default();
                    let detail = extract_error_message(&text);
                    let hint = match code {
                        401 | 403 => "检查 API Key 是否正确、是否有该模型权限",
                        404 => "检查 Base URL（通常以 /v1 结尾）与模型名",
                        429 => "请求过于频繁或额度不足，稍后再试",
                        _ => "检查 AI 服务地址、模型名与网络",
                    };
                    AppError::new(
                        ErrorCode::Ai,
                        format!("AI 服务返回 HTTP {code}：{detail}"),
                    )
                    .with_hint(hint)
                }
                ureq::Error::Transport(transport) => AppError::new(
                    ErrorCode::Ai,
                    format!("无法连接 AI 服务：{transport}"),
                )
                .with_hint("检查 Base URL、网络连通性或代理设置"),
            })?;
        let text = response
            .into_string()
            .map_err(|e| AppError::new(ErrorCode::Ai, format!("读取 AI 响应失败：{e}")))?;
        let value: Value = serde_json::from_str(&text).map_err(|e| {
            AppError::new(
                ErrorCode::Ai,
                format!("AI 返回了非 JSON 响应：{}（{e}）", text.chars().take(160).collect::<String>()),
            )
        })?;
        let message = &value["choices"][0]["message"];
        if message.is_null() {
            let detail = extract_error_message(&text);
            return Err(AppError::new(
                ErrorCode::Ai,
                format!("AI 响应缺少 choices[0].message：{detail}"),
            ));
        }
        let content = message["content"]
            .as_str()
            .map(str::to_owned)
            .filter(|s| !s.is_empty());
        let mut tool_calls = Vec::new();
        if let Some(items) = message["tool_calls"].as_array() {
            for item in items {
                let id = item["id"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("call_{}", tool_calls.len() + 1));
                let name = item["function"]["name"].as_str().unwrap_or("").to_owned();
                if name.is_empty() {
                    continue;
                }
                let arguments = match &item["function"]["arguments"] {
                    Value::String(text) => text.clone(),
                    Value::Null => "{}".to_owned(),
                    other => other.to_string(),
                };
                tool_calls.push(crate::WireToolCall {
                    id,
                    kind: "function".to_owned(),
                    function: crate::FunctionCall { name, arguments },
                });
            }
        }
        if content.is_none() && tool_calls.is_empty() {
            return Err(AppError::new(ErrorCode::Ai, "AI 返回了空响应"));
        }
        Ok(AssistantTurn {
            content,
            tool_calls,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::IdGen;
    use std::sync::mpsc;

    #[test]
    fn endpoint_normalization_accepts_v1_or_full_path() {
        assert_eq!(
            normalize_endpoint("https://api.openai.com/v1/"),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_endpoint("http://127.0.0.1:11434/v1/chat/completions"),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
    }

    #[test]
    fn client_rejects_invalid_configuration() {
        let bad = AiConfig {
            base_url: "file:///etc/passwd".into(),
            api_key: "sk".into(),
            model: "m".into(),
            temperature: 0.2,
            max_tokens: 512,
        };
        assert_eq!(OpenAiClient::new(&bad).unwrap_err().code, ErrorCode::InvalidArgument);
        let mut no_key = bad.clone();
        no_key.base_url = "https://api.openai.com/v1".into();
        no_key.api_key = String::new();
        assert_eq!(OpenAiClient::new(&no_key).unwrap_err().code, ErrorCode::Ai);
    }

    #[test]
    fn openai_client_roundtrips_tool_calls_against_local_mock_server() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr();
        let (tx, rx) = mpsc::channel::<String>();
        let handle = std::thread::spawn(move || {
            let request = server.recv().unwrap();
            let auth = request
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .map(|h| h.value.as_str().to_owned())
                .unwrap_or_default();
            let mut body = String::new();
            let mut request = request;
            request.as_reader().read_to_string(&mut body).unwrap();
            tx.send(format!("{auth}\n{body}")).unwrap();
            let response = tiny_http::Response::from_string(
                r#"{"choices":[{"message":{"role":"assistant","content":"先看看工程","tool_calls":[{"id":"call_1","type":"function","function":{"name":"get_project","arguments":"{\"projectId\":\"prj_1\"}"}}]}}]}"#,
            )
            .with_header(
                tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap(),
            );
            request.respond(response).unwrap();
        });
        let config = AiConfig {
            base_url: format!("http://{addr}/v1"),
            api_key: "sk-local-test".into(),
            model: "test-model".into(),
            temperature: 0.1,
            max_tokens: 512,
        };
        let client = OpenAiClient::new(&config).unwrap();
        let turn = client
            .complete(
                &[ChatMessage::user("你好")],
                &crate::tools::builtin_tools(),
            )
            .unwrap();
        let captured = rx.recv().unwrap();
        assert!(captured.starts_with("Bearer sk-local-test\n"));
        let request_json: Value =
            serde_json::from_str(captured.split_once('\n').unwrap().1).unwrap();
        assert_eq!(request_json["model"], "test-model");
        assert_eq!(request_json["messages"][0]["content"], "你好");
        assert!(request_json["tools"].as_array().unwrap().len() >= 6);
        assert_eq!(turn.content.as_deref(), Some("先看看工程"));
        assert_eq!(turn.tool_calls.len(), 1);
        assert_eq!(turn.tool_calls[0].function.name, "get_project");
        assert_eq!(turn.tool_calls[0].function.arguments, r#"{"projectId":"prj_1"}"#);
        handle.join().unwrap();
        // 让未使用的 IdGen 导入在测试里保持显式：确认测试不依赖确定性 ID。
        let _ = std::any::type_name::<dyn IdGen>();
    }
}