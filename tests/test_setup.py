import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("project_setup", Path(__file__).resolve().parents[1] / "setup.py")
setup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(setup)


class SetupTests(unittest.TestCase):
    def main_with(self, arguments, **checks):
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(setup.sys, "argv", ["setup.py", *arguments]))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
            for name in ("python", "platform_deps", "rust", "node", "pnpm"):
                stack.enter_context(patch.object(setup, f"check_{name}", return_value=checks.get(name, True)))
            return setup.main()

    def test_check_reports_platform_failure_and_never_installs(self):
        with patch.object(setup, "install_rust") as install:
            self.assertEqual(self.main_with(["--check"], platform_deps=False, rust=False), 1)
            install.assert_not_called()

    def test_tools_are_not_installed_without_explicit_opt_in(self):
        with patch.object(setup, "install_rust") as install:
            self.assertEqual(self.main_with([], rust=False), 1)
            install.assert_not_called()

    def test_missing_node_does_not_trigger_unrelated_installation(self):
        with patch.object(setup, "install_rust") as install:
            self.assertEqual(self.main_with(["--install-tools"], node=False, rust=False), 1)
            install.assert_not_called()

    def test_repository_preparation_stops_after_failure(self):
        with patch.object(setup, "pnpm_install", return_value=False), patch.object(setup, "cargo_fetch") as fetch:
            self.assertEqual(self.main_with([]), 1)
            fetch.assert_not_called()

    def test_repository_preparation_runs_all_steps(self):
        with patch.object(setup, "pnpm_install", return_value=True) as install, \
             patch.object(setup, "cargo_fetch", return_value=True) as fetch, \
             patch.object(setup, "frontend_build", return_value=True) as build:
            self.assertEqual(self.main_with([]), 0)
            install.assert_called_once()
            fetch.assert_called_once()
            build.assert_called_once()

    def test_rejects_prerelease_and_malformed_versions(self):
        self.assertEqual(setup.version_tuple("v26.15.0"), (26, 15, 0))
        for value in ("26.15.0-nightly.1", "1.100.1-beta.2", "garbage", "26.15"):
            self.assertEqual(setup.version_tuple(value), ())

    def test_rust_checks_use_the_pinned_toolchain_directory(self):
        responses = [subprocess.CompletedProcess([], 0, "rustc 1.100.1 (hash date)"), subprocess.CompletedProcess([], 1, "")]
        with patch.object(setup, "which", return_value="/tools/tool"), patch.object(setup, "run", side_effect=responses) as run:
            self.assertFalse(setup.check_rust())
            self.assertTrue(all(call.kwargs["cwd"] == str(setup.APP) for call in run.call_args_list))

    def test_frozen_install_locked_fetch_and_build_refresh(self):
        with patch.object(setup, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
            self.assertTrue(setup.pnpm_install())
            self.assertTrue(setup.cargo_fetch())
            self.assertTrue(setup.frontend_build())
            self.assertEqual([call.args[0] for call in run.call_args_list], [
                ["pnpm", "install", "--frozen-lockfile"], ["cargo", "fetch", "--locked"], ["pnpm", "build"],
            ])

    def test_corepack_activation_failure_is_not_reported_as_success(self):
        with patch.object(setup, "which", return_value="/tools/corepack"), \
             patch.object(setup, "run", side_effect=[subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 1)]):
            self.assertFalse(setup.install_pnpm())

    def test_missing_package_manager_installers_fail_explicitly(self):
        with patch.object(setup, "which", return_value=None), patch.object(setup, "run") as run:
            self.assertFalse(setup.install_pnpm())
            run.assert_not_called()

    def test_failed_rust_installer_download_is_not_executed(self):
        with patch.object(setup, "WINDOWS", False), \
             patch.object(setup, "which", side_effect=lambda name: "/tools/curl" if name == "curl" else None), \
             patch.object(setup, "run", return_value=subprocess.CompletedProcess([], 1, "")), \
             patch.object(setup.subprocess, "run") as shell:
            self.assertFalse(setup.install_rust())
            shell.assert_not_called()

    def test_windows_uses_resolved_command_shim_without_shell(self):
        with patch.object(setup, "WINDOWS", True), patch.object(setup, "which", return_value="C:/tools/pnpm.cmd"), \
             patch.object(setup.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
            setup.run(["pnpm", "build"], capture_output=False)
            self.assertEqual(run.call_args.args[0], ["C:/tools/pnpm.cmd", "build"])
            self.assertFalse(run.call_args.kwargs["capture_output"])
            self.assertNotIn("shell", run.call_args.kwargs)


if __name__ == "__main__":
    unittest.main()
