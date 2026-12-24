//! `clipscribe` 无界面 CLI：复用 `AppService` 的统一命令网关，供脚本 / CI / 外部 Agent 调用。
//!
//! 用法示例：
//!   clipscribe capabilities
//!   clipscribe skills
//!   clipscribe sample --data-dir ./tmp/cli --ffmpeg resources/ffmpeg/ffmpeg.exe
//!   clipscribe check --project-file demo.clipscribe --media out.mp4
//!   clipscribe preview --project-file demo.clipscribe --tick 0 --chunk 4
//!   clipscribe capture --project-file demo.clipscribe --tick 108000000
//!   clipscribe filmstrip --project-file demo.clipscribe --count 6
//!   clipscribe export --project-file demo.clipscribe --out out.mp4
//!   clipscribe call project.summary '{"projectId":"prj_..."}'

use clipscribe_app::AppService;
use clipscribe_commands::{GatewayRequest, GatewayResponse, Origin};
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::process::ExitCode;

const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = r#"clipscribe — ClipScribe 无界面命令行（复用 Rust 统一命令网关）

用法：
  clipscribe [全局选项] <子命令> [子命令选项]

全局选项：
  --data-dir <DIR>       应用数据目录（默认：CLIPSCRIBE_DATA_DIR 或系统临时目录/clipscribe-cli）
  --ffmpeg <PATH>        ffmpeg 可执行文件（默认：CLIPSCRIBE_FFMPEG_PATH、仓库/程序 resources/ffmpeg/）
  --project-file <PATH>  先打开工程文件，后续 projectId 自动使用它
  --compact              输出单行 JSON（默认缩进）

子命令：
  capabilities            列出全部网关命令
  skills                  列出内置 + 自定义剪辑 Skills（data_dir/skills/*.SKILL.md）
  diagnostics             检查 FFmpeg / 模型 / 数据目录
  sample [--regenerate]   生成（或复用）18 秒示例工程，并跑 preview.plan + render.check
  plan                    生成预览分片计划（preview.plan）
  preview                 准备当前时间片段的预览代理（preview.prepare）
  check [--media <FILE>]  审片自检（render.check；给出 --media 时包含成片画面/音频分析）
  capture                 抓取工程时间线单帧（render.capture）
  filmstrip               抽帧联系表（media.filmstrip；用 --path 或 --project/--source）
  export --out <FILE>     同步导出成片（export.render）
  call <command> [json]   直接调用任意网关命令；json 可写 '@file.json'
  help | --help | -h      显示本帮助
  version                 显示版本

通用时间选项：--tick <N> [--chunk <秒>]；capture 支持 --ticks 0,108000000。
输出：统一信封 { "ok": true, "data": ... } 或 { "ok": false, "error": ... }；成功退出码 0，失败 1。
1 秒 = 10,000,000 tick。"#;

struct Args {
    data_dir: PathBuf,
    ffmpeg: Option<PathBuf>,
    project_file: Option<PathBuf>,
    compact: bool,
    rest: Vec<String>,
}

fn take_option(args: &mut Vec<String>, name: &str) -> Option<String> {
    let position = args.iter().position(|a| a == name)?;
    if position + 1 >= args.len() {
        return None;
    }
    let value = args.remove(position + 1);
    args.remove(position);
    Some(value)
}

fn take_flag(args: &mut Vec<String>, name: &str) -> bool {
    if let Some(position) = args.iter().position(|a| a == name) {
        args.remove(position);
        true
    } else {
        false
    }
}

fn parse_args() -> Result<Args, String> {
    let mut raw: Vec<String> = std::env::args().skip(1).collect();
    let compact = take_flag(&mut raw, "--compact");
    let data_dir_flag = take_option(&mut raw, "--data-dir");
    let ffmpeg_flag = take_option(&mut raw, "--ffmpeg");
    let project_file_flag = take_option(&mut raw, "--project-file");

    let data_dir = data_dir_flag
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("CLIPSCRIBE_DATA_DIR").map(PathBuf::from))
        .unwrap_or_else(|| std::env::temp_dir().join("clipscribe-cli"));
    let ffmpeg = ffmpeg_flag
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("CLIPSCRIBE_FFMPEG_PATH").map(PathBuf::from))
        .or_else(find_bundled_ffmpeg);
    let project_file = project_file_flag.map(PathBuf::from);
    Ok(Args {
        data_dir,
        ffmpeg,
        project_file,
        compact,
        rest: raw,
    })
}

fn find_bundled_ffmpeg() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("resources/ffmpeg/ffmpeg.exe"));
        candidates.push(cwd.join("resources/ffmpeg/ffmpeg"));
        // 从 crates/clipscribe-app 或子目录运行时也能找到仓库根部资源。
        for ancestor in cwd.ancestors().take(4) {
            candidates.push(ancestor.join("resources/ffmpeg/ffmpeg.exe"));
            candidates.push(ancestor.join("resources/ffmpeg/ffmpeg"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources/ffmpeg/ffmpeg.exe"));
            candidates.push(dir.join("ffmpeg.exe"));
            candidates.push(dir.join("ffmpeg"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn build_service(args: &Args) -> Result<AppService, String> {
    std::fs::create_dir_all(&args.data_dir)
        .map_err(|e| format!("无法创建数据目录 {}：{e}", args.data_dir.display()))?;
    let mut app = AppService::new();
    app.set_data_dir(Some(args.data_dir.clone()));
    if let Some(ffmpeg) = args.ffmpeg.clone() {
        app.set_ffmpeg_path(Some(ffmpeg));
    }
    Ok(app)
}

fn execute(app: &mut AppService, command: &str, payload: Value, origin: Origin) -> GatewayResponse {
    app.execute_with_origin(GatewayRequest::new(command, payload), origin)
}

fn require_ok(response: GatewayResponse, context: &str) -> Result<Value, String> {
    if response.ok {
        Ok(response.data.unwrap_or(Value::Null))
    } else {
        let message = response
            .error
            .as_ref()
            .map(|err| format!("[{}] {}", err.code.as_str(), err.message))
            .unwrap_or_else(|| "未知错误".to_owned());
        Err(format!("{context} 失败：{message}"))
    }
}

fn open_project(app: &mut AppService, args: &Args) -> Result<Option<String>, String> {
    let Some(path) = args.project_file.as_ref() else {
        return Ok(None);
    };
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| format!("找不到工程文件 {}：{e}", path.display()))?;
    let opened = require_ok(
        execute(
            app,
            "project.open",
            json!({ "path": canonical.to_string_lossy() }),
            Origin::Cli,
        ),
        "打开工程",
    )?;
    let project_id = opened["projectId"]
        .as_str()
        .or_else(|| opened["project"]["projectId"].as_str())
        .map(str::to_owned)
        .ok_or_else(|| "工程文件未返回 projectId".to_owned())?;
    Ok(Some(project_id))
}

fn project_id_arg(_args: &Args, opened: &Option<String>, rest: &[String]) -> Result<String, String> {
    let mut copy = rest.to_vec();
    if let Some(id) = take_option(&mut copy, "--project").or_else(|| take_option(&mut copy, "--project-id")) {
        if !id.trim().is_empty() {
            return Ok(id);
        }
    }
    opened
        .clone()
        .ok_or_else(|| "缺少工程：请传 --project <id> 或 --project-file <path>".to_owned())
}

fn parse_i64(text: &str, label: &str) -> Result<i64, String> {
    text.trim()
        .parse::<i64>()
        .map_err(|_| format!("{label} 需要整数，收到：{text}"))
}

fn parse_f64(text: &str, label: &str) -> Result<f64, String> {
    text.trim()
        .parse::<f64>()
        .map_err(|_| format!("{label} 需要数字，收到：{text}"))
}

fn normalize_payload(payload: Value, opened: &Option<String>) -> Value {
    let mut map = match payload {
        Value::Object(map) => map,
        Value::Null => Map::new(),
        other => return other,
    };
    if let Some(id) = opened {
        if !map.contains_key("projectId") && !map.contains_key("project_id") {
            map.insert("projectId".into(), Value::String(id.clone()));
        }
    }
    Value::Object(map)
}

fn run(args: &Args) -> Result<Value, String> {
    let Some(command) = args.rest.first().map(String::as_str) else {
        return Err("缺少子命令；运行 clipscribe --help 查看用法".to_owned());
    };
    let mut rest: Vec<String> = args.rest.iter().skip(1).cloned().collect();
    let mut app = build_service(args)?;
    let opened = if matches!(command, "capabilities" | "skills" | "diagnostics" | "sample" | "call" | "help" | "version") {
        None
    } else {
        open_project(&mut app, args)?
    };

    match command {
        "help" | "--help" | "-h" => Ok(json!({ "usage": HELP })),
        "version" | "--version" => Ok(json!({ "name": "clipscribe", "version": VERSION })),
        "capabilities" => require_ok(execute(&mut app, "app.capabilities", json!({}), Origin::Cli), "读取命令列表"),
        "skills" => require_ok(execute(&mut app, "ai.skills", json!({}), Origin::Cli), "读取 Skills"),
        "diagnostics" => require_ok(execute(&mut app, "app.diagnostics", json!({}), Origin::Cli), "环境诊断"),
        "sample" => {
            let regenerate = take_flag(&mut rest, "--regenerate");
            let sample = require_ok(
                execute(&mut app, "app.sample_project", json!({ "regenerate": regenerate }), Origin::Cli),
                "生成示例工程",
            )?;
            let project_id = sample["projectId"]
                .as_str()
                .ok_or_else(|| "示例工程未返回 projectId".to_owned())?
                .to_owned();
            let plan = execute(&mut app, "preview.plan", json!({ "projectId": project_id, "tick": 0 }), Origin::Cli);
            let review = execute(&mut app, "render.check", json!({ "projectId": project_id }), Origin::Cli);
            Ok(json!({
                "sample": sample,
                "previewPlan": normalize_payload(plan.data.unwrap_or_else(|| json!({ "ok": plan.ok })), &None),
                "previewPlanOk": plan.ok,
                "review": review.data.unwrap_or_else(|| json!({ "ok": review.ok })),
                "reviewOk": review.ok,
            }))
        }
        "plan" => {
            let project_id = project_id_arg(args, &opened, &rest)?;
            let mut payload = Map::new();
            payload.insert("projectId".into(), json!(project_id));
            if let Some(tick) = take_option(&mut rest, "--tick") {
                payload.insert("tick".into(), json!(parse_i64(&tick, "--tick")?));
            }
            if let Some(chunk) = take_option(&mut rest, "--chunk") {
                payload.insert("chunkSeconds".into(), json!(parse_f64(&chunk, "--chunk")?));
            }
            require_ok(execute(&mut app, "preview.plan", Value::Object(payload), Origin::Cli), "预览计划")
        }
        "preview" => {
            let project_id = project_id_arg(args, &opened, &rest)?;
            let mut payload = Map::new();
            payload.insert("projectId".into(), json!(project_id));
            if let Some(tick) = take_option(&mut rest, "--tick") {
                payload.insert("tick".into(), json!(parse_i64(&tick, "--tick")?));
            }
            if let Some(chunk) = take_option(&mut rest, "--chunk") {
                payload.insert("chunkSeconds".into(), json!(parse_f64(&chunk, "--chunk")?));
            }
            require_ok(execute(&mut app, "preview.prepare", Value::Object(payload), Origin::Cli), "准备预览代理")
        }
        "check" => {
            let project_id = project_id_arg(args, &opened, &rest)?;
            let mut payload = Map::new();
            payload.insert("projectId".into(), json!(project_id));
            if let Some(media) = take_option(&mut rest, "--media") {
                payload.insert("mediaPath".into(), json!(media));
            }
            require_ok(execute(&mut app, "render.check", Value::Object(payload), Origin::Cli), "审片自检")
        }
        "capture" => {
            let project_id = project_id_arg(args, &opened, &rest)?;
            let mut payload = Map::new();
            payload.insert("projectId".into(), json!(project_id));
            if let Some(tick) = take_option(&mut rest, "--tick") {
                payload.insert("tick".into(), json!(parse_i64(&tick, "--tick")?));
            }
            if let Some(ticks) = take_option(&mut rest, "--ticks") {
                let parsed: Result<Vec<i64>, String> = ticks
                    .split(',')
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| parse_i64(s, "--ticks"))
                    .collect();
                payload.insert("ticks".into(), json!(parsed?));
            }
            if let Some(width) = take_option(&mut rest, "--width") {
                payload.insert("width".into(), json!(parse_i64(&width, "--width")?));
            }
            require_ok(execute(&mut app, "render.capture", Value::Object(payload), Origin::Cli), "抓帧")
        }
        "filmstrip" => {
            let mut payload = Map::new();
            if let Some(path) = take_option(&mut rest, "--path") {
                payload.insert("path".into(), json!(path));
            }
            if let Some(project_id) = take_option(&mut rest, "--project").or_else(|| opened.clone()) {
                payload.insert("projectId".into(), json!(project_id));
            }
            if let Some(source_id) = take_option(&mut rest, "--source") {
                payload.insert("sourceId".into(), json!(source_id));
            }
            if payload.is_empty() {
                return Err("filmstrip 需要 --path <媒体> 或 --project-file/--project + --source".to_owned());
            }
            if let Some(count) = take_option(&mut rest, "--count") {
                payload.insert("count".into(), json!(parse_i64(&count, "--count")?));
            }
            if let Some(start) = take_option(&mut rest, "--start") {
                payload.insert("startTick".into(), json!(parse_i64(&start, "--start")?));
            }
            if let Some(end) = take_option(&mut rest, "--end") {
                payload.insert("endTick".into(), json!(parse_i64(&end, "--end")?));
            }
            require_ok(execute(&mut app, "media.filmstrip", Value::Object(payload), Origin::Cli), "抽帧")
        }
        "export" => {
            let project_id = project_id_arg(args, &opened, &rest)?;
            let out = take_option(&mut rest, "--out").ok_or_else(|| "export 需要 --out <输出文件>".to_owned())?;
            let format = take_option(&mut rest, "--format").unwrap_or_else(|| "mp4".to_owned());
            require_ok(
                execute(
                    &mut app,
                    "export.render",
                    json!({ "projectId": project_id, "format": format, "destinationPath": out }),
                    Origin::Cli,
                ),
                "导出成片",
            )
        }
        "call" => {
            let Some(target) = rest.first().cloned() else {
                return Err("call 需要命令名，例如 clipscribe call project.summary '{\"projectId\":\"...\"}'".to_owned());
            };
            let raw_json = rest.get(1).cloned().unwrap_or_else(|| "{}".to_owned());
            let mut payload: Value = if let Some(path) = raw_json.strip_prefix('@') {
                let text = std::fs::read_to_string(path)
                    .map_err(|e| format!("读取参数文件 {path} 失败：{e}"))?;
                serde_json::from_str(&text).map_err(|e| format!("参数文件 {path} 不是合法 JSON：{e}"))?
            } else {
                serde_json::from_str(&raw_json).map_err(|e| format!("参数不是合法 JSON：{e}"))?
            };
            if args.project_file.is_some() {
                // 通用 call 也可以先打开工程；project.open 本身不注入。
                if target != "project.open" {
                    let project_id = open_project(&mut app, args)?;
                    payload = normalize_payload(payload, &project_id);
                } else {
                    payload = normalize_payload(payload, &None);
                }
            }
            require_ok(execute(&mut app, &target, payload, Origin::Cli), &format!("调用 {target}"))
        }
        other => Err(format!("未知子命令：{other}；运行 clipscribe --help 查看用法")),
    }
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(err) => {
            println!("{}", serde_json::to_string_pretty(&json!({ "ok": false, "error": { "message": err } })).unwrap_or_default());
            return ExitCode::from(1);
        }
    };
    let pretty = !args.compact;
    let response = match run(&args) {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(message) => json!({ "ok": false, "error": { "message": message } }),
    };
    let text = if pretty {
        serde_json::to_string_pretty(&response)
    } else {
        serde_json::to_string(&response)
    }
    .unwrap_or_else(|_| "{\"ok\":false}".to_owned());
    println!("{text}");
    if response["ok"].as_bool().unwrap_or(false) {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}