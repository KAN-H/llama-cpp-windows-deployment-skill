#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MoE-cache A/B for a MoE GGUF served by llama-server (pure stdlib).

One prompt, one configuration, only `--moe-cache-mib` changes. Two things make
the result trustworthy where a single run does not:

  * a per-run peak sampler (nvidia-smi polled in a thread), because what this
    setting costs is a steady-state slowdown, not a single allocation spike;
  * the SAME list run twice in opposite order, so an ordering or warm-up effect
    cannot masquerade as a cache effect. On the measuring box the prefill
    numbers moved by ~50 t/s between rounds regardless of the setting - exactly
    the drift a one-pass benchmark would have blamed on the cache.

Everything is passed in; there are no baked-in paths.

Usage:
  python moecache_ab.py --server <llama-server.exe> --model <model.gguf> \\
      --prompt-file <corpus.txt> --out <dir> [--mmproj <mmproj.gguf>]

  python moecache_ab.py ... --configs c0:0,c3000:3000 --reverse
"""
import argparse
import json
import os
import subprocess
import threading
import time
import urllib.request


def gpu_used():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used",
             "--format=csv,noheader,nounits"], text=True, timeout=20)
        return int(out.strip().splitlines()[0])
    except Exception:
        return None


class Peak:
    """Poll used VRAM so short-lived allocations are not missed."""

    def __init__(self, interval=0.2):
        self.peak = None
        self._stop = threading.Event()
        threading.Thread(target=self._run, args=(interval,), daemon=True).start()

    def _run(self, interval):
        while not self._stop.is_set():
            v = gpu_used()
            if v is not None:
                self.peak = v if self.peak is None else max(self.peak, v)
            self._stop.wait(interval)

    def stop(self):
        self._stop.set()


def http_get(url):
    with urllib.request.urlopen(url, timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def http_post(url, payload, timeout=1800):
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def build_argv(a, cache_mib):
    argv = [a.server, "--host", "127.0.0.1", "--port", str(a.port),
            "--model", a.model, "--jinja",
            "--ctx-size", str(a.ctx), "--flash-attn", "on",
            "--parallel", str(a.parallel),
            "--cache-type-k", a.kv, "--cache-type-v", a.kv,
            "--batch-size", str(a.batch), "--ubatch-size", str(a.ubatch)]
    if a.mmproj:
        argv += ["--mmproj", a.mmproj,
                 "--image-min-tokens", "1024", "--image-max-tokens", "1024"]
    if a.n_cpu_moe:
        argv += ["--n-gpu-layers", "99", "--n-cpu-moe", str(a.n_cpu_moe)]
    if a.load_mode:
        argv += ["--load-mode", a.load_mode]
    if a.mtp:
        argv += ["--spec-type", "draft-mtp",
                 "--spec-draft-n-max", str(a.mtp),
                 "--spec-draft-n-ubatch", str(a.draft_ub)]
    argv += ["--threads", str(a.threads), "--timeout", "3600", "-lv", "3"]
    if a.extra:
        argv += a.extra.split()
    if cache_mib:
        argv += ["--moe-cache-mib", str(cache_mib)]
    return argv


def run_one(a, tag, cache_mib, prompt):
    os.makedirs(a.out, exist_ok=True)
    log_path = os.path.join(a.out, "moecache-{}.log".format(tag))
    argv = build_argv(a, cache_mib)
    # A key exported in the environment makes llama-server demand auth, and this
    # script sends none: the first run of this probe died on HTTP 401 for
    # exactly that reason. Strip it (and any LLAMA_ARG_*) from the child only.
    env = {k: v for k, v in os.environ.items()
           if not k.upper().startswith(("LLAMA_API_KEY", "LLAMA_ARG_"))}
    peak = Peak()
    rec = {"tag": tag, "moe_cache_mib": cache_mib, "argv": argv}
    with open(log_path, "w", encoding="utf-8", errors="replace") as lf:
        t0 = time.time()
        proc = subprocess.Popen(argv, stdout=lf, stderr=subprocess.STDOUT,
                                cwd=os.path.dirname(os.path.abspath(a.server)),
                                env=env)
        try:
            healthy = False
            for _ in range(900):
                if proc.poll() is not None:
                    break
                try:
                    if http_get("http://127.0.0.1:{}/health"
                                .format(a.port)).get("status") == "ok":
                        healthy = True
                        break
                except Exception:
                    pass
                time.sleep(0.2)
            rec["startup_s"] = round(time.time() - t0, 1)
            rec["healthy"] = healthy
            rec["vram_after_load"] = gpu_used()
            if not healthy:
                rec["error"] = "server never became healthy"
                return rec
            t1 = time.time()
            r = http_post("http://127.0.0.1:{}/completion".format(a.port),
                          {"prompt": prompt, "n_predict": a.n_predict,
                           "temperature": 0.0, "ignore_eos": True,
                           "cache_prompt": False})
            tim = r.get("timings", {}) or {}
            rec.update({
                "wall_s": round(time.time() - t1, 1),
                "prompt_n": tim.get("prompt_n"),
                "predicted_n": tim.get("predicted_n"),
                "prefill_tps": round(tim.get("prompt_per_second") or 0.0, 1),
                "decode_tps": round(tim.get("predicted_per_second") or 0.0, 2),
            })
            rec["vram_after_decode"] = gpu_used()
            return rec
        finally:
            peak.stop()
            rec["vram_peak"] = peak.peak
            try:
                proc.terminate()
                proc.wait(timeout=90)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            # Let the driver actually free the VRAM before the next site.
            for _ in range(120):
                if gpu_used() in (0, None):
                    break
                time.sleep(0.5)
            try:
                text = open(log_path, "r", encoding="utf-8",
                            errors="replace").read()
            except OSError:
                text = ""
            rec["acceptance"] = [l.strip() for l in text.splitlines()
                                 if "draft acceptance" in l][-1:]


def parse_sites(spec):
    sites = []
    for item in spec.split(","):
        tag, _, mib = item.partition(":")
        sites.append((tag.strip(), int(mib or 0)))
    return sites


def main():
    ap = argparse.ArgumentParser(description="--moe-cache-mib A/B probe")
    ap.add_argument("--server", default=os.environ.get("LLAMA_SERVER", ""),
                    help="path to llama-server (or set LLAMA_SERVER)")
    ap.add_argument("--model", required=True)
    ap.add_argument("--mmproj", default=None)
    ap.add_argument("--prompt-file", required=True,
                    help="long text file; --chars chars are taken from its top")
    ap.add_argument("--out", required=True, help="output directory")
    ap.add_argument("--configs", default="c0:0,c3000:3000,c4000:4000")
    ap.add_argument("--reverse", action="store_true",
                    help="run the same sites in reverse order (second round)")
    ap.add_argument("--port", type=int, default=18199)
    ap.add_argument("--ctx", type=int, default=65536)
    ap.add_argument("--chars", type=int, default=24000)
    ap.add_argument("--n-predict", dest="n_predict", type=int, default=192)
    ap.add_argument("--n-cpu-moe", dest="n_cpu_moe", type=int, default=34)
    ap.add_argument("--parallel", type=int, default=1)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--ubatch", type=int, default=1024)
    ap.add_argument("--kv", default="q8_0")
    ap.add_argument("--load-mode", dest="load_mode", default="mmap")
    ap.add_argument("--mtp", type=int, default=2,
                    help="draft-mtp n-max; 0 disables speculative decoding")
    ap.add_argument("--draft-ub", dest="draft_ub", type=int, default=64)
    ap.add_argument("--threads", type=int, default=20)
    ap.add_argument("--extra", default=None,
                    help="extra llama-server args, space separated")
    a = ap.parse_args()
    if not a.server:
        ap.error("no --server given and LLAMA_SERVER is unset")
    if not os.path.isfile(a.server):
        ap.error("llama-server not found: {}".format(a.server))

    with open(a.prompt_file, "r", encoding="utf-8", errors="replace") as f:
        corpus = f.read()
    prompt = (corpus[:a.chars]
              + "\n\nAt the end, answer: list the three access phrases.")

    sites = parse_sites(a.configs)
    if a.reverse:
        sites.reverse()
    results = []
    for tag, cache in sites:
        print("== {} : --moe-cache-mib {}".format(tag, cache), flush=True)
        rec = run_one(a, tag, cache, prompt)
        print(json.dumps({k: v for k, v in rec.items() if k != "argv"},
                         ensure_ascii=False), flush=True)
        results.append(rec)

    path = os.path.join(a.out, "moecache-ab.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    print("wrote", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
