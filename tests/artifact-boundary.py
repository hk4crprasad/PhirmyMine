#!/usr/bin/env python3
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location(
    "artifact_boundary", Path(__file__).parent.parent / "deploy/scripts/artifacts.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Boundary(unittest.TestCase):
    def test_unknown_container_state_blocks_mutation(self):
        volume = Path("/srv/phirmy-worlds/11111111-1111-4111-8111-111111111111")
        with patch.object(
            module.subprocess,
            "run",
            return_value=SimpleNamespace(
                returncode=1, stderr=b"Cannot connect to Docker daemon"
            ),
        ):
            with self.assertRaises(ValueError):
                module.offline(volume)
        for prefix in ("Error: No such object: ", "error: no such object: "):
            with patch.object(
                module.subprocess,
                "run",
                return_value=SimpleNamespace(
                    returncode=1, stderr=(prefix + volume.name + "\n").encode()
                ),
            ):
                module.offline(volume)
        with patch.object(
            module.subprocess,
            "run",
            return_value=SimpleNamespace(
                returncode=0, stdout=b'[{"State":{"Running":true}}]'
            ),
        ):
            with self.assertRaises(ValueError):
                module.offline(volume)

    def test_paths(self):
        for value in ["../x", "/etc/shadow", "mods/../../etc/shadow"]:
            with self.assertRaises(ValueError):
                module.relative(value)
        for value in [
            "server.properties",
            ".phirmy/launch.sh",
            "plugins/a.jar",
            "config/run.sh",
        ]:
            with self.assertRaises(ValueError):
                module.config_path(value)
        self.assertEqual(
            module.config_path("plugins/LuckPerms/config.yml"),
            "plugins/LuckPerms/config.yml",
        )

    def test_downloads(self):
        for value in [
            "http://cdn.modrinth.com/a",
            "https://127.0.0.1/a",
            "https://example.com/a",
            "https://user:secret@cdn.modrinth.com/a",
        ]:
            with self.assertRaises(ValueError):
                module.url(value)
        with patch.object(
            module.socket,
            "getaddrinfo",
            return_value=[(2, 1, 6, "", ("169.254.169.254", 443))],
        ):
            with self.assertRaises(ValueError):
                module.url("https://cdn.modrinth.com/a")

    def test_original_addon_names_and_conflicting_files(self):
        value = "plugins/Fixture Plugin [1.0]+a.jar"
        self.assertEqual(module.addon_path(value), value)
        self.assertEqual(module.addon_path(value + ".disabled"), value + ".disabled")
        for unsafe in (
            "plugins/Geyser-Spigot.jar",
            "server.jar",
            "mods/sub/a.jar",
            "mods/../a.jar",
        ):
            with self.assertRaises(ValueError):
                module.addon_path(unsafe)
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            root = Path(directory)
            target = root / value
            target.parent.mkdir()
            target.write_bytes(b"old")
            plan = {"files": [{"path": value}]}
            with self.assertRaisesRegex(ValueError, "already uses"):
                module.check_addon_changes(root, plan)
            module.check_addon_changes(root, {**plan, "replace": [value]})
            target.rename(target.with_name(target.name + ".disabled"))
            with self.assertRaisesRegex(ValueError, "already uses"):
                module.check_addon_changes(root, plan)
            module.check_addon_changes(root, {**plan, "remove": [value + ".disabled"]})

    def test_symlink(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            root = Path(directory)
            (root / "plugins").symlink_to("/etc")
            with self.assertRaises(ValueError):
                module.inside(root, "plugins/shadow")

    def test_config_limits(self):
        with self.assertRaises(ValueError):
            module.validate(
                {
                    "task": "config",
                    "files": [],
                    "file": {
                        "path": "config/test.json",
                        "content": "x" * (256 * 1024 + 1),
                    },
                }
            )
        module.validate(
            {
                "task": "config",
                "files": [],
                "file": {"path": "config/test.json", "content": "{}"},
            }
        )


if __name__ == "__main__":
    unittest.main()
