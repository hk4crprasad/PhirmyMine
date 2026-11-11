#!/usr/bin/env python3
"""World metadata and archive operations, called through the management boundary."""

import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import struct
import time
import uuid
import zipfile
import zlib

from file_io import read_bytes

UPLOADS = Path("/var/lib/phirmy/world-uploads")
JOBS = Path("/var/lib/phirmy/artifact-jobs")
UPLOAD_LIMIT = 64 * 1024 * 1024
EXPANDED_LIMIT = 1024 * 1024 * 1024
NBT_LIMIT = 16 * 1024 * 1024
NUMBER_FORMATS = {1: "b", 2: "h", 3: "i", 4: "q", 5: "f", 6: "d"}
WORLD_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_ -]{0,63}")
DIMENSION_ID = re.compile(
    r"[a-z0-9_-][a-z0-9_.-]*:(?:[a-z0-9_-][a-z0-9_.-]*/)*[a-z0-9_-][a-z0-9_.-]*"
)
LEGACY_DIMENSIONS = {"minecraft:the_nether": "DIM-1", "minecraft:the_end": "DIM1"}
TERRAIN_DATA = ("region", "entities", "poi")
DIMENSION_DATA = {*TERRAIN_DATA, "data", "paper-world.yml"}
REGION_FILE = re.compile(r"r\.-?\d+\.-?\d+\.mc[ar]")

IDENTIFIER = re.compile(r"[a-z0-9_.-]+(?::[a-z0-9_./-]+)?")


class WorldArchiveError(ValueError):
    @property
    def public_message(self):
        return str(self).rstrip(".") + "."


class NBT:
    """Preserve tag types and opaque arrays while editing bounded Java level data."""

    def __init__(self, raw):
        if len(raw) > NBT_LIMIT:
            raise ValueError("World metadata exceeds 16 MiB")
        self.source = io.BytesIO(raw)
        self.tags = 0

    def take(self, size):
        if size < 0 or size > NBT_LIMIT:
            raise ValueError("Invalid NBT length")
        value = self.source.read(size)
        if len(value) != size:
            raise ValueError("Truncated world metadata")
        return value

    def number(self, fmt):
        return struct.unpack(">" + fmt, self.take(struct.calcsize(fmt)))[0]

    def string(self):
        return (
            self.take(self.number("H"))
            .replace(b"\xc0\x80", b"\0")
            .decode("utf8", errors="surrogatepass")
        )

    def payload(self, kind, depth=0):
        self.tags += 1
        if depth > 64 or self.tags > 200000:
            raise ValueError("World metadata is too complex")
        if kind in NUMBER_FORMATS:
            return self.number(NUMBER_FORMATS[kind])
        if kind == 8:
            return self.string()
        if kind in (7, 11, 12):
            count = self.number("i")
            return self.take(count * {7: 1, 11: 4, 12: 8}[kind])
        if kind == 9:
            child, count = self.number("B"), self.number("i")
            if count < 0 or count > 200000 or (child == 0 and count):
                raise ValueError("Invalid world metadata list")
            return (child, [self.payload(child, depth + 1) for _ in range(count)])
        if kind == 10:
            result = {}
            while child := self.number("B"):
                name = self.string()
                if name in result:
                    raise ValueError("Duplicate world metadata key")
                result[name] = (child, self.payload(child, depth + 1))
            return result
        raise ValueError("Unknown world metadata tag")

    def parse(self):
        kind, name = self.number("B"), self.string()
        result = self.payload(kind)
        if self.source.read(1):
            raise ValueError("Trailing world metadata")
        return kind, name, result


def encoded_string(value):
    raw = value.encode("utf8", errors="surrogatepass").replace(b"\0", b"\xc0\x80")
    return struct.pack(">H", len(raw)) + raw


def encoded_payload(kind, value):
    if kind in NUMBER_FORMATS:
        return struct.pack(">" + NUMBER_FORMATS[kind], value)
    if kind == 8:
        return encoded_string(value)
    if kind in (7, 11, 12):
        return struct.pack(">i", len(value) // {7: 1, 11: 4, 12: 8}[kind]) + value
    if kind == 9:
        child, items = value
        return struct.pack(">Bi", child, len(items)) + b"".join(
            encoded_payload(child, item) for item in items
        )
    if kind == 10:
        return (
            b"".join(
                bytes([child]) + encoded_string(name) + encoded_payload(child, item)
                for name, (child, item) in value.items()
            )
            + b"\0"
        )
    raise ValueError("Unknown world metadata tag")


def encoded_nbt(document):
    kind, name, value = document
    return bytes([kind]) + encoded_string(name) + encoded_payload(kind, value)


def expanded(raw, compression):
    decoder = zlib.decompressobj(compression)
    value = decoder.decompress(raw, NBT_LIMIT + 1)
    if len(value) > NBT_LIMIT or not decoder.eof or decoder.unused_data:
        raise ValueError("Invalid or oversized compressed world metadata")
    return value


def load_level(target):
    try:
        raw = read_bytes(target, NBT_LIMIT)
    except (OSError, ValueError) as error:
        raise ValueError("World metadata is unavailable or too large") from error
    document = NBT(expanded(raw, 31)).parse()
    if document[0] != 10:
        raise ValueError("Invalid Java world metadata")
    data = document[2].get("Data", document[2].get("data", (10, document[2])))
    if data[0] != 10:
        raise ValueError("Invalid Java world data")
    return raw, document, data[1]


def scalar(data, key, fallback=None):
    return data.get(key, (0, fallback))[1]


def compound(data, *names):
    for name in names:
        if data.get(name, (0,))[0] == 10:
            return data[name][1]
    return {}


def strings(data, key):
    tag = data.get(key)
    return list(tag[1][1]) if tag and tag[0] == 9 and tag[1][0] == 8 else []


def available_world_name(name, m):
    return name.lower() not in (
        m.RUNTIME_ROOTS
        | m.MANAGED_ROOT_FILES
        | {
            "mods",
            "plugins",
            "config",
            "defaultconfigs",
            "datapacks",
            "behavior_packs",
            "resource_packs",
            "worlds",
        }
    )


def valid_world_name(name, m):
    return WORLD_NAME.fullmatch(name) and available_world_name(name, m)


def split_dimension(root, primary):
    for identity, folder in LEGACY_DIMENSIONS.items():
        suffix = "_nether" if folder == "DIM-1" else "_the_end"
        if root.name == primary + suffix and (root / folder).is_dir():
            return identity
    return None


def listed_roots(volume, m):
    roots = m.world_roots(volume)
    if m.runtime(volume).get("edition") == "bedrock":
        return roots
    roots = [root for root in roots if available_world_name(root.name, m)]
    for folder in volume.iterdir():
        if len(roots) >= 64:
            break
        if (
            folder in roots
            or not available_world_name(folder.name, m)
            or folder.is_symlink()
        ):
            continue
        try:
            m.relative(folder.name)
        except ValueError:
            continue
        level = folder / "level.dat"
        if folder.is_dir() and not level.is_symlink() and level.is_file():
            roots.append(folder)
    return roots


def dimension_identity(parts):
    for identity, name in LEGACY_DIMENSIONS.items():
        if parts and parts[-1] == name:
            return identity
    if "dimensions" in parts:
        location = parts[parts.index("dimensions") + 1 :]
        if len(location) >= 2:
            namespace, *key = location
            identity = namespace + ":" + "/".join(key)
            if DIMENSION_ID.fullmatch(identity):
                return identity
    return None


def dimensions(root, m):
    result = []
    base = m.inside(root, "dimensions")
    for current, folders, files in os.walk(base, followlinks=False):
        path = Path(current)
        folders[:] = [
            name
            for name in folders
            if not name.startswith(".") and not (path / name).is_symlink()
        ]
        if dimension_identity(path.relative_to(root).parts) and (
            set(folders) & DIMENSION_DATA or "paper-world.yml" in files
        ):
            result.append(path)
            folders[:] = [name for name in folders if name not in DIMENSION_DATA]
            if len(result) >= 64:
                return result
    for name in LEGACY_DIMENSIONS.values():
        folder = m.inside(root, name)
        if folder.is_dir():
            result.append(folder)
    return result


def listing(volume, m):
    result = []
    native = m.runtime(volume).get("edition") == "bedrock"
    primary = property_world_name(volume, m)
    for root in listed_roots(volume, m):
        result.append(
            {
                "path": str(root.relative_to(volume)),
                "name": root.name,
                "edition": "bedrock" if native else "java",
                "dimension": False,
                "importDimension": not native
                and split_dimension(root, primary) is not None,
            }
        )
        if not native:
            for folder in dimensions(root, m):
                identity = dimension_identity(folder.relative_to(root).parts)
                result.append(
                    {
                        "path": str(folder.relative_to(volume)),
                        "name": {
                            "minecraft:overworld": "Overworld",
                            "minecraft:the_nether": "Nether",
                            "minecraft:the_end": "The End",
                        }.get(identity, identity),
                        "edition": "java",
                        "dimension": True,
                        "parent": root.name,
                    }
                )
    return result


def world_path(volume, path, m):
    target = m.inside(volume, path)
    if not any(entry["path"] == path for entry in listing(volume, m)):
        raise ValueError("Select an existing world or dimension")
    return target


def metadata(volume, path, m):
    target = world_path(volume, path, m)
    root = next(root for root in listed_roots(volume, m) if target.is_relative_to(root))
    dimension = target
    if target == root and (root / "dimensions/minecraft/overworld").is_dir():
        dimension = m.inside(root, "dimensions/minecraft/overworld")
    files = {"level": (root / "level.dat", *load_level(root / "level.dat"))}
    for key, relative in {
        "rules": "data/minecraft/game_rules.dat",
        "generation": "data/minecraft/world_gen_settings.dat",
        "weather": "data/minecraft/weather.dat",
        "clocks": "data/minecraft/world_clocks.dat",
        "overrides": "data/paper/level_overrides.dat",
    }.items():
        source = m.inside(dimension, relative)
        if source.is_file():
            files[key] = (source, *load_level(source))
    if len(files) == 1:
        revision = hashlib.sha256(files["level"][1]).hexdigest()
    else:
        digest = hashlib.sha256()
        for key, (source, raw, _, _) in files.items():
            digest.update(key.encode() + b"\0" + raw)
        revision = digest.hexdigest()
    return root, dimension, files, revision


def spawn_position(fields):
    spawn = compound(fields, "spawn")
    position = scalar(spawn, "pos")
    if isinstance(position, bytes) and len(position) == 12:
        return dict(zip("xyz", struct.unpack(">iii", position)))
    return {axis.lower(): scalar(fields, "Spawn" + axis, 0) for axis in "XYZ"}


def describe(volume, path, m):
    world_path(volume, path, m)
    if m.runtime(volume).get("edition") == "bedrock":
        return {"path": path, "editable": False, "edition": "bedrock"}
    root, dimension, files, revision = metadata(volume, path, m)
    data = files["level"][3]
    overrides = files.get("overrides", (None, None, None, {}))[3]
    difficulty = compound(overrides, "difficulty_settings") or compound(
        data, "difficulty_settings"
    )
    gen = (
        files["generation"][3]
        if "generation" in files
        else compound(data, "WorldGenSettings")
    )
    packs = compound(data, "DataPacks", "data_packs")
    rules = (
        files["rules"][3]
        if "rules" in files
        else compound(data, "GameRules", "game_rules")
    )
    weather = files["weather"][3] if "weather" in files else data
    clock = {}
    if "clocks" in files:
        clock = compound(files["clocks"][3], "minecraft:overworld")
    return {
        "path": path,
        "editable": True,
        "edition": "java",
        "revision": revision,
        "scope": (
            str(dimension.relative_to(volume))
            if "rules" in files
            else "All dimensions share these saved rules"
        ),
        "hardcore": bool(
            scalar(difficulty, "hardcore", scalar(data, "hardcore", False))
        ),
        "difficulty": (
            ["peaceful", "easy", "normal", "hard"].index(
                scalar(difficulty, "difficulty", "normal")
            )
            if difficulty
            else scalar(data, "Difficulty", 2)
        ),
        "gamemode": scalar(overrides, "game_type", scalar(data, "GameType", 0)),
        "seed": str(scalar(gen, "seed", scalar(data, "RandomSeed", ""))),
        "bonusChest": bool(scalar(gen, "bonus_chest", False)),
        "structures": bool(
            scalar(
                gen,
                "generate_structures",
                scalar(gen, "generate_features", scalar(data, "MapFeatures", True)),
            )
        ),
        "spawn": spawn_position(overrides if "spawn" in overrides else data),
        "dayTime": str(scalar(clock, "total_ticks", scalar(data, "DayTime", 0))),
        "raining": bool(scalar(weather, "raining", False)),
        "thundering": bool(scalar(weather, "thundering", False)),
        "features": strings(data, "enabled_features"),
        "featuresSupported": "enabled_features" in data,
        "enabledPacks": strings(packs, "Enabled"),
        "disabledPacks": strings(packs, "Disabled"),
        "rules": {
            key: {
                "value": (
                    str(bool(value)).lower()
                    if kind == 1
                    else str(value).lower() if kind != 8 else value
                ),
                "boolean": kind == 1 or str(value).lower() in ("true", "false"),
            }
            for key, (kind, value) in rules.items()
            if kind in (1, 2, 3, 4, 8)
        },
    }


def validate(plan, m):
    action, data = plan["action"], plan["data"]
    if action == "world.import":
        if str(uuid.UUID(data["uploadId"])) != data["uploadId"]:
            raise ValueError("Invalid world upload")
        if not re.fullmatch(r"[a-f0-9]{64}", data["sha256"]):
            raise ValueError("Invalid world archive checksum")
        target = data.get("target")
        if target is not None:
            kind = target.get("kind")
            if kind == "existing":
                m.relative(target["path"])
            elif kind == "new":
                if not valid_world_name(target["name"], m):
                    raise ValueError("Choose a different name for the world")
            elif kind == "dimension":
                if not DIMENSION_ID.fullmatch(target["id"]):
                    raise ValueError("Use a dimension ID such as minecraft:the_nether")
            else:
                raise ValueError("Invalid world destination")
        return
    m.relative(data["path"])
    if action in ("world.export", "world.reset", "world.optimize", "world.upgrade"):
        if action == "world.upgrade" and type(data.get("enabled")) is not bool:
            raise ValueError("Invalid upgrade preference")
        return
    if action != "world.options" or not re.fullmatch(r"[a-f0-9]{64}", data["revision"]):
        raise ValueError("Invalid world operation")
    if len(json.dumps(data)) > 32768:
        raise ValueError("World options exceed 32 KiB")
    for key in ("hardcore", "bonusChest", "structures", "raining", "thundering"):
        if key in data and type(data[key]) is not bool:
            raise ValueError("Invalid world toggle")
    for key in ("difficulty", "gamemode"):
        if key in data and (type(data[key]) is not int or not 0 <= data[key] <= 3):
            raise ValueError("Invalid world difficulty or game mode")
    for key in ("seed", "dayTime"):
        if key in data and (
            not isinstance(data[key], str)
            or not re.fullmatch(r"-?\d{1,20}", data[key])
            or not -(2**63) <= int(data[key]) < 2**63
        ):
            raise ValueError("Use a signed 64-bit world number")
    if "spawn" in data:
        if set(data["spawn"]) != {"x", "y", "z"} or any(
            type(value) is not int or abs(value) > 30000000
            for value in data["spawn"].values()
        ):
            raise ValueError("Invalid world spawn")
    for key in ("features", "enabledPacks", "disabledPacks"):
        if key in data and (
            not isinstance(data[key], list)
            or len(data[key]) > 200
            or any(
                not isinstance(value, str)
                or len(value) > 180
                or not re.fullmatch(r"[A-Za-z0-9_./: +()\[\]-]+", value)
                or ".." in value
                for value in data[key]
            )
        ):
            raise ValueError("Invalid feature or data pack list")
    rules = data.get("rules", {})
    if (
        not isinstance(rules, dict)
        or len(rules) > 300
        or any(
            not IDENTIFIER.fullmatch(key)
            and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,100}", key)
            for key in rules
        )
    ):
        raise ValueError("Invalid game rule name")
    if any(
        not isinstance(value, str) or not re.fullmatch(r"true|false|-?\d{1,10}", value)
        for value in rules.values()
    ):
        raise ValueError("Use true, false or a whole number for game rules")


def edit_options(volume, data, m):
    if m.runtime(volume).get("edition") == "bedrock":
        raise ValueError("Use World settings for native Bedrock properties")
    _, _, files, revision = metadata(volume, data["path"], m)
    if revision != data["revision"]:
        raise ValueError(
            "World changed since opening. Refresh its options before saving."
        )
    before = {
        source: hashlib.sha256(encoded_nbt(document)).digest()
        for source, _, document, _ in files.values()
    }
    fields = files["level"][3]
    overrides = files.get("overrides", (None, None, None, {}))[3]
    for destination in [fields, overrides] if overrides else [fields]:
        settings = compound(destination, "difficulty_settings")
        if settings:
            if "difficulty" in data:
                settings["difficulty"] = (
                    8,
                    ["peaceful", "easy", "normal", "hard"][data["difficulty"]],
                )
            if "hardcore" in data:
                settings["hardcore"] = (1, int(data["hardcore"]))
        else:
            for key, name, kind in [
                ("difficulty", "Difficulty", 1),
                ("hardcore", "hardcore", 1),
            ]:
                if key in data:
                    destination[name] = (kind, int(data[key]))
        if "gamemode" in data:
            destination["game_type" if destination is overrides else "GameType"] = (
                3,
                data["gamemode"],
            )
        if "spawn" in data:
            spawn = compound(destination, "spawn")
            if spawn:
                spawn["pos"] = (
                    11,
                    struct.pack(">iii", *(data["spawn"][axis] for axis in "xyz")),
                )
            else:
                for axis, value in data["spawn"].items():
                    destination["Spawn" + axis.upper()] = (3, value)
    gen = (
        files["generation"][3]
        if "generation" in files
        else compound(fields, "WorldGenSettings")
    )
    if "seed" in data:
        if gen:
            gen["seed"] = (4, int(data["seed"]))
        elif "RandomSeed" in fields:
            fields["RandomSeed"] = (4, int(data["seed"]))
        else:
            raise ValueError("This world stores its seed in an unsupported format")
    for key, name in [
        ("bonusChest", "bonus_chest"),
        (
            "structures",
            "generate_structures" if "generation" in files else "generate_features",
        ),
    ]:
        if key in data:
            if gen:
                gen[name] = (1, int(data[key]))
            elif key == "structures":
                fields["MapFeatures"] = (1, int(data[key]))
            elif data[key]:
                raise ValueError("This world has no bonus chest generation setting")
    weather = files["weather"][3] if "weather" in files else fields
    for key in ("raining", "thundering"):
        if key in data:
            weather[key] = (1, int(data[key]))
    if "dayTime" in data:
        if "clocks" in files:
            clock = compound(files["clocks"][3], "minecraft:overworld")
            if not clock:
                raise ValueError("This dimension has no editable overworld clock")
            clock["total_ticks"] = (4, int(data["dayTime"]))
        else:
            fields["DayTime"] = (4, int(data["dayTime"]))
    packs = compound(fields, "DataPacks", "data_packs")
    if "enabledPacks" in data or "disabledPacks" in data:
        if not packs:
            raise ValueError("This world has no data pack metadata")
        enabled = data.get("enabledPacks", strings(packs, "Enabled"))
        disabled = data.get("disabledPacks", strings(packs, "Disabled"))
        if set(enabled) & set(disabled):
            raise ValueError("A data pack cannot be enabled and disabled together")
        packs["Enabled"] = (9, (8, list(dict.fromkeys(enabled))))
        packs["Disabled"] = (9, (8, list(dict.fromkeys(disabled))))
    if "features" in data:
        if "enabled_features" not in fields:
            raise ValueError(
                "Use data packs to manage features in this Minecraft version"
            )
        fields["enabled_features"] = (9, (8, list(dict.fromkeys(data["features"]))))
    rules = (
        files["rules"][3]
        if "rules" in files
        else compound(fields, "GameRules", "game_rules")
    )
    for key, value in data.get("rules", {}).items():
        if key not in rules:
            raise ValueError("Game rule is unavailable in this saved world: " + key)
        kind = rules[key][0]
        boolean = kind == 1 or str(rules[key][1]).lower() in ("true", "false")
        if boolean and value not in ("true", "false"):
            raise ValueError("Use true or false for " + key)
        if not boolean and (
            not re.fullmatch(r"-?\d{1,10}", value) or not -(2**31) <= int(value) < 2**31
        ):
            raise ValueError("Use a signed 32-bit number for " + key)
        rules[key] = (
            kind,
            (
                value
                if kind == 8
                else int(value == "true") if value in ("true", "false") else int(value)
            ),
        )
    settings_patch = {}
    for key in ("difficulty", "gamemode", "hardcore"):
        if key in data:
            settings_patch[key] = (
                data[key]
                if key == "hardcore"
                else (
                    ["peaceful", "easy", "normal", "hard"]
                    if key == "difficulty"
                    else ["survival", "creative", "adventure", "spectator"]
                )[data[key]]
            )
    replacements = []
    for source, raw, document, _ in files.values():
        encoded = encoded_nbt(document)
        if hashlib.sha256(encoded).digest() != before[source]:
            replacements.append((source, raw, gzip.compress(encoded, mtime=0)))
    if settings_patch:
        properties = m.inside(volume, "server.properties")
        original_properties = m.bounded_text(properties)
        lines = original_properties.splitlines()
        for key, value in settings_patch.items():
            lines = [line for line in lines if not line.startswith(key + "=")]
            lines.append(key + "=" + str(value).lower())
        updated_properties = "\n".join(lines) + "\n"
        if updated_properties != original_properties:
            replacements.append(
                (properties, original_properties.encode(), updated_properties.encode())
            )
    # Encode and validate every file first, then roll back completed replacements on a write failure.
    written = []
    try:
        for source, raw, encoded in replacements:
            m.atomic_file(source, encoded)
            written.append((source, raw))
    except BaseException:
        for source, raw in reversed(written):
            m.atomic_file(source, raw)
        raise
    return {"message": "World options saved", "settingsPatch": settings_patch}


def uploaded_archive(volume, upload_id):
    if str(uuid.UUID(upload_id)) != upload_id:
        raise ValueError("Invalid upload identifier")
    return UPLOADS / volume.name / (upload_id + ".zip")


def stage_upload(volume, upload_id, source):
    target = uploaded_archive(volume, upload_id)
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    for old in UPLOADS.glob("*/*.zip"):
        if old.stat().st_mtime < time.time() - 86400:
            old.unlink()
    for old in UPLOADS.glob("*/*.receiving"):
        if old.stat().st_mtime < time.time() - 3600:
            old.unlink()
    if sum(1 for _ in target.parent.glob("*.zip")) >= 2:
        raise ValueError("Use your existing upload or wait for it to expire")
    temporary = target.with_suffix(".receiving")
    digest, size = hashlib.sha256(), 0
    try:
        with temporary.open("xb") as out:
            while chunk := source.read(1024 * 1024):
                size += len(chunk)
                if size > UPLOAD_LIMIT:
                    raise ValueError("World ZIP exceeds 64 MiB")
                digest.update(chunk)
                out.write(chunk)
        # Inspect the central directory under a memory limit in the streaming CLI boundary.
        with zipfile.ZipFile(temporary) as archive:
            if not archive.infolist():
                raise ValueError("World ZIP is empty")
        os.replace(temporary, target)
        return {"bytes": size, "sha256": digest.hexdigest()}
    finally:
        temporary.unlink(missing_ok=True)


def archive_entries(archive):
    entries, total, seen = [], 0, set()
    if len(archive.infolist()) > 30000:
        raise WorldArchiveError("The world ZIP contains too many files")
    for entry in archive.infolist():
        parts = PurePosixPath(entry.filename).parts
        mode = entry.external_attr >> 16
        if (
            not parts
            or entry.filename.startswith("/")
            or "\\" in entry.filename
            or any(part == ".." or any(ord(ch) < 32 for ch in part) for part in parts)
            or stat.S_ISLNK(mode)
            or (stat.S_IFMT(mode) not in (0, stat.S_IFDIR, stat.S_IFREG))
        ):
            raise WorldArchiveError("The world ZIP contains an unsafe path or link")
        name = "/".join(parts)
        if name in seen:
            raise WorldArchiveError("The world ZIP contains duplicate paths")
        seen.add(name)
        total += entry.file_size
        if (
            total > EXPANDED_LIMIT
            or entry.file_size > 128 * 1024 * 1024
            or entry.flag_bits & 1
        ):
            raise WorldArchiveError(
                "The world ZIP exceeds the extraction limits or is encrypted"
            )
        if parts[0] == "__MACOSX" or any(part.startswith(".") for part in parts):
            continue
        entries.append((entry, parts))
    return entries


def property_world_name(volume, m):
    path = m.inside(volume, "server.properties")
    properties = m.bounded_text(path) if path.exists() else ""
    name = next(
        (
            line.split("=", 1)[1].strip()
            for line in properties.splitlines()
            if line.startswith("level-name=")
        ),
        "world",
    )
    m.relative(name)
    if "/" in name:
        raise ValueError("World folder must be a single directory name")
    return name


def extract_world(archive, entries, prefix, destination, m, allowed_roots=None):
    destination.mkdir()
    for entry, parts in entries:
        if parts[: len(prefix)] != prefix or len(parts) <= len(prefix):
            continue
        tail = parts[len(prefix) :]
        if "session.lock" in tail:
            continue
        if allowed_roots is not None and tail[0] not in allowed_roots:
            continue
        if m.EXECUTABLE.search(tail[-1]):
            raise WorldArchiveError("The world ZIP contains executable files")
        target = destination.joinpath(*tail)
        if entry.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, target.open("xb") as out:
                shutil.copyfileobj(src, out, 1024 * 1024)


def validate_save(folder, native):
    if native:
        metadata = read_bytes(folder / "level.dat", NBT_LIMIT)
        if (
            len(metadata) < 9
            or not 0 < int.from_bytes(metadata[:4], "little") < 1000
            or int.from_bytes(metadata[4:8], "little") != len(metadata) - 8
            or metadata[8] != 10
            or not (folder / "db").is_dir()
        ):
            raise WorldArchiveError("Select a native Bedrock world ZIP")
    else:
        try:
            load_level(folder / "level.dat")
        except (ValueError, zlib.error) as error:
            raise WorldArchiveError(
                "The ZIP does not contain readable Java world data"
            ) from error


def dimension_source(entries, levels, identity):
    prefixes = {
        parts[:-2]
        for entry, parts in entries
        if not entry.is_dir()
        and len(parts) >= 2
        and parts[-2] == "region"
        and REGION_FILE.fullmatch(parts[-1])
    }
    matches = []
    overworld = None
    for prefix in prefixes:
        kind = dimension_identity(prefix)
        if not kind and prefix and prefix[-1] in {"overworld", "the_nether", "the_end"}:
            kind = "minecraft:" + prefix[-1]
        if not kind and prefix in levels:
            if prefix and prefix[-1].endswith("_nether"):
                kind = "minecraft:the_nether"
            elif prefix and prefix[-1].endswith("_the_end"):
                kind = "minecraft:the_end"
            else:
                kind = "minecraft:overworld"
        if kind == "minecraft:overworld":
            overworld = prefix
        if kind == identity or (
            not kind
            and len(prefix) <= 1
            and (not levels or identity == "minecraft:overworld")
        ):
            matches.append(prefix)
    if len(matches) == 1:
        return matches[0], False
    if (
        not matches
        and identity not in {"minecraft:overworld", *LEGACY_DIMENSIONS}
        and len(levels) == len(prefixes) == 1
        and overworld
        in (levels[0], levels[0] + ("dimensions", "minecraft", "overworld"))
    ):
        # Import an unambiguous Overworld as terrain for the selected custom dimension.
        return overworld, True
    raise WorldArchiveError(
        f"Choose one {identity} dimension folder or a save containing it"
    )


def primary_dimension(volume, primary, identity, m):
    root = m.inside(volume, primary)
    if not m.inside(root, "level.dat").is_file():
        raise WorldArchiveError("Create or import the primary Java world first")
    runtime = m.runtime(volume)
    version = runtime.get("version", "")
    # The year-based Java releases use named dimension directories, including Paper 26.1+.
    modern = bool(re.match(r"^[2-9][0-9]\.", version)) or (
        not version and (root / "dimensions/minecraft/overworld").is_dir()
    )
    if not modern:
        if identity == "minecraft:overworld":
            return root
        if identity in LEGACY_DIMENSIONS:
            if runtime["software"] in {"paper", "purpur", "crossplay"}:
                suffix = "_nether" if identity == "minecraft:the_nether" else "_the_end"
                root = m.inside(volume, primary + suffix)
            return m.inside(root, LEGACY_DIMENSIONS[identity])
    namespace, key = identity.split(":", 1)
    if set(key.split("/")[1:]) & DIMENSION_DATA:
        raise WorldArchiveError("This dimension ID overlaps reserved terrain folders")
    return m.inside(root, f"dimensions/{namespace}/{key}")


def import_destinations(archive, entries, volume, staging, target, m):
    native = m.runtime(volume).get("edition") == "bedrock"
    primary = property_world_name(volume, m)
    if not native and not available_world_name(primary, m):
        raise WorldArchiveError("Choose a primary world name outside platform folders")
    base = m.inside(volume, "worlds") if native else volume
    levels = [
        parts[:-1]
        for entry, parts in entries
        if not entry.is_dir() and parts[-1] == "level.dat"
    ]
    kind = target["kind"] if target else "primary"
    identity = None
    if kind == "existing":
        path = world_path(volume, target["path"], m)
        if not native and path.parent != volume:
            identity = dimension_identity(path.relative_to(volume).parts[1:])
            if not identity:
                raise WorldArchiveError("Select a recognized Java dimension")
        elif not native:
            identity = split_dimension(path, primary)
            if identity:
                path = m.inside(path, LEGACY_DIMENSIONS[identity])
    elif kind == "dimension":
        if native:
            raise WorldArchiveError(
                "Bedrock dimensions must be imported as a complete save"
            )
        identity = target["id"]
        path = primary_dimension(volume, primary, identity, m)
    else:
        name = target["name"] if kind == "new" else primary
        if kind == "new" and not valid_world_name(name, m):
            raise WorldArchiveError("Choose a different name for the world")
        path = m.inside(base, name)
    if identity:
        prefix, overworld_transfer = dimension_source(entries, levels, identity)
        terrain_only = overworld_transfer or (
            path.parent == volume and identity == "minecraft:overworld"
        )
        content = staging / "dimension"
        extract_world(
            archive,
            entries,
            prefix,
            content,
            m,
            allowed_roots=TERRAIN_DATA if overworld_transfer else DIMENSION_DATA,
        )
        if terrain_only:
            # The destination keeps its own settings and dimension-specific data.
            targets = [(content / name, m.inside(path, name)) for name in TERRAIN_DATA]
            return targets, [item for _, item in targets]
        if (
            path.name in LEGACY_DIMENSIONS.values()
            and path.parent.parent == volume
            and path.parent.name in (primary + "_nether", primary + "_the_end")
            and not path.parent.exists()
        ):
            wrapper = staging / "legacy"
            wrapper.mkdir()
            shutil.copyfile(
                m.inside(volume, primary + "/level.dat"), wrapper / "level.dat"
            )
            content.rename(wrapper / path.name)
            return [(wrapper, path.parent)], []
        if "dimensions" in path.relative_to(volume).parts[1:] and path.is_dir():
            # Namespaced IDs can nest. Replacing a dimension must keep its child worlds.
            terrain = [
                (content / name, m.inside(path, name))
                for name in sorted(DIMENSION_DATA)
            ]
            return terrain, [
                item
                for source, item in terrain
                if source.exists() or item.name != "paper-world.yml"
            ]
        return [(content, path)], [path]

    if len(levels) == 1:
        [prefix] = levels
        if not native and prefix and prefix[-1].endswith(("_nether", "_the_end")):
            if any(
                parts[: len(prefix)] == prefix
                and parts[len(prefix) : len(prefix) + 1] in (("DIM-1",), ("DIM1",))
                for _, parts in entries
            ):
                raise WorldArchiveError(
                    "Select Nether or The End as the import destination"
                )
        roots = {prefix: path}
    elif kind in {"primary", "new"} and not native and levels and all(levels):
        main = next(
            (
                parts
                for parts in levels
                if not parts[-1].endswith(("_nether", "_the_end"))
            ),
            None,
        )
        if not main or any(
            parts[:-1] != main[:-1]
            or parts[-1] not in (main[-1], main[-1] + "_nether", main[-1] + "_the_end")
            for parts in levels
        ):
            raise WorldArchiveError("Unrecognized Java world bundle")
        roots = {
            parts: m.inside(base, path.name + parts[-1][len(main[-1]) :])
            for parts in levels
        }
    else:
        raise WorldArchiveError("Choose a complete world save containing level.dat")
    targets = []
    for prefix, destination in roots.items():
        folder = staging / destination.name
        extract_world(archive, entries, prefix, folder, m)
        validate_save(folder, native)
        targets.append((folder, destination))
    if kind == "primary":
        # Keep the established complete-import behavior for the primary save family.
        replaced = [
            root for root in m.world_roots(volume) if not native or root == path
        ]
    else:
        replaced = [path] if kind == "existing" else []
    return targets, replaced


def import_world(volume, data, m):
    source = uploaded_archive(volume, data["uploadId"])
    if (
        source.is_symlink()
        or not source.is_file()
        or source.stat().st_size > UPLOAD_LIMIT
    ):
        raise WorldArchiveError("World upload expired. Upload the ZIP again.")
    with source.open("rb") as incoming:
        if hashlib.file_digest(incoming, "sha256").hexdigest() != data["sha256"]:
            raise WorldArchiveError("The uploaded ZIP changed. Upload it again.")
    staging = volume / (".phirmy-world-import-" + uuid.uuid4().hex)
    staging.mkdir()
    moved, installed, created = [], [], []
    try:
        with zipfile.ZipFile(source) as archive:
            entries = archive_entries(archive)
            targets, replaced = import_destinations(
                archive, entries, volume, staging, data.get("target"), m
            )
        for _, target in targets:
            if target.exists() and target not in replaced:
                raise WorldArchiveError("The world folder name is already in use")
        previous = staging / ".previous"
        previous.mkdir()
        for index, old in enumerate(replaced):
            if old.exists():
                destination = previous / str(index)
                os.rename(old, destination)
                moved.append((destination, old))
        for folder, target in targets:
            if not folder.exists():
                continue
            parents = []
            parent = target.parent
            while not parent.exists():
                parents.append(parent)
                parent = parent.parent
            for parent in reversed(parents):
                parent.mkdir()
                created.append(parent)
            os.rename(folder, target)
            installed.append(target)
        source.unlink()
        return {"message": "World imported"}
    except BaseException:
        for target in installed:
            if target.is_dir():
                shutil.rmtree(target)
            else:
                target.unlink()
        for saved, old in reversed(moved):
            os.rename(saved, old)
        for parent in reversed(created):
            parent.rmdir()
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def export_world(volume, data, workspace, m):
    target = world_path(volume, data["path"], m)
    if (
        m.runtime(volume).get("edition") != "bedrock"
        and not (target / "level.dat").is_file()
    ):
        # Modern dimensions share their world's level.dat and datapack configuration.
        # Export the containing world so the ZIP can be imported without losing that data.
        target = next(
            root for root in listed_roots(volume, m) if target.is_relative_to(root)
        )
    for old in JOBS.glob("*/world.zip"):
        if old.stat().st_mtime < time.time() - 86400:
            old.unlink()
    # Keep at most three exports per tenant, bounding retained copies independently of world quota.
    previous = []
    for old in JOBS.glob("*/world.zip"):
        if (old.parent / "server").is_file() and (
            old.parent / "server"
        ).read_text() == volume.name:
            previous.append(old)
    for old in sorted(previous, key=lambda value: value.stat().st_mtime, reverse=True)[
        2:
    ]:
        old.unlink()
    count, size = 0, 0
    with zipfile.ZipFile(
        workspace / "world.zip", "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1
    ) as archive:
        for current, folders, files in os.walk(target, followlinks=False):
            folders[:] = [name for name in folders if not name.startswith(".")]
            files = [
                name
                for name in files
                if not name.startswith(".") and name != "session.lock"
            ]
            for name in [*folders, *files]:
                item = Path(current) / name
                m.inside(volume, str(item.relative_to(volume)))
                if item.is_symlink():
                    raise ValueError("World contains a symbolic link")
            for name in files:
                item = Path(current) / name
                if not item.is_file():
                    raise ValueError("World contains a special file")
                count += 1
                size += item.stat().st_size
                if count > 30000 or size > 2 * 1024**3:
                    raise ValueError("World exceeds export limits")
                archive.write(item, str(item.relative_to(target.parent)))
    return {
        "message": "World ZIP is ready",
        "exportBytes": (workspace / "world.zip").stat().st_size,
    }


def region_chunks(path):
    if path.is_symlink() or path.stat().st_size > 256 * 1024 * 1024:
        raise ValueError("Invalid region file")
    with path.open("rb") as source:
        header = source.read(8192)
        if len(header) != 8192:
            raise ValueError("Truncated region header")
        used = {0, 1}
        for index in range(1024):
            location = int.from_bytes(header[index * 4 : index * 4 + 4], "big")
            offset, sectors = location >> 8, location & 255
            if not offset:
                continue
            if (
                offset < 2
                or not sectors
                or (offset + sectors) * 4096 > path.stat().st_size
            ):
                raise ValueError("Invalid region chunk location")
            occupied = set(range(offset, offset + sectors))
            if used & occupied:
                raise ValueError("Overlapping region chunk locations")
            used.update(occupied)
            source.seek(offset * 4096)
            record = source.read(sectors * 4096)
            length = int.from_bytes(record[:4], "big")
            if length < 1 or length + 4 > len(record):
                raise ValueError("Invalid region chunk length")
            yield index, record, header[4096 + index * 4 : 4100 + index * 4]


def trim_region(path, removed, m):
    records = list(region_chunks(path))
    header, chunks, sector = bytearray(8192), [], 2
    for index, raw, stamp in records:
        if index in removed:
            continue
        header[index * 4 : index * 4 + 4] = (
            (sector << 8) | (len(raw) // 4096)
        ).to_bytes(4, "big")
        header[4096 + index * 4 : 4100 + index * 4] = stamp
        chunks.append(raw)
        sector += len(raw) // 4096
    m.atomic_file(path, bytes(header) + b"".join(chunks))


def optimize_world(target, m):
    plan, total = [], 0
    # Preflight every terrain chunk before changing any region. Preserve unknown formats.
    for path in target.rglob("r.*.*.mca"):
        m.inside(target, str(path.relative_to(target)))
        if path.parent.name != "region":
            continue
        removed = set()
        for index, record, _ in region_chunks(path):
            compression = record[4]
            if compression not in (1, 2, 3):
                continue
            length = int.from_bytes(record[:4], "big")
            payload = record[5 : 4 + length]
            raw = (
                payload
                if compression == 3
                else expanded(payload, 31 if compression == 1 else 15)
            )
            document = NBT(raw).parse()
            if document[0] != 10:
                continue
            fields = document[2]
            chunk = compound(fields, "Level") or fields
            inhabited = scalar(chunk, "InhabitedTime", scalar(chunk, "inhabited_time"))
            if inhabited == 0:
                removed.add(index)
        if removed:
            plan.append((path, removed))
            total += len(removed)
    for path, removed in plan:
        trim_region(path, removed, m)
        for sibling in ("entities", "poi"):
            extra = path.parent.parent / sibling / path.name
            m.inside(target, str(extra.relative_to(target)))
            if extra.is_file():
                trim_region(extra, removed, m)
    return {
        "message": "Removed " + str(total) + " unvisited chunks",
        "removedChunks": total,
    }


def apply(volume, plan, workspace, m):
    action, data = plan["action"], plan["data"]
    if action == "world.import":
        return import_world(volume, data, m)
    target = world_path(volume, data["path"], m)
    if action == "world.options":
        return edit_options(volume, data, m)
    if action == "world.export":
        return export_world(volume, data, workspace, m)
    if action == "world.reset":
        shutil.rmtree(target)
        return {"message": "World dimension reset. It regenerates on the next start."}
    if m.runtime(volume).get("edition") == "bedrock":
        raise ValueError("This maintenance action supports Java worlds")
    if action == "world.optimize":
        return optimize_world(target, m)
    if action == "world.upgrade":
        marker = volume / ".phirmy"
        if marker.is_symlink():
            raise ValueError("Invalid runtime folder")
        marker.mkdir(exist_ok=True)
        flag = marker / "force-upgrade"
        if flag.is_symlink():
            raise ValueError("Invalid world maintenance flag")
        if data["enabled"]:
            if m.runtime(volume).get("software") not in (
                "vanilla",
                "paper",
                "purpur",
                "crossplay",
            ):
                raise ValueError(
                    "Force upgrade is available for Vanilla, Paper and Purpur"
                )
            m.atomic_text(flag, "true\n")
        else:
            flag.unlink(missing_ok=True)
        m.atomic_file(
            marker / "launch.sh",
            Path("/opt/phirmy/deploy/runtime/launch.sh").read_bytes(),
        )
        return {"message": "Force upgrade preference saved"}
    raise ValueError("Unsupported world operation")
