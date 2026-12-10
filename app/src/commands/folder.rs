//! Lazy directory listings with a separate, non-recursive explorer watcher.

use super::document::path_kind;
use crate::access::{self, AccessState};
use notify::Watcher;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[derive(Default)]
pub struct FolderState(pub Mutex<FolderSession>);

#[derive(Default)]
pub struct FolderSession {
    id: u64,
    root: Option<PathBuf>,
    watcher: Option<notify::RecommendedWatcher>,
    search: Arc<AtomicU64>,
}

impl FolderState {
    pub(crate) fn root_for(&self, id: u64) -> Result<PathBuf, String> {
        let session = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if session.id != id {
            return Err("Folder session changed".into());
        }
        session.root.clone().ok_or("No folder open".into())
    }

    pub(crate) fn open_root(&self) -> Option<PathBuf> {
        self.0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .root
            .clone()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    id: u64,
    path: String,
    watch_error: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    kind: &'static str,
    reason: Option<String>,
    target_path: Option<String>,
    is_symlink: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    entries: Vec<Entry>,
    next_offset: Option<usize>,
    watch_error: Option<String>,
}

/// Opens a folder the user chose before (dialog, drop or an earlier session);
/// any other folder needs a native confirmation first.
#[tauri::command]
pub async fn open_folder(
    path: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, FolderState>,
) -> Result<Folder, String> {
    let root = tauri::async_runtime::spawn_blocking(move || {
        let root = std::fs::canonicalize(path).map_err(|_| "Folder not found".to_string())?;
        if !root.is_dir() {
            return Err("Not a folder".to_string());
        }
        std::fs::read_dir(&root).map_err(|_| "Cannot read folder".to_string())?;
        Ok(root)
    })
    .await
    .map_err(|_| "Folder open failed".to_string())??;
    let app = window.app_handle().clone();
    let access = app.state::<AccessState>();
    let decision = if access.has_folder(&root) {
        access::Decision::Allow
    } else if access.is_denied(&root) {
        access::Decision::Deny
    } else {
        access::Decision::Ask
    };
    let message = format!(
        "{} was asked to open a folder you have not opened before:\n\n{}",
        crate::APP_NAME,
        root.display()
    );
    access::authorize(&app, decision, &root, "Open Folder?", message).await?;
    access.grant_folder(&root);
    let mut session = state.0.lock().unwrap_or_else(|p| p.into_inner());
    let id = session.id + 1;
    let mut watch_error = None;
    let watcher =
        notify::recommended_watcher(move |result: notify::Result<notify::Event>| match result {
            Ok(event) if !matches!(event.kind, notify::EventKind::Access(_)) => {
                let _ = window.emit("folder-changed", id);
            }
            Err(_) => {
                let _ = window.emit("folder-watch-error", id);
            }
            _ => {}
        })
        .and_then(|mut watcher| {
            watcher.watch(&root, notify::RecursiveMode::NonRecursive)?;
            Ok(watcher)
        })
        .map_err(|_| {
            watch_error = Some("Live folder updates unavailable; use Refresh".to_string());
        })
        .ok();
    let path = root.to_string_lossy().into_owned();
    session.search.store(u64::MAX, Ordering::Relaxed);
    *session = FolderSession {
        id,
        root: Some(root),
        watcher,
        search: Arc::new(AtomicU64::new(0)),
    };
    Ok(Folder {
        id,
        path,
        watch_error,
    })
}

pub(crate) fn canonical_within_root(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "Folder is outside the selected root".to_string())?;
    let mut current = root.to_path_buf();
    let mut ancestors = HashSet::from([root.to_path_buf()]);
    for component in relative.components() {
        if !matches!(component, std::path::Component::Normal(_)) {
            return Err("Invalid folder path".into());
        }
        current.push(component);
        let target = std::fs::canonicalize(&current)
            .map_err(|_| "Path is missing or contains a broken/cyclic symbolic link".to_string())?;
        if !target.starts_with(root) {
            return Err("Symbolic link target is outside the selected root".into());
        }
        if target.is_dir() && !ancestors.insert(target) {
            return Err("Symbolic link would create a folder cycle".into());
        }
    }
    let canonical = std::fs::canonicalize(path).map_err(|_| "Folder not found".to_string())?;
    if !canonical.starts_with(root) {
        return Err("Folder is outside the selected root".into());
    }
    Ok(canonical)
}

fn make_entry(root: &Path, parent: &Path, item: std::fs::DirEntry) -> Entry {
    let path = item.path();
    let file_type = item.file_type();
    let is_symlink = file_type.as_ref().is_ok_and(|t| t.is_symlink());
    let resolved = if is_symlink {
        canonical_within_root(root, &path)
    } else {
        Ok(parent.join(item.file_name()))
    };
    let (kind, reason, target_path) = match resolved {
        Err(reason) => ("unsupported", Some(reason), None),
        Ok(target) => {
            let metadata = if is_symlink {
                std::fs::metadata(&target).map(|m| m.file_type())
            } else {
                file_type
            };
            let (kind, reason) = match metadata {
                Ok(t) if t.is_dir() => ("directory", None),
                Ok(t) if t.is_file() => match path_kind(&target) {
                    Some(super::document::DocumentKind::Markdown) => ("markdown", None),
                    Some(_) => ("text", Some("UTF-8 text; validated when opened".into())),
                    None => ("unsupported", Some("Unsupported file type".into())),
                },
                _ => (
                    "unsupported",
                    Some("Not an accessible regular file or folder".into()),
                ),
            };
            (kind, reason, Some(target.to_string_lossy().into_owned()))
        }
    };
    Entry {
        name: item.file_name().to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        kind,
        reason,
        target_path,
        is_symlink,
    }
}

fn list_children(root: &Path, path: &Path, offset: usize) -> Result<Listing, String> {
    let canonical = canonical_within_root(root, path)?;
    // Keep the displayed alias path while authorizing its resolved target.
    let reader = std::fs::read_dir(path)
        .map_err(|_| "Cannot read folder (it may be inaccessible or removed)".to_string())?;
    let mut entries = Vec::new();
    for item in reader {
        let item = item.map_err(|_| "Cannot read a folder entry; retry the listing".to_string())?;
        entries.push(make_entry(root, &canonical, item));
    }
    entries.sort_by(|a, b| {
        (a.kind != "directory", a.name.to_lowercase(), &a.name).cmp(&(
            b.kind != "directory",
            b.name.to_lowercase(),
            &b.name,
        ))
    });
    let next_offset =
        (entries.len() > offset.saturating_add(1000)).then_some(offset.saturating_add(1000));
    Ok(Listing {
        entries: entries.into_iter().skip(offset).take(1000).collect(),
        next_offset,
        watch_error: None,
    })
}

#[tauri::command]
pub async fn list_directory(
    id: u64,
    path: String,
    offset: usize,
    state: tauri::State<'_, FolderState>,
) -> Result<Listing, String> {
    let root = state.root_for(id)?;
    let directory = PathBuf::from(path);
    let (mut result, watched_path) = tauri::async_runtime::spawn_blocking(move || {
        let watched_path = canonical_within_root(&root, &directory)?;
        let listing = list_children(&root, &directory, offset)?;
        Ok::<_, String>((listing, watched_path))
    })
    .await
    .map_err(|_| "Folder listing failed".to_string())??;
    let mut session = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if session.id != id {
        return Err("Folder session changed".into());
    }
    if let Some(watcher) = session.watcher.as_mut()
        && watcher
            .watch(&watched_path, notify::RecursiveMode::NonRecursive)
            .is_err()
    {
        result.watch_error = Some("Live updates unavailable for this folder; use Refresh".into());
    }
    Ok(result)
}

#[tauri::command]
pub fn close_folder(state: tauri::State<'_, FolderState>) {
    let mut session = state.0.lock().unwrap_or_else(|p| p.into_inner());
    let id = session.id + 1;
    session.search.store(u64::MAX, Ordering::Relaxed);
    *session = FolderSession {
        id,
        ..Default::default()
    };
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    entries: Vec<Entry>,
    truncated: bool,
    warnings: Vec<String>,
}

fn search_warning(warnings: &mut Vec<String>, path: &Path, error: impl std::fmt::Display) {
    if warnings.len() < 20 {
        warnings.push(format!("{}: {error}", path.display()));
    } else if warnings.len() == 20 {
        warnings.push("Additional filesystem errors omitted.".into());
    }
}

fn search_names(
    root: &Path,
    query: &str,
    cancelled: impl Fn() -> bool,
) -> Result<SearchResults, String> {
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.chars().count() > 256 {
        return Err("Search must contain 1 to 256 characters".into());
    }
    let mut pending = vec![root.to_path_buf()];
    let mut visited = HashSet::new();
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    let mut truncated = false;
    'walk: while let Some(path) = pending.pop() {
        if cancelled() {
            return Err("Search cancelled".into());
        }
        let canonical = match canonical_within_root(root, &path) {
            Ok(canonical) => canonical,
            Err(err) if path != root => {
                search_warning(&mut warnings, &path, err);
                continue;
            }
            Err(err) => return Err(err),
        };
        if !visited.insert(canonical.clone()) {
            continue;
        }
        let reader = match std::fs::read_dir(&path) {
            Ok(reader) => reader,
            Err(err) => {
                search_warning(&mut warnings, &path, err);
                continue;
            }
        };
        for item in reader {
            if cancelled() {
                return Err("Search cancelled".into());
            }
            if entries.len() >= 500 {
                truncated = true;
                break 'walk;
            }
            let item = match item {
                Ok(item) => item,
                Err(err) => {
                    search_warning(&mut warnings, &path, err);
                    continue;
                }
            };
            let entry = make_entry(root, &canonical, item);
            if entry.kind == "directory" {
                pending.push(PathBuf::from(&entry.path));
            }
            if entry.name.to_lowercase().contains(&query) {
                entries.push(entry);
            }
        }
    }
    entries.sort_by(|a, b| (a.kind != "directory", &a.path).cmp(&(b.kind != "directory", &b.path)));
    Ok(SearchResults {
        entries,
        truncated,
        warnings,
    })
}

#[tauri::command]
pub async fn search_folder(
    id: u64,
    request: u64,
    query: String,
    state: tauri::State<'_, FolderState>,
) -> Result<SearchResults, String> {
    let root = state.root_for(id)?;
    let token = {
        let session = state.0.lock().unwrap_or_else(|p| p.into_inner());
        if session.id != id {
            return Err("Folder session changed".into());
        }
        session.search.clone()
    };
    token.fetch_max(request, Ordering::Relaxed);
    let results = tauri::async_runtime::spawn_blocking(move || {
        search_names(&root, &query, || token.load(Ordering::Relaxed) != request)
    })
    .await
    .map_err(|_| "Folder search failed".to_string())??;
    state.root_for(id)?;
    Ok(results)
}

#[tauri::command]
pub fn cancel_folder_search(id: u64, request: u64, state: tauri::State<'_, FolderState>) {
    let session = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if session.id == id {
        session.search.fetch_max(request, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
pub struct DropTarget {
    path: String,
    kind: &'static str,
}

/// Picks the first openable path from a native drag. Paths must match the
/// latest OS drag event; after an actual drop, the chosen target is granted.
#[tauri::command]
pub async fn classify_drop(
    paths: Vec<String>,
    access: tauri::State<'_, AccessState>,
) -> Result<Option<DropTarget>, String> {
    if paths.len() > 100 {
        return Err("Drop at most 100 paths at once".into());
    }
    let Some(dropped) = access.drag_status(&paths) else {
        return Err("Dragged paths did not come from the system".into());
    };
    let target = classify_paths(paths).await?;
    if dropped && let Some(target) = &target {
        let path = Path::new(&target.path);
        if target.kind == "directory" {
            access.grant_folder(path);
        } else {
            access.grant_document(path);
        }
    }
    Ok(target)
}

async fn classify_paths(paths: Vec<String>) -> Result<Option<DropTarget>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        for path in paths {
            let canonical = std::fs::canonicalize(&path)
                .map_err(|e| format!("Cannot access dropped path {path}: {e}"))?;
            let kind = if canonical.is_dir() {
                "directory"
            } else if canonical.is_file() && path_kind(&canonical).is_some() {
                "file"
            } else {
                continue;
            };
            return Ok(Some(DropTarget {
                path: canonical.to_string_lossy().into_owned(),
                kind,
            }));
        }
        Ok(None)
    })
    .await
    .map_err(|_| "Drop validation failed".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn lists_hidden_nested_and_unsupported_entries_without_reading_contents() {
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join(".hidden"), "text").unwrap();
        fs::write(root.join("z.MD"), "# doc").unwrap();
        fs::write(root.join("image.png"), [0, 255]).unwrap();
        let listing = list_children(&root, &root, 0).unwrap();
        assert_eq!(listing.entries[0].kind, "directory");
        assert!(
            listing
                .entries
                .iter()
                .any(|e| e.name == ".hidden" && e.kind == "text")
        );
        assert!(
            listing
                .entries
                .iter()
                .any(|e| e.name == "image.png" && e.kind == "unsupported")
        );
        assert!(
            list_children(&root, &root.join("nested"), 0)
                .unwrap()
                .entries
                .is_empty()
        );
        assert!(list_children(&root, &root.join(".."), 0).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn cyclic_symlinks_are_visible_but_not_traversable() {
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        assert_eq!(
            list_children(&root, &root, 0).unwrap().entries[0].kind,
            "unsupported"
        );
        assert!(list_children(&root, &root.join("loop"), 0).is_err());
    }

    #[test]
    fn large_listings_are_paged_and_sibling_roots_are_rejected() {
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        for index in 0..1001 {
            fs::write(root.join(format!("{index:04}.txt")), "").unwrap();
        }
        let first = list_children(&root, &root, 0).unwrap();
        assert_eq!(first.entries.len(), 1000);
        assert_eq!(first.next_offset, Some(1000));
        let last = list_children(&root, &root, 1000).unwrap();
        assert_eq!(last.entries.len(), 1);
        assert_eq!(last.next_offset, None);
        let sibling = tempdir().unwrap();
        assert!(canonical_within_root(&root, sibling.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn follows_internal_links_without_losing_alias_paths_and_blocks_external_targets() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/notes.txt"), "text").unwrap();
        symlink(root.join("nested"), root.join("alias")).unwrap();
        symlink(root.join("nested/notes.txt"), root.join("readme.md")).unwrap();
        symlink(&root, root.join("nested/back")).unwrap();
        let outside = tempdir().unwrap();
        symlink(outside.path(), root.join("outside")).unwrap();
        symlink(root.join("missing"), root.join("broken")).unwrap();
        let listing = list_children(&root, &root, 0).unwrap();
        let file = listing
            .entries
            .iter()
            .find(|e| e.name == "readme.md")
            .unwrap();
        assert_eq!(file.kind, "text");
        assert!(file.is_symlink);
        for name in ["outside", "broken"] {
            assert_eq!(
                listing
                    .entries
                    .iter()
                    .find(|e| e.name == name)
                    .unwrap()
                    .kind,
                "unsupported"
            );
        }
        let children = list_children(&root, &root.join("alias"), 0).unwrap();
        let text = children
            .entries
            .iter()
            .find(|e| e.name == "notes.txt")
            .unwrap();
        assert_eq!(Path::new(&text.path), root.join("alias/notes.txt"));
        assert_eq!(
            text.target_path.as_deref(),
            root.join("nested/notes.txt").to_str()
        );
        assert!(canonical_within_root(&root, &root.join("alias/back")).is_err());
        assert_eq!(
            canonical_within_root(&root, &root.join("readme.md")).unwrap(),
            root.join("nested/notes.txt")
        );
    }

    #[test]
    fn searches_unexpanded_and_hidden_names_with_limits_and_cancellation() {
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/REPORT.MD"), "# doc").unwrap();
        fs::write(root.join(".report.txt"), "text").unwrap();
        let matches = search_names(&root, "report", || false).unwrap();
        assert_eq!(matches.entries.len(), 2);
        assert!(!matches.truncated);
        assert!(
            search_names(&root, "report", || true)
                .unwrap_err()
                .contains("cancelled")
        );
        let checks = std::cell::Cell::new(0);
        assert!(
            search_names(&root, "report", || {
                checks.set(checks.get() + 1);
                checks.get() > 2
            })
            .unwrap_err()
            .contains("cancelled")
        );
        assert!(search_names(&root, " ", || false).is_err());
        for index in 0..501 {
            fs::write(root.join(format!("match-{index}.txt")), "").unwrap();
        }
        let limited = search_names(&root, "match", || false).unwrap();
        assert_eq!(limited.entries.len(), 500);
        assert!(limited.truncated);
    }

    #[test]
    fn recursive_search_does_not_skip_deep_accessible_directories() {
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        let mut deep = root.clone();
        for _ in 0..257 {
            deep.push("d");
        }
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("deep-needle.txt"), "text").unwrap();
        let results = search_names(&root, "deep-needle", || false).unwrap();
        assert_eq!(results.entries.len(), 1);
        assert!(!results.truncated);
    }

    #[cfg(unix)]
    #[test]
    fn recursive_search_deduplicates_linked_directories_and_does_not_escape_root() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/find-me.txt"), "text").unwrap();
        symlink(root.join("nested"), root.join("alias")).unwrap();
        symlink(&root, root.join("nested/loop")).unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("find-me-outside.txt"), "text").unwrap();
        symlink(outside.path(), root.join("outside")).unwrap();
        let matches = search_names(&root, "find-me", || false).unwrap();
        assert_eq!(matches.entries.len(), 1);
        assert!(matches.entries[0].path.starts_with(root.to_str().unwrap()));
    }

    #[test]
    fn classifies_dotted_folders_and_extensionless_files_for_drop() {
        let dir = tempdir().unwrap();
        let folder = dir.path().join("folder.md");
        fs::create_dir(&folder).unwrap();
        let result = tauri::async_runtime::block_on(classify_paths(vec![
            folder.to_string_lossy().into_owned(),
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(result.kind, "directory");
        let file = dir.path().join("README");
        fs::write(&file, "text").unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(classify_paths(vec![
                file.to_string_lossy().into_owned()
            ]))
            .unwrap()
            .unwrap()
            .kind,
            "file"
        );
    }
}
