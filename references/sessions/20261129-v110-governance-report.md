# 20261129 v1.1.0（b12774）升级治理：速度倒挂归因与启动器收敛（专题报告体）

> 日期：2026-11-29 · 二进制：llama.cpp 1.1.0-dev b12774（commit 171527522）
> 硬件：RTX 5060 Ti 16 GiB + Intel U7 270K Plus（24C/24T，无超线程）
> 模型：Qwen3.6-35B-A3B MTP 嫁接版 Q4_K_P（22.3 GiB）+ mmproj F16
> 探针：纯标准库 Python（temp 0 / ignore_eos / 8,281-token prompt / 200-token decode / 3 测）

## 1. 速度倒挂定案（legacy 69 t/s vs preset 56.6 t/s）

| 假设 | 判定 | 数据 |
|---|---|---|
| H1 `n-cpu-moe`（首因） | ✅ | 64K 仅变 n：37→55.47 / 27→65.95 / 20→75.86 t/s（+36.7%）；37 是 262K+MTP+np3 的**显存底线**，不是性能最优 |
| H2 线程/绑核（次因） | ✅ | 262K：t12+`--cpu-range 0-11` 56.63 → t12 62.01 → **t20 66.74** → t24 66.79；64K 变体：t12 74.62 → **t20 88.04** → t24 85.51 |
| H3 `parallel` | ❌ | np1/2/3 单流 55.49/54.87/56.63 |
| H4 显存/图余量 | ❌ | fit 判决 `will leave 4923 >= 2129 MiB`（真实余量 2794）；graph reallocs 全 same-size |
| H5 感知速度 | 非主因 | Q5m 首 delta 763 ms、300 token 内无可见内容（思考链）；64K 无预算 4.37 s |
| H6 MTP 长 ctx 衰减 | ✅ 方向 | 用户日志接受率 0.74→0.51 |
| H7 models-dir 参数未继承 | ✅ 现象（无速度影响） | 显式补齐 71.69 ≈ 自动 71.39 t/s |
| B8 `moe-cache` | ⚠️ 负收益 | 64K n27：1024 → 40.84（−38%）、2048 → 48.87（−26%）⇒ 16 GiB 卡**禁用** |

**线程定稿 `-t 20`**（24C 无 HT：20 即饱和，t24 无增益且 prefill 更低）。
**验收锚点**：64K 快档 Q5m64 = 88.04 ≥ 69 ✅；262K 主档 66.74 vs 69.01 = −3.3% ≤5%（根因=37 层专家驻留 CPU，为显存约束下最优）。

## 2. 落地结论（可复用）

1. **Qwen3.6 只保留 262K 一档**（用户 2026-11-29 决定）：曾经验证过 64K 快档（ctx 65536 + n-cpu-moe 27 + np1 + MTP4，实测 74.6/88.0/85.5 t/s）但**已从脚本与 ini 移除**，数据仅留档。如需重建，按报告中的参数表加回 `variants` 即可——先确认用户是否真需要第二档。
2. **`moe-cache-mib` 在 16 GiB 卡上实测有害**（−26% 到 −38%）：专家缓存需要**空出缓存的空间**，满卡时缓存本身成为开销。与 20261115 报告「缓存必关」结论互证。
3. **绑核 `--cpu-range` 有害**：净损 9.5%（CPU-MoE 专家计算需要全部核）。
4. **models-dir 链路参数不传给子实例**（H7）：legacy bat 宣称的 `--load-mode none`/q8 KV/`-b 1024` 全部未生效（实跑 mmap+f16 KV），但**对速度无影响**——只影响文档描述，不必修。
5. **`--n-cpu-moe N` + `--fit on` 互斥**（FND-066 再确认）：MoE 行上 fit 是装饰性的；n 定值必须真实 ctx 实测（小 ctx 撞不到墙）。

## 3. 治理工程（启动器收敛 / 日志 / 文档）

- **入口收敛**：只保留 `llama-hub.bat` + `models-config.bat`（8082）；菜单 3/4/5/10 移除；归档 `start-*.bat` 不再被生成器重建（`_launcher_exists` 跳过）。
- **日志**：`models-config.bat` 加 `--log-file logs\router-8082.log --log-timestamps -lv 3`；hub 写 `logs\hub-YYYYMMDD.log`；更新器写 `logs\update-YYYYMMDD.log`；`rotate_logs.py`（30 天 / 200 份，只删 .log）。
- **文档漂移修复**：`MODELS.md` 改为「活跃表（= ini 节数）+ 已归档表」两段，variants 单独成行；`launcher-architecture.md` 补日志与轮转、双链路差异、升级注意事项三节。
- **索引刷新**：gitnexus `analyze --force`（8,189 节点；HEAD 未变时 status 会误报最新，必须 --force）；graphify `--force --code-only` + `cluster-only --no-label`（958 节点），`.graphifyignore` 排除 `llama-b12843\` 资产包与 `plan/archive/logs-*`（否则 god-nodes 被 minified JS 淹没）。
- **graphify 语义层无需云端 key**：graphify 没有 copilot backend（CLI 类只有 claude-cli），但其 `openai` backend 官方支持任意 OpenAI 兼容服务——设置 `OPENAI_BASE_URL=http://127.0.0.1:8082/v1` + `OPENAI_API_KEY=<router key>` + `OPENAI_MODEL=<模型ID>` 后直接 `graphify . --backend openai`，用本地 Q5m 做 45 docs+4 图的语义抽取与社区命名。
- **数据文件维护**：`draft-health.json` 需随 build/模型变化重跑（`update_launchers.py --validate-drafts --configured-only`，b12774 实测 Gemma E4B 草稿 acc=0.778）；`draft-blacklist.json` 无问题时保持空；`model-profiles.json` 新模型至少补 GGUF 元数据画像（arch/layers/experts/ctx_train/SWA），**没实测就不填 tuning**；`apply-c9-fixes.py` 属一次性修复已归档；`rotate-api-key.ps1` 无硬编码 key，但它只改注册表 head——收敛后 key 在 `models-config.bat`，轮换需同步手改（GBK）。
- **plan 目录规整**：根目录只留 `_refactor2_*`（不可移动）+ 计划 md + README；当前阶段产物归 `plan/v110/`；历史套件归 `archive/<主题>/`（q6-tuning、qwen38-np-2026-10、ocr-mcp-2026-11、launcher-oneoff）。
- **回滚教训**：`git diff > baseline.patch` 类快照在后续改动叠加后**不可反向应用**；正式回滚路径 = 文件级带时间戳备份（每个关键文件均有 .bak-*）。

## 4. 复现命令（要点）

```powershell
# 64K 快档（t20 = 定稿值）
.\.venv\Scripts\python.exe plan\_v110_ab_probe.py --tag demo-64k --ctx 65536 --threads 20 --np 1 --n-cpu-moe 27 --mtp --nmax 4
# 262K 主档
.\.venv\Scripts\python.exe plan\_v110_ab_probe.py --tag demo-262k --ctx 262144 --n-cpu-moe 37 --ngl 99 --kv-k q8_0 --kv-v q8_0 --batch 2048 --ub 2048 --threads 20 --np 3 --mtp --nmax 4 --load-mode none --kv-unified
```

## 5. 附：Inkling-2-Mini / Qwen3.8 141K+ 配置（同日晚间实测，b12774）

**Inkling-2-Mini（`inkling2_loop`，26.4B MoE/3.4B active，24 层含 12 层 loop×3，ctx_train 1M，SWA1024）**

```text
ctx-size=145408  batch-size=2048  ubatch-size=128  parallel=1
cache-type-k/v=q8_0  flash-attn=on  fit=off
override-tensor=blk.([0-6]|1[7-9]|2[0-3]).ffn_.*_exps=CPU
op-offload=false  mmproj-offload=false  cache-ram=0
model-draft=dspark-Inkling-2-Mini-Q8_0.gguf
spec-type=draft-dspark  spec-draft-n-max=3  spec-draft-ngl=99
```

| 档位 | 结果 |
|---|---|
| 仅官方配方（ot66、无草稿） | 40.93 t/s / 14,630 MiB |
| ot66 + DSpark | 58.65 t/s（acc 0.925）/ 16,020 MiB（余量 <300MB，不可用） |
| **ot77 + DSpark（定稿）** | **61.85 t/s（acc 0.939）/ 15,006 MiB（余 ~1.3GB）** |
| ot44 / ub512 | 反而降到 25-26 t/s（显存吃满后抖动） |
| Router 端到端（22.9K prompt） | prefill 258 t/s / decode 57.4 t/s / acc 0.979 |

关键教训：① loop 架构必须用 `-ot` 卸载**首尾层**，`--n-cpu-moe` 不能替代；② DSpark 在 **b12774 可直接用**（无需 PR #32218）；③ 16GB 卡上 ub 必须 128、余量必须 ≥1GB，否则 decode 断崖。

**Qwen3.8-27B-GSQ-RCO（141K）**：`ctx 141312 / q4_0 KV / ngl99 / np1 / b=ub 256 / 无 MTP` → 28.79 t/s / 14,274 MiB；b/ub 512/1024 无收益，MTP 在 141K 仍不可开（+1.5GiB → 余量不足）。

## 6. 本机交付物索引（不在技能仓，仅指路）
- 归因报告：`plan\v110\_v110_ab_report.md`（含验收锚点 §5）
- 原始数据：`plan\v110\_v110_ab_results.json`（24 条）
- 执行日志 / 交付汇总：`plan\v110\_v110_execution_log.md`、`plan\v110\v110-governance-report.md`

## 7. llama-hub 菜单重排（同日，v1.1.0）

旧菜单留着 3/4/5/10 的空号（单模型启动器与向量端口已收敛删除），本次连续重排：

| 旧 | 新 | 入口 |
|---|---|---|
| 1 | 1 | 更新模型清单 / 同步启动器（`--check` 返回 0 时直接短路，不再问“要不要写入”） |
| 2 | 2 | 启动 Router 8082 |
| 6 | 3 | 模型选择指南（新增 DSpark 段、`ot 定制` 列、O3 选型行） |
| 7 | 4 | 环境诊断（新增 spec-type 现探测、白名单 build 比对、日志段） |
| 8 + 11 | 5 | 参数调优中心：1 速调 / 2 审计 / 3 阶梯扫描 / 4 草稿校验 / 5 实测一览 |
| 9 | 6 | 文档与 Web UI（新增 v110 报告、logs、[W] 重建文档） |

**8 与 11 是否重复**：功能不重复，入口重复。
- 11 = 写 `preset-overrides.json` 的 `params`（改配置，重建 ini/bat）；
- 8 = 把实测点写 `launcher-models.json` 的 `tuning`（测真值，供选值）；
- 8 的审计与 11 的预览共用同一套 `U.vram_verdict`（看）。
三个动作动三个文件，所以合并的是菜单入口，能力全部保留在子菜单里。

**同批增强**
- 速调新增 `ubatch-size`、`spec-draft-n-max` 两个可调项（Inkling-2 定稿 ub128 / DSpark n-max 3 就靠它们）；特殊键改 `s`/`u`/`r`，避免与 8 个数字项撞号。
- 无标定系数的模型（O3/Q6）显存列从「无法预估」改为显示**实测显存**（O3 15,006 / Q6 14,274 MiB，标 `实测`）；实测点来自 `plan\v110\_v115_write_measured.py` 写入的 `tuning.measured_realctx`（9 点）。
- graphify 社区命名改用**非推理模型**（Gemma-4）：Qwen3.6 把答案放 `reasoning`、`content` 为空，graphify 解析 "" 失败 → 全部退成 `Community N`。
## 8. 安全红线改为「只告警」+ graphify 输出预算真相

**红线策略变更（2026-11-29，用户要求）**
- 旧行为：`parallel + spec-type=draft-mtp`、262K+MTP+n-cpu-moe<37、Qwen3.8 MTP>64K 等组合**直接拒绝写入**，必须显式 `--allow-unsafe`。
- 新行为：这些红线**一律写入**，只在 `plan.warnings` / 控制台打 `[红线]` 提示；`--allow-unsafe` 仅兼容保留。
- 实现要点：改公共出口 `_refuse()` 一处，返回 `None` 即可让四个调用点全部放行；**不要逐个模型放宽**，否则漏改。
- 仍然保留的校验：整数/枚举/范围（ctx ≤ GGUF `ctx_train`、`n-cpu-moe ≤ layers`、`parallel 1..8`）——那是防手滑，不是安全红线。

**graphify 社区命名失败的真因：输出预算，不是 JSON 能力**
| 请求 | 结果 |
|---|---|
| `max_tokens=64` + `response_format=json_object` | `content=""`、`finish=length` |
| `max_tokens=1024` + 同一 `response_format` | 274 token、**合法 JSON** |
| `max_tokens=1024` 不带 `response_format` | 同样合法 |
⇒ graphify 走 `_resolve_max_tokens()`，可用 `GRAPHIFY_MAX_OUTPUT_TOKENS` 抬高；命名小批量（`--batch-size 40` 或更小）也能绕开。
另：`--token-budget` 默认 60000 会把多篇文档挤成一个请求，模型只答一部分 → graphify 判定不完整并**拒绝覆盖**已有图（`rc=1`）。本地小模型要用 `--token-budget 2500 --max-concurrency 1`。
## 9. Q6_K 精度档实测（Qwen3.6-35B-A3B-UD-Q6_K，RTX 5060 Ti 16GB）

模型特征：`qwen35moe`、40 层 / 256 专家、`ctx_train 262144`、权重 **27.3 GB**（专家 24.8 GB / 均匀 630 MiB 每层）、mmproj 0.84 GB、**无 nextn 张量（不能开 draft-mtp）**。

三档实测（`b=ub 512`、`q8_0` KV、`--fit off`、`-t 20`、带 mmproj、8.3K prompt）：

| 配置 | decode | prefill | VRAM | 余量 |
|---|---:|---:|---:|---:|
| 64K / n=30 | 53.5 t/s | 727 t/s | 11,026 MiB | 5.3 GB |
| 64K / n=24 | **58.9 t/s** | 912 t/s | 14,806 MiB | 1.4 GB |
| **262K / n=32（定稿）** | **51.1 t/s** | 690–725 t/s | **12,308 MiB** | **3.9 GB** |

结论（按 >=35 t/s + >3GB 余量 + ctx 尽量大）：
- **262K / n=32 是唯一同时满足三条的档**；n=30 在 262K 会掉到 2.7 GB 余量。
- 每降 1 层 `n-cpu-moe` ≈ +648 MiB 显存、约 +1.5–2% decode；每翻倍 ctx（64K→262K）≈ +1.3 GB KV。
- 无 MTP head 时不要写 `spec-type`；`n-cpu-moe` 与 `--fit` 互斥，必须显式 `fit = off`。
- Router 侧实证：子实例 `n_ctx_slot = 262144`、显存 12,406 MiB、最小请求 `finish=length` 正常返回。