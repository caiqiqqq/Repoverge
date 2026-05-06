#[cfg(target_os = "macos")]
#[macro_use]
extern crate objc;

mod backend;

use std::fs::OpenOptions;
use std::io::Write;
use std::panic;
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use tauri::ActivationPolicy;
use tauri::{webview::PageLoadEvent, Manager, RunEvent, WindowEvent};

fn debug_log(message: &str) {
    let path = PathBuf::from("/tmp/repoverge-debug.log");
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{message}");
    }
    eprintln!("{message}");
}

#[cfg(target_os = "macos")]
fn set_macos_dock_icon() {
    use cocoa::appkit::NSImage;
    use cocoa::base::nil;
    use cocoa::foundation::NSData;

    let icon_bytes = include_bytes!("../icons/app-icon.png");
    unsafe {
        let data = NSData::dataWithBytes_length_(
            nil,
            icon_bytes.as_ptr() as *const std::os::raw::c_void,
            icon_bytes.len() as u64,
        );
        let image = NSImage::initWithData_(NSImage::alloc(nil), data);
        let app: *mut objc::runtime::Object =
            objc::msg_send![objc::class!(NSApplication), sharedApplication];
        let _: () = objc::msg_send![app, setApplicationIconImage: image];
    }
}

fn install_panic_hook() {
    panic::set_hook(Box::new(|info| {
        debug_log(&format!("panic: {info}"));
    }));
}

fn ensure_main_window_visible(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.center();
        let _ = window.set_focus();
        debug_log("ensured main window is visible");
    } else {
        debug_log("main window not found while ensuring visibility");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            backend::copy_text_to_clipboard,
            backend::get_git_settings,
            backend::update_git_settings,
            backend::apply_git_ignore_settings,
            backend::list_projects,
            backend::create_project,
            backend::update_project,
            backend::delete_project,
            backend::list_tasks,
            backend::get_task,
            backend::create_task,
            backend::update_task,
            backend::delete_task,
            backend::run_task,
            backend::send_chat_message,
            backend::respond_runtime_permission,
            backend::upload_chat_attachment,
            backend::get_chat_attachment_asset,
            backend::list_messages,
            backend::list_file_entries,
            backend::search_project_files,
            backend::search_skills,
            backend::read_project_file,
            backend::read_skill_file,
            backend::get_skill_agent_links,
            backend::enable_skill_for_agent,
            backend::disable_skill_for_agent,
            backend::terminal_spawn,
            backend::terminal_write,
            backend::terminal_resize,
            backend::terminal_kill,
            backend::execute_terminal_command,
            backend::complete_terminal_command,
            backend::start_service_process,
            backend::stop_service_process,
            backend::restart_service_process,
            backend::get_service_process_status,
            backend::scan_repos,
            backend::validate_repo,
            backend::open_folder,
            backend::open_editor,
            backend::get_git_branches,
            backend::get_git_status,
            backend::get_git_diff,
            backend::get_git_suggestions,
            backend::run_git_action,
        ])
        .setup(|app| {
            let window = app.get_webview_window("main").unwrap();
            let _ = window.set_title("Repoverge");
            debug_log("setup complete");
            debug_log("main window kept hidden until frontend is ready");

            #[cfg(target_os = "macos")]
            {
                let _ = app
                    .handle()
                    .set_activation_policy(ActivationPolicy::Regular);
                debug_log("activation policy set to regular");
                set_macos_dock_icon();
            }

            Ok(())
        })
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                debug_log(&format!("page load finished: {}", webview.label()));
                if webview.label() == "main" {
                    let window = webview.window();
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.center();
                    let _ = window.set_focus();
                    debug_log(&format!(
                        "window shown after page load: {}",
                        webview.label()
                    ));
                }
            }
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                debug_log(&format!("window close requested: {}", window.label()));
                #[cfg(debug_assertions)]
                {
                    if window.label() == "main" {
                        api.prevent_close();
                        debug_log("main window close prevented in debug mode");
                    }
                }
            }
            WindowEvent::Destroyed => {
                debug_log(&format!("window destroyed: {}", window.label()));
            }
            WindowEvent::Focused(focused) => {
                debug_log(&format!(
                    "window focus changed: {} => {}",
                    window.label(),
                    focused
                ));
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            debug_log(&format!("run event: exit requested code={code:?}"));
            #[cfg(debug_assertions)]
            {
                api.prevent_exit();
                debug_log("exit prevented in debug mode");
            }
        }
        RunEvent::Ready => {
            debug_log("run event: ready");
        }
        RunEvent::Resumed => {
            debug_log("run event: resumed");
            ensure_main_window_visible(app);
        }
        RunEvent::WindowEvent { label, event, .. } => {
            debug_log(&format!("run event window {label}: {event:?}"));
        }
        _ => {}
    });
}
