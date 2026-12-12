//! Disk helpers shared by the document and recovery commands: the size
//! limit, running blocking work off the async runtime, and crash-safe file
//! replacement.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Largest document, or set of kept unsaved edits, read or written.
pub const MAX_BYTES: u64 = 50 * 1024 * 1024;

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

/// Runs `task` on the blocking thread pool; `failure` is the error if it
/// cannot finish.
pub async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
    failure: &str,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| failure.to_string())?
}
