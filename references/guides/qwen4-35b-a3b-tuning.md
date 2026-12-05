# Qwen4-35B-A3B（qwen4exp）16GB 实机部署与调优档案

> 日期：2026-12-05 ｜ 硬件：RTX 5060 Ti 16GB + 47.37 GiB RAM（提交上限 **79.37 GiB**：48,508 MiB 物理 + 32,768 MiB 页面文件）＋ Ultra 7 270K Plus 24C/24T
> 平台：Windows 11 + llama.cpp **1.1.1-dev build 12977**（commit 1579b0254）
> 模型：`unsloth/Qwen4-35B-A3B-GGUF` `UD-Q4_K_XL`（23.02 GiB 主体 + 10.73 GiB engram + 0.84 GiB mmproj-BF16）
> 数据：部署侧 `plan/qwen4/_qwen4_results.json` + `plan/qwen4/qwen4-35b-a3b-tuning-1.md`

---

## 0. 一句话结论

**262K + `n-cpu-moe 34` + 内嵌 MTP `n-max 2` + `mmap/lazy` engram + `parallel 1` + `b1024/ub1024`**：
16.5K prompt 下 **decode 72.6 t/s / prefill 967 t/s**，VRAM **13.7 GB（余 2.2 GB）**，提交 **33 GiB**；
视觉、工具调用、前缀缓存全部通过。

**16GB 卡不要用 `-ngl` 当 MoE 杠杆**：社区同卡 `-ngl 20–22` 只有 20.5 t/s；`n-cpu-moe` + 张量表预算才能到 60+。

**两个"白捡"的 prefill 杠杆**（2026-12-05 复核实测，同一 16.5K prompt、只改一个变量）：

| 变更 | prefill | decode | 代价 |
|---|---:|---:|---|
| 旧稿 `ub512` → **`ub1024`**（batch 保持 1024） | 672 → **967**（+44%） | 68.1 → 72.6 | +540 MiB 显存 |
| 再换 `--load-mode none`/`dio` | 967 → **1525/1550**（+58%） | 72.6 → 75.4/75.7 | 提交 33 → **49.8 GiB** |

**decode 上不了 100 不是漏参数**：把专家卸载从 34 层降到 26 层只到 84.6（+16%，不是 +31%），
再降到 20 层显存只剩 342 MiB、反而掉回 77.9；`-t 8` 更慢（63.5）。瓶颈是 CPU 侧专家权重的**内存带宽**。
同 build 在 **RTX 5090 32GB** 上 `-ncmoe 20 -lm none -n-max 3`、44K prompt 也只有 **prefill 3520 / decode 62.8**。
网上 130–160 t/s 的截图来自 **Strata**（独立引擎，把全部专家钉在显存里，需 32GB 卡；
它在 12GB RTX 5070 上只有 **7–8.5 t/s**）—— 不是 llama.cpp 能达到的档位。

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
ubatch-size = 1024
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

### 2.3 换 engram 精度（`--ple`，b12977 已实测）

engram 就是最后一个分片（`-00002-of-00002.gguf`）。**不要直接替换同名文件** —— 不同精度的张量尺寸不同，
分片头里的 `split` 偏移对不上。正确做法是 `--ple`（= `--shard`，本 build 两个名字同义）：

```bat
:: 1) 把 engram 放到模型目录"之外"（scan_chat 按 *.gguf 认模型：官方 .gguf_file 后缀不会被收，
::    但改名成 .gguf 塞进去就会多出一个假模型；放子目录则 ini 里会多一个 rel 段）
::    engram\Qwen4-35B-A3B-engram-Q8_0.gguf_file
:: 2) 删掉模型目录里的 -00002-of-00002.gguf
:: 3) preset 里加一行（Q12 的 params）：
::    ple = <models-dir>\qwen4-engram\Qwen4-35B-A3B-engram-Q8_0.gguf_file
```

验收日志：`tensor per_layer_token_embd.weight (size = 10986 MiB) lazy read enabled` + `/health` = 200。
**两条路径都已实测**：`llama-server --ple <file>` 能直接加载；写成 Router preset 的 `ple = <file>`
时 Router 会渲染成子进程的 `--shard <file>`（`/v1/models` 的未加载 args 可见）。
`load-mode mmap` / `lazy-mode on` / `-ot per_layer_token_embd=CPU` 保持不动 —— engram 依旧是按需读。

可选精度（Unsloth 官方，相对 BF16 的 RMSE / 在 UD-Q4_K_XL 上的 mean KLD）：

| 文件 | 大小 | 说明 |
|---|---:|---|
| `engram-IQ4_NL` | 11.52 GB | 就是 Q4 分片里那张；KLD 0.0375（基准） |
| `engram-Q5_1` | 15.36 GB | 与 UD-Q5 各档同表；KLD 0.0358 |
| `engram-Q8_0` | 21.76 GB | **性价比最高**：KLD 降约 6%（→0.0352） |
| `engram-BF16` | 40.96 GB | 相对 Q8_0 无收益 |

⚠️ 换大精度后**必须保持 mmap**：15–22 GB 若走 `load-mode none` 会全部变成常驻私有提交。

### 2.4 换量化（Q4 → Q5/Q6/Q8，或往下 Q3）

**估算法**：先在现有量化上扫 `n-cpu-moe` 拿到「每层代价」，再按张量表把每层专家字节换掉。
Q4 锚点（262K / ub1024 / mmap / MTP2 / 16.5K prompt）：`n34` 13,720 MiB / 72.6 t/s / 967 prefill，
`n36` 12,596 / 67.3 / 861，`n40` 10,350 / 64.4 / 817 ⇒ **562 MiB 每层**，
吞吐 ≈ `1/(CPU层数 × 每层专家字节)`（用 34→40 验证，误差 4%）。

| 量化 | 专家/层 | 原生下载 | 建议 n | decode 估 | prefill 估 | 常驻权重 | 结论 |
|---|---:|---:|---:|---:|---:|---:|---|
| UD-Q3_K_XL | 397 MiB | 30.9 GB | 32 | **~100** | ~1,350 | 18.1 GiB | 想快就往下走 |
| UD-Q4_K_XL | 523 MiB | 36.2 GB | 34 | 72.6 实测 | 967 实测 | 23.0 GiB | 现役 |
| UD-Q5_K_S | 540 MiB | 41.3 GB | 35 | ~68 | ~910 | 24.1 GiB | **唯一接近免费的一步** |
| UD-Q5_K_XL | 591 MiB | 43.2 GB | 35 | ~62 | ~832 | 25.9 GiB | 可接受 |
| UD-Q6_K_XL | 644 MiB | 52.2 GB | 37 | ~54 | ~722 | 28.4 GiB | NVMe 放不下原生包 |
| UD-Q8_K_XL | 838 MiB | 62.3 GB | 40 | ~39 | ~513 | 37.7 GiB | 内存直接不够 |

三条硬约束（比速度先卡住）：

1. **只有 C:/D: 是 NVMe，E:/F: 是机械盘**。engram 靠 `mmap+lazy` 按 token 随机读，
   放 HDD 上必崩速度。D: 剩余空间要够装**整包**或"权重 + 复用已有 IQ4 engram"。
2. **内存**：Q8 = 37.7 GiB 权重 + 10.7 GiB engram = 48.4 GiB > 47.4 GiB，
   engram 缓存不住 ⇒ 每 token 回 SSD 读，实测的 39 t/s 还是乐观值。
3. **MTP 头随量化变大且常驻显存、不被 `n-cpu-moe` 覆盖**：Q4 的 Q5_K 0.59 GB → Q5 的 Q6_K 0.71 →
   Q6/Q8 的 Q8_0 0.92 / BF16 1.72。

收益侧：从 Q4 往上 **任务准确率是平的**（4 合 1：94.0/95.0/95.3/95.0/94.9/94.8，Q3→Q8 全在 ±1 pt 内，
Q4 在 32/64/128K RULER 已 1.000），只有 mean KLD 在降（0.0375 → 0.0319 → 0.0278 → 0.0247 → 0.0171）。
⇒ **Q5/Q6/Q8 买到的是更低的分布误差，不是更高的成功率。**
要质量取 `Q5_K_S`（+3% 专家字节，−15% KLD）；要速度往下取 `Q3_K_XL`（−1 pt 准确率换 ~100 t/s）。

⚠️ 换任何量化都要**重新扫 `n-cpu-moe`**（34 是 Q4 的标定值），并确认新 engram 没有和旧的叠在盘上；
复用旧 engram 时用 §2.3 的 `ple`，别把两个 engram 都塞进模型目录。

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

**复核 A/B（同一 16,560-token prompt，262K ctx / n34 / MTP2，每项只改一个变量）**：

| 变更 | prefill | decode | VRAM | 提交 |
|---|---:|---:|---:|---:|
| 旧定稿 b1024/**ub512**/mmap | 672 | 68.1 | 13,180 | 32.9 |
| **b1024/ub1024**/mmap ← 采用 | **967** | **72.6** | 13,720 | 33.3 |
| ＋ `load-mode none` | 1,525 | 75.4 | 13,720 | 49.9 |
| ＋ `load-mode dio` | 1,550 | 75.7 | 13,720 | 49.8 |
| b2048/ub2048 | 1,241 | 64.5 | 14,830 | 34.1 |
| ＋ `moe-cache-mib 2000` | 888 | **42.4** | 15,718 | 35.0 |
| `-t 8`（其余同 ub1024） | 965 | 63.5 | 13,720 | 32.7 |
| MTP n-max 3 | 973 | 73.5 | 13,720 | 32.8 |

结论：**prefill 丢在 `-ub` 只给 512（−44%）和 `mmap`（再 −58%）上**；`moe-cache-mib` 一律有害；
`-t` 往大取（20 优于 8）；MTP 3 与 2 打平。默认保持 `mmap`（47.4 GiB 物理内存装不下 33.8 GiB 模型的
私有提交 + IDE/浏览器），整机专用时再切 `none`（提交余量实测 29 GiB）。

Router 端到端：Q12 加载+短问答 6.7 s；视觉 96×96 红图 → “Red”（1,062 prompt token）；工具
`get_weather({"city":"Paris"})`；**90K prompt prefill 548 t/s 的那次 argv 是 MTP n-max 1**（
`logs/qwen4-router-test.log` 第 39–40 行），不要记成 MTP2；同前缀第二问 cached 89,548 → 2.0 s。

---

## 4. 八个坑（都踩过）

1. **shard 2 是 engram，不是第二个模型**：`-00002-of-00002.gguf` 只有
   `per_layer_token_embd.weight`。只传 shard 1；生成器要把后续 shard 放进 `shards`。
2. **`--load-mode none` 会压掉 per-model**：CLI > 段 > `[*]`。把 load-mode 放进 `[*]`，
   Qwen4 段覆盖成 `mmap`；否则 10.73 GiB engram 进 RAM，提交约 +11 GiB。
3. **`n-gpu-layers` 会杀死 `--fit`**（FND-033）：Auto 档必须不写 ngl；生成器把 ngl 从 `[*]` 移到各模型段。
4. **`--fit` 与 `n-cpu-moe` 互斥**（FND-066）：Tuned 档不要指望 fit；n-cpu-moe 是显式预算。
   ⚠️ 而且 fit 在带显式 `-ot`/`n-cpu-moe` 时**只做投影**：投影越线就
   `failed to fit params ... tensor_buft_overrides already set by user, abort`，模型直接不加载。
   `--fit-ctx` 只是"fit 允许缩到的最小 ctx"，**不是** 262K 的显存保险。
5. **`-b`/`-ub` 必须成对写**：`n_ubatch` 超出 `n_batch` 会被**静默 clamp**，只调一个等于没调。
   Qwen4 262K 上 1024/1024 最优（prefill +44%），2048/2048 反而 decode −11% 且显存只剩 1.1 GB。
6. **#33673**：`draft-mtp` n-max≥2 + `parallel≥2` → CUDA illegal memory access。
   Qwen4 固定 `parallel 1`；n-max 2 实测稳定（+16%）。
7. **#30307（旧 build）**：qwen4exp + MTP + mmproj 图像请求 abort。b12977 实测 1 张图通过；
   升级后先跑一张图再上生产，大图用 `image-max-tokens 1024`。
8. **换 engram 精度别覆盖分片文件**：见 §2.3，用 `--ple` 并且把 engram 放到模型目录之外。

---

## 5. 命令

```bat
:: 探针
python launcher\update_launchers.py --arch-probe Qwen4-35B-A3B-UD-Q4_K_XL --chat <models-dir>
:: 接入（预览 → 写）
python launcher\update_launchers.py --add-model <dir> --minimal --chat <models-dir>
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
