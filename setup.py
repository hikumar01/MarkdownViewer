#!/usr/bin/env python3
"""
Markdown Viewer setup script — checks local tooling, installs missing package
manager support where possible, then prepares the Tauri workspace.

Usage:
    python3 setup.py          # full setup
    python3 setup.py --check  # check prereqs without installing dependencies
                              # (rustup may still fetch the pinned toolchain)

What this does:
    1. Checks Python, Rust, Node.js, pnpm, and platform prerequisites
    2. Installs missing Rust/pnpm tooling only after an explicit --install-tools
    3. pnpm install --frozen-lockfile — frontend dependencies
    4. cargo fetch --locked          — Rust dependencies from app/Cargo.toml
    5. pnpm build    — refreshes dist/ so standalone cargo tooling works
                                         (for example IDE / rust-analyzer support)

  App icons are generated automatically from app/icons/icon.svg the first time
  `cargo build` runs (via build.rs). No manual step required.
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

# ---------------------------------------------------------------------------
# Terminal colours (no external deps)
# ---------------------------------------------------------------------------

_COLOUR = sys.stdout.isatty()

def _c(code: str, text: str) -> str:
    return f"\033[{code}m{text}\033[0m" if _COLOUR else text

def ok(msg: str)   -> None: print(_c("32", f"  ✓  {msg}"))
def info(msg: str) -> None: print(_c("36", f"  →  {msg}"))
def warn(msg: str) -> None: print(_c("33", f"  !  {msg}"))
def fail(msg: str) -> None: print(_c("31", f"  ✗  {msg}"), file=sys.stderr)
def hdr(msg: str)  -> None: print(_c("1",  f"\n{msg}"))

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

WINDOWS = platform.system() == "Windows"
MACOS   = platform.system() == "Darwin"

ROOT = Path(__file__).resolve().parent
APP  = ROOT / "app"

PINNED_NODE_VERSION = (ROOT / ".node-version").read_text().strip()
PINNED_PNPM_VERSION = json.loads((ROOT / "package.json").read_text())["packageManager"].split("@")[1]
PINNED_RUST_VERSION = re.search(
    r'^\s*channel\s*=\s*"([^"]+)"',
    (APP / "rust-toolchain.toml").read_text(),
    re.MULTILINE,
).group(1)


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    if WINDOWS:
        executable = which(cmd[0])
        if executable:
            cmd = [executable, *cmd[1:]]
    kwargs.setdefault("capture_output", True)
    kwargs.setdefault("text", True)
    return subprocess.run(cmd, **kwargs)


def version_tuple(v: str) -> tuple[int, ...]:
    """Parse a dotted version into numeric components."""
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", v.strip())
    return tuple(map(int, match.groups())) if match else ()


def which(cmd: str) -> str | None:
    return shutil.which(cmd)

# ---------------------------------------------------------------------------
# Prerequisite checks
# ---------------------------------------------------------------------------

def check_python() -> bool:
    major, minor = sys.version_info[:2]
    if (major, minor) < (3, 8):
        fail(f"Python 3.8+ required, found {major}.{minor}")
        return False
    ok(f"Python {major}.{minor}")
    return True


def check_rust() -> bool:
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
    """Warn about platform-specific requirements that can't be auto-installed."""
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

# ---------------------------------------------------------------------------
# Installers
# ---------------------------------------------------------------------------

def install_rust() -> bool:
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
    # Add cargo bin to PATH for this process
    cargo_bin = Path.home() / ".cargo" / "bin"
    os.environ["PATH"] = str(cargo_bin) + os.pathsep + os.environ.get("PATH", "")
    ok("Rust installed — restart your shell or run: source ~/.cargo/env")
    return True


def install_pnpm() -> bool:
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

# ---------------------------------------------------------------------------
# Dependency fetch
# ---------------------------------------------------------------------------

def pnpm_install() -> bool:
    hdr("Installing JavaScript dependencies")
    res = run(["pnpm", "install", "--frozen-lockfile"], cwd=str(ROOT), capture_output=False)
    if res.returncode != 0:
        fail("pnpm install failed")
        return False
    ok("JavaScript dependencies installed")
    return True


def cargo_fetch() -> bool:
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



# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="markdownviewer environment setup")
    parser.add_argument(
        "--check", action="store_true",
        help="Check prerequisites only; installs no dependencies (rustup may fetch the pinned toolchain)",
    )
    parser.add_argument("--install-tools", action="store_true",
                        help="Allow installing missing Rust/pnpm tooling (may change user-level tools)")
    args = parser.parse_args()

    hdr("markdownviewer — environment check")

    # Python is already running so just report version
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

    # Fetch dependencies and build
    if not pnpm_install():
        return 1

    if not cargo_fetch():
        return 1

    if not frontend_build():
        return 1

    # Done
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
