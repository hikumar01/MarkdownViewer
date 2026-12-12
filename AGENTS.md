# Instructions for AI coding assistants

These rules apply to every task in this repository, in any assistant that reads
`AGENTS.md` (`CLAUDE.md` imports this file). Apply them to what a task touches;
when asked for a full pass, apply them to the whole repository.

## Goal

Deliver an accurate, secure, maintainable, well-documented codebase that is easy
to onboard onto and clearly explains the product's value to users and contributors.

## Permissions

- Edit, create, rename or delete files inside this repository without asking.
- Read-only git (status, diff, log, show) is allowed.
- Do NOT run git write commands (add, commit, mv, rm, restore, reset, stash,
  checkout, push). Use plain file operations; the maintainer stages and commits.
- Ask first before: renaming or deleting a document, removing a user-visible
  feature, changing UX behavior, adding a dependency, or a security fix that
  needs a design change.

## Ground rules

1. Accuracy first: verify every factual claim (commands, paths, shortcuts,
   limits, versions, behavior) against the code. If code and docs disagree,
   fix the docs unless the code is clearly a bug, and say which.
2. Preserve depth and intent: do not shorten or drop content unless it is
   verifiably obsolete or duplicated. Correct inaccuracies in place and
   reorganize selectively; move still-valid detail before deleting a section.
3. One home per topic: no duplicated content across docs; link instead.
4. Consistent terminology across all docs.
5. Never invent features, metrics or roadmap items; label planned work as planned.
6. A behavior change updates, in the same task, every doc that describes it:
   product overview, README, architecture (workflow, decision record,
   testing-strategy row), the release checklist's native acceptance rows, and
   an [upgrade note](docs/release-checklist.md#3-upgrade-notes-for-this-release)
   for anything existing users will notice.
7. Work you suggest that the maintainer has not asked for goes into
   `docs/backlog.md`, not into code.

## Documentation

Use the current file names; propose renames rather than renaming silently.

- `README.md`: what the product is, prerequisites with install instructions,
  one-command setup, run/test/build commands, project map, links to the other
  docs, contributor checklist.
- `docs/product-overview.md`: written for non-technical readers first, with a
  technical layer for mid-level engineers. Value proposition, core features and
  user benefits, use cases, a short "How it works", design decisions,
  extensibility, system behavior and limits.
- `docs/architecture.md`: for onboarding engineers. High-level overview,
  component breakdown, key workflows and module interactions, security model,
  testing strategy, and architecture decision records (context, decision,
  rationale, trade-offs, rejected alternatives).
- `docs/backlog.md`: pending work only (known gaps, proposals, open decisions,
  deferred scope). Nothing that is already implemented.
- `docs/release-checklist.md`: repeatable per-release steps (automated gate,
  macOS/Windows native acceptance matrix, packaging and signing).
- `setup.py`: matches the README; checks/installs prerequisites, installs
  dependencies, performs one-time initialization, supports `--check`, gives
  clear errors.
- Visuals: all diagrams in Mermaid. Screenshots only if the maintainer provides
  them.
- Every local link and heading anchor resolves; every Mermaid diagram renders
  on GitHub.

## Coding conventions

Follow current Rust and TypeScript conventions and match the surrounding code.

- Constants sit at the top of the file that owns them, after imports and type
  declarations. A value two modules need is exported by the module that owns
  it; there is no catch-all constants file.
- Rust error texts the UI acts on are constants on both sides (for example
  `CHANGED_ON_DISK`); `ui/__tests__/document.test.ts` checks that they match.
- Menu items and their enabled/checked rules live only in `app/src/app_menu.rs`;
  an item that doesn't apply is disabled, never hidden. A fact a rule needs
  from the frontend goes in `ShellReport` there, in `ui/shellReport.ts` and in
  `ui/__tests__/fixtures/shell-report.json`. Call `syncShell()` after changing
  anything `shellFacts()` in `ui/main.ts` reads.

**Rust** (`app/`)

- Edition 2024 in default `rustfmt` style: run `cargo fmt --manifest-path
  app/Cargo.toml` before finishing.
- Clippy passes with `-D warnings`; fix the cause instead of adding `#[allow]`.
- Prefer `let … else` and `let` chains to nested `if let`.
- Tauri commands return `Result<_, String>` with a message fit for a dialog.
  Keep `unwrap`/`expect` to tests, `build.rs`, application startup, and values
  that cannot fail.
- `///` on items whose purpose is not obvious from the name; `//!` module docs.
- Items are private unless another module uses them, then `pub`. Types in a
  `pub` signature (such as a command's return type) are `pub` too.

**TypeScript** (`ui/`)

- `pnpm exec tsc --noEmit` passes under the strict settings in `tsconfig.json`
  (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`,
  `erasableSyntaxOnly`, unused-code checks). No `any`, `@ts-ignore` or
  `@ts-expect-error`: use `unknown` and narrow it.
- `import type` for type-only imports. No `enum`, `namespace` or constructor
  parameter properties; declare class fields explicitly.
- `const` by default; `async`/`await` with `try`/`catch` rather than casting a
  promise; `.then` only for fire-and-forget work.
- Keep `target`/`lib` at ES2021 unless the oldest supported WebView (Vite's
  `safari13` build target) is raised first: Vite does not polyfill newer APIs
  such as `Array.prototype.at`.
- House style: two-space indent, single quotes, no semicolons.
- Read and write localStorage only through `ui/settings.ts`.
- Code that runs in the render worker (`ui/renderer/renderWorker.ts` and the
  pipeline modules it imports) must not use `document`, `window` or other DOM
  APIs: the worker has none. `vite.config.ts` resolves packages' `worker`
  builds first for this reason.
- Link app-wide stylesheets from the `index.html` head; do not import them in
  TypeScript, which delays the first styled paint until scripts load.
- Tests use Vitest; restore every `vi.spyOn`/`vi.stubGlobal` after the test.

**Python** (`setup.py`, `tests/`): standard library only; tests use `unittest`.

## Security, stability and data safety

The [architecture security model](docs/architecture.md#security-model) explains
each rule; do not weaken one without asking.

**Security**

- Treat document content, paths, URLs, IPC arguments, drops, deep links and
  localStorage as untrusted; validate in Rust, not only in the UI.
- Access is granted only by a native dialog pick, a drop or a confirmed deep
  link. Menu clicks, recents and session restore never grant access.
- Every new IPC command canonicalizes paths, checks the grant, bounds its input
  (follow `MAX_BYTES`, `MAX_MENU_PATHS`, the 2,048-byte URL limit), returns
  generic errors without OS detail, has allow and deny Rust tests, and gets a
  row in the architecture IPC table.
- Keep `app/capabilities/default.json` minimal: no fs, shell or http plugins.
- CSP: no `unsafe-eval`, remote origins or new inline scripts. Update the
  sha256 hash in `app/tauri.conf.json` when the inline script in
  `index.html` changes.
- Insert rendered HTML only through the sanitizing pipeline (`sanitizeHtml`)
  and diagrams only through `sanitizeSvgFragment`; elsewhere use `textContent`.
  Never put untrusted data into `innerHTML`.
- Never relax the `is_app_url` navigation guard or the `open_url` validation.
- No network requests, CDNs or telemetry.

**Crash-free**

- No panic on any user input or file content.
- Lock with `lock().unwrap_or_else(|p| p.into_inner())`; never hold a std
  `Mutex` across `.await`, and never take the menu `rebuild` lock on the main
  thread.
- Blocking filesystem work runs off the main thread (`blocking` or
  `spawn_blocking`).
- Every async UI handler catches its own errors; `ui/errors.ts` is only a last
  resort. Discard stale async results with generation or current-path checks.
- Remove listeners, timers and watchers when their owner closes.
- Parse persisted data defensively and fall back to defaults.
- Bound every new list, cache, loop and recursion.

**Data safety**

- Never discard unsaved edits without asking: `confirmSaveIfDirty` (Save,
  Don't Save or Cancel) before leaving the document, Discard or Keep Editing
  before leaving Edit Mode.
- Call `syncRecovery()` wherever `app.dirty` changes, so the recovery journal
  holds unsaved edits and is deleted once there are none.
- Every document write goes through `replace_file` (atomic replacement). Saves
  over an open document pass its content version, so another program's changes
  are never overwritten without asking.
- Keep persisted settings backward-compatible: still read earlier formats.
- A fix comes with a test that uses the hostile or failing input.
- After changing menus, dialogs, drag and drop, the image protocol or the CSP,
  run the matching [native acceptance](docs/release-checklist.md#5-native-acceptance-matrix)
  rows.

**Dependencies**

- Install only from the lock files (`pnpm install --frozen-lockfile`,
  `--locked` for cargo). Ask before adding a dependency.
- Run `pnpm audit --prod` before a release and classify any finding as in
  [dependency advisories](docs/architecture.md#dependency-advisories).

## Code quality

- Remove unused Node/Rust dependencies and dead code (including unused IPC
  commands), with evidence that each is unused.
- Refactor redundant or inefficient logic, consolidate similar components,
  standardize naming, without changing behavior unless fixing a bug.
- Update in-code comments made outdated by changes; comment only the
  non-obvious "why".

## Quality and security review

- Audit for bugs, crashes, insecure patterns, weak error handling, and
  data-protection/access-control risks (IPC commands, custom protocols, CSP,
  navigation, path handling, rendering/sanitization, external links).
- Report findings as a table: severity, file:lines, issue, confidence.
  Fix small contained issues directly; ask before design-level changes.
- Document every new security measure in the
  [architecture security model](docs/architecture.md).

## Tests

- Add focused tests for every bug fixed and behavior added; each must fail
  without the change. No tests that only restate implementation or constants.
- Keep a scenario-to-test coverage map in the
  [architecture testing strategy](docs/architecture.md#testing-strategy); list
  scenarios that cannot be automated (native UI, OS integration) in the
  [release checklist](docs/release-checklist.md#5-native-acceptance-matrix).

## Parallel verification

Run checks while you implement, for example in a separate agent, instead of
waiting until the end.

- Independent of each other and safe during edits: setup tests, `tsc`, Vitest,
  `cargo fmt --check`, `git diff --check`, and the doc link, anchor and Mermaid
  checks.
- Ordered: `pnpm build` finishes before `cargo test`, clippy and `cargo build`
  start. With the default `custom-protocol` feature they embed `dist/`, which
  the build empties and rewrites. Cargo steps share one target-directory lock,
  so they run one at a time anyway.
- A verification agent only reads and runs. It writes scratch files outside the
  repository, deletes any temporary test it adds, runs no git write command,
  and never stops the maintainer's `pnpm dev` (port 1420).
- A failure in a file that is still being edited may be a half-finished change:
  rerun that step after the edit lands before reporting it.
- Parallel runs are early feedback. After the last edit, run the full gate once
  more.

## Done when

- The full gate passes on the final files: the README [Verify](README.md#verify)
  commands — setup tests, `tsc`, Vitest, frontend build, `cargo fmt --check`,
  `cargo test`, clippy `-D warnings`, `cargo build`, `git diff --check`, with
  the ordering in [Parallel verification](#parallel-verification).
- Final report: files changed and why, removals with justification, security
  findings and status, remaining gaps, and the files the maintainer needs to
  stage.
