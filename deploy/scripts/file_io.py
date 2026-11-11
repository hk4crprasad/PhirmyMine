"""File descriptors for tenant paths that can change while the game is running."""

from contextlib import contextmanager
from pathlib import Path
import os
import stat

DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


@contextmanager
def directory(path):
    parts = Path(path).absolute().parts
    fd = os.open("/", DIR_FLAGS)
    try:
        for part in parts[1:]:
            if part == "..":
                raise ValueError("Unexpected parent directory")
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def regular_at(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, "rb") as source:
        details = os.fstat(source.fileno())
        if not stat.S_ISREG(details.st_mode) or details.st_nlink != 1:
            raise ValueError("Not an ordinary file")
        yield source


@contextmanager
def regular(path):
    path = Path(path)
    with directory(path.parent) as fd, regular_at(fd, path.name) as source:
        yield source


def read_bytes(path, maximum):
    with regular(path) as source:
        if os.fstat(source.fileno()).st_size > maximum:
            raise ValueError("File is too large")
        content = source.read(maximum + 1)
    if len(content) > maximum:
        raise ValueError("File is too large")
    return content
