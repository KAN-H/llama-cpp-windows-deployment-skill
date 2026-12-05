# Qwen4-35B-A3B（qwen4exp）16GB 实机部署与调优档案

> 日期：2026-12-05 ｜ 硬件：RTX 5060 Ti 16GB + 47.37 GiB RAM（提交上限 67.37 GiB）+ Ultra 7 270K Plus 24C/24T
> 平台：Windows 11 + llama.cpp **1.1.1-dev build 12977**（commit 1579b0254）
> 模型：`unsloth/Qwen4-35B-A3B-GGUF` `UD-Q4_K_XL`（23.02 GiB 主体 + 10.73 GiB engram + 0.84 GiB mmproj-BF16）
> 数据：部署侧 `plan/qwen4/_qwen4_results.json` + `plan/qwen4/qwen4-35b-a3b-tuning-1.md`

---

## 0. 一句话结论

**262K + `n-cpu-moe 34` + 内嵌 MTP `n-max 2` + `mmap/lazy` engram + `parallel 1`**：
64K prompt 下 **decode 60.2 t/s / prefill 686 t/s**，90K prompt prefill **548 t/s**，VRAM **13.2 GB（余 3.1 GB）**，
提交 **32–33 GiB**；视觉、工具调用、前缀缓存全部通过。

**16GB 卡不要用 `-ngl` 当 MoE 杠杆**：社区同卡 `-ngl 20–22` 只有 20.5 t/s；`n-cpu-moe` + 张量表预算才能到 60。

---

## 1. 模型结构（GGUF 实读）

| 项 | 值 |
|---|---|
| arch | `qwen4exp` |
| 层 | 41 = 40 解码 + 1 MTP（`blk.40`） |
| 布局 | 10 ×（3 × Gated DeltaNet → MoE + 1 × Qwen Sparse Attention → MoE） |
| MoE | 256 专家，8 routed + 1 shared，FFN 512 |
| 隐藏/词表 | 2048 / 248,320 |
| Gated Residual | 4 分支，low-rank 256（`hc_*`） |
| QSA | 16 Q / 2 KV heads，head_dim 256；indexer 4Q+1K，head_dim 128；预算 2048 token |
| engram/PLE | layer 2，10M bigram/trigram，20.5B 参数；**单张量 `per_layer_token_embd.weight`，10.73 GiB IQ4_NL，在 shard 2** |
| MTP | 1 层 2B，内嵌 `blk.40.nextn.*`，**无独立草稿文件** |
| 原生 ctx | 1,048,576 |
| mmproj | 447M，768/16/merge2（图片 token = (W/32)×(H/32)） |

**关键推论**：KV 只在 10 个 QSA 层；30 个 DeltaNet 层是固定大小 recurrent state。
所以 262K q8_0 KV 只比 64K 多约 **1.4 GiB** —— 这是 16GB 能上 262K 的根本原因。

---

## 2. 参数

### 2.1 Auto（新架构兜底，先跑通）

```ini
ctx-size = 65536
parallel = 1
load-mode = mmap
lazy-mode = on
image-min-tokens = 1024
image-max-tokens = 1024
temp = 1.0 ; top-p 0.95 ; top-k 20 ; min-p 0
```
**不写** `n-cpu-moe`、`n-gpu-layers`、`override-tensor`，由 `--fit` 自动分层。

> ⚠️ Auto 档加 `-ot per_layer_token_embd=CPU` 会让 `common_fit_params()` 直接 abort（FND-066），
> 实测把 23GB 权重全塞进 16GB 卡：VRAM 16,016 MiB（余 295）、decode **5.3 t/s**。
> 去掉 `-ot` 后 fit 正常：VRAM 14,202 MiB（余 2.1GB）、decode 33.8（短序列）/ 46.7 t/s（探针）。
> `-ot` 只属于已经测过 `n-cpu-moe` 的 Tuned 档。

### 2.2 262K Agent 主力

```ini
ctx-size = 262144
parallel = 1
n-cpu-moe = 34
n-gpu-layers = 99
batch-size = 1024
ubatch-size = 512
cache-type-k = q8_0
cache-type-v = q8_0
load-mode = mmap
lazy-mode = on
override-tensor = per_layer_token_embd=CPU
spec-type = draft-mtp
spec-draft-n-max = 2
spec-draft-n-ubatch = 64
cache-ram = 4096
ctx-checkpoints = 8
reasoning-format = deepseek
reasoning-effort = high
image-min-tokens = 1024
image-max-tokens = 1024
temp = 1.0 ; top-p 0.95 ; top-k 20 ; min-p 0
```

采样：thinking `1.0/0.95/20/min_p 0`；non-thinking `0.7/0.80/20/presence 1.5`。
`reasoning_effort`：`xhigh|high|low|off`；`preserve_thinking` 默认开。
输出预算：reasoning ≤ 262,144，final ≤ 131,072。

---

## 3. 实测

| 配置 | ctx | MTP | decode t/s | prefill t/s | VRAM MiB | 提交 GiB | 接受率 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Auto | 65536 | 0 | 46.68 | 623.9 | 14,238 | 32.8 | — |
| Auto | 65536 | 1 | 58.46 | 513.0 | 14,570 | 33.8 | 0.671 |
| n24 | 65536 | 1 | 70.8 | 536.6 | 14,888 | 34.1 | 0.954 |
| n28 | 65536 | 1 | 65.95 | 474.4 | 12,640 | 31.8 | 0.938 |
| n32 | 65536 | 1 | 61.43 | 414.0 | 10,398 | 29.7 | 0.938 |
| **n34** | **262144** | **1** | 51.74 | 684.4 | 13,178 | 33.5 | 0.676 |
| **n34** | **262144** | **2** | **60.19** | 686.5 | 13,180 | 32.0 | 0.725 |
| n34 短测 | 262144 | 1 | 61.05 | 394.1 | 13,178 | 32.0 | 0.969 |
| n34 短测 | 262144 | 2 | 66.05 | 389.2 | 13,180 | 32.2 | 0.788 |

262K 加载下限：n28=16,004 MiB（余 307，太紧）、n30=15,164、n32=14,040、**n34=12,916（余 3,395，选它）**。

两组对照（262K/MTP2）：`moe-cache-mib 512` = **27.8 t/s（−58%）**，确认关闭；
`load-mode none` = 72.3 t/s / prefill 865 但提交 **49.5 GiB**，`dio` = 73.2 / 919 / 49.6 GiB。
默认 `mmap`（32 GiB 提交）；`none/dio` 只在整机专用、提交余量 >20 GiB 时临时用。

Router 端到端：Q12 加载+短问答 6.7 s；视觉 96×96 红图 → “Red”（1,062 prompt token）；工具
`get_weather({"city":"Paris"})`；90K prompt prefill 548 t/s，同前缀第二问 cached 89,548 → 2.0 s。

---

## 4. 六个坑（都踩过）

1. **shard 2 是 engram，不是第二个模型**：`-00002-of-00002.gguf` 只有
   `per_layer_token_embd.weight`。只传 shard 1；生成器要把后续 shard 放进 `shards`。
2. **`--load-mode none` 会压掉 per-model**：CLI > 段 > `[*]`。把 load-mode 放进 `[*]`，
   Qwen4 段覆盖成 `mmap`；否则 10.73 GiB engram 进 RAM，提交约 +11 GiB。
3. **`n-gpu-layers` 会杀死 `--fit`**（FND-033）：Auto 档必须不写 ngl；生成器把 ngl 从 `[*]` 移到各模型段。
4. **`--fit` 与 `n-cpu-moe` 互斥**（FND-066）：Tuned 档不要指望 fit；n-cpu-moe 是显式预算。
5. **#33673**：`draft-mtp` n-max≥2 + `parallel≥2` → CUDA illegal memory access。
   Qwen4 固定 `parallel 1`；n-max 2 实测稳定（+16%）。
6. **#30307（旧 build）**：qwen4exp + MTP + mmproj 图像请求 abort。b12977 实测 1 张图通过；
   升级后先跑一张图再上生产，大图用 `image-max-tokens 1024`。

---

## 5. 命令

```bat
:: 探针
python launcher\update_launchers.py --arch-probe Qwen4-35B-A3B-UD-Q4_K_XL --chat D:\dev\models\chat
:: 接入（预览 → 写）
python launcher\update_launchers.py --add-model <dir> --minimal --chat D:\dev\models\chat
:: 调优
python plan\qwen4\_qwen4_probe.py --tag n34-262k-mtp2 --ctx 262144 --ncmoe 34 --mtp 2 --kv-unified --chars 93000
```

---

## 6. 升级 build 后的验收

1. `llama-server --version` 记录 build/commit。
2. `--arch-probe` 看 arch/engram/MTP/分片是否仍识别。
3. 一张图 + 一次工具调用 + 一次 90K prompt（cached 命中）。
4. `--check` = 0、`_refactor2_regression.py --strict` 全 PASS。
5. VRAM 余量 >3 GB、提交 <60 GiB、无 CUDA error。
