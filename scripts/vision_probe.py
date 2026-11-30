#!/usr/bin/env python3
"""vision_probe.py - 量一个视觉模型「能收多大的图」，以及上限参数值多少最划算。

为什么需要它：视觉模型的图片 token 不是「分辨率」而是「(边长/合并步长)^2」，
所以「能发多大的图」完全由 mmproj 的结构决定，且**超限时是 CUDA OOM 打死子实例**
（不是返回 400）。先用本脚本量出阶梯，再决定 `--image-max-tokens`。

它做什么：
  1. 用纯标准库生成确定性噪点 PNG（不可压缩，PNG 体积也真实）；
  2. 逐档发一次图文请求，记录 prompt_tokens / 图片 token / 墙钟 / 显存；
  3. 服务进程死亡即判该档失败并停止（这就是上限）；
  4. 输出 JSON + 人读表格。

纯 stdlib（Python 3.8+），无 Pillow / numpy。

用法（示例：先量「不设上限」的天花板，再量设了上限之后能收多大）：

  python vision_probe.py ^
      --llama-server <llama-cpp-dir>/llama-server.exe ^
      --model <models-dir>/<vision-model>/model.gguf ^
      --mmproj <models-dir>/<vision-model>/mmproj-F16.gguf ^
      --ctx 262144 --n-cpu-moe 34 --sizes 512,1024,1536,1920,2048

  # 量上限参数的效果（同样的大图，token 是否被夹住）：
  python vision_probe.py ... --sizes 2048,4096,6000 --extra-args "--image-max-tokens 1024"

退出码：0 = 全部通过；1 = 至少有 1 档失败（服务被打死或请求报错）。
"""
import argparse
import base64
import json
import os
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib

# Windows 控制台默认 GBK：中文/符号一律走这个包装，编不出来就退化成 ASCII，
# 绝不让"打印一行提示"把整个探针打断。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def say(text, ascii_fallback=None):
    try:
        print(text)
    except Exception:
        print(ascii_fallback if ascii_fallback is not None else text.encode(
            "ascii", "replace").decode("ascii"))


TEXT = ("Describe the overall pattern of this image in one short sentence. "
        "Do not count anything.")


# ------------------------------------------------------------------ PNG
def noise_png(size, seed=12345):
    """Deterministic RGB noise. Incompressible on purpose: PNG stays honest."""
    w = h = size
    st = seed
    rows = []
    for _y in range(h):
        row = bytearray(b"\x00")
        for _x in range(w):
            st = (1103515245 * st + 12345) & 0x7FFFFFFF
            r = st & 0xFF
            st = (1103515245 * st + 12345) & 0x7FFFFFFF
            g = st & 0xFF
            st = (1103515245 * st + 12345) & 0x7FFFFFFF
            b = st & 0xFF
            row += bytes((r, g, b))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 1)) + chunk(b"IEND", b""))


# ------------------------------------------------------------- telemetry
def gpu_used_mib():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used",
             "--format=csv,noheader,nounits"], text=True, timeout=10)
        return int(out.strip().splitlines()[0])
    except Exception:
        return None


def http_get(url, timeout=5.0):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.status, r.read()


def post_image(port, b64, timeout):
    payload = {"messages": [{"role": "user", "content": [
        {"type": "text", "text": TEXT},
        {"type": "image_url",
         "image_url": {"url": "data:image/png;base64," + b64}}]}],
        "max_tokens": 96, "temperature": 0.0}
    data = json.dumps(payload).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:{}/v1/chat/completions".format(port), data=data,
        headers={"Content-Type": "application/json"})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = json.loads(r.read().decode())
        msg = (body.get("choices") or [{}])[0].get("message", {}) or {}
        return {"wall_s": round(time.time() - t, 2),
                "usage": body.get("usage") or {},
                "content": str(msg.get("content") or "")[:120],
                "err": None}
    except Exception as e:
        detail = repr(e)[:200]
        try:
            if hasattr(e, "read"):
                detail += " body=" + e.read()[:300].decode("utf-8", "replace")
        except Exception:
            pass
        return {"wall_s": round(time.time() - t, 2), "usage": {},
                "content": "", "err": detail}


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--llama-server", dest="server", required=True,
                    help="llama-server 可执行文件路径")
    ap.add_argument("--model", required=True, help="主模型 gguf")
    ap.add_argument("--mmproj", required=True, help="视觉投影 mmproj gguf")
    ap.add_argument("--sizes", default="512,1024,1536,1920,2048",
                    help="逗号分隔的边长（正方形），按从小到大测")
    ap.add_argument("--ctx", type=int, default=32768)
    ap.add_argument("--n-cpu-moe", dest="n_cpu_moe", type=int, default=None)
    ap.add_argument("--ngl", type=int, default=99)
    ap.add_argument("--kv-k", dest="kv_k", default=None)
    ap.add_argument("--kv-v", dest="kv_v", default=None)
    ap.add_argument("--batch", type=int, default=None)
    ap.add_argument("--ub", type=int, default=None)
    ap.add_argument("--threads", type=int, default=10)
    ap.add_argument("--parallel", type=int, default=1)
    ap.add_argument("--load-mode", dest="load_mode", default=None)
    ap.add_argument("--extra-args", dest="extra_args", default=None,
                    help="追加给 llama-server 的参数串（如 \"--image-max-tokens 1024\"）")
    ap.add_argument("--port", type=int, default=18095)
    ap.add_argument("--timeout", type=float, default=1800.0)
    ap.add_argument("--out", default="vision_probe_result.json")
    ap.add_argument("--dry", action="store_true", help="只打印 argv")
    a = ap.parse_args()

    extra = []
    if a.extra_args:
        import shlex
        extra = shlex.split(a.extra_args)

    argv = [a.server, "--host", "127.0.0.1", "--port", str(a.port),
            "--model", a.model, "--mmproj", a.mmproj,
            "--ctx-size", str(a.ctx), "--flash-attn", "on",
            "--parallel", str(a.parallel), "--threads", str(a.threads),
            "--n-gpu-layers", str(a.ngl), "--timeout", "3600", "-lv", "2",
            "--jinja"]
    if a.n_cpu_moe is not None:
        argv += ["--n-cpu-moe", str(a.n_cpu_moe)]
    if a.kv_k:
        argv += ["--cache-type-k", a.kv_k]
    if a.kv_v:
        argv += ["--cache-type-v", a.kv_v]
    if a.batch is not None:
        argv += ["--batch-size", str(a.batch)]
    if a.ub is not None:
        argv += ["--ubatch-size", str(a.ub)]
    if a.load_mode:
        argv += ["--load-mode", a.load_mode]
    argv += extra

    if a.dry:
        print("DRY argv:", " ".join(argv))
        return 0

    log_path = os.path.splitext(a.out)[0] + ".log"
    logf = open(log_path, "w", encoding="utf-8", errors="replace")
    out = {"argv": argv, "ctx": a.ctx, "sizes": a.sizes, "rows": [],
           "vram_before": gpu_used_mib()}
    rc = 0
    proc = subprocess.Popen(argv, stdout=logf, stderr=subprocess.STDOUT)
    try:
        base = "http://127.0.0.1:{}".format(a.port)
        ready = False
        t0 = time.time()
        for _ in range(2400):
            if proc.poll() is not None:
                raise RuntimeError("server exited rc={}".format(proc.returncode))
            try:
                if http_get(base + "/health", timeout=2)[0] == 200:
                    ready = True
                    break
            except Exception:
                pass
            time.sleep(0.5)
        if not ready:
            raise RuntimeError("health timeout")
        out["startup_s"] = round(time.time() - t0, 1)
        out["vram_after_load"] = gpu_used_mib()

        # 文字基线：同一提示词不带图，用来把图片 token 从 prompt_tokens 里减出来
        payload = {"messages": [{"role": "user", "content": TEXT}],
                   "max_tokens": 16, "temperature": 0.0}
        req = urllib.request.Request(
            base + "/v1/chat/completions",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as r:
            base_tokens = (json.loads(r.read().decode()).get("usage") or {}) \
                .get("prompt_tokens") or 0
        out["text_tokens_baseline"] = base_tokens

        print("{:>6} {:>10} {:>9} {:>8} {:>9}  {}".format(
            "size", "px", "img_tok", "wall_s", "vram_MiB", "result"))
        for size in [int(x) for x in a.sizes.split(",") if x.strip()]:
            png = noise_png(size)
            r = post_image(a.port, base64.b64encode(png).decode(), a.timeout)
            pn = (r["usage"] or {}).get("prompt_tokens")
            row = {"size": size, "px": size * size,
                   "png_mib": round(len(png) / 1048576.0, 2),
                   "prompt_tokens": pn,
                   "image_tokens": (pn - base_tokens) if pn else None,
                   "expected": (size // 32) ** 2,
                   "wall_s": r["wall_s"], "vram_mib": gpu_used_mib(),
                   "err": r["err"], "content": r["content"]}
            alive = proc.poll() is None
            row["server_alive"] = alive
            out["rows"].append(row)
            print("{:>6} {:>10} {:>9} {:>8} {:>9}  {}".format(
                size, row["px"], row["image_tokens"] or "-",
                r["wall_s"], row["vram_mib"] or "-",
                "OK" if (alive and not r["err"]) else ("server died" if not alive
                                                       else "error")))
            if not alive or r["err"]:
                out["wall_at_px"] = row["px"]
                rc = 1
                break
            time.sleep(1)
    except Exception as e:
        out["fatal"] = repr(e)[:300]
        rc = 1
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=20)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        logf.close()

    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print()
    print("result -> {} | server log -> {}".format(a.out, log_path))
    if out.get("wall_at_px"):
        say("wall: {} px ({:.2f} MP) - anything larger kills the server".format(
            out["wall_at_px"], out["wall_at_px"] / 1048576.0))
    say("hint: image tokens ~= (side/merge_step)^2; adding --image-max-tokens caps "
        "any resolution to a fixed token count (Qwen-VL wants >= 1024).",
        ascii_fallback="hint: add --image-max-tokens to cap tokens per image "
                       "(Qwen-VL wants >= 1024).")
    return rc


if __name__ == "__main__":
    sys.exit(main())
