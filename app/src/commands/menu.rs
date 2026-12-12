//! Menu commands: the frontend's report of what is open (`sync_shell`) and
//! the "Open Recent" submenu (`sync_recent_menu`). The menu itself, and the
//! rules that enable and check its items, are in `app_menu.rs`.

use std::path::Path;
use tauri::menu::{MenuItem, MenuItemKind, PredefinedMenuItem};

use crate::app_menu::{self, ShellReport, ShellState};

/// Bounds the IPC input only; how many recents are kept is set in
/// `ui/settings.ts`, which sends the whole list.
const MAX_MENU_PATHS: usize = 100;

/// Records what the frontend has open (`ui/shellReport.ts`) and updates the
/// menu from it. Not `async`, so it runs on the main thread like the menu.
#[tauri::command]
pub fn sync_shell(app: tauri::AppHandle, state: tauri::State<'_, ShellState>, report: ShellReport) {
    state.set_report(report);
    app_menu::apply(&app);
}

/// What a click on an "Open Recent" item asks for.
#[derive(Debug, PartialEq)]
pub enum RecentAction {
    Clear,
    OpenFile(String),
    OpenFolder(String),
}

/// Paths behind the "Open Recent" items, in menu order. Every rebuild bumps
/// `generation` and embeds it in all item ids ("rf-3-0", "rd-3-0", "rfc-3"),
/// so rebuilt items never collide with ids Tauri still holds from the previous
/// build and a click on a stale item is ignored instead of opening whatever
/// now sits at its index.
#[derive(Default, Debug)]
struct RecentMenu {
    files: Vec<String>,
    folders: Vec<String>,
    generation: u64,
}

impl RecentMenu {
    fn action(&self, id: &str) -> Option<RecentAction> {
        let (kind, rest) = id.split_once('-')?;
        let (generation, index) = match rest.split_once('-') {
            Some((generation, index)) => (generation, Some(index.parse::<usize>().ok()?)),
            None => (rest, None),
        };
        if generation.parse::<u64>().ok()? != self.generation {
            return None;
        }
        match (kind, index) {
            ("rfc", None) => Some(RecentAction::Clear),
            ("rf", Some(index)) => self.files.get(index).cloned().map(RecentAction::OpenFile),
            ("rd", Some(index)) => self
                .folders
                .get(index)
                .cloned()
                .map(RecentAction::OpenFolder),
            _ => None,
        }
    }
}

#[derive(Default)]
pub struct RecentPaths {
    menu: std::sync::Mutex<RecentMenu>,
    // Serializes rebuilds: overlapping syncs would interleave removals and
    // appends. Never taken on the main thread, which the rebuild waits on.
    rebuild: std::sync::Mutex<()>,
}

impl RecentPaths {
    fn menu(&self) -> std::sync::MutexGuard<'_, RecentMenu> {
        self.menu.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Maps a clicked menu item id to its action; `None` for other ids.
    pub fn action(&self, id: &str) -> Option<RecentAction> {
        self.menu().action(id)
    }

    pub fn has_items(&self) -> bool {
        let menu = self.menu();
        !menu.files.is_empty() || !menu.folders.is_empty()
    }
}

/// Menu label for a recent path: the name, then its parent with `~` for home.
fn recent_label(path: &str, home: Option<&str>) -> String {
    let path_ref = Path::new(path);
    let name = path_ref
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path);
    let parent = path_ref.parent().and_then(|p| p.to_str()).unwrap_or("");
    let parent = shorten_path_with_home(parent, home);
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{name}  {parent}")
    }
}

/// Rebuilds File → Open Recent from the lists the frontend keeps in
/// localStorage: recent files, then recent folders (each under a heading when
/// both are present), then "Clear Recent Items". The open document and folder
/// are listed too. Entries are not checked on disk; a missing path is reported
/// when clicked, with an offer to remove it.
///
/// Must be `async`: Tauri menu operations dispatch to the main thread, and a
/// sync command already runs there, so it would deadlock waiting for itself.
#[tauri::command]
pub async fn sync_recent_menu(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecentPaths>,
    files: Vec<String>,
    folders: Vec<String>,
) -> Result<(), String> {
    if files.len().saturating_add(folders.len()) > MAX_MENU_PATHS {
        return Err(format!("Open Recent takes at most {MAX_MENU_PATHS} paths"));
    }
    let _rebuilding = state.rebuild.lock().unwrap_or_else(|p| p.into_inner());

    // Invalidate the old items before touching the menu, so a click that
    // lands mid-rebuild maps to nothing rather than to a half-updated list.
    let generation = {
        let mut menu = state.menu();
        menu.generation += 1;
        menu.files.clear();
        menu.folders.clear();
        menu.generation
    };

    // menu.get() does not reliably locate nested submenus in all Tauri v2
    // builds, so walk the top-level menus for the "Open Recent" submenu.
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let Ok(top_items) = menu.items() else {
        return Ok(());
    };
    let mut found_sub = None;
    'search: for top in &top_items {
        let MenuItemKind::Submenu(top_sub) = top else {
            continue;
        };
        let Ok(children) = top_sub.items() else {
            continue;
        };
        for child in children {
            if let MenuItemKind::Submenu(sub) = child
                && sub.id().as_ref() == "recent-files-sub"
            {
                found_sub = Some(sub);
                break 'search;
            }
        }
    }
    let Some(sub) = found_sub else { return Ok(()) };

    // Remove exactly the snapshot count, so a misbehaving remove_at() on an
    // empty menu can never loop forever.
    let item_count = sub.items().map(|v| v.len()).unwrap_or(0);
    for _ in 0..item_count {
        let _ = sub.remove_at(0);
    }

    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .and_then(|h| h.into_string().ok());
    let both = !files.is_empty() && !folders.is_empty();
    let sections = [("Files", "rf", &files), ("Folders", "rd", &folders)];
    for (title, prefix, paths) in sections {
        if paths.is_empty() {
            continue;
        }
        if both {
            let heading = MenuItem::with_id(
                &app,
                format!("rfh-{generation}-{prefix}"),
                title,
                false,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            sub.append(&heading).map_err(|e| e.to_string())?;
        }
        for (idx, path) in paths.iter().enumerate() {
            let item = MenuItem::with_id(
                &app,
                format!("{prefix}-{generation}-{idx}"),
                recent_label(path, home.as_deref()),
                true,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            sub.append(&item).map_err(|e| e.to_string())?;
        }
        sub.append(&PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    let has_items = !files.is_empty() || !folders.is_empty();
    if !has_items {
        let empty = MenuItem::with_id(
            &app,
            format!("rfe-{generation}"),
            "No Recent Items",
            false,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        sub.append(&empty).map_err(|e| e.to_string())?;
        sub.append(&PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    let clear = MenuItem::with_id(
        &app,
        format!("rfc-{generation}"),
        "Clear Recent Items",
        has_items,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    sub.append(&clear).map_err(|e| e.to_string())?;

    {
        let mut menu = state.menu();
        if menu.generation == generation {
            menu.files = files;
            menu.folders = folders;
        }
    }
    // Clear Recent Items follows the list. Menu state changes on the main thread.
    let handle = app.clone();
    app.run_on_main_thread(move || app_menu::apply(&handle))
        .map_err(|e| e.to_string())
}

/// Replaces a leading `home` directory with `~`, only at a path-component
/// boundary so a sibling such as `/Users/alice2` is left alone.
fn shorten_path_with_home(path: &str, home: Option<&str>) -> String {
    if let Some(rest) = home.and_then(|home| path.strip_prefix(home))
        && (rest.is_empty() || rest.starts_with(['/', '\\']))
    {
        return format!("~{rest}");
    }
    path.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // --- shorten_path ------------------------------------------------------
    // Tests use the pure helper: mutating HOME races with tests on other threads.

    const HOME: Option<&str> = Some("/Users/alice");

    #[test]
    fn shorten_path_replaces_home_prefix_with_tilde() {
        assert_eq!(shorten_path_with_home("/Users/alice/docs", HOME), "~/docs");
        assert_eq!(
            shorten_path_with_home(r"C:\Users\alice\docs", Some(r"C:\Users\alice")),
            r"~\docs"
        );
    }

    #[test]
    fn shorten_path_leaves_non_home_paths_alone() {
        assert_eq!(shorten_path_with_home("/etc/nginx", HOME), "/etc/nginx");
        assert_eq!(
            shorten_path_with_home("/Users/bob/docs", HOME),
            "/Users/bob/docs"
        );
        assert_eq!(
            shorten_path_with_home("/Users/alice2/docs", HOME),
            "/Users/alice2/docs"
        );
        assert_eq!(
            shorten_path_with_home("/Users/alice/docs", None),
            "/Users/alice/docs"
        );
    }

    #[test]
    fn shorten_path_handles_home_exactly() {
        assert_eq!(shorten_path_with_home("/Users/alice", HOME), "~");
    }

    #[test]
    fn recent_label_shows_name_then_shortened_parent() {
        assert_eq!(
            recent_label("/Users/alice/docs/guide.md", HOME),
            "guide.md  ~/docs"
        );
        assert_eq!(recent_label("/Users/alice/notes", HOME), "notes  ~");
        assert_eq!(recent_label("/srv/wiki", HOME), "wiki  /srv");
    }

    // --- RecentMenu::action ------------------------------------------------

    fn recent_menu() -> RecentMenu {
        RecentMenu {
            files: vec!["/docs/a.md".into(), "/docs/b.txt".into()],
            folders: vec!["/projects".into()],
            generation: 3,
        }
    }

    #[test]
    fn recent_items_map_to_their_current_paths() {
        let menu = recent_menu();
        assert_eq!(
            menu.action("rf-3-1"),
            Some(RecentAction::OpenFile("/docs/b.txt".into()))
        );
        assert_eq!(
            menu.action("rd-3-0"),
            Some(RecentAction::OpenFolder("/projects".into()))
        );
        assert_eq!(menu.action("rfc-3"), Some(RecentAction::Clear));
    }

    #[test]
    fn stale_malformed_and_unrelated_ids_are_ignored() {
        let menu = recent_menu();
        for id in [
            "rf-2-0",
            "rfc-2",
            "rd-4-0", // another generation
            "rf-3-2",
            "rd-3-1", // past the end
            "rfe-3",
            "rfh-3-rf",
            "rf-3",
            "rd-3", // placeholder, heading, no index
            "rf-3-x",
            "rf-x-0",
            "rf-3-0-1", // malformed
            "open-file",
            "close-folder",
            "",
        ] {
            assert_eq!(menu.action(id), None, "{id}");
        }
    }
}
