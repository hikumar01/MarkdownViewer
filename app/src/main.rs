#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod access;
mod app_menu;
mod commands;
mod disk;
mod protocol;

use tauri::{Emitter, Listener, Manager};

const APP_NAME: &str = "Markdown Viewer";

pub struct WatcherState(pub std::sync::Mutex<Option<notify::RecommendedWatcher>>);

// Holds a file path queued during cold launch (RunEvent::Opened fires before
// the WebView is ready, so the open-file emit is dropped). The frontend pops
// this once on DOMContentLoaded to recover the path.
pub struct PendingOpen(pub std::sync::Mutex<Option<String>>);

/// Validates a path string from untrusted input (argv, deep links, OS file-association).
/// Thin Option-returning wrapper around the shared document path validator for
/// callers that should silently drop on failure (so invalid or dangerous paths
/// are never forwarded to the frontend).
fn safe_document_path(s: &str) -> Option<String> {
    commands::document::canonical_document(s)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

/// Validates a document the OS handed to the app (Finder, "Open With",
/// single-instance forwarding, or a confirmed deep link), records it as
/// user-chosen, and returns the canonical path to forward to the frontend.
fn grant_trusted_document<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    path: &str,
) -> Option<String> {
    let canonical = commands::document::canonical_document(path).ok()?;
    app.state::<access::AccessState>()
        .grant_document(&canonical);
    Some(canonical.to_string_lossy().into_owned())
}

/// Hands a granted document to the frontend: queued for cold launch (the
/// WebView may not be listening yet) and emitted for the running case.
fn deliver_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: String) {
    *app.state::<PendingOpen>()
        .0
        .lock()
        .unwrap_or_else(|p| p.into_inner()) = Some(path.clone());
    let _ = app.emit("open-file", path);
}

/// Extracts the filesystem path from a markdownviewer:// deep-link URL.
/// Requires the canonical 3-slash form "markdownviewer:///path/to/file.md"
/// (empty authority + absolute path). Rejects non-empty authority
/// (e.g. "markdownviewer://hostname/path") to prevent hostname injection.
/// Percent-escapes are decoded exactly once, so "%20" becomes a space and a
/// double-encoded "%252E" stays the literal name "%2E" rather than ".".
fn path_from_deep_link(url: &str) -> Option<String> {
    let rest = url.strip_prefix("markdownviewer://")?;
    if !rest.starts_with('/') {
        return None;
    }
    let decoded = urlencoding::decode(rest).ok()?;
    Some(
        protocol::fs_path_from_url_path(&decoded)
            .to_string_lossy()
            .into_owned(),
    )
}

/// Main-window navigation allowlist. Rendered Markdown never navigates the app
/// window: links are routed by the frontend, and anything that slips through
/// (an SVG anchor, a scripted location change) is cancelled here instead of
/// replacing the app with content that could call IPC commands.
fn is_app_url(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        _ => dev_url.is_some_and(|dev| dev.origin() == url.origin()),
    }
}

fn navigation_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            // The Vite dev server is an app origin only in debug builds.
            let dev_url = if cfg!(debug_assertions) {
                webview.config().build.dev_url.clone()
            } else {
                None
            };
            let allowed = is_app_url(url, dev_url.as_ref());
            if !allowed {
                eprintln!("Blocked navigation to {url}");
            }
            allowed
        })
        .build()
}

/// Records native drag-and-drop paths so `classify_drop` only accepts paths
/// the OS reported, never paths invented by the webview.
fn record_drag(access: &access::AccessState, event: &tauri::DragDropEvent) {
    match event {
        tauri::DragDropEvent::Enter { paths, .. } => access.set_drag(paths.clone(), false),
        tauri::DragDropEvent::Drop { paths, .. } => access.set_drag(paths.clone(), true),
        tauri::DragDropEvent::Leave => access.clear_drag(),
        _ => {}
    }
}

/// Guards against off-screen window restoration. `tauri-plugin-window-state`
/// has a long-standing macOS bug: it reads `outer_position()` (which includes an
/// invisible title-bar offset) and re-applies that offset on restore, so the
/// saved rect drifts downward on each launch and — in packaged builds — can end
/// up below the visible screen. (Disconnecting a monitor between launches causes
/// the same "restored off-screen" symptom on every platform.)
///
/// After the plugin has restored the window, validate the rect against the
/// window's monitor (falling back to the primary monitor when the window is so
/// far off-screen that it reports none) and clamp it fully back into bounds. A
/// single launch heals a bad saved position; a window already fully on-screen is
/// left untouched, so normal position memory still works.
fn ensure_window_on_screen<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };

    let monitor = match window.current_monitor() {
        Ok(Some(m)) => Some(m),
        _ => window.primary_monitor().ok().flatten(),
    };
    let Some(monitor) = monitor else { return };

    let m_pos = monitor.position();
    let m_size = monitor.size();
    let (win_w, win_h) = (size.width as i32, size.height as i32);
    let (mon_x, mon_y) = (m_pos.x, m_pos.y);
    let (mon_w, mon_h) = (m_size.width as i32, m_size.height as i32);

    // Largest top-left that still keeps the window fully inside the monitor; when
    // the window is bigger than the monitor, pin to the monitor's top-left.
    let max_x = (mon_x + mon_w - win_w).max(mon_x);
    let max_y = (mon_y + mon_h - win_h).max(mon_y);
    let new_x = pos.x.clamp(mon_x, max_x);
    let new_y = pos.y.clamp(mon_y, max_y);

    if new_x != pos.x || new_y != pos.y {
        let _ = window.set_position(tauri::PhysicalPosition::new(new_x, new_y));
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(navigation_guard())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = argv.get(1)
                && let Some(safe) = grant_trusted_document(app, path)
            {
                let _ = app.emit("open-file", safe);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .manage(WatcherState(std::sync::Mutex::new(None)))
        .manage(commands::folder::FolderState::default())
        .manage(PendingOpen(std::sync::Mutex::new(None)))
        .manage(commands::menu::RecentPaths::default())
        .manage(app_menu::ShellState::default())
        .manage(access::AccessState::default())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::DragDrop(drag) => {
                record_drag(&window.state::<access::AccessState>(), drag);
            }
            // Text commands follow window focus (a native dialog has its own
            // text fields), and minimizing also moves focus.
            tauri::WindowEvent::Focused(_) => app_menu::apply(window.app_handle()),
            _ => {}
        })
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(drag) = event {
                record_drag(&webview.state::<access::AccessState>(), drag);
            }
        })
        .register_uri_scheme_protocol("markdownviewer", protocol::handle)
        .setup(|app| {
            // Grants persist next to the app's other data; if the directory
            // cannot be resolved, grants last for this session only.
            match app.path().app_data_dir() {
                Ok(dir) => app.state::<access::AccessState>().load(&dir),
                Err(err) => eprintln!("Access grants will not persist: {err}"),
            }
            app_menu::build(app.handle())?;

            // The window-state plugin restores position during window creation
            // (before this hook runs); pull the window back on-screen if that
            // restore placed it off the visible area. See ensure_window_on_screen.
            if let Some(window) = app.get_webview_window("main") {
                ensure_window_on_screen(&window);
            }

            app.on_menu_event(|app, event| app_menu::handle_click(app, event.id().as_ref()));

            // Any website or app can launch a markdownviewer:// link, so the
            // user confirms natively before the named file is opened.
            let handle = app.handle().clone();
            app.listen("deep-link://new-url", move |event| {
                let Ok(urls) = serde_json::from_str::<Vec<String>>(event.payload()) else {
                    return;
                };
                let Some(path) = urls.first().and_then(|url| path_from_deep_link(url)) else {
                    return;
                };
                let Some(safe) = safe_document_path(&path) else {
                    return;
                };
                let handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let message = format!("A link asked {APP_NAME} to open:\n\n{safe}");
                    if access::confirm(&handle, "Open Linked File?", message, "Open").await
                        && let Some(granted) = grant_trusted_document(&handle, &safe)
                    {
                        deliver_open(&handle, granted);
                    }
                });
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::file::watch_file,
            commands::file::unwatch_file,
            commands::document::read_document,
            commands::document::write_document,
            commands::document::write_document_as,
            commands::recovery::save_recovery,
            commands::recovery::read_recovery,
            commands::recovery::clear_recovery,
            commands::folder::open_folder,
            commands::folder::list_directory,
            commands::folder::close_folder,
            commands::folder::search_folder,
            commands::folder::cancel_folder_search,
            commands::folder::classify_drop,
            commands::menu::sync_shell,
            commands::menu::sync_recent_menu,
            commands::system::set_window_title,
            commands::system::open_url,
            commands::system::get_pending_open,
            commands::system::open_file_dialog,
            commands::system::save_file_dialog,
            commands::system::open_folder_dialog,
            commands::system::exit_application,
            commands::system::forget_access_grants,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS: file opened from Finder, on cold launch or while running.
            // Covers double-click on .md/.markdown and "Open With" when the
            // app is the chosen handler. URLs arrive as file:///path/to/file.md.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    if url.scheme() == "file"
                        && let Ok(path) = url.to_file_path()
                        && let Some(safe) = grant_trusted_document(app, &path.to_string_lossy())
                    {
                        deliver_open(app, safe);
                    }
                }
                app_menu::show_window(app);
            }

            // macOS: closing the window only hides it (below), so a Dock-icon
            // click must bring it back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                app_menu::show_window(app);
            }

            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } = &event
                && let Some(window) = app.get_webview_window(label)
            {
                api.prevent_close();
                let _ = window.hide();
                // Nothing on screen for document commands to act on.
                app_menu::apply(app);
            }

            let dirty = || app.state::<app_menu::ShellState>().has_unsaved_changes();
            let needs_confirmation = match &event {
                tauri::RunEvent::ExitRequested { api, .. } if dirty() => {
                    api.prevent_exit();
                    true
                }
                #[cfg(not(target_os = "macos"))]
                tauri::RunEvent::WindowEvent {
                    event: tauri::WindowEvent::CloseRequested { api, .. },
                    ..
                } if dirty() => {
                    api.prevent_close();
                    true
                }
                _ => false,
            };
            if needs_confirmation {
                if let Some(window) = app.get_webview_window("main")
                    && let Err(err) = window.show().and_then(|_| window.set_focus())
                {
                    eprintln!("Could not show unsaved-changes confirmation: {err}");
                }
                if let Err(err) = app.emit("request-exit", ()) {
                    eprintln!("Could not request unsaved-changes confirmation: {err}");
                }
            }

            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    // --- path_from_deep_link ---------------------------------------------

    #[test]
    fn deep_link_extracts_path_from_canonical_three_slash_form() {
        assert_eq!(
            path_from_deep_link("markdownviewer:///Users/me/doc.md").as_deref(),
            Some("/Users/me/doc.md"),
        );
    }

    #[test]
    fn deep_link_decodes_percent_escapes_once() {
        assert_eq!(
            path_from_deep_link("markdownviewer:///Users/me/My%20Notes/%C3%A9.md").as_deref(),
            Some("/Users/me/My Notes/é.md"),
        );
        assert_eq!(
            path_from_deep_link("markdownviewer:///docs/%252E%252E/x.md").as_deref(),
            Some("/docs/%2E%2E/x.md"),
        );
        assert_eq!(path_from_deep_link("markdownviewer:///bad%FF.md"), None);
    }

    // --- is_app_url ---------------------------------------------------------

    #[test]
    fn navigation_allows_only_app_origins() {
        let url = |s: &str| tauri::Url::parse(s).unwrap();
        for allowed in [
            "tauri://localhost/index.html#heading",
            "http://tauri.localhost/",
            "https://tauri.localhost/assets/x.js",
            "about:blank",
        ] {
            assert!(is_app_url(&url(allowed), None), "{allowed}");
        }
        for blocked in [
            "markdownviewer:///Users/me/evil.svg",
            "file:///etc/passwd",
            "https://example.com/",
            "https://tauri.localhost.example.com/",
            "tauri://evil/",
            "data:text/html,hi",
            "http://localhost:1420/",
        ] {
            assert!(!is_app_url(&url(blocked), None), "{blocked}");
        }
        let dev = url("http://localhost:1420");
        assert!(is_app_url(
            &url("http://localhost:1420/src/main.ts"),
            Some(&dev)
        ));
        assert!(!is_app_url(&url("http://localhost:1421/"), Some(&dev)));
    }

    #[test]
    fn deep_link_rejects_non_empty_authority() {
        // markdownviewer://hostname/path — only two slashes between scheme and
        // first path segment means "hostname" is parsed as authority, not path.
        assert_eq!(path_from_deep_link("markdownviewer://evil/path.md"), None);
    }

    #[test]
    fn deep_link_rejects_wrong_scheme() {
        assert_eq!(path_from_deep_link("file:///etc/passwd"), None);
        assert_eq!(path_from_deep_link("http://example.com/x.md"), None);
    }

    #[test]
    fn deep_link_rejects_garbage() {
        assert_eq!(path_from_deep_link(""), None);
        assert_eq!(path_from_deep_link("markdownviewer:"), None);
        assert_eq!(path_from_deep_link("markdownviewer://"), None);
    }

    // --- safe_document_path -----------------------------------------------

    #[test]
    fn safe_path_returns_canonical_string_for_valid_md_file() {
        let dir = tempdir().unwrap();
        let f = dir.path().join("a.md");
        fs::write(&f, "x").unwrap();
        let result = safe_document_path(f.to_str().unwrap()).unwrap();
        assert_eq!(result, fs::canonicalize(&f).unwrap().to_string_lossy());
    }

    #[test]
    fn safe_path_accepts_text() {
        let dir = tempdir().unwrap();
        let f = dir.path().join("a.txt");
        fs::write(&f, "x").unwrap();
        assert!(safe_document_path(f.to_str().unwrap()).is_some());
    }

    #[test]
    fn safe_path_returns_none_for_missing_file() {
        assert!(safe_document_path("/does/not/exist/x.md").is_none());
    }

    #[test]
    fn safe_path_returns_none_for_directory() {
        let dir = tempdir().unwrap();
        assert!(safe_document_path(dir.path().to_str().unwrap()).is_none());
    }
}
