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


def safe_target(relative):
    target = path / relative
    for current in [target, *target.parents]:
        if current == path:
            break
        if current.is_symlink():
            raise SystemExit("unexpected tenant symlink")
    return target


def bounded_text(target, maximum):
    if not target.is_file() or target.stat().st_size > maximum:
        raise SystemExit("managed text file is invalid or too large")
    with target.open("rb") as source:
        content = source.read(maximum + 1)
    if len(content) > maximum:
        raise SystemExit("managed text file is too large")
    return content.decode("utf8")


if action in ("prepare", "settings"):
    container = subprocess.run(["docker", "inspect", server], capture_output=True)
    if container.returncode and not re.fullmatch(
        rb"Error(?: response from daemon)?: No such (?:object|container): "
        + server.encode()
        + rb"\s*",
        container.stderr,
        flags=re.IGNORECASE,
    ):
        raise SystemExit("container state could not be confirmed")
    if (
        container.returncode == 0
        and json.loads(container.stdout)[0]["State"]["Running"]
    ):
        raise SystemExit("server must be stopped before changing managed files")
runtime_path = safe_target(".phirmy/runtime.json")
runtime = (
    json.loads(bounded_text(runtime_path, 128 * 1024))
    if runtime_path.exists()
    else {"software": "crossplay", "version": "26.3"}
)
if runtime.get("software") not in [
    "crossplay",
    "vanilla",
    "paper",
    "purpur",
    "fabric",
    "forge",
    "neoforge",
    "bedrock",
]:
    raise SystemExit("invalid runtime")
native_bedrock = runtime["software"] == "bedrock"
version = str(runtime.get("version", "26.3"))
modern_pvp = (
    native_bedrock
    or not version.startswith("1.")
    or tuple(([int(v) for v in re.findall(r"\d+", version)[:3]] + [0, 0, 0])[:3])
    >= (1, 21, 9)
)
# Keep this independent validation boundary in sync with server/settings.ts.
modern_pvp = runtime.get("modernPvp", modern_pvp)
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
    properties = safe_target("server.properties")
    result = dict(property_defaults)
    for line in bounded_text(properties, 64 * 1024).splitlines():
        key, separator, value = line.partition("=")
        if native_bedrock:
            key = {
                "server-name": "motd",
                "allow-list": "white-list",
                "tick-distance": "simulation-distance",
            }.get(key, key)
        if not separator or key not in property_defaults:
            continue
        value = value if native_bedrock else decode_value(value)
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
    if runtime["software"] == "crossplay":
        for filename, target in [
            ("paper.jar", "server.jar"),
            ("Geyser-Spigot.jar", "plugins/Geyser-Spigot.jar"),
            ("floodgate-spigot.jar", "plugins/floodgate-spigot.jar"),
        ]:
            dest = safe_target(target)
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
    properties = safe_target("server.properties")
    if not properties.exists():
        properties.write_text(
            "server-ip=0.0.0.0\nserver-port="
            + str(port - 19132 + 25565)
            + "\nonline-mode=true\nenforce-secure-profile=false\nmax-players=6\nview-distance=6\nsimulation-distance=4\nspawn-protection=0\nwhite-list=false\nmotd=A Phirmy world\ndifficulty=normal\ngamemode=survival\nforce-gamemode=false\nallow-flight=false\nenable-query=false\nenable-rcon=false\nmax-world-size=1000\n"
        )
    eula = safe_target("eula.txt")
    if not eula.exists():
        eula.write_text("eula=true\n")
    if runtime["software"] == "crossplay":
        geyser = safe_target("plugins/Geyser-Spigot/config.yml")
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
    # Software archives and packs cannot replace host-managed authentication/allocations.
    managed_properties = {
        "server-port": str(port if native_bedrock else port - 19132 + 25565),
        "online-mode": "true",
        "enable-rcon": "false",
    }
    if native_bedrock:
        managed_properties.update(
            {
                "server-portv6": str(port),
                "transport": "nethernet",
                "server-ip": "0.0.0.0",
                "server-udp-ports": "4.240.114.186:" + str(port) + ":" + str(port),
                "enable-lan-visibility": "false",
                "server-name": read_properties()["motd"],
                "max-players": str(min(6, max(1, read_properties()["max-players"]))),
                "allow-list": str(read_properties()["white-list"]).lower(),
                "tick-distance": str(
                    min(4, max(2, read_properties()["simulation-distance"]))
                ),
            }
        )
    else:
        managed_properties.update(
            {
                "server-ip": "0.0.0.0",
                "max-world-size": "1000",
                "max-players": str(min(6, max(1, read_properties()["max-players"]))),
            }
        )
    lines = bounded_text(properties, 64 * 1024).splitlines()
    for key, value in managed_properties.items():
        lines = [line for line in lines if not line.startswith(key + "=")]
        encoded = (
            value
            if native_bedrock
            else value.replace("\\", "\\\\").replace("\n", "\\n").replace("\r", "\\r")
        )
        lines.append(key + "=" + encoded)
    properties.write_text("\n".join(lines) + "\n")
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
    properties = safe_target("server.properties")
    if properties.is_symlink() or not properties.is_file():
        raise SystemExit("invalid properties file")
    lines = bounded_text(properties, 64 * 1024).splitlines()
    for key, val in settings.items():
        # Modern Minecraft stores PvP as minecraft:pvp, applied by the worker after startup.
        if key == "pvp" and modern_pvp:
            continue
        if native_bedrock:
            key = {
                "motd": "server-name",
                "white-list": "allow-list",
                "simulation-distance": "tick-distance",
            }.get(key, key)
        lines = [line for line in lines if not line.startswith(key + "=")]
        text = str(val).lower() if isinstance(val, bool) else str(val)
        encoded = text
        if not native_bedrock:
            encoded = ""
            for char in text.replace("\\", "\\\\"):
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
