// The markdownviewer:// custom URI scheme exists because the file:// scheme would
// let any markdown content reference arbitrary local files without restriction.
// By routing local image loads through this custom handler, we control exactly
// which paths are served: only image files inside the current document's
// directory, never as a page, and never with script enabled.
//
// URL format (built by the frontend's localImageUrl, mirroring Tauri's
// convertFileSrc):
//   macOS/Linux: markdownviewer://localhost/absolute/path/to/image.png
//   Windows:     http://markdownviewer.localhost/C:/Users/foo/image.png
// The host is required: wry parses request URLs with the `http` crate, which
// rejects an empty authority (markdownviewer:///path) before this handler runs.

use crate::access::{self, AccessState};
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::http::{Request, Response};

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "tiff", "avif",
];

// Each image is read into memory whole, so a huge file must not exhaust it.
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

fn is_allowed_extension(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

// Applied to every response. Images never need script, and a top-level or
// framed load of a served SVG must not run its embedded script with the app's
// privileges: `sandbox` without `allow-scripts` disables script, and
// `default-src 'none'` blocks any fetch from the served document.
const RESPONSE_CSP: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

// Request destinations that render the response as a document rather than as
// an image. Legitimate image loads never use them. WebView2 sends
// Sec-Fetch-Dest; WebKit does not for custom schemes, so the CSP above and the
// main-window navigation guard are what protect macOS and Linux.
const DOCUMENT_DESTINATIONS: &[&str] = &["document", "iframe", "frame", "embed", "object"];

// UriSchemeContext replaced &AppHandle in Tauri 2.x — the context provides
// app_handle(), used here to read the current document's directory.
pub fn handle<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    use tauri::Manager;
    let scope = ctx.app_handle().state::<AccessState>().current_dir();
    respond(&request, scope.as_deref())
}

/// Maps a decoded URL path to a filesystem path. Windows URLs carry the drive
/// as "/C:/…"; POSIX paths are used as-is.
pub(crate) fn fs_path_from_url_path(path: &str) -> PathBuf {
    #[cfg(windows)]
    if let Some(rest) = path.strip_prefix('/') {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return PathBuf::from(rest);
        }
    }
    PathBuf::from(path)
}

/// Serves one image request. `scope` is the directory of the document on
/// screen: the frontend only rewrites relative image references inside that
/// directory, so anything else is refused before the filesystem is touched.
pub(crate) fn respond(request: &Request<Vec<u8>>, scope: Option<&Path>) -> Response<Vec<u8>> {
    let destination = request
        .headers()
        .get("sec-fetch-dest")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if DOCUMENT_DESTINATIONS.contains(&destination) {
        return forbidden();
    }

    // Decode percent-encoded characters (spaces, Unicode filenames, etc.)
    let Ok(decoded) = urlencoding::decode(request.uri().path()) else {
        return not_found();
    };
    let requested = fs_path_from_url_path(&decoded);
    if !scope.is_some_and(|dir| access::lexically_within(dir, &requested)) {
        return forbidden();
    }

    // Use canonicalize to resolve symlinks at the OS level before any read.
    // The lexical scope check above already rejected "." and ".." segments
    // (including double-encoded ones, which decode only once to a literal
    // "%2E%2E" name). canonicalize also returns Err for non-existent paths, so
    // missing files yield 404 automatically.
    let canonical = match std::fs::canonicalize(&requested) {
        Ok(p) => p,
        Err(_) => return not_found(),
    };

    // Reject directories and non-image file types. Markdown content should
    // never need to embed arbitrary local files — only images.
    if !canonical.is_file() || !is_allowed_extension(&canonical) {
        return forbidden();
    }

    let Ok(file) = std::fs::File::open(&canonical) else {
        return not_found();
    };
    match file.metadata() {
        Ok(metadata) if metadata.len() <= MAX_IMAGE_BYTES => {}
        Ok(_) => return forbidden(),
        Err(_) => return not_found(),
    }
    // Limit the actual read too: the file may grow after its size was checked.
    let mut bytes = Vec::new();
    if file
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return not_found();
    }
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return forbidden();
    }
    let mime = mime_guess::from_path(&canonical).first_or_octet_stream();
    base(200, mime.as_ref()).body(bytes).unwrap()
}

fn base(status: u16, content_type: &str) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Content-Security-Policy", RESPONSE_CSP)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
}

fn forbidden() -> Response<Vec<u8>> {
    base(403, "text/plain").body(b"Forbidden".to_vec()).unwrap()
}

fn not_found() -> Response<Vec<u8>> {
    base(404, "text/plain").body(Vec::new()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn allows_lowercase_image_extensions() {
        for ext in IMAGE_EXTENSIONS {
            assert!(is_allowed_extension(&p(&format!("a.{ext}"))), "ext {ext}");
        }
    }

    #[test]
    fn allows_uppercase_image_extensions() {
        assert!(is_allowed_extension(&p("img.PNG")));
        assert!(is_allowed_extension(&p("photo.JPEG")));
        assert!(is_allowed_extension(&p("icon.SVG")));
    }

    #[test]
    fn rejects_non_image_extensions() {
        assert!(!is_allowed_extension(&p("doc.pdf")));
        assert!(!is_allowed_extension(&p("script.sh")));
        assert!(!is_allowed_extension(&p("page.html")));
        assert!(!is_allowed_extension(&p("note.md")));
        assert!(!is_allowed_extension(&p("a.exe")));
    }

    #[test]
    fn rejects_extensionless_paths() {
        assert!(!is_allowed_extension(&p("README")));
        assert!(!is_allowed_extension(&p("/etc/passwd")));
        assert!(!is_allowed_extension(&p("/tmp/anonymous")));
    }

    #[test]
    fn rejects_double_extension_where_last_is_non_image() {
        assert!(!is_allowed_extension(&p("trap.png.exe")));
    }

    #[test]
    fn accepts_double_extension_where_last_is_image() {
        assert!(is_allowed_extension(&p("photo.backup.png")));
    }

    // --- respond ----------------------------------------------------------

    fn request(path: &Path, dest: Option<&str>) -> Request<Vec<u8>> {
        let encoded: String = path
            .to_str()
            .unwrap()
            .split('/')
            .map(|segment| urlencoding::encode(segment).into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let mut builder = Request::builder().uri(format!("markdownviewer://localhost{encoded}"));
        if let Some(dest) = dest {
            builder = builder.header("Sec-Fetch-Dest", dest);
        }
        builder.body(Vec::new()).unwrap()
    }

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::create_dir(root.join("img")).unwrap();
        std::fs::write(root.join("img/logo one.svg"), b"<svg/>").unwrap();
        std::fs::write(root.join("notes.md"), b"# hi").unwrap();
        (dir, root)
    }

    #[test]
    fn serves_scoped_images_with_hardening_headers() {
        let (_dir, root) = fixture();
        let response = respond(
            &request(&root.join("img/logo one.svg"), Some("image")),
            Some(&root),
        );
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"<svg/>");
        let headers = response.headers();
        assert_eq!(headers["content-type"], "image/svg+xml");
        assert_eq!(headers["x-content-type-options"], "nosniff");
        assert_eq!(headers["cache-control"], "no-store");
        let csp = headers["content-security-policy"].to_str().unwrap();
        assert!(csp.contains("sandbox") && csp.contains("default-src 'none'"));
    }

    #[test]
    fn refuses_document_and_frame_loads() {
        let (_dir, root) = fixture();
        for dest in DOCUMENT_DESTINATIONS {
            let response = respond(
                &request(&root.join("img/logo one.svg"), Some(dest)),
                Some(&root),
            );
            assert_eq!(response.status(), 403, "{dest}");
            let csp = response.headers()["content-security-policy"]
                .to_str()
                .unwrap();
            assert!(csp.contains("sandbox"), "{dest}");
            assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        }
    }

    #[test]
    fn refuses_paths_outside_the_current_document_directory() {
        let (_dir, root) = fixture();
        let image = root.join("img/logo one.svg");
        assert_eq!(respond(&request(&image, None), None).status(), 403);
        assert_eq!(
            respond(&request(&image, None), Some(&root.join("img/sub"))).status(),
            403
        );
        let escape = format!("{}/img/../img/logo%20one.svg", root.display());
        let traversal = Request::builder()
            .uri(format!("markdownviewer://localhost{escape}"))
            .body(Vec::new())
            .unwrap();
        assert_eq!(respond(&traversal, Some(&root)).status(), 403);
    }

    #[test]
    fn refuses_non_images_and_directories_and_reports_missing_files() {
        let (_dir, root) = fixture();
        assert_eq!(
            respond(&request(&root.join("notes.md"), None), Some(&root)).status(),
            403
        );
        assert_eq!(
            respond(&request(&root.join("img"), None), Some(&root)).status(),
            403
        );
        assert_eq!(
            respond(&request(&root.join("img/missing.png"), None), Some(&root)).status(),
            404
        );
    }

    #[test]
    fn refuses_images_too_large_to_hold_in_memory() {
        let (_dir, root) = fixture();
        let huge = root.join("img/huge.png");
        let file = std::fs::File::create(&huge).unwrap();
        file.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        assert_eq!(respond(&request(&huge, None), Some(&root)).status(), 403);
        file.set_len(MAX_IMAGE_BYTES).unwrap();
        assert_eq!(respond(&request(&huge, None), Some(&root)).status(), 200);
    }

    #[cfg(unix)]
    #[test]
    fn follows_symlinked_assets_inside_scope_but_still_checks_the_target_type() {
        let (_dir, root) = fixture();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("shared.png"), b"png").unwrap();
        std::fs::write(outside.path().join("secret.txt"), b"key").unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("assets")).unwrap();
        assert_eq!(
            respond(&request(&root.join("assets/shared.png"), None), Some(&root)).status(),
            200
        );
        std::os::unix::fs::symlink(outside.path().join("secret.txt"), root.join("img/fake.png"))
            .unwrap();
        assert_eq!(
            respond(&request(&root.join("img/fake.png"), None), Some(&root)).status(),
            403
        );
    }
}
