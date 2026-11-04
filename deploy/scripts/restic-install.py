#!/usr/bin/env python3
"""Install the checksummed Restic release with Azure backend support."""

import bz2
import hashlib
import json
from pathlib import Path
import urllib.request

version = "0.19.1"
asset = f"restic_{version}_linux_amd64.bz2"
digest = "f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c"
with urllib.request.urlopen(
    f"https://github.com/restic/restic/releases/download/v{version}/{asset}", timeout=90
) as response:
    data = response.read()
if hashlib.sha256(data).hexdigest() != digest:
    raise SystemExit("Restic checksum mismatch")
target = Path("/usr/local/bin/restic")
target.write_bytes(bz2.decompress(data))
target.chmod(0o755)
Path("/etc/phirmy/restic-release.json").write_text(
    json.dumps({"version": "v" + version, "asset": asset, "sha256": digest})
)
print("Checksummed Restic installed")
