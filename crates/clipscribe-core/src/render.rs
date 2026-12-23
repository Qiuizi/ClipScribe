use crate::native::{self as n,Cue,R};
use serde::Deserialize;
use std::{path::Path,sync::atomic::AtomicBool,time::Duration};
#[derive(Clone,Copy,Deserialize)] pub struct Range{start:f64,end:f64}
#[derive(Default,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Options{start:Option<f64>,end:Option<f64>,ranges:Option<Vec<Range>>,speed:Option<f64>,volume:Option<f64>,aspect:Option<String>,fade_in:Option<f64>,fade_out:Option<f64>,quality:Option<String>,subtitles:Option<Vec<Cue>>}
fn number(v:Option<f64>,fallback:f64,lo:f64,hi:f64)->R<f64>{let v=v.unwrap_or(fallback);if v.is_finite()&&(lo..=hi).contains(&v){Ok(v)}else{Err("剪辑参数无效".into())}}
fn stamp(t:f64)->String{let m=(t*1000.).round() as u64;format!("{:02}:{:02}:{:02},{:03}",m/3600000,m/60000%60,m/1000%60,m%1000)}
fn subtitles(cues:&[Cue],ranges:&[Range],speed:f64)->String{
    use std::fmt::Write;let mut out=String::new();let mut elapsed=0.;let mut i=1;
    for r in ranges{for c in cues{
        let a=c.start.max(r.start);let b=c.end.min(r.end);
        if b>a&&!c.text.trim().is_empty(){let _=writeln!(out,"{i}\n{} --> {}\n{}\n",stamp(elapsed+(a-r.start)/speed),stamp(elapsed+(b-r.start)/speed),c.text.replace("\r\n","\n").replace("\n\n","\n"));i+=1;}
    }elapsed+=(r.end-r.start)/speed;}out
}
pub fn export(ff:&Path,source:&Path,target:&Path,format:&str,o:Options)->R<u64>{
    let m=n::probe(ff,source)?;let video=format=="mp4";let audio=m.has_audio;
    if (video&&m.video_codec.is_empty())||(!video&&!audio){return Err("没有可导出的轨道".into());}
    let speed=number(o.speed,1.,0.25,4.)?;let volume=number(o.volume,1.,0.,4.)?;
    let raw=o.ranges.unwrap_or_else(||vec![Range{start:o.start.unwrap_or(0.),end:o.end.unwrap_or(m.duration)}]);
    if raw.is_empty()||raw.len()>128{return Err("请保留 1 到 128 个片段".into());}
    let ranges=raw.into_iter().map(|r|{
        if !r.start.is_finite()||!r.end.is_finite(){return Err("剪辑时间无效".into());}
        let r=Range{start:r.start.clamp(0.,m.duration),end:r.end.clamp(0.,m.duration)};
        if r.end-r.start<0.03{Err("片段太短".into())}else{Ok(r)}
    }).collect::<R<Vec<_>>>()?;
    let duration=ranges.iter().map(|r|(r.end-r.start)/speed).sum::<f64>();
    let fi=number(o.fade_in,0.,0.,3600.)?.min(duration);let fo=number(o.fade_out,0.,0.,3600.)?.min(duration);
    let dir=tempfile::tempdir().map_err(n::err)?;
    let mut filters=Vec::new();let mut input=String::new();
    for (i,r) in ranges.iter().enumerate(){
        if video{filters.push(format!("[0:V:0]trim=start={}:end={},setpts=(PTS-STARTPTS)/{speed}[v{i}]",r.start,r.end));input.push_str(&format!("[v{i}]"));}
        if audio{
            let mut tempo=speed;let mut chain=String::new();
            while tempo<0.5{chain.push_str(",atempo=0.5");tempo*=2.;}
            while tempo>2.{chain.push_str(",atempo=2");tempo/=2.;}
            if (tempo-1.).abs()>0.00001{chain.push_str(&format!(",atempo={tempo}"));}
            filters.push(format!("[0:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS{chain}[a{i}]",r.start,r.end));input.push_str(&format!("[a{i}]"));
        }
    }
    filters.push(format!("{input}concat=n={}:v={}:a={}{}{}",ranges.len(),video as u8,audio as u8,if video{"[vc]"}else{""},if audio{"[ac]"}else{""}));
    if audio{filters.push(format!("[ac]volume={volume}[outa]"));}
    if video{
        let mut vf=match o.aspect.as_deref(){
            Some("vertical")=>"scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2",
            Some("horizontal")=>"scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
            Some("square")=>"scale=720:720:force_original_aspect_ratio=decrease,pad=720:720:(ow-iw)/2:(oh-ih)/2",_=>"pad=ceil(iw/2)*2:ceil(ih/2)*2"
        }.to_owned();vf.push_str(",setsar=1");
        if fi>0.{vf.push_str(&format!(",fade=t=in:st=0:d={fi}"));}
        if fo>0.{vf.push_str(&format!(",fade=t=out:st={}:d={fo}",duration-fo));}
        if let Some(cues)=o.subtitles {
            if cues.len().saturating_mul(ranges.len())>2_000_000{return Err("字幕和片段组合太多，请分批导出".into());}
            let text=subtitles(&cues,&ranges,speed);if !text.is_empty(){
                n::write_atomic(&dir.path().join("timeline.srt"),text.as_bytes())?;vf.push_str(",subtitles=timeline.srt");
            }
        }
        filters.push(format!("[vc]{vf}[outv]"));
    }
    let temp=tempfile::Builder::new().prefix(".clipscribe-").suffix(&format!(".{format}")).tempfile_in(target.parent().ok_or("输出路径无效")?).map_err(n::err)?;
    let mut c=n::ffmpeg(ff);c.current_dir(dir.path()).args(["-loglevel","error"]);n::add_input(&mut c,source);
    c.arg("-filter_complex").arg(filters.join(";"));
    if video{let crf=match o.quality.as_deref(){Some("high")=>"18",Some("low")=>"26",_=>"22"};
        c.args(["-map","[outv]","-c:v","libx264","-preset","veryfast","-crf",crf,"-pix_fmt","yuv420p","-movflags","+faststart"]);
    }
    if audio{c.args(["-map","[outa]"]);match format{
        "wav"=>{c.args(["-c:a","pcm_s16le"]);},"mp3"=>{c.args(["-c:a","libmp3lame","-q:a","2"]);},_=>{c.args(["-c:a","aac","-b:a","192k"]);},
    }}
    c.arg("-y").arg(temp.path());
    n::run(&mut c,&AtomicBool::new(false),Duration::from_secs(14400),|_|{})?;
    let bytes=temp.as_file().metadata().map_err(n::err)?.len();
    if bytes==0{return Err("输出为空，目标未覆盖".into());}
    temp.as_file().sync_all().map_err(n::err)?;temp.persist(target).map_err(n::err)?;Ok(bytes)
}
#[cfg(test)]
mod tests{
    use super::*;
    use std::process::Command;
    #[test] fn moves_cues_with_reordered_cuts(){
        let text=subtitles(&[Cue{index:1,start:10.,end:11.,text:"保留".into()}],&[Range{start:9.,end:12.}],2.);
        assert!(text.contains("00:00:00,500 --> 00:00:01,000"));
    }
    #[test] fn actual_local_ffmpeg_workflow(){
        let ff = if let Some(explicit) = std::env::var_os("CLIPSCRIBE_TEST_FFMPEG") {
            let path = std::path::PathBuf::from(explicit);
            assert!(path.is_file(), "CLIPSCRIBE_TEST_FFMPEG does not identify a file");
            path
        } else if cfg!(windows) {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/ffmpeg/ffmpeg.exe")
        } else {
            std::path::PathBuf::from("/usr/bin/ffmpeg")
        };
        if !ff.is_file(){
            if cfg!(windows) { panic!("Missing bundled FFmpeg at {}", ff.display()); }
            eprintln!("Skipping FFmpeg integration outside Windows: {}", ff.display());
            return;
        }
        // An absolute path is required when the export changes the subprocess working directory.
        let ff = n::canonical(&ff).expect("Resolve test FFmpeg executable");
        let ff = ff.as_path();
        let tmp=tempfile::tempdir().unwrap();let src=tmp.path().join("input.mp4");let dst=tmp.path().join("out.mp4");
        assert!(Command::new(ff).args(["-v","error","-f","lavfi","-i","color=c=black:s=160x90:r=25","-f","lavfi","-i","sine=frequency=1000","-t","4","-c:v","libx264","-c:a","aac"]).arg(&src).status().unwrap().success());
        let m=n::probe(ff,&src).unwrap();assert_eq!(m.video_codec,"h264");assert!(m.has_audio);
        let w=n::waveform(ff,&src,120,m.duration).unwrap();let p=w["peaks"].as_array().unwrap();
        assert_eq!(p.len(),120);assert!(p.iter().any(|v|v.as_f64().unwrap_or(0.)>0.05));
        let range=vec![Range{start:2.,end:3.},Range{start:0.,end:1.}];
        assert!(export(ff,&src,&dst,"mp4",Options{ranges:Some(range),subtitles:Some(vec![Cue{index:1,start:0.1,end:0.7,text:"Test".into()}]),..Default::default()}).unwrap()>1000);
        assert!((n::probe(ff,&dst).unwrap().duration-2.).abs()<0.2);
        let old=std::fs::read(&dst).unwrap();
        assert!(export(ff,&src,&dst,"mp4",Options{end:Some(0.),..Default::default()}).is_err());
        assert_eq!(std::fs::read(&dst).unwrap(),old);
        for format in ["wav","mp3","m4a"]{
            let out=tmp.path().join(format!("audio.{format}"));
            assert!(export(ff,&src,&out,format,Options{start:Some(1.),end:Some(3.),volume:Some(0.5),..Default::default()}).unwrap()>500);
            let m=n::probe(ff,&out).unwrap();assert!(m.has_audio);assert!(m.video_codec.is_empty());assert!((m.duration-2.).abs()<0.2);
        }
    }
}
