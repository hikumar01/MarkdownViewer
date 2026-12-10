//! Bounded UTF-8 document I/O, shared by standalone opens and the explorer.

use crate::access::{self, AccessState};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::hash::{DefaultHasher, Hasher};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

pub(crate) const MAX_BYTES: u64 = 50 * 1024 * 1024;
const TOO_LARGE_TO_OPEN: &str = "File is too large to open (50 MB limit)";

/// Returned when a save finds that another program changed the file after it
/// was read or saved here. The UI matches this text to offer an overwrite.
const CHANGED_ON_DISK: &str = "The file was changed by another program";

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Markdown,
    Text,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    path: String,
    kind: DocumentKind,
    text: String,
    /// See `content_version`; passed back to `write_document`.
    version: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SavedDocument {
    path: String,
    version: String,
}

/// Identifies file content, so a save can tell whether the file still holds
/// what this app last read or wrote. Comparing content rather than the
/// modification time ignores programs that only touch the file.
fn content_version(bytes: &[u8]) -> String {
    let mut hasher = DefaultHasher::new();
    hasher.write(bytes);
    format!("{:016x}", hasher.finish())
}

pub(crate) fn path_kind(path: &Path) -> Option<DocumentKind> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "md" | "markdown" => Some(DocumentKind::Markdown),
        "txt" | "" => Some(DocumentKind::Text),
        _ => None,
    }
}

pub(crate) fn canonical_document(path: &str) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(path).map_err(|_| "File not found".to_string())?;
    if !canonical.is_file() {
        return Err("Not a regular file".into());
    }
    if path_kind(&canonical).is_none() {
        return Err("Only Markdown, .txt, and extensionless text files can be opened".into());
    }
    Ok(canonical)
}

fn validate_text(bytes: Vec<u8>) -> Result<String, String> {
    let text = String::from_utf8(bytes)
        .map_err(|_| "Unsupported encoding: UTF-8 text is required".to_string())?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || text.starts_with("%PDF-")
        || text.starts_with("PK\u{3}\u{4}")
    {
        return Err("Binary files cannot be opened as text".into());
    }
    Ok(text)
}

fn read_bounded(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|_| "Failed to read file".to_string())?;
    if file
        .metadata()
        .map_err(|_| "Failed to read file".to_string())?
        .len()
        > MAX_BYTES
    {
        return Err(TOO_LARGE_TO_OPEN.into());
    }
    // Limit the actual read too: the file may grow after metadata was checked.
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Failed to read file".to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(TOO_LARGE_TO_OPEN.into());
    }
    Ok(bytes)
}

fn read_canonical(canonical: PathBuf) -> Result<Document, String> {
    let bytes = read_bounded(&canonical)?;
    let version = content_version(&bytes);
    Ok(Document {
        kind: path_kind(&canonical).ok_or("Unsupported file")?,
        path: canonical.to_string_lossy().into_owned(),
        text: validate_text(bytes)?,
        version,
    })
}

pub(crate) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
    failure: &str,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| failure.to_string())?
}

/// Reads a document for display. With `folder_id`, the path must stay inside
/// that open folder. Without it, the document must have been chosen by the
/// user (see `access`), be Markdown beside the current document (a relative
/// link), or be confirmed in a native prompt. Successful reads become grants.
#[tauri::command]
pub async fn read_document(
    app: tauri::AppHandle,
    path: String,
    folder_id: Option<u64>,
    state: tauri::State<'_, super::folder::FolderState>,
) -> Result<Document, String> {
    let access = app.state::<AccessState>();
    let read = access.begin_read();
    let canonical = match folder_id {
        Some(id) => {
            let root = state.root_for(id)?;
            let requested = path.clone();
            blocking(
                move || {
                    super::folder::canonical_within_root(&root, Path::new(&requested))?;
                    canonical_document(&requested)
                },
                "Document read failed",
            )
            .await?
        }
        None => {
            let requested = path.clone();
            let canonical = blocking(
                move || canonical_document(&requested),
                "Document read failed",
            )
            .await?;
            let markdown = path_kind(&canonical) == Some(DocumentKind::Markdown);
            let decision = access.document_decision(Path::new(&path), &canonical, markdown);
            let message = format!(
                "{} was asked to open a file you have not opened before:\n\n{}",
                crate::APP_NAME,
                canonical.display()
            );
            access::authorize(&app, decision, &canonical, "Open File?", message).await?;
            canonical
        }
    };
    let document = blocking(
        {
            let canonical = canonical.clone();
            move || read_canonical(canonical)
        },
        "Document read failed",
    )
    .await?;
    if let Some(id) = folder_id {
        state.root_for(id)?;
    }
    access.grant_document(&canonical);
    access.set_current_document(Some(read), &canonical);
    Ok(document)
}

/// Numbers save temp files so concurrent saves in this process never collide.
static SAVE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Creates an empty hidden file beside `dest` that did not exist before.
fn create_temp_beside(dest: &Path) -> io::Result<PathBuf> {
    let parent = dest.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let name = dest.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let name = name.to_string_lossy();
    for _ in 0..16 {
        let sequence = SAVE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!(".{name}.{}-{sequence}.save", std::process::id()));
        // create_new never follows or reuses an existing entry.
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(_) => return Ok(temp),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn write_in_place(dest: &Path, content: &[u8]) -> io::Result<()> {
    let mut file = File::create(dest)?;
    file.write_all(content)?;
    file.sync_all()
}

/// Writes `content` to `temp` with `dest`'s metadata, then renames it over
/// `dest`. Returns `Ok(false)` when `dest` has to be written in place instead.
fn replace_via(temp: &Path, dest: &Path, content: &[u8]) -> io::Result<bool> {
    match fs::metadata(dest) {
        Ok(original) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                // A rename would detach this path from the file's other links.
                if original.nlink() > 1 {
                    return Ok(false);
                }
            }
            // Copying first carries over the permissions, so a read-only file
            // stays unwritable, and on macOS and Windows also extended
            // attributes such as Finder tags, ACLs and alternate data streams.
            fs::copy(dest, temp)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                // Replacing a file owned by another user or group would change
                // who can read it.
                if std::os::unix::fs::chown(temp, Some(original.uid()), Some(original.gid()))
                    .is_err()
                {
                    return Ok(false);
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let mut file = OpenOptions::new().write(true).truncate(true).open(temp)?;
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);
    // Windows refuses to replace a file that another program holds open.
    if fs::rename(temp, dest).is_err() {
        return Ok(false);
    }
    #[cfg(unix)]
    if let Some(parent) = dest.parent()
        && let Ok(directory) = File::open(parent)
    {
        // Best effort: also make the rename itself durable.
        let _ = directory.sync_all();
    }
    Ok(true)
}

/// Saves `content` to `dest` so that a crash, power loss or full disk during
/// the save leaves the previous file intact instead of truncated: the content
/// is written and flushed to a sibling temp file that is then renamed over
/// `dest`. Falls back to the plain in-place write only where a rename would
/// change the file's identity (hard links, another owner), the directory is
/// not writable, or the rename is refused.
pub(crate) fn replace_file(dest: &Path, content: &[u8]) -> io::Result<()> {
    let temp = match create_temp_beside(dest) {
        Ok(temp) => temp,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::PermissionDenied | io::ErrorKind::InvalidFilename
            ) =>
        {
            return write_in_place(dest, content);
        }
        Err(e) => return Err(e),
    };
    let replaced = replace_via(&temp, dest, content);
    if !matches!(replaced, Ok(true)) {
        let _ = fs::remove_file(&temp);
    }
    match replaced {
        Ok(true) => Ok(()),
        Ok(false) => write_in_place(dest, content),
        Err(e) => Err(e),
    }
}

/// Saves over `path` and returns the new content version. With `expected`,
/// refuses with `CHANGED_ON_DISK` unless the file still holds that version.
/// Another program can still write between the check and the save.
fn save(path: &str, content: String, expected: Option<&str>) -> Result<String, String> {
    let canonical = canonical_document(path)?;
    if content.len() as u64 > MAX_BYTES {
        return Err("File is too large to save (50 MB limit)".into());
    }
    // A file that can no longer be read counts as changed too.
    if let Some(expected) = expected
        && read_bounded(&canonical).map(|bytes| content_version(&bytes)) != Ok(expected.into())
    {
        return Err(CHANGED_ON_DISK.into());
    }
    replace_file(&canonical, content.as_bytes()).map_err(|_| "Failed to save file".to_string())?;
    Ok(content_version(content.as_bytes()))
}

/// Saves over a document the user opened or saved before. Pass the version
/// from the last read or save to refuse overwriting another program's changes;
/// omit it to overwrite them.
#[tauri::command]
pub async fn write_document(
    app: tauri::AppHandle,
    path: String,
    content: String,
    expected_version: Option<String>,
) -> Result<String, String> {
    let requested = path.clone();
    let canonical = blocking(
        move || canonical_document(&requested),
        "Document save failed",
    )
    .await?;
    if !app.state::<AccessState>().has_document(&canonical) {
        return Err(access::NOT_GRANTED.into());
    }
    blocking(
        move || save(&path, content, expected_version.as_deref()),
        "Document save failed",
    )
    .await
}

fn save_as(path: &str, content: String, kind: DocumentKind) -> Result<PathBuf, String> {
    if content.len() as u64 > MAX_BYTES {
        return Err("File is too large to save (50 MB limit)".into());
    }
    let target = Path::new(path);
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or("Invalid save location")?;
    let name = target.file_name().ok_or("Invalid file name")?;
    let parent =
        std::fs::canonicalize(parent).map_err(|_| "Save location does not exist".to_string())?;
    let mut dest = parent.join(name);
    if kind == DocumentKind::Markdown && dest.extension().is_none() {
        dest.set_extension("md");
    }
    if path_kind(&dest) != Some(kind) {
        return Err(
            "Save with a matching document extension (.md/.markdown or .txt/no extension)".into(),
        );
    }
    // Save As must not follow an existing symlink to an unrelated target.
    if let Ok(metadata) = std::fs::symlink_metadata(&dest)
        && (metadata.file_type().is_symlink() || !metadata.is_file())
    {
        return Err("Save destination is not a regular file".into());
    }
    replace_file(&dest, content.as_bytes()).map_err(|_| "Failed to save file".to_string())?;
    Ok(dest)
}

/// Writes to the exact path the last Save As dialog returned, once. The path
/// may not exist yet, so it is authorized by the dialog rather than a grant.
#[tauri::command]
pub async fn write_document_as(
    app: tauri::AppHandle,
    path: String,
    content: String,
    kind: DocumentKind,
) -> Result<SavedDocument, String> {
    let access = app.state::<AccessState>();
    if !access.take_save_target(Path::new(&path)) {
        return Err(access::NOT_GRANTED.into());
    }
    let version = content_version(content.as_bytes());
    let dest = blocking(
        move || save_as(&path, content, kind),
        "Document save failed",
    )
    .await?;
    access.grant_document(&dest);
    access.set_current_document(None, &dest);
    Ok(SavedDocument {
        path: dest.to_string_lossy().into_owned(),
        version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_content(path: &str) -> Result<Document, String> {
        read_canonical(canonical_document(path)?)
    }

    #[test]
    fn classifies_supported_names_only() {
        assert_eq!(
            path_kind(Path::new("README.MD")),
            Some(DocumentKind::Markdown)
        );
        assert_eq!(path_kind(Path::new("notes.txt")), Some(DocumentKind::Text));
        assert_eq!(path_kind(Path::new("README")), Some(DocumentKind::Text));
        assert_eq!(path_kind(Path::new("image.png")), None);
    }

    #[test]
    fn accepts_literal_utf8_including_bom_and_rejects_binary() {
        assert_eq!(
            validate_text("\u{feff}<script>literal</script>\n\té".as_bytes().to_vec()).unwrap(),
            "\u{feff}<script>literal</script>\n\té"
        );
        for bytes in [vec![0, 65], vec![255], b"%PDF-1.7".to_vec()] {
            assert!(validate_text(bytes).is_err());
        }
    }

    #[test]
    fn reads_text_and_rejects_disguised_binary_and_oversized_files() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("notes.txt");
        std::fs::write(&text, "<b>literal</b>").unwrap();
        let document = read_content(text.to_str().unwrap()).unwrap();
        assert_eq!(document.kind, DocumentKind::Text);
        assert_eq!(document.text, "<b>literal</b>");
        std::fs::write(&text, [0, 255]).unwrap();
        assert!(read_content(text.to_str().unwrap()).is_err());
        let file = std::fs::File::create(&text).unwrap();
        file.set_len(MAX_BYTES + 1).unwrap();
        assert!(
            read_content(text.to_str().unwrap())
                .unwrap_err()
                .contains("too large")
        );
    }

    #[test]
    fn text_save_and_save_as_preserve_document_type() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("notes.txt").to_string_lossy().into_owned();
        let saved = save_as(&text, "first".into(), DocumentKind::Text).unwrap();
        save(saved.to_str().unwrap(), "edited".into(), None).unwrap();
        assert_eq!(std::fs::read_to_string(&saved).unwrap(), "edited");
        let no_extension = dir.path().join("README").to_string_lossy().into_owned();
        assert!(save_as(&no_extension, "text".into(), DocumentKind::Text).is_ok());
        let bare = dir.path().join("notes").to_string_lossy().into_owned();
        let markdown = save_as(&bare, "# hi".into(), DocumentKind::Markdown).unwrap();
        assert_eq!(markdown.extension().unwrap(), "md");
        let wrong = dir.path().join("image.png").to_string_lossy().into_owned();
        assert!(save_as(&wrong, "text".into(), DocumentKind::Text).is_err());
        assert!(!Path::new(&wrong).exists());
    }

    #[test]
    fn saving_refuses_to_overwrite_changes_made_by_another_program() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.md");
        fs::write(&file, "original").unwrap();
        let path = file.to_str().unwrap();
        let opened = read_content(path).unwrap().version;

        let saved = save(path, "mine".into(), Some(&opened)).unwrap();
        assert_eq!(saved, read_content(path).unwrap().version);
        // A stale version no longer matches what this app just wrote.
        assert_eq!(
            save(path, "again".into(), Some(&opened)).unwrap_err(),
            CHANGED_ON_DISK
        );

        // Touching a file without changing its content is not a conflict.
        fs::write(&file, "mine").unwrap();
        let saved = save(path, "second".into(), Some(&saved)).unwrap();

        fs::write(&file, "theirs").unwrap();
        assert_eq!(
            save(path, "mine".into(), Some(&saved)).unwrap_err(),
            CHANGED_ON_DISK
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "theirs");
        let file_handle = File::create(&file).unwrap();
        file_handle.set_len(MAX_BYTES + 1).unwrap();
        assert_eq!(
            save(path, "mine".into(), Some(&saved)).unwrap_err(),
            CHANGED_ON_DISK
        );
        fs::write(&file, "theirs").unwrap();

        // Without a version the user has chosen to overwrite.
        save(path, "mine".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "mine");
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[cfg(unix)]
    #[test]
    fn saving_keeps_permissions_links_and_read_only_protection() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.md");
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        let before = fs::metadata(&file).unwrap().ino();
        save(file.to_str().unwrap(), "new".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        // A new file was renamed into place rather than the old one truncated.
        assert_ne!(fs::metadata(&file).unwrap().ino(), before);
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_eq!(entries(dir.path()), ["notes.md"]);

        let link = dir.path().join("link.md");
        fs::hard_link(&file, &link).unwrap();
        let linked = fs::metadata(&file).unwrap().ino();
        save(file.to_str().unwrap(), "linked".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&link).unwrap(), "linked");
        assert_eq!(fs::metadata(&file).unwrap().ino(), linked);

        fs::remove_file(&link).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        // Superusers can write read-only files anyway.
        if OpenOptions::new().write(true).open(&file).is_err() {
            assert!(save(file.to_str().unwrap(), "forced".into(), None).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), "linked");
            assert_eq!(entries(dir.path()), ["notes.md"]);
        }
    }

    #[cfg(unix)]
    #[test]
    fn saving_through_a_symlink_replaces_the_target_and_keeps_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        save(link.to_str().unwrap(), "new".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(entries(dir.path()), ["link.md", "real.md"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saving_keeps_extended_attributes_such_as_finder_tags() {
        use std::process::Command;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tagged.md");
        fs::write(&file, "old").unwrap();
        let status = Command::new("xattr")
            .args(["-w", "com.example.tag", "kept"])
            .arg(&file)
            .status()
            .unwrap();
        assert!(status.success());
        save(file.to_str().unwrap(), "new".into(), None).unwrap();
        let output = Command::new("xattr")
            .args(["-p", "com.example.tag"])
            .arg(&file)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "kept");
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
    }
}
