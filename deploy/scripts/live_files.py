"""Operate on a single server's files, including while Wings is running."""

import codecs
import errno
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import stat
import uuid

from contextlib import suppress

from file_io import directory, read_bytes, regular_at

TEXT_LIMIT = 256 * 1024
UPLOAD_LIMIT = 64 * 1024 * 1024
TEXT_CONTROL = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")
MANAGED = {"server.properties": "options", "eula.txt": None}


def path_parts(value, root=False):
    if root and value == "":
        return ()
    if (
        not isinstance(value, str)
        or len(value.encode("utf-8")) > 960
        or "\\" in value
        or any(ord(c) < 32 or ord(c) == 127 for c in value)
    ):
        raise ValueError("Invalid file path")
    parts = tuple(value.split("/"))
    if any(
        part in {"", ".", ".."}
        or len(part.encode("utf-8")) > 255
        or part.lower() == ".phirmy"
        or part.lower().startswith(".phirmy-")
        for part in parts
    ):
        raise ValueError("Invalid or protected file path")
    return parts


def mutable_path(value):
    parts = path_parts(value)
    if parts[0].lower() in MANAGED:
        raise ValueError("Use the server settings for platform-managed files")
    return Path(*parts)


def text_file(fd, name):
    try:
        with regular_at(fd, name) as source:
            sample = source.read(1024)
        if TEXT_CONTROL.search(sample):
            return False
        codecs.getincrementaldecoder("utf8")().decode(sample)
        return True
    except (OSError, ValueError):
        return False


def listing(volume, value):
    parts = path_parts(value, root=True)
    if parts and parts[0].lower() in MANAGED:
        raise ValueError("Folder unavailable")
    entries = []
    with directory(volume.joinpath(*parts)) as fd, os.scandir(fd) as items:
        for item in items:
            path = "/".join((*parts, item.name))
            try:
                path_parts(path)
                info = item.stat(follow_symlinks=False)
            except (OSError, ValueError):
                continue
            folder = stat.S_ISDIR(info.st_mode)
            regular = stat.S_ISREG(info.st_mode)
            locked = len(parts) == 0 and item.name.lower() in MANAGED
            entries.append(
                {
                    "path": path,
                    "name": item.name,
                    "directory": folder,
                    "removable": not locked,
                    "size": info.st_size if regular else None,
                    "editable": regular
                    and not locked
                    and info.st_size <= TEXT_LIMIT
                    and text_file(fd, item.name),
                    "control": MANAGED.get(item.name.lower()) if locked else None,
                }
            )
            if len(entries) >= 500:
                break
    return {
        "path": value,
        "entries": sorted(
            entries, key=lambda entry: (not entry["directory"], entry["name"].lower())
        ),
        "limited": len(entries) >= 500,
    }


def text_content(target):
    content = read_bytes(target, TEXT_LIMIT)
    if TEXT_CONTROL.search(content):
        raise ValueError("This file is binary")
    return content.decode("utf-8")


def revision(content):
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def document(volume, value):
    parts = path_parts(value)
    if len(parts) == 1 and parts[0].lower() == "server.properties":
        return {"path": value, "readonly": True, "control": "options"}
    content = text_content(volume / mutable_path(value))
    return {
        "path": value,
        "content": content,
        "revision": revision(content),
        "readonly": False,
    }


def write_file(parent, name, source, size, create):
    temp = ".phirmy-file-" + uuid.uuid4().hex
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as out:
            remaining = size
            while remaining:
                chunk = source.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError("Upload was interrupted")
                out.write(chunk)
                remaining -= len(chunk)
            if source.read(1):
                raise ValueError("File exceeds the declared size")
            out.flush()
            os.fsync(out.fileno())
        if create:
            os.link(
                temp, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False
            )
        else:
            os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
    finally:
        with suppress(FileNotFoundError):
            os.unlink(temp, dir_fd=parent)


def apply(data, source):
    action = data["action"]
    target = mutable_path(data["path"])
    if action == "file.upload" and target.parent in (Path("mods"), Path("plugins")):
        target.parent.mkdir(exist_ok=True)
    with directory(target.parent) as fd:
        if action == "file.upload":
            size = data["length"]
            if type(size) is not int or not 0 <= size <= UPLOAD_LIMIT:
                raise ValueError("Upload files up to 64 MiB")
            write_file(fd, target.name, source, size, not data.get("replace", False))
        elif action == "file.write":
            content = data["content"]
            raw = content.encode("utf-8")
            if len(raw) > TEXT_LIMIT or TEXT_CONTROL.search(raw):
                raise ValueError("Use UTF-8 text up to 256 KiB")
            expected = data["expected"]
            if expected is not None:
                with regular_at(fd, target.name) as current:
                    previous = current.read(TEXT_LIMIT + 1)
                if (
                    len(previous) > TEXT_LIMIT
                    or hashlib.sha256(previous).hexdigest() != expected
                ):
                    raise ValueError(
                        "File changed since opening. Reopen it before saving."
                    )
            write_file(fd, target.name, io.BytesIO(raw), len(raw), expected is None)
            return {"revision": revision(content)}
        elif action == "file.delete":
            os.unlink(target.name, dir_fd=fd)
        elif action == "folder.delete":
            shutil.rmtree(target.name, dir_fd=fd)
        elif action == "folder.create":
            os.mkdir(target.name, 0o755, dir_fd=fd)
        elif action == "file.rename":
            destination = mutable_path(data["destination"])
            with directory(destination.parent) as dest_fd:
                # Link first so renaming a file never overwrites an existing destination.
                os.link(
                    target.name,
                    destination.name,
                    src_dir_fd=fd,
                    dst_dir_fd=dest_fd,
                    follow_symlinks=False,
                )
                try:
                    os.unlink(target.name, dir_fd=fd)
                except OSError:
                    os.unlink(destination.name, dir_fd=dest_fd)
                    raise
        else:
            raise ValueError("Unknown file action")
    return {}


def enter_volume(volume):
    account = pwd.getpwnam("pterodactyl")
    with directory(volume) as fd:
        os.fchdir(fd)
        os.chroot(".")
        os.chdir("/")
    os.setgroups([])
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)
    os.umask(0o022)


def run(volume, action, stream):
    # Load the codec before entering the volume and dropping access to the host.
    codecs.lookup("utf-8")
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(115)
    upload = action == "live-upload"
    data = json.loads(stream.readline(4096) if upload else stream.read(600 * 1024 + 1))
    if upload:
        data["action"] = "file.upload"
    enter_volume(volume)
    try:
        if action == "live-tree":
            return listing(Path("/"), data.get("path") or "")
        if action == "live-document":
            return document(Path("/"), data["path"])
        return apply(data, stream)
    except FileExistsError:
        return {
            "error": "A file or folder with that name already exists",
            "status": 409,
        }
    except FileNotFoundError:
        return {"error": "The file or folder could not be found", "status": 404}
    except OSError as error:
        if error.errno in {errno.EDQUOT, errno.ENOSPC}:
            return {
                "error": "Storage quota reached. Free up some space and try again.",
                "status": 409,
            }
        return {
            "error": "The file or folder is unavailable or protected",
            "status": 400,
        }
    except UnicodeError:
        return {"error": "This file is not UTF-8 text", "status": 400}
    except ValueError as error:
        return {"error": str(error), "status": 400}
    finally:
        signal.alarm(0)


def timeout(_signal, _frame):
    raise ValueError("The file operation timed out")
