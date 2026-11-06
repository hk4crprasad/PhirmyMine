#!/usr/bin/env python3
"""Fixed-policy game file/world management. Mutations run only inside artifact jobs."""

import hashlib
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import uuid
import datetime

ROOT = Path("/srv/phirmy-worlds")
PLAYER_FILES = {
    "ops.json",
    "whitelist.json",
    "banned-players.json",
    "banned-ips.json",
    "allowlist.json",
    "permissions.json",
    "usercache.json",
}
TEXT_EXT = {
    ".json",
    ".yml",
    ".yaml",
    ".toml",
    ".properties",
    ".txt",
    ".cfg",
    ".conf",
    ".mcmeta",
    ".ini",
    ".xml",
    ".md",
    ".csv",
    ".lang",
    ".snbt",
    ".json5",
    ".jsonc",
}
CONFIG_ROOTS = {"config", "defaultconfigs", "plugins"}
WORLD_NAMES = {"world", "world_nether", "world_the_end", "worlds"}
FILE_ROOTS = CONFIG_ROOTS | WORLD_NAMES | {
    "mods",
    "datapacks",
    "behavior_packs",
    "resource_packs",
}
MANAGED_ROOT_FILES = PLAYER_FILES | {
    "server.properties",
    "eula.txt",
    "user_jvm_args.txt",
    "unix_args.txt",
    "win_args.txt",
    "fabric-server-launcher.properties",
}
TEXT_LIMIT = 256 * 1024


def relative(value, empty=False):
    if empty and value == "":
        return value
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 240
        or "\\" in value
        or any(ord(character) < 32 for character in value)
    ):
        raise ValueError("Invalid game path")
    p = PurePosixPath(value)
    if p.is_absolute() or any(
        v in ("..", ".") or v.startswith(".") for v in value.split("/")
    ):
        raise ValueError("Invalid game path")
    return value


def inside(volume, value, empty=False):
    relative(value, empty)
    target = volume / value
    for p in [target, *target.parents]:
        if p == volume.parent:
            break
        if p.is_symlink():
            raise ValueError("Symbolic links are not accepted")
    if not target.resolve().is_relative_to(volume):
        raise ValueError("Path outside game volume")
    return target


def bridge_path(parts):
    return (
        len(parts) > 1
        and parts[0].lower() == "plugins"
        and re.match(r"^(geyser|floodgate)(?:[-_.]|$)", parts[1].lower()) is not None
    )


def editable_text(value):
    p = PurePosixPath(value)
    return (
        p.suffix.lower() in TEXT_EXT
        and not bridge_path(p.parts)
        and (
            p.name.lower() not in MANAGED_ROOT_FILES
            if len(p.parts) == 1
            else p.parts[0] in FILE_ROOTS
        )
    )


def text_path(value):
    relative(value)
    if not editable_text(value):
        raise ValueError("Use the dedicated controls for this file")
    return value


def folder_path(value):
    relative(value)
    parts = PurePosixPath(value).parts
    if parts[0] not in CONFIG_ROOTS or len(parts) < 2 or bridge_path(parts):
        raise ValueError("Only editable configuration folders can be changed here")
    return value


def bounded_text(path):
    if not path.is_file() or path.stat().st_size > TEXT_LIMIT:
        raise ValueError("Text file is missing or exceeds 256 KiB")
    with path.open("rb") as f:
        b = f.read(TEXT_LIMIT + 1)
    if len(b) > TEXT_LIMIT or b"\x00" in b:
        raise ValueError("Text file is too large")
    return b.decode("utf8")


def runtime(volume):
    p = volume / ".phirmy/runtime.json"
    if p.parent.is_symlink() or p.is_symlink():
        raise ValueError("Invalid runtime manifest")
    return (
        json.loads(bounded_text(p))
        if p.exists()
        else {"software": "crossplay", "edition": "java"}
    )


def permitted_view(value):
    if value == "":
        return True
    parts = PurePosixPath(relative(value)).parts
    if (
        PurePosixPath(value).suffix.lower() in (".pem", ".key", ".p12", ".pfx", ".jks", ".keystore")
        or bridge_path(parts)
    ):
        return False
    return parts[0] in FILE_ROOTS or editable_text(value) or value in PLAYER_FILES | {
        "server.properties"
    }


def world_roots(volume):
    native = runtime(volume).get("edition") == "bedrock"
    if native:
        base = inside(volume, "worlds")
        return (
            [
                p
                for p in base.iterdir()
                if p.is_dir() and not p.is_symlink() and (p / "level.dat").is_file()
            ]
            if base.is_dir()
            else []
        )
    return [
        inside(volume, v)
        for v in ("world", "world_nether", "world_the_end")
        if inside(volume, v).is_dir()
    ]


def read_action(volume, action, data):
    path = data.get("path", "")
    if action == "tree":
        if not permitted_view(path):
            raise ValueError("This folder is managed by the platform")
        folder = inside(volume, path, True)
        if not folder.is_dir():
            raise ValueError("Folder is unavailable")
        result = []
        for item in folder.iterdir():
            value = str(item.relative_to(volume))
            if item.is_symlink():
                continue
            try:
                visible = permitted_view(value)
            except ValueError:
                # Metadata/private names must be hidden, not abort the listing.
                continue
            if not visible:
                continue
            if len(result) >= 500:
                break
            is_file = item.is_file()
            size = item.stat().st_size if is_file else None
            result.append(
                {
                    "path": value,
                    "name": item.name,
                    "directory": item.is_dir(),
                    "size": size,
                    "editable": is_file and size <= TEXT_LIMIT and editable_text(value),
                    "control": (
                        "options"
                        if value == "server.properties"
                        else (
                            "players"
                            if value in PLAYER_FILES
                            else "worlds" if value in WORLD_NAMES else None
                        )
                    ),
                }
            )
        return {
            "path": path,
            "entries": sorted(
                result, key=lambda x: (not x["directory"], x["name"].lower())
            ),
            "limited": len(result) >= 500,
        }
    if action == "document":
        if path in PLAYER_FILES | {"server.properties"}:
            return {
                "path": path,
                "readonly": True,
                "control": "options" if path == "server.properties" else "players",
            }
        content = bounded_text(inside(volume, text_path(path)))
        return {
            "path": path,
            "content": content,
            "revision": hashlib.sha256(content.encode()).hexdigest(),
            "readonly": False,
        }
    if action == "players":
        result = {}
        for name in PLAYER_FILES:
            p = inside(volume, name)
            if p.is_file():
                try:
                    result[name] = json.loads(bounded_text(p))
                except (ValueError, UnicodeError):
                    result[name] = None
        return {"lists": result, "edition": runtime(volume).get("edition", "java")}
    if action == "worlds":
        return {
            "worlds": [
                {
                    "path": str(p.relative_to(volume)),
                    "name": p.name,
                    "edition": runtime(volume).get("edition", "java"),
                }
                for p in world_roots(volume)
            ]
        }
    raise ValueError("Unsupported read action")


def validate(plan):
    action = plan.get("action")
    data = plan.get("data", {})
    if action == "file.write":
        text_path(data["path"])
        if (
            not isinstance(data["content"], str)
            or len(data["content"].encode()) > TEXT_LIMIT
            or "\x00" in data["content"]
        ):
            raise ValueError("Invalid configuration content")
        expected = data.get("expected")
        if expected is not None and (
            not isinstance(expected, str) or not re.fullmatch("[0-9a-f]{64}", expected)
        ):
            raise ValueError("Invalid file revision")
        if data["path"].lower().endswith((".json", ".mcmeta")):
            json.loads(data["content"])
    elif action == "file.delete":
        text_path(data["path"])
    elif action == "file.rename":
        text_path(data["path"])
        text_path(data["destination"])
    elif action in ("folder.create", "folder.delete"):
        folder_path(data["path"])
    elif action == "player.update":
        if data.get("list") not in (
            "whitelist",
            "operators",
            "banned-players",
            "banned-ips",
        ) or data.get("action") not in ("add", "remove"):
            raise ValueError("Invalid player list action")
        if not isinstance(data.get("name"), str) or not re.fullmatch(
            r"[\w .:\-]{1,45}", data["name"]
        ):
            raise ValueError("Invalid player name/address")
        if data["list"] == "banned-ips":
            ipaddress.ip_address(data["name"])
        elif data.get("uuid") and str(uuid.UUID(data["uuid"])) != data["uuid"]:
            raise ValueError("Invalid player UUID")
        if data.get("xuid") and not re.fullmatch(r"\d{10,20}", data["xuid"]):
            raise ValueError("Invalid Xbox XUID")
        if len(data.get("reason", "")) > 120 or any(
            ord(c) < 32 for c in data.get("reason", "")
        ):
            raise ValueError("Invalid player reason")
    elif action == "world.generate":
        if (
            not isinstance(data.get("seed", ""), str)
            or len(data.get("seed", "")) > 64
            or any(ord(c) < 32 for c in data.get("seed", ""))
        ):
            raise ValueError("Invalid seed")
        if data.get("type", "normal") not in (
            "normal",
            "flat",
            "large_biomes",
            "amplified",
            "single_biome_surface",
        ):
            raise ValueError("Unsupported world type")
        if any(
            type(data.get(key, default)) is not bool
            for key, default in [("structures", True), ("hardcore", False)]
        ):
            raise ValueError("Invalid generation flag")
        if (
            not isinstance(data.get("generator", {}), dict)
            or len(json.dumps(data.get("generator", {}))) > 8192
        ):
            raise ValueError("Invalid generator settings")
    else:
        raise ValueError("Unsupported management operation")


def atomic_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.parent / (".phirmy-text-" + uuid.uuid4().hex)
    try:
        with temporary.open("x") as out:
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def apply(volume, plan):
    validate(plan)
    action = plan["action"]
    data = plan["data"]
    if action == "file.write":
        target = inside(volume, data["path"])
        if "expected" in data:
            actual = (
                hashlib.sha256(bounded_text(target).encode()).hexdigest()
                if target.exists()
                else None
            )
            if actual != data["expected"]:
                raise ValueError("File changed since opening. Reopen it before saving.")
        atomic_text(target, data["content"])
    elif action == "file.delete":
        inside(volume, data["path"]).unlink()
    elif action == "file.rename":
        source = inside(volume, data["path"])
        target = inside(volume, data["destination"])
        if target.exists():
            raise ValueError("Destination already exists")
        target.parent.mkdir(parents=True, exist_ok=True)
        os.rename(source, target)
    elif action == "folder.create":
        inside(volume, data["path"]).mkdir(parents=True, exist_ok=False)
    elif action == "folder.delete":
        shutil.rmtree(inside(volume, data["path"]))
    elif action == "player.update":
        native = runtime(volume).get("edition") == "bedrock"
        group = data["list"]
        files = {
            "whitelist": "allowlist.json" if native else "whitelist.json",
            "operators": "permissions.json" if native else "ops.json",
            "banned-players": "banned-players.json",
            "banned-ips": "banned-ips.json",
        }
        if native and group.startswith("banned"):
            raise ValueError("This native Bedrock list is unavailable")
        if native and group == "operators" and not data.get("xuid"):
            raise ValueError("Offline native operator changes require an XUID")
        if not native and group != "banned-ips" and not data.get("uuid"):
            raise ValueError("Java lists require a resolved player UUID")
        target = inside(volume, files[group])
        existing = json.loads(bounded_text(target)) if target.exists() else []
        if not isinstance(existing, list) or len(existing) > 500:
            raise ValueError("Player list is invalid or too large")

        def same(entry):
            return (
                str(entry.get("ip", "")).lower() == data["name"].lower()
                if group == "banned-ips"
                else (
                    str(entry.get("uuid", "")) == data.get("uuid")
                    if not native
                    else (
                        str(entry.get("xuid", "")) == data.get("xuid")
                        if group == "operators"
                        else str(entry.get("name", "")).lower() == data["name"].lower()
                    )
                )
            )

        existing = [v for v in existing if not same(v)]
        if data["action"] == "add":
            entry = (
                {"ip": data["name"]}
                if group == "banned-ips"
                else (
                    {"name": data["name"], "uuid": data["uuid"]}
                    if not native
                    else (
                        {"xuid": data["xuid"], "permission": "operator"}
                        if group == "operators"
                        else {
                            "name": data["name"],
                            "ignoresPlayerLimit": False,
                            **({"xuid": data["xuid"]} if data.get("xuid") else {}),
                        }
                    )
                )
            )
            if group == "operators" and not native:
                entry.update(level=4, bypassesPlayerLimit=False)
            if group.startswith("banned"):
                entry.update(
                    created=datetime.datetime.now(datetime.timezone.utc).strftime(
                        "%Y-%m-%d %H:%M:%S +0000"
                    ),
                    source="Phirmy",
                    expires="forever",
                    reason=data.get("reason") or "Banned by an operator",
                )
            existing.append(entry)
        encoded = json.dumps(existing, ensure_ascii=False, indent=2)
        if len(existing) > 500 or len(encoded.encode()) > 256 * 1024:
            raise ValueError("Player list exceeds the hosting limit")
        atomic_text(target, encoded + "\n")
    elif action == "world.generate":
        if (
            runtime(volume).get("edition") == "bedrock"
            and data.get("type", "normal") != "normal"
        ):
            raise ValueError("This Bedrock generation type is unavailable")
        properties = inside(volume, "server.properties")
        lines = bounded_text(properties).splitlines()
        worlds = world_roots(volume)
        values = {
            "level-seed": data.get("seed", ""),
        }
        if runtime(volume).get("edition") != "bedrock":
            values.update(
                {
                    "level-type": "minecraft:" + data.get("type", "normal"),
                    "hardcore": str(data.get("hardcore", False)).lower(),
                    "generate-structures": str(data.get("structures", True)).lower(),
                    "generator-settings": json.dumps(
                        data.get("generator", {}), separators=(",", ":")
                    ),
                }
            )
        for key, value in values.items():
            lines = [x for x in lines if not x.startswith(key + "=")]
            if runtime(volume).get("edition") != "bedrock":
                value = value.replace("\\", "\\\\")
                value = "".join(
                    (
                        char
                        if ord(char) < 128
                        else "".join(
                            "\\u" + char.encode("utf-16-be")[i : i + 2].hex()
                            for i in range(0, len(char.encode("utf-16-be")), 2)
                        )
                    )
                    for char in value
                )
            lines.append(key + "=" + value)
        for p in worlds:
            shutil.rmtree(p)
        atomic_text(properties, "\n".join(lines) + "\n")
    else:
        raise ValueError("This operation is not installed yet")
    return {}


if __name__ == "__main__":
    if os.geteuid() != 0 or len(sys.argv) != 3:
        raise SystemExit("Root, read action and server UUID are required")
    action, identifier = sys.argv[1:]
    if str(uuid.UUID(identifier)) != identifier or not os.path.ismount(ROOT):
        raise SystemExit("Invalid server/mount")
    volume = ROOT / identifier
    if volume.is_symlink() or not volume.is_dir():
        raise SystemExit("Invalid server volume")
    data = json.loads(sys.stdin.buffer.read(8192) or b"{}")
    print(json.dumps(read_action(volume, action, data)))
