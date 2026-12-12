//! Watches the open document for external changes.

use std::path::Path;

use notify::event::ModifyKind;
use notify::{EventKind, RecursiveMode, Watcher};
use tauri::Emitter;

use crate::WatcherState;
use crate::access::AccessState;

/// The frontend event for a change at the watched `path`, if it needs one.
fn change_event(kind: &EventKind, path: &Path) -> Option<&'static str> {
    match kind {
        EventKind::Modify(ModifyKind::Name(_)) | EventKind::Remove(_) => {
            // A file still at the path means one was renamed over it (how this
            // app, VS Code and Vim save): a change, not a deletion. Windows
            // reports that as a removal, hence the same check.
            Some(if path.is_file() {
                "file-changed"
            } else {
                "file-deleted"
            })
        }
        EventKind::Modify(_) | EventKind::Create(_) => Some("file-changed"),
        _ => None,
    }
}

#[tauri::command]
pub fn watch_file(
    path: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, WatcherState>,
    access: tauri::State<'_, AccessState>,
) -> Result<(), String> {
    let canonical = super::document::canonical_document(&path)?;
    // Only granted documents, or events would reveal activity on any file.
    if !access.has_document(&canonical) {
        return Err("File access was not granted".to_string());
    }
    // Canonical, so the frontend gets a stable path however the file was opened.
    let path_str = canonical.to_string_lossy().into_owned();

    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(event) = result else { return };
        if let Some(name) = change_event(&event.kind, Path::new(&path_str)) {
            let _ = window.emit(name, &path_str);
        }
    })
    .map_err(|e| e.to_string())?;

    // Watch before storing, so a failure leaves the previous watcher intact.
    watcher
        .watch(&canonical, RecursiveMode::NonRecursive)
        .map_err(|e| e.to_string())?;

    // One watch at a time: replacing the stored watcher stops the old one.
    *state.0.lock().unwrap_or_else(|p| p.into_inner()) = Some(watcher);

    Ok(())
}

#[tauri::command]
pub fn unwatch_file(state: tauri::State<'_, WatcherState>) -> Result<(), String> {
    *state.0.lock().unwrap_or_else(|p| p.into_inner()) = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, DataChange, RemoveKind, RenameMode};

    #[test]
    fn a_replaced_file_is_a_change_but_a_vanished_one_is_a_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        std::fs::write(&path, "# Saved by renaming over the original").unwrap();
        let renames_and_removals = [
            EventKind::Modify(ModifyKind::Name(RenameMode::From)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(RemoveKind::File),
        ];
        for kind in &renames_and_removals {
            assert_eq!(change_event(kind, &path), Some("file-changed"), "{kind:?}");
        }

        std::fs::remove_file(&path).unwrap();
        for kind in &renames_and_removals {
            assert_eq!(change_event(kind, &path), Some("file-deleted"), "{kind:?}");
        }
    }

    #[test]
    fn writes_are_changes_and_reads_are_ignored() {
        let path = Path::new("/unused/notes.md");
        assert_eq!(
            change_event(
                &EventKind::Modify(ModifyKind::Data(DataChange::Content)),
                path
            ),
            Some("file-changed")
        );
        assert_eq!(
            change_event(&EventKind::Create(CreateKind::File), path),
            Some("file-changed")
        );
        // The app's own read of the document must not trigger another reload.
        assert_eq!(
            change_event(&EventKind::Access(AccessKind::Read), path),
            None
        );
    }
}
