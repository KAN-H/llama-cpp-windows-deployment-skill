# 2026-12-05 会话报告：Qwen4-35B-A3B 落地 + 新架构接入流程

> 这是历史快照，记录当时的路径、命令和结论；长期可复用的手册见
> `references/guides/qwen4-35b-a3b-tuning.md`。部署侧证据：`plan/qwen4/`。

## 1. 起点

用户前一天把 `Qwen4-35B-A3B-UD-Q4_K_XL`（含 mmproj）放到 `D:\dev\models\chat`，并升级到
llama.cpp v1.1.1（build 12977）。现象：

- 用 **legacy `Start-router(router mode) - GPU.bat`**（`--models-dir`）能跑，64K 下约 54.6 t/s；
- 用现役 **`models-config.bat`**（`--models-preset`）不行，需要逐文件手改参数；
- 生成器还把 Qwen4 当成 Qwen3.6-MoE 的邻居，继承了 `n-cpu-moe`。

一句话：**新架构 + 新参数 + 新分片，旧生成器没有入口。**

## 2. 根因（5 条，全部复现）

1. `scan_chat()` 把 `*-00001-of-00002.gguf` 和 `*-00002-of-00002.gguf` 都当 main →
   `models-config.ini` 生成 **两个同名 `[Q11 ...]`**，第二个指向只含 engram 的文件。
2. `preset-overrides.json` 里有一个陈旧键 `Qwen4-...\UD-Q4_K_XL`（下载目录移动前留下的子路径）。
3. `model-profiles.json` 没有 qwen4 profile；`profile_match()` 走 `neighbour`，把 qwen36 的
   `n-cpu-moe 24/29`、`ctx 262144` 抄了过来。
4. `models-config.bat` 的 CLI `--load-mode none` 优先级最高，Qwen4 无法单独用 `mmap`（engram 必须走 SSD）。
5. `[*] n-gpu-layers = 99` 让 `--fit` 放弃（FND-033），而 Auto 档恰恰靠 fit 分层。

## 3. 调研要点

- Qwen4-35B-A3B：40 层 = 10 ×（3 × Gated DeltaNet + 1 × Qwen Sparse Attention），256 专家（8+1），
  Gated Residual 4 分支；原生 1M ctx。
- **engram（PLE）**：layer 2 的 10M bigram/trigram 表，20.5B 参数；本机第二个 11.52 GB 文件就是它
  （单张量 `per_layer_token_embd.weight`，IQ4_NL 10.73 GiB）。
- **MTP 内嵌**：`blk.40.nextn.*`，不需要 `-md`；`--spec-type draft-mtp` 直接用。
- 官方跑法：`--load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU`。
- 采样：thinking `1.0/0.95/20/min_p 0`；`reasoning_effort` 四档；`preserve_thinking` 默认开。
- **#33673**：`draft-mtp` n-max≥2 + `parallel≥2` → CUDA illegal memory access。

## 4. 实测（16GB）

- Auto（fit，无 n-cpu-moe）：64K 46.7 t/s（无 MTP）/ 58.5（MTP1），VRAM 14.2–14.6 GB。
- n-cpu-moe 阶梯（64K）：n24 70.8 / n28 65.95 / n32 61.43 t/s。
- 262K 加载：n28 16,004 MiB（太紧）/ n30 15,164 / n32 14,040 / **n34 12,916（余 3.4 GB，选它）**。
- 262K 长文：MTP1 51.7 t/s / MTP2 **60.2 t/s**，prefill 686 t/s，接受率 0.73，提交 32–33 GiB。
- Router 端到端：加载+短问答 6.7 s；视觉红图 → “Red”；工具 `get_weather`；90K prompt 548 t/s，
  同前缀第二问 cached 89,548 → 2.0 s。

## 5. 代码改动（部署侧）

- `update_launchers.py`：`SPLIT_SHARD_RE` / `is_later_shard`；`read_gguf_meta` 增加
  `nextn / ple_layers / split_* / sampling`；`read_gguf_tensors` 增加
  `engram_gb / mtp_gb / gated_residual_gb / dense_gb / per_layer_total`；
  profile 的 `arch` 硬门；`auto_layout`；`n-gpu-layers` 从 `[*]` 移到各段；
  `--arch-probe` / `--add-model` / `--minimal` / `--prune-stale` / `--accept-new-keys`；
  qwen4 MTP 红线告警；`--accept-new-keys` 前强制重抽白名单。
- `llama_hub.py`：Router 参数编辑器移除 load-mode；文档说明 load-mode 在 `[*]`。
- `model-profiles.json`：新增 `qwen4-moe`（arch=qwen4exp）；qwen36/qwenpaw 补 `arch`。
- `preset-overrides.json`：Q10 Auto + Q12 262K 变体 + 9 条实测点；删除陈旧子目录键。
- `models-config.bat`：删除 CLI `--load-mode none`。
- `launcher-models.json`：Qwen4 手动条目改为 262K/MTP2/ncmoe34；删除陈旧 region 组。
- 重新生成 `models-config.ini`、`MODELS.md`、`launcher-architecture.md`。

## 6. 回归

- `update_launchers.py --check` = 0；只新增 Q10/Q12、删除重复 Q11。
- `_refactor2_regression.py --strict` 全 PASS（3 launchers / 6 entries）。
- `llama-hub.py --write-docs` 正常；MODELS.md 出现 Q10/Q12 与别名映射。
- Router 子进程 argv 逐项核对：`mmap / lazy / -ot / ncmoe34 / ngl99 / parallel1 / MTP2 / ctx262144 / cache-ram4096 / swa-checkpoints8`。

## 7. 教训

1. **新架构的第一道门是 arch，不是名字**：名字像 Qwen 就继承 Qwen 参数，是这次所有怪现象的起点。
2. **分片语义要看张量表**：`-00002-of-` 不一定是普通分片，也可能是 engram。
3. **CLI 全局参数会毁掉 per-model 设计**：`--load-mode` 必须下沉到 `[*]`。
4. **Auto 档要真的能 Auto**：不写 ngl 才能让 fit 工作；这比“抄一个邻居的 n-cpu-moe”可靠。
5. **模型层的稳定性优先于 +16%**：MTP2 只在 `parallel 1` 下成立；不要为了并发把 #33673 放回来。
6. **文档要写“为什么”**：Q10/Q12 的 note 里直接写清测量条件、红线数字和来源，下次不用重新猜。
7. **Auto 档不能带 `-ot`**：真实 Router 复现——带 `-ot` 时 fit 直接 abort，
   23GB 权重全塞进 16GB 卡（VRAM 16,016 / 余 295 / **5.3 t/s**）；去掉后 fit 正常
   （VRAM 14,202 / 余 2.1GB / 46.7 t/s）。Auto 的语义是“让 fit 自己决定”，
   任何 `tensor_buft_overrides` 都会破坏它（FND-066）。
