//! 系统凭据库：AI API Key 不再写入 `settings.json`。
//!
//! - Windows：写入当前用户的 Windows Credential Manager（Generic Credential），
//!   目标名 `ClipScribe/...`，凭据持久化到本机用户配置。
//! - 非 Windows：退化为数据目录下的 `secrets.json`（仅本用户可读，Unix 权限 0600），
//!   并在文档中说明该平台差异。
//!
//! `settings.json` 里只保存 `credential:ai-api-key` 这类不透明标记，便于旧前端识别“已配置”。

use clipscribe_domain::{AppError, ErrorCode, Result};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

/// Windows 凭据库在多个线程同时写/删不同条目时偶发读到旧值，
/// 这里把本进程内的凭据库读写串行化，保证 UI 设置与 AI 调用并发时状态一致。
fn store_lock() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 写入 `settings.json` 的 AI 凭据标记（不是密钥本身）。
pub const AI_CREDENTIAL_MARKER: &str = "credential:ai-api-key";
pub const AI_KEY_TARGET: &str = "ClipScribe/ai-api-key";

pub fn save_secret(data_dir: &Path, target: &str, value: &str) -> Result<()> {
    let _guard = store_lock();
    let value = value.trim();
    if value.is_empty() {
        return platform::delete(data_dir, target);
    }
    platform::write(data_dir, target, value)
}

pub fn load_secret(data_dir: &Path, target: &str) -> Result<Option<String>> {
    let _guard = store_lock();
    platform::read(data_dir, target)
}

pub fn delete_secret(data_dir: &Path, target: &str) -> Result<()> {
    let _guard = store_lock();
    platform::delete(data_dir, target)
}

pub fn save_ai_key(data_dir: &Path, key: &str) -> Result<()> {
    save_secret(data_dir, AI_KEY_TARGET, key)
}

pub fn load_ai_key(data_dir: &Path) -> Result<Option<String>> {
    Ok(load_secret(data_dir, AI_KEY_TARGET)?
        .map(|key| key.trim().to_owned())
        .filter(|key| !key.is_empty()))
}

pub fn delete_ai_key(data_dir: &Path) -> Result<()> {
    delete_secret(data_dir, AI_KEY_TARGET)
}

#[cfg(windows)]
mod platform {
    use super::*;
    use core::ffi::c_void;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND, FILETIME};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_TYPE_GENERIC,
        CRED_PERSIST_LOCAL_MACHINE,
    };

    fn last_error(action: &str, code: u32) -> AppError {
        AppError::new(
            ErrorCode::Io,
            format!("系统凭据库{action}失败（错误码 {code}）"),
        )
    }

    fn wide(target: &str) -> Vec<u16> {
        target.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn write(_data_dir: &Path, target: &str, value: &str) -> Result<()> {
        let mut target_wide = wide(target);
        let mut blob = value.as_bytes().to_vec();
        if blob.len() > 2560 {
            return Err(AppError::invalid("API Key 过长（超过 2560 字节）"));
        }
        let credential = CREDENTIALW {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: target_wide.as_mut_ptr(),
            Comment: std::ptr::null_mut(),
            LastWritten: FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: std::ptr::null_mut(),
            UserName: std::ptr::null_mut(),
        };
        let ok = unsafe { CredWriteW(&credential, 0) };
        if ok == 0 {
            return Err(last_error("写入", unsafe { GetLastError() }));
        }
        Ok(())
    }

    pub fn read(_data_dir: &Path, target: &str) -> Result<Option<String>> {
        let target_wide = wide(target);
        let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
        let ok = unsafe {
            CredReadW(
                target_wide.as_ptr(),
                CRED_TYPE_GENERIC,
                0,
                &mut credential,
            )
        };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            if code == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err(last_error("读取", code));
        }
        let value = unsafe {
            let entry = &*credential;
            let bytes = if entry.CredentialBlobSize == 0 || entry.CredentialBlob.is_null() {
                &[][..]
            } else {
                std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                )
            };
            String::from_utf8_lossy(bytes).into_owned()
        };
        unsafe { CredFree(credential as *const c_void) };
        Ok(Some(value))
    }

    pub fn delete(_data_dir: &Path, target: &str) -> Result<()> {
        let target_wide = wide(target);
        let ok = unsafe { CredDeleteW(target_wide.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            if code != ERROR_NOT_FOUND {
                return Err(last_error("删除", code));
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    use serde_json::Value;
    use std::path::PathBuf;

    fn path(data_dir: &Path) -> PathBuf {
        data_dir.join("secrets.json")
    }

    fn load(data_dir: &Path) -> Value {
        std::fs::read_to_string(path(data_dir))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .filter(Value::is_object)
            .unwrap_or_else(|| Value::Object(Default::default()))
    }

    fn store(data_dir: &Path, value: &Value) -> Result<()> {
        let mut text = serde_json::to_string_pretty(value)
            .map_err(|e| AppError::internal(format!("序列化凭据文件失败：{e}")))?;
        text.push('\n');
        std::fs::create_dir_all(data_dir)?;
        let target = path(data_dir);
        crate::write_atomic_raw(&target, text.as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }

    pub fn write(data_dir: &Path, target: &str, value: &str) -> Result<()> {
        let mut stored = load(data_dir);
        if let Some(obj) = stored.as_object_mut() {
            obj.insert(target.to_owned(), Value::String(value.to_owned()));
        }
        store(data_dir, &stored)
    }

    pub fn read(data_dir: &Path, target: &str) -> Result<Option<String>> {
        Ok(load(data_dir)
            .get(target)
            .and_then(Value::as_str)
            .map(str::to_owned))
    }

    pub fn delete(data_dir: &Path, target: &str) -> Result<()> {
        let mut stored = load(data_dir);
        if let Some(obj) = stored.as_object_mut() {
            obj.remove(target);
        }
        if path(data_dir).exists() {
            store(data_dir, &stored)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_roundtrip_uses_system_store_and_can_be_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let target = format!("ClipScribe/test-{}", std::process::id());
        let _ = delete_secret(dir.path(), &target);
        save_secret(dir.path(), &target, "sk-test-roundtrip").unwrap();
        assert_eq!(
            load_secret(dir.path(), &target).unwrap().as_deref(),
            Some("sk-test-roundtrip")
        );
        // 覆盖更新
        save_secret(dir.path(), &target, "sk-test-updated").unwrap();
        assert_eq!(
            load_secret(dir.path(), &target).unwrap().as_deref(),
            Some("sk-test-updated")
        );
        delete_secret(dir.path(), &target).unwrap();
        assert_eq!(load_secret(dir.path(), &target).unwrap(), None);
        // 删除不存在的条目是幂等的
        delete_secret(dir.path(), &target).unwrap();
    }
}