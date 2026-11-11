"""Regression checks for direct tenant file writes and reads."""

import io
from pathlib import Path
import tempfile
import unittest
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/scripts"))
from file_io import directory, read_bytes
from live_files import write_file


class LiveFilesBoundary(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)

    def test_exact_bytes_and_explicit_replacement(self):
        name = "ProtocolLib-Spigot.jar"
        original = b"PK\x03\x04data"
        changed = original + b"updated"
        with directory(self.root) as fd:
            write_file(fd, name, io.BytesIO(original), len(original), create=True)
            with self.assertRaises(FileExistsError):
                write_file(fd, name, io.BytesIO(changed), len(changed), create=True)
            self.assertEqual((self.root / name).read_bytes(), original)
            write_file(fd, name, io.BytesIO(changed), len(changed), create=False)
        self.assertEqual((self.root / name).read_bytes(), changed)
        self.assertEqual(list(self.root.iterdir()), [self.root / name])

    def test_interrupted_replacement_preserves_original(self):
        target = self.root / "config.yml"
        original = b"settings:\r\n  x: true\r\n\r\n"
        target.write_bytes(original)
        with directory(self.root) as fd, self.assertRaisesRegex(
            ValueError, "interrupted"
        ):
            write_file(fd, target.name, io.BytesIO(b"short"), 20, create=False)
        self.assertEqual(target.read_bytes(), original)
        self.assertEqual(list(self.root.iterdir()), [target])

    def test_read_never_follows_a_symlink(self):
        target = self.root / "config.yml"
        target.symlink_to("/etc/passwd")
        with self.assertRaises(OSError):
            read_bytes(target, 1024 * 1024)


if __name__ == "__main__":
    unittest.main()
