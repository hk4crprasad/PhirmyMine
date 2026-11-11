#!/usr/bin/env python3
"""Regression cases for world-data preservation and archive/chunk boundaries."""

import gzip
import hashlib
import importlib.util
import io
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import uuid
import zipfile
import zlib

spec = importlib.util.spec_from_file_location(
    "management", Path(__file__).parent.parent / "deploy/scripts/management.py"
)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
w = m.world_module()


def level():
    return (
        10,
        "",
        {
            "Data": (
                10,
                {
                    "LevelName": (8, "Builder\0\ud83d\ude00"),
                    "UnknownArray": (12, struct.pack(">qq", -1, 2**60)),
                    "Difficulty": (1, 2),
                    "hardcore": (1, 0),
                    "GameType": (3, 0),
                    "WorldGenSettings": (
                        10,
                        {
                            "seed": (4, -3252910481865571338),
                            "generate_features": (1, 1),
                            "bonus_chest": (1, 0),
                        },
                    ),
                    "DataPacks": (
                        10,
                        {
                            "Enabled": (9, (8, ["vanilla", "paper"])),
                            "Disabled": (9, (8, ["trade_rebalance"])),
                        },
                    ),
                    "enabled_features": (9, (8, ["minecraft:vanilla"])),
                    "GameRules": (
                        10,
                        {
                            "keepInventory": (8, "false"),
                            "randomTickSpeed": (8, "3"),
                            "minecraft:mob_griefing": (1, 1),
                        },
                    ),
                    "InhabitedTime": (4, 300),
                },
            )
        },
    )


def region(path, times):
    path.parent.mkdir(parents=True, exist_ok=True)
    header, data = bytearray(8192), b""
    for index, inhabited in enumerate(times):
        raw = w.encoded_nbt(
            (10, "", {"InhabitedTime": (4, inhabited), "retained": (8, "fixture")})
        )
        payload = b"\x02" + zlib.compress(raw)
        record = struct.pack(">I", len(payload)) + payload
        record += b"\0" * (-len(record) % 4096)
        header[index * 4 : index * 4 + 4] = (
            ((2 + len(data) // 4096) << 8) | (len(record) // 4096)
        ).to_bytes(4, "big")
        header[4096 + index * 4 : 4100 + index * 4] = struct.pack(">I", 100 + index)
        data += record
    path.write_bytes(bytes(header) + data)


class Worlds(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / str(uuid.uuid4())
        self.root.mkdir()
        (self.root / ".phirmy").mkdir()
        (self.root / ".phirmy/runtime.json").write_text(
            '{"edition":"java","software":"paper"}'
        )
        (self.root / "server.properties").write_text(
            "level-name=adventure\ndifficulty=normal\n"
        )
        self.world = self.root / "adventure"
        self.world.mkdir()
        (self.world / "level.dat").write_bytes(gzip.compress(w.encoded_nbt(level())))

    def import_files(self, files, target=None):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            upload_id = str(uuid.uuid4())
            receipt = w.stage_upload(
                self.root, upload_id, io.BytesIO(stream.getvalue())
            )
            try:
                w.import_world(
                    self.root,
                    {
                        "uploadId": upload_id,
                        "sha256": receipt["sha256"],
                        "target": target,
                    },
                    m,
                )
            finally:
                w.uploaded_archive(self.root, upload_id).unlink(missing_ok=True)

    def set_runtime(self, version, software="paper", edition="java"):
        (self.root / ".phirmy/runtime.json").write_text(
            f'{{"version":"{version}","software":"{software}","edition":"{edition}"}}'
        )

    def test_modern_dimension_upload_selects_target_and_preserves_other_worlds(self):
        self.set_runtime("26.1.2")
        overworld = self.world / "dimensions/minecraft/overworld/region/r.0.0.mca"
        nether = self.world / "dimensions/minecraft/the_nether/region/r.0.0.mca"
        end = self.world / "dimensions/minecraft/the_end/region/r.0.0.mca"
        for path in (overworld, nether, end):
            path.parent.mkdir(parents=True)
            path.write_bytes(b"old")
        metadata = (self.world / "level.dat").read_bytes()
        self.import_files(
            {
                "backup/level.dat": metadata,
                "backup/DIM-1/region/r.0.0.mca": b"nether",
                "backup/DIM1/region/r.0.0.mca": b"end",
            },
            {"kind": "existing", "path": "adventure/dimensions/minecraft/the_nether"},
        )
        self.assertEqual(nether.read_bytes(), b"nether")
        self.assertEqual(overworld.read_bytes(), b"old")
        self.assertEqual(end.read_bytes(), b"old")
        self.assertEqual((self.world / "level.dat").read_bytes(), metadata)
        with self.assertRaisesRegex(ValueError, "Choose one"):
            self.import_files(
                {"the_end/region/r.0.0.mca": b"wrong target"},
                {"kind": "dimension", "id": "minecraft:the_nether"},
            )
        self.assertEqual(nether.read_bytes(), b"nether")

    def test_legacy_overworld_import_keeps_global_files_and_end(self):
        self.set_runtime("1.21.1", "vanilla")
        end = self.world / "DIM1/region/r.1.0.mca"
        end.parent.mkdir(parents=True)
        end.write_bytes(b"end")
        player = self.world / "playerdata/player.dat"
        player.parent.mkdir()
        player.write_bytes(b"player")
        self.import_files(
            {"region/r.0.0.mca": b"terrain", "playerdata/player.dat": b"other"},
            {"kind": "dimension", "id": "minecraft:overworld"},
        )
        self.assertEqual((self.world / "region/r.0.0.mca").read_bytes(), b"terrain")
        self.assertEqual(player.read_bytes(), b"player")
        self.assertEqual(end.read_bytes(), b"end")

    def test_single_overworld_import_replaces_only_custom_dimension_terrain(self):
        self.set_runtime("26.1.2")
        destination = self.world / "dimensions/minecraft/survival"
        other = self.world / "dimensions/minecraft/overworld/region/r.0.0.mca"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"other dimension")
        for name in ("region", "entities", "data"):
            (destination / name).mkdir(parents=True)
        (destination / "region/r.1.1.mca").write_bytes(b"old terrain")
        (destination / "entities/r.0.0.mca").write_bytes(b"old entities")
        (destination / "data/raids.dat").write_bytes(b"saved raids")
        (destination / "paper-world.yml").write_bytes(b"saved settings")
        metadata = (self.world / "level.dat").read_bytes()
        target = {"kind": "existing", "path": "adventure/dimensions/minecraft/survival"}
        save = {"Oceanic/level.dat": metadata}
        for prefix in ("Oceanic", "Oceanic/dimensions/minecraft/overworld"):
            with self.subTest(prefix=prefix):
                self.import_files(
                    {
                        **save,
                        f"{prefix}/region/r.0.0.mca": prefix.encode(),
                        f"{prefix}/poi/r.0.0.mca": b"source POI",
                        f"{prefix}/data/raids.dat": b"source raids",
                        f"{prefix}/paper-world.yml": b"source settings",
                    },
                    target,
                )
                self.assertEqual(
                    (destination / "region/r.0.0.mca").read_bytes(), prefix.encode()
                )
                self.assertEqual(
                    (destination / "poi/r.0.0.mca").read_bytes(), b"source POI"
                )
        self.assertFalse((destination / "region/r.1.1.mca").exists())
        self.assertFalse((destination / "entities").exists())
        self.assertEqual((destination / "data/raids.dat").read_bytes(), b"saved raids")
        self.assertEqual(
            (destination / "paper-world.yml").read_bytes(), b"saved settings"
        )
        self.assertEqual((self.world / "level.dat").read_bytes(), metadata)
        self.assertEqual(other.read_bytes(), b"other dimension")

    def test_overworld_transfer_rejects_ambiguous_saves_and_builtin_targets(self):
        self.set_runtime("26.1.2")
        save = {
            "Oceanic/level.dat": (self.world / "level.dat").read_bytes(),
            "Oceanic/region/r.0.0.mca": b"overworld",
        }
        with self.assertRaisesRegex(ValueError, "Choose one minecraft:the_nether"):
            self.import_files(save, {"kind": "dimension", "id": "minecraft:the_nether"})
        with self.assertRaisesRegex(ValueError, "Choose one minecraft:survival"):
            self.import_files(
                {**save, "Oceanic/DIM-1/region/r.0.0.mca": b"nether"},
                {"kind": "dimension", "id": "minecraft:survival"},
            )
        self.import_files(
            {
                **save,
                "Oceanic/dimensions/minecraft/survival/region/r.0.0.mca": b"exact",
            },
            {"kind": "dimension", "id": "minecraft:survival"},
        )
        exact = self.world / "dimensions/minecraft/survival/region/r.0.0.mca"
        self.assertEqual(exact.read_bytes(), b"exact")

    def test_legacy_paper_nether_created_before_first_start(self):
        self.set_runtime("1.21.1")
        self.import_files(
            {"DIM-1/region/r.0.0.mca": b"nether"},
            {"kind": "dimension", "id": "minecraft:the_nether"},
        )
        split = self.root / "adventure_nether"
        self.assertEqual((split / "DIM-1/region/r.0.0.mca").read_bytes(), b"nether")
        self.assertTrue((split / "level.dat").is_file())
        self.assertIn(
            "adventure_nether/DIM-1",
            [entry["path"] for entry in w.listing(self.root, m)],
        )

    def test_custom_dimension_and_named_save_are_discovered(self):
        self.set_runtime("26.1.2")
        custom = self.world / "dimensions/mod/moon/deep/region/r.0.0.mca"
        for key in ("mod:moon/deep", "mod:moon"):
            self.import_files(
                {"map/region/r.0.0.mca": key.encode()}, {"kind": "dimension", "id": key}
            )
        self.import_files(
            {"map/region/r.0.0.mca": b"updated parent"},
            {"kind": "dimension", "id": "mod:moon"},
        )
        self.assertEqual(custom.read_bytes(), b"mod:moon/deep")
        save = {"map/level.dat": (self.world / "level.dat").read_bytes()}
        self.import_files(save, {"kind": "new", "name": "Survival Two"})
        entries = {entry["name"] for entry in w.listing(self.root, m)}
        self.assertTrue({"Survival Two", "mod:moon/deep", "mod:moon"} <= entries)
        with self.assertRaisesRegex(ValueError, "already in use"):
            self.import_files(save, {"kind": "new", "name": "Survival Two"})
        with self.assertRaisesRegex(ValueError, "different name"):
            self.import_files(save, {"kind": "new", "name": "plugins"})

    def test_bedrock_replaces_one_named_save_and_rejects_dimension_only(self):
        self.set_runtime("1.21.1", "bedrock", "bedrock")
        metadata = struct.pack("<ii", 10, 1) + b"\x0a"
        save = {"level.dat": metadata, "db/00001.ldb": b"map"}
        self.import_files(save, {"kind": "new", "name": "Another World"})
        self.import_files(save)
        self.import_files(
            {**save, "db/00001.ldb": b"updated"},
            {"kind": "existing", "path": "worlds/Another World"},
        )
        self.assertEqual(
            (self.root / "worlds/Another World/db/00001.ldb").read_bytes(), b"updated"
        )
        self.assertEqual(
            (self.root / "worlds/adventure/db/00001.ldb").read_bytes(), b"map"
        )
        with self.assertRaisesRegex(ValueError, "complete save"):
            self.import_files(save, {"kind": "dimension", "id": "minecraft:the_nether"})

    def test_options_preserve_large_seed_unknown_arrays_and_modified_utf(self):
        before = w.describe(self.root, "adventure", m)
        self.assertEqual(before["seed"], "-3252910481865571338")
        self.assertEqual(before["rules"]["minecraft:mob_griefing"]["value"], "true")
        plan = {
            "action": "world.options",
            "data": {
                "path": "adventure",
                "revision": before["revision"],
                "difficulty": 3,
                "hardcore": True,
                "rules": {"keepInventory": "true", "minecraft:mob_griefing": "false"},
            },
        }
        m.apply(self.root, plan)
        after = w.describe(self.root, "adventure", m)
        self.assertEqual(after["rules"]["keepInventory"]["value"], "true")
        self.assertEqual(after["difficulty"], 3)
        fields = w.load_level(self.world / "level.dat")[2]
        self.assertEqual(fields["UnknownArray"], level()[2]["Data"][1]["UnknownArray"])
        self.assertEqual(fields["LevelName"], level()[2]["Data"][1]["LevelName"])
        self.assertIn("difficulty=hard", (self.root / "server.properties").read_text())
        with self.assertRaises(ValueError):
            m.apply(self.root, plan)

    def test_invalid_options_leave_level_untouched(self):
        before = (self.world / "level.dat").read_bytes()
        base = {"path": "adventure", "revision": hashlib.sha256(before).hexdigest()}
        for change in [
            {"rules": {"inventedRule": "true"}},
            {"enabledPacks": ["vanilla"], "disabledPacks": ["vanilla"]},
            {"seed": "9223372036854775808"},
            {"features": ["../escape"]},
        ]:
            with self.assertRaises(ValueError):
                m.apply(
                    self.root, {"action": "world.options", "data": {**base, **change}}
                )
            self.assertEqual((self.world / "level.dat").read_bytes(), before)

    def test_custom_world_listing_export_and_import(self):
        workspace = Path(self.temp.name) / "export"
        workspace.mkdir()
        (self.world / "region").mkdir()
        (self.world / "region/chunks.txt").write_bytes(b"original world data")
        (self.world / "session.lock").write_bytes(b"lock")
        (self.world / ".DS_Store").write_bytes(b"local metadata")
        self.assertEqual(
            m.read_action(self.root, "worlds", {})["worlds"][0]["path"], "adventure"
        )
        result = m.apply(
            self.root,
            {"action": "world.export", "data": {"path": "adventure"}},
            workspace,
        )
        self.assertGreater(result["exportBytes"], 0)
        raw = (workspace / "world.zip").read_bytes()
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            self.assertNotIn("adventure/session.lock", archive.namelist())
            self.assertNotIn("adventure/.DS_Store", archive.namelist())
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            upload_id = str(uuid.uuid4())
            receipt = w.stage_upload(self.root, upload_id, io.BytesIO(raw))
            (self.world / "region/chunks.txt").write_bytes(b"changed data")
            w.import_world(
                self.root, {"uploadId": upload_id, "sha256": receipt["sha256"]}, m
            )
        self.assertEqual(
            (self.world / "region/chunks.txt").read_bytes(), b"original world data"
        )

    def test_import_rejects_traversal_symlinks_duplicates_and_jars(self):
        before = (self.world / "level.dat").read_bytes()
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            for attack in (
                "../escape",
                "map/../escape",
                "map/.hidden/../../escape",
                "map/plugins/harmful.jar",
                "map/.hidden-link",
            ):
                stream = io.BytesIO()
                with zipfile.ZipFile(stream, "w") as archive:
                    archive.writestr("map/level.dat", before)
                    if attack == "map/.hidden-link":
                        entry = zipfile.ZipInfo(attack)
                        entry.create_system = 3
                        entry.external_attr = 0o120777 << 16
                        archive.writestr(entry, "/etc/passwd")
                    else:
                        archive.writestr(attack, b"attack")
                upload_id = str(uuid.uuid4())
                receipt = w.stage_upload(
                    self.root, upload_id, io.BytesIO(stream.getvalue())
                )
                with self.assertRaises(ValueError):
                    w.import_world(
                        self.root,
                        {"uploadId": upload_id, "sha256": receipt["sha256"]},
                        m,
                    )
                w.uploaded_archive(self.root, upload_id).unlink(missing_ok=True)
                self.assertEqual((self.world / "level.dat").read_bytes(), before)

    def test_world_zip_ignores_host_metadata_and_session_lock(self):
        stream = io.BytesIO()
        level_data = (self.world / "level.dat").read_bytes()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("world/level.dat", level_data)
            archive.writestr("world/.thanos", "host metadata")
            archive.writestr("world/session.lock", "stale lock")
            archive.writestr("__MACOSX/world/level.dat", b"metadata copy")
            archive.writestr("world/playerdata/record.dat", b"player data")
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            upload_id = str(uuid.uuid4())
            receipt = w.stage_upload(
                self.root, upload_id, io.BytesIO(stream.getvalue())
            )
            w.import_world(
                self.root, {"uploadId": upload_id, "sha256": receipt["sha256"]}, m
            )
        self.assertEqual((self.world / "level.dat").read_bytes(), level_data)
        self.assertEqual(
            (self.world / "playerdata/record.dat").read_bytes(), b"player data"
        )
        self.assertFalse((self.world / ".thanos").exists())
        self.assertFalse((self.world / "session.lock").exists())

    def test_modern_dimension_metadata_and_rules_are_edited_in_their_real_files(self):
        fields = level()[2]["Data"][1]
        fields.pop("GameRules")
        fields.pop("WorldGenSettings")
        fields.pop("Difficulty")
        fields.pop("hardcore")
        fields["difficulty_settings"] = (
            10,
            {"difficulty": (8, "easy"), "hardcore": (1, 0)},
        )
        fields["spawn"] = (
            10,
            {"pos": (11, struct.pack(">iii", 0, 65, 0)), "yaw": (5, 0.0)},
        )
        (self.world / "level.dat").write_bytes(
            gzip.compress(w.encoded_nbt((10, "", {"Data": (10, fields)})))
        )
        dimension = self.world / "dimensions/minecraft/overworld"
        for relative, payload in {
            "data/minecraft/game_rules.dat": {
                "minecraft:keep_inventory": (1, 0),
                "minecraft:random_tick_speed": (3, 3),
            },
            "data/minecraft/world_gen_settings.dat": {
                "seed": (4, -3252910481865571338),
                "generate_structures": (1, 1),
                "bonus_chest": (1, 0),
            },
            "data/minecraft/weather.dat": {"raining": (1, 0), "thundering": (1, 0)},
            "data/minecraft/world_clocks.dat": {
                "minecraft:overworld": (10, {"total_ticks": (4, 1000)})
            },
            "data/paper/level_overrides.dat": {
                "difficulty_settings": (
                    10,
                    {"difficulty": (8, "easy"), "hardcore": (1, 0)},
                ),
                "spawn": (10, {"pos": (11, struct.pack(">iii", 0, 65, 0))}),
            },
        }.items():
            target = dimension / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(
                gzip.compress(
                    w.encoded_nbt(
                        (10, "", {"DataVersion": (3, 5000), "data": (10, payload)})
                    )
                )
            )
        described = w.describe(self.root, "adventure", m)
        self.assertEqual(described["difficulty"], 1)
        self.assertEqual(described["seed"], "-3252910481865571338")
        self.assertEqual(len(described["rules"]), 2)
        self.assertEqual(len(w.listing(self.root, m)), 2)
        level_path = self.world / "level.dat"
        properties = self.root / "server.properties"
        original_level, original_properties = (
            level_path.read_bytes(),
            properties.read_bytes(),
        )
        m.apply(
            self.root,
            {
                "action": "world.options",
                "data": {
                    "path": "adventure",
                    "revision": described["revision"],
                    "rules": {"minecraft:keep_inventory": "true"},
                },
            },
        )
        self.assertEqual(level_path.read_bytes(), original_level)
        self.assertEqual(properties.read_bytes(), original_properties)
        self.assertFalse((self.world / "level.dat_old").exists())
        described = w.describe(self.root, "adventure", m)
        m.apply(
            self.root,
            {
                "action": "world.options",
                "data": {
                    "path": "adventure",
                    "revision": described["revision"],
                    "difficulty": 3,
                    "spawn": {"x": 7, "y": 66, "z": -9},
                    "raining": True,
                    "dayTime": "6000",
                    "rules": {"minecraft:keep_inventory": "true"},
                },
            },
        )
        saved = w.describe(self.root, "adventure/dimensions/minecraft/overworld", m)
        self.assertEqual(saved["rules"]["minecraft:keep_inventory"]["value"], "true")
        self.assertEqual(saved["spawn"], {"x": 7, "y": 66, "z": -9})
        self.assertEqual(saved["dayTime"], "6000")
        self.assertTrue(saved["raining"])
        self.assertEqual(saved["difficulty"], 3)
        self.assertNotIn("GameRules", w.load_level(self.world / "level.dat")[2])

    def test_failed_import_restores_replaced_world(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("map/level.dat", (self.world / "level.dat").read_bytes())
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            upload_id = str(uuid.uuid4())
            receipt = w.stage_upload(
                self.root, upload_id, io.BytesIO(stream.getvalue())
            )
            original = w.os.rename

            def fail_install(source, target):
                if Path(source).name == "adventure" and Path(
                    source
                ).parent.name.startswith(".phirmy-world-import"):
                    raise OSError("Simulated failed move")
                original(source, target)

            with patch.object(w.os, "rename", fail_install):
                with self.assertRaises(OSError):
                    w.import_world(
                        self.root,
                        {"uploadId": upload_id, "sha256": receipt["sha256"]},
                        m,
                    )
        self.assertTrue((self.world / "level.dat").is_file())

    def test_optimize_preserves_visited_chunk_bytes_and_timestamps(self):
        path = self.world / "region/r.0.0.mca"
        region(path, [0, 200])
        region(self.world / "entities/r.0.0.mca", [0, 200])
        original = list(w.region_chunks(path))[1]
        result = w.optimize_world(self.world, m)
        self.assertEqual(result["removedChunks"], 1)
        self.assertEqual(list(w.region_chunks(path)), [original])
        self.assertEqual(
            len(list(w.region_chunks(self.world / "entities/r.0.0.mca"))), 1
        )

    def test_bedrock_import_and_generation_preserve_other_worlds(self):
        (self.root / ".phirmy/runtime.json").write_text('{"edition":"bedrock"}')
        active = self.root / "worlds/adventure"
        other = self.root / "worlds/other"
        metadata = struct.pack("<II", 10, 4) + b"\x0a\x00\x00\x00"
        for folder in (active, other):
            folder.mkdir(parents=True)
            (folder / "level.dat").write_bytes(metadata)
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("map/level.dat", metadata)
            archive.writestr("map/db/CURRENT", "MANIFEST-000001\n")
        with patch.object(w, "UPLOADS", Path(self.temp.name) / "uploads"):
            upload_id = str(uuid.uuid4())
            receipt = w.stage_upload(
                self.root, upload_id, io.BytesIO(stream.getvalue())
            )
            w.import_world(
                self.root, {"uploadId": upload_id, "sha256": receipt["sha256"]}, m
            )
        self.assertTrue((active / "db/CURRENT").is_file())
        plan = {"action": "world.generate", "data": {"seed": "1234"}}
        with patch.object(m, "atomic_text", side_effect=OSError("Test write failure")):
            with self.assertRaises(OSError):
                m.apply(self.root, plan)
        self.assertTrue((active / "db/CURRENT").is_file())
        m.apply(self.root, plan)
        self.assertFalse(active.exists())
        self.assertEqual((other / "level.dat").read_bytes(), metadata)

    def test_unsafe_metadata_and_world_paths(self):
        for data in [b"\x0a\x00", b"\x0a\x00\x00\x07\x00\x01x\xff\xff\xff\xff"]:
            with self.assertRaises((ValueError, UnicodeError)):
                w.NBT(data).parse()
        for path in ("../etc", "config", ".phirmy"):
            with self.assertRaises(ValueError):
                w.describe(self.root, path, m)
        (self.world / "level.dat").unlink()
        (self.world / "level.dat").symlink_to("/etc/passwd")
        with self.assertRaises(ValueError):
            w.describe(self.root, "adventure", m)


if __name__ == "__main__":
    unittest.main()
