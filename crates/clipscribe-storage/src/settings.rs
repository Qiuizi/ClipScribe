//! 应用设置：兼容旧 Electron/Rust Preview 的 `settings.json` 键，提供补丁更新与密钥脱敏。
//!
//! P0 只持久化非密钥字段；已有旧文件中的 `protected:` 密文原样保留但绝不回传渲染进程，
//! 新的明文 API Key 一律拒绝写入（P1 接系统凭据库后再支持保存）。

use super::credential::AI_CREDENTIAL_MARKER;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// 旧前端用来表示“已有密钥”的占位符；读写时都不把它当作真实密钥。
pub const KEY_PLACEHOLDER: &str = "••••••••";

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("settings.json")
}

pub fn default_settings() -> Value {
    json!({
        "asrEngine": "cpp",
        "pythonPath": "",
        "modelPath": "",
        "model": "",
        "outputDir": "",
        "folder": "",
        "ffmpegPath": "",
        "ai": {
            "apiKey": "",
            "baseUrl": "",
            "model": "",
            "temperature": 0.7,
            "maxTokens": 4096
        },
        "browserEngine": "auto",
        "linkCookies": { "mode": "none", "browser": "firefox", "file": "" },
        "checkUpdates": false
    })
}

fn non_empty_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn merge_known(target: &mut Map<String, Value>, source: &Map<String, Value>) {
    for (key, value) in source {
        match key.as_str() {
            "ai" | "linkCookies" => {
                if let (Some(dst), Some(src)) = (
                    target.get_mut(key).and_then(Value::as_object_mut),
                    value.as_object(),
                ) {
                    for (k, v) in src {
                        dst.insert(k.clone(), v.clone());
                    }
                } else {
                    target.insert(key.clone(), value.clone());
                }
            }
            "deepseek" => {}
            _ => {
                target.insert(key.clone(), value.clone());
            }
        }
    }
}

/// 把任意来源（旧文件、默认值、旧 Rust 键）归一化为完整设置对象：
/// - `deepseek` 兼容迁移到 `ai`；
/// - `model` ↔ `modelPath`、`folder` ↔ `outputDir` 双向同步，旧命令与旧前端都可继续读取。
pub fn normalize(raw: Value) -> Value {
    let mut out = default_settings();
    if let Value::Object(mut map) = raw {
        if !map.contains_key("ai") {
            if let Some(deepseek) = map.remove("deepseek") {
                map.insert("ai".into(), deepseek);
            }
        } else {
            map.remove("deepseek");
        }
        if let Some(target) = out.as_object_mut() {
            merge_known(target, &map);
        }
    }
    let model = non_empty_str(out.get("modelPath"))
        .or_else(|| non_empty_str(out.get("model")))
        .unwrap_or_default();
    let folder = non_empty_str(out.get("outputDir"))
        .or_else(|| non_empty_str(out.get("folder")))
        .unwrap_or_default();
    if let Some(obj) = out.as_object_mut() {
        obj.insert("model".into(), json!(model));
        obj.insert("modelPath".into(), json!(model));
        obj.insert("folder".into(), json!(folder));
        obj.insert("outputDir".into(), json!(folder));
    }
    out
}

/// 读取设置文件（不存在或损坏时返回默认值，不抛错打断旧前端）。
pub fn load_raw(path: &Path) -> Value {
    let raw = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or(Value::Null);
    normalize(raw)
}

/// 给前端/网关返回的脱敏视图：`ai.apiKey` 只保留占位符，并附带 `hasApiKey`。
pub fn editor_view(raw: &Value) -> Value {
    let mut view = normalize(raw.clone());
    let has_key = view["ai"]["apiKey"]
        .as_str()
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    if let Some(obj) = view.as_object_mut() {
        obj.insert("hasApiKey".into(), json!(has_key));
        if let Some(ai) = obj.get_mut("ai").and_then(Value::as_object_mut) {
            ai.insert(
                "apiKey".into(),
                json!(if has_key { KEY_PLACEHOLDER } else { "" }),
            );
        }
    }
    view
}

fn is_secret_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower == "apikey"
        || lower == "api_key"
        || lower == "secret"
        || lower == "password"
        || lower == "token"
        || lower.ends_with("secret")
        || lower.ends_with("_token")
        || lower.ends_with("-token")
}

fn apply_patch(target: &mut Value, patch: &Value, path: &str) -> Result<()> {
    let Some(patch_obj) = patch.as_object() else {
        return Err(AppError::invalid(format!(
            "设置补丁在 {path} 处必须是对象"
        )));
    };
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    let target_obj = target.as_object_mut().expect("object ensured");
    for (key, value) in patch_obj {
        let child_path = if path.is_empty() {
            key.clone()
        } else {
            format!("{path}.{key}")
        };
        if is_secret_key(key) {
            if key.eq_ignore_ascii_case("apiKey") && path == "ai" {
                match value.as_str() {
                    Some(KEY_PLACEHOLDER) => continue, // 未修改密钥，保留原值
                    Some("") => {
                        target_obj.insert(key.clone(), json!(""));
                        continue;
                    }
                    Some(AI_CREDENTIAL_MARKER) => {
                        target_obj.insert(key.clone(), json!(AI_CREDENTIAL_MARKER));
                        continue;
                    }
                    None if value.is_null() => {
                        target_obj.insert(key.clone(), json!(""));
                        continue;
                    }
                    _ => {
                        return Err(AppError::invalid(
                            "不支持把明文 API Key 写入设置文件",
                        )
                        .with_hint("请调用 settings.update：桌面端会先把密钥存入系统凭据库"))
                    }
                }
            }
            // 其他密钥类字段：只在显式清空时允许，绝不写入明文。
            if value.is_null() || value.as_str() == Some("") {
                target_obj.insert(key.clone(), json!(""));
                continue;
            }
            return Err(AppError::invalid(format!(
                "设置字段 {child_path} 属于密钥，P0 不支持写入"
            )));
        }
        if let Some(existing) = target_obj.get_mut(key) {
            if existing.is_object() && value.is_object() {
                apply_patch(existing, value, &child_path)?;
                continue;
            }
            // ai.apiKey 之类的旧别名：顶层 "deepseek" 也按 ai 合并
            if key == "deepseek" {
                continue;
            }
        }
        if key == "deepseek" {
            if let Some(ai) = target_obj.get_mut("ai") {
                if ai.is_object() && value.is_object() {
                    apply_patch(ai, value, "ai")?;
                }
            }
            continue;
        }
        let stored = if value.is_object() {
            // 目标里还没有这个对象时同样要递归校验，避免把嵌套明文密钥直接带进文件。
            let mut fresh = Value::Object(Map::new());
            apply_patch(&mut fresh, value, &child_path)?;
            fresh
        } else {
            value.clone()
        };
        target_obj.insert(key.clone(), stored);
    }
    Ok(())
}

/// 把补丁合并进已有设置并原子写盘，返回归一化后的原始设置（含未改动的旧密文）。
pub fn update_file(path: &Path, patch: Value) -> Result<Value> {
    if !patch.is_object() {
        return Err(AppError::invalid("设置补丁必须是 JSON 对象"));
    }
    let current = load_raw(path);
    let mut next = current.clone();
    apply_patch(&mut next, &patch, "")?;
    // 旧键 model/folder 与新键 modelPath/outputDir 双向同步：显式清空新键时不能被旧键“拉回来”。
    if let (Some(patch_obj), Some(next_obj)) = (patch.as_object(), next.as_object_mut()) {
        for (new_key, old_key) in [
            ("modelPath", "model"),
            ("model", "modelPath"),
            ("outputDir", "folder"),
            ("folder", "outputDir"),
        ] {
            if let Some(value) = patch_obj.get(new_key) {
                if !patch_obj.contains_key(old_key) {
                    next_obj.insert(old_key.to_owned(), value.clone());
                }
            }
        }
    }
    let next = normalize(next);
    // normalize 会同步 model/modelPath、folder/outputDir；保留 ai.apiKey 原值（包括旧密文）。
    let mut text = serde_json::to_string_pretty(&next)
        .map_err(|e| AppError::new(ErrorCode::Internal, format!("序列化设置失败：{e}")))?;
    text.push('\n');
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    crate::write_atomic_raw(path, text.as_bytes())?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_cover_legacy_and_new_keys() {
        let value = default_settings();
        assert_eq!(value["asrEngine"], "cpp");
        assert_eq!(value["outputDir"], "");
        assert_eq!(value["ai"]["temperature"], 0.7);
        assert_eq!(value["linkCookies"]["browser"], "firefox");
    }

    #[test]
    fn normalize_migrates_deepseek_and_legacy_aliases() {
        let raw = json!({
            "deepseek": { "baseUrl": "https://api.deepseek.com", "model": "deepseek-chat" },
            "model": "D:/models/ggml-base.bin",
            "folder": "D:/out"
        });
        let norm = normalize(raw);
        assert_eq!(norm["ai"]["baseUrl"], "https://api.deepseek.com");
        assert_eq!(norm["modelPath"], "D:/models/ggml-base.bin");
        assert_eq!(norm["model"], "D:/models/ggml-base.bin");
        assert_eq!(norm["outputDir"], "D:/out");
        assert_eq!(norm["folder"], "D:/out");
        assert!(norm.get("deepseek").is_none());
    }

    #[test]
    fn update_persists_patches_and_masks_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let updated = update_file(
            &path,
            json!({
                "modelPath": "D:/models/ggml-small.bin",
                "ai": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "qwen" },
                "linkCookies": { "mode": "firefox" }
            }),
        )
        .unwrap();
        assert_eq!(updated["model"], "D:/models/ggml-small.bin");
        assert_eq!(updated["ai"]["model"], "qwen");
        let raw = load_raw(&path);
        assert_eq!(raw["outputDir"], "");
        // 显式清空 modelPath 时，旧键 model 也要同步清空，避免回退到旧值。
        let cleared = update_file(&path, json!({ "modelPath": "", "outputDir": "D:/out" })).unwrap();
        assert_eq!(cleared["modelPath"], "");
        assert_eq!(cleared["model"], "");
        assert_eq!(cleared["folder"], "D:/out");
        let view = editor_view(&raw);
        assert_eq!(view["ai"]["apiKey"], "");
        assert_eq!(view["hasApiKey"], false);
    }

    #[test]
    fn plaintext_api_keys_are_rejected_but_existing_opaque_key_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let err = update_file(&path, json!({ "ai": { "apiKey": "sk-live-secret" } })).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
        assert!(!path.exists(), "rejected patch must not create the file");

        std::fs::write(
            &path,
            serde_json::to_string(&json!({
                "ai": { "apiKey": "protected:QUJD" }
            }))
            .unwrap(),
        )
        .unwrap();
        let view = editor_view(&load_raw(&path));
        assert_eq!(view["ai"]["apiKey"], KEY_PLACEHOLDER);
        assert_eq!(view["hasApiKey"], true);
        // 回传占位符视为未修改，不覆盖磁盘上的旧密文
        update_file(&path, json!({ "ai": { "apiKey": KEY_PLACEHOLDER, "model": "m2" } })).unwrap();
        let raw = load_raw(&path);
        assert_eq!(raw["ai"]["apiKey"], "protected:QUJD");
        assert_eq!(raw["ai"]["model"], "m2");
        let on_disk = std::fs::read_to_string(&path).unwrap();
        assert!(!on_disk.contains("sk-live-secret"));
    }

    #[test]
    fn nested_secret_fields_are_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let err = update_file(&path, json!({ "v3": { "provider": { "apiKey": "plain" } } })).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
        let err = update_file(&path, json!({ "password": "x" })).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
    }
}