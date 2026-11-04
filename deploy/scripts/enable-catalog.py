#!/usr/bin/env python3
"""Operator activation after reviewing the current release and disposable runtime evidence."""

import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

if os.geteuid() != 0 or len(sys.argv) != 2:
    raise SystemExit("Root and the reviewed release identifier are required")
release = json.loads(Path("/etc/phirmy/release.json").read_text())
if release["release"] != sys.argv[1]:
    raise SystemExit("The reviewed release is not active")
reports = {}
for name in ("core", "content"):
    report = json.loads(
        Path("/var/lib/phirmy/catalog-runtime-" + name + ".json").read_text()
    )
    if not all(report.get(key) for key in ("passed", "deleted", "checkpointRestore")):
        raise SystemExit("Runtime/recovery evidence is incomplete: " + name)
    if not all(item.get("ready") for item in report.get("profiles", [])):
        raise SystemExit("A profile did not reach readiness")
    reports[name] = report
required = {"vanilla", "paper", "purpur", "fabric", "forge", "neoforge", "bedrock"}
if required - {item["software"] for item in reports["core"]["profiles"]}:
    raise SystemExit("Representative runtime coverage is incomplete")
if not reports["content"].get("packContentsRestored") or not any(
    item["software"] == "modpack" and item.get("serverFiles", 0) > 0
    for item in reports["content"]["profiles"]
):
    raise SystemExit("Real modpack and content recovery evidence is incomplete")
state = (
    subprocess.check_output(
        [
            "mariadb",
            "phirmy",
            "-N",
            "-e",
            "SELECT maintenance,backup_active,max_slots FROM nodes WHERE id=1",
        ]
    )
    .decode()
    .strip()
)
if state != "0\t0\t1":
    raise SystemExit("The one-slot node must be reconciled and out of maintenance")
for service in (
    "phirmy-api",
    "phirmy-worker",
    "wings",
    "pteroq",
    "mariadb",
    "redis-server",
    "nginx",
):
    subprocess.run(["systemctl", "is-active", "--quiet", service], check=True)
for source, installed in (
    ("world-helper.py", "phirmy-world"),
    ("artifacts.py", "phirmy-artifacts"),
):
    expected = Path("/opt/phirmy/deploy/scripts") / source
    actual = Path("/usr/local/sbin") / installed
    if (
        hashlib.sha256(expected.read_bytes()).digest()
        != hashlib.sha256(actual.read_bytes()).digest()
    ):
        raise SystemExit("Installed helper differs from the reviewed release")
env = Path("/etc/phirmy/api.env")
lines = env.read_text().splitlines()
if 'HOSTING_VERIFIED="true"' not in lines:
    raise SystemExit("Normal hosting verification is not enabled")
env.write_text(
    "\n".join(line for line in lines if not line.startswith("CATALOG_VERIFIED="))
    + '\nCATALOG_VERIFIED="true"\n'
)
subprocess.run(["systemctl", "restart", "phirmy-api"], check=True)
Path("/var/lib/phirmy/catalog-verified.json").write_text(
    json.dumps(
        {
            "release": release["release"],
            "releaseSha256": release["sha256"],
            "verifiedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "coreFinishedAt": reports["core"]["finishedAt"],
            "contentFinishedAt": reports["content"]["finishedAt"],
            "slots": 1,
            "scope": "Representative server readiness and recovery; no new client or load-test claim",
        },
        indent=2,
    )
)
print("Software and content catalog enabled for the one-slot invitation beta.")
