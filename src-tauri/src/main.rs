#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod backend;
mod gateway;
mod setup;
use tauri::{Emitter, Manager};
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let state = backend::State::new(app.handle()).map_err(std::io::Error::other)?;
            app.manage(state);
            Ok(())
        })
        .on_window_event(|window,event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. })=event {
                if let Some(local)=paths.first().and_then(|p|backend::accept_drop(window.app_handle(),p)) {
                    let _=window.emit("clipscribe-drop",local);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            backend::settings_get, backend::settings_set, backend::pick_output_dir, backend::ffmpeg_status,
            backend::pick_media, backend::pick_subtitle, backend::probe_media, backend::media_path, backend::read_subtitle, backend::export_text,
            backend::waveform, backend::media_export,
            backend::project_open, backend::project_save, backend::project_recent, backend::read_autosave, backend::autosave,
            backend::tasks, backend::asr_status, backend::asr_start, backend::asr_cancel, backend::pick_model,
            backend::window_minimize, backend::window_toggle, backend::window_close,
            gateway::gateway_execute, gateway::ai_chat, gateway::ai_status, gateway::mcp_status,
            gateway::preview_media, gateway::pick_path,
            setup::setup_download, setup::setup_cancel_download
        ])
        .run(tauri::generate_context!())
        .expect("failed to launch ClipScribe Rust Preview");
}
