#!/usr/bin/env python3
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "management", Path(__file__).parent.parent / "deploy/scripts/management.py"
)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Boundaries(unittest.TestCase):
    def test_protected_paths(self):
        for path in [
            "../etc/shadow",
            ".phirmy/launch.sh",
            "plugins/a.jar",
            "server.properties",
            "ops.json",
            "config/run.sh",
        ]:
            with self.assertRaises(ValueError):
                m.text_path(path)
        for path in ["plugins", "world", "config/../world", "/tmp/config"]:
            with self.assertRaises(ValueError):
                m.folder_path(path)
        self.assertEqual(m.text_path("spigot.yml"), "spigot.yml")

    def test_listing_skips_private_entries_and_preserves_access_boundary(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            (root / ".phirmy").mkdir()
            (root / ".phirmy/runtime.json").write_text('{"edition":"java"}')
            (root / ".cache").mkdir()
            (root / "server.properties").write_text("motd=Fixture")
            (root / "plugins").mkdir()
            (root / "plugins/.private.yml").write_text("private: yes")
            (root / "plugins/key.pem").write_text("private fixture")
            (root / "plugins/config.yml").write_text("enabled: true")
            (root / "plugins/link.yml").symlink_to("/etc/passwd")
            (root / "server.jar").write_text("managed fixture")
            listing = m.read_action(root, "tree", {})
            self.assertEqual(
                {v["name"] for v in listing["entries"]},
                {"plugins", "server.properties"},
            )
            nested = m.read_action(root, "tree", {"path": "plugins"})
            self.assertEqual([v["name"] for v in nested["entries"]], ["config.yml"])
            for path in [".phirmy", "plugins/.private.yml", "../etc", "/etc"]:
                with self.assertRaises(ValueError):
                    m.read_action(root, "tree", {"path": path})

    def test_file_changes_and_symlink(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            (root / "config").mkdir()
            (root / "config/a.json").write_text("{}")
            m.apply(
                root,
                {
                    "action": "file.write",
                    "data": {"path": "config/a.json", "content": '{"enabled":true}'},
                },
            )
            self.assertEqual(
                json.loads((root / "config/a.json").read_text()), {"enabled": True}
            )
            m.apply(
                root,
                {
                    "action": "file.rename",
                    "data": {"path": "config/a.json", "destination": "config/b.json"},
                },
            )
            self.assertTrue((root / "config/b.json").exists())
            self.assertFalse((root / "config/a.json").exists())
            (root / "config/escape").symlink_to("/etc")
            with self.assertRaises(ValueError):
                m.inside(root, "config/escape/passwd")

    def test_generation_validation_precedes_deletion(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            (root / "world").mkdir()
            (root / "world/level.dat").write_text("world fixture")
            (root / "server.properties").write_text("online-mode=true\n")
            with self.assertRaises(ValueError):
                m.apply(
                    root, {"action": "world.generate", "data": {"seed": "bad\nseed"}}
                )
            self.assertTrue((root / "world/level.dat").exists())
            m.apply(
                root,
                {
                    "action": "world.generate",
                    "data": {
                        "seed": "1234",
                        "type": "flat",
                        "structures": True,
                        "hardcore": False,
                    },
                },
            )
            self.assertFalse((root / "world").exists())
            self.assertIn("level-seed=1234", (root / "server.properties").read_text())

    def test_player_lists_are_bounded_and_structured(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            value = {
                "list": "whitelist",
                "action": "add",
                "name": "Notch",
                "uuid": "069a79f4-44e9-4726-a5be-fca90e38aaf5",
                "reason": "",
            }
            m.apply(root, {"action": "player.update", "data": value})
            self.assertEqual(
                json.loads((root / "whitelist.json").read_text())[0]["name"], "Notch"
            )
            value["action"] = "remove"
            m.apply(root, {"action": "player.update", "data": value})
            self.assertEqual(json.loads((root / "whitelist.json").read_text()), [])
            value["name"] = "name\nstop"
            with self.assertRaises(ValueError):
                m.validate({"action": "player.update", "data": value})


if __name__ == "__main__":
    unittest.main()
