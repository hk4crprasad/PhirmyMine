#!/usr/bin/env python3
"""Fixed-policy game file/world management. Mutations run only inside artifact jobs."""

import base64
import codecs
import hashlib
import io
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import uuid
import datetime
import zipfile
import importlib.util
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(1, "/opt/phirmy/deploy/scripts")
from file_io import read_bytes, regular
import live_files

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
EXECUTABLE = re.compile(
    r"\.(?:jar(?:\.disabled)?|class|exe|dll|dylib|so(?:\.\d+)*|sh|bat|cmd|ps1)$", re.I
)
TEXT_CONTROL = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")
WORLD_NAMES = {"world", "world_nether", "world_the_end", "worlds"}
MANAGED_FOLDERS = WORLD_NAMES | {
    "plugins",
    "mods",
    "datapacks",
    "behavior_packs",
    "resource_packs",
}
RUNTIME_ROOTS = {
    "cache",
    "libraries",
    "versions",
    "logs",
    "crash-reports",
    "server.jar",
    "bedrock_server",
}
KEY_SUFFIXES = {".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"}
MANAGED_ROOT_FILES = PLAYER_FILES | {
    "server.properties",
    "eula.txt",
    "user_jvm_args.txt",
    "unix_args.txt",
    "win_args.txt",
    "fabric-server-launcher.properties",
    "run.sh",
    "run.bat",
}
TEXT_LIMIT = 256 * 1024
ASSET_LIMIT = 384 * 1024
ASSET_SIGNATURES = {
    ".png": b"\x89PNG\r\n\x1a\n",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff",
    ".gif": (b"GIF87a", b"GIF89a"),
    ".webp": b"RIFF",
    ".ogg": b"OggS",
}


def world_module():
    local = Path(__file__).with_name("worlds.py")
    path = local if local.is_file() else Path("/opt/phirmy/deploy/scripts/worlds.py")
    spec = importlib.util.spec_from_file_location("phirmy_worlds", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def world_context():
    return SimpleNamespace(**globals())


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
    if p.is_absolute() or any(not v or v.startswith(".") for v in value.split("/")):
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
    return writable_path(value) and not EXECUTABLE.search(value)


def removable_file(value):
    return writable_path(value) and ("/" in value or not EXECUTABLE.search(value))


def writable_path(value):
    parts = PurePosixPath(relative(value)).parts
    return (
        parts[0].lower() not in RUNTIME_ROOTS | MANAGED_ROOT_FILES
        and not any(
            PurePosixPath(part).suffix.lower() in KEY_SUFFIXES for part in parts
        )
        and not bridge_path(parts)
    )


def text_path(value):
    relative(value)
    if not editable_text(value):
        raise ValueError("Use the dedicated controls for this file")
    return value


def uploadable_asset(value):
    parts = PurePosixPath(value).parts
    if not writable_path(value):
        return False
    suffix = PurePosixPath(value).suffix.lower()
    if suffix == ".zip":
        return parts[:-1] in (("datapacks",), ("world", "datapacks"))
    return suffix in ASSET_SIGNATURES


def validate_datapack(content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        entries = archive.infolist()
        if len(entries) > 512 or sum(item.file_size for item in entries) > 16 * 1024**2:
            raise ValueError("Data pack exceeds the expanded size or entry limit")
        names = set()
        for item in entries:
            name = relative(item.orig_filename.removesuffix("/"))
            if (
                name.casefold() in names
                or item.flag_bits & 1
                or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or stat.S_IFMT(item.external_attr >> 16)
                not in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                or (
                    not item.is_dir()
                    and name not in {"pack.mcmeta", "pack.png"}
                    and (
                        not name.startswith("data/")
                        or PurePosixPath(name).suffix
                        not in {".json", ".mcfunction", ".nbt"}
                    )
                )
            ):
                raise ValueError("Data pack contains an unsupported entry")
            names.add(name.casefold())
        manifest = archive.getinfo("pack.mcmeta")
        if manifest.file_size > TEXT_LIMIT:
            raise ValueError("Data pack metadata is too large")
        metadata = json.loads(archive.read(manifest))
        if not isinstance(metadata, dict) or not isinstance(metadata.get("pack"), dict):
            raise ValueError("Data pack metadata is invalid")


def asset_bytes(data):
    path = relative(data["path"])
    encoded = data["base64"]
    if not uploadable_asset(path):
        raise ValueError("This file type or upload location is unavailable")
    if not isinstance(encoded, str) or len(encoded) > ((ASSET_LIMIT + 2) // 3) * 4:
        raise ValueError("Invalid asset data")
    content = base64.b64decode(encoded, validate=True)
    if (
        not content
        or len(content) > ASSET_LIMIT
        or base64.b64encode(content).decode() != encoded
    ):
        raise ValueError("Invalid asset data")
    suffix = PurePosixPath(path).suffix.lower()
    if suffix == ".zip":
        try:
            validate_datapack(content)
        except (KeyError, RuntimeError, zipfile.BadZipFile) as error:
            raise ValueError("Invalid data pack ZIP") from error
    elif not content.startswith(ASSET_SIGNATURES[suffix]) or (
        suffix == ".webp" and content[8:12] != b"WEBP"
    ):
        raise ValueError("File data does not match the selected asset type")
    return content


def folder_path(value, create=False):
    if not writable_path(value) or (not create and value.lower() in MANAGED_FOLDERS):
        raise ValueError("This folder is managed by the platform")
    return value


def bounded_text(path):
    b = read_bytes(path, TEXT_LIMIT)
    if len(b) > TEXT_LIMIT or TEXT_CONTROL.search(b):
        raise ValueError("File is binary or exceeds 256 KiB")
    return b.decode("utf8")


def looks_like_text(path):
    try:
        with regular(path) as source:
            sample = source.read(1024)
        if TEXT_CONTROL.search(sample):
            return False
        codecs.getincrementaldecoder("utf8")().decode(sample)
        return True
    except (OSError, ValueError):
        return False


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
    return value in PLAYER_FILES | {"server.properties"} or writable_path(value)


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
    name = world_module().property_world_name(volume, world_context())
    return [
        inside(volume, v)
        for v in (name, name + "_nether", name + "_the_end")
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
            is_file = item.is_file()
            is_directory = item.is_dir()
            if not is_file and not is_directory:
                continue
            if len(result) >= 500:
                break
            size = item.stat().st_size if is_file else None
            result.append(
                {
                    "path": value,
                    "name": item.name,
                    "directory": is_directory,
                    "removable": (
                        value.lower() not in MANAGED_FOLDERS and writable_path(value)
                        if is_directory
                        else bool(removable_file(value))
                    ),
                    "size": size,
                    "editable": is_file
                    and size <= TEXT_LIMIT
                    and editable_text(value)
                    and looks_like_text(item),
                    "asset": is_file and uploadable_asset(value),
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
            "forceUpgrade": (volume / ".phirmy/force-upgrade").is_file(),
            "worlds": world_module().listing(volume, world_context()),
        }
    if action == "world":
        return world_module().describe(volume, path, world_context())
    raise ValueError("Unsupported read action")


def validate(plan):
    action = plan.get("action")
    data = plan.get("data", {})
    if action == "file.write":
        text_path(data["path"])
        if (
            not isinstance(data["content"], str)
            or len(data["content"].encode()) > TEXT_LIMIT
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", data["content"])
        ):
            raise ValueError("Invalid configuration content")
        expected = data.get("expected")
        if expected is not None and (
            not isinstance(expected, str) or not re.fullmatch("[0-9a-f]{64}", expected)
        ):
            raise ValueError("Invalid file revision")
    elif action == "file.upload":
        asset_bytes(data)
    elif action == "file.delete":
        if not removable_file(data["path"]):
            raise ValueError("This file is managed by the platform")
    elif action == "file.rename":
        text_path(data["path"])
        text_path(data["destination"])
    elif action in ("folder.create", "folder.delete"):
        folder_path(data["path"], create=action == "folder.create")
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
    elif (
        isinstance(action, str)
        and action.startswith("world.")
        and action != "world.generate"
    ):
        world_module().validate(plan, world_context())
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


def atomic_file(path, content, create=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.parent / (".phirmy-file-" + uuid.uuid4().hex)
    try:
        with temporary.open("xb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        if create:
            os.link(temporary, path)
        else:
            os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def atomic_text(path, text):
    atomic_file(path, text.encode("utf8"))


def apply(volume, plan, workspace=None):
    validate(plan)
    action = plan["action"]
    data = plan["data"]
    if action.startswith("world.") and action != "world.generate":
        return world_module().apply(volume, plan, workspace, world_context())
    if action == "file.write":
        target = inside(volume, data["path"])
        current = bounded_text(target) if target.exists() else None
        if "expected" in data:
            actual = (
                hashlib.sha256(current.encode()).hexdigest()
                if current is not None
                else None
            )
            if actual != data["expected"]:
                raise ValueError("File changed since opening. Reopen it before saving.")
        try:
            atomic_file(
                target,
                data["content"].encode("utf8"),
                create="expected" in data and data["expected"] is None,
            )
        except FileExistsError as error:
            raise ValueError("File already exists") from error
    elif action == "file.upload":
        target = inside(volume, data["path"])
        if not target.parent.is_dir():
            raise ValueError("Upload folder is unavailable")
        try:
            atomic_file(target, asset_bytes(data), create=True)
        except FileExistsError as error:
            raise ValueError("File already exists") from error
    elif action == "file.delete":
        target = inside(volume, data["path"])
        if not target.is_file():
            raise ValueError("File is unavailable")
        target.unlink()
    elif action == "file.rename":
        source = inside(volume, data["path"])
        bounded_text(source)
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
        native = runtime(volume).get("edition") == "bedrock"
        if native and data.get("type", "normal") != "normal":
            raise ValueError("This Bedrock generation type is unavailable")
        properties = inside(volume, "server.properties")
        lines = bounded_text(properties).splitlines()
        worlds = world_roots(volume)
        if native:
            active = world_module().property_world_name(volume, world_context())
            worlds = [world for world in worlds if world.name == active]
        values = {
            "level-seed": data.get("seed", ""),
        }
        settings_patch = {}
        if not native:
            settings_patch = {
                "hardcore": data.get("hardcore", False),
                "generate-structures": data.get("structures", True),
            }
            values.update(
                {
                    "level-type": "minecraft:" + data.get("type", "normal"),
                    "generator-settings": json.dumps(
                        data.get("generator", {}), separators=(",", ":")
                    ),
                    **{
                        key: str(value).lower() for key, value in settings_patch.items()
                    },
                }
            )
        for key, value in values.items():
            lines = [x for x in lines if not x.startswith(key + "=")]
            if not native:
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
        staging = volume / (".phirmy-world-generate-" + uuid.uuid4().hex)
        staging.mkdir()
        moved = []
        try:
            for world in worlds:
                saved = staging / world.name
                world.rename(saved)
                moved.append((saved, world))
            atomic_text(properties, "\n".join(lines) + "\n")
        except BaseException:
            for saved, world in reversed(moved):
                saved.rename(world)
            raise
        finally:
            shutil.rmtree(staging, ignore_errors=True)
        return {
            "message": "World generation prepared for the next start",
            "settingsPatch": settings_patch,
        }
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
    if action in ("live-tree", "live-document", "live-write", "live-upload"):
        print(json.dumps(live_files.run(volume, action, sys.stdin.buffer)))
    elif action.startswith("world-upload:"):
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
        print(
            json.dumps(
                world_module().stage_upload(
                    volume, action.split(":", 1)[1], sys.stdin.buffer
                )
            )
        )
    elif action.startswith("world-download:"):
        operation = action.split(":", 1)[1]
        if str(uuid.UUID(operation)) != operation:
            raise SystemExit("Invalid export identifier")
        folder = world_module().JOBS / operation
        if (folder / "server").read_text() != identifier or json.loads(
            (folder / "status.json").read_text()
        ).get("state") != "done":
            raise SystemExit("World export is unavailable")
        target = folder / "world.zip"
        if target.is_symlink() or not target.is_file():
            raise SystemExit("World export expired")
        with target.open("rb") as source:
            shutil.copyfileobj(source, sys.stdout.buffer, 1024 * 1024)
    else:
        data = json.loads(sys.stdin.buffer.read(8192) or b"{}")
        print(json.dumps(read_action(volume, action, data)))
