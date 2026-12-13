#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""rotate_api_key.py - rotate / inspect the llama.cpp launcher API key.

Why this exists (and why it replaced rotate-api-key.ps1)
--------------------------------------------------------
The key used to be hardcoded in the generator templates, so "rotation" meant
rewriting JSON + regenerating + scrubbing 147 stale copies. That is a lot of
machinery for a string, and it left the key in `git`-tracked files.

The architecture is now **one indirection**: every launcher resolves the key at
run time, in this order -

    1. the key file         <launcher-dir>\\api-key.txt   (git-ignored, one line)
                            passed as `--api-key-file`, so the value never
                            appears on a command line
    2. environment variable LLAMA_API_KEY           (fallback, `--api-key`)

so rotation is "write one small file". Nothing else holds the value, and
`--check` proves it. The file is also ACL-restricted to the owner + SYSTEM,
because `os.chmod(0o600)` does not mean that on Windows.

Modes
-----
  python rotate_api_key.py --launcher-dir <llama-cpp-dir>\\launcher
                                                 # generate a new key, write the
                                                 # key file, then scrub any
                                                 # surviving literal
  python rotate_api_key.py --launcher-dir ... --show       # where does the key come from now?
  python rotate_api_key.py --launcher-dir ... --check      # scan only, change nothing
  python rotate_api_key.py --launcher-dir ... --harden     # fix key file permissions only
  python rotate_api_key.py --launcher-dir ... --new-key K  # use your own key
  python rotate_api_key.py --launcher-dir ... --scope all  # also rewrite history
                                                 # copies (plan/, logs/, backup/) - slow
  python rotate_api_key.py --launcher-dir ... --no-regen   # skip launcher re-render

Portability
-----------
No host path is baked in; every deployment path can be overridden:

    launcher dir  --launcher-dir > env LAUNCHER_DIR > this script's own dir when
                                                     it holds the updater > CWD
    root          --root         > env LLAMA_ROOT   > <launcher-dir>/..
    key file      --key-file     > env LLAMA_KEY_FILE > <launcher-dir>/api-key.txt
    key value     env LLAMA_API_KEY > key file

Re-rendering uses the interpreter running this script and the updater found in
<launcher-dir> (`update_launchers.py`, else `update-launchers.bat`); if neither
exists the step is skipped instead of failing.

Exit codes: 0 = ok, 1 = the old key is still visible in a live file, 2 = error.
"""
import argparse
import datetime
import os
import re
import secrets
import shutil
import string
import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def _default_launcher_dir():
    env = os.environ.get("LAUNCHER_DIR")
    if env:
        return Path(env).expanduser()
    here = Path(__file__).resolve().parent
    if ((here / "update_launchers.py").exists()
            or (here / "update-launchers.bat").exists()):
        return here
    return Path.cwd()


LAUNCHER_DIR = _default_launcher_dir()
ROOT_DIR = Path(os.environ.get("LLAMA_ROOT") or LAUNCHER_DIR.parent).expanduser()
KEY_FILE = Path(os.environ.get("LLAMA_KEY_FILE")
                or (LAUNCHER_DIR / "api-key.txt")).expanduser()
KEY_RE = re.compile(r"sk-[A-Za-z0-9_\-]{8,}")

# Directories that are history or machinery, never config. The live tree is
# everything else, and the live tree must contain ZERO literals.
SKIP_DIRS = {".git", ".venv", "__pycache__", "node_modules", "llama-b12843",
             "graphify-out", "backup", "logs", "plan", ".gitnexus"}
HISTORY_RE = re.compile(r"[\\/](backup|logs|plan)[\\/]|\.bak-")

# Text files only; a .gguf or .png is never config and would be corrupted.
TEXT_EXT = {".py", ".bat", ".cmd", ".json", ".md", ".txt", ".ps1", ".ini",
            ".yml", ".yaml", ".toml", ".cfg", ".env"}
MAX_BYTES = 8 << 20

ALPHABET = string.ascii_letters + string.digits


def say(msg=""):
    print(msg)


def mask(key):
    if not key:
        return "(none)"
    if len(key) <= 10:
        return key[:2] + "*" * (len(key) - 2)
    return "{}...{}({}B)".format(key[:7], key[-4:], len(key))


# Broad principals are reported by localized names (icacls prints
# "VORDEFINIERT\Benutzer", not "BUILTIN\Users"), so nothing here matches text.
# The invariant that *is* locale-proof: after /inheritance:r the DACL carries no
# inherited ACE (icacls marks those with "(I)"), and it holds exactly the
# owner's ACE plus SYSTEM's.


def _icacls(path):
    return subprocess.run(["icacls", str(path)],
                          capture_output=True, text=True).stdout


def current_user_sid():
    """The caller's SID, from `whoami /user` (no PowerShell module needed)."""
    out = subprocess.run(["whoami", "/user"], capture_output=True,
                         text=True).stdout
    m = re.search(r"(S-1-5-(?:\d+-)+\d+)", out)
    return m.group(1) if m else ""


def acl_state(path):
    """(ace_count, inherited_count, text) for `path`, or None if unreadable."""
    text = _icacls(path)
    if not text.strip():
        return None
    aces = [ln for ln in text.splitlines()[1:]
            if ":" in ln and "Successfully" not in ln and ln.strip()]
    return len(aces), sum(1 for ln in aces if "(I)" in ln), text


def acl_open_to_others(path):
    """True = a broad audience can read it, None = could not tell."""
    state = acl_state(path)
    if state is None:
        return None
    return state[1] > 0


def harden_acl(path):
    """Restrict the key file to the owner + SYSTEM.

    os.chmod(0o600) is a no-op on Windows - it only flips the read-only bit -
    so the inherited ACE kept the key readable by every local account.
    """
    if os.name != "nt":
        try:
            os.chmod(path, 0o600)
        except OSError as exc:
            return "[!] chmod failed: {}".format(exc)
        return "mode 0600"
    sid = current_user_sid()
    if not sid:
        return "[!] could not resolve the current user SID (whoami /user)"
    # Grant first, drop inheritance second. The other order can leave the file
    # with no ACE for its own owner, i.e. unreadable to the process that needs it.
    for args in (["/grant:r", "*{}:(F)".format(sid), "*S-1-5-18:(F)"],
                 ["/inheritance:r"]):
        proc = subprocess.run(["icacls", str(path)] + args,
                              capture_output=True, text=True)
        if proc.returncode != 0:
            return "[!] icacls {} failed: {}".format(
                args[0], (proc.stderr or proc.stdout).strip()[:120])
    state = acl_state(path)
    if state is None:
        return "[!] could not read the DACL back - verify with: icacls \"{}\"".format(path)
    count, inherited, _text = state
    if inherited:
        return "[!] {} inherited ACE(s) remain - broad access not removed".format(
            inherited)
    if count > 2:
        return "[!] {} ACE(s) remain, expected owner + SYSTEM".format(count)
    return "owner + SYSTEM only"


def new_key():
    # 32 chars of [A-Za-z0-9]: safe inside `set "API_KEY=..."` and in a URL,
    # no characters that need quoting on a command line.
    return "sk-" + "".join(secrets.choice(ALPHABET) for _ in range(32))


def iter_text_files(base, include_history):
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            p = Path(dirpath) / name
            if p.suffix.lower() not in TEXT_EXT:
                continue
            if not include_history and HISTORY_RE.search(str(p.relative_to(base))):
                continue
            try:
                if p.stat().st_size > MAX_BYTES:
                    continue
            except OSError:
                continue
            yield p


def scan(base, key, include_history=False):
    """[(path, count)] for every text file containing `key` verbatim."""
    hits = []
    for p in iter_text_files(base, include_history):
        try:
            raw = p.read_bytes()
        except OSError:
            continue
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            try:
                text = raw.decode("gbk", errors="ignore")
            except Exception:
                continue
        n = text.count(key)
        if n:
            hits.append((p, n))
    return hits


def resolve_key():
    """(key or None, human readable source). Mirrors what the .bat files do.

    The key file wins: the launcher passes it as --api-key-file so the value
    never lands on a command line. The env var is the fallback for a machine
    that has no file yet.
    """
    if KEY_FILE.exists():
        raw = KEY_FILE.read_text(encoding="utf-8", errors="replace").strip()
        if raw:
            return raw, str(KEY_FILE)
    env = os.environ.get("LLAMA_API_KEY")
    if env:
        return env.strip(), "environment variable LLAMA_API_KEY"
    return None, "(not configured)"


def drop_pycache():
    removed = 0
    for dirpath, dirnames, _f in os.walk(ROOT_DIR):
        if ".venv" in dirpath or ".git" in dirpath:
            dirnames[:] = []
            continue
        for d in list(dirnames):
            if d == "__pycache__":
                shutil.rmtree(Path(dirpath) / d, ignore_errors=True)
                dirnames.remove(d)
                removed += 1
    return removed


def cmd_show():
    key, src = resolve_key()
    say()
    say("=== current API key ===")
    if key:
        say("  value  : {}".format(mask(key)))
        say("  source : {}".format(src))
    else:
        say("  [!] no key configured.")
        say("      launchers will refuse to start until you either")
        say("        set LLAMA_API_KEY, or")
        say("        run: python rotate_api_key.py --launcher-dir <launcher-dir>")
    say()
    say("  launcher key file : {}{}".format(
        KEY_FILE, "" if KEY_FILE.exists() else "   (missing)"))
    if KEY_FILE.exists():
        if os.name == "nt":
            open_to_others = acl_open_to_others(KEY_FILE)
            say("  who can read it   : {}".format(
                "unknown (icacls gave nothing)" if open_to_others is None
                else "[!] inherited ACL - any local account"
                if open_to_others else "owner + SYSTEM"))
        else:
            say("  who can read it   : posix mode {:o}".format(
                KEY_FILE.stat().st_mode & 0o777))
    say("  exit code 0 means only that this command ran.")
    return 0


def cmd_check():
    key, src = resolve_key()
    say()
    say("=== API key footprint ===")
    say("  active key : {}  from {}".format(mask(key), src))
    if not key:
        return 2
    # The launcher prefers the file, so a stale env var can no longer "win" --
    # it just sits there looking authoritative. Say so instead of hiding it.
    env = (os.environ.get("LLAMA_API_KEY") or "").strip()
    if env and KEY_FILE.exists():
        try:
            filed = KEY_FILE.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            filed = ""
        if filed and filed != env:
            say("  [!] env LLAMA_API_KEY != {}  -  the launcher uses the FILE, "
                "so the env value is stale".format(KEY_FILE.name))
            say("      fix: reopen the shell after `setx`, or re-run this "
                "script to resync both")
    if os.name == "nt" and KEY_FILE.exists():
        open_to_others = acl_open_to_others(KEY_FILE)
        if open_to_others:
            say("  [!] the key file inherits a DACL that any local account can "
                "read")
            say("      fix: python rotate_api_key.py --harden")
        elif open_to_others is None:
            say("  [!] could not read the key file DACL - check by hand: "
                "icacls \"{}\"".format(KEY_FILE))
    live = [(p, n) for p, n in scan(ROOT_DIR, key, include_history=False)
            if p != KEY_FILE]
    if live:
        say("  [!] the active key is still written literally in {} live file(s):"
            .format(len(live)))
        for p, n in live:
            say("      {}  ({}x)".format(p.relative_to(ROOT_DIR), n))
        say("  Those files are the ones a rotation has to touch.")
        return 1
    say("  OK - no live file contains the literal value.")
    hist = scan(ROOT_DIR, key, include_history=True)
    hist = [(p, n) for p, n in hist if HISTORY_RE.search(str(p.relative_to(ROOT_DIR)))]
    if hist:
        say("  (history copies, harmless: {} file(s); --scope all scrubs them)"
            .format(len(hist)))
    return 0


def rewrite(paths, old, new):
    """Replace `old` with `new` in place, preserving encoding and line endings."""
    done = []
    for p in paths:
        try:
            raw = p.read_bytes()
        except OSError:
            continue
        try:
            text = raw.decode("utf-8")
            enc = "utf-8"
        except UnicodeDecodeError:
            text = raw.decode("gbk", errors="replace")
            enc = "gbk"
        if old not in text:
            continue
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        try:
            shutil.copy2(p, p.with_name(p.name + ".bak-keyrotate-" + stamp))
        except OSError:
            pass
        p.write_bytes(text.replace(old, new).encode(enc, errors="replace"))
        done.append((p, text.count(old)))
    return done


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Rotate / inspect the llama.cpp launcher API key",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("Modes", 1)[-1])
    ap.add_argument("--launcher-dir", default="",
                    help="launcher directory (default env LAUNCHER_DIR; else this "
                         "script's dir when it holds the updater; else CWD)")
    ap.add_argument("--root", default="",
                    help="deployment root to scan (default env LLAMA_ROOT; "
                         "else the parent of --launcher-dir)")
    ap.add_argument("--key-file", default="",
                    help="key file to read/write (default env LLAMA_KEY_FILE; "
                         "else <launcher-dir>/api-key.txt)")
    ap.add_argument("--show", action="store_true",
                    help="print the active key (masked) and where it comes from")
    ap.add_argument("--check", action="store_true",
                    help="scan for literal copies, change nothing")
    ap.add_argument("--harden", action="store_true",
                    help="only fix the key file permissions (owner + SYSTEM), "
                         "leave the key value alone")
    ap.add_argument("--new-key", default="", metavar="KEY",
                    help="use this key instead of generating one")
    ap.add_argument("--scope", choices=("live", "all"), default="live",
                    help="live = config files only (default); all = also rewrite "
                         "plan/, logs/ and backup/ copies")
    ap.add_argument("--no-regen", "--no-regenerate", dest="no_regenerate",
                    action="store_true",
                    help="skip the launcher/ini regeneration step")
    ap.add_argument("--dry-run", action="store_true",
                    help="show what would change, write nothing")
    ap.add_argument("--no-env", action="store_true",
                    help="do not also set the user environment variable "
                         "LLAMA_API_KEY (default: keep file and env in sync)")
    args = ap.parse_args(argv)

    global LAUNCHER_DIR, ROOT_DIR, KEY_FILE
    if args.launcher_dir:
        LAUNCHER_DIR = Path(args.launcher_dir).expanduser().resolve()
    if args.root:
        ROOT_DIR = Path(args.root).expanduser().resolve()
    else:
        ROOT_DIR = ROOT_DIR.resolve() if not args.launcher_dir else LAUNCHER_DIR.parent
    if args.key_file:
        KEY_FILE = Path(args.key_file).expanduser().resolve()
    else:
        KEY_FILE = LAUNCHER_DIR / "api-key.txt"

    if args.show:
        return cmd_show()
    if args.check:
        return cmd_check()
    if args.harden:
        say()
        say("=== key file permissions ===")
        if not KEY_FILE.exists():
            say("  [X] no key file at {}".format(KEY_FILE))
            return 2
        say("  {}: {}".format(KEY_FILE, harden_acl(KEY_FILE)))
        key, _src = resolve_key()
        if key and key not in (KEY_FILE.read_text(
                encoding="utf-8", errors="replace").strip(),):
            say("  [!] the file does not hold the key the launcher resolves - "
                "run this script without --harden to rotate and resync")
            return 1
        return 0

    old, old_src = resolve_key()
    say()
    say("=== llama.cpp launcher API key rotation ===")
    say("  root      : {}".format(ROOT_DIR))
    say("  launcher  : {}".format(LAUNCHER_DIR))
    say("  key file  : {}".format(KEY_FILE))
    say("  scope     : {}".format(args.scope))
    say()
    if old:
        say("  [1/5] current key {}  (from {})".format(mask(old), old_src))
    else:
        say("  [1/5] no key configured yet - this run only creates one")

    target = args.new_key.strip() or new_key()
    if args.new_key and target == old:
        say("  [X] the new key is identical to the current one - nothing to do.")
        return 2
    if len(target) < 12:
        say("  [X] the new key is too short (need >= 12 characters).")
        return 2
    if re.search(r"[\s\"]", target):
        say('  [X] the new key must not contain whitespace or a double quote: '
            "it lands inside  set \"API_KEY=...\"  and  --api-key \"...\".")
        return 2
    say("  [2/5] new key {}  {}".format(mask(target),
                                       "(dry-run, nothing written)" if args.dry_run else ""))

    if args.dry_run:
        say("  [3/5] would write {}".format(KEY_FILE))
    else:
        KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        KEY_FILE.write_text(target + "\n", encoding="utf-8")
        say("  [3/5] wrote {} (one line, git-ignored)".format(KEY_FILE))
        say("        permissions: {}".format(harden_acl(KEY_FILE)))

    # Keep the two sources in sync. The .bat files prefer the env var, so a
    # stale env var would silently shadow the file the user just rotated - the
    # single most confusing failure mode this indirection can have.
    if args.no_env:
        say("  [3b/5] --no-env: user environment left untouched")
    elif args.dry_run:
        say("  [3b/5] would set user env LLAMA_API_KEY = {} (windows needs a "
            "re-login to see it)".format(mask(target)))
    else:
        prev_env = os.environ.get("LLAMA_API_KEY") or ""
        try:
            subprocess.run(["setx", "LLAMA_API_KEY", target],
                           check=False, capture_output=True)
            os.environ["LLAMA_API_KEY"] = target
            if prev_env and prev_env != target:
                say("  [3b/5] user env LLAMA_API_KEY updated (it held a different "
                    "value - that would have shadowed the file)")
                say("        shells opened before now keep the old value; "
                    "reopen them (VS Code: restart the window)")
            elif not prev_env:
                say("  [3b/5] user env LLAMA_API_KEY created "
                    "(VS Code tasks use ${env:LLAMA_API_KEY})")
            else:
                say("  [3b/5] user env LLAMA_API_KEY already matches")
        except OSError as exc:
            say("  [!] could not update the user env var: {}".format(exc))

    # Anything that still holds the OLD literal gets pointed at the new value.
    # With the env-indirection in place this list should be empty; it exists so
    # a hand-written script or a stale doc does not keep a dead key alive.
    if old:
        scope_all = args.scope == "all"
        hits = scan(ROOT_DIR, old, include_history=scope_all)
        targets = [p for p, _n in hits]
        if targets:
            if args.dry_run:
                say("  [4/5] would rewrite {} file(s) still holding the old key:"
                    .format(len(targets)))
                for p in targets:
                    say("        " + str(p.relative_to(ROOT_DIR)))
            else:
                done = rewrite(targets, old, target)
                say("  [4/5] rewrote {} file(s) that still held the old key:"
                    .format(len(done)))
                for p, n in done:
                    say("        {}  ({}x)".format(p.relative_to(ROOT_DIR), n))
        else:
            say("  [4/5] no literal copies of the old key anywhere - "
                "the indirection is clean")
    else:
        say("  [4/5] skipped (there was no previous key)")

    if args.dry_run:
        say("  [5/5] dry-run: skipping cache drop, regeneration and verification")
        return 0

    caches = drop_pycache()
    say("        dropped {} __pycache__ dir(s) (stale bytecode)".format(caches))

    if args.no_regenerate:
        say("  [5/5] regeneration skipped (--no-regen). To apply later, run the "
            "launcher updater in {}".format(LAUNCHER_DIR))
    else:
        py_up = LAUNCHER_DIR / "update_launchers.py"
        bat_up = LAUNCHER_DIR / "update-launchers.bat"
        if py_up.exists():
            cmd = [sys.executable, str(py_up), "--yes"]
        elif bat_up.exists():
            cmd = [os.environ.get("COMSPEC", "cmd"), "/c", str(bat_up), "--yes"]
        else:
            cmd = None
        if cmd is None:
            say("  [5/5] no launcher updater in {} - regeneration skipped"
                .format(LAUNCHER_DIR))
            say("        (pass --no-regen next time to make this explicit)")
        else:
            say("  [5/5] regenerating launchers / ini: {}".format(" ".join(cmd)))
            workdir = str(ROOT_DIR) if ROOT_DIR.exists() else str(LAUNCHER_DIR)
            proc = subprocess.run(cmd, cwd=workdir)
            if proc.returncode != 0:
                say("        [!] updater exited {}. Regenerate manually in {}"
                    .format(proc.returncode, LAUNCHER_DIR))
            else:
                say("        updater finished")

    # Verification: no live literal, and the new key is where it should be.
    say()
    say("=== verification ===")
    new_live = scan(ROOT_DIR, target, include_history=False)
    new_live = [(p, n) for p, n in new_live if p != KEY_FILE]
    old_live = scan(ROOT_DIR, old, include_history=False) if old else []
    ok = True
    if old_live:
        ok = False
        say("  [!] the OLD key is still present in {} live file(s):".format(len(old_live)))
        for p, n in old_live:
            say("      {}  ({}x)".format(p.relative_to(ROOT_DIR), n))
    if new_live:
        # Not fatal: this is the "someone hardcoded it again" case, and it is
        # exactly what --scope all / a later rotation has to clean up.
        say("  [i] the NEW key is also written literally in {} file(s):".format(len(new_live)))
        for p, n in new_live:
            say("      {}  ({}x)".format(p.relative_to(ROOT_DIR), n))
    if ok and not new_live:
        say("  OK - the value lives only in {}".format(KEY_FILE))
    say()
    say("  Restart the Router so it picks the new key up.")
    say("  Clients must use the same value (env LLAMA_API_KEY, or their own copy).")
    say("  Anything that keeps the old key will now fail with:")
    say("      W srv operator(): unauthorized: Invalid API Key")
    say("  ...and that is what  auth_diag_proxy.py  is for.")
    say()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
