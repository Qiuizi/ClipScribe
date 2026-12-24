use clipscribe_core::{native as n,render};
use n::{R,err};
use serde_json::{json,Value};
use std::{collections::HashMap,fs,path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,AtomicU64,Ordering}},time::{SystemTime,UNIX_EPOCH}};
use tauri::{AppHandle,Emitter,Manager,WebviewWindow};

#[derive(Clone)] pub struct State(Arc<Inner>);
struct Inner {
    resources:PathBuf, data:PathBuf, files:Mutex<HashMap<PathBuf,u8>>, config:Mutex<Value>,
    recent:Mutex<Vec<Value>>, draft_lock:Mutex<()>, task:Mutex<Option<Value>>,
    asr:Mutex<Option<Arc<AtomicBool>>>, id:AtomicU64,
    gateway:Mutex<clipscribe_app::AppService>,
    app:AppHandle,
    mcp_bridge:Mutex<Option<clipscribe_mcp::BridgeHandle>>,
    mcp_config_path:PathBuf,
}
const MEDIA:u8=1;const SRT:u8=2;const PROJECT:u8=4;const WRITABLE:u8=8;
/// 解析 MCP stdio 代理可执行文件：打包目录旁边的 clipscribe-mcp(.exe) 优先，其次回退 PATH。
fn mcp_stdio_command()->String{
    if let Ok(exe)=std::env::current_exe(){
        if let Some(dir)=exe.parent(){
            let name=if cfg!(windows){"clipscribe-mcp.exe"}else{"clipscribe-mcp"};
            for candidate in [dir.join(name),dir.join("resources").join(name)]{
                if candidate.is_file(){return n::strpath(&candidate);}
            }
        }
    }
    "clipscribe-mcp".into()
}
fn clock()->u64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64}
fn json_file(p:&Path)->Value{n::read_bounded(p).ok().and_then(|s|serde_json::from_str(&s).ok()).unwrap_or(Value::Null)}
fn save_json(path:&Path,v:&Value)->R<()>{n::write_atomic(path,&serde_json::to_vec(v).map_err(err)?)}
fn ffmpeg_exe_name()->&'static str{if cfg!(windows){"ffmpeg.exe"}else{"ffmpeg"}}
/// FFmpeg 解析顺序：设置中的 ffmpegPath → 环境变量 → 程序 resources/ffmpeg → PATH → 兜底候选路径。
fn resolve_ffmpeg(resources:&Path,config:&Value)->PathBuf{
    let bundled=resources.join("ffmpeg").join(ffmpeg_exe_name());
    let configured=config.get("ffmpegPath").and_then(Value::as_str).map(str::trim).filter(|s|!s.is_empty()).map(PathBuf::from);
    if let Some(p)=configured.as_ref().filter(|p|n::local(p).is_ok()&&p.is_file()){return p.clone();}
    if let Some(p)=std::env::var_os("CLIPSCRIBE_FFMPEG_PATH").map(PathBuf::from).filter(|p|n::local(p).is_ok()&&p.is_file()){return p;}
    if bundled.is_file(){return bundled;}
    if let Some(p)=std::env::var_os("PATH").into_iter()
        .flat_map(|dirs|std::env::split_paths(&dirs).collect::<Vec<_>>()).map(|dir|dir.join(ffmpeg_exe_name())).find(|p|p.is_file()){return p;}
    configured.unwrap_or(bundled)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolve_ffmpeg_prefers_configured_file_then_bundled() {
        let root=std::env::temp_dir().join(format!("clipscribe-ffmpeg-resolve-{}",std::process::id()));
        let resources=root.join("resources");
        let bundled=resources.join("ffmpeg").join(ffmpeg_exe_name());
        fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        fs::write(&bundled,b"fake bundled").unwrap();
        let custom=root.join("custom-ffmpeg.exe");
        fs::write(&custom,b"fake custom").unwrap();
        assert_eq!(resolve_ffmpeg(&resources,&json!({})),bundled);
        assert_eq!(resolve_ffmpeg(&resources,&json!({"ffmpegPath":custom.to_string_lossy()})),custom);
        assert_eq!(resolve_ffmpeg(&resources,&json!({"ffmpegPath":root.join("missing.exe").to_string_lossy()})),bundled);
        let _=fs::remove_dir_all(&root);
    }
}
impl State{
    pub fn new(app:&AppHandle)->R<Self>{
        let exe=std::env::current_exe().map_err(err)?;
        let resources=exe.parent().ok_or("找不到程序目录")?.join("resources");
        let resources=if resources.is_dir(){resources}else{Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources")};
        let data=if let Some(p)=std::env::var_os("CLIPSCRIBE_RUST_PROFILE"){n::local(Path::new(&p))?}else{app.path().app_local_data_dir().map_err(err)?};
        fs::create_dir_all(&data).map_err(err)?;
        let raw_config=json_file(&data.join("settings.json"));
        let initial_ffmpeg=resolve_ffmpeg(&resources,&raw_config);
        let config=Mutex::new(raw_config);
        let recent=Mutex::new(json_file(&data.join("recent.json")).as_array().cloned().unwrap_or_default());
        let mut gateway=clipscribe_app::AppService::new();
        gateway.set_data_dir(Some(data.clone()));
        gateway.set_ffmpeg_path(Some(initial_ffmpeg));
        gateway.set_asr_cli_path(Some(resources.join(if cfg!(windows){"asr/whisper-cli.exe"}else{"asr/whisper-cli"})));
        gateway.set_event_sink(Some(Arc::new(crate::gateway::TauriEventSink::new(app.clone()))));
        let mcp_config_path=data.join("mcp.json");
        let mcp_config_save=mcp_config_path.clone();
        let state=Self(Arc::new(Inner{resources,data,files:Mutex::default(),config,recent,draft_lock:Mutex::default(),task:Mutex::default(),asr:Mutex::default(),id:AtomicU64::new(1),gateway:Mutex::new(gateway),app:app.clone(),mcp_bridge:Mutex::default(),mcp_config_path}));
        // 启动仅监听 127.0.0.1 的外部 MCP 本地桥；失败不阻断桌面端启动，状态可在 mcp_status 查看。
        let executor_state=state.clone();
        let executor=move |command:&str,payload:Value| -> clipscribe_domain::Result<Value>{
            let request=clipscribe_commands::GatewayRequest::new(command,payload.clone());
            let data=executor_state.gateway_result(request,clipscribe_commands::Origin::ExternalMcp)?;
            if matches!(command,"edit.begin"|"edit.apply_ops"|"edit.review"){
                let session_id=data["sessionId"].as_str().or_else(||payload["sessionId"].as_str()).unwrap_or("");
                if !session_id.is_empty(){
                    let _=executor_state.0.app.emit(crate::gateway::EVENT_MCP_SESSION,json!({
                        "sessionId":session_id,
                        "projectId":data["projectId"].as_str().or_else(||payload["projectId"].as_str()),
                        "command":command,
                    }));
                }
            }
            Ok(data)
        };
        let handler=Arc::new(clipscribe_mcp::McpHandler::new(Arc::new(executor)));
        match clipscribe_mcp::start_bridge(handler){
            Ok(bridge)=>{
                let mcp_command=mcp_stdio_command();
                let config=json!({
                    "url":bridge.url,
                    "token":bridge.token,
                    "port":bridge.port,
                    "mcpServers":{ "clipscribe":{ "command":mcp_command, "args":["--url",bridge.url,"--token",bridge.token] } }
                });
                let _=save_json(&mcp_config_save,&config);
                *state.0.mcp_bridge.lock().unwrap_or_else(|e|e.into_inner())=Some(bridge);
            }
            Err(e)=>eprintln!("[clipscribe] MCP bridge disabled: {e}"),
        }
        Ok(state)
    }
    fn ff(&self)->PathBuf{
        let config=self.0.config.lock().map(|c|c.clone()).unwrap_or(Value::Null);
        resolve_ffmpeg(&self.0.resources,&config)
    }
    fn cli(&self)->PathBuf{self.0.resources.join(if cfg!(windows){"asr/whisper-cli.exe"}else{"asr/whisper-cli"})}
    fn models(&self)->PathBuf{std::env::var_os("CLIPSCRIBE_MODELS_DIR").filter(|v|!v.is_empty()).map(PathBuf::from).unwrap_or_else(||self.0.data.join("models"))}
    fn model(&self)->Option<PathBuf>{
        let c=self.0.config.lock().ok()?;
        for key in ["modelPath","model"]{
            if let Some(p)=c[key].as_str().map(str::trim).filter(|s|!s.is_empty()).map(PathBuf::from).filter(|p|p.is_file()){return Some(p);}
        }
        let mut dirs=vec![self.models(),self.0.resources.join("asr").join("models")];
        dirs.dedup();
        for dir in dirs{
            if let Some(p)=["ggml-small.bin","ggml-base.bin","ggml-tiny.bin"].iter().map(|n|dir.join(n)).find(|p|p.is_file()){return Some(p);}
        }
        None
    }
    fn grant(&self,path:&Path,kind:u8)->R<PathBuf>{
        let p=n::canonical(path)?;
        let e=n::ext(&p);
        if !p.is_file() || !match kind{MEDIA=>n::MEDIA.contains(&e.as_str()),SRT=>e=="srt",_=>e=="clipscribe"}{return Err("不支持的本地文件".into());}
        *self.0.files.lock().map_err(err)?.entry(p.clone()).or_default()|=kind;
        Ok(p)
    }
    fn checked(&self,path:&str,kind:u8)->R<PathBuf>{
        let p=n::canonical(Path::new(path))?;
        if self.0.files.lock().map_err(err)?.get(&p).is_none_or(|bits|bits&kind==0){return Err("请先通过打开文件选择该素材或项目".into());}
        Ok(p)
    }
    fn retain_recent(&self,p:&Path)->R<()>{
        let mut list=self.0.recent.lock().map_err(err)?;
        list.retain(|j|j["path"].as_str()!=p.to_str());
        list.insert(0,json!({"path":n::strpath(p),"name":p.file_stem().unwrap_or_default().to_string_lossy(),"savedAt":clock()}));
        list.truncate(8);
        save_json(&self.0.data.join("recent.json"),&json!(*list))
    }
    fn referenced_media(&self,text:&str)->R<()>{
        let p:Value=serde_json::from_str(text).map_err(|_|"项目文件不是有效 JSON")?;
        if p["app"]!="ClipScribe"||p["version"]!=1{return Err("暂不支持此项目文件版本".into());}
        self.grant(Path::new(p["source"]["path"].as_str().ok_or("项目没有原片")?),MEDIA)?;
        Ok(())
    }
    fn status(&self,app:&AppHandle,job:(u64,u64),kind:&str,state:&str,stage:&str,progress:Option<u32>){
        let v=json!({"id":job.0.to_string(),"startedAt":job.1,"kind":kind,"status":state,"stage":stage,"message":stage,
        "progress":progress.unwrap_or(0),"progressKnown":progress.is_some(),"endedAt":(state!="running").then(clock)});
        if let Ok(mut slot)=self.0.task.lock(){*slot=Some(v.clone());}
        let _=app.emit("clipscribe-task",v);
    }
    pub fn gateway_execute(&self, request: clipscribe_commands::GatewayRequest, origin: clipscribe_commands::Origin) -> clipscribe_commands::GatewayResponse {
        let refresh_runtime = request.command == "settings.update";
        let mut service = self.0.gateway.lock().unwrap_or_else(|e| e.into_inner());
        let response = service.execute_with_origin(request, origin);
        // settings.update 可能改了 ffmpegPath：立即重读设置并热更新网关使用的 FFmpeg 路径。
        if refresh_runtime && response.ok {
            let raw = json_file(&self.0.data.join("settings.json"));
            let ffmpeg = resolve_ffmpeg(&self.0.resources, &raw);
            service.set_ffmpeg_path(Some(ffmpeg));
            if let Ok(mut slot) = self.0.config.lock() {
                *slot = raw;
            }
        }
        response
    }
    /// 供内置 AI / 外部 MCP 适配层使用：返回解包后的结果或结构化错误。
    pub(crate) fn gateway_result(&self, request: clipscribe_commands::GatewayRequest, origin: clipscribe_commands::Origin) -> clipscribe_domain::Result<Value> {
        let response=self.gateway_execute(request,origin);
        response.into_result()
    }
    pub(crate) fn settings_view(&self) -> clipscribe_domain::Result<Value> {
        self.gateway_result(clipscribe_commands::GatewayRequest::new("settings.get",json!({})),clipscribe_commands::Origin::Ui)
    }
    pub(crate) fn ai_secret(&self) -> clipscribe_domain::Result<String> {
        let service=self.0.gateway.lock().unwrap_or_else(|e|e.into_inner());
        service.current_ai_secret()
    }
    pub(crate) fn mcp_status_value(&self) -> Value {
        let bridge=self.0.mcp_bridge.lock().unwrap_or_else(|e|e.into_inner());
        let mcp_command=mcp_stdio_command();
        match bridge.as_ref() {
            Some(b)=>json!({
                "running":true,
                "port":b.port,
                "url":b.url,
                "token":b.token,
                "configPath":n::strpath(&self.0.mcp_config_path),
                "stdioCommand":mcp_command,
                "allowedCommands":clipscribe_mcp::EXTERNAL_MCP_COMMANDS,
                "clientConfig":{
                    "mcpServers":{
                        "clipscribe":{ "command":mcp_command, "args":["--url",b.url,"--token",b.token] }
                    }
                }
            }),
            None=>json!({
                "running":false,
                "configPath":n::strpath(&self.0.mcp_config_path),
                "stdioCommand":mcp_command,
                "allowedCommands":clipscribe_mcp::EXTERNAL_MCP_COMMANDS,
                "hint":"本地 MCP 桥未能启动，请查看应用日志"
            }),
        }
    }
    /// 新网关命令导入的素材不在旧授权表里：预览时校验它属于某个已打开工程（或旧授权表）。
    pub fn preview_path(&self, path:&str)->R<String>{
        let p=n::canonical(Path::new(path))?;
        let normalized=n::strpath(&p);
        let granted=self.0.files.lock().map_err(err)?.get(&p).copied().unwrap_or(0)&MEDIA!=0;
        let cache_root=n::canonical(&self.0.data.join("preview-cache")).unwrap_or_else(|_|self.0.data.join("preview-cache"));
        let preview_proxy=p.starts_with(&cache_root)&&n::ext(&p)=="mp4";
        let qa_root=n::canonical(&self.0.data.join("qa-cache")).unwrap_or_else(|_|self.0.data.join("qa-cache"));
        let qa_asset=p.starts_with(&qa_root)&&matches!(n::ext(&p).as_str(),"mp4"|"jpg"|"jpeg"|"png"|"webp");
        if !granted && !preview_proxy && !qa_asset {
            let known={ let service=self.0.gateway.lock().unwrap_or_else(|e|e.into_inner()); service.known_source_paths() };
            let allowed=known.iter().any(|src|{
                n::canonical(Path::new(src)).map(|q|n::strpath(&q)==normalized).unwrap_or(false)
            });
            if !allowed{return Err("该文件不是当前打开工程的素材，无法预览".into());}
        }
        self.0.app.asset_protocol_scope().allow_file(&p).map_err(err)?;
        *self.0.files.lock().map_err(err)?.entry(p.clone()).or_default()|=MEDIA;
        Ok(normalized)
    }
    pub(crate) fn data_dir(&self)->PathBuf{self.0.data.clone()}
    /// 供一键下载等后台流程更新设置并热刷新配置锁与 FFmpeg 路径。
    pub(crate) fn apply_settings_patch(&self,patch:Value)->R<Value>{
        let response=self.gateway_execute(
            clipscribe_commands::GatewayRequest::new("settings.update",json!({ "patch": patch })),
            clipscribe_commands::Origin::Ui,
        );
        if !response.ok {
            let message=response.error.map(|e|match e.hint{
                Some(h)=>format!("{}：{}（{}）",e.code.as_str(),e.message,h),
                None=>format!("{}：{}",e.code.as_str(),e.message),
            }).unwrap_or_else(||"设置保存失败".into());
            return Err(message);
        }
        let updated=clipscribe_storage::settings::load_raw(&clipscribe_storage::settings::settings_path(&self.0.data));
        *self.0.config.lock().map_err(err)?=updated;
        cfg(self)
    }
    fn job(&self)->(u64,u64){(self.0.id.fetch_add(1,Ordering::Relaxed),clock())}
}
fn state(app:&AppHandle)->State{app.state::<State>().inner().clone()}
async fn bg<T:Send+'static>(f:impl FnOnce()->R<T>+Send+'static)->R<T>{tauri::async_runtime::spawn_blocking(f).await.map_err(err)?}
fn choose(label:&str,suffixes:&[&str])->Option<PathBuf>{rfd::FileDialog::new().set_title(label).add_filter(label,suffixes).pick_file()}
fn destination(s:&State,source:&str,label:&str,suffix:&str)->R<Option<PathBuf>>{
    let stem=Path::new(source).file_stem().and_then(|s|s.to_str()).unwrap_or("ClipScribe");
    let name:String=stem.chars().take(80).map(|c|if c.is_control()||"<>:\"/\\|?*".contains(c){'_'}else{c}).collect();
    let mut d=rfd::FileDialog::new().set_title(label).add_filter(label,&[suffix]).set_file_name(format!("{name}.{suffix}"));
    if let Some(dir)=s.0.config.lock().map_err(err)?["folder"].as_str(){d=d.set_directory(dir);}
    let Some(path)=d.save_file() else{return Ok(None);};
    if n::ext(&path)!=suffix{return Err(format!("请选择 .{suffix} 文件名"));}
    n::local(&path).map(Some)
}
fn cfg(s:&State)->R<Value>{
    let j=s.0.config.lock().map_err(err)?;
    let view=clipscribe_storage::settings::editor_view(&j);
    Ok(json!({
        "asrEngine": view["asrEngine"],
        "pythonPath": view["pythonPath"],
        "modelPath": view["modelPath"],
        "outputDir": view["outputDir"],
        "ffmpegPath": view["ffmpegPath"],
        "ai": view["ai"],
        "browserEngine": view["browserEngine"],
        "linkCookies": view["linkCookies"],
        "checkUpdates": view["checkUpdates"],
        "hasApiKey": view["hasApiKey"]
    }))
}
#[tauri::command] pub fn settings_get(app:AppHandle)->R<Value>{cfg(&state(&app))}
#[tauri::command] pub fn settings_set(app:AppHandle,patch:Value)->R<Value>{
    let s=state(&app);
    let response=s.gateway_execute(
        clipscribe_commands::GatewayRequest::new("settings.update",json!({ "patch": patch })),
        clipscribe_commands::Origin::Ui,
    );
    if !response.ok {
        let message=response.error.map(|e|match e.hint{
            Some(h)=>format!("{}：{}（{}）",e.code.as_str(),e.message,h),
            None=>format!("{}：{}",e.code.as_str(),e.message),
        }).unwrap_or_else(||"设置保存失败".into());
        return Err(message);
    }
    let updated=clipscribe_storage::settings::load_raw(&clipscribe_storage::settings::settings_path(&s.0.data));
    *s.0.config.lock().map_err(err)?=updated;
    cfg(&s)
}
#[tauri::command] pub fn ffmpeg_status(app:AppHandle)->Option<Value>{let p=state(&app).ff();p.is_file().then(||json!({"path":n::strpath(&p),"source":"bundled"}))}
#[tauri::command] pub async fn pick_output_dir(app:AppHandle)->R<Option<String>>{
    let s=state(&app);bg(move||{
        let Some(p)=rfd::FileDialog::new().set_title("选择输出文件夹").pick_folder() else{return Ok(None);};
        let p=n::strpath(&n::canonical(&p)?);
        let mut c=s.0.config.lock().map_err(err)?;c["folder"]=json!(&p);save_json(&s.0.data.join("settings.json"),&c)?;
        Ok(Some(p))
    }).await
}
#[tauri::command] pub async fn pick_media(app:AppHandle)->R<Option<String>>{
    let s=state(&app);bg(move||choose("打开音视频",n::MEDIA).map(|p|s.grant(&p,MEDIA).map(|p|n::strpath(&p))).transpose()).await
}
#[tauri::command] pub async fn pick_subtitle(app:AppHandle)->R<Option<String>>{
    let s=state(&app);bg(move||choose("导入 SRT",&["srt"]).map(|p|s.grant(&p,SRT).map(|p|n::strpath(&p))).transpose()).await
}
#[tauri::command] pub async fn probe_media(app:AppHandle,path:String)->R<n::MediaInfo>{
    let s=state(&app);bg(move||{let ff=s.ff();if !ff.is_file(){return Err("未找到 FFmpeg。请将其加入 PATH，或把 ffmpeg.exe 放到程序的 resources/ffmpeg 文件夹，再重启。".into());}n::probe(&ff,&s.checked(&path,MEDIA)?)}).await
}
#[tauri::command] pub fn media_path(app:AppHandle,path:String)->R<String>{
    let p=state(&app).checked(&path,MEDIA)?;
    app.asset_protocol_scope().allow_file(&p).map_err(err)?;
    Ok(n::strpath(&p))
}
pub fn accept_drop(app:&AppHandle,p:&Path)->Option<String>{state(app).grant(p,MEDIA).ok().map(|p|n::strpath(&p))}
#[tauri::command] pub async fn read_subtitle(app:AppHandle,path:String)->R<Vec<n::Cue>>{
    let s=state(&app);bg(move||{let text=n::read_bounded(&s.checked(&path,SRT)?)?;let cues=n::parse_srt(&text);
    if cues.is_empty(){Err("SRT 中没有有效字幕".into())}else{Ok(cues)}}).await
}
#[tauri::command] pub async fn export_text(app:AppHandle,format:String,name:String,content:String)->R<Option<String>>{
    let s=state(&app);bg(move||{
        let suffix=match format.as_str(){"txt"=>"txt","srt"=>"srt","markdown"|"aiMarkdown"=>"md",_=>return Err("文稿格式无效".into())};
        let Some(p)=destination(&s,&name,"保存文稿",suffix)? else{return Ok(None);};
        n::write_atomic(&p,content.as_bytes())?;Ok(Some(n::strpath(&p)))
    }).await
}
#[tauri::command] pub async fn waveform(app:AppHandle,path:String,buckets:usize)->R<Value>{
    let s=state(&app);bg(move||{let p=s.checked(&path,MEDIA)?;let ff=s.ff();let m=n::probe(&ff,&p)?;
        if !m.has_audio{return Err("没有音轨".into());}n::waveform(&ff,&p,buckets,m.duration)
    }).await
}
#[tauri::command] pub async fn project_open(app:AppHandle,path:Option<String>)->R<Option<Value>>{
    let s=state(&app);bg(move||{
        let p=if let Some(p)=path {
            if !s.0.recent.lock().map_err(err)?.iter().any(|r|r["path"]==p){return Err("请选择一个 ClipScribe 项目".into());}PathBuf::from(p)
        }else{let Some(p)=choose("打开项目",&["clipscribe"]) else{return Ok(None);};p};
        let p=s.grant(&p,PROJECT)?;let text=n::read_bounded(&p)?;s.referenced_media(&text)?;
        *s.0.files.lock().map_err(err)?.entry(p.clone()).or_default()|=WRITABLE;
        s.retain_recent(&p)?;
        Ok(Some(json!({"filePath":n::strpath(&p),"text":text})))
    }).await
}
#[tauri::command] pub async fn project_save(app:AppHandle,path:Option<String>,text:String)->R<Option<String>>{
    let s=state(&app);bg(move||{
        let p=if let Some(path)=path{s.checked(&path,WRITABLE)?}
        else{let Some(p)=destination(&s,"Untitled","保存项目","clipscribe")? else{return Ok(None);};p};
        let _serial=s.0.draft_lock.lock().map_err(err)?;
        n::write_atomic(&p,text.as_bytes())?;
        let p=s.grant(&p,PROJECT)?;
        *s.0.files.lock().map_err(err)?.entry(p.clone()).or_default()|=WRITABLE;
        s.retain_recent(&p)?;Ok(Some(n::strpath(&p)))
    }).await
}
#[tauri::command] pub fn project_recent(app:AppHandle)->R<Vec<Value>>{Ok(state(&app).0.recent.lock().map_err(err)?.clone())}
#[tauri::command] pub async fn autosave(app:AppHandle,text:String)->R<()>{
    let s=state(&app);bg(move||{
        let _serial=s.0.draft_lock.lock().map_err(err)?;
        let p=s.0.data.join("draft.clipscribe");
        if text.is_empty(){if let Err(e)=fs::remove_file(&p){if e.kind()!=std::io::ErrorKind::NotFound{return Err(err(e));}}Ok(())}
        else{n::write_atomic(&p,text.as_bytes())}
    }).await
}
#[tauri::command] pub async fn read_autosave(app:AppHandle)->R<Option<Value>>{
    let s=state(&app);bg(move||{let p=s.0.data.join("draft.clipscribe");if !p.is_file(){return Ok(None);}
        let text=n::read_bounded(&p)?;s.referenced_media(&text)?;
        let time=fs::metadata(&p).ok().and_then(|m|m.modified().ok()).and_then(|m|m.duration_since(UNIX_EPOCH).ok()).map(|t|t.as_millis() as u64).unwrap_or_else(clock);
        Ok(Some(json!({"text":text,"savedAt":time})))
    }).await
}
#[tauri::command] pub async fn pick_model(app:AppHandle)->R<Option<String>>{
    let s=state(&app);bg(move||{
        let Some(p)=choose("选择 Whisper GGML 模型",&["bin"])else{return Ok(None);};
        let p=n::canonical(&p)?;
        if n::ext(&p)!="bin"||!p.is_file(){return Err("请选择有效的本地 .bin 文件".into());}
        let p=n::strpath(&p);
        let mut c=s.0.config.lock().map_err(err)?;c["model"]=json!(&p);save_json(&s.0.data.join("settings.json"),&c)?;Ok(Some(p))
    }).await
}
#[tauri::command] pub fn asr_status(app:AppHandle)->Value{
    let s=state(&app);let m=s.model();let c=s.cli();
    json!({"cliReady":c.is_file(),"modelReady":m.is_some(),"cliPath":c.is_file().then(||n::strpath(&c)),"modelPath":m.as_deref().map(n::strpath),"models":[],"available":[],"modelsDir":n::strpath(&s.models())})
}
#[tauri::command] pub fn asr_cancel(app:AppHandle)->R<()>{
    if let Some(j)=state(&app).0.asr.lock().map_err(err)?.as_ref(){j.store(true,Ordering::Release);}
    Ok(())
}
#[tauri::command] pub fn tasks(app:AppHandle)->R<Vec<Value>>{Ok(state(&app).0.task.lock().map_err(err)?.clone().into_iter().collect())}
#[tauri::command] pub async fn asr_start(app:AppHandle,path:String,language:Option<String>,threads:Option<usize>)->R<Value>{
    let s=state(&app);let p=s.checked(&path,MEDIA)?;let model=s.model().ok_or("请选择本地 Whisper 模型")?;
    let lang=match language.as_deref(){Some("zh")=>"zh",Some("en")=>"en",_=>"auto"};
    let token=Arc::new(AtomicBool::new(false));{
        let mut j=s.0.asr.lock().map_err(err)?;if j.is_some(){return Err("已有转写任务正在处理".into());}*j=Some(token.clone());
    }
    let job=s.job();s.status(&app,job,"asr","running","准备转写",None);
    let (a,b)=(s.clone(),app.clone());
    let out=bg(move||{
        let (c,d)=(a.clone(),b.clone());
        n::transcribe(&a.ff(),&a.cli(),&model,&p,lang,threads,&token,
            |stage|a.status(&b,job,"asr","running",stage,None),
            move|pct|c.status(&d,job,"asr","running",if pct==100{"整理字幕中"}else{"识别中"},Some(pct.min(99))))
    }).await;
    match &out{Ok(_)=>s.status(&app,job,"asr","success","转写完成",Some(100)),
        Err(e)=>s.status(&app,job,"asr",if e=="转写已取消"{"cancelled"}else{"failed"},e,None)}
    *s.0.asr.lock().map_err(err)?=None;
    out
}
#[tauri::command] pub async fn media_export(app:AppHandle,path:String,category:String,preset:String,options:render::Options)->R<Option<Value>>{
    let s=state(&app);bg(move||{
        let p=s.checked(&path,MEDIA)?;
        let suffix=match(category.as_str(),preset.as_str()){("video","mp4")=>"mp4",("audio","mp3")=>"mp3",("audio","m4a")=>"m4a",("audio","wav")=>"wav",_=>return Err("媒体格式不支持".into())};
        let Some(target)=destination(&s,&n::strpath(&p),"保存成片",suffix)?else{return Ok(None);};
        if target.exists()&&n::canonical(&target)?==p{return Err("不能覆盖原片，请另存为".into());}
        let job=s.job();s.status(&app,job,"render","running","正在导出",None);
        let bytes=render::export(&s.ff(),&p,&target,suffix,options);
        let success=bytes.is_ok();s.status(&app,job,"render",if success{"success"}else{"failed"},if success{"导出完成"}else{"导出失败"},success.then_some(100));
        let bytes=bytes?;let p=s.grant(&target,MEDIA)?;
        Ok(Some(json!({"filePath":n::strpath(&p),"bytes":bytes})))
    }).await
}
#[tauri::command] pub fn window_minimize(window:WebviewWindow)->R<()>{window.minimize().map_err(err)}
#[tauri::command] pub fn window_toggle(window:WebviewWindow)->R<()>{if window.is_maximized().map_err(err)?{window.unmaximize().map_err(err)}else{window.maximize().map_err(err)}}
#[tauri::command] pub fn window_close(window:WebviewWindow)->R<()>{window.close().map_err(err)}
