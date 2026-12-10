//! Journal of unsaved edits, so a crash or force quit does not lose them.
//!
//! One file in the app data directory holds the open document's path, the
//! version the edits started from, and the edited text. The frontend writes
//! it while there are unsaved edits, deletes it once they are saved or
//! discarded, and offers to restore it at the next launch.

use super::document::{MAX_BYTES, blocking, replace_file};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use tauri::Manager;

const JOURNAL_FILE: &str = "unsaved-edits";
// The path and version are one JSON line before the raw text, so escaping
// never inflates the text past the read limit.
const MAX_HEADER_BYTES: u64 = 64 * 1024;
const UNAVAILABLE: &str = "Unsaved edits cannot be kept";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    path: String,
    version: Option<String>,
    text: String,
}

#[derive(Serialize, Deserialize)]
struct Header {
    path: String,
    version: Option<String>,
}

fn write_journal(file: &Path, recovery: Recovery) -> Result<(), String> {
    if recovery.text.len() as u64 > MAX_BYTES {
        return Err("Unsaved edits are too large to keep (50 MB limit)".into());
    }
    let header = Header {
        path: recovery.path,
        version: recovery.version,
    };
    let mut bytes = serde_json::to_vec(&header).map_err(|_| UNAVAILABLE.to_string())?;
    if bytes.len() as u64 > MAX_HEADER_BYTES {
        return Err(UNAVAILABLE.into());
    }
    bytes.push(b'\n');
    bytes.extend_from_slice(recovery.text.as_bytes());
    file.parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|_| replace_file(file, &bytes))
        .map_err(|_| UNAVAILABLE.to_string())
}

fn parse_journal(file: &Path) -> Option<Recovery> {
    let limit = MAX_HEADER_BYTES + 1 + MAX_BYTES;
    let mut bytes = Vec::new();
    File::open(file)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > limit {
        return None;
    }
    let split = bytes.iter().position(|&b| b == b'\n')?;
    let header: Header = serde_json::from_slice(&bytes[..split]).ok()?;
    let text = String::from_utf8(bytes.split_off(split + 1)).ok()?;
    Some(Recovery {
        path: header.path,
        version: header.version,
        text,
    })
}

/// Returns the journal, deleting it if it cannot be used so it is not
/// offered again.
fn read_journal(file: &Path) -> Option<Recovery> {
    if !file.exists() {
        return None;
    }
    let recovery = parse_journal(file);
    if recovery.is_none() {
        let _ = fs::remove_file(file);
    }
    recovery
}

fn clear_journal(file: &Path) -> Result<(), String> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(UNAVAILABLE.into()),
        _ => Ok(()),
    }
}

fn journal_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(JOURNAL_FILE))
        .map_err(|_| UNAVAILABLE.to_string())
}

/// Replaces the journal with the open document's unsaved edits.
#[tauri::command]
pub async fn save_recovery(
    app: tauri::AppHandle,
    path: String,
    version: Option<String>,
    text: String,
) -> Result<(), String> {
    let file = journal_file(&app)?;
    let recovery = Recovery {
        path,
        version,
        text,
    };
    blocking(move || write_journal(&file, recovery), UNAVAILABLE).await
}

/// Returns edits an earlier session left unsaved, if any. The journal stays
/// until `clear_recovery`, so declining to decide offers it again next launch.
#[tauri::command]
pub async fn read_recovery(app: tauri::AppHandle) -> Result<Option<Recovery>, String> {
    let file = journal_file(&app)?;
    blocking(move || Ok(read_journal(&file)), UNAVAILABLE).await
}

#[tauri::command]
pub async fn clear_recovery(app: tauri::AppHandle) -> Result<(), String> {
    let file = journal_file(&app)?;
    blocking(move || clear_journal(&file), UNAVAILABLE).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recovery(path: &str, version: Option<&str>, text: &str) -> Recovery {
        Recovery {
            path: path.into(),
            version: version.map(Into::into),
            text: text.into(),
        }
    }

    #[test]
    fn keeps_unsaved_edits_until_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data").join(JOURNAL_FILE);
        assert_eq!(read_journal(&file), None);

        let odd_path = "/notes/line\nbreak \"quoted\".md";
        let text = "# Title\n\n{\"not\": \"a header\"}\n\u{feff}é\n";
        write_journal(&file, recovery(odd_path, Some("v1"), text)).unwrap();
        assert_eq!(
            read_journal(&file),
            Some(recovery(odd_path, Some("v1"), text))
        );

        write_journal(&file, recovery("/b.txt", None, "")).unwrap();
        assert_eq!(read_journal(&file), Some(recovery("/b.txt", None, "")));

        clear_journal(&file).unwrap();
        assert_eq!(read_journal(&file), None);
        clear_journal(&file).unwrap();
    }

    #[test]
    fn discards_a_journal_it_cannot_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(JOURNAL_FILE);
        for bytes in [
            b"no header line".as_slice(),
            b"{\"path\":1}\ntext",
            b"{\"path\":\"/a.md\",\"version\":null}\n\xff\xfe",
        ] {
            fs::write(&file, bytes).unwrap();
            assert_eq!(read_journal(&file), None);
            assert!(!file.exists());
        }

        File::create(&file)
            .unwrap()
            .set_len(MAX_HEADER_BYTES + MAX_BYTES + 2)
            .unwrap();
        assert_eq!(read_journal(&file), None);
        assert!(!file.exists());
    }

    #[test]
    fn refuses_edits_too_large_to_keep() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(JOURNAL_FILE);
        let large = "x".repeat(MAX_BYTES as usize + 1);
        assert!(write_journal(&file, recovery("/a.md", None, &large)).is_err());
        let long_path = "p".repeat(MAX_HEADER_BYTES as usize);
        assert!(write_journal(&file, recovery(&long_path, None, "text")).is_err());
        assert!(!file.exists());
    }
}
