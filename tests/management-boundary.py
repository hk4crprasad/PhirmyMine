#!/usr/bin/env python3
import base64
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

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
            "eula.txt",
            "user_jvm_args.txt",
            "libraries/forge/launch.yaml",
            "plugins/Geyser-Spigot/config.yml",
            "plugins/floodgate/config.yml",
        ]:
            with self.assertRaises(ValueError):
                m.text_path(path)
        for path in [
            "plugins",
            "world",
            "config/../world",
            "/tmp/config",
            "plugins/Geyser-Spigot",
        ]:
            with self.assertRaises(ValueError):
                m.folder_path(path)
        for path in [
            "server-mod.yml",
            "plugins/example/config.yaml",
            "world/paper-world.yml",
            "world/datapacks/example/pack.mcmeta",
            "behavior_packs/example/manifest.json",
            "config/example.ini",
            "config/example.xml",
            "custom/folder/settings.yml",
        ]:
            self.assertEqual(m.text_path(path), path)
        self.assertEqual(m.folder_path("custom/assets", create=True), "custom/assets")
        self.assertEqual(
            m.folder_path("world/datapacks/custom"), "world/datapacks/custom"
        )

    def test_listing_skips_private_entries_and_preserves_access_boundary(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            (root / ".phirmy").mkdir()
            (root / ".phirmy/runtime.json").write_text('{"edition":"java"}')
            (root / ".cache").mkdir()
            (root / "server.properties").write_text(
                "motd=Fixture\nmanagement-server-secret=fixture"
            )
            self.assertEqual(
                m.read_action(root, "document", {"path": "server.properties"}),
                {"path": "server.properties", "readonly": True, "control": "options"},
            )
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

    def test_text_save_checks_revision_and_new_file_collision(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            target = root / "extra.yml"
            target.write_text("first: true\n")
            draft = m.read_action(root, "document", {"path": "extra.yml"})
            plan = {
                "action": "file.write",
                "data": {
                    "path": "extra.yml",
                    "content": "second: true\n",
                    "expected": draft["revision"],
                },
            }
            m.apply(root, plan)
            self.assertEqual(target.read_text(), "second: true\n")
            for stale in (draft["revision"], None):
                plan["data"]["expected"] = stale
                with self.assertRaisesRegex(ValueError, "File changed"):
                    m.apply(root, plan)
            self.assertEqual(target.read_text(), "second: true\n")

    def test_tenant_text_can_be_saved_verbatim_and_binary_can_be_deleted(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            plan = {
                "action": "file.write",
                "data": {"path": "custom.json", "content": "{incomplete"},
            }
            m.apply(root, plan)
            self.assertEqual((root / "custom.json").read_text(), "{incomplete")
            (root / "README").write_text("plain text")
            self.assertEqual(
                m.read_action(root, "document", {"path": "README"})["content"],
                "plain text",
            )
            (root / "mods").mkdir()
            target = root / "mods/orphan.jar"
            target.write_bytes(b"\x00\x01")
            m.apply(
                root, {"action": "file.delete", "data": {"path": "mods/orphan.jar"}}
            )
            self.assertFalse(target.exists())

    def test_asset_upload_keeps_exact_bytes_and_cannot_overwrite(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as folder:
            root = Path(folder)
            (root / "plugins").mkdir()
            content = b"\x89PNG\r\n\x1a\n" + b"fixture"
            plan = {
                "action": "file.upload",
                "data": {
                    "path": "plugins/logo.png",
                    "base64": base64.b64encode(content).decode(),
                },
            }
            m.apply(root, plan)
            self.assertEqual((root / "plugins/logo.png").read_bytes(), content)
            self.assertTrue(
                m.read_action(root, "tree", {"path": "plugins"})["entries"][0]["asset"]
            )
            with self.assertRaisesRegex(ValueError, "already exists"):
                m.apply(root, plan)
            (root / "plugins/link").symlink_to("/tmp")
            for path in (
                "plugins/plugin.jar",
                "plugins/Geyser-Spigot/logo.png",
                "plugins/link/logo.png",
                "plugins/missing/logo.png",
                "plugins/different.ogg",
            ):
                with self.assertRaises(ValueError):
                    m.apply(root, {**plan, "data": {**plan["data"], "path": path}})
            m.apply(
                root, {"action": "file.delete", "data": {"path": "plugins/logo.png"}}
            )
            self.assertFalse((root / "plugins/logo.png").exists())

    def test_datapack_upload_validates_archive_entries(self):
        def plan(entry):
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w") as archive:
                archive.writestr("pack.mcmeta", '{"pack": {"pack_format": 48}}')
                archive.writestr(entry, "say test")
            return {
                "action": "file.upload",
                "data": {
                    "path": "world/datapacks/fixture.zip",
                    "base64": base64.b64encode(stream.getvalue()).decode(),
                },
            }

        m.validate(plan("data/fixture/function/hello.mcfunction"))
        for entry in ("data/fixture/example.jar", "../escape.mcfunction"):
            with self.assertRaises(ValueError):
                m.validate(plan(entry))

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
