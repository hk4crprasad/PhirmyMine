#!/usr/bin/env python3
"""Root-only fixed-policy quota/runtime helper. Worker is allowed to invoke this file only."""

import json
import os
from pathlib import Path
import pwd
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import uuid
from urllib.parse import urlsplit

sys.path.insert(0, "/opt/phirmy/deploy/scripts")
from file_io import read_bytes, regular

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
    return read_bytes(target, maximum).decode("utf8")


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
if native_bedrock:
    bounds["view-distance"] = (6, 6)
    bounds["simulation-distance"] = (4, 4)


# These tenant-writable keys are independent of the HTTP validation boundary.
advanced_booleans = {
    "hardcore",
    "generate-structures",
    "accepts-transfers",
    "enable-code-of-conduct",
    "broadcast-console-to-ops",
    "enforce-whitelist",
    "hide-online-players",
    "log-ips",
    "require-resource-pack",
    "sync-chunk-writes",
}
advanced_bounds = {
    "function-permission-level": (1, 4),
    "op-permission-level": (0, 4),
    "chat-spam-threshold-seconds": (0, 60),
    "command-spam-threshold-seconds": (0, 60),
    "player-idle-timeout": (0, 120),
    "entity-broadcast-range-percentage": (10, 100),
    "network-compression-threshold": (0, 1024),
    "pause-when-empty-seconds": (0, 600),
    "rate-limit": (0, 1000),
}
advanced_text = {
    "bug-report-link": (512, "https"),
    "resource-pack": (512, "https"),
    "resource-pack-prompt": (512, "json"),
    "resource-pack-id": (36, "uuid"),
    "resource-pack-sha1": (40, "sha1"),
}
advanced_choices = {"region-file-compression": ["deflate", "lz4"]}
advanced_keys = (
    advanced_booleans
    | advanced_bounds.keys()
    | advanced_text.keys()
    | advanced_choices.keys()
)


def single_line(value, maximum):
    if not isinstance(value, str) or any(
        ord(char) < 32 or ord(char) in (127, 133, 8232, 8233) for char in value
    ):
        return False
    try:
        return len(value.encode("utf-16-le")) <= maximum * 2
    except UnicodeError:
        return False


def valid_advanced(key, value):
    if key in advanced_booleans:
        return type(value) is bool
    if key in advanced_bounds:
        minimum, maximum = advanced_bounds[key]
        return type(value) is int and minimum <= value <= maximum
    if key in advanced_choices:
        return value in advanced_choices[key]
    maximum, kind = advanced_text[key]
    if not single_line(value, maximum):
        return False
    if not value:
        return True
    if kind == "sha1":
        return bool(re.fullmatch(r"[a-fA-F0-9]{40}", value))
    if kind == "uuid":
        return bool(
            re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", value)
        )
    try:
        if kind == "json":
            return isinstance(json.loads(value), (str, list, dict))
        parsed = urlsplit(value)
        return (
            bool(re.match(r"https://[a-zA-Z0-9\[]", value, re.IGNORECASE))
            and not re.search(r"[\s\\]", value)
            and parsed.scheme == "https"
            and bool(parsed.hostname)
            and parsed.username is None
            and parsed.password is None
        )
    except (ValueError, RecursionError):
        return False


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
        if not separator:
            continue
        basic = key in property_defaults
        if not basic and (native_bedrock or key not in advanced_keys):
            continue
        value = value if native_bedrock else decode_value(value)
        if isinstance(property_defaults.get(key), bool) or key in advanced_booleans:
            if value.lower() not in ("true", "false"):
                continue
            value = value.lower() == "true"
        elif isinstance(property_defaults.get(key), int) or key in advanced_bounds:
            try:
                value = int(value)
            except ValueError:
                continue
        if basic or valid_advanced(key, value):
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
    with regular(log) as source:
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
    options = re.fullmatch(r"([0-9]{5})(?::(online|offline))?", value)
    if not options or (native_bedrock and options[2] == "offline"):
        raise SystemExit("invalid startup options")
    port = int(options[1])
    verified = options[2] != "offline"
    if not 19132 <= port <= 19143:
        raise SystemExit("invalid Bedrock port")
    path.mkdir(exist_ok=True)
    for current, dirs, files in os.walk(path, followlinks=False):
        for name in [*dirs, *files]:
            candidate = Path(current) / name
            mode = candidate.lstat().st_mode
            if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                raise SystemExit(
                    "Remove the symbolic link or special file before starting"
                )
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
    launcher = safe_target(".phirmy/launch.sh")
    if runtime_path.is_file() or launcher.is_file():
        temporary = path / (".phirmy-" + uuid.uuid4().hex)
        try:
            with temporary.open("xb") as output:
                output.write(Path("/opt/phirmy/deploy/runtime/launch.sh").read_bytes())
            os.replace(temporary, launcher)
        finally:
            temporary.unlink(missing_ok=True)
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
    # Software archives and packs cannot replace the database-selected mode or allocations.
    managed_properties = {
        "server-port": str(port if native_bedrock else port - 19132 + 25565),
        "online-mode": str(verified).lower(),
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
                    min(4, max(4, read_properties()["simulation-distance"]))
                ),
                "view-distance": "6",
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
        if re.fullmatch(r"\d+\.\d+(?:\.\d+)?", version) and (
            tuple(int(part) for part in version.split(".")) + (0,)
        ) >= (1, 21, 2):
            managed_properties["pause-when-empty-seconds"] = str(
                read_properties().get("pause-when-empty-seconds", 60)
            )
    lines = bounded_text(properties, 64 * 1024).splitlines()
    if not verified:
        managed_properties["enforce-secure-profile"] = "false"
    # Separate trusted keys from a possible continuation in an imported file.
    if lines and lines[-1].endswith("\\"):
        lines.append("")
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
        or set(settings)
        - (set(property_defaults) | advanced_keys | {"pvp", "online-mode"})
    ):
        raise SystemExit("unsupported settings")
    if native_bedrock and settings.keys() & (
        advanced_keys | {"spawn-protection", "allow-flight", "online-mode"}
    ):
        raise SystemExit("Java-only settings do not apply to native Bedrock")
    for key, val in settings.items():
        if key in advanced_keys:
            if not valid_advanced(key, val):
                raise SystemExit("invalid advanced property: " + key)
        elif key == "motd":
            if not val or not single_line(val, 80):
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
    if "online-mode" in settings:
        if not settings["online-mode"]:
            settings["enforce-secure-profile"] = False
        lines.append("")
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
            escaped = text.replace("\\", "\\\\")
            if escaped.startswith(" "):
                escaped = "\\" + escaped
            for char in escaped:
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
