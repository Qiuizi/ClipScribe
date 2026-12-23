//! 工程与本地数据持久化：`.clipscribe` 读写、原子保存、`.bak` 备份、v3 autosave、设置、最近项目与时钟。
//!
//! 不包含任何编辑规则；只负责安全地读写字节并返回领域类型。
//! 所有写入都先写同目录临时文件并 `sync_all`，再原子替换目标文件。

pub mod clock;
pub mod credential;
pub mod recent;
pub mod settings;

use clipscribe_domain::ids::{IdGen, ProjectId, StdIdGen, PREFIX_PROJECT};
use clipscribe_domain::invariants::ensure_valid;
use clipscribe_domain::migration::{migrate_v1_text, MigrationContext};
use clipscribe_domain::project::ProjectV2;
use clipscribe_domain::view::ProjectView;
use clipscribe_domain::warning::Warning;
use clipscribe_domain::{AppError, ErrorCode, Result};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// 新版自动保存相对应用数据目录的位置，避免覆盖旧界面的 `draft.clipscribe`。
pub const V3_AUTOSAVE_DIR: &str = "v3/autosave";

/// 单个项目文件最大读取体积（64 MiB），防止误选大文件拖垮进程。
pub const MAX_PROJECT_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct LoadedProject {
    pub project: ProjectV2,
    /// 迁移警告 + 当前工程视图警告（去重）。
    pub warnings: Vec<Warning>,
    /// 从旧版本迁移时记录原版本号；原生 v2 为 `None`。
    pub migrated_from: Option<u32>,
    pub path: PathBuf,
}

/// 原子保存 v2 项目。写入前校验不变量；覆盖已有文件前会把旧内容备份到 `<路径>.bak`。
pub fn save_project_atomic(path: &Path, project: &ProjectV2) -> Result<()> {
    ensure_valid(project)?;
    let mut bytes = serde_json::to_vec_pretty(project)?;
    bytes.push(b'\n');
    let parent = parent_dir(path);
    fs::create_dir_all(parent)?;

    if path.exists() {
        let backup = backup_path(path);
        let existing = fs::read(path)?;
        if existing != bytes {
            write_atomic_raw(&backup, &existing)?;
        }
    }
    write_atomic_raw(path, &bytes)?;
    Ok(())
}

/// 读取任意版本（v1 或 v2）的 ClipScribe 项目文件；v1 会按领域规则迁移成 v2。
pub fn load_project_file(path: &Path, default_name: Option<&str>) -> Result<LoadedProject> {
    let meta = fs::metadata(path)?;
    if meta.len() > MAX_PROJECT_BYTES {
        return Err(AppError::invalid(format!(
            "项目文件过大（{} 字节），超过上限 {MAX_PROJECT_BYTES}",
            meta.len()
        )));
    }
    let bytes = fs::read(path)?;
    let text = String::from_utf8(bytes).map_err(|_| AppError::invalid("项目文件不是有效的 UTF-8 文本"))?;
    let clean = text.trim_start_matches('\u{feff}');
    let value: Value = serde_json::from_str(clean)
        .map_err(|e| AppError::invalid(format!("项目文件不是有效的 JSON：{e}")))?;

    let schema_version = value.get("schemaVersion").and_then(Value::as_u64);
    let legacy_version = value.get("version").and_then(Value::as_u64);

    if schema_version == Some(2) {
        let project: ProjectV2 = serde_json::from_value(value)
            .map_err(|e| AppError::invalid(format!("v2 项目文件格式不正确：{e}")))?;
        ensure_valid(&project)?;
        let warnings = dedupe_warnings(ProjectView::from_project(&project).warnings);
        Ok(LoadedProject {
            project,
            warnings,
            migrated_from: None,
            path: path.to_path_buf(),
        })
    } else if legacy_version == Some(1) {
        let id_gen = StdIdGen::new();
        let project_id = ProjectId::new(id_gen.next(PREFIX_PROJECT));
        let name = default_name
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| name_from_path(path));
        let ctx = MigrationContext {
            project_id,
            name: Some(name),
            now: clock::utc_now_iso8601(),
            id_gen: &id_gen,
        };
        let outcome = migrate_v1_text(clean, &ctx)?;
        ensure_valid(&outcome.project)?;
        let mut warnings = outcome.warnings;
        warnings.extend(ProjectView::from_project(&outcome.project).warnings);
        Ok(LoadedProject {
            project: outcome.project,
            warnings: dedupe_warnings(warnings),
            migrated_from: Some(1),
            path: path.to_path_buf(),
        })
    } else {
        Err(AppError::invalid("无法识别的项目格式或版本")
            .with_hint("仅支持 ClipScribe v1 与 v2 项目文件"))
    }
}

/// 覆盖保存前的备份文件路径：`<原路径>.bak`。
pub fn backup_path(path: &Path) -> PathBuf {
    let mut raw = path.as_os_str().to_os_string();
    raw.push(".bak");
    PathBuf::from(raw)
}

/// 自动保存保留的滚动份数（当前 + 两份历史）。
pub const AUTOSAVE_KEEP: usize = 3;

/// 自动保存文件路径，位于 `<data_dir>/v3/autosave/<projectId>.json`（最新一份）。
pub fn autosave_path(data_dir: &Path, project_id: &ProjectId) -> PathBuf {
    autosave_slot_path(data_dir, project_id, 0)
}

/// 滚动槽位路径：slot 0 为 `<id>.json`，slot 1/2 为 `<id>.1.json` / `<id>.2.json`。
pub fn autosave_slot_path(data_dir: &Path, project_id: &ProjectId, slot: usize) -> PathBuf {
    let stem = sanitize_file_component(project_id.as_str());
    let file = if slot == 0 {
        format!("{stem}.json")
    } else {
        format!("{stem}.{slot}.json")
    };
    data_dir.join(V3_AUTOSAVE_DIR).join(file)
}

/// 写入自动保存（紧凑 JSON，不生成 `.bak`）；旧版本依次滚动为 `.1.json`、`.2.json`，最多保留 3 份。
pub fn write_autosave(data_dir: &Path, project: &ProjectV2) -> Result<PathBuf> {
    ensure_valid(project)?;
    let path = autosave_path(data_dir, &project.project_id);
    let bytes = serde_json::to_vec(project)?;
    let parent = path.parent().expect("autosave path has parent");
    fs::create_dir_all(parent)?;

    let slot = |n: usize| autosave_slot_path(data_dir, &project.project_id, n);
    let newest = slot(0);
    let oldest = slot(AUTOSAVE_KEEP - 1);
    if newest.exists() {
        // 2 -> 丢弃，1 -> 2，0 -> 1，随后写入新的 0。
        if oldest.exists() {
            fs::remove_file(oldest)?;
        }
        for n in (1..AUTOSAVE_KEEP - 1).rev() {
            let from = slot(n);
            let to = slot(n + 1);
            if from.exists() {
                if to.exists() {
                    fs::remove_file(&to)?;
                }
                fs::rename(&from, &to)?;
            }
        }
        let to_one = slot(1);
        if to_one.exists() {
            fs::remove_file(&to_one)?;
        }
        fs::rename(&newest, &to_one)?;
    }
    // 写到最新槽位（用临时文件 + 原子替换，不打乱前面的滚动顺序）。
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| AppError::new(ErrorCode::Io, format!("创建临时文件失败：{e}")))?;
    temp.write_all(&bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(&path).map_err(|e| {
        AppError::new(ErrorCode::Io, format!("原子替换文件失败：{}", e.error))
    })?;
    Ok(path)
}

/// 读取自动保存：按最新→较旧顺序尝试 3 个滚动槽位；跳过损坏槽位，全部损坏才报错。
pub fn load_autosave(data_dir: &Path, project_id: &ProjectId) -> Result<Option<ProjectV2>> {
    let mut any_exists = false;
    let mut last_error: Option<AppError> = None;
    for slot in 0..AUTOSAVE_KEEP {
        let path = autosave_slot_path(data_dir, project_id, slot);
        if !path.exists() {
            continue;
        }
        any_exists = true;
        let parsed = (|| -> Result<ProjectV2> {
            let bytes = fs::read(&path)?;
            if bytes.len() as u64 > MAX_PROJECT_BYTES {
                return Err(AppError::invalid("自动保存文件过大"));
            }
            let project: ProjectV2 = serde_json::from_slice(&bytes)
                .map_err(|e| AppError::invalid(format!("自动保存文件损坏：{e}")))?;
            ensure_valid(&project)?;
            Ok(project)
        })();
        match parsed {
            Ok(project) => return Ok(Some(project)),
            Err(e) => last_error = Some(e),
        }
    }
    if !any_exists {
        return Ok(None);
    }
    Err(last_error.unwrap_or_else(|| AppError::invalid("自动保存文件损坏")))
}

/// 删除全部自动保存槽位；文件本来不存在也视为成功。
pub fn clear_autosave(data_dir: &Path, project_id: &ProjectId) -> Result<()> {
    for slot in 0..AUTOSAVE_KEEP {
        let path = autosave_slot_path(data_dir, project_id, slot);
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(AppError::new(
                    ErrorCode::Io,
                    format!("删除自动保存失败：{e}"),
                ))
            }
        }
    }
    Ok(())
}

fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    }
}

pub(crate) fn write_atomic_raw(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = parent_dir(path);
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| AppError::new(ErrorCode::Io, format!("创建临时文件失败：{e}")))?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| {
        AppError::new(ErrorCode::Io, format!("原子替换文件失败：{}", e.error))
    })?;
    Ok(())
}

fn sanitize_file_component(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "_".to_owned()
    } else {
        cleaned
    }
}

fn name_from_path(path: &Path) -> String {
    let mut stem = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned();
    if let Some(stripped) = stem.strip_suffix(".json") {
        stem = stripped.to_owned();
    }
    if let Some(stripped) = stem.strip_suffix(".clipscribe") {
        stem = stripped.to_owned();
    }
    let stem = stem.trim();
    if stem.is_empty() {
        "未命名项目".to_owned()
    } else {
        stem.to_owned()
    }
}

fn dedupe_warnings(warnings: Vec<Warning>) -> Vec<Warning> {
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut out = Vec::with_capacity(warnings.len());
    for w in warnings {
        if seen.insert((w.code.clone(), w.message.clone())) {
            out.push(w);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use clipscribe_domain::ids::{CaptionId, ClipId, SourceId, TrackId};
    use clipscribe_domain::project::{
        Aspect, Caption, CaptionSource, CaptionStyle, Clip, ProjectSettings, Quality, Source,
        SourceFingerprint, SourceMedia, TrackKind,
    };
    use clipscribe_domain::time::{from_secs_f64, TICKS_PER_SECOND};
    use serde_json::json;

    fn sec(n: f64) -> i64 {
        from_secs_f64(n).unwrap()
    }

    fn sample_project(id: &str, name: &str) -> ProjectV2 {
        let source_id = SourceId::new("src_1");
        let mut p = ProjectV2::empty(ProjectId::new(id), name, "2026-12-23T00:00:00Z");
        p.revision = 3;
        p.sources.push(Source {
            id: source_id.clone(),
            path: "D:/media/road.mp4".into(),
            fingerprint: SourceFingerprint::default(),
            media: Some(SourceMedia::duration_only(sec(6.0))),
            legacy_detail: Some(json!({"desc": "旧详情"})),
        });
        let v1 = Clip {
            id: ClipId::new("clp_1"),
            source_id: source_id.clone(),
            source_in_tick: 0,
            source_out_tick: sec(3.0),
            timeline_start_tick: 0,
            speed: 1.0,
            volume: 1.0,
            link_group: Some("lg_1".into()),
            enabled: true,
            audio_fade_in_tick: 0,
            audio_fade_out_tick: 0,
            overlay: None,
        };
        let mut a1 = v1.clone();
        a1.id = ClipId::new("clp_2");
        p.tracks[0].clips = vec![v1];
        p.tracks[1].clips = vec![a1];
        p.captions.push(Caption {
            id: CaptionId::new("cap_1"),
            start_tick: sec(0.5),
            end_tick: sec(2.0),
            text: "测试字幕".into(),
            source: CaptionSource::Manual,
            sentence_id: None,
        });
        p.settings.aspect = Aspect::Vertical;
        p.settings.quality = Quality::High;
        p.caption_style = CaptionStyle::default();
        p
    }

    #[test]
    fn save_then_load_roundtrip_is_identical() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("demo.clipscribe.json");
        let project = sample_project("prj_roundtrip", "往返测试");
        save_project_atomic(&path, &project).unwrap();
        assert!(path.exists());

        let loaded = load_project_file(&path, None).unwrap();
        assert_eq!(loaded.project, project);
        assert_eq!(loaded.migrated_from, None);
        assert_eq!(loaded.project.revision, 3);
        assert_eq!(loaded.project.settings.aspect, Aspect::Vertical);
        assert!(loaded.warnings.is_empty(), "warnings: {:?}", loaded.warnings);
    }

    #[test]
    fn second_save_creates_backup_of_previous_content_and_invalid_save_keeps_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("demo.clipscribe.json");
        let mut project = sample_project("prj_bak", "备份测试");
        save_project_atomic(&path, &project).unwrap();
        let first_bytes = fs::read(&path).unwrap();

        project.name = "第二版".into();
        save_project_atomic(&path, &project).unwrap();
        let backup = backup_path(&path);
        assert!(backup.exists());
        assert_eq!(fs::read(&backup).unwrap(), first_bytes);
        assert_eq!(load_project_file(&path, None).unwrap().project.name, "第二版");

        let current_bytes = fs::read(&path).unwrap();
        project.tracks[0].clips[0].speed = 5.0; // 非法，超出 0.25–3.0
        let err = save_project_atomic(&path, &project).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvariantViolation);
        assert_eq!(fs::read(&path).unwrap(), current_bytes, "非法保存不得破坏已有项目");
    }

    #[test]
    fn loads_v1_file_and_migrates_with_name_from_filename() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("旅行短片.clipscribe.json");
        let v1 = json!({
            "app": "ClipScribe",
            "version": 1,
            "source": { "path": "D:/media/a.mp4", "duration": 10.0 },
            "segments": [
                { "id": "s1", "start": 0.0, "end": 4.0 },
                { "id": "s2", "start": 6.0, "end": 10.0 }
            ],
            "clip": { "aspect": "vertical", "speed": 1.0, "quality": "high", "blurredBackground": true },
            "subtitles": [
                { "index": 1, "start": 0.5, "end": 2.0, "text": "第一句" },
                { "index": 2, "start": 7.0, "end": 8.0, "text": "第二句" }
            ]
        });
        fs::write(&path, serde_json::to_vec(&v1).unwrap()).unwrap();

        let loaded = load_project_file(&path, None).unwrap();
        assert_eq!(loaded.migrated_from, Some(1));
        assert_eq!(loaded.project.name, "旅行短片");
        assert_eq!(loaded.project.schema_version, 2);
        assert_eq!(loaded.project.tracks[0].clips.len(), 2);
        assert_eq!(loaded.project.tracks[1].clips.len(), 2);
        assert_eq!(loaded.project.captions.len(), 2);
        assert_eq!(loaded.project.settings.aspect, Aspect::Vertical);
        assert!(loaded.project.settings.blurred_background);
        assert!(loaded.project.project_id.as_str().starts_with("prj_"));
        let mut saved = loaded.project.clone();
        saved.revision = 1;
        let saved_path = dir.path().join("out.clipscribe.json");
        save_project_atomic(&saved_path, &saved).unwrap();
        let again = load_project_file(&saved_path, None).unwrap();
        assert_eq!(again.migrated_from, None);
        assert_eq!(again.project.schema_version, 2);
        assert_eq!(again.project.captions.len(), 2);
    }

    #[test]
    fn load_rejects_garbage_and_unknown_versions() {
        let dir = tempfile::tempdir().unwrap();
        let garbage = dir.path().join("garbage.json");
        fs::write(&garbage, b"{not json").unwrap();
        assert_eq!(
            load_project_file(&garbage, None).unwrap_err().code,
            ErrorCode::InvalidArgument
        );

        let unknown = dir.path().join("v9.json");
        fs::write(&unknown, br#"{"app":"ClipScribe","version":9}"#).unwrap();
        let err = load_project_file(&unknown, None).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
        assert!(err.hint.is_some());

        let wrong_app = dir.path().join("other.json");
        fs::write(
            &wrong_app,
            br#"{"app":"Other","schemaVersion":2,"projectId":"p"}"#,
        )
        .unwrap();
        assert!(load_project_file(&wrong_app, None).is_err());

        let missing = dir.path().join("none.json");
        assert_eq!(
            load_project_file(&missing, None).unwrap_err().code,
            ErrorCode::Io
        );
    }

    #[test]
    fn autosave_lives_in_v3_dir_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let project = sample_project("prj_auto/1", "自动保存");
        let path = write_autosave(dir.path(), &project).unwrap();
        let expected_dir = dir.path().join("v3").join("autosave");
        assert_eq!(path.parent().unwrap(), expected_dir);
        assert!(path.file_name().unwrap().to_str().unwrap().ends_with(".json"));
        assert!(!path.to_string_lossy().contains("draft.clipscribe"));

        let loaded = load_autosave(dir.path(), &project.project_id).unwrap().unwrap();
        assert_eq!(loaded, project);
        clear_autosave(dir.path(), &project.project_id).unwrap();
        assert!(load_autosave(dir.path(), &project.project_id).unwrap().is_none());
        // 再次清理不存在文件也成功
        clear_autosave(dir.path(), &project.project_id).unwrap();
    }

    #[test]
    fn corrupted_autosave_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let id = ProjectId::new("prj_bad");
        let path = autosave_path(dir.path(), &id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"broken").unwrap();
        let err = load_autosave(dir.path(), &id).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn autosave_keeps_three_rolling_slots_and_falls_back_when_latest_is_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let id = ProjectId::new("prj_roll");
        let mut latest = sample_project("prj_roll", "v1");
        for rev in 1..=4u64 {
            latest.revision = rev;
            write_autosave(dir.path(), &latest).unwrap();
        }
        assert!(autosave_slot_path(dir.path(), &id, 0).exists());
        assert!(autosave_slot_path(dir.path(), &id, 1).exists());
        assert!(autosave_slot_path(dir.path(), &id, 2).exists());
        assert!(!autosave_slot_path(dir.path(), &id, 3).exists());
        let loaded = load_autosave(dir.path(), &id).unwrap().unwrap();
        assert_eq!(loaded.revision, 4);

        // 最新槽位损坏 → 自动回退到上一份（rev 3），不丢工作
        fs::write(autosave_slot_path(dir.path(), &id, 0), b"{broken").unwrap();
        let fallback = load_autosave(dir.path(), &id).unwrap().unwrap();
        assert_eq!(fallback.revision, 3);
        // 全部损坏 → 报错
        fs::write(autosave_slot_path(dir.path(), &id, 1), b"{broken").unwrap();
        fs::write(autosave_slot_path(dir.path(), &id, 2), b"{broken").unwrap();
        assert!(load_autosave(dir.path(), &id).is_err());

        clear_autosave(dir.path(), &id).unwrap();
        assert!(!autosave_slot_path(dir.path(), &id, 0).exists());
        assert!(!autosave_slot_path(dir.path(), &id, 1).exists());
        assert!(!autosave_slot_path(dir.path(), &id, 2).exists());
    }

    #[test]
    fn autosave_path_sanitizes_project_id() {
        let dir = Path::new("/tmp/data");
        let path = autosave_path(dir, &ProjectId::new("../evil\\id"));
        let name = path.file_name().unwrap().to_str().unwrap();
        assert!(!name.contains('/'), "name={name}");
        assert!(!name.contains('\\'), "name={name}");
        assert_eq!(path.parent().unwrap().file_name().unwrap(), "autosave");
        // v1 常量相关的回归保护
        assert_eq!(TICKS_PER_SECOND, 254_016_000);
        let _ = TrackId::new("v1");
        let _ = TrackKind::Video;
        let _ = ProjectSettings::default();
    }
}