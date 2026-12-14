# Instructions for AI coding assistants

These rules apply to every task in this repository, in any assistant that reads
`AGENTS.md` (`CLAUDE.md` imports this file). Apply them to what a task touches,
or to the whole repository when asked for a full pass.

**Goal:** an accurate, secure, stable and maintainable codebase, with short docs
that make the product's value clear and onboarding easy.

## Permissions

- Edit, create, rename or delete files in this repository without asking.
- Git is read-only (status, diff, log, show). Use plain file operations instead
  of `git mv`/`git rm`; the maintainer stages and commits.
- Ask first before adding, renaming or deleting a document, removing a
  user-visible feature, changing UX behavior, adding a dependency, or a
  security fix that needs a design change.

## Ground rules

1. Accuracy first: verify every claim (commands, paths, versions, behavior)
   against the code. If code and docs disagree, fix the docs unless the code is
   clearly a bug, and say which.
2. Keep docs short and high level. Leave out what the code or tests already
   state; remove only content that is obsolete, duplicated or derivable.
3. One home per topic: link instead of repeating, and use consistent terms.
4. Never invent features, metrics or roadmap items.
5. A behavior change updates every doc that describes it in the same task, plus
   the release notes if users will notice.
6. Work you suggest but were not asked to do goes in `docs/backlog.md`, not code.

## Documentation

- `README.md`: what the product is, links to the other docs, prerequisites,
  setup, run/test/build commands, release steps, security summary and where
  data is stored. Features, shortcuts, menus and limits live in code and tests.
- `docs/architecture.md`: high-level design for onboarding (components, key
  workflows, security model, testing strategy, and key decisions with a
  one-line why). No file or function names, no code snippets.
- `docs/backlog.md`: pending work only (gaps, proposals, open decisions).
- `setup.py`: matches the README; checks and installs prerequisites, installs
  locked dependencies, supports `--check`, and gives clear errors. Its module
  docstring documents usage and steps.
- Diagrams are Mermaid; screenshots only if the maintainer provides them. Every
  local link and anchor resolves, and every diagram renders on GitHub.

## Coding conventions

Match the surrounding code and current Rust and TypeScript idioms.

- Constants sit at the top of the file that owns them; a shared value is
  exported by its owner, never from a catch-all constants file.
- Rust error texts the UI acts on (such as `CHANGED_ON_DISK`) are constants on
  both sides; `ui/__tests__/document.test.ts` checks that they match.
- Menu items, their shortcuts and their enabled/checked rules are declared only
  in `app/src/menu_bar.rs`; an item that doesn't apply is disabled, never
  hidden. A frontend fact a rule needs goes in `ShellReport` (Rust,
  `ui/shellReport.ts` and `ui/__tests__/fixtures/shell-report.json`). Call
  `syncShell()` after changing anything `shellFacts()` reads.
- Comments are short and explain the non-obvious why, with no history or doc
  links. Keep comments that state a security invariant. Update any your change
  makes stale.

**Rust** (`app/`, edition 2024)

- Default `rustfmt` style. Clippy passes with `-D warnings`: fix the cause
  rather than adding `#[allow]`.
- Prefer `let … else` and `let` chains to nested `if let`.
- Tauri commands return `Result<_, String>` with a message fit for a dialog.
  `unwrap`/`expect` only in tests, `build.rs`, startup, and values that cannot
  fail.
- `///` on items whose purpose isn't obvious, `//!` for module docs. Items stay
  private unless another module uses them.

**TypeScript** (`ui/`)

- `pnpm exec tsc --noEmit` passes under the strict `tsconfig.json`. No `any`,
  `@ts-ignore` or `@ts-expect-error`: use `unknown` and narrow it.
- `const` by default; `async`/`await` with `try`/`catch`, and `.then` only for
  fire-and-forget work.
- Keep `target`/`lib` at ES2021 until Vite's `safari13` build target is raised:
  Vite does not polyfill newer APIs.
- Two-space indent, single quotes, no semicolons.
- Read and write localStorage only through `ui/settings.ts`.
- Render-worker code (`ui/renderer/renderWorker.ts` and what it imports) must
  not touch `document`, `window` or other DOM APIs.
- Link app-wide stylesheets from the `index.html` head, not from TypeScript,
  so the first paint is styled.
- Vitest tests restore every `vi.spyOn`/`vi.stubGlobal`.

**Python** (`setup.py`, `tests/`): standard library only; tests use `unittest`.

## Security, stability and data safety

The [security model](docs/architecture.md#security-model) explains these rules;
ask before weakening one.

**Security**

- Treat document content, paths, URLs, IPC arguments, drops, deep links and
  localStorage as untrusted; validate in Rust, not only in the UI.
- Only a native dialog pick, a drop or a confirmed deep link grants access;
  menus, recents and session restore never do.
- Every new IPC command canonicalizes paths, checks the grant, bounds its input
  (as `MAX_BYTES`, `MAX_MENU_PATHS` and the 2,048-byte URL limit do), returns
  generic errors without OS detail, and has allow and deny tests.
- Keep `app/capabilities/default.json` minimal: no fs, shell or http plugins.
- CSP: no `unsafe-eval`, remote origins or new inline scripts. When the inline
  script in `index.html` changes, update its sha256 in `app/tauri.conf.json`.
- Rendered HTML enters the page only through `sanitizeHtml` and diagrams only
  through `sanitizeSvgFragment`. Elsewhere use `textContent`; never put
  untrusted data into `innerHTML`.
- Never relax the `is_app_url` navigation guard or the `open_url` validation.
- No network requests, CDNs or telemetry.
- Document every new security measure in the security model.

**Stability**

- No panic on any user input or file content.
- Lock with `lock().unwrap_or_else(|p| p.into_inner())`. Never hold a std
  `Mutex` across `.await`, or take the menu `rebuild` lock on the main thread.
- Run blocking filesystem work off the main thread (`blocking` or
  `spawn_blocking`).
- Every async UI handler catches its own errors (`ui/errors.ts` is a last
  resort) and drops stale results with generation or current-path checks.
- Remove listeners, timers and watchers when their owner closes. Bound every
  list, cache, loop and recursion. Parse persisted data defensively.

**Data safety**

- Never discard unsaved edits without asking: use `confirmSaveIfDirty` before
  leaving a document, and Discard or Keep Editing before leaving Edit Mode.
- Call `syncRecovery()` wherever `app.dirty` changes.
- Every document write goes through `replace_file`, which replaces the file
  atomically. Saves pass the content version, so another program's changes are
  never overwritten without asking.
- Keep persisted settings backward-compatible.
- After changing menus, dialogs, drag and drop, the image protocol or the CSP,
  test a packaged build on macOS and Windows; the test suites fake these.

**Dependencies**

- Install only from the lock files (`pnpm install --frozen-lockfile`, cargo
  `--locked`), and never delete a lock file to make a build pass. Upgrade
  deliberately with the package manager, then run the full gate.
- Declare every direct import as a direct dependency.
- Remove unused dependencies and dead code, including unused IPC commands, with
  evidence that each is unused.
- Before a release, run `pnpm audit --prod` and classify any finding as in
  [dependency advisories](docs/architecture.md#dependency-advisories).

## Review and tests

- Audit for bugs, crashes, insecure patterns, weak error handling, and
  data-protection and access-control risks (IPC, custom protocols, CSP,
  navigation, paths, sanitization, external links). Report findings as a table
  of severity, file:lines, issue and confidence. Fix small, contained issues;
  ask before design-level changes.
- Refactor redundant logic and standardize naming without changing behavior,
  unless fixing a bug.
- Every bug fix and new behavior gets a focused test, using the hostile or
  failing input, that fails without the change. Don't write tests that only
  restate the implementation or constants.
- Keep the suite coverage table in the
  [testing strategy](docs/architecture.md#testing-strategy) current. Record
  what can't be automated as a gap in the [backlog](docs/backlog.md).

## Verification

- Before reporting done, run `sh .githooks/pre-commit`: the full
  [Verify](README.md#verify) gate that every commit runs. While implementing,
  run single checks as needed, but never start `pnpm build` while a cargo
  command runs: cargo embeds `dist/`, which the build rewrites.
- The hook does not check docs. Check that every local link and anchor
  resolves, and run `mermaid.parse` on each Mermaid block in a temporary jsdom
  Vitest test.
- Verification agents only read and run. They keep scratch files outside the
  repository, delete any temporary tests, run no git write commands, and never
  stop the maintainer's `pnpm dev` (port 1420). Before reporting a failure in a
  file still being edited, rerun the check.
- **Done when** `.githooks/pre-commit` and the doc checks pass on the final
  files, and the final report lists the files changed and why, removals,
  security findings, remaining gaps, and the files to stage.
