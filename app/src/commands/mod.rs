//! IPC command handlers, split by domain:
//!   - `document` — shared bounded Markdown/text reads and saves
//!   - `folder` — root-scoped listings, symlinks, search and folder watching
//!   - `file`   — watching the open document for external changes
//!   - `menu`   — native menu synchronization (nav/doc/toc/theme/recent)
//!   - `system` — window title, external URLs, file dialog, cold-launch handoff
//!   - `recovery` — journal of unsaved edits kept for the next launch
//!
//! Commands are referenced in `main.rs`'s `generate_handler!` by their full
//! module path (e.g. `commands::document::read_document`). The two non-command helpers
//! that `main.rs` calls directly are re-exported here for a stable path.

pub mod file;
pub mod menu;
pub mod system;

pub(crate) use menu::set_theme_checkmarks;
pub mod document;
pub mod folder;
pub mod recovery;
