#!/usr/bin/env python3
import hashlib
import json
from pathlib import Path
import subprocess
import urllib.request

artifacts = [
    (
        "paper.jar",
        "https://fill-data.papermc.io/v1/objects/989f93c29d5b61fe52804f834ea6b3a0a5775d05412e238ec78107197a6b5be6/paper-26.3-238.jar",
        "989f93c29d5b61fe52804f834ea6b3a0a5775d05412e238ec78107197a6b5be6",
    ),
    (
        "Geyser-Spigot.jar",
        "https://download.geysermc.org/v2/projects/geyser/versions/2.12.1/builds/1283/downloads/spigot",
        "1b518b019eca4476f9ef5630260ab5e3a932c0dd32cfffc3acf2e5d5497c17f2",
    ),
    (
        "floodgate-spigot.jar",
        "https://download.geysermc.org/v2/projects/floodgate/versions/2.2.5/builds/141/downloads/spigot",
        "21570aff9ce17d6983928e8552777760e1ede5050026b04c686b0ae112e6fd7e",
    ),
]
base = Path("/opt/phirmy-runtime")
base.mkdir(exist_ok=True)
for name, url, digest in artifacts:
    path = base / name
    if not path.exists():
        request = urllib.request.Request(
            url, headers={"User-Agent": "PhirmyMine/0.1 (support@phirmy.com)"}
        )
        with urllib.request.urlopen(request, timeout=120) as source, path.open(
            "wb"
        ) as out:
            import shutil

            shutil.copyfileobj(source, out)
    if hashlib.file_digest(path.open("rb"), "sha256").hexdigest() != digest:
        raise RuntimeError("Runtime artifact checksum failed: " + name)
    path.chmod(0o644)
    print("Verified", name)
(base / "manifest.json").write_text(json.dumps(artifacts, indent=2))
images = json.loads((Path(__file__).parent.parent / "runtime/images.json").read_text())
for image in images.values():
    subprocess.run(["docker", "pull", image], check=True)
Path("/etc/phirmy/runtime-images.json").write_text(json.dumps(images))

print(
    "Java runtime and crossplay binaries are installed; client compatibility still requires a play test."
)
