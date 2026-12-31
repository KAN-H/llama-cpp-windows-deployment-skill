# Changelog

llama.cpp Windows 多模型部署技能（llama-cpp-windows-deployment-skill）版本变更记录。

## [v3.18.0] - 2026-12-31

> 主题：**Qwen4-35B-A3B UD3.5 100 t/s 冲刺成果入库**（b13810）：冠军配置、13 态实测、
> moe-cache 四重死刑、engram 精度 A/B、preset→ini 覆盖机制。只动 skill（npm 三包版本仍 0.1.1）。

### Added
- 新会话报告 `references/sessions/20261231-qwen4-100tps-sprint-report.md`：13 态全实测表、杠杆判词、
  Q5 engram A/B、长会话衰减解剖（三因子）、HDD 直跑模型 IO 假死、preset→ini 覆盖机制、可复用教训。
- 新 `scripts/qwen4-tuning/decode_sweep.py`（多状态 decode 扫描驱动，纯 stdlib，状态表 JSON 参数化）
  + `sweep_results_20261231.json`（13 态快照，路径占位符化）。
- guide `qwen4-35b-a3b-tuning.md` 新增 §3.7（engram 精度 A/B：Q8_0 锁定定律）与 §3.8
  （长会话衰减解剖 + MTP4 击穿）；§4 坑「八个」→「十一个」（+HDD 假死 / +preset 覆盖 / +n-cpu-moe 非越小越好）。
- SKILL.md §1 触发词 +2 行（decode 提速/长会话衰减；engram 精度/preset 覆盖）；排障表 +2 行
  （长会话掉 60；ini 被同步覆盖）；§5.6 增 preset→ini 生成机制段。
- INDEX.md §5B 占位符登记增 `<models-hdd>` / `<plugin-repo>`。

### Changed
- **Qwen4 冠军配置更新**：n-cpu-moe 34→**32**（n31<n32，41 层非均匀字节，甜点实测别外推）、
  MTP n-max 2→**4**（mtp3 +7.2%@45K、mtp4 再 +5% 且 190K +12.2；12-05「2→3 打平」是 16.5K 工况）、
  threads 20→24（零增益，中性保留）。decode 72.6@16.5K → **92.1@45K / 85.6@190K / 100.7@8K（单针）**。
- moe-cache 判词升级：「大概率更慢」→ **四重死刑**（1536=-49%、512=-58%、2000=-42%、256-1024=-31~-41%）；
  `moe-cache-fit` 不必再试。
- SKILL §6 MTP 健康线 / §3I 表 / 排障「MTP 取了 n-max 2」：加 **Qwen3.6 Q8_K_XL 工作点**限定，
  Qwen4 UD3.5 例外取 4；0.42 接受率口径统一为「12-05 b12977 @16.5K prompt/262K ctx」。
- guide L247 与 `scripts/qwen4-tuning/README.md`「ctx 不影响 decode」加 12-31 修正标注
  （45K→190K -7%（mtp4）/ -13%（mtp2 工况），仅 64K↔262K mtp2 窄区间成立）。
- `model-profiles.json` qwen4-moe：`spec-draft-n-max` 2→4（**仅参考值**：tuned_params 只被
  `--arch-probe` 打印，`--derive-params` 不读、不自动改已有 preset）；`moe.start_ratio_source`
  追加 12-31 标定点（n32/n34 @45K/190K + mtp 阶梯）。
- SKILL.md 版本 v3.17.7 → v3.18.0；build 范围 b13267 → b13810；README.md 文件清单同步。

### Not done
- MTP5 未测（预估 +2-3%）；cache-ram 8192 未实测（TTFT 缓解建议）；冠军配置 100K 上下文探针未测。
- `scripts/launcher_gen/` 代码副本与线上 hash 漂移未处理（历史问题，另行处理）。
- 载荷四副本已同步（公开仓库根 / `plugin/packages/llamacpp/skill/` / `dsh-llamacpp\skill` / `.agents`，11 文件逐字节一致，W012 通过）；公开仓库提交后**推送待用户确认**。

## [v3.17.7] - 2026-12-20

> 主题：**速调中心补齐 17 个可调项**（P1–P3）：5 个普通整数 + 2 个视觉 token + 2 个主机提交预算
> （`cache-ram` / `ctx-checkpoints`）；只动 skill（npm 三包版本仍 0.1.1）。

### Added
- P1 integers: `ubatch-size`、`parallel`、`spec-draft-n-max`、`spec-draft-n-ubatch`、`reasoning-budget`
  （范围见 `tunable_limits`：32-4096 / 1-8 / 1-8 / 0-4096 / 0-32768）。
- P2 vision: `image-max-tokens`、`image-min-tokens`（0-16384，0=跟随模型）。
- P3 host commit budget: `cache-ram`、`ctx-checkpoints`（0-65536 / 0-256）+ `HOST_KEYS` + `host_state_budget()`
  （最小实现；**未**公开 host-budget 菜单页与 `commit_status()`）。
- `tunable_hint()`：统一提示函数（不含本机实测数字；换算与实测见 SKILL.md §5.8 与视觉 token 段）。
- `TUNABLE_INI_KEYS` 共 17 键（unset 后旧 ini 行不再残留）。
- 契约测试：17 个 tunable 的 kind/limits + 新增 plan 告警（spec-type 未开、主机内存预算等）。

### Changed
- `_edit_one_param` 改用 `tunable_hint()`；`batch-size` / `ubatch-size` 的显存提示与 plan 告警改为通用措辞。
- 脱敏口径：公开 SKILL 已有的数字（§5.8 等）留在 SKILL；hub 内提示/告警不复述具体数字。
- `SKILL.md` 版本 v3.17.6 → v3.17.7（6C 节改写为 17 项清单）。

### Not done
- host 预算菜单页 `act_host_budget` / `commit_status()` / `--host-budget` 未公开（按决定）。
- `tunable_help()` 说明块未搬（公开继续用 hint）。
- npm 三包版本仍 0.1.1（本次只改 skill 载荷与源码）。

## [v3.17.6] - 2026-12-20

> 主题：**Qwen4 engram 三参数接入参数调优中心**：`load-mode` / `lazy-mode` / `override-tensor`
> 进入参数调优中心（菜单 11）与插件「参数」页，带 choice/str 校验、Qwen4 告警与审计、unset 归属修复。

### Added
- **参数调优中心 +3 项**（`llama_hub.py` 的 `TUNABLE` 5 → 8）：
  `load-mode` / `lazy-mode`（`choice` 枚举）、`override-tensor`（`str`：`张量正则=设备`，可逗号多组）。
  三者是**模型级键**（ini 模型段 / `[*]`），不是 Router 级 CLI 参数。
- **枚举与 llama-server 核对**：`load-mode` = auto/none/mmap/dio；`lazy-mode` = auto/on/off
  （`--help` 默认 auto；dio/off 由实机探测确认被接受）。
- **`options` 字段**：`--params-preview --json` 与 `--param-plan` 的 tunable/plan 新增 `options`
  （choice 的合法值）；非数值类型的 `limits` 为 null。
- **插件面板**：`choice` → Seg 分段按钮（选项来自启动器下发，不复制枚举）；`str` → 文本框 + 格式示例；
  新增 k682/k683 文案；`server-en.json` 补 3 个 tunable 标签英文。
- **Qwen4 告警与审计**：engram 需要 `load-mode=mmap` + `lazy-mode=on/auto`；Auto 档
  （`--fit` 自动分层、未显式写 `n-cpu-moe`/`n-gpu-layers`）加 `override-tensor` 会令 fit 放弃（FND-066）；
  提醒「load-mode 不要写进 Router CLI」。
- **unset 归属**：`update_launchers.TUNABLE_INI_KEYS`（8 键）并入 `INI_MANAGED_KEYS`，
  unset 后旧 ini 行不再被 `ini_preserved_keys()` 带回来。

### Changed
- `parse_tunable_value()` 增加 `choice` / `str` 分支；非法值提示明确（枚举列出合法值 / 格式示例）。
- `SKILL.md` 版本 v3.17.5 → v3.17.6（6C 节补速调三键说明）。
- 三包版本仍 0.1.1（本次只改源码与 skill 载荷，未发 npm 包）。

## [v3.17.5] - 2026-12-17

> 主题：**完整双语界面（含服务端文案）+ 发布加固 + README 功能全景刷新**。2026-12-17 公开仓库改动集合；
> 本机私人部署与已部署技能副本未被触碰。

### Added
- **服务端文案本地化**：新增 `plugin/packages/llamacpp/lib/msg.js`（`L()`、`runWithLang`、
  `localizeDeep`）与 `lib/server-en.json`（455 条英文译文）。`lib/` + `core/` 里 439 条中文展示文案
  （错误、告警、新鲜度原因、退出码结论、能力矩阵、作业消息、启动器可调参数标签）改为 `L()`；HTTP 边界
  （`core/routes/dispatch.js`）按 `x-llamacpp-lang` / `?lang=` 建立请求语言作用域；作业按提交时语言运行；
  状态缓存按语言分桶。客户端每次 API 调用携带当前语言，切换语言即时重新拉取并重挂载当前视图。
- **服务端 i18n 门禁**：`lib/server-i18n.test.js` —— 扫描 `lib/`+`core/` 的 CJK 字面量必须走 `L()` 或在
  模块级标签表内；每条消息必须有英文条目且英文不含 CJK；`L()` / `localizeDeep` / 作业语言 / HTTP 头行为测试。
- **DSH 0.3.0-rc.3 真机验收记录**（干净 Windows 11 VM：Node `^24.22.3 || >=26.13.1`、`pnpm` 在 PATH）。
- **三包发布 npm 0.1.1（2026-12-17）**：`@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`、`@kan-h/dsh-llamacpp-suite`
  —— 随本版发布完整英文界面（服务端文案）与 README 刷新；上一版 0.1.0 发布于 2026-12-16（初始发布，不含服务端英文文案）。
- **README 界面截图与动图**：`plugin/media/screenshots/`（7 张干净 VM 实拍 + `wizard-flow.gif` / `dsh-flow.gif`）；
  `plugin/README(.zh)`、根 README 新增功能亮点 / 近期更新 / 已知边界，安装规范收敛为一条 npm 命令优先并注明当前版本 0.1.1。

### Fixed
- 推理冒烟只接受回环 http 且无凭据的 `routerBase`，Router API key 不再可能被发往任意 URL。
- `downloadToFile` 改用 `stream.pipeline`，写磁盘失败（EACCES/ENOSPC/EISDIR）以带 code 的错误 reject，
  不再因未处理的流 error 让宿主进程崩溃。
- 运维页新增二阶确认的「接受新模型并应用（`--accept-new`）」（core 接受 `{action:'apply', acceptNew:true}`
  → `--fix-moe --yes --accept-new`），`--check` 返回 exit 2 后不再是死路。
- IPv6 `::1` 主机在健康检查 URL 中加方括号（`core.js` / `lib/setup/router.js`）。
- 交互菜单启动包装保持纯 ASCII，部署根与目标 bat 通过环境变量传递（非 ASCII 部署路径可用）。
- `update_launchers.py` 成功 apply 后写 `launcher/backup/.last-apply.json`，面板参数新鲜度按内容哈希判定
  （修复新装后立即误报「参数还没生效：ini 未重建」）。

### Changed
- 三个 npm 包版本 `0.1.0` → `0.1.1`（`@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`、`@kan-h/dsh-llamacpp-suite`），按 llamacpp → shim → suite 顺序发布。
- `client.js`：API 请求携带 `x-llamacpp-lang`；语言切换时清空上次命令结果并刷新全部数据、重挂载视图。
- `SKILL.md` 版本升至 v3.17.5；`plugin/DEVELOPING(.zh)` 增补服务端 i18n 架构与门禁说明。
- `plugin/.dev-notes/reviews/2026-12-16-v1-release-review.md` 记录独立代码复核逐条处置（评测材料，不随包）。

## [v3.17.4] - 2026-12-14

> 主题：**DSH 插件套件 + 独立 Web UI 文档落地**。全部改动在公开仓库 `feat/dsh-plugin-suite` 分支上；
> 本机私人部署与已部署技能副本未被触碰。

### Added
- **`plugin/` 工作区文档（中英双语）**：`README` / `DEVELOPING` / `MIGRATION` 的 `.md` 与 `.zh.md`
  成对文件；`packages/llamacpp/PRIVACY.md` 重写为与实现一致（作业库、`metrics.jsonl`、`smoke.json`、
  `install-record.json`、`router.json`、下载/构建/探测网络行为、凭据与删除方式），`local-llm-shim/PRIVACY.md` 增加中文摘要。
- **独立技能 / DSH 插件 / 独立 Web UI 三条使用路径**写入 README 与 SKILL 维护 SOP。

### Changed
- **SKILL.md llama.cpp 版本区间**：`b10056 – b12977` → `b10056 – b13267`（实测 v1.1.1-dev / build 13220–13267）。
- **SKILL.md §10 维护 SOP**：新增插件随包载荷同步（`plugin/packages/llamacpp/skill/` + `check-workspace`）、
  测试/打包验证与双语文档更新步骤。

### Fixed
- 删除 `PRIVACY.md` 中已过时的“作业库与指标仅为原型、安装器未实现、独立启动不恢复作业”等描述。
- **面板视图切换刷新数据**：向导完成后首次进入「模型 / 服务 / 文档 / 日志」不再显示应用启动时的旧错误或空数据
  —— 进入 `models`/`params` 重新拉取 `params-json`，`services` 刷新 Router 模型/端口归属/启动菜单，
  `logs`/`docs` 刷新日志与 inventory，`overview` 刷新状态与 Router 模型；由干净 VM 实测发现并复验。

## [v3.17.3] - 2026-12-13

> 主题：**冷启动可用性 + 参数写入的并发安全**。全部改动在公开仓库
> `feat/dsh-plugin-suite` 分支上，配套 DSH 插件与独立 Web UI；现用私人部署未被触碰。

### Fixed — 会让新用户卡住的
- **冷启动不再抛 traceback**：注册表里还没有 `launchers` 时，
  `KeyError: 'launchers'` 换成"这是冷启动 + 引导三步"的提示，退出码 1。
- **`--extract` 不再整体中止**：以前缺 `start-Gemma4-Launcher.bat` / `start-Qwen-Launcher.bat`
  任一个就退出，而随包资产只有 CPU 模板 —— 也就是说文档里的冷启动路径**根本走不通**。
  现在缺哪个跳过哪个并提示，一个都没有才报错。
- **新模型的 family 找不到启动器不再 `KeyError`**：回落到注册表 `default`
  （再退到唯一的启动器），并在日志里写明落到了哪个。
- **`models-config.ini` 缺失不再假成功**：打印"将创建"后曾返回 exit 0「无需更新」，
  INI 永远不重建；现在会真的重建。

### Fixed — 参数写入
- **失败回滚不再覆盖并发修改**：重建失败后的自动回滚以前直接拷贝备份，
  会抹掉失败期间另一笔**已成功**的参数写入。新增
  `--param-restore <BACKUP> --expected-sha <写后> --backup-sha <备份> --json --yes`，
  在同一跨进程锁内双哈希校验，冲突即 `file_changed` / `backup_changed` 并拒绝覆盖，
  同时留一份取证备份。
- 备份文件名加同秒序号，避免同一秒内两次写入互相覆盖。

### Docs
- `scripts/launcher_gen/README.md`：新增「`llama-hub.py` 的参数接口」与「冷启动」两节，
  写明锁、双哈希与回滚语义。

### Verified
- 主包 114/114、shim 6/6、suite 1/1 通过；清洁室冒烟 25/25
  （从 `npm pack` 产物起，冷启动 → `--extract` → 生成 ini → 独立服务鉴权 → 参数写入重建）。

## [v3.17.2] - 2026-12-05

> 主题：**复核纠错 + 便携生成器补齐新架构接入**。v3.17.0/3.17.1 有四处结论经原始日志与
> 数据复核对不上，本版逐条更正并在旧条目处留了 `⚠️ 后被更正` 标记（不删旧文，
> 便于追溯当时为什么那么写）。

### Fixed — 安全 / 会打断部署的
- **`engram 换精度`不再教"先删 shard 2"**：Qwen4 的 Auto 档（Q10）与 Tuned 档（Q12）共用
  同一个主模型，而 Auto 档没有 `ple` —— 先删分片会让它拿不到 engram。改为
  **保留分片 → 所有引用条目都补 `ple` → 逐条验证 → 再决定清理**。
  同时把"已验证"收窄为**通路**（现有 IQ4 分片作外部 `--ple`、Router 渲染成 `--shard`），
  明确 Q5_1/Q8_0 的 `engram-*.gguf_file` **未在本机端到端跑过**。
- **fit `abort` ≠ 模型不加载**：`logs/qwen4-t3-moecache2000.log` 里 abort 之后模型照样
  `model loaded`，并完成 16,560-token prefill + 192 token 生成。新表述：abort 只表示 fit
  放弃调整；能不能跑取决于显式参数，安全性来自 n-cpu-moe 阶梯而不是 fit。

### Changed — 移植到发布载荷的生成器能力
- `scripts/launcher_gen/update_launchers.py`：
  - **分片识别**：`SPLIT_SHARD_RE` / `is_later_shard()`；`scan_chat()` 只把 `-00001-of-NNNNN`
    当模型入口，后续片进 `shards`。修复前同一 checkpoint 会生成**两个同名段**。
  - **`--arch-probe` / `--add-model` / `--minimal`**：读 GGUF 头 + 张量表，打印
    arch / 层数 / 专家数 / 分片 / engram / 内嵌 MTP / 命中 profile 的 required 参数；
    写条目时强制 AUTO 布局（不写 `n-cpu-moe` / `n-gpu-layers` / `-ot`）。
    **不需要注册表**，新机器接第一个模型就能跑。
  - **profile 回退**：`LAUNCHER_DIR` 没有 `model-profiles.json` 时回退到技能自带
    `references/assets/model-profiles.json`（修复前实测加载 **0/19** 条）。
  - **arch 硬门**：`profile_match(dirname, profiles, arch=...)` 丢弃 arch 不一致的 profile；
    不传 `arch` 时行为不变。
  - `read_gguf_tensors()` 增产 `roles`（engram / nextn / gated-residual 字节），供探针使用。
  - 新增 `DRAFT_SIDECAR_PREFIXES`：`mtp-*` / `dspark-*` / `dflash*` / `eagle3-*` 等草稿文件
    不再被当成模型。
- **新增 `scripts/tests/test_scan_shards.py`**（10 个闸门）：分片/单文件/三分片/mmproj-only/
  下划线目录/草稿文件/arch 硬门/bundle profile 可达。

### Added — 可移植探针与原始数据
- **新增 `scripts/qwen4-tuning/moecache_ab.py`**：`--moe-cache-mib` A/B，带显存峰值采样与
  **逆序第二轮**；子进程自动剥掉 `LLAMA_API_KEY`（否则探针死在 HTTP 401）。
- **新增 `scripts/qwen4-tuning/moecache-ab-2026-12-05.json`**：路径占位符化的原始数据。

### Corrected — 数值归因
- **`-b/-ub`（672 → 967）不是 clamp 修复**：该 A/B 是 `1024/512` → `1024/1024`，未越界。
  真实机制是 ubatch 变大后每个 ubatch 摊销的专家搬运更少；clamp 规则本身仍成立。
- **Qwen3.6 的 944 t/s 属「262K + 1024/1024 + 无 MTP」档**（同 262K 开 MTP2 是 897.38），
  与之对比的 551 来自「64K + 512/512 + 无 MTP」—— 三个数工况不同，不是单变量 A/B。
- **跨量化阶梯标注为估算**：本机只实测过 Q4；删掉"实测的 39 t/s"，`−15% KLD` 标为上游表数值
  （engram 表里 IQ4_NL→Q5_1 只有约 −4.5%，两表不可混用）。
- **decode 结论收窄**：只保留"本工作点实测 72.6"；撤掉"16GB 不可能 100+"的绝对说法，
  并注明 Strata 的 130–160 t/s 来自**另一规模的模型**，不能当 Qwen4 对照。
- **`load-mode` 不是 Router 级参数**：它属于 ini `[*]` + 模型段覆盖，绝不该写进 Router CLI。
  同步修正 §6C 名单与 §九 检查清单。

### Verification
- `python scripts/tests/test_scan_shards.py` → 10/10 OK
- `python scripts/tests/test_portable_scripts.py` → 7/7 OK
- `python scripts/tests/test_mtp_graft.py` → 全部闸门按设计拒绝
- `update_launchers.py --arch-probe <Qwen4 目录>` → `qwen4exp` / 41 层 / 256 专家 /
  1 main + 1 shard / engram 10.73 GiB / MTP blocks [40] / profile `qwen4-moe` (exact)

## [v3.17.1] - 2026-12-05

### Added — Qwen4 量化阶梯（换 Q5/Q6/Q8 或往下 Q3）
- 用 `n-cpu-moe` 阶梯标定「每层 562 MiB / 吞吐 ≈ 1/(CPU层数×每层专家字节)」，
  34→40 层验证误差 4%（predict 61.7/822 vs 实测 64.4/817）。
- 结论：`Q5_K_S` 是唯一接近免费的一步（+3% 专家字节、−15% KLD、n35、约 −6% 速度）；
  `Q6_K_XL`/`Q8_K_XL` 在本机先被 NVMe 容量（46.2 GiB 可用）和内存（Q8 需 48.4 GiB > 47.4 GiB）挡住；
  **想更快应往下换 `Q3_K_XL`**（~100 t/s decode / ~1,350 prefill，代价 −1 pt 准确率）。
- 从 Q4 往上任务准确率是平的（94.0→95.3→94.8），只有 mean KLD 在降 —— 升级买到的是分布保真度，
  不是成功率。换量化后必须重扫 `n-cpu-moe`。
- 记录 E:/F: 是机械盘、engram 必须留在 NVMe；MTP 头随量化长大且不被 `n-cpu-moe` 覆盖。

> ⚠️ **后被 2026-12-05 复核更正（v3.17.2）**：本节 5 行里的速度/质量数字**都是外推估算**
> （本机只实测过 UD-Q4_K_XL）；「Q8 实测 39 t/s」说法错误 —— Q8 从未下载或运行；
> `−15% KLD` 出自上游权重表且本轮未逐项核对。结论方向（Q5_K_S 性价比最好、Q6/Q8 先被内存与盘挡住）
> 仍成立，但**不能当承诺**，换档必须重扫 `n-cpu-moe` 并实测。

## [v3.17.0] - 2026-12-05

### Added — Qwen4 复核（同日实机 A/B）
- **`-b`/`-ub` 必须成对**：`n_ubatch` 超出 `n_batch` 会被静默 clamp。262K/n34/MTP2 上
  ub512 → ub1024 让 prefill **672 → 967 t/s（+44%）**、decode 68.1 → 72.6，只多 540 MiB 显存；
  b2048/ub2048 反而 decode −11%、显存只剩 1.1 GB。
- **`--load-mode none`/`dio` 是第二个 prefill 杠杆**：967 → 1525/1550 t/s（+58%），
  但提交 33 → 49.8 GiB；47 GiB 物理内存的机器默认仍用 `mmap`。
- **decode 天花板结论**：专家卸载 34→26 层只到 84.6 t/s（+16%），20 层时显存打满反而 77.9；
  `-t 8` 更慢。瓶颈是 CPU 侧专家带宽，不是缺参数。同 build 的 RTX 5090 32GB 在 44K prompt 上
  decode 也只有 **62.8**；网上 130–160 t/s 来自 **Strata**（独立引擎，专家全部驻显存，需 32GB 卡，
  12GB RTX 5070 上只有 7–8.5 t/s）。
- **新增 `--ple` engram 换精度流程**（同义 `--shard`）：删 shard 2 → engram 文件放模型目录之外 →
  preset 加 `ple = <路径>`。b12977 实测通过（`per_layer_token_embd ... lazy read enabled`）。
  精度性价比 Q8_0（KLD −6%）> Q5_1；BF16 相对 Q8_0 无收益。
- **更正**：`--fit-ctx` 只是 fit 允许缩到的最小 ctx，不是显存保险；带 `-ot`/`n-cpu-moe` 时
  投影越线即 `abort`，模型不会加载。旧稿 90K prefill 548 t/s 那次 argv 是 MTP **n-max 1**。

### Added — Qwen4-35B-A3B（qwen4exp）整档经验
- **新增 `references/guides/qwen4-35b-a3b-tuning.md`**：16GB 实机档案。262K + n-cpu-moe 34 +
  内嵌 MTP n-max 2 + `mmap/lazy` engram + `parallel 1` →
  **decode 60.2 t/s / prefill 686 t/s（64K prompt）/ VRAM 13.2 GB / 提交 32–33 GiB**。
- **新增 `references/sessions/20261205-qwen4-35b-a3b-tuning-report.md`**：五个根因
  （分片误判、陈旧子目录键、邻居 profile、CLI load-mode、`[*] ngl` 杀死 fit）与完整改动清单。
- **SKILL.md §3B 新增 Qwen4 小节**：engram 是 shard 2、MTP 内嵌、`--load-mode mmap`、
  `--spec-type draft-mtp`、`parallel 1` 红线。
- **SKILL.md §5.4 补充**：`load-mode` 已从 Router CLI 下沉到 preset 的 `[*]`，
  否则 per-model `mmap` 无法覆盖。
- **SKILL.md §6 补充**：内嵌 MTP（`nextn_predict_layers`）与 #33673（深度≥2 + parallel≥2 → CUDA IMA）。

### Changed — 新架构接入流程
- 部署侧新增 `--arch-probe` / `--add-model` / `--minimal` / `--prune-stale` / `--accept-new-keys`。
- 未知 arch 不再走 `neighbour` 继承，而是 `auto_layout`（不写 n-cpu-moe / n-gpu-layers，交给 `--fit`）。
- `model-profiles.json` 的 profile 增加 `arch` 字段；arch 不一致即忽略。

### Fixed — 分片/预算
- `scan_chat()` 只把 `-00001-of-NNNNN` 当 main；后续 shard 进 `shards`，不再生成两个同名段。
- `read_gguf_tensors()` 区分 `per_layer_token_embd`（engram）、`.nextn.`（MTP）、`.hc_`（Gated Residual），
  engram 不再计入 VRAM 预算。
- **Auto 档不能带 `-ot`**：`-ot` + `--fit` 互斥（FND-066），实测 5.3 t/s / 余 295 MiB；
  去掉后 46.7 t/s / 余 2.1GB。Q10 用主段 `drop` 清掉旧 ini 残留。

### Known gap
> ⚠️ **后被 2026-12-05 复核更正（v3.17.2）**：本节有四处与原始日志/数据对不上 ——
> ①「删 shard 2 再加 `ple`」会打断共用同一主模型的 Auto 档（它没有 `ple`），正确顺序是
> **保留分片、先给所有条目补 `ple`**；②fit 的 `abort` **不代表模型不加载**（实测 abort 后
> 仍 `model loaded` 并完成推理）；③`-b/-ub` 那组的「clamp」归因不成立（`1024/512` 未越界）；
> ④decode 天花板一段引用的 Strata 数字来自**另一规模的模型**，不能当 Qwen4 对照。

- `scripts/launcher_gen/` 的便携副本**已补上**分片识别、`--arch-probe` / `--add-model` /
  `--minimal`、profile 回退与 arch 硬门（见 v3.17.2）。
  **仍未移植**：`--prune-stale` / `--accept-new-keys` / `--tune-sweep` 在部署侧的后续改动。
  部署侧 `<部署仓库>\launcher` 仍是权威实现，便携版遇到行为差异以它为准。

## [v3.16.0] - 2026-12-05

### Added — key 存储形态的两条硬约束（实测）
- **SKILL.md §四 Step 4 新增「key 的存储形态」一节**：换文件格式（JSON / YAML / 加密）不提升安全性，
  因为 llama-server 启动必须拿到明文；真正决定暴露面的是明文去了哪。
- **`rotate_api_key.py --harden`**：只修 key 文件权限，不动 key 值。
- **`scripts/tests/test_portable_scripts.py` 新增 ACL 闸门**：开启继承的探针文件必须被判为
  「可被其他账户读取」，`--harden` 之后必须变为「仅本人 + SYSTEM」，且仍可被本进程读取。

### Changed
- `scripts/rotate_api_key.py`：写盘后用 `icacls` 去继承并只授「当前用户 SID + SYSTEM」，
  取代在 Windows 上是空操作的 `os.chmod(0o600)`；`--show` 增加「谁能读」，`--check` 增加
  「继承 ACL 未收紧」与「env 与文件不一致」两条告警；key 解析改为**文件优先**（与启动器一致）。
  SID 取自 `whoami /user`，不依赖 PowerShell 的 `Get-Acl`（实测在受限会话里模块加载失败）。
- `scripts/q6-tuning/_refactor2_regression.py`：闸门 C 接受 `--api-key` **或** `--api-key-file`；
  新增 D2 校验（`--api-key-file` 赋值一次、启动块用 `%AUTH_ARG%`、旧式 `--api-key "%API_KEY%"` 不得出现），
  默认只告警、`--strict` 下致命；另加「不得出现 `sk-...` 字面量」硬校验。

### Fixed
- `os.chmod(0o600)` 在 Windows 上**不设 ACL**，实测 `api-key.txt` 带着 `BUILTIN\Users:(I)(RX)` 继承权限 ——
  本机任何登录用户都能读。改用 `icacls /inheritance:r` 后只剩「本人 + SYSTEM」两条 ACE。

## [v3.15.0] - 2026-12-05

### Added — 两个可移植运维脚本（401 归属 / API key 轮换）
- **新增 `scripts/auth_diag_proxy.py`**（纯 stdlib）：llama-server 拒绝 key 时只打印
  `unauthorized: Invalid API Key`，没有 IP / UA / 路径。`--scan <log>` 回放已有日志的
  unauthorized 时间线；`--port 8092` 起反向代理，401 打印来源 IP、归属、User-Agent、
  携带 key 与当前有效 key 的指纹对比，退出时按来源汇总。
  可移植：`--root` / `--key-file` / `--log-file`，对应 `LLAMA_ROOT` / `LLAMA_KEY_FILE` /
  `LLAMA_LOG_FILE`；脚本在 `launcher/` 下时仍按部署布局推导默认值，换目录零参数也能跑。
  网段分类覆盖 `127/8`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`fc00::/7`、
  `fe80::/10`，并把 IPv4-mapped IPv6 折回 IPv4 —— 不再把局域网/本机 401 报成「外网」。
- **新增 `scripts/rotate_api_key.py`**：`--launcher-dir` / `--root` / `--key-file` /
  `--no-regen`（旧名 `--no-regenerate` 保留为别名），对应 `LAUNCHER_DIR` / `LLAMA_ROOT` /
  `LLAMA_KEY_FILE`。`--show` 看 key 来源，`--check` 只扫描（live 文件仍有旧 key 字面量时
  返回 1），`--scope all` 连 `plan/`、`logs/`、`backup/` 副本一起清。
  重新生成不再硬依赖 `.venv` 或某个 `.bat`：用当前解释器，依次找同目录
  `update_launchers.py` → `update-launchers.bat`，都没有就跳过并提示 `--no-regen`。
- **新增 `scripts/tests/test_portable_scripts.py`**：6 组可移植性闸门 —— 源码无盘符绝对路径、
  两个脚本在任意目录 `--help` 可运行、`--no-regen` 别名存在、网段分类边界、`--show/--check`
  不依赖脚本所在位置、`--scan` 相对路径按 `--root` 解析。

### Changed
- SKILL.md 升 v3.15.0：触发词新增「401 / 鉴权失败」「API key 轮换」两组；§四 Step 4
  补充两个脚本的用法与覆盖参数；§九 验证清单新增「401 来源可定位」「key 无字面副本」；
  §十 维护 SOP 第 4 步指向 §6D。
- **SKILL.md 新增 §6D「主题提交与索引」**：一个 commit = 一个可复述、可验证的主题；
  提交前看暂存集，密钥/日志/预览产物不入库；提交信息写「现象 → 根因 → 修复」；
  提交后打印 `git log --oneline -1` + `git show --stat HEAD`；主题索引锚点用文件名而不是
  本机提交号。
- `README.md` / `references/INDEX.md`：脚本清单增加 `auth_diag_proxy.py` 与 `rotate_api_key.py`。

### Fixed
- `scripts/launcher_gen/llama_hub.py`：`_tps_now()` 遇到 `tuning.source = inherited-from:*`
  的条目返回 `None` —— 继承自别的条目的调优不再冒充「当前设置实测速度」。
- `scripts/launcher_gen/update_launchers.py`：`vram_verdict()` 对继承调优条目返回
  `(None, None, None)` —— 显存判定显示「无校准」，而不是误导性绿灯。

## [v3.14.0] - 2026-12-04

### Added — 长会话 OOM 的真相：主机提交（commit）不是显存
- **新增 `scripts/commit_probe.py`**（纯 stdlib、只读、Windows）：打印**提交账本**
  （物理 / 页面文件 / 提交上限 / 已用 / 余量）+ 各 `llama-server` 的**私有提交**（psapi `PrivateUsage`，
  不是工作集）；`--budget --cache-ram N --ctx-checkpoints N` 直接判某个配置能不能活；
  `--sample SECONDS --interval S` 在跑长会话时抓提交峰值；`--json` 给面板。
  常数为实测值，全部可用 `--checkpoint-mib` / `--session-tokens` / `--safe-mib` / `--reserve-mib` 覆盖。
- **新增 `references/sessions/20261204-longctx-oom-commit-report.md`**：日志时间轴、两个被排除的假设
  （显存 / 重载泄漏）、提交账本、`ggml_cuda_copy_tensor_n` 的机制、默认预算推导、
  「为什么用了几天才炸」、修复 A/B（含 `cache-ram 0` 的反例）、判据表、四条不变量、残余风险。
- **SKILL.md 新增 §5.8「主机提交（commit）」**：`--cache-ram` / `--ctx-checkpoints` 是主机内存预算；
  默认 `8192 + 32×~68 MiB ≈ 10.1 GiB`；实测一条 64K 会话状态 861.6 MiB、单个检查点 67.8 MiB；
  `1024 / 8 = 1.55 GiB` 就够且速度不变；附四条不变量与 `commit_probe.py` 用法。

### Changed
- §3I 定稿参数表新增 `--cache-ram` / `--ctx-checkpoints` 一行（1024 / 8，指向 §5.8）。
- §五 标题标注「主机提交见 §5.8」。
- 触发词新增「长会话 OOM / 提交」一组（含 `ggml_cuda_copy_tensor_n`、`-1073740791`、
  `cache-ram`、`ctx-checkpoints`、`cudaStreamSynchronize`）。
- §九 验证清单新增两条：主机提交余量 ≥ 2.5 GiB 且该条目主机侧预算 ≤ 2.5 GiB；
  错误分流口径（`ggml_cuda_copy_tensor_n` ⇒ 查提交，`cuMemSetAccess` ⇒ 查显存）。
  同时把「以上八项」改成「以上各项」（清单早就超过 8 条了）。
- Troubleshooting 新增 5 行：长会话后子实例消失（`ggml_cuda_copy_tensor_n` + `-1073740791`）、
  「显存还剩 1 GiB 却 OOM」的分流、`cache-ram 0` 丢缓存、`ctx-checkpoints` 与 `swa-checkpoints` 是别名、
  小模型也吃默认 10.1 GiB 预算。

### Fixed
- 纠正一个会误判方向的归因：**`CUDA error: out of memory` ≠ 显存不够**。要看错误落在哪个函数 ——
  `ggml_cuda_copy_tensor_n` / `cudaStreamSynchronize` 是**主机提交**，`cuMemSetAccess` /
  `failed to allocate` 才是显存。按前者去降 `n-cpu-moe` 反而更糟（卸载专家会增加提交）。

## [v3.13.0] - 2026-12-01

### Added — 参数调优界面工程（三层生效范围 / 改 bat 的字节规矩）
- **新增 `scripts/router_knobs.py`**（纯 stdlib，任意 router `.bat` 通用）：`--list` / `--plan` / `--set`
  单个 **Router 级**参数（`--sleep-idle-seconds` / `--load-mode` / `--models-max` / `-np` / `-t` /
  `--timeout` / `--fit` / `--fit-ctx`）。六条硬规矩全部内置：ASCII 严格解码、**保留原 EOL**（CRLF 不被转成 LF）、
  只改一行且保留缩进与行尾 ` ^`、**保留原拼写**（`-t 20` 改值后仍是 `-t`）、写后**断言该 flag 恰好出现 1 次**、
  值未变不写盘、备份同秒不覆盖、并同步 `REM ... [router-knobs] k=v` 注释标记。
- **新增 `references/sessions/20261201-launcher-tuning-ui-report.md`**：三层生效范围表（preset / Router / 客户端）、
  9 个真 bug 的「现象 → 根因 → 修复」、图片 token 参数的三档实测、改 bat 六条规矩、
  「新增一个可调项」的 10 条检查清单。
- **SKILL.md 新增 §6C「参数调优中心的四条不变量」**：①写盘后必须重载内存态 ②估算必须用合并后的有效参数
  ③读数必须走统一访问器 ④数字只做项号；并附两条 Router 级经验。

### Changed
- §四 参数速查表新增 `--sleep-idle-seconds` 一行（`900` 或 `-1`，含常驻/卸载实测数字）。
- 触发词新增「参数界面 / 改 bat」一组；「空闲卸载」指向 §6C。
- §九 验证清单新增两条：Router 级参数只出现在 bat 里（ini 有同名键即为死参数）、改 bat 后必须
  `router_args_probe.ps1` 核实渲染结果。
- Troubleshooting 新增 5 行：Router 级参数写 ini 无效、手改 bat 后行为异常（EOL/续行符/编码）、
  同步完界面还是旧数据、参数项变多后数字键跳错页、"最优档"建议一改就 OOM。
- `references/INDEX.md` / `README.md`：增新脚本与新报告行。

### Fixed
- 纠正一个容易踩的误解：**「参数调优中心」里能改的东西不等于都写 `preset-overrides.json`** ——
  Router 级参数（`-t` / `-np` / `--sleep-idle-seconds` / `--load-mode` / `--models-max`）写 ini 是死参数。

### Notes — 结论摘要
- **一个参数能不能进界面，取决于它"生效在哪一层"**；写错层不会报错，只会静默无效。
- **估算输入用错层级（覆盖值 vs 有效值）会给出"精确的错误答案"**，比报错更危险
  （实测把一个 14,682 MiB 的工作点算成 12,140）。
- **改 `.bat` 是字节工艺**：EOL、续行符、单次出现、注释标记，四样都要断言。
- **同步类功能要负责"同步完之后的一屏"**：只写文件不重载，用户会以为失败。

## [v3.12.0] - 2026-11-30

### Added — Qwen3.6-35B-A3B UD-Q8_K_XL：262K + 内置 MTP + 视觉（16GB 实机）
- **新增 `scripts/vision_probe.py`**（纯 stdlib，无 Pillow）：确定性噪点 PNG 逐档升分辨率，
  记录 **图片 token / 墙钟 / 显存 / 服务是否被打死**，输出 JSON + 人读表格；
  `--extra-args "--image-max-tokens 1024"` 可直接对比「设上限前后」。用它量出的结论：
  `图片 token = (边长/32)²`，1920² 是天花板，**2048² 直接 CUDA OOM**，设 1024 后 6000² 也安全。
- **新增 `references/sessions/20261130-qwen36-q8-mtp-vision-report.md`**（专题报告体）：
  每层专家**非均匀**字节表与尾部累积曲线、三点标定的显存方程、MTP n-max 曲线与
  `--spec-draft-n-ubatch` 阶梯、`n-cpu-moe` 墙、RAM/sleep-idle/mmap 三组实测、视觉阶梯与 OOM 证据、
  纯文本变体、DSpark 需要 sidecar 的证据链、6 条工程经验。
- **SKILL.md 新增 §3I**（Qwen3.6-35B-A3B UD-Q8_K_XL 专项）：定稿参数表 + 显存方程 + 视觉 token 公式
  + 纯文本变体做法 + DSpark 判定依据；触发词新增「图片尺寸 / 视觉 OOM」「内置 MTP 调参」
  「纯文本变体」「空闲卸载」。

### Changed
- **§六 内置 MTP head 表新增两行**：`--spec-draft-n-ubatch`（**免费显存**：默认 15,532 → 64 时 14,976，
  decode/接受率不变；32 只再省 18）与「n-max 不是越大越好」（MoE 带宽受限：1→53.1 / **2→57.4** / 3→56.1 / 4→55.4）。
- 跨模型族迁移检查清单：ctx 上限那行从「32K」改为「**262K 可行**（实测 14,974 MiB）」，
  新增 `--spec-draft-n-ubatch` 与「有 mmproj 时必须设 image-max-tokens」两行。
- §九 验证清单新增两条：视觉图片上限（发 2048² 不崩）、投机解码的草稿批。
- Troubleshooting 新增 8 行：发图 OOM（`cuMemSetAccess`）、视觉图缓存 250 MiB 不释放、
  draft-n-ubatch 到地板、MTP 开不快（n-max 取 2）、DSpark 缺 sidecar、sleep-idle 首请求慢、
  mmap 掉 73% prefill。
- `references/INDEX.md` / `README.md`：增新文档与新脚本行，README 版本号对齐 v3.12。

### Fixed
- 纠正「ctx 上限 32K」这一过时结论：同族 41 层（内含 MTP 头）的 Q8_K_XL 在 16GB 上可以跑满 262K，
  代价是 `n-cpu-moe 34`；**但 `≤27` 与该组合数学上互斥**（需要 11.9 GiB 专家显存）。

### Notes — 结论摘要
- **`--spec-draft-n-ubatch` 是 16GB 卡上唯一「免费」的显存来源**（-556 MiB 不掉速）。
- **MoE 上 `spec-draft-n-max` 取 2**；每多验一个草稿 token 就多一次 CPU 专家前向。
- **视觉不是「能读多大图」而是「(边长/32)² 个 token」**；不设上限时 12MP 手机照片必崩。
- **内存先于显存耗尽**：常驻 29.5 GiB 工作集 / 45.8 GiB 提交（47.4 GiB 机器）；sleep-idle 卸载后 0.86 GiB、唤醒 ≈24 s；
  mmap 能压到 11.9 GiB 但 prefill −73%。

## [v3.11.0] - 2026-11-15

### Added — 版本升级与 MoE 专家缓存专项
- **新增 `scripts/moe_bench.ps1`**（PowerShell 5.1/7 兼容、纯 ASCII、四道资源闸）：`short` / `long` /
  `capabilities` 三模式；`long` 一次跑满「≈12K prefill → 前缀缓存复用 → 答案校验 → 图片」；
  输出 decode/prefill t/s、`draft acceptance`、显存/内存/提交低谷；`-Fit` 时自动提到 `-lv 5`
  并把 fit 判决行写进结果（判决行是 TRACE 级，默认看不到）；拒绝覆盖同名结果，只停自己起的 PID。
- **新增 `scripts/router_args_probe.ps1`**：向运行中的 Router 索要 `/models` 的**渲染后子进程参数**，
  自动脱敏 api key，只读不 reload —— 回答"ini 里的 `parallel = 3` 到底生效没有"。
- **新增 `references/sessions/20261115-v1-upgrade-moe-cache-report.md`**：b12274 → v1.0.0/b12359 完整对照
  （短请求 +6.5%；12.9K prefill 1679.8 → 1685.7 t/s 持平；长上下文 decode 68–77 t/s；
  前缀缓存命中 12,859/12,863；专家缓存四档全负；262K 余量只剩 204 MiB 的 fit 证据；
  34 vs 36 层交错受控实验；Router 模式端到端升级验证）。
- **新增 `references/guides/version-upgrade-and-vram-budget.md`**：适用判定 → 余量体检
  （`X−2129` 三档判定）→ 升级五步 → 缓存三前提 → 交错 A/B 协议 → 验收 3 条与回滚条件 → 陷阱清单。

### Changed
- **§5.1 重写**：`--fit` 与 `--n-cpu-moe` **不再表述为"互斥"**。实测 fit 会运行（1.01 s）并输出
  `will leave 2935 >= 2129 MiB, no changes needed`；早期 A/B"显存一字不差"的真实原因是
  `no changes needed`，不是没运行。**操作建议保持**（MoE 条目只写 `--n-cpu-moe N`），
  理由改为"不能证明它在不足时会救你"；并给出判决行判读法。
- §5.5 表格补 Qwen3.6-35B-A3B @262144 的 34/36 层两行 + 说明为何与"越卸载越慢"不矛盾
  （短 prompt、接受率 0.486→0.532、长上下文 prefill 反而慢 2%–5.3%）。
- §5.6 增补 **Router CLI 覆盖 preset** 的源码事实（`preset.merge(base_preset)`）⇒ `parallel` 是死参数。
- 新增 **§5.7 `--moe-cache-mib`**：三条前提 + 实测表（本类配置保持 `0`）。
- §八 增 b12274 / b12359(v1.0.0) 两行 + **升级验收 3 条与回滚条件**；§九 增"显存富余""前缀缓存"
  两条 checklist；Troubleshooting 增 4 行（缓存变慢 / 思考变长空答案 / parallel 不生效 / 升级没变快）。
- `references/INDEX.md`：§2/§3 增新文档行、§5A 增两个脚本、§6 修正 `--fit` 那一行。
- 触发词新增「版本升级 / 驱动提速」。

### Fixed
- **推翻 §5.1 与 INDEX §6 的"fit 从不生效"结论**；按维护规范在
  `references/sessions/20260913-session-experience.md` 的 FND-066 处加**推翻注记**（保留原始 A/B 数据）。
- README 与 SKILL 头部版本号对齐 v3.11.0。

### Notes — 结论摘要
- **2.2× 的前提是显存能空出 ≥10% 专家总量**；16GB 卡实测只剩 204 MiB ⇒ 不可能，也不必加参数。
- **decode 由 MTP 接受率决定，不由上下文长度决定**（短 prompt 56 t/s vs 长上下文 68–77 t/s）。
- **prefill 与版本几乎无关**，升级不会改善首字延迟。
- **Agent 多轮的便宜来自前缀缓存**，不是来自专家缓存。

## [v3.10.0] - 2026-11-04

### Added — 视觉 OCR 与整本 PDF 专项
- **新增 `scripts/ocr_pdf.py`**（脱敏、仅依赖 pymupdf）：pymupdf 渲染 → 逐页 POST
  `/v1/chat/completions` → `NNNN.txt` + 合并 md。内置断点续跑、`413/400` 自适应降批、
  自动识别 OCR 模型、自动探测 `n_ctx`（**Router 模式 `/props` 的 n_ctx 恒为 0**，改读
  `/v1/models` 的 `meta.n_ctx` / `status.args --ctx-size`）、90 MiB 请求体切分。
  实测 **≈1.4 s/页**（0.9B OCR 模型，217 tok/s）。
- **新增 `references/sessions/20261104-glmocr-pdf-100mib-webui-report.md`**：完整的实测证据链
  ——WebUI 前端 PDF 实现反查（`_Ve(file, scale=1.5)` 逐页 canvas → 全部塞一条请求）、
  **100 MiB 请求体硬上限**（99 MiB→200 / 100 MiB→413 空 body 0.1 s，router 与子实例同，无 CLI 开关）、
  **每页 ≈1.3K prompt tokens**（16K ctx 只够 12 页；14 页→400）、561 页扫描书≈215 MiB/730K tokens、
  错误文案映射（只有 `fetch` TypeError 才显示 "Unable to connect to server"）、复现命令。

### Changed — SKILL.md
- 版本行 → v3.10.0（llama.cpp 版本带上探到 b11960）。
- §一 触发词新增「视觉 OCR / 整本 PDF」一行（指向新报告）。
- §三 新增 **3H：视觉 OCR（GLM-OCR 系）与整本 PDF**——两塔墙数字、报错文案误导、
  三种正确做法（逐页脚本 / 抬 ctx / MCP 工具化）、GLM-OCR 模型侧参数（glm4 0.9B / ctx_train 131072 /
  glm4v projector / KV ≈21.8 KiB per token）。
- 「故障快速排查 30 秒版」新增第 ⑦ 步：WebUI 报无法连接时**先 `/health`** 区分生死。
- §七 Troubleshooting 新增 4 行：WebUI 整本 PDF 失败 / 413 空 body / `exceed_context_size_error` /
  改了 Router ini 不生效。

### Notes — 结论摘要
- **WebUI 的 PDF 支持是「一次性全页」，不是「分页阅读」**，只适合几页的短文档。
- **超大请求体的失败形态是网络错误而非 413 弹窗**（服务端按 Content-Length 提前拒绝后断连）。
- **多模态输入要按「每页 token」算预算**，不能按「图片张数」；分辨率差 2–3 倍，token 数也差 2–3 倍。
- **模型能做 OCR ≠ 能当对话模型**：OCR 模型应注册为**工具**，不要注册成 agent 主模型。

## [v3.9.0] - 2026-10-24

### Added — 并发（n_parallel）与统一 KV 池专题
- **新增 `scripts/np_probe.py`**（脱敏、无外部依赖）：每档独立加载一次服务，按 `c = 1..np`
  发互不相干的并发请求，记录每流/聚合吞吐、`n_ctx_slot`、`kv_unified`、显存余量、
  CUDA error / GGML_ASSERT 计数，以及**请求前后质量问答对是否完全一致**。
- **内置两道显存安全闸**（源自一次真实绿屏，BugCheck `0x00020001`）：
  `--prior-headroom`（np>1 时若 np=1 实测余量 < `--min-headroom` 则**拒绝启动**）、
  `--min-headroom`（加载后余量不足则**在发请求前**中止）。
- **新增 `references/sessions/20261024-concurrency-np-kv-unified-report.md`**：
  np 阶梯实测（MoE np=1/2/3/4 单流 57.3/56.7/57.3/58.2 t/s）、
  `--kv-unified` 语义（`-c` 为池子总量，`n_ctx_slot` 恒等于 `-c`）、
  第二 slot 显存代价实测（+152 ~ +318 MiB）、
  **np×MTP 耦合导致绿屏的完整证据链**、
  客户端 `contextWindow` 必须等于服务端 `-c` 的通用教训。

### Changed — SKILL.md
- 版本行 → v3.9.0；§一 触发词新增「并发 / n_parallel / -np / kv-unified / slot」一行，
  指向 `references/sessions/20261024-concurrency-np-kv-unified-report.md`。

### Notes — 结论摘要
- **并发不降单流速度**（MoE 侧 np=1/2/3/4 单流差异全在噪声内）；代价只在满载时每流分摊。
- **np>1 与 MTP 是耦合参数**：显存余量 < 1 GiB 时二者必须二选一；小模型余量充足则可共存。
- **耦合参数应做成原子条目**（配置变体），而不是拆散进参数面板让人手工拼。
- **测速连测 3 次取后两次**：GPU 空闲时 SM 仅 ~195 MHz，首请求只有稳态的 1/3–1/2。

## [v3.8.0] - 2026-10-14

> 本节记录 v3.8.0 发布批次的内容（工作树已就绪，**尚未打标签** —— 打标签与 Release 在发布步骤统一执行）。

### Added — Q6 批次入库：Qwen3.8-27B GSQ-RCO 调优资产（2026-10-12 实测）
- **新增 `scripts/q6-tuning/` 探针集（6 脚本 + README）**：
  `_q6_metadata.py`（Phase 0 GGUF 元数据基线）、`_q6_probe.py`（Phase 2 单配置端到端测量）、
  `_q6_multiturn.py`（长 agent 3 轮前缀缓存）、`_q6_apply.py`（Phase 3 测量值回写，写前备份）、
  `_refactor2_body_probe.py`（cmd.exe 实收 argv vs 文件书写）、`_refactor2_regression.py`（回归断言 A–E）
- **六脚本全面可移植化**：统一解析链 `LLAMA_DIR`（缺省=脚本上一级）→ `LAUNCHER_DIR` →
  `CHAT_DIR`（无值回退注册表 `chat_dir`，再回退 `<models-dir>` 占位符并给出提示）；key 走 `LLAMA_API_KEY`；
  不再假设脚本位于 `<llama-cpp-dir>\plan\`
- **新增 `references/guides/qwen38-gsqrco-27b-tuning.md`**：16GB 实机调优档案（KV 阶梯 / batch 对比 /
  显存方程 / **CPU 参与断崖 -48%** / 双档定档 / 复现探针）
- **新增 `references/guides/first-time-setup.md`**：从零首次部署链路（预编译包获取与资产选择 /
  模型获取 HF·ModelScope / 环境自检 / 首次冒烟 / 六类陷阱 / 验证协议）
- **新增 `references/sessions/20261012-qwen38-gsqrco-27b-tuning-report.md`** + 原始数据：
  `_q6_results.json`（18 条实测记录）、`_q6_metadata.json`（入库时脱敏的快照）
- **SKILL.md §四 Step 3 新增 3G**（GSQ-RCO 专项入口：定档参数、双档对照、风险提示）+ §一 触发词行
  （"GSQ-RCO" / "非均匀量化" / "IQ3_S" / "全层 GPU" / "CPU 卸载断崖"）

### Changed — 启动器生成器参数化契约恢复与增强（`scripts/launcher_gen/`）
- `update_launchers.py` 恢复并增强四级解析链：`--chat` > `CHAT_DIR` > 注册表 `chat_dir` > 明确报错（退出 2）；
  补实现 `LAUNCHER_DIR` env；冷启动守卫（指向 README 的友好报错）；`DEFAULT_CHAT` 保留为解析后的兼容别名；
  `--paths` 对未解析值容错显示
- 新增 `no_mmproj` 支持（条目标记后其启动体不引用 mmproj）
- `scripts/launcher_gen/README.md §1` 与 `SKILL.md §6A` 同步记录解析链

### Security — 凭据清理（提交前暂存集扫描）
- `scripts/q6-tuning/` 三个脚本内的真实 key → `LLAMA_API_KEY` 环境变量（默认 `sk-local-001`）
- `20261012` 报告 2 处 key → 中性表述；`_refactor2_regression.py` 的 FND-021 检查改为
  **从注册表动态取共享 key**（不再硬编码任何值）

### Fixed — 脚本
- `_refactor2_body_probe.py`：修正过期用法说明（文中 `<script> <LABEL>` 位置参数实际不存在）；
  实测 12 个启动块全部存活（技能仓 + `LLAMA_DIR` / plan 默认布局双向验证）
- `_refactor2_regression.py`：`--self-test` 10/10；`--strict` 全绿（3 启动器 / 14 条目）
- `detect.py` / `detect.ps1`：sm_89 提示的资产名补 `win`（`llama-bXXXX-bin-win-cuda-13.3-x64.zip`，两版一致）；
  节号标签统一为 `[N/7]`（前六节原为 `/6`，与第七节 `/7` 基准不一致）

### Docs — 索引、边界与路径对账
- `references/INDEX.md`：§1 目录树 + §2（`20261012` 行 + 原始数据注）+ §5A（q6-tuning 7 行）+
  §5B.5（迁移注记：plan 副本 = 血缘现场）全面对账；**§5B 新增「读者须知」（地图≠收录）**；
  **§7 新增「不存在推送时脱敏」明文**（脱敏只能发生在写入时；数据产物以"入库时脱敏快照"形式收录）
- `references/guides/qwen38-gsqrco-27b-tuning.md`：8 处 `plan/` 引用更新为现行路径；实测组数 15 → 18
- `references/INDEX.md` §2 命名约定放宽：专题报告体 `YYYYMMDD-<主题>-report.md` 亦属会话经验类
- `README.md` 刷新：版本行 v3.8、18 个 profile（3 个 `moe` 块）、安装路径更正为 `~\.agents\skills\…`（用户级），补齐 launcher_gen / mtp_graft / q6-tuning / 新 guide 与报告条目
- `SKILL.md` §四 新增 **Step 0：环境准备** 首次部署入口（§2.2 同步指路）；`detect.ps1` / `detect.py` 的缺件提示指向 `references/guides/first-time-setup.md`

## [v3.7.0] - 2026-09-18

> 本版本的维护过程材料已在维护者本地隔离，不属于技能载荷，也不在公开仓库中。
> 本节只记录**已经落到 `main`** 的内容。**尚未打标签** —— v3.7.0 将在 Phase F 统一发布。

### Added — `scripts/mtp_graft.py`：通用 MTP head 嫁接套件
首个**不依赖任何项目外目录**的嫁接工具。此前手册引用的 `<llama-cpp-dir>\plan\_mtp_graft.py`
`import update_launchers`，脱离 `<llama-cpp-dir>\launcher\` 即 `ModuleNotFoundError`，
而手册却写着「纯标准库，可独立运行」—— **该说法已删除并纠正**。

- **内联**两个原本外部的符号：`GGML_TYPE_BYTES`（34 项，逐条对上游 enum 核过）与
  `read_gguf_tensors` 的尺寸交叉校验（`size_ok = delta < 1%`）
- **头识别改为 block index 区间** `[block_count - nextn, block_count)`。
  按名字过滤会漏掉 `bailingmoe3`（它的头张量用普通后缀 `blk.%d.layer_out_norm`）
- **支持多块头**（`mimo2`=3、`step35`），并在断言单块的架构上**拒绝**写多块
- **新 `--audit`**：列出目标模型全部 per-layer 数组 KV（`compress_ratios` / `shared_kv_layers` /
  `recurrent_layers` / `deepstack_layers` / `layer_types`，外加「长度恰好等于 `block_count`」兜底）。
  加块会与这些数组失配，此前**完全无人审计**
- **12 条闸门**（8 结构 + 4 架构建议）：`granite-switch`（复用 `n_layer_nextn` 作 router）与
  `gemma4-assistant`（头在 `blk.N.*` 之外）直接拒绝；头会被加载但永不执行的架构只警告
- `--preset qwen36-35b-a3b` 一键复现本次嫁接；`--go` **拒绝覆盖已存在的输出**
- **新增 `scripts/tests/test_mtp_graft.py`**：17 例（1 正向 + 16 负向），合成夹具亚秒跑完，不需真模型

### Changed — 公开边界收紧：开发过程材料不再进公开仓库
本技能是一个**可独立分发的技能**，不是本项目开发过程的记录。以下内容**留在维护者本地**，
既不进公开仓库、也不进 `.agents` 安装副本：

- `docs/` —— 执行计划、各阶段门禁报告、合并前分析
- `scripts/mtp-graft-package/` —— 一次性考古材料（复盘、原始脚本副本、A/B 实测数据）
- `docs/video/` —— 说明动画三件套，已移至项目目录**之外**独立存放
- 一次性维护脚本与内部 provenance 记录
- 原始会话转录（自始至终 gitignore）

判定标准只有一句：**换一个用户、换一台机器，它还有用吗？**
技能用户需要的是「怎么部署、怎么排障、怎么嫁接」，而不是「我们当时怎么搬的家」。

> 同时重写了历史（`filter-branch` + force push），旧提交中的副本已不可达。
> 仓库体积也因此从 63 个受跟踪文件降至现下的载荷集。

### Verified — 迁移等价性（逐字节）
用新工具对 2026-09-13 那次嫁接的**同一对模型**重跑，产物与原工具 **SHA-256 完全相同**：
`5AF97A49D3CC86866CC9C101C72A584803A6FE3E7DD8C5196DEEE15F7072D272`（22.31 GiB）。
即改写是**保真等价**，不是「看起来能用」。

### Fixed — 手册与索引
- `guides/mtp-head-grafting.md` §7 **重写**：指向 `scripts/mtp_graft.py`，列全 12 条闸门、
  block 区间识别、per-layer KV 陷阱，并**保留并纠正**原「可独立运行」的错误说法
- `INDEX.md` 新增 **§5.6 项目内工具**（唯一不指向 `<llama-cpp-dir>` 的路径组）；
  §5.5 移除 `plan/_mtp_graft.py`；**§6 登记其为已废弃**

## [v3.6.0] - 2026-09-13

### Changed — `references/` 目录重整（本次主要变更）
- **重组为三类子目录**（用 `git mv` 迁移，**历史完整保留**，全部以 `R` 状态记录）：
  - `references/sessions/` —— 6 份按日期的会话经验（**历史快照，正文不回改**）
  - `references/guides/` —— 2 份面向操作的专题手册（`mtp-head-grafting.md`、`20260913-moe-offload-community-research.md`）
  - `references/assets/` —— 7 个可复用资源（5 个启动器模板 + 2 个配置模板）
- **新增 `references/INDEX.md`**（快速索引）：三类文档的区别与"什么时候读"、**§5 权威代码路径表**（逐条实测校验）、
  §6 已废弃/已归档路径、§7 维护规范（新文档怎么写、路径改动必须同步哪两张表、双副本怎么同步）
- `SKILL.md` 头部新增 references 索引导航

### Fixed — 代码文件索引路径
- `guides/mtp-head-grafting.md`：`plan/_mtp_graft.py` → 明确为 `<llama-cpp-dir>\plan\_mtp_graft.py`，
  并声明本目录不含副本
- `guides/20260913-moe-offload-community-research.md`：`update_launchers.py` → `launcher/update_launchers.py`
- 6 份会话文档统一加**索引横幅**，指向 `INDEX.md` §5，避免读者照抄历史路径
- `sessions/20260913`：改为指向已移动手册的**相对链接**
- `SKILL.md` 11 条 + `README.md` 16 条链接全部更新（含显示文本）；**两副本链接完整性实测 `broken_links=0`**

### Fixed — 技能副本陈旧（`.agents` 与发布副本）
- `references/assets/model-profiles.json` 从仓库同步：**16 → 18 个 profile**，补入 **3 个结构化 `moe` 块**
  （`gemma4-26b-a4b-qat` / `gemma4-26b-a4b` / `qwen36-35b-a3b`）；保留既有 `_disclaimer`；
  无 BOM、CRLF 一致、无敏感路径
- 顺带修正 `.agents` 副本中 `gemma4-menu-scripts.bat` / `qwen-scripts.bat` 的陈旧版本

### Notes
- **内容零丢失已证明**：用排序多重集比对迁移前后各文档，5 份完全一致，
  另 3 份的差异**仅是本次有意修正的 3 条路径行**
- 双副本仍只有 3 份历史文档存在**有意的脱敏差异**（`20260803` / `20260805` / `20260829`），
  未同步新增差异

## [v3.5.1] - 2026-09-13

### Fixed
- `references/mtp-head-grafting.md` §7 改为与 `_mtp_graft.py` 实际行为一致：兼容性是**闸门**
  （不满足即拒绝写入，退出码 1，不落盘），并列出全部拒绝条件；删除已不存在的「锚点层」检查说明
- 补充：**量化类型差异不是拒绝条件** —— 同一基座的两种量化配方（`UD-Q4_K_XL` vs `Q4_K_P`）
  有 381/733 个张量类型不同但 shape 全一致，第一版把它当硬条件会**误拒已知可用的真实组合**

## [v3.5] - 2026-09-13

### Added
- **SKILL.md 新增第五章「MoE 显存预算与卸载」**（此前技能内 `n-cpu-moe` 出现 **0 次**）：
  - §5.1 **`--fit` 与 `--n-cpu-moe` 互斥**（`--n-cpu-moe` 编译成 `-ot` 覆盖 ⇒ `common_fit_params()` 放弃 fit）⇒ MoE 条目上的 `--fit on` **从未生效**，且 **MoE 模型没有自动降级兜底**
  - §5.2 显存预算方程（张量表直读 `W_non`/`E_layer`；专家字节**按层非均匀**，必须用真实累积曲线而非层数×均值）
  - §5.3 **`-b`/`-ub` 必须成对提升**（`n_ubatch` 静默 clamp）；实测 prefill **955 → 1,867 t/s（+95%）**，解码不变
  - §5.4 `--load-mode none` 是**性能修复**而非废弃改名（mmap + `n-cpu-moe` 掉 60% prefill）
  - §5.5 `n-cpu-moe` 阶梯实测参考 + 「结论必须标注测量 ctx」
  - §5.6 **FND-064**：`.bat` 与 `ini` 两套生成路径必须同步
- **新增 `references/mtp-head-grafting.md`（内建 MTP head 嫁接手册）**：完整可照做的 GGUF 张量级手术流程 —— 适用判定、布局与 4 处必改、**四个陷阱**（KV 取 target / 对齐填充 / `nextn_predict_layers` / 写后自检）、7 步验证协议、**显存代价 = 权重字节 × 3**、新目录落地注意事项；参考实现 `plan/_mtp_graft.py`
  - 实测：解码 **64.28 → 86.51 t/s（+34.6%）**，acceptance **0.736**
- **新增 `references/20260913-session-experience.md`**：FND-066 互斥机制、`-ub` clamp 陷阱、`--load-mode` 性能洞、GGUF 张量表解析技巧（按长度 seek 跳 KV / 两种专家命名形态 / 大小校验查不出分类错误）、回归方法论（负向对照 `--self-test`、**变异测试**、`__pycache__` 假失败陷阱、**两个真实点不约束规则 → 补阈值边界用例**）、告警自身会误报、**大体积操作前必须讲清依赖关系**、GitNexus 未索引时的等价影响分析、提交卫生（重组与行为改动分离 / `R100`）
- SKILL.md §一 新增触发词行：内置 MTP head / 嫁接、MoE 卸载、prefill 提速、参数一致性
- SKILL.md §六 新增「内置 MTP head（`nextn_predict_layers`）」小节 + 嫁接手册指引
- SKILL.md 参数速查表新增 `--load-mode` 与 `--batch-size` + `--ubatch-size` 成对行

### Fixed
- SKILL.md 参数速查表 `--no-mmap` 废弃行 → `--load-mode none`，并标注 60% prefill 性能洞
- SKILL.md §七 Troubleshooting 新增 7 行：`--fit` 无效、`-ub` 无效、override 不同步、两路径不一致、MTP 不加速、嫁接结果错、`__pycache__` 假失败

### Notes
- 新增内容中的路径**统一使用占位符**（`<models-dir>` / `<llama-cpp-dir>`），使发布副本与 `.agents` 部署副本**内容一致**，消除历史遗留的脱敏差异维护成本

## [v3.4] - 2026-08-29

### Added
- SKILL.md 新增「故障快速排查（30 秒版）」：端口监听 / WSL 宿主机 IP / apiKey / maxInputTokens / reasoningEffort / silent-fail 六步清单
- SKILL.md 新增「技能版本维护 SOP」（十）：版本行 → CHANGELOG → 同步 .agents → one-line reason → 副本验证
- `scripts/detect.py` / `detect.ps1` 新增 [7/7] 服务连接诊断：端口监听探测 + `/health`（PS）+ WSL 环境提示（宿主机 IP 而非 localhost）
- `update_launchers.py` `make_auto` qwen3.8 生成后新增 REQUIRED_ARGS 断言（缺 `--reasoning-budget 8192`/`--reasoning-format deepseek`/`--chat-template-kwargs`/`--reasoning-preserve`/`--min-p 0.0` 即拒绝写入）——把静默失败变显式失败

## [v3.3] - 2026-08-29

### Added
- 新增 Qwen3.8-27B 专项（Step 3F）：qwen35 架构特性（65 层/内置 MTP/SWA interval=4）、官方采样表、16GB 部署速度矩阵、**128K 手工 ngl 提速方法论**（IQ3_S 128K：fit 16.0 → ngl58+batch512 18.8，+17.5%）、长会话稳定参数（`--reasoning-budget` + `--reasoning-format deepseek`）
- 新增 `references/20260829-session-experience.md`：Qwen3.8 全流程实测、长会话验证 SOP（多轮/跑满/埋针）、更新器工程缺陷 3 连修复、Router fit 多模型限制、WSL/VS Code `ECONNREFUSED` 排查 SOP、参数名与转义坑速查
- Step 4 扩充 VS Code customendpoint 接入要点（maxInputTokens ≤ `-c`、settings 键名、reasoningEffort 取值、apiKey 匹配）与 WSL 宿主机 IP 获取

### Fixed
- 更新器工程缺陷：`make_auto` 生成 group 缺 `"t"` 键致第二次同步 `KeyError: 't'`；多行参数串 CRLF 混合致孤立 LF；字符串 replace 注入参数因行序假设错误静默失败
- 参数名勘误：`--repeat-penalty`（非 `--repetition-penalty`）、`--load-mode mmap`（`--no-mmap` 废弃）、`--cache-reuse` 当前 context 不支持、`--defrag-thold` 废弃
- Troubleshooting 新增 6 行：参数名/转义/思考型 max_tokens/VS Code 连接/废弃参数

## [v3.2] - 2026-08-16

### Added
- 新增实战经验沉淀 `references/20260816-session-experience.md`：26B-A4B `--fit` 自动显存分层（实测 10.6→72-93 t/s，约 7 倍）、ctx-shift 与 mmproj 互斥、128K 官方甜点、CPU 工具调用新模型、GBK 乱码 skeleton+LCS 恢复 SOP、MTP 官方 Q8_0 判定法
- 新增参数知识库 `references/model-profiles.json`（17 个模型 profile，含采样/ctx/KV/MTP 规则与 verified 分级）
- 新增 Router Mode 参考脚本 `references/router-mode-preset.bat`（`--models-preset` 版）与 `references/router-mode-simple.bat`（`--models-dir` 版）
- CPU 工具调用脚本扩至 8 菜单项：新增 Qwen3.5-4B-UD、QwenPaw-Flash-9B-heretic-MTP、QwenPaw-Flash-9B、LFM2.5-8B-A1B（含 REASONING 控制块）

### Changed
- SKILL.md 升级至 v3.2：26B-A4B 章节优先 `--fit on --fit-ctx`（手工 `-ngld` 仅后备）、ctx 推荐 32K→128K 官方甜点、Troubleshooting 新增 BAT `for`+`goto` 死循环与 GBK 恢复 SOP
- 许可证由 MIT 切换为 **Apache License 2.0**
- 内容保持脱敏（无个人机器路径 / API Key）

## [v3.1] - 2026-08-05

### Fixed
- 参考脚本转纯 ASCII + 删除 `chcp`（修复中文 Windows cmd 下命令错乱，如 `llama-server.exe` 被截断为 `erver.exe`）
- gemma4 菜单脚本缺失 `goto :menu` 导致启动即报 Empty model path
- `nvidia-smi --format=csv,...` 在 bat 中逗号被 cmd 当参数分隔符（改 `--format="csv,..."`）

### Changed
- 参考脚本参数化：顶部配置区（LLAMA_DIR/CHAT/PORT/API_KEY），端口默认 8080/8083/8086

## [v3.0] - 2026-08-05

### Added
- 新增纯 CPU 工具调用脚本 `references/start-CPU-Toolcall-Launcher.bat`（`-ngl 0`、128K 上下文、4 模型菜单）
- 新增跨平台诊断脚本 `scripts/detect.py`（Python 3.7+，与 `detect.ps1` 功能一致）
- 新增实战经验沉淀文档 `references/20260803-session-experience.md`、`references/20260805-session-experience.md`
- 推理控制参数（`--reasoning` / `--reasoning-budget` / `--reasoning-format`）防止思考/工具调用死循环

### Changed
- SKILL.md 升级至 v3.0：Qwen3.6-27B 深度优化（64K + 高 ngl 提速）、Tool Calling 内置机制、BAT 编码修复经验
- 参考 BAT 脚本统一为 UTF-8 + 全英文（修复中文 Windows 下乱码闪退）
- 内容完成脱敏：个人机器路径、个人化 API Key、会话 ID 替换为通用示例/占位

### Fixed
- BAT 脚本中文乱码闪退问题（GBK/UTF-8 编码，`chcp 65001` 与 BOM 均无效的根因）
- Qwen3.6-27B 128K 配置必 OOM（改 64K + 更高 ngl 反而更快）

## [v2.0] - 2026-07-27

### Added
- 初始版本：Router Mode 多模型路由、Gemma 4 / Qwen / Phi-4 部署、QAT–MTP 推理优化、显存调优、CPU 内存受限场景、WSL2 对接、环境诊断脚本 `scripts/detect.ps1`
