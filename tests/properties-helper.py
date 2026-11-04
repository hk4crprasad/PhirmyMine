#!/usr/bin/env python3
"""Root-only helper regression test; creates and removes its own isolated fixture."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

if os.geteuid() != 0:
    raise SystemExit("Run as root on the VPS")
helper = Path(sys.argv[1]).resolve(strict=True)
fixture = Path("/srv/phirmy-worlds") / str(uuid.uuid4())
fixture.mkdir(mode=0o700)
outside = Path("/var/lib/phirmy") / ("helper-boundary-" + fixture.name)
outside.mkdir(mode=0o700)
properties = fixture / "server.properties"
original = "server-port=25576\nonline-mode=true\nenable-rcon=false\nmotd=Original\ndifficulty=easy\nmax-players=6\n"
properties.write_text(original)


def invoke(action, value):
    return subprocess.run(
        ["python3", str(helper), action, fixture.name, value],
        capture_output=True,
        text=True,
    )


try:
    actual = invoke("properties", "0")
    assert actual.returncode == 0, actual.stderr
    assert json.loads(actual.stdout)["difficulty"] == "easy"
    valid = {
        "motd": "Phirmy ☕ 😀 literal \\u0061",
        "difficulty": "hard",
        "gamemode": "creative",
        "white-list": True,
        "force-gamemode": True,
        "max-players": 4,
        "view-distance": 4,
        "simulation-distance": 3,
        "spawn-protection": 12,
        "allow-flight": True,
        "pvp": False,
    }
    result = invoke("settings", json.dumps(valid))
    assert result.returncode == 0, result.stderr
    recovered = json.loads(invoke("properties", "0").stdout)
    for key, value in valid.items():
        if key != "pvp":
            assert recovered[key] == value, (key, recovered[key], value)
    content = properties.read_text()
    assert "server-port=25576\n" in content and "online-mode=true\n" in content
    assert "pvp=" not in content, "PvP must be a world rule, not an obsolete property"
    for bad in [
        {"online-mode": False},
        {"server-port": 1},
        {"max-players": 7},
        {"view-distance": 7},
        {"simulation-distance": 5},
        {"spawn-protection": 33},
        {"max-players": True},
        {"motd": "bad\nserver-port=1"},
        {"pvp": "false"},
        {"gamemode": "bad"},
    ]:
        assert invoke("settings", json.dumps(bad)).returncode != 0, bad
        assert properties.read_text() == content, "Invalid settings mutated the file"
    (fixture / "logs").mkdir()
    (fixture / "logs/latest.log").write_text("First line\nSecond line\n")
    history = invoke("logs", "0")
    assert history.returncode == 0 and json.loads(history.stdout) == [
        "First line",
        "Second line",
    ]
    (fixture / "logs/latest.log").unlink()
    (fixture / "logs/latest.log").symlink_to("/etc/hostname")
    assert invoke("logs", "0").returncode != 0
    properties.unlink()
    properties.symlink_to("/etc/hostname")
    assert invoke("properties", "0").returncode != 0
    assert invoke("settings", json.dumps({"motd": "bad"})).returncode != 0
    assert invoke("prepare", "19143").returncode != 0
    properties.unlink()
    properties.write_text("motd=" + "x" * (64 * 1024))
    assert invoke("properties", "0").returncode != 0
    properties.write_text(original)
    plugins = fixture / "plugins"
    shutil.rmtree(plugins, ignore_errors=True)
    plugins.symlink_to(outside)
    assert invoke("prepare", "19143").returncode != 0
    assert not list(
        outside.iterdir()
    ), "Prepare followed a tenant-controlled parent symlink"
    plugins.unlink()
    managed = fixture / ".phirmy"
    managed.mkdir()
    (managed / "runtime.json").write_text(json.dumps({"software": "bedrock"}))
    native = invoke("settings", json.dumps({"motd": "Phirmy ☕ 😀 literal \\u0061"}))
    assert native.returncode == 0, native.stderr
    assert json.loads(native.stdout)["motd"] == "Phirmy ☕ 😀 literal \\u0061"
    (fixture / "logs/latest.log").unlink()
    prepared = invoke("prepare", "19143")
    assert prepared.returncode == 0, prepared.stderr
    assert json.loads(prepared.stdout)["motd"] == "Phirmy ☕ 😀 literal \\u0061"
    assert "server-udp-ports=4.240.114.186:19143:19143" in properties.read_text()
    (managed / "runtime.json").write_text(" " * (128 * 1024 + 1))
    assert invoke("properties", "0").returncode != 0
    print(
        "Properties helper passed: readback, Unicode/literal escapes, bounds, protected keys, PvP routing, and symlink rejection."
    )
finally:
    # This path is generated above and cannot name an existing tenant volume.
    shutil.rmtree(fixture)
    shutil.rmtree(outside)
