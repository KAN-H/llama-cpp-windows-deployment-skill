#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Gates for split-GGUF scanning and profile resolution in the generator.

Both bugs here shipped once already:

  * `scan_chat()` treated every `*.gguf` as a model entry point, so a Qwen4
    style checkpoint (`-00001-of-00002.gguf` + engram in
    `-00002-of-00002.gguf`) produced TWO router sections, the second one
    pointing at a file that cannot load on its own.
  * `load_profiles()` read only the data directory and returned [] when the
    file was absent, so a fresh install silently lost every profile-driven
    default (measured: 0 of 19 profiles loaded).

Run:  python scripts/tests/test_scan_shards.py
"""
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path

GEN = Path(__file__).resolve().parent.parent / "launcher_gen" / "update_launchers.py"


def load_generator():
    spec = importlib.util.spec_from_file_location("gen_under_test", GEN)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


G = load_generator()


class TestSplitShards(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.root = Path(self._td.name)

    def tearDown(self):
        self._td.cleanup()

    def touch(self, rel):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"")

    def test_split_pair_is_one_model_plus_one_shard(self):
        self.touch("M-UD-Q4_K_XL/M-UD-Q4_K_XL-00001-of-00002.gguf")
        self.touch("M-UD-Q4_K_XL/M-UD-Q4_K_XL-00002-of-00002.gguf")
        dirs, _ = G.scan_chat(str(self.root))
        rec = dirs["M-UD-Q4_K_XL"]
        self.assertEqual(rec["mains"], ["M-UD-Q4_K_XL-00001-of-00002.gguf"])
        self.assertEqual(rec["shards"], ["M-UD-Q4_K_XL-00002-of-00002.gguf"])

    def test_three_way_split_keeps_only_shard_one(self):
        for i in (1, 2, 3):
            self.touch("S/S-0000%d-of-00003.gguf" % i)
        dirs, _ = G.scan_chat(str(self.root))
        self.assertEqual(dirs["S"]["mains"], ["S-00001-of-00003.gguf"])
        self.assertEqual(len(dirs["S"]["shards"]), 2)

    def test_single_file_model_has_no_shards(self):
        self.touch("Plain/Plain.gguf")
        dirs, _ = G.scan_chat(str(self.root))
        self.assertEqual(dirs["Plain"]["mains"], ["Plain.gguf"])
        self.assertEqual(dirs["Plain"]["shards"], [])

    def test_hundred_five_digit_match_is_case_insensitive(self):
        self.touch("X/X-00002-OF-00002.GGUF")
        self.assertTrue(G.is_later_shard("X-00002-OF-00002.GGUF"))
        self.assertFalse(G.is_later_shard("X-00001-OF-00002.GGUF"))

    def test_mmproj_only_dir_is_not_a_model(self):
        self.touch("OnlyProjector/mmproj-BF16.gguf")
        dirs, _ = G.scan_chat(str(self.root))
        self.assertNotIn("OnlyProjector", dirs)

    def test_underscore_dir_and_draft_sidecar_are_skipped(self):
        self.touch("_hidden/model.gguf")
        self.touch("Real/mtp-qwen-draft.gguf")
        self.touch("Real/Real.gguf")
        dirs, _ = G.scan_chat(str(self.root))
        self.assertNotIn("_hidden", dirs)
        self.assertEqual(dirs["Real"]["mains"], ["Real.gguf"])

    def test_mmproj_is_separate_from_mains(self):
        self.touch("V/V.gguf")
        self.touch("V/mmproj-F16.gguf")
        dirs, _ = G.scan_chat(str(self.root))
        self.assertEqual(dirs["V"]["mains"], ["V.gguf"])
        self.assertEqual(dirs["V"]["mmproj"], ["mmproj-F16.gguf"])


class TestProfileResolution(unittest.TestCase):
    def test_bundled_profiles_are_reachable_without_local_copy(self):
        os.environ.pop("LAUNCHER_DIR", None)
        if G.PROFILES_PATH.exists():
            self.skipTest("a local model-profiles.json shadows the bundle here")
        self.assertEqual(G.profiles_path(), G.BUNDLED_PROFILES)
        self.assertTrue(G.load_profiles(), "bundled profiles loaded zero entries")
        self.assertGreaterEqual(len(G.load_profiles()), 19)

    def test_arch_gate_blocks_a_sibling_family_profile(self):
        profiles = G.load_profiles()
        hit, how = G.profile_match("Qwen4-35B-A3B-UD-Q4_K_XL", profiles,
                                   arch="qwen4exp")
        self.assertIsNotNone(hit, "qwen4exp did not match any profile")
        self.assertEqual(hit["id"], "qwen4-moe")
        # Same directory name, wrong architecture: the qwen4 profile must drop
        # out, otherwise n-cpu-moe and the engram override leak across families.
        hit2, _ = G.profile_match("Qwen4-35B-A3B-UD-Q4_K_XL", profiles,
                                  arch="qwen35moe")
        self.assertNotEqual((hit2 or {}).get("id"), "qwen4-moe")

    def test_arch_gate_is_off_by_default(self):
        profiles = G.load_profiles()
        hit, _ = G.profile_match("Qwen4-35B-A3B-UD-Q4_K_XL", profiles)
        self.assertEqual((hit or {}).get("id"), "qwen4-moe")


if __name__ == "__main__":
    unittest.main(verbosity=2)
