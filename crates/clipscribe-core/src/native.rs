use std::{fs, io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}, process::{Command, Stdio}, sync::atomic::{AtomicBool, Ordering}, thread, time::{Duration, Instant}};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json,Value};
use tempfile::NamedTempFile;
#[cfg(windows)] use std::os::windows::process::CommandExt;
pub type R<T> = Result<T,String>;
pub const MEDIA: &[&str]=&["mp4","mov","m4v","webm","mkv","avi","mp3","m4a","wav","flac","ogg","opus","aac","wma","aiff","png","jpg","jpeg","webp","bmp","gif"];
const IMAGE_EXT:&[&str]=&["png","jpg","jpeg","webp","bmp","gif"];
pub fn is_image(p:&Path)->bool{IMAGE_EXT.contains(&ext(p).as_str())}
const MAX_TEXT:usize=32*1024*1024;
pub fn err(e:impl std::fmt::Display)->String{e.to_string()}
pub fn ext(p:&Path)->String{p.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()}
pub fn strpath(p:&Path)->String{p.to_string_lossy().into_owned()}
pub fn local(p:&Path)->R<PathBuf>{
    if !p.is_absolute(){return Err("需要本地绝对路径".into());}
    #[cfg(windows)] {
        use std::path::{Component,Prefix};
        if !matches!(p.components().next(),Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_))){
            return Err("仅支持本地磁盘文件".into());
        }
    }
    Ok(p.to_path_buf())
}
pub fn canonical(p:&Path)->R<PathBuf>{
    let p=fs::canonicalize(local(p)?).map_err(err)?;
    #[cfg(windows)]
    if let Some(s)=p.to_str().and_then(|s|s.strip_prefix(r"\\?\")){return local(Path::new(s));}
    local(&p)
}
pub fn read_bounded(p:&Path)->R<String>{
    let mut v=Vec::new();
    fs::File::open(p).map_err(err)?.take((MAX_TEXT+1) as u64).read_to_end(&mut v).map_err(err)?;
    if v.len()>MAX_TEXT{return Err("文件太大".into());}
    if v.starts_with(&[0xff,0xfe]) || v.starts_with(&[0xfe,0xff]){
        if v.len()%2!=0{return Err("UTF-16 文件不完整".into());}
        let u: Vec<_>=v[2..].chunks_exact(2).map(|p|if v[0]==0xff{u16::from_le_bytes([p[0],p[1]])}else{u16::from_be_bytes([p[0],p[1]])}).collect();
        return String::from_utf16(&u).map_err(err);
    }
    if v.starts_with(&[0xef,0xbb,0xbf]){v.drain(..3);}
    String::from_utf8(v).map_err(|_|"请选择 UTF-8 或带 BOM 的 UTF-16 文件".into())
}
pub fn write_atomic(p:&Path,body:&[u8])->R<()>{
    if body.len()>MAX_TEXT{return Err("文件太大".into());}
    let mut f=NamedTempFile::new_in(p.parent().ok_or("路径无效")?).map_err(err)?;
    f.write_all(body).map_err(err)?;f.as_file().sync_all().map_err(err)?;
    f.persist(p).map_err(err)?;Ok(())
}
fn command(exe:&Path)->Command{
    let mut c=Command::new(exe);c.stdin(Stdio::null());
    #[cfg(windows)] c.creation_flags(0x08000000);
    c
}
pub fn ffmpeg(exe:&Path)->Command{
    let mut c=command(exe);c.args(["-nostdin","-hide_banner"]);c
}
pub fn add_input(c:&mut Command,file:&Path){
    c.args(["-protocol_whitelist","file","-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,aac,flac,ogg,asf,aiff","-i"]).arg(file);
}
#[derive(Clone, Default, Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct MediaInfo{pub duration:f64,pub width:u32,pub height:u32,pub fps:f64,pub bitrate:u64,pub has_audio:bool,pub video_codec:String,pub audio_codec:String}
fn parse_probe(log:&str)->R<MediaInfo>{
    let d=Regex::new(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)").unwrap();
    let d=d.captures(log).ok_or("FFmpeg 未识别媒体时长")?;
    let n=|i:usize|d[i].parse::<f64>().unwrap_or(0.);
    let stream=Regex::new(r": (?:Video|Audio): ([a-zA-Z0-9_]+)").unwrap();
    let dimensions=Regex::new(r"\b(\d{2,5})x(\d{2,5})\b").unwrap();
    let fps=Regex::new(r"(\d+(?:\.\d+)?) fps").unwrap();
    let mut m=MediaInfo{duration:n(1)*3600.+n(2)*60.+n(3),..Default::default()};
    for line in log.lines().filter(|line|line.trim_start().starts_with("Stream #")){
        let Some(kind)=stream.captures(line) else{continue;};
        if line.contains(": Audio: ") && !m.has_audio {m.has_audio=true;m.audio_codec=kind[1].into();}
        if line.contains(": Video: ") && !line.contains("(attached pic)") && m.video_codec.is_empty(){
            m.video_codec=kind[1].into();
            if let Some(dim)=dimensions.captures(line){m.width=dim[1].parse().unwrap_or(0);m.height=dim[2].parse().unwrap_or(0);}
            if let Some(fps)=fps.captures(line){m.fps=fps[1].parse().unwrap_or(0.);}
        }
    }
    if !m.has_audio && m.video_codec.is_empty(){return Err("没有可导入的音视频轨".into());}
    Ok(m)
}
pub fn probe(exe:&Path,file:&Path)->R<MediaInfo>{
    // 图片没有音视频时长：用 ffmpeg 读取真实尺寸，合成一个足够长的素材时长供 B-roll 使用。
    if is_image(file){
        let mut c=ffmpeg(exe);c.arg("-i").arg(file);let out=c.output().map_err(err)?;
        let log=String::from_utf8_lossy(&out.stderr);
        let dims=Regex::new(r"\b(\d{2,5})x(\d{2,5})\b").unwrap();
        let (width,height)=dims.captures(&log).map(|d|(d[1].parse().unwrap_or(0),d[2].parse().unwrap_or(0))).unwrap_or((0,0));
        if width==0||height==0{return Err("无法识别图片尺寸".into());}
        return Ok(MediaInfo{duration:3600.,width,height,fps:30.,has_audio:false,video_codec:"image".into(),..Default::default()});
    }
    let mut c=ffmpeg(exe);add_input(&mut c,file);let out=c.output().map_err(err)?;
    parse_probe(&String::from_utf8_lossy(&out.stderr))
}
#[derive(Clone,Debug,Deserialize,Serialize,PartialEq)]
pub struct Cue{pub index:usize,pub start:f64,pub end:f64,pub text:String}
fn stamp(s:&str)->Option<f64>{
    let mut p=s.split_whitespace().next()?.split(':');
    let h=p.next()?.parse::<u32>().ok()?;
    let m=p.next()?.parse::<u32>().ok()?;
    let s=p.next()?.replace(',',".").parse::<f64>().ok()?;
    (m<60&&(0. ..60.).contains(&s)&&p.next().is_none()).then_some(h as f64*3600.+m as f64*60.+s)
}
pub fn parse_srt(text:&str)->Vec<Cue>{
    let t=text.trim_start_matches('\u{feff}').replace("\r\n","\n").replace('\r',"\n");
    let mut out=Vec::new();
    let mut time=None;
    let mut body=Vec::new();
    let add=|out:&mut Vec<Cue>,time:&mut Option<(f64,f64)>,body:&mut Vec<&str>|{
        if let Some((a,b))=time.take(){out.push(Cue{index:out.len()+1,start:a,end:b,text:body.join("\n")});}
        body.clear();
    };
    for line in t.lines(){
        if line.trim().is_empty(){add(&mut out,&mut time,&mut body);continue;}
        if let Some((a,b))=line.split_once("-->").and_then(|(a,b)|Some((stamp(a)?,stamp(b)?))){
            add(&mut out,&mut time,&mut body);
            if b>a{time=Some((a,b));}
        }else if time.is_some(){body.push(line);}
    }
    add(&mut out,&mut time,&mut body);out
}
pub fn run(c:&mut Command,cancel:&AtomicBool,timeout:Duration,progress:impl Fn(u32)+Send+'static)->R<()>{
    if cancel.load(Ordering::Acquire){return Err("转写已取消".into());}
    let mut child=c.stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(err)?;
    let stderr=child.stderr.take().unwrap();
    let drain=thread::spawn(move||{
        let mut reader=BufReader::new(stderr);
        let mut buf=Vec::new();
        let mut last=None;
        let mut tail=String::new();
        loop{
            buf.clear();
            match reader.by_ref().take(4096).read_until(b'\n',&mut buf){Ok(0)|Err(_)=>break,_=>{}}
            let line=String::from_utf8_lossy(&buf);
            if let Some(p)=line.split_once("whisper_print_progress_callback:")
                .and_then(|(_,l)|l.split_once('=')).and_then(|(_,p)|p.trim().strip_suffix('%'))
                .and_then(|p|p.parse::<u32>().ok()).filter(|p|*p<=100&&last.is_none_or(|l|*p>l)){
                last=Some(p);progress(p);
            }
            if !line.trim().is_empty(){tail=line.chars().take(700).collect();}
        }
        tail
    });
    let elapsed=Instant::now();
    let status=loop{
        if cancel.load(Ordering::Acquire)||elapsed.elapsed()>timeout{
            let _=child.kill();let _=child.wait();let _=drain.join();
            return Err(if cancel.load(Ordering::Acquire){"转写已取消"}else{"媒体处理超时"}.into());
        }
        match child.try_wait(){
            Ok(Some(status))=>break status,
            Ok(None)=>thread::sleep(Duration::from_millis(35)),
            Err(e)=>{let _=child.kill();let _=child.wait();let _=drain.join();return Err(err(e));}
        }
    };
    let tail=drain.join().unwrap_or_default();
    if cancel.load(Ordering::Acquire){return Err("转写已取消".into());}
    if !status.success(){return Err(format!("媒体处理失败 ({status})：{}",tail.trim()));}
    Ok(())
}
fn parse_whisper(text:&str,language:&str)->R<Value>{
    let p:Value=serde_json::from_str(text).map_err(err)?;
    let segments:Vec<_>=p["transcription"].as_array().ok_or("缺少 Whisper 字幕输出")?.iter().filter_map(|s|{
        let a=s["offsets"]["from"].as_f64()?/1000.;
        let b=s["offsets"]["to"].as_f64()?/1000.;
        let text=s["text"].as_str()?;
        (a>=0.&&b>a&&!text.trim().is_empty()).then_some((a,b,text))
    }).enumerate().map(|(i,(start,end,text))|Cue{index:i+1,start,end,text:text.to_owned()}).collect();
    Ok(json!({"language":p["result"]["language"].as_str().unwrap_or(language),"segments":segments}))
}
pub fn transcribe(ff:&Path,cli:&Path,model:&Path,source:&Path,language:&str,threads:Option<usize>,cancel:&AtomicBool,stage:impl Fn(&str),progress:impl Fn(u32)+Send+'static)->R<Value>{
    let tmp=tempfile::tempdir().map_err(err)?;
    let wav=tmp.path().join("audio.wav");
    let out=tmp.path().join("transcript");
    stage("提取音频中");
    let mut audio=ffmpeg(ff);audio.args(["-v","error"]);add_input(&mut audio,source);
    audio.args(["-map","0:a:0","-vn","-ac","1","-ar","16000","-c:a","pcm_s16le","-y"]).arg(&wav);
    run(&mut audio,cancel,Duration::from_secs(7200), |_|{})?;
    stage("识别中");
    let cpus=thread::available_parallelism().map(usize::from).unwrap_or(2);
    let threads=threads.unwrap_or(cpus/2).clamp(1,cpus).to_string();
    let mut asr=command(cli);
    asr.arg("-m").arg(model).arg("-f").arg(&wav).args(["-l",language,"-t",&threads,"-oj","-pp","-of"]).arg(&out);
    run(&mut asr,cancel,Duration::from_secs(43200),progress)?;
    parse_whisper(&read_bounded(&out.with_extension("json"))?,language)
}
pub fn waveform(ff:&Path,file:&Path,buckets:usize,duration:f64)->R<Value>{
    if duration<=0.{return Err("音轨时长无效".into());}
    let count=buckets.clamp(16,4096);
    let total=(duration*8000.).ceil().max(1.) as u64;
    let mut peaks=vec![0u16;count];
    let mut c=ffmpeg(ff);c.args(["-v","error"]);add_input(&mut c,file);
    let mut child=c.args(["-map","0:a:0","-vn","-ac","1","-ar","8000","-f","s16le","pipe:1"])
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(err)?;
    let mut stream=child.stdout.take().unwrap();
    let mut pos=0u64;
    let mut buf=[0u8;16384];
    let mut leftover=None;
    let read=loop{
        let n=match stream.read(&mut buf){Ok(0)=>break Ok(()),Ok(n)=>n,Err(e)=>break Err(err(e))};
        let mut chunk=&buf[..n];
        let mut sample=|bytes:[u8;2]|{
            let i=((pos.saturating_mul(count as u64)/total) as usize).min(count-1);
            peaks[i]=peaks[i].max(i16::from_le_bytes(bytes).unsigned_abs());pos+=1;
        };
        if let Some(v)=leftover.take(){sample([v,chunk[0]]);chunk=&chunk[1..];}
        let pairs=chunk.chunks_exact(2);
        leftover=pairs.remainder().first().copied();
        for pair in pairs{sample([pair[0],pair[1]]);}
    };
    if read.is_err(){let _=child.kill();}
    let status=child.wait().map_err(err)?;
    read?;
    if !status.success(){return Err("波形读取失败".into());}
    Ok(json!({"duration":duration,"peaks":peaks.into_iter().map(|p|p as f32/32768.).collect::<Vec<_>>()}))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn subtitle_timing(){let c=parse_srt("1\r\n00:00:01,200 --> 00:00:02,500\r\n中文\r\nHello\r\n");assert_eq!(c,vec![Cue{index:1,start:1.2,end:2.5,text:"中文\nHello".into()}]);}
    #[test] fn replaces_text_atomically(){let d=tempfile::tempdir().unwrap();let p=d.path().join("test.txt");write_atomic(&p,b"old").unwrap();write_atomic(&p,"新".as_bytes()).unwrap();assert_eq!(read_bounded(&p).unwrap(),"新");}
    #[test] fn keeps_whisper_timestamps(){let v=parse_whisper(r#"{"result":{"language":"zh"},"transcription":[{"offsets":{"from":120,"to":450},"text":"测试"}]}"#,"auto").unwrap();assert_eq!(v["segments"][0]["start"],0.12);assert_eq!(v["segments"][0]["text"],"测试");}
    #[test] fn ignores_attached_cover(){let v=parse_probe("Duration: 00:00:03.21\n Stream #0:0: Audio: mp3, 4000Hz\n Stream #0:1: Video: png, 40x80 (attached pic)").unwrap();assert_eq!(v.duration,3.21);assert!(v.has_audio);assert!(v.video_codec.is_empty());}
}
