#!/usr/bin/env python3
"""Root-only fixed-policy quota/runtime helper. Worker is allowed to invoke this file only."""

import json
import os
from pathlib import Path
import pwd
import re
import shutil
import sqlite3
import subprocess
import sys
import uuid

os.umask(0o077)
if os.geteuid() != 0:
    raise SystemExit("root required")
if len(sys.argv) != 4 or sys.argv[1] not in [
    "prepare",
    "settings",
    "properties",
    "logs",
    "inspect",
]:
    raise SystemExit("invalid arguments")
action, server, value = sys.argv[1:]
if str(uuid.UUID(server)) != server:
    raise SystemExit("invalid UUID")
root = Path("/srv/phirmy-worlds")
if not os.path.ismount(root):
    raise SystemExit("world filesystem is not mounted")
path = root / server
if path.is_symlink() or (path.exists() and path.resolve() != path):
    raise SystemExit("invalid volume path")
# Keep this independent validation boundary in sync with server/settings.ts.
property_defaults = {
    "motd": "A Phirmy world",
    "difficulty": "normal",
    "gamemode": "survival",
    "force-gamemode": False,
    "white-list": False,
    "max-players": 6,
    "view-distance": 6,
    "simulation-distance": 4,
    "spawn-protection": 0,
    "allow-flight": False,
}
bounds = {
    "max-players": (1, 6),
    "view-distance": (2, 6),
    "simulation-distance": (2, 4),
    "spawn-protection": (0, 32),
}
choices = {
    "difficulty": ["peaceful", "easy", "normal", "hard"],
    "gamemode": ["survival", "creative", "adventure", "spectator"],
}


def decode_value(value):
    def decode(match):
        text = match.group(1)
        if text.startswith("u"):
            return chr(int(text[1:], 16))
        return {"t": "\t", "r": "\r", "n": "\n", "f": "\f"}.get(text, text)

    decoded = re.sub(r"\\(u[0-9a-fA-F]{4}|.)", decode, value)
    return decoded.encode("utf-16", errors="surrogatepass").decode(
        "utf-16", errors="replace"
    )


def read_properties():
    properties = path / "server.properties"
    if properties.is_symlink() or not properties.is_file():
        raise SystemExit("invalid properties file")
    result = dict(property_defaults)
    for line in properties.read_text().splitlines():
        key, separator, value = line.partition("=")
        if not separator or key not in property_defaults:
            continue
        value = decode_value(value)
        original = property_defaults[key]
        if isinstance(original, bool):
            result[key] = value.lower() == "true"
        elif isinstance(original, int):
            try:
                result[key] = int(value)
            except ValueError:
                pass
        else:
            result[key] = value
    return result


if action == "logs":
    if value != "0":
        raise SystemExit("invalid logs argument")
    log = path / "logs/latest.log"
    if log.parent.is_symlink() or log.is_symlink():
        raise SystemExit("invalid log path")
    if not log.exists():
        print("[]")
        raise SystemExit(0)
    if not log.is_file() or not log.resolve().is_relative_to(path):
        raise SystemExit("invalid log path")
    with log.open("rb") as source:
        size = source.seek(0, 2)
        offset = max(0, size - 65536)
        source.seek(offset)
        lines = source.read(65536).decode("utf8", errors="replace").splitlines()
    if offset and lines:
        lines = lines[1:]
    print(json.dumps(lines[-300:]))
    raise SystemExit(0)
if action == "properties":
    if value != "0":
        raise SystemExit("invalid properties argument")
    print(json.dumps(read_properties()))
    raise SystemExit(0)
if action == "inspect":
    if value != "0":
        raise SystemExit("invalid inspect argument")
    observed = {"absent": not path.exists(), "exitCode": None, "oomKilled": False}
    container = subprocess.run(["docker", "inspect", server], capture_output=True)
    if container.returncode == 0:
        state = json.loads(container.stdout)[0]["State"]
        observed.update(exitCode=state["ExitCode"], oomKilled=state["OOMKilled"])
    print(json.dumps(observed))
    raise SystemExit(0)
if action == "prepare":
    port = int(value)
    if not 19132 <= port <= 19143:
        raise SystemExit("invalid Bedrock port")
    path.mkdir(exist_ok=True)
    db = sqlite3.connect("/var/lib/phirmy/quota.sqlite")
    db.execute(
        "CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE NOT NULL)"
    )
    db.execute("INSERT OR IGNORE INTO projects(uuid) VALUES (?)", (server,))
    db.commit()
    project = (
        10000
        + db.execute("SELECT id FROM projects WHERE uuid=?", (server,)).fetchone()[0]
    )
    subprocess.run(
        ["xfs_quota", "-x", "-c", f"project -s -p {path} {project}", str(root)],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    subprocess.run(
        [
            "xfs_quota",
            "-x",
            "-c",
            f"limit -p bsoft=2g bhard=2g isoft=100000 ihard=100000 {project}",
            str(root),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    uid = pwd.getpwnam("pterodactyl").pw_uid
    gid = pwd.getpwnam("pterodactyl").pw_gid
    for filename, target in [
        ("paper.jar", "server.jar"),
        ("Geyser-Spigot.jar", "plugins/Geyser-Spigot.jar"),
        ("floodgate-spigot.jar", "plugins/floodgate-spigot.jar"),
    ]:
        dest = path / target
        dest.parent.mkdir(exist_ok=True)
        # Binary paths are entirely operator-controlled and immutable to tenants.
        if dest.is_symlink():
            raise SystemExit("unexpected binary symlink")
        source = Path("/opt/phirmy-runtime") / filename
        import hashlib

        valid = (
            dest.exists()
            and hashlib.file_digest(dest.open("rb"), "sha256").digest()
            == hashlib.file_digest(source.open("rb"), "sha256").digest()
        )
        if not valid:
            temporary = path / (".phirmy-" + uuid.uuid4().hex)
            with temporary.open("xb") as out, source.open("rb") as original:
                shutil.copyfileobj(original, out)
            os.replace(temporary, dest)
    properties = path / "server.properties"
    if not properties.exists():
        properties.write_text(
            "server-ip=0.0.0.0\nserver-port="
            + str(port - 19132 + 25565)
            + "\nonline-mode=true\nenforce-secure-profile=false\nmax-players=6\nview-distance=6\nsimulation-distance=4\nspawn-protection=0\nwhite-list=false\nmotd=A Phirmy world\ndifficulty=normal\ngamemode=survival\nforce-gamemode=false\nallow-flight=false\nenable-query=false\nenable-rcon=false\nmax-world-size=1000\n"
        )
    eula = path / "eula.txt"
    if not eula.exists():
        eula.write_text("eula=true\n")
    geyser = path / "plugins/Geyser-Spigot/config.yml"
    geyser.parent.mkdir(exist_ok=True)
    if not geyser.exists():
        geyser.write_text(
            "bedrock:\n  address: 0.0.0.0\n  port: "
            + str(port)
            + "\n  clone-remote-port: false\n  transport: nethernet\njava:\n  address: auto\n  port: "
            + str(port - 19132 + 25565)
            + "\n  auth-type: floodgate\nremote:\n  address: auto\n  port: "
            + str(port - 19132 + 25565)
            + "\n  auth-type: floodgate\nsignaling:\n  mode: builtin\n  builtin:\n    advertise-addresses:\n      - 4.240.114.186\nconfig-version: 4\n"
        )
    for current, dirs, files in os.walk(path, followlinks=False):
        for name in [*dirs, *files]:
            p = Path(current) / name
            if p.is_symlink():
                raise SystemExit("unexpected tenant symlink")
            os.chown(p, uid, gid)
    os.chown(path, uid, gid)
    print(json.dumps(read_properties()))
else:
    if not path.is_dir():
        raise SystemExit("missing world")
    settings = json.loads(value)
    if (
        not isinstance(settings, dict)
        or not settings
        or set(settings) - (set(property_defaults) | {"pvp"})
    ):
        raise SystemExit("unsupported settings")
    for key, val in settings.items():
        if key == "motd":
            if (
                not isinstance(val, str)
                or not 1 <= len(val) <= 80
                or any(ord(c) < 32 or ord(c) == 127 for c in val)
            ):
                raise SystemExit("invalid MOTD")
        elif key in choices:
            if val not in choices[key]:
                raise SystemExit("invalid option")
        elif key in bounds:
            minimum, maximum = bounds[key]
            if type(val) is not int or not minimum <= val <= maximum:
                raise SystemExit("invalid resource setting")
        elif type(val) is not bool:
            raise SystemExit("invalid boolean setting")
    properties = path / "server.properties"
    if properties.is_symlink() or not properties.is_file():
        raise SystemExit("invalid properties file")
    lines = properties.read_text().splitlines()
    for key, val in settings.items():
        # Modern Minecraft stores PvP as minecraft:pvp, applied by the worker after startup.
        if key == "pvp":
            continue
        lines = [line for line in lines if not line.startswith(key + "=")]
        text = str(val).lower() if isinstance(val, bool) else str(val)
        text = text.replace("\\", "\\\\")
        encoded = ""
        for char in text:
            if ord(char) < 128:
                encoded += char
            else:
                units = char.encode("utf-16-be")
                encoded += "".join(
                    "\\u" + units[index : index + 2].hex()
                    for index in range(0, len(units), 2)
                )
        lines.append(key + "=" + encoded)
    temporary = path / (".phirmy-properties-" + uuid.uuid4().hex)
    try:
        with temporary.open("x") as output:
            output.write("\n".join(lines) + "\n")
            output.flush()
            os.fsync(output.fileno())
        previous = properties.stat()
        os.chown(temporary, previous.st_uid, previous.st_gid)
        os.replace(temporary, properties)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps(read_properties()))
