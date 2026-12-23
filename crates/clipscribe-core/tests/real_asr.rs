use clipscribe_core::native;
use std::{path::Path, sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}}};
#[test]
#[ignore="requires upstream whisper-cli, a model and a WAV fixture"]
fn real_inference_progress_and_retry() {
    let ff=std::env::var("CLIP_TEST_FFMPEG").unwrap_or_else(|_|"/usr/bin/ffmpeg".into());
    let cli=std::env::var("CLIP_TEST_WHISPER").unwrap();
    let model=std::env::var("CLIP_TEST_MODEL").unwrap();
    let input=std::env::var("CLIP_TEST_WAV").unwrap();
    let ff=Path::new(&ff);let cli=Path::new(&cli);let model=Path::new(&model);let input=Path::new(&input);
    let cancel=AtomicBool::new(false);
    let failure=native::transcribe(ff,cli,model,input,"en",Some(2),&cancel,|stage|{
        if stage=="识别中"{cancel.store(true,Ordering::Release);}
    },|_|{});
    assert_eq!(failure.unwrap_err(),"转写已取消");
    let events=Arc::new(Mutex::new(Vec::new()));
    let ticks=events.clone();
    let output=native::transcribe(ff,cli,model,input,"en",Some(2),&AtomicBool::new(false),|_|{},move |p|ticks.lock().unwrap().push(p)).unwrap();
    let all=output["segments"].as_array().unwrap();
    let body=all.iter().filter_map(|s|s["text"].as_str()).collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    assert!(body.contains("country"),"unexpected recognition: {body}");
    assert!(all.iter().all(|s|s["end"].as_f64()>s["start"].as_f64()));
    assert_eq!(events.lock().unwrap().last(),Some(&100));
}
