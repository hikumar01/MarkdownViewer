//! IPC command handlers, split by domain:
//!   - `document` — shared bounded Markdown/text reads and saves
//!   - `file`     — watching the open document for external changes
//!   - `folder`   — root-scoped listings, symlinks, search and folder watching
//!   - `menu`     — native menu synchronization (nav/doc/toc/theme/recent)
//!   - `recovery` — journal of unsaved edits kept for the next launch
//!   - `system`   — window title, external URLs, file dialog, cold-launch handoff
//!
//! `main.rs` refers to commands and helpers by their full module path (e.g.
//! `commands::document::read_document`).

pub mod document;
pub mod file;
pub mod folder;
pub mod menu;
pub mod recovery;
pub mod system;
