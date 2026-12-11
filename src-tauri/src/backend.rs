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
}
const MEDIA:u8=1;const SRT:u8=2;const PROJECT:u8=4;const WRITABLE:u8=8;
fn clock()->u64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64}
fn json_file(p:&Path)->Value{n::read_bounded(p).ok().and_then(|s|serde_json::from_str(&s).ok()).unwrap_or(Value::Null)}
fn save_json(path:&Path,v:&Value)->R<()>{n::write_atomic(path,&serde_json::to_vec(v).map_err(err)?)}
impl State{
    pub fn new(app:&AppHandle)->R<Self>{
        let exe=std::env::current_exe().map_err(err)?;
        let resources=exe.parent().ok_or("找不到程序目录")?.join("resources");
        let resources=if resources.is_dir(){resources}else{Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources")};
        let data=if let Some(p)=std::env::var_os("CLIPSCRIBE_RUST_PROFILE"){n::local(Path::new(&p))?}else{app.path().app_local_data_dir().map_err(err)?};
        fs::create_dir_all(&data).map_err(err)?;
        let config=Mutex::new(json_file(&data.join("settings.json")));
        let recent=Mutex::new(json_file(&data.join("recent.json")).as_array().cloned().unwrap_or_default());
        Ok(Self(Arc::new(Inner{resources,data,files:Mutex::default(),config,recent,draft_lock:Mutex::default(),task:Mutex::default(),asr:Mutex::default(),id:AtomicU64::new(1)})))
    }
    fn ff(&self)->PathBuf{
        #[cfg(windows)] {
            let local=self.0.resources.join("ffmpeg/ffmpeg.exe");
            let override_path=std::env::var_os("CLIPSCRIBE_FFMPEG_PATH").map(PathBuf::from)
                .filter(|p| n::local(p).is_ok() && p.is_file());
            if let Some(p)=override_path{return p;}
            if local.is_file(){return local;}
            if let Some(p)=std::env::var_os("PATH").into_iter()
                .flat_map(|dirs|std::env::split_paths(&dirs).collect::<Vec<_>>())
                .filter(|p|n::local(p).is_ok()).map(|p|p.join("ffmpeg.exe")).find(|p|p.is_file()) {
                return p;
            }
            local
        }
        #[cfg(not(windows))] {PathBuf::from("/usr/bin/ffmpeg")}
    }
    fn cli(&self)->PathBuf{self.0.resources.join(if cfg!(windows){"asr/whisper-cli.exe"}else{"asr/whisper-cli"})}
    fn models(&self)->PathBuf{std::env::var_os("CLIPSCRIBE_MODELS_DIR").map(PathBuf::from).unwrap_or_else(||self.0.data.join("models"))}
    fn model(&self)->Option<PathBuf>{
        let c=self.0.config.lock().ok()?;
        if let Some(p)=c["model"].as_str().map(PathBuf::from).filter(|p|p.is_file()){return Some(p);}
        ["ggml-small.bin","ggml-base.bin","ggml-tiny.bin"].iter().map(|n|self.models().join(n)).find(|p|p.is_file())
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
    Ok(json!({"asrEngine":"cpp","pythonPath":"","modelPath":j["model"].as_str().unwrap_or(""),"outputDir":j["folder"].as_str().unwrap_or(""),"ffmpegPath":"","ai":{"apiKey":"","baseUrl":"","model":"","temperature":0.7,"maxTokens":4096},"browserEngine":"auto","linkCookies":{"mode":"none","browser":"firefox","file":""},"checkUpdates":false}))
}
#[tauri::command] pub fn settings_get(app:AppHandle)->R<Value>{cfg(&state(&app))}
#[tauri::command] pub fn settings_set(app:AppHandle,patch:Value)->R<Value>{drop(patch);cfg(&state(&app))}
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
