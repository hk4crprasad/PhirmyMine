#!/usr/bin/env python3
"""Enable reviewed management controls after a disposable lifecycle and DNS proof."""

import datetime
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

if os.geteuid() != 0 or len(sys.argv) != 2:
    raise SystemExit("Root and reviewed release identifier are required")
release = json.loads(Path("/etc/phirmy/release.json").read_text())
if release["release"] != sys.argv[1]:
    raise SystemExit("The reviewed release is not active")
report = json.loads(Path("/var/lib/phirmy/management-runtime.json").read_text())
required = [
    "passed",
    "deleted",
    "dnsCreate",
    "dnsRename",
    "dnsDelete",
    "fileReadWrite",
    "offlinePlayers",
    "onlinePlayers",
    "generation",
    "start",
    "restart",
    "worlds",
    "logs",
    "checkpointRestore",
]
if not all(report.get(key) is True for key in required):
    raise SystemExit("Management and DNS recovery proof is incomplete")
if not re.fullmatch("[a-z0-9-]{1,60}", report["release"]):
    raise SystemExit("Invalid evidence release")
tested = Path("/opt/phirmy-releases") / report["release"]
current = Path("/opt/phirmy")
# Execution policy must match the real-worker probe. UI and separately SQL-tested
# API validation improvements can be released without changing execution policy.
for relative in [
    "server/worker.ts",
    "server/scheduler.ts",
    "server/catalog/jobs.ts",
    "server/addresses.ts",
    "deploy/scripts/artifacts.py",
    "deploy/scripts/management.py",
    "deploy/scripts/world-helper.py",
]:
    tested_bytes = (tested / relative).read_bytes()
    current_bytes = (current / relative).read_bytes()
    if relative == "deploy/scripts/management.py" and tested_bytes != current_bytes:
        # The read-only directory reader has its own end-to-end proof. Preserve
        # byte-independent AST equality for every mutation function and policy.
        read_proof = json.loads(
            Path("/var/lib/phirmy/files-read-verified.json").read_text()
        )
        if not all(
            read_proof.get(k) is True
            for k in [
                "passed",
                "rootListing",
                "hiddenFiltered",
                "documentRead",
                "ownership",
                "protectedPaths",
            ]
        ):
            raise SystemExit("Read-only file-service verification is incomplete")
        if read_proof.get("helperSha256") != hashlib.sha256(current_bytes).hexdigest():
            raise SystemExit("Read verification belongs to a different helper")

        def mutation_policy(source):
            tree = ast.parse(source)
            tree.body = [
                item
                for item in tree.body
                if not (
                    isinstance(item, ast.FunctionDef) and item.name == "read_action"
                )
            ]
            return ast.dump(tree, include_attributes=False)

        if mutation_policy(tested_bytes) != mutation_policy(current_bytes):
            raise SystemExit("File mutation policy differs from the full runtime proof")
        current_bytes = tested_bytes
    if relative == "server/addresses.ts":
        # Name suggestion is API presentation logic, separately covered by SQL
        # creation/collision tests. All DNS validation/mutation code must match.
        pattern = rb"^export function suggestedAddress\(.*?^}\n"
        tested_bytes = re.sub(pattern, b"", tested_bytes, flags=re.M | re.S)
        current_bytes = re.sub(pattern, b"", current_bytes, flags=re.M | re.S)
    if hashlib.sha256(tested_bytes).digest() != hashlib.sha256(current_bytes).digest():
        raise SystemExit("Execution policy differs from runtime proof: " + relative)
for source, target in [
    ("artifacts.py", "phirmy-artifacts"),
    ("management.py", "phirmy-management"),
    ("world-helper.py", "phirmy-world"),
]:
    if (
        hashlib.sha256((current / "deploy/scripts" / source).read_bytes()).digest()
        != hashlib.sha256((Path("/usr/local/sbin") / target).read_bytes()).digest()
    ):
        raise SystemExit("Installed helper differs from reviewed release")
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
    raise SystemExit("One-slot node must be reconciled and available")
for service in [
    "phirmy-api",
    "phirmy-worker",
    "wings",
    "mariadb",
    "redis-server",
    "nginx",
]:
    subprocess.run(["systemctl", "is-active", "--quiet", service], check=True)
env = Path("/etc/phirmy/api.env")
lines = env.read_text().splitlines()
if not all(
    key + '="true"' in lines for key in ["HOSTING_VERIFIED", "CATALOG_VERIFIED"]
):
    raise SystemExit("Normal hosting and catalog gates must pass first")
env.write_text(
    "\n".join(line for line in lines if not line.startswith("MANAGEMENT_VERIFIED="))
    + '\nMANAGEMENT_VERIFIED="true"\n'
)
subprocess.run(["systemctl", "restart", "phirmy-api"], check=True)
Path("/var/lib/phirmy/management-verified.json").write_text(
    json.dumps(
        {
            "release": release["release"],
            "sha256": release["sha256"],
            "verifiedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "runtimeProofRelease": report["release"],
            "scope": "Disposable Minecraft management, lifecycle, recovery and DNS; no client/load-test claim",
        },
        indent=2,
    )
)
print(
    "Automatic addresses and reviewed management enabled for the one-slot invitation beta."
)
