"""Read two narrow, optional macOS diagnostics for the existing heartbeat."""

import datetime
import plistlib
import re
import subprocess
from xml.parsers.expat import ExpatError


WATCHER = "poker.smarter.tournament-watch"
BOOT_PROPERTY = "IOPMUBootFaultInfo"


def command_output(*command):
    try:
        return subprocess.run(
            command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            check=True, timeout=2,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None


def tournament_watcher():
    # launchctl list documents PID / last exit status / label in the caller's domain.
    output = command_output("/bin/launchctl", "list")
    if output is None:
        return {"state": "unavailable"}
    lines = output.decode("utf-8", errors="replace").splitlines()
    if not lines or lines[0].split() != ["PID", "Status", "Label"]:
        return {"state": "unavailable"}
    for line in lines[1:]:
        fields = line.split(None, 2)
        if len(fields) != 3 or fields[2] != WATCHER:
            continue
        pid, status, _ = fields
        valid_pid = pid == "-" or re.fullmatch(r"[1-9][0-9]{0,9}", pid)
        valid_status = status == "-" or re.fullmatch(r"-?[0-9]{1,10}", status)
        if not valid_pid or not valid_status:
            return {"state": "unavailable"}
        return {"state": "idle" if pid == "-" else "running", "last_exit_status": None if status == "-" else int(status)}
    return {"state": "not_loaded"}


def pmu_boot_fault_info():
    # Only matching subtree roots, as a structured plist. No registry dump enters telemetry.
    output = command_output("/usr/sbin/ioreg", "-a", "-r", "-k", BOOT_PROPERTY, "-d", "1")
    result = {"source": BOOT_PROPERTY, "state": "unavailable"}
    if not output:
        return result
    try:
        roots = plistlib.loads(output)
    except (ValueError, TypeError, plistlib.InvalidFileException, ExpatError, OverflowError):
        return result
    if not isinstance(roots, list):
        return result
    tokens = set()
    partial = False
    for root in roots:
        if not isinstance(root, dict) or BOOT_PROPERTY not in root:
            continue
        values = root[BOOT_PROPERTY]
        if not isinstance(values, list):
            partial = True
            continue
        for value in values:
            if isinstance(value, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,31}(?:,[a-z][a-z0-9_]{0,31})?", value):
                tokens.add(value)
            else:
                partial = True
    if partial or len(tokens) > 32:
        result["state"] = "partial"
    else:
        result["state"] = "reported" if tokens else "not_reported"
    if tokens:
        result["tokens"] = sorted(tokens)[:32]
    return result


def report(boot_epoch):
    info = {"kernel_boot_utc": None, "tournament_watcher": tournament_watcher()}
    if boot_epoch is not None:
        try:
            info["kernel_boot_utc"] = datetime.datetime.fromtimestamp(
                boot_epoch, datetime.timezone.utc
            ).isoformat()
        except (OSError, OverflowError, ValueError):
            pass
    if info["kernel_boot_utc"] is not None:
        info["pmu_boot_fault_info"] = pmu_boot_fault_info()
    return info
