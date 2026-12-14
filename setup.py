#!/usr/bin/env python3
"""Prepare a Markdown Viewer development checkout on macOS or Windows.

Usage:
    python3 setup.py                  Check tools, install dependencies, build the UI.
    python3 setup.py --check          Only check tools; exit 1 if any is missing.
    python3 setup.py --install-tools  Also install a missing Rust or pnpm (user-level).

Steps:
    1. Check Python 3.8+, platform tools (Xcode Command Line Tools on macOS;
       a WebView2 and MSVC reminder on Windows), then Rust, Node.js and pnpm.
    2. With --install-tools only: install Rust with rustup and pnpm with
       Corepack (npm as a fallback). Nothing is installed globally otherwise.
    3. Install dependencies exactly as locked: pnpm install --frozen-lockfile,
       then cargo fetch --locked.
    4. Run pnpm build, so dist/ exists for standalone cargo commands and IDEs.
    5. Enable the git pre-commit hook (.githooks/pre-commit), which runs the
       full Verify gate on each commit. Skipped outside a git checkout, and
       never replaces hooks that are already set up.

Pinned versions come from .node-version, the packageManager field in
package.json and app/rust-toolchain.toml. Rust and Node.js may be newer; pnpm
must match exactly. Running rustc inside app/ lets rustup fetch the pinned
toolchain, even with --check. Exit code: 0 on success, 1 on any failure.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path


_COLOUR = sys.stdout.isatty()

def _c(code: str, text: str) -> str:
    """Wrap text in an ANSI colour when stdout is a terminal."""
    return f"\033[{code}m{text}\033[0m" if _COLOUR else text

def ok(msg: str)   -> None: print(_c("32", f"  ✓  {msg}"))
def info(msg: str) -> None: print(_c("36", f"  →  {msg}"))
def warn(msg: str) -> None: print(_c("33", f"  !  {msg}"))
def fail(msg: str) -> None: print(_c("31", f"  ✗  {msg}"), file=sys.stderr)
def hdr(msg: str)  -> None: print(_c("1",  f"\n{msg}"))


WINDOWS = platform.system() == "Windows"
MACOS   = platform.system() == "Darwin"

ROOT = Path(__file__).resolve().parent
APP  = ROOT / "app"
HOOKS_DIR = ".githooks"

PINNED_NODE_VERSION = (ROOT / ".node-version").read_text().strip()
PINNED_PNPM_VERSION = json.loads((ROOT / "package.json").read_text())["packageManager"].split("@")[1]
PINNED_RUST_VERSION = re.search(
    r'^\s*channel\s*=\s*"([^"]+)"',
    (APP / "rust-toolchain.toml").read_text(),
    re.MULTILINE,
).group(1)


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    """Run a command, capturing text output by default.

    On Windows the executable is resolved first, so .cmd shims such as pnpm.cmd
    run without a shell.
    """
    if WINDOWS:
        executable = which(cmd[0])
        if executable:
            cmd = [executable, *cmd[1:]]
    kwargs.setdefault("capture_output", True)
    kwargs.setdefault("text", True)
    return subprocess.run(cmd, **kwargs)


def version_tuple(v: str) -> tuple[int, ...]:
    """Parse "[v]X.Y.Z"; unparseable input returns (), which sorts as too old."""
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", v.strip())
    return tuple(map(int, match.groups())) if match else ()


def which(cmd: str) -> str | None:
    """Locate an executable on PATH; a separate function so tests can stub it."""
    return shutil.which(cmd)


def check_python() -> bool:
    """Require Python 3.8 or newer."""
    major, minor = sys.version_info[:2]
    if (major, minor) < (3, 8):
        fail(f"Python 3.8+ required, found {major}.{minor}")
        return False
    ok(f"Python {major}.{minor}")
    return True


def check_rust() -> bool:
    """Require rustc at the pinned version or newer, and a working cargo."""
    rustc = which("rustc")
    if not rustc:
        return False
    res = run(["rustc", "--version"], cwd=str(APP))
    if res.returncode != 0:
        return False
    # "rustc 1.100.1 (…)"
    parts = res.stdout.split()
    if len(parts) < 2:
        return False
    v = version_tuple(parts[1])
    if v < version_tuple(PINNED_RUST_VERSION):
        warn(f"Rust {parts[1]} found — {PINNED_RUST_VERSION}+ required")
        return False
    if not which("cargo") or run(["cargo", "--version"], cwd=str(APP)).returncode != 0:
        warn("Cargo is missing or cannot run; repair the Rust toolchain")
        return False
    ok(f"Rust {parts[1]}")
    return True


def check_node() -> bool:
    """Require Node.js at the pinned version or newer."""
    node = which("node")
    if not node:
        return False
    res = run(["node", "--version"])
    if res.returncode != 0:
        return False
    v = version_tuple(res.stdout.strip().lstrip("v"))
    if v < version_tuple(PINNED_NODE_VERSION):
        warn(f"Node.js {res.stdout.strip()} found — {PINNED_NODE_VERSION}+ required")
        return False
    ok(f"Node.js {res.stdout.strip()}")
    return True


def check_pnpm() -> bool:
    """Require exactly the pinned pnpm version."""
    pm = which("pnpm")
    if not pm:
        return False
    res = run(["pnpm", "--version"])
    if res.returncode != 0:
        return False
    v = version_tuple(res.stdout.strip())
    if v != version_tuple(PINNED_PNPM_VERSION):
        warn(f"pnpm {res.stdout.strip()} found — pinned {PINNED_PNPM_VERSION} required")
        return False
    ok(f"pnpm {res.stdout.strip()}")
    return True


def check_platform_deps() -> bool:
    """Check tools that cannot be installed automatically; fail on unsupported OSes."""
    if MACOS:
        res = run(["xcode-select", "-p"]) if which("xcode-select") else None
        if res is None or res.returncode != 0:
            warn("Xcode Command Line Tools not found")
            info("Run:  xcode-select --install")
            return False
        ok("Xcode Command Line Tools")
    if WINDOWS:
        info("Windows: ensure WebView2 Runtime and MSVC Build Tools are installed")
        info("See https://v2.tauri.app/start/prerequisites/ for details")
    if not MACOS and not WINDOWS:
        fail("This setup script supports macOS and Windows; Linux packaging is not validated.")
        return False
    return True


def install_rust() -> bool:
    """Install the pinned Rust toolchain with rustup (macOS; Windows needs rustup-init.exe)."""
    info("Installing Rust via rustup …")
    if WINDOWS:
        fail("Automated Rust install not supported on Windows via this script")
        info("Download rustup-init.exe from https://rustup.rs and run it")
        return False
    if which("rustup"):
        res = subprocess.run(["rustup", "toolchain", "install", PINNED_RUST_VERSION], cwd=str(APP))
        return res.returncode == 0
    if not which("curl"):
        fail("curl is required for automatic rustup installation; install Rust from https://rustup.rs")
        return False
    script = run(["curl", "--proto", "=https", "--tlsv1.2", "-sSf", "https://sh.rustup.rs"])
    if script.returncode != 0:
        fail("Could not download the official rustup installer")
        return False
    res = subprocess.run(
        ["sh", "-s", "--", "-y", "--default-toolchain", PINNED_RUST_VERSION],
        input=script.stdout, text=True, cwd=str(ROOT),
    )
    if res.returncode != 0:
        fail("Rust installation failed")
        return False
    # Lets the re-check find rustc without a new shell.
    cargo_bin = Path.home() / ".cargo" / "bin"
    os.environ["PATH"] = str(cargo_bin) + os.pathsep + os.environ.get("PATH", "")
    ok("Rust installed — restart your shell or run: source ~/.cargo/env")
    return True


def install_pnpm() -> bool:
    """Activate the pinned pnpm with Corepack, or install it with npm."""
    info("Enabling pnpm via corepack …")
    res = run(["corepack", "enable"]) if which("corepack") else None
    if res is None or res.returncode != 0:
        info("corepack enable failed; trying npm install -g pnpm …")
        if not which("npm"):
            fail("Neither working Corepack nor npm is available; install the pinned pnpm manually")
            return False
        res = run(["npm", "install", "-g", f"pnpm@{PINNED_PNPM_VERSION}"])
        if res.returncode != 0:
            fail("Could not install pnpm automatically")
            info(f"Run manually:  npm install -g pnpm@{PINNED_PNPM_VERSION}")
            return False
    else:
        prepared = run(["corepack", "prepare", f"pnpm@{PINNED_PNPM_VERSION}", "--activate"])
        if prepared.returncode != 0:
            fail(f"Corepack could not activate pnpm@{PINNED_PNPM_VERSION}")
            return False
    ok("pnpm installed")
    return True


def pnpm_install() -> bool:
    """Install JavaScript dependencies exactly as locked."""
    hdr("Installing JavaScript dependencies")
    res = run(["pnpm", "install", "--frozen-lockfile"], cwd=str(ROOT), capture_output=False)
    if res.returncode != 0:
        fail("pnpm install failed")
        return False
    ok("JavaScript dependencies installed")
    return True


def cargo_fetch() -> bool:
    """Download Rust crates exactly as locked."""
    hdr("Fetching Rust crates")
    res = run(["cargo", "fetch", "--locked"], cwd=str(APP), capture_output=False)
    if res.returncode != 0:
        fail("cargo fetch failed")
        return False
    ok("Rust crates fetched")
    return True


def frontend_build() -> bool:
    """Build the frontend so dist/ exists for standalone cargo build / IDE support."""
    hdr("Building frontend (creates dist/ for cargo build)")
    res = run(["pnpm", "build"], cwd=str(ROOT), capture_output=False)
    if res.returncode != 0:
        fail("pnpm build failed")
        return False
    ok("Frontend built to dist/")
    return True


def enable_git_hooks() -> None:
    """Point git at .githooks unless other hooks are set up. Never fails setup."""
    hdr("Enabling the pre-commit hook")
    if not which("git") or run(["git", "rev-parse", "--is-inside-work-tree"], cwd=str(ROOT)).returncode != 0:
        warn("Not a git checkout; pre-commit hook not enabled")
        return
    enable = f"git config core.hooksPath {HOOKS_DIR}"
    current = run(["git", "config", "--get", "core.hooksPath"], cwd=str(ROOT)).stdout.strip()
    if current == HOOKS_DIR:
        ok("Pre-commit hook already enabled")
        return
    if current:
        warn(f"core.hooksPath is {current}; left unchanged. To use this repository's hook: {enable}")
        return
    hooks = Path(ROOT, run(["git", "rev-parse", "--git-path", "hooks"], cwd=str(ROOT)).stdout.strip())
    existing = sorted(p.name for p in hooks.glob("*") if not p.name.endswith(".sample")) if hooks.is_dir() else []
    if existing:
        warn(f"Existing hooks in {hooks} ({', '.join(existing)}); left unchanged. To use this repository's hook: {enable}")
        return
    if run(["git", "config", "core.hooksPath", HOOKS_DIR], cwd=str(ROOT)).returncode != 0:
        warn(f"Could not enable the pre-commit hook; run: {enable}")
        return
    ok("Pre-commit hook enabled: each commit runs the Verify gate")


def main() -> int:
    """Run the checks, then install and build unless --check; return the exit code."""
    parser = argparse.ArgumentParser(description="markdownviewer environment setup")
    parser.add_argument(
        "--check", action="store_true",
        help="Check prerequisites only; installs no dependencies (rustup may fetch the pinned toolchain)",
    )
    parser.add_argument("--install-tools", action="store_true",
                        help="Allow installing missing Rust/pnpm tooling (may change user-level tools)")
    args = parser.parse_args()

    hdr("markdownviewer — environment check")

    has_python = check_python()
    has_platform = check_platform_deps()

    hdr("Checking prerequisites")

    has_rust = check_rust()
    has_node = check_node()
    has_pnpm = check_pnpm()

    if args.check:
        all_ok = has_python and has_platform and has_rust and has_node and has_pnpm
        print()
        if all_ok:
            ok("All prerequisites satisfied. Run  pnpm dev  to start.")
        else:
            fail("Some prerequisites are missing (see above).")
        return 0 if all_ok else 1

    if not has_python or not has_platform:
        return 1
    if not has_node:
        fail(f"Node.js {PINNED_NODE_VERSION}+ required — select your installed runtime or install from https://nodejs.org")
        return 1
    if (not has_rust or not has_pnpm) and not args.install_tools:
        fail("Required tools are missing or incompatible. Select installed versions, or rerun with --install-tools.")
        return 1

    # Tool installation is opt-in; dependency installation stays repository-local.
    hdr("Installing missing prerequisites")

    if not has_rust:
        if not install_rust():
            fail("Cannot continue without Rust.")
            return 1
        if not check_rust():
            fail("Rust installed but 'rustc' still not found in PATH.")
            info("Open a new terminal and re-run setup.py, or run: source ~/.cargo/env")
            return 1

    if not has_pnpm:
        if not install_pnpm():
            return 1
        if not check_pnpm():
            fail("pnpm installed but not found in PATH. Open a new terminal and retry.")
            return 1

    if not pnpm_install():
        return 1

    if not cargo_fetch():
        return 1

    if not frontend_build():
        return 1

    enable_git_hooks()

    print()
    print(_c("1;32", "  Setup complete!"))
    print()
    print("  Start the app:")
    print(_c("36", "    pnpm dev"))
    print()
    print("  Build for distribution:")
    print(_c("36", "    pnpm bundle"))
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
