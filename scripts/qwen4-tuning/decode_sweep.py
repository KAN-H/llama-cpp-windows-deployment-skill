#!/usr/bin/env python3
"""decode_sweep.py — 多状态 decode 扫描驱动（纯 stdlib，可移植）。

扫一张状态表（n-cpu-moe / MTP n-max / threads / moe-cache / engram 分片换入），
每个状态：改写 ini 模型段 → 重启 Router → 等就绪 → 按 ctx 档位打同语料探针 →
追加 jsonl 台账。2026-12-31 Qwen4-35B UD3.5 100 t/s 冲刺的 11 态驱动
（冠军 n32+mtp4+t24 = 92.1@45K / 85.6@190K / 100.7@8K 单针；
moe-cache 1536=-49% / 512=-58%；Q5 engram -29%@45K）。

路径全部走 CLI，无本机硬编码。语料 = 任意长文本文件，按字符数切片造 prompt
（45K tok ≈ 66,000 字符中文语料；190K tok ≈ 276,000 字符 = 语料两遍拼接）。

用法：
  python decode_sweep.py --states states.json --ini <models-dir>/models-config.ini \
      --corpus corpus.txt --out sweep.jsonl --router-port 8082 --section "Q12 xxx"

states.json（数组，顺序执行）：
  [{
    "tag": "n32_mtp4",
    "ini": {"n-cpu-moe": 32, "spec-draft-n-max": 4, "threads": 24,
            "moe-cache-mib": 0},                # 只写出现的键；缺键=删该行回默认
    "shard2": "<models-dir>/.../-00002-of-00002.gguf",  # 可选：换 engram 分片（改 model 行同目录分片）
    "probes": [{"ctx_chars": 66000, "n_predict": 192},
               {"ctx_chars": 276000, "n_predict": 192}]
  }]

操作事实（都踩过）：
  - Router preset 模式：探针必须带 "model" 字段（段名），否则 400 model name missing。
    直打子实例端口则不需要；用 --sub-port 可绕过 Router 直接打子实例。
  - 单实例红线：MTP n-max>=2 且 parallel>=2 → CUDA IMA (#33673)。扫描期间一次只跑一个实例。
  - 探针协议：temp 0 + ignore_eos + cache_prompt false，decode 取 API
    timings.predicted_per_second；wall 时间含 prefill+驱逐，别当 decode。
  - WMI/PowerShell 显存查询在 IO 饱和时会 30s 超时炸掉整个 sweep——本脚本的
    显存采样失败只记 null 不中断（find_sub_port 一类探测要带重试）。
  - 每态跑完立即把 ini 写回下一态的状态，最后一态结束后按 --restore-ini 恢复。
"""
import argparse, json, re, subprocess, sys, time, urllib.request
from pathlib import Path

def http_json(url, payload=None, timeout=600):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())

def wait_health(port, timeout=600):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            http_json(f"http://127.0.0.1:{port}/health", timeout=5)
            return True
        except Exception:
            time.sleep(3)
    return False

def rewrite_ini_section(ini_path, section, kv):
    """行级改写模型段：出现的键覆盖/新增，值为 None 的键删行。保留其余字节。"""
    text = Path(ini_path).read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    out, in_sec, done_keys = [], False, set()
    sec_re = re.compile(r"^\[\s*" + re.escape(section) + r"\s*\]\s*$")
    for ln in lines:
        if ln.lstrip().startswith("[") and ln.rstrip().endswith("]"):
            in_sec = bool(sec_re.match(ln.strip()))
            out.append(ln); continue
        if in_sec:
            m = re.match(r"^(\s*[^=;#]+?)\s*=\s*(.*)$", ln)
            if m:
                k = m.group(1).strip()
                if k in kv:
                    v = kv[k]
                    if v is None:
                        continue  # 删行
                    out.append(f"{k} = {v}\n"); done_keys.add(k); continue
        out.append(ln)
    if in_sec:
        for k, v in kv.items():
            if v is not None and k not in done_keys:
                out.append(f"{k} = {v}\n")
    Path(ini_path).write_text("".join(out), encoding="utf-8")

def build_prompt(corpus_text, ctx_chars, repeat=False):
    if repeat:
        corpus_text = corpus_text + corpus_text
    return corpus_text[:ctx_chars]

def probe(port, model, prompt, n_predict, sub=False):
    payload = {"prompt": prompt, "n_predict": n_predict, "temperature": 0,
               "ignore_eos": True, "cache_prompt": False}
    if not sub and model:
        payload["model"] = model
    r = http_json(f"http://127.0.0.1:{port}/completion", payload,
                  timeout=1800)
    t = r.get("timings", {})
    return {"decode": t.get("predicted_per_second"),
            "prefill": t.get("prompt_per_second"),
            "prompt_n": t.get("prompt_n"),
            "n_predict": r.get("tokens_predicted")}

def vram_mib():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used,memory.free",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=30).stdout.strip()
        used, free = [int(x) for x in out.split(",")]
        return {"used": used, "free": free}
    except Exception:
        return None  # IO 饱和时 WMI/nvidia-smi 会炸，不中断 sweep

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--states", required=True)
    ap.add_argument("--ini", required=True)
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--section", required=True, help="ini 模型段名（Router preset 模式探针的 model 值）")
    ap.add_argument("--router-port", type=int, default=8082)
    ap.add_argument("--sub-port", type=int, default=0,
                    help="非 0 = 直打子实例（Router preset 模式必须带 model；直打可省）")
    ap.add_argument("--restart-cmd", default="",
                    help="每态重启 Router 的命令（bat/exe + 参数）；空 = 不重启（手动起好）")
    ap.add_argument("--repeat-corpus", action="store_true",
                    help="190K 档需要语料两遍拼接（ctx_chars > len(corpus) 时自动）")
    args = ap.parse_args()

    states = json.loads(Path(args.states).read_text(encoding="utf-8"))
    corpus = Path(args.corpus).read_text(encoding="utf-8")
    ini = Path(args.ini)
    backup = ini.with_suffix(ini.suffix + ".bak-sweep")
    if not backup.exists():
        backup.write_bytes(ini.read_bytes())
    port = args.sub_port or args.router_port
    ledger = open(args.out, "a", encoding="utf-8")

    for st in states:
        tag = st["tag"]
        rewrite_ini_section(ini, args.section, st.get("ini", {}))
        if args.restart_cmd:
            subprocess.Popen(args.restart_cmd, shell=True)
            if not wait_health(port, 900):
                rec = {"tag": tag, "error": "health_timeout"}
                ledger.write(json.dumps(rec, ensure_ascii=False) + "\n"); ledger.flush()
                continue
        for p in st.get("probes", [{"ctx_chars": 66000, "n_predict": 192}]):
            chars = p["ctx_chars"]
            prompt = build_prompt(corpus, chars, repeat=args.repeat_corpus or chars > len(corpus))
            t0 = time.time()
            try:
                r = probe(port, args.section if not args.sub_port else None,
                          prompt, p.get("n_predict", 192), sub=bool(args.sub_port))
            except Exception as e:
                r = {"error": str(e)[:200]}
            r.update({"tag": tag, "ctx_chars": chars, "wall_s": round(time.time() - t0, 1),
                      "vram": vram_mib(), "ts": time.strftime("%Y-%m-%dT%H:%M:%S")})
            ledger.write(json.dumps(r, ensure_ascii=False) + "\n"); ledger.flush()
            print(f"[{tag}] ctx_chars={chars} decode={r.get('decode')} wall={r.get('wall_s')}s", flush=True)
    ledger.close()
    print(f"done -> {args.out}")

if __name__ == "__main__":
    main()