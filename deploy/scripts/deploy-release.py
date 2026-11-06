#!/usr/bin/env python3
"""Activate an operator-supplied, checksummed release on the VPS."""

import hashlib
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile

os.umask(0o022)
release_id, digest = sys.argv[1:]
if not re.fullmatch(r"[a-z0-9-]{1,60}", release_id):
    raise SystemExit("Invalid release identifier")
archive = Path("/home/hara/phirmy-release.tar.gz")
if hashlib.file_digest(archive.open("rb"), "sha256").hexdigest() != digest:
    raise SystemExit("Release checksum mismatch")
release = Path("/opt/phirmy-releases") / release_id
release.mkdir(parents=True, exist_ok=False)
with tarfile.open(archive) as tar:
    tar.extractall(release, filter="data")
# Reuse the previous immutable dependency cache only when both manifests match.
# This keeps code-only releases small on an unreliable deployment connection.
if not (release / "node_modules").exists():
    dependencies = Path("/opt/phirmy").resolve()
    for manifest in ("package.json", "pnpm-lock.yaml"):
        if (release / manifest).read_bytes() != (dependencies / manifest).read_bytes():
            raise SystemExit("Dependency cache does not match the release lockfile")
    shutil.copytree(
        dependencies / "node_modules",
        release / "node_modules",
        symlinks=True,
        copy_function=shutil.copy2,
    )
for expected in [
    "dist/index.html",
    "server/main.ts",
    "server/worker.ts",
    "node_modules/tsx/package.json",
]:
    if not (release / expected).is_file():
        raise SystemExit("Release is incomplete: " + expected)
recovery = Path("/var/lib/phirmy/release-recovery") / release_id
recovery.mkdir(parents=True, mode=0o700)
recovery.chmod(0o700)
for database in ["phirmy", "panel"]:
    with (recovery / (database + ".sql")).open("wb") as out:
        subprocess.run(
            ["mariadb-dump", "--single-transaction", database], stdout=out, check=True
        )
    (recovery / (database + ".sql")).chmod(0o600)
for name in ["phirmy-api", "phirmy-worker"]:
    subprocess.run(
        ["systemctl", "stop", name],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
current = Path("/opt/phirmy")
previous = current.resolve() if current.is_symlink() else None
if current.exists() and not current.is_symlink():
    current.rename("/opt/phirmy-bootstrap")
link = Path("/opt/.phirmy-next")
link.symlink_to(release)
os.replace(link, current)
if previous:
    old = Path("/opt/phirmy-previous")
    if old.is_symlink():
        old.unlink()
    old.symlink_to(previous)
shutil.copyfile(
    release / "deploy/runtime/images.json", "/etc/phirmy/runtime-images.json"
)
os.chmod("/etc/phirmy/runtime-images.json", 0o644)
subprocess.run(["php", str(release / "deploy/scripts/bedrock-egg.php")], check=True)
subprocess.run(
    ["python3", str(release / "deploy/scripts/service-config.py")], check=True
)
for name in [
    "phirmy-network.service",
    "wings.service",
    "phirmy-api.service",
    "phirmy-worker.service",
    "phirmy-firewall.service",
    "phirmy-backup.service",
    "phirmy-backup.timer",
]:
    shutil.copyfile(
        release / "deploy/systemd" / name, Path("/etc/systemd/system") / name
    )
for source, target in [
    ("network.py", "phirmy-network"),
    ("edge-trust.py", "phirmy-edge-trust"),
    ("world-helper.py", "phirmy-world"),
    ("artifacts.py", "phirmy-artifacts"),
    ("management.py", "phirmy-management"),
    ("firewall.sh", "phirmy-firewall"),
    ("backup.py", "phirmy-backup"),
]:
    path = Path("/usr/local/sbin") / target
    shutil.copyfile(release / "deploy/scripts" / source, path)
    path.chmod(0o755)
static = Path("/var/www/phirmy")
if static.is_dir() and not static.is_symlink():
    if any(static.iterdir()):
        static.rename("/var/www/phirmy-before-release")
    else:
        static.rmdir()
next_static = Path("/var/www/.phirmy-next")
next_static.symlink_to(release / "dist")
os.replace(next_static, static)
subprocess.run(["/usr/local/sbin/phirmy-network"], check=True)
subprocess.run(["/usr/local/sbin/phirmy-firewall"], check=True)
subprocess.run(["systemctl", "daemon-reload"], check=True)
subprocess.run(
    [
        "systemctl",
        "enable",
        "--now",
        "phirmy-network",
        "phirmy-firewall",
        "wings",
        "phirmy-api",
        "phirmy-worker",
    ],
    check=True,
)
subprocess.run(["systemctl", "restart", "phirmy-api", "phirmy-worker"], check=True)
subprocess.run(["python3", str(release / "deploy/scripts/live-proxy.py")], check=True)
subprocess.run(["nginx", "-t"], check=True)
subprocess.run(["systemctl", "reload", "nginx"], check=True)
Path("/etc/phirmy/release.json").write_text(
    json.dumps(
        {
            "release": release_id,
            "activated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "sha256": digest,
            "previous": str(previous) if previous else None,
        }
    )
)
print("Activated release " + release_id + "; hosting admission remains gated.")
