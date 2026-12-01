#!/usr/bin/env python3
"""router_knobs.py - read / validate / change ONE Router-level flag in a llama.cpp router .bat.

WHY THIS EXISTS
    Flags like --sleep-idle-seconds, --load-mode, -t, -np and --models-max belong to the
    **Router process**, not to a model preset. The Router merges its own CLI args on top of
    every preset (`preset.merge(base_preset)` inside server-models.cpp), so the precedence is

        Router CLI  >  [section]  >  [*]

    which means writing them into preset-overrides.json or models-config.ini is silently
    dead. The only source of truth is the launcher .bat - and editing a .bat by hand is
    where people break it (wrong EOL, dropped ` ^` continuation, two copies of the flag).

WHAT IT GUARANTEES
    * refuses non-ASCII files (a .bat must stay ASCII/GBK-free after a codepage change)
    * preserves the file's own EOL style (CRLF stays CRLF; LF is not "helpfully" converted)
    * changes exactly one line, keeping its indentation and trailing ` ^`
    * if the flag is missing, inserts it after --load-mode (else before --metrics/--timeout)
    * asserts the flag occurs EXACTLY ONCE after writing, otherwise aborts without writing
    * no-op when the value is already the same (no write, no backup churn)
    * backup first, unique filename even for two writes in the same second
    * keeps a `REM ... [router-knobs] k=v ...` marker line in sync, when present
      (otherwise the comment keeps claiming the old number - a real trap)

USAGE
    python router_knobs.py --bat <models-config.bat> --list [--json]
    python router_knobs.py --bat ... --plan sleep-idle-seconds 1800
    python router_knobs.py --bat ... --set  sleep-idle-seconds 1800 [--yes]
    python router_knobs.py --bat ... --set  load-mode mmap --yes
    python router_knobs.py --bat ... --list --any-key threads      # show a flag outside the table

EXIT CODES
    0 ok (including a no-op)  |  1 validation / write error  |  2 usage error

Pure stdlib (Python 3.8+). No llama.cpp dependency: works on any router .bat.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import sys
import textwrap

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# ---------------------------------------------------------------------------
# The knob table. `kind` is "int" or "choice:a,b".
# `lo`/`hi` are inclusive bounds for ints; `help` is printed verbatim.
# Only flags that really belong to the Router process are listed - anything that
# is per-model belongs in the preset (and is rejected by name below).
# ---------------------------------------------------------------------------
KNOBS = [
    dict(key="sleep-idle-seconds", kind="int", lo=-1, hi=86400, label="idle unload seconds",
         help="-1 = never unload (stay resident); 0 = unload after every request; "
              "measured 900 -> VRAM 134 MiB / working set 0.86 GiB when idle, "
              "wake-up reload ~24 s"),
    dict(key="load-mode", kind="choice", choices=["none", "mmap"], label="weight load mode",
         help="none = read into RAM up front (prefill ~897 t/s on a 35B-A3B MoE); "
              "mmap = page on demand (working set 11.9 GiB) but prefill ~242 t/s (-73%). "
              "Only use mmap when other memory hogs must coexist. "
              "mmap + tensor overrides (--n-cpu-moe) also prints a warning."),
    dict(key="models-max", kind="int", lo=1, hi=8, label="resident models",
         help="router mode: how many models may stay loaded at once. 1 on a 16 GB card."),
    dict(key="parallel", kind="int", lo=1, hi=16, label="slots",
         aliases=["-np"],
         help="per-model slots; np>1 with MTP can exceed a 16 GB card (see the "
              "concurrency report: np+MTP needs its own A/B)."),
    dict(key="threads", kind="int", lo=1, hi=64, label="cpu threads",
         aliases=["-t"],
         help="physical cores, not logical threads; pinning with --cpu-range was "
              "-9.5% on a 24-core part."),
    dict(key="timeout", kind="int", lo=0, hi=86400, label="request timeout",
         help="seconds; long prefill on a 262K context needs a generous value."),
    dict(key="fit", kind="choice", choices=["on", "off"], label="auto layer split",
         help="on = let --fit pick the split; it is a no-op next to --n-cpu-moe "
              "(FND-066) but harmless, and its verdict line is a health indicator."),
    dict(key="fit-ctx", kind="int", lo=1024, hi=1048576, label="fit min ctx",
         help="minimum context --fit must satisfy. Does not shrink a preset's own ctx."),
]

PER_MODEL_HINT = (
    "these are per-model and belong in the preset (ini/preset-overrides), not the bat: "
    "ctx-size/batch-size/ubatch-size/n-cpu-moe/n-gpu-layers/cache-type-k/cache-type-v/"
    "spec-type/spec-draft-n-max/spec-draft-n-ubatch/image-max-tokens/reasoning-budget")

KNOB_BY_KEY = {k["key"]: k for k in KNOBS}


# ---------------------------------------------------------------------------
# byte-level file access
# ---------------------------------------------------------------------------
def read_bat(path):
    """(lines, eol) or (None, reason). ASCII-strict, EOL-preserving."""
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except OSError as exc:
        return None, "cannot read {}: {}".format(path, exc)
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError as exc:
        return None, ("{} is not pure ASCII (byte {}, offset {}). A .bat that was "
                      "re-saved as UTF-8 will make cmd.exe mis-parse it - fix the "
                      "encoding first".format(path, exc.object[exc.start], exc.start))
    eol = "\r\n" if "\r\n" in text else "\n"
    return text.split(eol), eol


def flag_re(key):
    """Match `--key value`, honouring the knob's short alias (`-t`, `-np`, ...)."""
    spellings = ["--" + key]
    kn = KNOB_BY_KEY.get(key) or {}
    spellings += kn.get("aliases") or []
    alts = "|".join(re.escape(s) for s in spellings)
    return re.compile(r"^(?P<indent>\s*)(?P<flag>" + alts + r")(?![\w-])"
                      r"(?:\s+(?P<val>[^\s^]+))?(?P<tail>\s*\^)?\s*$")


def knob_value(lines, key):
    """Current value string of one flag, or None when the flag is absent."""
    pat = flag_re(key)
    for ln in lines:
        m = pat.match(ln)
        if m:
            return m.group("val")
    return None


def count_flag(text, key):
    """How many lines carry this flag in any accepted spelling."""
    pat = flag_re(key)
    return sum(1 for ln in text.splitlines() if pat.match(ln))


def flag_present(text, key):
    return count_flag(text, key) > 0


def marker_pairs(text):
    """Parse `REM ... [router-knobs] k=v k2=v2` into an ordered dict, or {}."""
    m = re.search(r"(?m)^(REM\b.*?)(\[router-knobs\]\s*)"
                  r"([\w-]+=\S+(?:\s+[\w-]+=\S+)*)\s*$", text)
    if not m:
        return {}
    return dict(re.findall(r"([\w-]+)=(\S+)", m.group(3)))


# ---------------------------------------------------------------------------
# plan / apply
# ---------------------------------------------------------------------------
def plan_change(bat, key, raw):
    """Validate one change. Returns (plan, error); never touches the file."""
    lines, eol_or_reason = read_bat(bat)
    if lines is None:
        return None, {"code": "bat_unreadable", "message": eol_or_reason}
    kn = KNOB_BY_KEY.get(key)
    if kn is None:
        return None, {"code": "key_unknown",
                      "message": "not a Router-level knob: {}".format(key),
                      "hint": "known: " + " / ".join(k["key"] for k in KNOBS)
                              + " | " + PER_MODEL_HINT}
    old = knob_value(lines, key)
    warnings = []
    if kn["kind"] == "choice":
        value = str(raw or "").strip().lower()
        if value not in kn["choices"]:
            return None, {"code": "invalid_value",
                          "message": "{} accepts {}".format(key, " / ".join(kn["choices"])),
                          "hint": kn["help"]}
        if key == "load-mode" and value == "mmap":
            warnings.append("mmap + --n-cpu-moe measured prefill 897 -> 242 t/s (-73%) "
                            "with decode unchanged. Only for a real memory squeeze.")
    else:
        text = str(raw if raw is not None else "").strip()
        if not re.fullmatch(r"-?\d+", text):
            return None, {"code": "not_integer",
                          "message": "expected an integer, got {!r}".format(text),
                          "hint": "{}: {}".format(key, kn["help"])}
        value = int(text)
        if not (kn["lo"] <= value <= kn["hi"]):
            return None, {"code": "out_of_range",
                          "message": "{} must be {}-{} (got {})".format(
                              key, kn["lo"], kn["hi"], value),
                          "hint": kn["help"]}
        if key == "sleep-idle-seconds":
            if value == 0:
                warnings.append("0 unloads after every request: nearly every turn pays "
                                "the ~24 s reload. Only sensible for very low traffic.")
            elif value == -1:
                warnings.append("-1 keeps the model resident: RAM stays at ~29.5 GiB "
                                "working set / 45.8 GiB commit on this class of config.")
            elif value > 7200:
                warnings.append(">7200 s behaves like 'stay resident' for most days.")
    if old is not None and str(old) == str(value):
        warnings.append("already set to this value - nothing will change")
    return {"ok": True, "bat": os.path.abspath(bat), "key": key,
            "label": kn["label"], "old": old, "new": value,
            "changed": str(old) != str(value), "warnings": warnings,
            "help": kn["help"]}, None


def apply_change(bat, plan, backup_dir=None):
    """Surgically rewrite one flag. Returns backup path, or None for a no-op."""
    lines, eol = read_bat(bat)
    if lines is None:
        raise RuntimeError(eol)          # eol carries the refusal reason here
    key, new = plan["key"], str(plan["new"])
    pat = flag_re(key)
    hit = None
    for i, ln in enumerate(lines):
        m = pat.match(ln)
        if m:
            hit = i
            lines[i] = "{indent}{flag} {val}{tail}".format(
                indent=m.group("indent") or "  ", flag=m.group("flag"), val=new,
                tail=m.group("tail") or " ^")
            break
    if hit is None:
        anchor = None
        for i, ln in enumerate(lines):
            if re.match(r"^\s*--load-mode(\s|$)", ln):
                anchor = i + 1
                break
        if anchor is None:
            for i, ln in enumerate(lines):
                if re.match(r"^\s*(--metrics|--timeout)(\s|$)", ln):
                    anchor = i
                    break
        if anchor is None:
            raise RuntimeError("no anchor to insert near (need --load-mode or "
                               "--metrics/--timeout)")
        lines.insert(anchor, "  --{} {} ^".format(key, new))

    text = eol.join(lines)
    n = count_flag(text, key)
    if n != 1:
        raise RuntimeError("after edit --{} appears {} times (expected 1); nothing "
                           "written".format(key, n))

    pairs = marker_pairs(text)
    if pairs:
        pairs[key] = new
        ordered = [k["key"] for k in KNOBS if k["key"] in pairs]
        ordered += [k for k in pairs if k not in ordered]
        m = re.search(r"(?m)^(REM\b.*?)(\[router-knobs\]\s*)"
                      r"([\w-]+=\S+(?:\s+[\w-]+=\S+)*)\s*$", text)
        new_pairs = " ".join("{}={}".format(k, pairs[k]) for k in ordered)
        text = text[:m.start(3)] + new_pairs + text[m.end(3):]

    new_bytes = text.encode("ascii")
    with open(bat, "rb") as f:
        orig_bytes = f.read()
    if new_bytes == orig_bytes:
        plan["backup"] = None
        return None

    bdir = backup_dir or os.path.join(os.path.dirname(os.path.abspath(bat)), "backup")
    os.makedirs(bdir, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    base = os.path.splitext(os.path.basename(bat))[0]
    bak = os.path.join(bdir, "{}.bak-{}".format(base, stamp))
    suffix = 0
    while os.path.exists(bak):
        suffix += 1
        bak = os.path.join(bdir, "{}.bak-{}-{}".format(base, stamp, suffix))
    shutil.copy2(bat, bak)
    with open(bat, "wb") as f:
        f.write(new_bytes)
    plan["backup"] = bak
    return bak


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def cmd_list(a):
    lines, reason = read_bat(a.bat)
    if lines is None:
        print("[X] " + reason)
        return 1
    rows = []
    keys = [k["key"] for k in KNOBS] if not a.any_key else [a.any_key]
    for key in keys:
        kn = KNOB_BY_KEY.get(key, {})
        rows.append({"key": key, "label": kn.get("label", "-"),
                     "kind": kn.get("kind", "int"),
                     "help": kn.get("help", "(outside the built-in table)"),
                     "value": knob_value(lines, key)})
    if a.json:
        print(json.dumps({"ok": True, "bat": os.path.abspath(a.bat),
                          "eol": "CRLF" if ("\r\n" in open(a.bat, "rb").read()
                                            .decode("ascii", "replace")) else "LF",
                          "knobs": rows}, ensure_ascii=False))
        return 0
    print("Router-level flags in {}".format(os.path.abspath(a.bat)))
    width = max(len(r["key"]) for r in rows) + 2
    for r in rows:
        print("  {:<{w}} {}".format(
            r["key"],
            "unset" if r["value"] is None else r["value"], w=width))
        for line in textwrap.wrap(r["help"], 72):
            print("  {:<{w}} {}".format("", line, w=width))
    print("  (per-model flags belong in the preset, not here; "
          "edit presets instead)")
    return 0


def cmd_change(a, write):
    plan, err = plan_change(a.bat, a.key, a.value)
    if err:
        if a.json:
            print(json.dumps({"ok": False, "key": a.key, "error": err},
                             ensure_ascii=False))
        else:
            print("[X] " + err["message"])
            if err.get("hint"):
                print("    " + err["hint"])
        return 1
    payload = {"ok": True, "command": "set" if write else "plan", "wrote": False,
               **plan}
    if write:
        if not a.yes:
            print("[X] writing needs --yes (run --plan first)")
            return 1
        try:
            bak = apply_change(a.bat, plan, a.backup_dir)
        except Exception as exc:
            if a.json:
                print(json.dumps({"ok": False, "key": a.key,
                                  "error": {"code": "write_failed",
                                            "message": str(exc)}},
                                 ensure_ascii=False))
            else:
                print("[X] write failed: {}".format(exc))
            return 1
        payload["wrote"] = bak is not None
        payload["backup"] = bak
        if bak is None:
            payload["note"] = "content unchanged - nothing written"
    if a.json:
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    print("  {}  {} -> {}".format(plan["key"], plan["old"], plan["new"]))
    for w in plan["warnings"]:
        print("  [!] " + w)
    if payload["wrote"]:
        print("  [OK] wrote {} (backup {})".format(a.bat, payload["backup"]))
        print("       restart the Router for this to take effect; verify the rendered "
              "argv, do not just read the file.")
    else:
        print("  (no file was changed)")
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(
        prog="router_knobs",
        description="Read / validate / change one Router-level flag in a llama.cpp "
                    "router .bat, preserving EOL and asserting a single occurrence.")
    p.add_argument("--bat", required=True, help="path to the router launcher .bat")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--list", action="store_true", help="show current values")
    g.add_argument("--plan", nargs=2, metavar=("KEY", "VALUE"),
                   help="validate only, never writes")
    g.add_argument("--set", nargs=2, metavar=("KEY", "VALUE"),
                   help="validate and write (needs --yes)")
    p.add_argument("--any-key", dest="any_key", default=None,
                   help="with --list: also show a flag outside the built-in table")
    p.add_argument("--yes", action="store_true", help="confirm the write")
    p.add_argument("--backup-dir", dest="backup_dir", default=None,
                   help="where to put the timestamped backup (default: <bat dir>/backup)")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    a = p.parse_args(argv)
    if a.list:
        return cmd_list(a)
    a.key, a.value = a.plan or a.set
    return cmd_change(a, write=bool(a.set))


if __name__ == "__main__":
    sys.exit(main())
