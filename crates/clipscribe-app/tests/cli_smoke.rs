//! `clipscribe` CLI 冒烟测试：确认无界面入口复用统一命令网关，并能在有 FFmpeg 时跑通示例工程。

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

fn cli(args: &[&str]) -> (bool, Value) {
    let output = Command::new(env!("CARGO_BIN_EXE_clipscribe"))
        .args(args)
        .output()
        .expect("run clipscribe cli");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let parsed: Value = serde_json::from_str(&stdout).unwrap_or_else(|err| {
        panic!("CLI output is not JSON: {err}\nstdout: {stdout}\nstderr: {}", String::from_utf8_lossy(&output.stderr))
    });
    (output.status.success(), parsed)
}

fn find_ffmpeg() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("CLIPSCRIBE_TEST_FFMPEG") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo = manifest_dir.parent()?.parent()?;
    for rel in ["resources/ffmpeg/ffmpeg.exe", "resources/ffmpeg/ffmpeg"] {
        let candidate = repo.join(rel);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[test]
fn cli_exposes_capabilities_and_skills_with_custom_dir() {
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().to_string_lossy().into_owned();
    let (ok, response) = cli(&["--compact", "--data-dir", &data_dir, "capabilities"]);
    assert!(ok, "{response}");
    assert_eq!(response["ok"], true);
    let commands = response["data"]["commands"].as_array().unwrap();
    assert!(commands.iter().any(|c| c["name"] == "preview.prepare"));
    assert!(commands.iter().any(|c| c["name"] == "render.check"));

    let skills_dir = tmp.path().join("skills");
    std::fs::create_dir_all(&skills_dir).unwrap();
    std::fs::write(
        skills_dir.join("cli-custom.SKILL.md"),
        "---\nid: cli-custom\nname: 命令行技能\nicon: 🧪\ndescription: 测试自定义目录\n---\n先用 project.summary 和 captions.export 读工程，再用 edit.begin 与 edit.apply_ops 起草删减，最后用 edit.review 核对，不要直接导出。\n",
    )
    .unwrap();
    let (ok, response) = cli(&["--compact", "--data-dir", &data_dir, "skills"]);
    assert!(ok, "{response}");
    assert_eq!(response["data"]["builtinCount"], 8);
    assert_eq!(response["data"]["customCount"], 1);
    assert_eq!(response["data"]["skills"].as_array().unwrap().len(), 9);
    assert!(response["data"]["skills"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["id"] == "cli-custom" && s["name"] == "命令行技能"));
}

#[test]
fn cli_samples_project_headless_and_runs_preview_and_check() {
    let Some(ffmpeg) = find_ffmpeg() else {
        eprintln!("skip: ffmpeg not found");
        return;
    };
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().to_string_lossy().into_owned();
    let ffmpeg_text = ffmpeg.to_string_lossy().into_owned();
    let (ok, response) = cli(&[
        "--compact",
        "--data-dir",
        &data_dir,
        "--ffmpeg",
        &ffmpeg_text,
        "sample",
    ]);
    assert!(ok, "{response}");
    assert_eq!(response["data"]["previewPlanOk"], true);
    assert_eq!(response["data"]["reviewOk"], true);
    let project_id = response["data"]["sample"]["projectId"].as_str().unwrap().to_owned();
    let project_path = response["data"]["sample"]["filePath"].as_str().unwrap().to_owned();
    assert!(Path::new(&project_path).is_file());
    assert!(response["data"]["previewPlan"]["videoLayers"].as_array().unwrap().len() >= 1);
    assert!(response["data"]["review"]["passed"].is_boolean());

    let (ok, preview) = cli(&[
        "--compact",
        "--data-dir",
        &data_dir,
        "--ffmpeg",
        &ffmpeg_text,
        "--project-file",
        &project_path,
        "preview",
        "--tick",
        "0",
    ]);
    assert!(ok, "{preview}");
    assert_eq!(preview["data"]["mode"], "proxy");
    assert_eq!(preview["data"]["plan"]["projectId"], project_id.as_str());
    let proxy_path = preview["data"]["path"].as_str().unwrap();
    assert!(Path::new(proxy_path).is_file());

    let (ok, check) = cli(&[
        "--compact",
        "--data-dir",
        &data_dir,
        "--ffmpeg",
        &ffmpeg_text,
        "--project-file",
        &project_path,
        "check",
    ]);
    assert!(ok, "{check}");
    assert!(check["data"]["issues"].is_array());
}