# qwen4-tuning — 可移植探针

这里放**能换一台机器照样跑**的探针。原始实验脚本留在维护者本地（`plan/`），
进这个目录的拷贝一律：无本机路径、无密钥、参数全部由命令行给出。

| 文件 | 作用 |
|---|---|
| `moecache_ab.py` | `--moe-cache-mib` A/B：同一 prompt、只改缓存大小；带显存峰值采样 + 逆序第二轮 |
| `moecache-ab-2026-12-05.json` | 上面那份的原始数据（Qwen4-35B-A3B UD-Q4_K_XL / 16 GB / b12977），路径已占位符化 |
| `decode_sweep.py` | **多状态 decode 扫描驱动**：状态表 JSON 参数化（n-cpu-moe / MTP n-max / threads / moe-cache / engram 分片换入），ini 改写 + Router 重启 + 45K/190K 同语料探针 + jsonl 台账；2026-12-31 的 11 态冲刺就是它出的 |
| `sweep_results_20261231.json` | 12-31 冲刺 11 态原始数据快照（路径已占位符化） |

## 怎么跑

```bash
python moecache_ab.py \
  --server <llama-cpp-dir>/llama-server.exe \
  --model  <models-dir>/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf \
  --mmproj <models-dir>/mmproj-BF16.gguf \
  --prompt-file <a-long-text.txt> \
  --out ./out --ctx 65536 --n-cpu-moe 34

# 第二遍：同样的站点，反序，用来剥离顺序效应
python moecache_ab.py ... --out ./out-rev --reverse
```

`--mtp 0` 关掉投机解码；`--extra "--moe-cache-mib 8192"` 可以透传任意额外参数。

## 两条必须知道的操作事实

1. **环境里有 `LLAMA_API_KEY` 会让探针死在 HTTP 401** —— llama-server 会要求鉴权，
   而探针不发。脚本已经在**子进程**里剥掉 `LLAMA_API_KEY` / `LLAMA_ARG_*`，只影响子进程。
2. **必须跑两轮逆序**。2026-12-05 那次单看第一轮，会得出"缓存越大 prefill 越高"（855→918）；
   第二轮整体抬高 ~50 t/s（963/970/960），证明那是**批次级漂移**，不是缓存的作用。
   只有 decode（两轮都 −14%~−30%）才是可归因的信号。

## 2026-12-05 的结论（详见 JSON）

- `--moe-cache-mib` 在 64K、显存余量约 7 GiB 时**依然**让 decode 掉 14–30% ⇒ 不是"262K 空间不够"。
- 3000 比 4000 更差（非单调）⇒ 别靠调大小去救。
- 64K / cache=0 的 decode 72.68 与 262K 同配置的 72.62 基本一致 ⇒ **ctx 不影响 decode**，
  决定 decode 的是"多少专家留在 CPU"。⚠️ **后被 2026-12-31（b13810）修正**：45K→190K decode
  92.1→85.6、45K→100K -13%，ctx 确实影响 decode（见 guide §3.8）；12-05 的「不影响」仅在
  64K↔262K 的 mtp2 窄区间成立。
- ⚠️ **2026-12-31 四重死刑**：UD3.5 上 `1536 MiB = -49%`、`512 MiB = -58%`（@45K）；
  加上面 12-05 的 -14~-30% 与 11-15 的 -31~-41%，四次独立实测全负。`moe-cache-fit` 不必再试。
