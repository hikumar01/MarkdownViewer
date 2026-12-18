//! Rust-owned grants for the documents and folders the user chose.
//!
//! The webview renders untrusted Markdown, so a webview-supplied path is never
//! trusted alone. Grants come only from native flows (dialogs, OS opens,
//! confirmed deep links, native drops) and persist for Recents and restore.
//! Any other path needs a native confirmation, which the webview cannot answer.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const MAX_DOCUMENTS: usize = 500;
const MAX_FOLDERS: usize = 100;
const STORE_FILE: &str = "access-grants.json";

/// Declined or already prompting; the frontend treats it as a silent cancel.
pub const NOT_GRANTED: &str = "Access was not granted";

#[derive(Debug, PartialEq)]
pub enum Decision {
    Allow,
    Ask,
    Deny,
}

#[derive(Default, Serialize, Deserialize, Debug, PartialEq)]
struct Grants {
    documents: Vec<PathBuf>,
    folders: Vec<PathBuf>,
}

#[derive(Default)]
struct Session {
    grants: Grants,
    store: Option<PathBuf>,
    // Its directory scopes link navigation and the image protocol.
    current_document: Option<PathBuf>,
    // Only the newest completed read sets current_document, as the frontend
    // discards superseded loads.
    reads_started: u64,
    read_shown: u64,
    // Exact Save As dialog result; consumed by one write.
    save_target: Option<PathBuf>,
    // Latest native drag event; webview drop paths must match it.
    drag: Vec<PathBuf>,
    dropped: bool,
    // Declined this session, so content cannot re-prompt.
    denied: HashSet<PathBuf>,
    // A confirmation is showing; further requests are refused, not stacked.
    prompting: bool,
}

impl Session {
    fn persist(&self) {
        let Some(store) = &self.store else { return };
        let result = store
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| serde_json::to_vec(&self.grants).map_err(std::io::Error::other))
            .and_then(|bytes| std::fs::write(store, bytes));
        if let Err(err) = result {
            eprintln!("Could not save access grants: {err}");
        }
    }
}

#[derive(Default)]
pub struct AccessState(Mutex<Session>);

impl AccessState {
    fn lock(&self) -> MutexGuard<'_, Session> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Loads and persists grants in `dir`; an unreadable store starts empty.
    /// Grants made before loading stay newest, since macOS can deliver a
    /// launch file open before setup runs.
    pub fn load(&self, dir: &Path) {
        let store = dir.join(STORE_FILE);
        let mut grants: Grants = std::fs::read(&store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let mut session = self.lock();
        let mut changed = false;
        for path in session.grants.documents.iter().rev() {
            changed |= remember(&mut grants.documents, path, MAX_DOCUMENTS);
        }
        for path in session.grants.folders.iter().rev() {
            changed |= remember(&mut grants.folders, path, MAX_FOLDERS);
        }
        session.grants = grants;
        session.store = Some(store);
        if changed {
            session.persist();
        }
    }

    pub fn grant_document(&self, canonical: &Path) {
        let mut session = self.lock();
        session.denied.remove(canonical);
        if remember(&mut session.grants.documents, canonical, MAX_DOCUMENTS) {
            session.persist();
        }
    }

    pub fn grant_folder(&self, canonical: &Path) {
        let mut session = self.lock();
        session.denied.remove(canonical);
        if remember(&mut session.grants.folders, canonical, MAX_FOLDERS) {
            session.persist();
        }
    }

    pub fn has_document(&self, canonical: &Path) -> bool {
        self.lock().grants.documents.iter().any(|p| p == canonical)
    }

    pub fn has_folder(&self, canonical: &Path) -> bool {
        self.lock().grants.folders.iter().any(|p| p == canonical)
    }

    fn deny(&self, canonical: &Path) {
        self.lock().denied.insert(canonical.to_path_buf());
    }

    pub fn is_denied(&self, canonical: &Path) -> bool {
        self.lock().denied.contains(canonical)
    }

    /// Sequence number used to ignore superseded reads.
    pub fn begin_read(&self) -> u64 {
        let mut session = self.lock();
        session.reads_started += 1;
        session.reads_started
    }

    /// Records the shown document by the path the frontend resolves links from.
    /// Ignored if a newer read was already shown.
    pub fn set_current_document(&self, read: Option<u64>, path: &Path) {
        let mut session = self.lock();
        if let Some(read) = read {
            if read < session.read_shown {
                return;
            }
            session.read_shown = read;
        }
        session.current_document = Some(path.to_path_buf());
    }

    pub fn current_document(&self) -> Option<PathBuf> {
        self.lock().current_document.clone()
    }

    pub fn current_dir(&self) -> Option<PathBuf> {
        self.current_document()?.parent().map(Path::to_path_buf)
    }

    fn within_current_dir(&self, requested: &Path) -> bool {
        self.current_dir()
            .is_some_and(|dir| lexically_within(&dir, requested))
    }

    /// Drops every grant except `keep`. Session declines survive, so refused
    /// paths still cannot re-prompt.
    pub fn forget_grants(&self, keep: &[PathBuf]) {
        let mut session = self.lock();
        session.grants.documents.retain(|p| keep.contains(p));
        session.grants.folders.retain(|p| keep.contains(p));
        session.persist();
    }

    /// Whether the webview may read a file outside an open folder. Markdown
    /// beside the current document is allowed so relative links work, but only
    /// if it also resolves there: a sibling symlink to an outside file would
    /// otherwise become a grant (and a save target) without a prompt.
    pub fn document_decision(
        &self,
        requested: &Path,
        canonical: &Path,
        markdown: bool,
    ) -> Decision {
        let sibling_markdown =
            markdown && self.within_current_dir(requested) && self.within_current_dir(canonical);
        if self.has_document(canonical) || sibling_markdown {
            Decision::Allow
        } else if self.is_denied(canonical) {
            Decision::Deny
        } else {
            Decision::Ask
        }
    }

    /// Reserves the single confirmation slot; `None` while another prompt is open.
    fn begin_prompt(&self) -> Option<PromptGuard<'_>> {
        let mut session = self.lock();
        if session.prompting {
            return None;
        }
        session.prompting = true;
        Some(PromptGuard(self))
    }

    pub fn set_save_target(&self, path: Option<PathBuf>) {
        self.lock().save_target = path;
    }

    /// Consumes the Save As target only on an exact match.
    pub fn take_save_target(&self, path: &Path) -> bool {
        let mut session = self.lock();
        if session.save_target.as_deref() == Some(path) {
            session.save_target = None;
            true
        } else {
            false
        }
    }

    pub fn set_drag(&self, paths: Vec<PathBuf>, dropped: bool) {
        let mut session = self.lock();
        session.drag = paths;
        session.dropped = dropped;
    }

    /// Keeps a completed drop, since some platforms report Leave after Drop.
    pub fn clear_drag(&self) {
        let mut session = self.lock();
        if !session.dropped {
            session.drag.clear();
        }
    }

    /// `Some(dropped)` only if every path came from the latest native drag.
    pub fn drag_status(&self, paths: &[String]) -> Option<bool> {
        let session = self.lock();
        let known = !paths.is_empty()
            && paths
                .iter()
                .all(|p| session.drag.iter().any(|d| d == Path::new(p)));
        known.then_some(session.dropped)
    }
}

struct PromptGuard<'a>(&'a AccessState);

impl Drop for PromptGuard<'_> {
    fn drop(&mut self) {
        self.0.lock().prompting = false;
    }
}

/// Ok if already allowed or natively confirmed. Declines are remembered for
/// the session so content cannot re-prompt.
pub async fn authorize<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    decision: Decision,
    canonical: &Path,
    title: &str,
    message: String,
) -> Result<(), String> {
    use tauri::Manager;
    let access = app.state::<AccessState>();
    match decision {
        Decision::Allow => Ok(()),
        Decision::Deny => Err(NOT_GRANTED.into()),
        Decision::Ask => {
            let Some(_guard) = access.begin_prompt() else {
                return Err(NOT_GRANTED.into());
            };
            if confirm(app, title, message, "Open").await {
                Ok(())
            } else {
                access.deny(canonical);
                Err(NOT_GRANTED.into())
            }
        }
    }
}

/// Moves `path` to the front of a capped MRU list; false if already there.
fn remember(list: &mut Vec<PathBuf>, path: &Path, cap: usize) -> bool {
    if list.first().map(PathBuf::as_path) == Some(path) {
        return false;
    }
    list.retain(|p| p != path);
    list.insert(0, path.to_path_buf());
    list.truncate(cap);
    true
}

fn normalized(path: &Path) -> Option<String> {
    let text = path.to_str()?.replace('\\', "/");
    // Windows canonical paths carry the verbatim prefix; frontend paths do not.
    let text = text.strip_prefix("//?/").map(str::to_owned).unwrap_or(text);
    Some(if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    })
}

/// True when `path` is strictly below `dir` with no `.`/`..` segments.
/// Lexical so symlinked asset folders keep working; callers still
/// canonicalize and re-validate the target before reading.
pub fn lexically_within(dir: &Path, path: &Path) -> bool {
    let (Some(dir), Some(path)) = (normalized(dir), normalized(path)) else {
        return false;
    };
    let Some(rest) = path
        .strip_prefix(dir.trim_end_matches('/'))
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return false;
    };
    !rest.is_empty()
        && rest
            .split('/')
            .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// Native OK/Cancel prompt; drawn outside the webview, so content cannot answer it.
pub async fn confirm<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: String,
    ok_label: &str,
) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok_label.into(),
            "Cancel".into(),
        ))
        .show(move |answer| {
            let _ = tx.send(answer);
        });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false))
        .await
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn grants_are_most_recent_first_capped_and_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let access = AccessState::default();
        access.load(dir.path());
        for i in 0..MAX_DOCUMENTS + 2 {
            access.grant_document(&p(&format!("/docs/{i}.md")));
        }
        access.grant_document(&p("/docs/5.md"));
        access.grant_folder(&p("/projects"));
        assert!(access.has_document(&p("/docs/5.md")));
        assert!(
            !access.has_document(&p("/docs/0.md")),
            "oldest grant evicted"
        );
        assert!(access.has_folder(&p("/projects")));
        assert!(!access.has_folder(&p("/docs")));

        let restored = AccessState::default();
        restored.load(dir.path());
        assert_eq!(restored.lock().grants, access.lock().grants);
        assert_eq!(restored.lock().grants.documents[0], p("/docs/5.md"));
        assert_eq!(restored.lock().grants.documents.len(), MAX_DOCUMENTS);
    }

    #[test]
    fn forgetting_keeps_only_open_locations_and_declines() {
        let dir = tempfile::tempdir().unwrap();
        let access = AccessState::default();
        access.load(dir.path());
        access.grant_document(&p("/docs/open.md"));
        access.grant_document(&p("/docs/old.md"));
        access.grant_folder(&p("/projects"));
        access.grant_folder(&p("/archive"));
        access.deny(&p("/secret"));

        access.forget_grants(&[p("/docs/open.md"), p("/projects")]);
        assert!(access.has_document(&p("/docs/open.md")));
        assert!(!access.has_document(&p("/docs/old.md")));
        assert!(access.has_folder(&p("/projects")));
        assert!(!access.has_folder(&p("/archive")));
        assert!(
            access.is_denied(&p("/secret")),
            "declines survive forgetting"
        );

        let restored = AccessState::default();
        restored.load(dir.path());
        assert_eq!(restored.lock().grants, access.lock().grants);

        access.forget_grants(&[]);
        let restored = AccessState::default();
        restored.load(dir.path());
        assert_eq!(restored.lock().grants, Grants::default());
    }

    #[test]
    fn grants_made_before_load_survive_it() {
        let dir = tempfile::tempdir().unwrap();
        let earlier = AccessState::default();
        earlier.load(dir.path());
        earlier.grant_document(&p("/docs/stored.md"));
        earlier.grant_document(&p("/docs/launch.md"));
        earlier.grant_folder(&p("/projects"));

        // macOS delivers a launch file open before setup loads the store.
        let access = AccessState::default();
        access.grant_document(&p("/docs/new.md"));
        access.grant_document(&p("/docs/launch.md"));
        access.load(dir.path());
        assert_eq!(
            access.lock().grants.documents,
            [
                p("/docs/launch.md"),
                p("/docs/new.md"),
                p("/docs/stored.md")
            ]
        );
        assert!(access.has_folder(&p("/projects")));

        let restored = AccessState::default();
        restored.load(dir.path());
        assert_eq!(restored.lock().grants, access.lock().grants);
    }

    #[test]
    fn corrupt_store_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(STORE_FILE), b"{not json").unwrap();
        let access = AccessState::default();
        access.load(dir.path());
        assert!(!access.has_document(&p("/docs/a.md")));
    }

    #[test]
    fn denial_is_remembered_until_a_trusted_grant() {
        let access = AccessState::default();
        access.deny(&p("/secret"));
        assert!(access.is_denied(&p("/secret")));
        access.grant_document(&p("/secret"));
        assert!(!access.is_denied(&p("/secret")));
    }

    #[test]
    fn document_decision_allows_grants_and_sibling_markdown_only() {
        let access = AccessState::default();
        access.set_current_document(None, &p("/docs/guide.md"));
        access.grant_document(&p("/elsewhere/notes.txt"));
        let decide = |requested: &str, markdown| {
            access.document_decision(&p(requested), &p(requested), markdown)
        };
        assert_eq!(decide("/elsewhere/notes.txt", false), Decision::Allow);
        assert_eq!(decide("/docs/sub/other.md", true), Decision::Allow);
        assert_eq!(decide("/docs/sub/notes.txt", false), Decision::Ask);
        assert_eq!(decide("/docs/../home/.zshrc", true), Decision::Ask);
        assert_eq!(decide("/home/me/.zshrc", false), Decision::Ask);
        access.deny(&p("/home/me/.zshrc"));
        assert_eq!(decide("/home/me/.zshrc", false), Decision::Deny);
    }

    #[test]
    fn sibling_symlink_to_outside_markdown_asks() {
        let access = AccessState::default();
        access.set_current_document(None, &p("/docs/guide.md"));
        let decide = |requested: &str, canonical: &str| {
            access.document_decision(&p(requested), &p(canonical), true)
        };
        assert_eq!(decide("/docs/link.md", "/private/diary.md"), Decision::Ask);
        assert_eq!(
            decide("/docs/link.md", "/docs/sub/real.md"),
            Decision::Allow
        );
    }

    #[test]
    fn only_one_prompt_at_a_time() {
        let access = AccessState::default();
        let guard = access.begin_prompt().expect("first prompt");
        assert!(access.begin_prompt().is_none());
        drop(guard);
        assert!(access.begin_prompt().is_some());
    }

    #[test]
    fn save_target_matches_exactly_once() {
        let access = AccessState::default();
        access.set_save_target(Some(p("/docs/new.md")));
        assert!(!access.take_save_target(&p("/docs/other.md")));
        assert!(access.take_save_target(&p("/docs/new.md")));
        assert!(!access.take_save_target(&p("/docs/new.md")));
    }

    #[test]
    fn drag_paths_must_come_from_the_native_event() {
        let access = AccessState::default();
        assert_eq!(access.drag_status(&["/a.md".into()]), None);
        access.set_drag(vec![p("/a.md"), p("/b")], false);
        assert_eq!(access.drag_status(&["/a.md".into()]), Some(false));
        assert_eq!(
            access.drag_status(&["/a.md".into(), "/etc/passwd".into()]),
            None
        );
        assert_eq!(access.drag_status(&[]), None);
        access.clear_drag();
        assert_eq!(access.drag_status(&["/a.md".into()]), None);
        access.set_drag(vec![p("/a.md")], true);
        access.clear_drag();
        assert_eq!(access.drag_status(&["/a.md".into()]), Some(true));
    }

    #[test]
    fn current_directory_scopes_lexically() {
        let access = AccessState::default();
        assert!(!access.within_current_dir(&p("/docs/a.png")));
        access.set_current_document(None, &p("/docs/guide.md"));
        assert_eq!(access.current_dir(), Some(p("/docs")));
        assert!(access.within_current_dir(&p("/docs/img/a.png")));
        assert!(!access.within_current_dir(&p("/docs")));
        assert!(!access.within_current_dir(&p("/docs/../etc/passwd")));
        assert!(!access.within_current_dir(&p("/docs/./a.png")));
        assert!(!access.within_current_dir(&p("/docsx/a.png")));
        assert!(!access.within_current_dir(&p("/other/a.png")));
    }

    #[test]
    fn superseded_reads_do_not_move_the_current_directory() {
        let access = AccessState::default();
        let older = access.begin_read();
        let newer = access.begin_read();
        access.set_current_document(Some(newer), &p("/new/b.md"));
        access.set_current_document(Some(older), &p("/old/a.md"));
        assert_eq!(access.current_dir(), Some(p("/new")));
        assert_eq!(access.current_document(), Some(p("/new/b.md")));
        access.set_current_document(None, &p("/saved/c.md"));
        assert_eq!(access.current_dir(), Some(p("/saved")));
    }

    #[test]
    fn lexical_scope_handles_root_and_trailing_separators() {
        assert!(lexically_within(&p("/"), &p("/a.png")));
        assert!(lexically_within(&p("/docs/"), &p("/docs/a.png")));
        assert!(!lexically_within(&p("/docs"), &p("/docs//a.png")));
        assert!(!lexically_within(&p("/docs"), &p("relative/a.png")));
    }
}
