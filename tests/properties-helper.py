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
        "hardcore": True,
        "pause-when-empty-seconds": 0,
        "resource-pack": "https://example.invalid/packs/world.zip",
        "resource-pack-prompt": '{"text":"Welcome ☕"}',
        "resource-pack-sha1": "a" * 40,
        "region-file-compression": "lz4",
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
        {"online-mode": "false"},
        {"server-port": 1},
        {"max-players": 7},
        {"view-distance": 7},
        {"simulation-distance": 5},
        {"spawn-protection": 33},
        {"max-players": True},
        {"motd": "bad\nserver-port=1"},
        {"pvp": "false"},
        {"gamemode": "bad"},
        {"management-server-enabled": True},
        {"level-name": "../other"},
        {"resource-pack": "https://user:password@example.invalid/"},
        {"resource-pack-sha1": "not-a-checksum"},
        {"resource-pack-prompt": "{bad"},
        {"entity-broadcast-range-percentage": 200},
        {"pause-when-empty-seconds": -1},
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
    (fixture / "logs/latest.log").unlink()
    properties.write_text(
        original
        + "pause-when-empty-seconds=-1\nmanagement-server-secret=fixture-private\n"
    )
    assert "management-server-secret" not in json.loads(
        invoke("properties", "0").stdout
    )
    prepared_java = invoke("prepare", "19143")
    assert prepared_java.returncode == 0, prepared_java.stderr
    assert json.loads(prepared_java.stdout)["pause-when-empty-seconds"] == 60
    assert (
        invoke("settings", json.dumps({"pause-when-empty-seconds": 0})).returncode == 0
    )
    assert (
        json.loads(invoke("prepare", "19143").stdout)["pause-when-empty-seconds"] == 0
    )
    disabled = invoke("settings", json.dumps({"online-mode": False}))
    assert disabled.returncode == 0, disabled.stderr
    assert "online-mode" not in json.loads(disabled.stdout)
    properties.write_text(
        properties.read_text() + "online-mode: true\nforged=ending\\\n"
    )
    offline = invoke("prepare", "19143:offline")
    assert offline.returncode == 0, offline.stderr
    assert "\nonline-mode=false\n" in properties.read_text()
    assert "\nenforce-secure-profile=false\n" in properties.read_text()
    enabled = invoke("prepare", "19143:online")
    assert enabled.returncode == 0, enabled.stderr
    assert "\nonline-mode=true\n" in properties.read_text()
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
    prepared = invoke("prepare", "19143")
    assert prepared.returncode == 0, prepared.stderr
    assert json.loads(prepared.stdout)["motd"] == "Phirmy ☕ 😀 literal \\u0061"
    assert "server-udp-ports=4.240.114.186:19143:19143" in properties.read_text()
    assert invoke("prepare", "19143:offline").returncode != 0
    for bad in (
        {"online-mode": False},
        {"view-distance": 5},
        {"simulation-distance": 3},
        {"allow-flight": False},
        {"spawn-protection": 0},
    ):
        assert invoke("settings", json.dumps(bad)).returncode != 0
    (managed / "runtime.json").write_text(" " * (128 * 1024 + 1))
    assert invoke("properties", "0").returncode != 0
    print(
        "Properties helper passed: readback, Unicode/literal escapes, bounds, protected keys, PvP routing, and symlink rejection."
    )
finally:
    # This path is generated above and cannot name an existing tenant volume.
    shutil.rmtree(fixture)
    shutil.rmtree(outside)
