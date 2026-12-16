#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Portability gates for the two ops scripts shipped in scripts/.

These two scripts are meant to work on a stranger's machine with nothing but
`--root` / `--key-file` / `--log-file` / `--no-regen`. The gates below are the
ones that fail when a host path or an implicit dependency sneaks back in.

Run:  python scripts/tests/test_portable_scripts.py
"""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SCRIPTS))

SCRIPTS_UNDER_TEST = ("auth_diag_proxy.py", "rotate_api_key.py")
CLEAN_ENV = ("LLAMA_API_KEY", "LLAMA_ROOT", "LLAMA_KEY_FILE", "LLAMA_LOG_FILE",
             "LAUNCHER_DIR")


def run(script, *args, cwd=None, env=None):
    p = subprocess.run([sys.executable, str(SCRIPTS / script)] + list(args),
                       cwd=cwd, env=env, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=60)
    out = p.stdout.decode("utf-8", "replace")
    err = p.stderr.decode("utf-8", "replace")
    return p.returncode, out, err


def clean_env():
    return {k: v for k, v in os.environ.items() if k not in CLEAN_ENV}


class TestPortableScripts(unittest.TestCase):
    def test_no_host_absolute_paths(self):
        """A drive-letter path in the source would be someone's machine."""
        for name in SCRIPTS_UNDER_TEST:
            text = (SCRIPTS / name).read_text(encoding="utf-8")
            hit = re.search(r"(?<![A-Za-z0-9_])[A-Za-z]:\\", text)
            self.assertIsNone(hit, "{} carries a host path: {!r}".format(
                name, hit.group(0) if hit else ""))

    def test_help_runs_from_foreign_cwd(self):
        with tempfile.TemporaryDirectory() as td:
            for name in SCRIPTS_UNDER_TEST:
                rc, out, err = run(name, "--help", cwd=td, env=clean_env())
                self.assertEqual(rc, 0, "{} --help failed: {}".format(name, err))
                self.assertIn("usage", out.lower())

    def test_rotate_accepts_no_regen_alias(self):
        rc, out, _err = run("rotate_api_key.py", "--help", env=clean_env())
        self.assertEqual(rc, 0)
        self.assertIn("--no-regen", out)
        self.assertIn("--harden", out)

    def test_acl_detection_matches_reality(self):
        """The key file must not stay readable by the whole machine.

        os.chmod(0o600) is a no-op on Windows, so this pins the icacls path.
        A file that starts open must be seen as open and closed by --harden;
        if the parent folder already denies inheritance, at least the report
        and the harden must agree with each other.
        """
        import rotate_api_key as R
        if os.name != "nt":
            self.skipTest("Windows-only ACL path")
        probe = SCRIPTS / "_acl_probe_for_tests.txt"
        probe.write_text("x\n", encoding="utf-8")
        try:
            before = R.acl_open_to_others(probe)
            self.assertIn(before, (True, False))
            note = R.harden_acl(probe)
            self.assertFalse(note.startswith("[!"), note)
            self.assertFalse(R.acl_open_to_others(probe))
            # still readable by the process that needs it
            self.assertEqual(probe.read_text(encoding="utf-8"), "x\n")
        finally:
            probe.unlink()

    def test_classify_network_boundaries(self):
        import auth_diag_proxy as A
        nic_ips = A.OWN_IPS - A.LOOPBACK
        for ip, want in (
                ("127.0.0.1", "本机"),
                ("::1", "本机"),
                ("::ffff:127.0.0.1", "本机"),
                ("192.168.1.23", "局域网"),
                ("10.4.0.7", "局域网"),
                ("172.16.5.9", "局域网"),
                ("172.31.255.254", "局域网"),
                ("169.254.10.1", "局域网"),
                ("fd00::1234", "局域网"),
                ("fe80::1", "局域网"),
                ("172.32.0.1", "外网"),
                ("8.8.8.8", "外网"),
                ("2001:4860:4860::8888", "外网")):
            expect = "本机(网卡IP)" if ip in nic_ips else want
            self.assertEqual(A.classify(ip), expect, ip)

    def test_rotate_show_and_check_are_root_agnostic(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            launcher = root / "launcher"
            launcher.mkdir()
            key_file = launcher / "api-key.txt"
            key_file.write_text("sk-test-skill-123456\n", encoding="utf-8")
            env = clean_env()

            rc, out, err = run("rotate_api_key.py", "--launcher-dir", str(launcher),
                               "--root", str(root), "--show", cwd=td, env=env)
            self.assertEqual(rc, 0, err)
            self.assertIn("sk-test...3456(20B)", out)
            self.assertIn(str(key_file), out)

            rc, out, err = run("rotate_api_key.py", "--launcher-dir", str(launcher),
                               "--root", str(root), "--check", cwd=td, env=env)
            self.assertEqual(rc, 0, err)
            self.assertIn("no live file contains the literal value", out)

    def test_scan_resolves_relative_log_against_root(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "logs").mkdir()
            (root / "logs" / "router.log").write_text(
                "[7] srv operator(): unauthorized: Invalid API Key\n",
                encoding="utf-8")
            rc, out, err = run("auth_diag_proxy.py", "--root", str(root),
                               "--scan", "logs/router.log", cwd=td,
                               env=clean_env())
            self.assertEqual(rc, 0, err)
            self.assertIn("共 1 次鉴权失败", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
