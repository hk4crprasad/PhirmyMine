#!/usr/bin/env python3
"""Root boundary for bounded, checkpointed artifact jobs. Never executes downloaded code."""

import datetime
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request
import uuid
import zipfile
import importlib.util


def management_module():
    spec = importlib.util.spec_from_file_location(
        "phirmy_management", "/opt/phirmy/deploy/scripts/management.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


os.umask(0o077)
ROOT = Path("/srv/phirmy-worlds")
JOBS = Path("/var/lib/phirmy/artifact-jobs")
HOSTS = set(
    "cdn.modrinth.com fill-data.papermc.io api.purpurmc.org piston-data.mojang.com launcher.mojang.com meta.fabricmc.net maven.fabricmc.net maven.minecraftforge.net maven.neoforged.net hangar.papermc.io hangarcdn.papermc.io www.minecraft.net".split()
)
SOFTWARE = {
    "crossplay",
    "vanilla",
    "paper",
    "purpur",
    "fabric",
    "forge",
    "neoforge",
    "bedrock",
}


def identifier(value):
    if str(uuid.UUID(value)) != value:
        raise ValueError("Invalid UUID")
    return value


def url(value):
    parsed = urllib.parse.urlparse(value)
    if (
        parsed.scheme != "https"
        or parsed.hostname not in HOSTS
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
    ):
        raise ValueError("Unsupported download URL")
    for record in socket.getaddrinfo(parsed.hostname, 443, type=socket.SOCK_STREAM):
        if not ipaddress.ip_address(record[4][0]).is_global:
            raise ValueError("Non-public download address")
    return value


class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, url(newurl))


def relative(value):
    path = PurePosixPath(value)
    if path.is_absolute() or any(p in ("..", ".") for p in path.parts) or "\\" in value:
        raise ValueError("Invalid file path")
    return path


def artifact_path(value):
    relative(value)
    if value in (
        "server.jar",
        ".phirmy/installer.jar",
        ".phirmy/bedrock.zip",
        ".phirmy/pack.mrpack",
    ):
        return value
    return addon_path(value)


def addon_path(value):
    directory, _, filename = value.partition("/")
    jar = filename.removesuffix(".disabled")
    if (
        directory not in ("mods", "plugins")
        or not jar.endswith(".jar")
        or jar.startswith(".")
        or len(jar.encode("utf8")) > 220
        or any(
            ch in '\\/:*?"<>|\u2028\u2029' or unicodedata.category(ch).startswith("C")
            for ch in jar
        )
        or (
            directory == "plugins"
            and re.match(r"^(geyser|floodgate)(?:[-_.]|$)", jar, re.I)
        )
    ):
        raise ValueError("Unapproved add-on path")
    return value


def check_addon_changes(volume, plan):
    replace = set(plan.get("replace", []))
    removals = set(plan.get("remove", []))
    for item in plan.get("files", []):
        value = item["path"]
        target = inside(volume, value)
        if not target.parent.exists():
            continue
        names = {target.name.lower(), target.name.lower() + ".disabled"}
        for entry in target.parent.iterdir():
            if entry.name.lower() not in names:
                continue
            existing = str(entry.relative_to(volume))
            if (
                existing not in replace | removals
                or entry.is_symlink()
                or not entry.is_file()
            ):
                raise ValueError(
                    "An existing file already uses the add-on filename: " + target.name
                )
    for value in removals:
        target = inside(volume, value)
        if target.exists() and not target.is_file():
            raise ValueError("Add-on path is not a regular file")
    for source, destination in plan.get("rename", []):
        if not inside(volume, source).is_file() or inside(volume, destination).exists():
            raise ValueError("Add-on file is missing or its destination already exists")


def replace_download(source, target):
    with source.open("rb") as incoming, tempfile.NamedTemporaryFile(
        dir=target.parent, prefix=".phirmy-artifact-", delete=False
    ) as temporary:
        try:
            shutil.copyfileobj(incoming, temporary)
            temporary.close()
            os.replace(temporary.name, target)
        finally:
            Path(temporary.name).unlink(missing_ok=True)


def config_path(value):
    relative(value)
    if (
        len(value) > 240
        or not value.startswith(("config/", "defaultconfigs/", "plugins/"))
        or re.match(r"^plugins/(geyser|floodgate)(?:[-_.]|/|$)", value, re.I)
        or value.endswith((".jar", ".disabled"))
        or PurePosixPath(value).suffix.lower()
        not in (
            ".json",
            ".yml",
            ".yaml",
            ".toml",
            ".properties",
            ".txt",
            ".cfg",
            ".conf",
        )
    ):
        raise ValueError("Only server configuration text files are editable")
    return value


def inside(root, value):
    relative(value)
    target = root / value
    for current in [target, *target.parents]:
        if current == root.parent:
            break
        if current.is_symlink():
            raise ValueError("Symbolic links are not accepted")
    if not target.resolve().is_relative_to(root):
        raise ValueError("Path outside server volume")
    return target


def validate(plan):
    if plan.get("task") not in (
        "software",
        "addons",
        "rollback",
        "config",
        "management",
    ):
        raise ValueError("Invalid task")
    if plan["task"] == "management":
        management_module().validate(plan)
    files = plan.get("files", [])
    if not isinstance(files, list) or len(files) > 100:
        raise ValueError("Too many files")
    total = 0
    for file in files:
        (addon_path if plan["task"] == "addons" else artifact_path)(file["path"])
        url(file["url"])
        total += file.get("size", 0)
        algorithm = file.get("algorithm")
        digest = file.get("hash")
        if digest and (
            algorithm not in ("sha1", "sha256", "sha512", "md5")
            or not re.fullmatch(
                "[a-fA-F0-9]{"
                + str({"sha1": 40, "sha256": 64, "sha512": 128, "md5": 32}[algorithm])
                + "}",
                digest,
            )
        ):
            raise ValueError("Invalid digest")
        if not digest and not (
            file["path"] == ".phirmy/bedrock.zip"
            and urllib.parse.urlparse(file["url"]).hostname == "www.minecraft.net"
            or file["path"] == "server.jar"
            and urllib.parse.urlparse(file["url"]).hostname == "meta.fabricmc.net"
        ):
            raise ValueError("Missing upstream digest")
    if total > 512 * 1024 * 1024:
        raise ValueError("Download budget exceeded")
    for path in plan.get("remove", []):
        (addon_path if plan["task"] == "addons" else artifact_path)(path)
    if plan["task"] == "addons":
        if not set(plan.get("replace", [])).issubset(file["path"] for file in files):
            raise ValueError("Unexpected add-on replacement path")
        for source, destination in plan.get("rename", []):
            addon_path(source)
            addon_path(destination)
            if (
                source + ".disabled" != destination
                and destination + ".disabled" != source
            ):
                raise ValueError("Invalid add-on toggle")
    if plan["task"] == "software":
        runtime = plan["runtime"]
        if runtime["software"] not in SOFTWARE or runtime["java"] not in (
            8,
            16,
            17,
            21,
            25,
        ):
            raise ValueError("Unsupported runtime")
        for key in ("version", "build"):
            if (
                not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.+_-]{0,100}", runtime[key])
                or ".." in runtime[key]
            ):
                raise ValueError("Invalid runtime identifier")
        if plan.get("worldPolicy") not in ("fresh", "keep"):
            raise ValueError("Select a world policy")
    if plan["task"] == "config":
        config_path(plan["file"]["path"])
        if (
            not isinstance(plan["file"]["content"], str)
            or len(plan["file"]["content"].encode()) > 256 * 1024
            or "\x00" in plan["file"]["content"]
        ):
            raise ValueError("Configuration content is invalid or too large")
    if plan["task"] == "rollback" and not re.fullmatch(
        "[a-f0-9]{64}", plan.get("snapshot", "")
    ):
        raise ValueError("Invalid recovery snapshot")


def offline(volume):
    result = subprocess.run(["docker", "inspect", volume.name], capture_output=True)
    if result.returncode and not re.fullmatch(
        rb"Error(?: response from daemon)?: No such (?:object|container): "
        + volume.name.encode()
        + rb"\s*",
        result.stderr,
        flags=re.IGNORECASE,
    ):
        raise ValueError("Container state could not be confirmed")
    if result.returncode == 0 and json.loads(result.stdout)[0]["State"]["Running"]:
        raise ValueError("Server is running")


def atomic(path, value):
    temporary = path.with_name(path.name + ".next")
    temporary.write_text(json.dumps(value))
    os.replace(temporary, path)


def backup_env():
    cache = Path("/var/cache/phirmy-restic")
    cache.mkdir(parents=True, exist_ok=True, mode=0o700)
    env = dict(
        os.environ,
        GOMAXPROCS="1",
        GOMEMLIMIT="128MiB",
        RESTIC_CACHE_DIR=str(cache),
    )
    for line in Path("/etc/phirmy/backup.env").read_text().splitlines():
        key, value = line.split("=", 1)
        env[key] = json.loads(value)
    return env


def restic(args, **options):
    result = subprocess.run(
        ["/usr/local/bin/restic", *args],
        env=backup_env(),
        check=False,
        capture_output=True,
        timeout=900,
        **options,
    )
    if result.returncode:
        # Keep provider diagnostics private, without leaking storage credentials to API errors.
        print(
            "Recovery storage operation failed (exit " + str(result.returncode) + ")",
            file=sys.stderr,
        )
        raise ValueError(
            "Recovery storage unavailable; no further file changes were applied"
        )
    return result


def checkpoint(volume, operation):
    result = restic(
        [
            "backup",
            "--json",
            "--tag",
            "phirmy-checkpoint",
            "--tag",
            "server-" + volume.name,
            "--tag",
            "operation-" + operation,
            str(volume),
        ]
    )
    summaries = [json.loads(line) for line in result.stdout.decode().splitlines()]
    snapshot = next(
        v["snapshot_id"] for v in summaries if v.get("message_type") == "summary"
    )
    return snapshot


def clear(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def stage_download(file, target, budget):
    # The official Bedrock CDN stalls requests with a downloader-only user agent.
    agent = (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36"
        if urllib.parse.urlparse(file["url"]).hostname == "www.minecraft.net"
        else "PhirmyHosting/1.0 (support@phirmy.com)"
    )
    request = urllib.request.Request(
        url(file["url"]),
        headers={"User-Agent": agent},
    )
    digest = hashlib.new(file.get("algorithm") or "sha256")
    strong_digest = hashlib.sha256()
    size = 0
    with urllib.request.build_opener(Redirect()).open(
        request, timeout=30
    ) as source, target.open("xb") as out:
        while chunk := source.read(1024 * 1024):
            size += len(chunk)
            budget[0] += len(chunk)
            if size > 256 * 1024 * 1024 or budget[0] > 512 * 1024 * 1024:
                raise ValueError("Download budget exceeded")
            digest.update(chunk)
            strong_digest.update(chunk)
            out.write(chunk)
    if file.get("size") is not None and size != file["size"]:
        raise ValueError("File length mismatch")
    if file.get("hash") and digest.hexdigest().lower() != file["hash"].lower():
        raise ValueError("Download checksum mismatch")
    return digest.hexdigest(), strong_digest.hexdigest()


def chown_tree(volume):
    account = pwd.getpwnam("pterodactyl")
    for current, dirs, files in os.walk(volume, followlinks=False):
        for name in [*dirs, *files]:
            path = Path(current) / name
            if path.is_symlink():
                raise ValueError("Unexpected volume symlink")
            os.chown(path, account.pw_uid, account.pw_gid)
    os.chown(volume, account.pw_uid, account.pw_gid)


def run(volume, operation, directory):
    unit = "phirmy-artifact-" + operation + ".service"
    main = (
        subprocess.check_output(
            ["systemctl", "show", unit, "--property=MainPID", "--value"]
        )
        .decode()
        .strip()
    )
    if main != str(os.getpid()):
        raise ValueError("Jobs must run under the managed systemd unit")
    plan = json.loads((directory / "plan.json").read_text())
    validate(plan)
    state = {"state": "running", "phase": "Checking stopped server", "snapshot": None}

    def phase(message):
        state["phase"] = message
        atomic(directory / "status.json", state)

    staging = directory / "staging"
    staging.mkdir(exist_ok=True)
    try:
        offline(volume)
        if plan["task"] == "addons":
            check_addon_changes(volume, plan)
        if shutil.disk_usage("/").free < 4 * 1024**3:
            raise ValueError("Insufficient host disk headroom")
        phase("Saving encrypted recovery checkpoint")
        state["snapshot"] = checkpoint(volume, operation)
        phase("Downloading and verifying files")
        downloaded = []
        budget = [0]
        for index, file in enumerate(plan.get("files", [])):
            target = staging / str(index)
            digest = stage_download(file, target, budget)
            downloaded.append((file, target, digest))
            phase("Verified file " + str(index + 1) + " of " + str(len(plan["files"])))
        state["verifiedFiles"] = [
            {
                **file,
                "sha256": digest[1],
                **(
                    {"hash": digest[0], "algorithm": "sha256"}
                    if not file.get("hash")
                    else {}
                ),
            }
            for file, _, digest in downloaded
        ]
        offline(volume)
        phase("Applying files to stopped server")
        if plan["task"] == "management":
            state.update(management_module().apply(volume, plan, directory))
        elif plan["task"] == "rollback":
            snapshots = json.loads(
                restic(["snapshots", "--json", "--tag", "server-" + volume.name]).stdout
            )
            if not any(v["id"] == plan["snapshot"] for v in snapshots):
                raise ValueError("Snapshot does not belong to server")
            restore = staging / "restore"
            restic(
                [
                    "restore",
                    plan["snapshot"],
                    "--target",
                    str(restore),
                    "--include",
                    str(volume),
                ]
            )
            recovered = restore / str(volume).lstrip("/")
            if not recovered.is_dir():
                raise ValueError("Snapshot has no server volume")
            for item in volume.iterdir():
                clear(item)
            shutil.copytree(recovered, volume, dirs_exist_ok=True, symlinks=True)
        elif plan["task"] == "software":
            runtime = plan["runtime"]
            runtime["files"] = [
                next(
                    (v for v in state["verifiedFiles"] if v["path"] == file["path"]),
                    file,
                )
                for file in runtime.get("files", [])
            ]
            state["runtime"] = runtime
            # Software/loader changes quarantine executables; the checkpoint is the recovery copy.
            for name in (
                "server.jar",
                "libraries",
                "versions",
                ".fabric",
                ".cache",
                ".phirmy",
                "mods",
                "plugins",
                "config",
                "defaultconfigs",
                "kubejs",
                "scripts",
                "user_jvm_args.txt",
                "run.sh",
                "run.bat",
                "bedrock_server",
                "bedrock_server_symbols.debug",
                "libCrypto.so",
                "behavior_packs",
                "resource_packs",
                "definitions",
                "valid_known_packs.json",
                "allowlist.json",
                "permissions.json",
            ):
                clear(inside(volume, name))
            if plan["worldPolicy"] == "fresh":
                for name in ("world", "world_nether", "world_the_end", "worlds"):
                    clear(inside(volume, name))
            managed = volume / ".phirmy"
            managed.mkdir()
            (managed / "launch.sh").write_bytes(
                Path("/opt/phirmy/deploy/runtime/launch.sh").read_bytes()
            )
            (managed / "runtime.json").write_text(json.dumps(runtime))
            if runtime["software"] in ("forge", "neoforge"):
                if runtime["software"] == "forge" and runtime["version"].startswith(
                    (
                        "1.7.",
                        "1.8.",
                        "1.9.",
                        "1.10.",
                        "1.11.",
                        "1.12.",
                        "1.13.",
                        "1.14.",
                        "1.15.",
                        "1.16.",
                    )
                ):
                    (managed / "legacy-forge").write_text(
                        "forge-" + runtime["build"] + ".jar\n"
                    )
                else:
                    (managed / "args-path").write_text(
                        "libraries/net/"
                        + (
                            "minecraftforge/forge"
                            if runtime["software"] == "forge"
                            else "neoforged/neoforge"
                        )
                        + "/"
                        + runtime["build"]
                        + "/unix_args.txt\n"
                    )
            if runtime["software"] == "bedrock":
                (managed / "bedrock").touch()
        for file, source, digest in downloaded:
            if file["path"] == ".phirmy/pack.mrpack":
                with zipfile.ZipFile(source) as archive:
                    expanded = 0
                    if len(archive.infolist()) > 10000:
                        raise ValueError("Too many pack overrides")
                    for entry in archive.infolist():
                        relative(entry.filename)
                        prefix = next(
                            (
                                prefix
                                for prefix in ("overrides/", "server-overrides/")
                                if entry.filename.startswith(prefix)
                            ),
                            None,
                        )
                        if not prefix or entry.is_dir():
                            continue
                        relative_path = entry.filename[len(prefix) :]
                        if not relative_path:
                            continue
                        if not relative_path.startswith(
                            (
                                "config/",
                                "defaultconfigs/",
                                "kubejs/",
                                "scripts/",
                                "mods/",
                                "plugins/",
                            )
                        ):
                            raise ValueError(
                                "Pack override needs manual review: "
                                + relative_path[:80]
                            )
                        expanded += entry.file_size
                        if (
                            expanded > 128 * 1024 * 1024
                            or entry.file_size > 32 * 1024 * 1024
                            or entry.external_attr >> 16 & 0o170000 == 0o120000
                        ):
                            raise ValueError("Unsafe pack override")
                        target = inside(volume, relative_path)
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with archive.open(entry) as src, target.open("wb") as out:
                            shutil.copyfileobj(src, out)
            elif file["path"] == ".phirmy/bedrock.zip":
                with zipfile.ZipFile(source) as archive:
                    expanded = 0
                    for entry in archive.infolist():
                        relative(entry.filename)
                        expanded += entry.file_size
                        if (
                            expanded > 768 * 1024 * 1024
                            or entry.external_attr >> 16 & 0o170000 == 0o120000
                        ):
                            raise ValueError("Unsafe Bedrock archive")
                        # BDS ships default configuration; existing owner settings are preserved.
                        target = inside(volume, entry.filename)
                        if entry.is_dir():
                            target.mkdir(parents=True, exist_ok=True)
                            continue
                        if target.exists() and entry.filename in (
                            "server.properties",
                            "allowlist.json",
                            "permissions.json",
                        ):
                            continue
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with archive.open(entry) as src, target.open("wb") as out:
                            shutil.copyfileobj(src, out)
                    (volume / "bedrock_server").chmod(0o755)
            else:
                target = inside(volume, file["path"])
                target.parent.mkdir(parents=True, exist_ok=True)
                replace_download(source, target)
        for name in plan.get("remove", []):
            target = inside(volume, name)
            if plan["task"] == "addons":
                target.unlink(missing_ok=True)
            else:
                clear(target)
        for source, destination in plan.get("rename", []):
            artifact_path(source)
            artifact_path(destination)
            os.replace(inside(volume, source), inside(volume, destination))
        if plan["task"] == "config":
            target = inside(volume, config_path(plan["file"]["path"]))
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_name(target.name + ".phirmy-next")
            temporary.write_text(plan["file"]["content"])
            os.replace(temporary, target)
        restic(
            [
                "forget",
                "--tag",
                "server-" + volume.name,
                "--group-by",
                "host,paths",
                "--keep-last",
                "10",
            ]
        )
        state["retainedSnapshots"] = [
            v["id"]
            for v in json.loads(
                restic(["snapshots", "--json", "--tag", "server-" + volume.name]).stdout
            )
        ]
        chown_tree(volume)
        state.update(state="done", phase="Files installed; server remains stopped")
        atomic(directory / "status.json", state)
    except Exception as error:
        state.update(
            state="failed", phase="Change needs review", error=str(error)[:200]
        )
        public_error = getattr(error, "public_message", None)
        if public_error:
            state["publicError"] = public_error[:140]
        atomic(directory / "status.json", state)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


if __name__ == "__main__":
    if os.geteuid() != 0 or len(sys.argv) != 4:
        raise SystemExit("Root and action, server UUID, operation UUID required")
    action, server, operation = sys.argv[1:]
    identifier(server)
    identifier(operation)
    if not os.path.ismount(ROOT):
        raise SystemExit("World filesystem is not mounted")
    volume = ROOT / server
    if volume.is_symlink() or not volume.is_dir():
        raise SystemExit("Invalid server volume")
    JOBS.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory = JOBS / operation
    if action in ("list", "read"):
        if action == "list":
            result = []
            for folder in ("config", "defaultconfigs", "plugins"):
                base = volume / folder
                if not base.is_dir() or base.is_symlink():
                    continue
                for target in base.rglob("*"):
                    if len(result) >= 200:
                        break
                    try:
                        relative_path = str(target.relative_to(volume))
                        config_path(relative_path)
                        inside(volume, relative_path)
                        if target.is_file() and target.stat().st_size <= 256 * 1024:
                            result.append(
                                {"path": relative_path, "size": target.stat().st_size}
                            )
                    except ValueError:
                        continue
            print(json.dumps({"files": result}))
        else:
            request = json.loads(sys.stdin.buffer.read(4096))
            target = inside(volume, config_path(request["path"]))
            content = management_module().bounded_text(target)
            print(json.dumps({"path": request["path"], "content": content}))
    elif action == "submit":
        data = sys.stdin.buffer.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise SystemExit("Plan too large")
        plan = json.loads(data)
        validate(plan)
        with open("/run/phirmy-artifact-submit.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if directory.exists():
                if (directory / "server").read_text() != server or json.loads(
                    (directory / "plan.json").read_text()
                ) != plan:
                    raise SystemExit("Operation does not match existing plan")
            else:
                active = (
                    subprocess.check_output(
                        [
                            "systemctl",
                            "list-units",
                            "--no-legend",
                            "--state=running,activating",
                            "phirmy-artifact-*.service",
                        ]
                    )
                    .decode()
                    .strip()
                )
                if active:
                    raise SystemExit("Another artifact job is running")
                offline(volume)
                directory.mkdir(mode=0o700)
                (directory / "server").write_text(server)
                atomic(directory / "plan.json", plan)
                atomic(
                    directory / "status.json",
                    {
                        "state": "pending",
                        "phase": "Starting protected install job",
                        "snapshot": None,
                    },
                )
                subprocess.run(
                    [
                        "systemd-run",
                        "--quiet",
                        "--collect",
                        "--unit=phirmy-artifact-" + operation,
                        "--service-type=exec",
                        "--property=MemoryMax=1024M",
                        "--property=CPUQuota=50%",
                        "--property=Nice=10",
                        "--property=RuntimeMaxSec=20min",
                        "--property=UMask=0077",
                        "/usr/local/sbin/phirmy-artifacts",
                        "run",
                        server,
                        operation,
                    ],
                    check=True,
                )
        print(json.dumps({"accepted": True}))
    elif action == "status":
        if not directory.exists() or (directory / "server").read_text() != server:
            print(json.dumps({"state": "missing"}))
        else:
            state = json.loads((directory / "status.json").read_text())
            if state["state"] in ("pending", "running"):
                active = (
                    subprocess.run(
                        [
                            "systemctl",
                            "is-active",
                            "--quiet",
                            "phirmy-artifact-" + operation,
                        ]
                    ).returncode
                    == 0
                )
                if not active:
                    # Do not overwrite a result committed while systemctl was running.
                    state = json.loads((directory / "status.json").read_text())
                    if state["state"] in ("pending", "running"):
                        state.update(
                            state="failed",
                            phase="Install job stopped unexpectedly",
                            error="Review checkpoint before retry",
                        )
                        atomic(directory / "status.json", state)
            print(json.dumps(state))
    elif action == "run":
        run(volume, operation, directory)
    else:
        raise SystemExit("Invalid action")
