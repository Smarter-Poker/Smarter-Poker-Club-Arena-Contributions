"""Counts, timestamps and raw PMU tokens are synthetic. No Mac access is required."""

import contextlib
import io
import json
import os
import pathlib
import plistlib
import subprocess
import sys
import unittest
from unittest.mock import patch

OPS = pathlib.Path(__file__).resolve().parents[3] / "operations" / "ops-mac"
sys.path.insert(0, str(OPS))
import host_diagnostics as hd


class HostDiagnosticsTest(unittest.TestCase):
    def test_real_heartbeat_payload_keeps_existing_fields_on_probe_failure(self):
        script = (OPS / "heartbeat.sh").read_text()
        collector = script.split("J=$(python3 - <<'PY'\n", 1)[1].split("\nPY\n)", 1)[0]
        expand = os.path.expanduser

        def local_ops(path):
            if path.startswith("~/.smarter-poker/ops/"):
                return str(OPS / pathlib.Path(path).name)
            return expand(path)

        def run(command, **kwargs):
            if command[0] == "/usr/sbin/sysctl":
                return subprocess.CompletedProcess(command, 0, "{ sec = 1704067200, usec = 0 }")
            if command[0] == "pgrep":
                return subprocess.CompletedProcess(command, 1)
            if command[0] == "/bin/launchctl":
                return subprocess.CompletedProcess(command, 0, f"PID\tStatus\tLabel\n-\t0\t{hd.WATCHER}\n".encode())
            if command[0] == "/usr/sbin/ioreg":
                raise subprocess.TimeoutExpired(command, 2)
            raise AssertionError(command[0])

        out = io.StringIO()
        with patch("os.path.expanduser", side_effect=local_ops), patch.object(subprocess, "run", side_effect=run), contextlib.redirect_stdout(out):
            exec(compile(collector, "heartbeat.sh", "exec"), {})
        payload = json.loads(out.getvalue())
        self.assertIsInstance(payload["uptime_s"], int)
        self.assertIn("disks", payload)
        self.assertFalse(payload["install_queue"]["service_alive"])
        self.assertFalse(payload["claude_app_running"])
        diagnostics = payload["host_diagnostics"]
        self.assertEqual(diagnostics["kernel_boot_utc"], "2024-01-01T00:00:00+00:00")
        self.assertEqual(diagnostics["pmu_boot_fault_info"]["state"], "unavailable")
        self.assertEqual(diagnostics["tournament_watcher"], {"state": "idle", "last_exit_status": 0})

    def test_watcher_states_from_launchd(self):
        header = "PID\tStatus\tLabel\n"
        for pid, exit_status, expected in [
            ("402", "0", {"state": "running", "last_exit_status": 0}),
            ("-", "-15", {"state": "idle", "last_exit_status": -15}),
            ("-", "-", {"state": "idle", "last_exit_status": None}),
            ("?", "0", {"state": "unavailable"}),
        ]:
            with self.subTest(pid=pid, exit_status=exit_status):
                output = f"{header}{pid}\t{exit_status}\t{hd.WATCHER}\n"
                with patch.object(hd, "command_output", return_value=output.encode()):
                    self.assertEqual(hd.tournament_watcher(), expected)
        for output, state in [(None, "unavailable"), (b"broken", "unavailable"),
                              ((header + "50\t0\tunrelated\n").encode(), "not_loaded")]:
            with patch.object(hd, "command_output", return_value=output):
                self.assertEqual(hd.tournament_watcher(), {"state": state})

    def test_only_pmu_tokens_for_this_boot_are_recorded(self):
        roots = [{hd.BOOT_PROPERTY: ["wdog,reset_in_1", "rst"], "SerialNumber": "private_value"},
                 {hd.BOOT_PROPERTY: ["rst", "ot,tdie_overtemp"]}]
        with patch.object(hd, "command_output", side_effect=[
            b"PID\tStatus\tLabel\n", plistlib.dumps(roots)
        ]) as command:
            result = hd.report(1704067200)
            self.assertEqual(result["kernel_boot_utc"], "2024-01-01T00:00:00+00:00")
            self.assertEqual(result["pmu_boot_fault_info"], {
                "source": hd.BOOT_PROPERTY, "state": "reported",
                "tokens": ["ot,tdie_overtemp", "rst", "wdog,reset_in_1"],
            })
            self.assertNotIn("private_value", json.dumps(result))
            self.assertEqual(command.call_args_list[1].args,
                             ("/usr/sbin/ioreg", "-a", "-r", "-k", hd.BOOT_PROPERTY, "-d", "1"))

    def test_missing_partial_and_malformed_hardware_evidence(self):
        for data, expected in [(None, "unavailable"), (b"oops", "unavailable"),
                               (b'<?xml version="1.0"?><plist><array>', "unavailable"),
                               (plistlib.dumps([]), "not_reported"),
                               (plistlib.dumps([{hd.BOOT_PROPERTY: ["rst", "private /tmp/log"]}]), "partial")]:
            with patch.object(hd, "command_output", return_value=data):
                result = hd.pmu_boot_fault_info()
                self.assertEqual(result["state"], expected)
                self.assertNotIn("/tmp", json.dumps(result))
        with patch.object(hd, "command_output", return_value=None) as command:
            self.assertEqual(hd.report(None), {
                "kernel_boot_utc": None, "tournament_watcher": {"state": "unavailable"}
            })
            command.assert_called_once_with("/bin/launchctl", "list")
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("ioreg", 2)):
            self.assertEqual(hd.pmu_boot_fault_info()["state"], "unavailable")


if __name__ == "__main__":
    unittest.main()
