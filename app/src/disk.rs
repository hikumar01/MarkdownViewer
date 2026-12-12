//! Disk helpers for documents and recovery: size cap, blocking offload and
//! crash-safe replacement.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Cap for a document, or for kept unsaved edits, read or written.
pub const MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Keeps temp names unique across concurrent saves in this process.
static SAVE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Creates a new, empty hidden file beside `dest`.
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

/// Writes `content` to `temp` with `dest`'s metadata and renames it over
/// `dest`. `Ok(false)` means fall back to an in-place write.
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
            // Copying first keeps permissions (read-only stays read-only) and,
            // on macOS/Windows, xattrs, Finder tags, ACLs and alternate streams.
            fs::copy(dest, temp)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                // A different owner or group would change who can read it.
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
        // Best effort: make the rename itself durable.
        let _ = directory.sync_all();
    }
    Ok(true)
}

/// Crash-safe save: a flushed sibling temp file is renamed over `dest`. Writes
/// in place only when a rename would change the file's identity (hard links,
/// another owner), the directory is not writable, or the rename is refused.
pub fn replace_file(dest: &Path, content: &[u8]) -> io::Result<()> {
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

/// Runs `task` on the blocking pool; `failure` is the error if it dies.
pub async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
    failure: &str,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| failure.to_string())?
}
