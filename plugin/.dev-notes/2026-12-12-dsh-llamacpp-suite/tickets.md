# 任务票 — dsh-llamacpp suite v1

- **配套规格**：[spec.md](./spec.md)
- **状态**：v1 完成（T01–T20 完成并验收，证据见下表与 `files/` 验收归档）。**2026-12-17 增补**：服务端文案完整双语（`lib/msg.js` + `lib/server-en.json`，455 条）+ README/DEVELOPING 功能全景与已知边界刷新（分支 `fix/i18n-complete-and-readme`）。**三包 0.1.1（2026-12-17）已发布到 npm**，包含服务端双语与文档刷新（0.1.0 为 12-16 初始发布）。
- **用法**：每票可独立验证；实现时一票一提交，不做跨票顺手改动。`blocks` 未清空前不开工。

## 进度

| 票 | 状态 | 证据 |
|---|---|---|
| T01 | 完成 | workspace 三包（llamacpp / local-llm-shim / suite）+ 私有根清单 + pnpm-workspace + CI 文件骨架 + `.gitignore`；`node tools/check-workspace.mjs` 校验 3 包不变量（名称/版本/files/license/无 install 脚本/suite 依赖 `workspace:*`） |
| T02 | 完成 | 19 条旧路由处理器 + 扩展至 36 条路由（19 legacy + 5 jobs + 2 metrics + 9 setup + i18n），单一 registry 供两种适配器；参数链路真实启动器打通：预览、预检、确认写入、重建、失败回滚、并发拒写（14 条真实子进程用例）；`/jobs` 多方法与 `:id` 模板在两种适配器都有测试 |
| T03 | 完成 | 本地鉴权、静态资源、路由及独立模式显式写入开关有隔离测试；清洁室冒烟覆盖 401/403/404、面板外壳、`setup/state`、`jobs` 全链路；最终 VM 浏览器全流程用独立模式完成（T19 录屏 + 25 截图） |
| T04 | 完成 | 适配器按 (kind, path) 合并挂载：同路径多方法合并为一个 exact handler、`:param` 路由挂 prefix；真实 DSH 0.2.1-alpha.1 安装 + web profile 验证面板「本地模型」与技能目录（T17，隔离 DSH_HOME）；VM 内 DSH 0.3.0-rc.3 复验通过（见 T17 备注，`files/vm-dsh/`） |
| T05 | 完成 | 作业队列接入 core：4 种 kind（`download-llamacpp`/`build-llamacpp`/`install-payload`/`apply-update`）、持久化、重启恢复、同 kind 串行、取消经 AbortSignal（构建/下载杀进程树）、失败保留 hint/detail；单测 `jobs.test.js` + `handlers.test.js`，cleanroom 跑通 install-payload/apply-update，VM 内真实跑通 download-llamacpp / install-payload / apply-update（`wizard-e2e-vm.json`） |
| T06 | 完成 | 两种入口共享面板源码；新增「向导」视图（setup/state 驱动、作业轮询、载荷预检/强制、模型预检、Router 启动、推理测试、profile 追加）；真实浏览器连续录屏 1:51.8（1600x900）+ 25 张截图 + 9 视图/中英切换（T19 最终 VM，`files/final-vm/`） |
| T07 | 完成（2026-12-17 补齐服务端文案） | `tools/extract-i18n.mjs` 一次性提取：`client.js` 891 处字符串字面量 → 675 条去重 key（含新增 4 条语言设置 = 677 键，现 679）；`clients/panel/locales/{zh,en}.json` 键集一致、英文无 CJK；`GET /setup/i18n/:lang` 提供词典；设置页可切跟随系统/中文/English；`i18n.test.js` 断言零裸 CJK 且故意插入裸文案会失败。**2026-12-17**：新增 `lib/msg.js`（`L()`/`runWithLang`/`localizeDeep`）与 `lib/server-en.json`（455 条，含 16 条启动器参数标签）；20 个 `lib/`+`core/` 模块 CJK 字面量全部走 `L()`；`core/routes/dispatch.js` 按 `x-llamacpp-lang`/`?lang=` 建立语言作用域，作业按提交语言运行，状态缓存按语言分桶；客户端 API 携带语言头、切换语言刷新数据并重挂载视图；`lib/server-i18n.test.js` 6 项门禁（源码扫描、词典完整性、L/占位符/localizeDeep、能力表按语言、作业语言捕获、HTTP 边界）；主包 306 测试通过；宿主匿名只读实测 9 视图英文模式除启动器自有数据外 0 条 CJK |
| T08 | 本地通过 | `lib/metrics/prometheus.js`（`llamacpp:`/`llama_server_` 前缀、label、per-position accepted）、`collect.js`（`/props`、`/v1/models` status/args、`/metrics`、timings、`paramsHash` 规范化哈希、`nvidia-smi` 显存 + Windows commit 探测）；上游不可达降级 `unavailable:true` 不抛错；`POST /setup/smoke` 成功自动落一条完整记录；`metrics.handlers.test.js` 覆盖 decode/prefill/vram/commit |
| T09 | 本地通过 | `lib/metrics/store.js` JSONL：每模型 200 条 / ≤20 MB 轮转、最旧裁剪并保留累计 `rollup` 行；`overrides.js` 只读关联 `preset-overrides.json` 的 `tuning.measured`（测试断言文件字节不变）；500 条注入测试通过 |
| T10 | 本地通过 | `lib/metrics/compare.js` + `POST /metrics/compare`：默认 params 视图（同模型不同 `paramsHash`），可切 `model`/`build`；差值/百分比/方向/better/regressed；缺维度列出 `missing` 不编造；负结果与 `negative` 记录打标 |
| T11 | VM 实测通过（无 GPU / CPU 构建） | `detect/release/install-llamacpp` 与 job 接线；2026-12-14 干净 Win11 25H2 VM：环境检测推荐 cpu，UI 点「下载并安装最新版」经 `LLAMACPP_GH_MIRROR=https://gh-proxy.com` 下载 `llama-b13265-bin-win-cpu-x64.zip`(27,233,898 B) → 解压 52 文件 → 校验 `1.1.1-dev (build 13265)`，作业 65 s；断网/盘满/资产缺失/校验失败由单测覆盖；GPU/CUDA 分支未在真机跑 |
| T12 | VM + cleanroom 通过 | `payload.js` 幂等安装/冲突拒绝+force/备份/`.payload.json`/`--help` 契约探测；VM：预检 7 create → 安装 39 ms → `skill v3.17.3 · 载荷 7a0620… · 契约兼容`；cleanroom：dry-run→conflict→force（备份）→compatible；旧载荷 `--router-params` 报 `launcher_contract_old` |
| T13 | VM 追加通过（DSH 加载未验） | `yaml-lite`+`profile`+`/setup/profile-append`：VM 里对 `cordis.patch.yml` 预览→确认追加，原块逐字保留、追加两行、`.backups/cordis.patch.yml.bak-*` 备份；冲突中止/解析失败/回滚有单测；**真实 DSH 加载未验证** |
| T14 | 真机 CUDA 构建通过 | `toolchain`+`build`：vswhere/VS2022/cmake/ninja/nvcc(13.3)/git 检测、vcvars64 同进程调用、进程树取消、作业/日志、`importFrom`；2026-12-14 宿主机（RTX 5060 Ti / sm_120）用 `buildLlamaCpp` 真实跑通：`-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=120`，4m17s 产出 9 文件（含 ggml-cuda.dll 73.8 MB），`llama-server.exe --version` = `1.1.1-dev (build 13220, commit 0528f5a21)`，`--list-devices` 识别 `CUDA0: NVIDIA GeForce RTX 5060 Ti (16283 MiB)`；顺带修复 cmd.exe 参数被转义导致 `vcvars64.bat` 带空格路径失败（`windowsVerbatimArguments`）与 `arch=120` 形式 |
| T15 | VM 实测通过（空机 UI 5/5） | 干净 VM 仅用向导视图完成：环境检测 → 安装 llama.cpp → 载荷预检/安装 → 模型预检/导入 → `apply-update`（先 `--extract` 引导注册表再 `--accept-new`）生成 `models-config.ini` → 启动 Router(8082, /health ok) → 真实推理 `OK` 1.93 s / 73.56 tok/s → `nextStep=ready`；连续录屏 6:54 + 25 张截图 |
| T16 | 完成 | 68 个公开跟踪文件逐字节校验；缺失、漂移、多余文件、源路径 junction 和脚本路径扫描有负向测试；cleanroom 冒烟复核包内载荷与打包白名单；CI 已接线并在远程跑通：push run 49814823170、PR #4 run 49814961866 均 success（head 54cee6c，windows-latest / Node 22 / pnpm 11.9.0） |
| T17 | 真实 DSH 安装 + 技能注册通过（宿主 0.2.1-alpha.1；VM 0.3.0-rc.3 复验） | `tools/pack-release.mjs`：`pnpm pack` 三包（llamacpp 0.1.0 712 KB/156 项、shim 0.1.0、suite 0.1.0，`workspace:*` 已展开为 0.1.0，无 install/prepare 脚本、无 `.dev-notes`/`dist`/`local`/`logs`）；隔离 `DSH_HOME`（0.2.1-alpha.1）`dsh plugin --profile web add file:*.tgz` 安装并把包加入 `dsh.profile.bundles`，`--dump-config` 显示 `llamacpp`/`local-llm-shim` 行；隔离 `USERPROFILE`+cwd 启动 `dsh --profile web`：面板「本地模型」可打开，`/` 技能目录出现 `llama-cpp-windows-deployment`（来自内置 provider，`skill/` 资源基底）；suite 单 tarball 离线安装需子包已发布/本地 override（已验证单包安装路径）。**VM 复验（2026-12-16，干净 Win11 VM，`files/vm-dsh/`）**：VM 内装 `@deepseek-ai/dsh@0.3.0-rc.3`（npm 发布版，Node 24.24.0 + pnpm 11.9.0；发现 0.3.0-rc.3 engines 要求 `^24.22.3 || >=26.13.1`，Node 22 下 `dsh --version` 无输出；`dsh plugin add` 需要 PATH 有 pnpm），`dsh plugin --profile web add file:kan-h-dsh-llamacpp-0.1.0.tgz` 成功，profile `package.json` 的 `dsh.profile.bundles` 含 `@kan-h/dsh-llamacpp`；`--dump-config` 出现 `- id: llamacpp`；`dsh --profile web --no-open --port 18767` 启动后：面板「本地模型」可从侧栏打开并渲染 9 视图、设置页切 English/中文正常、输入 `/llama` 技能目录出现 `llama-cpp-windows-deployment`（隔离 DSH_HOME + 空 USERPROFILE/cwd）；录屏 `dsh-flow.mp4` 35.7 s（1600x900，10fps）+ 11 张截图；测试后 VM 内清理 PASS（回收 1.46 GiB，VM 保留关机）。**npm 发布（2026-12-16）**：`@kan-h/dsh-llamacpp@0.1.0`、`@kan-h/dsh-local-llm-shim@0.1.0`、`@kan-h/dsh-llamacpp-suite@0.1.0` 已发布到 registry.npmjs.org（账号 `kr-one`、组织 `kan-h`）；`npm view` 三包 latest=0.1.0，registry tarball sha256 与本地 manifest 一致（llamacpp `ecefdc26…`），临时目录 `npm install @kan-h/dsh-llamacpp-suite` 装上 3 个包成功。**2026-12-17 发布 0.1.1**：三包版本 0.1.0→0.1.1（随 v3.17.5 完整英文界面与 README 刷新）；`pack-release` 产出 `kan-h-dsh-llamacpp-0.1.1.tgz`（750,755 B / 161 项，sha256 `19f535ac…`）、shim（18,498 B / 6 项，`7f2ba0b4…`）、suite（1,697 B / 4 项，`b12a8360…`），按 llamacpp → shim → suite 顺序 `npm publish`（PUT 202 异步处理，约 3 分钟后 registry 可见）；`npm view` 三包 latest=0.1.1，本地 tarball sha1/sha512 与 registry `dist.shasum`/`dist.integrity` 全部一致；临时目录 `npm install @kan-h/dsh-llamacpp-suite@0.1.1` 装上 3 个包（均 0.1.1），包内 `lib/msg.js`、`lib/server-en.json`（455 条）存在 |
| T18 | 完成 | 双语 `plugin/README(.zh).md`、`DEVELOPING(.zh).md`、`MIGRATION(.zh).md`；`packages/llamacpp/PRIVACY.md` 按实现重写（附中文摘要）、shim `PRIVACY.md` 加中文摘要；`packages/llamacpp/README.md` 版本矩阵 skillVersion→v3.17.4；根 `SKILL.md` 版本区间 b10056–b13265 与 §10 SOP（插件载荷同步/测试打包/双语文档）；根 `README.md` 增加 plugin 入口；`CHANGELOG.md` v3.17.4；随包 `skill/` 三文件逐字节同步，`check-workspace` OK（W010 无本机绝对路径）。**2026-12-17 刷新**：`plugin/README(.zh)` 新增功能亮点 / 界面截图与两张流程图 GIF / 近期更新 / 已知边界，安装收敛为 npm 一条命令优先；`packages/llamacpp/README.md` 重写 Status、双语说明（679 面板键 + 455 服务端条目）与 skillVersion→v3.17.5；`DEVELOPING(.zh)` 增补服务端 i18n 架构与门禁；根 `README.md` 三路径对照 + 功能摘要 + 近期更新 + 预览图；`CHANGELOG.md` v3.17.5；`SKILL.md` v3.17.5；随包 `skill/` 同步、`check-workspace` OK |
| T19 | 完整完成（最终干净 VM + 保留 VM 策略） | 脚本：`tools/acceptance/{wizard-e2e,verify-cleanup}.mjs` + `report-template.md`；宿主 `wizard-e2e` PASS 10.8 s（`files/t19/wizard-e2e-host.json`）。最终干净 Hyper-V VM（`llamacpp-acceptance`，Win11 25H2 build 26200，4 vCPU/6GiB，无 GPU）：干净基线（无 Node/Python/VC 运行库）；VM 内 `wizard-e2e --download-llamacpp` **PASS 184 s** —— 真实下载最新 `llama-b13267-bin-win-cpu-x64.zip`、载荷、模型、apply-update、Router 18082、推理 `OK` 836 ms / 58.9 tok/s、metrics 落盘、停止、`--cleanup-root` 删除根；浏览器 UI 全流程（CDP 驱动 + 1080p 录屏 1:51.8 + 25 截图）：因当时 GitHub/镜像下载被限速（首次 UI 下载卡 46% 7 分钟失败，已如实记录），UI 运行使用官方 b13267 CPU zip 离线「导入已有 llama-server.exe」（52 文件，安装记录 `source=imported`），完成环境检测→导入→载荷预检/安装→模型预检/导入→apply-update→Router 8082→推理 `OK` 1036 ms / decode 60.2 tok/s→profile 追加（原样例逐字保留 + 备份）→9 视图/中英切换/diagnose；期间发现并修复面板视图切换旧错误（client.js 进入视图刷新数据）并复验。清理：卸载 VC++ 运行库/Python、删除 `C:\qa`（含 Node/模型/项目/插件/录屏素材）、`verify-cleanup.mjs` PASS（12 路径不存在，回收 1.33 GiB；最终 1.52 GiB），`python` 的 WindowsApps 0 字节别名已移除；VM 与 19.75 GiB VHDX 保留（关机，无快照），证据 `files/final-vm/` |
| T20 | 完成（宿主 CUDA 真机） | `tools/gpu-smoke.mjs` PASS（`files/t20/gpu-smoke.json`）：t14 CUDA 构建 `D:\llamacpp-t14-root\llama-server.exe` + 只读 gemma-4-E4B-it-qat GGUF，端口 18099；启动 2.7 s，回复 `OK` 83 ms，decode 65.98 tok/s / prefill 367.99 tok/s；显存 154 → 3077 → 154 MiB（增量 2923 MiB 已回落）；自有 PID 5900 消失、端口关闭；私有 8082/8090 `/health` 前后均 200；`collectLiveMetrics` 与 `buildMetricsRecord` 实机通过；工作目录删除。发现并修复：用户级 `LLAMA_API_KEY` 会让 test server 返回 401，脚本对子进程剥离全部 `LLAMA_*` 环境变量 |

最近的完整离线回归（2026-12-17，含服务端 i18n 与文档刷新）：主包 **306/306**、shim **6/6**、suite **1/1** 通过；cleanroom 冒烟（`pnpm smoke`，从 `npm pack` 产物起）**37/37**，覆盖冷启动、`--extract`
引导、ini 生成、独立服务鉴权与参数写入重建、`setup/state`、payload 预检/冲突/强制安装与契约探测、
`apply-update` 作业与作业日志；结束时删除临时树并断言不存在。
这些都不等于真实 DSH 安装、真实模型推理或封闭 VM 验收。
之前的 8 张真机截图和拼接动图涉及私人环境，不是连续录屏，也不能作为从零验收证据公开或计为通过。

本轮已修的冷启动缺陷：注册表无 `launchers` 时的 traceback 改为可操作提示；
`--extract` 不再因缺少某一个模板而整体中止；新模型的 family 找不到启动器时
回落到既有启动器而非 `KeyError`。
T11–T15 收尾（已提交）：向导视图在全新部署（无 `llama-server.exe` 或无载荷）首次打开时自动切入；
独立模式 `--data-dir` 与 `<launcherRoot>/.llamacpp-panel/panel.log`（消除日志页 ENOENT）；
`models-config.ini` 缺失时 `nextStep=apply-update`，向导第三步提供 `--accept-new` 生成按钮；
`apply-update` 作业先 `--extract --chat <chatDir>` 引导注册表再更新；`LLAMACPP_GH_MIRROR` 可选镜像。
第二轮 VM 实测（`files/t11t15/vm-acceptance-t11-t15-20261214.md`）：全新 Win11 25H2 VM 只用向导 UI
从空目录到真实回答 `OK`（1.93 s / 73.56 tok/s），连续录屏 6:54、25 张截图；VM 与产物全部删除并核验。
T20（已提交）：`tools/gpu-smoke.mjs` 隔离 GPU 冒烟在宿主 RTX 5060 Ti 上 PASS（回复 OK、65.98 tok/s、
显存 3077→154 MiB 回落、端口释放、私有 8082/8090 不受影响、指标采集/记录实机通过）。
T19（已提交脚本）：`tools/acceptance/{wizard-e2e,verify-cleanup}.mjs` 与 `report-template.md`；
宿主 `wizard-e2e` 全流程 PASS 并自清理（10.8 s，含 4.8 GB 模型复制与删除）。
最终 VM 验收完成（T19）：干净 VM 自动 `wizard-e2e` 真实下载 b13267 全流程 PASS；UI 录屏 + 25 截图覆盖向导 5 步、profile 追加、9 视图、中英切换与 diagnose；
清理核验 PASS（VM 内测试软件/项目全部删除，VM/VHDX 保留）。VM 实测发现并修复面板视图切换旧数据/旧错误（client.js 进入视图刷新；复验通过）。
**已全部完成**；
宿主机私人部署保持未改动。
T18（已提交）：六份双语工作区文档 + 两份 PRIVACY 更新；根 `SKILL.md`/`README.md`/`CHANGELOG.md` 更新为 v3.17.4（llama.cpp 区间 b10056–b13265，SOP 增加插件载荷同步与发布校验），并同步到 `packages/llamacpp/skill/`；`check-workspace` 通过。
T17（已提交）：`lib/skill-provider.js` 注册内置 `llama-cpp-windows-deployment` skill（`skills` 服务软依赖）；
`tools/pack-release.mjs` 三包打包与白名单校验；隔离 DSH_HOME 真实安装 + DSH web 启动验证面板与技能目录。
T14（已提交）：修复 cmd.exe `/c` 参数转义（否则带空格的 `vcvars64.bat` 路径无法执行）与 `cudaArchitecture('120')`；
宿主机真实 CUDA 构建通过（4m17s，`ggml-cuda.dll`，`--list-devices` 识别 CUDA0 RTX 5060 Ti）。
T08–T10（已提交）：新增 `GET /metrics` 与 `POST /metrics/compare` 两条路由（共 36 条）；
指标库 `lib/metrics/{prometheus,collect,overrides,store,compare}.js` + 33 条测试；
smoke 成功自动落盘记录（timings / nvidia-smi 显存 / commit / paramsHash / tuning.measured 只读关联）；
JSONL 每模型 200 条 & ≤20 MB 轮转保留 rollup；compare 默认 params 视图并可切 model/build。
T07（已提交）：面板文案全部改为 `t('kNNN')`，`zh.json`/`en.json` 各 677 键，
`/setup/i18n/:lang` 提供词典，设置页可切换语言（跟随系统/中文/English），
扫描测试禁止 `client.js` 出现 CJK 字面量；宿主/启动器返回的数据（能力说明、模型 note、日志、文档）
按原文展示，不在客户端词典范围内。

## 依赖图

```
T01 ──┬── T02 ──┬── T03
      │         ├── T04
      │         ├── T05 ──┐
      │         └── T06 ──┼── T08 —— T09 —— T10
      │                   │
      ├── T16             └── T07
      │
      └────────────────────── T11 ──┬── T12 —— T13 ──┐
                                    └── T14 ──────────┴── T15
                                                            │
                                    T16 ────────────────────┴── T17 ──┬── T19
                                                                      ├── T20
                                                                      └── T18
```

## P0 — 核心抽离（规格 §4、§5.1、§5.3）

### T01 · workspace 骨架
- **产出**：`plugin/package.json`（private）、`pnpm-workspace.yaml`、`packages/{llamacpp,local-llm-shim,suite}/` 空包、CI 文件骨架、`plugin/.gitignore`
- **验收**：`pnpm -r exec node -e "process.exit(0)"` 通过；仓库根技能载荷 `git status` 无变化
- **blocks**：全部

### T02 · core 路由抽离
- **产出**：19 条路由的宿主无关处理器（入参对象 → 结果对象）；适配器接口 `mount(server, handlers)`；原有策略判定（`actionState`/开关）随核心移动，只保一份
- **验收**：处理器可在无 DSH 环境直接调用；现有关键单测断言（路由数量 = 19、失败码→HTTP 映射、同源判定）仍通过
- **blocks**：T03、T04、T05、T06

### T03 · 独立服务壳
- **产出**：`adapters/standalone.js`；回环绑定、随机令牌、`?token=` 注入、自动开浏览器、优雅关闭
- **验收**：无 DSH 环境启动后，19 条路由全部可访问；无 token 的写操作返回 401/403；跨源请求被拒
- **blocks**：无（与 T04 并行）

### T04 · DSH 适配器对等
- **产出**：`adapters/dsh.js` 挂载同一批处理器；`index.js` 改为薄接线
- **验收**：现有离线测试全绿；工具清单与数量、路由条数、能力开关语义逐字不变（规格决策 13）
- **blocks**：T07 之后的所有 UI 票

### T05 · 作业模型
- **产出**：持久化队列（`<userData>/jobs/`）、状态机、取消（进程树）、重启恢复；`kind` 骨架：`download-llamacpp` / `build-llamacpp` / `install-payload` / `apply-update`
- **验收**：新建→运行→完成/失败/取消各一条用例；服务重启后遗留 `running` 变 `failed(interrupted)` 且日志保留；同 kind 串行
- **blocks**：T08（部分）、T11

### T06 · panel 宿主适配层
- **产出**：`clients/panel/host.js` 抽象（slot 注册、主题令牌、fetch 基址、错误兜底）；`client.js` 只依赖该接口
- **验收**：注入两份 mock 宿主（DSH / standalone）各渲染一次，8 视图均无白屏；`client.js` 内无 `process`/`child_process`/`fs`
- **blocks**：T07、T08、T09、T10

## P1 — 双语（规格 §6）

### T07 · i18n 词典化
- **产出**：一次性提取脚本 → `zh.json` 初稿；人工整理 `en.json`；代码改用 `t(key)`；CJK 裸文案扫描检查
- **验收**：677 条全部有 key；切换语言后界面无残留中文/英文；扫描检查在故意插入裸文案时失败
- **blocks**：T11（向导文案）

## P2 — 指标与对比（规格 §5.4）

### T08 · 指标采集
- **产出**：`/metrics`（Prometheus 解析）、`/props`、`/v1/models` status、响应 `timings` 的采集器；`paramsHash` 计算
- **验收**：一次真实请求后产出完整记录（含 decode/prefill/显存）；上游不可达时降级为"无数据"而非报错
- **blocks**：T09

### T09 · JSONL 存储与轮转
- **产出**：四维记录写入、每模型 200 条 / ≤20 MB 轮转、只读关联 `preset-overrides.json`
- **验收**：注入 500 条后条数与体积均达上限且最旧被裁剪；`preset-overrides.json` 字节不变
- **blocks**：T10

### T10 · 对比引擎
- **产出**：`/metrics/compare`；默认视图=同模型不同参数档，可切跨模型/跨构建号；负结果标记
- **验收**：能在两组记录间给出 decode/prefill/显存差值与差值方向，缺维度时明确说明而非编造
- **blocks**：无

## P3 — 引导（规格 §5.2、§5.5、§5.6；决策 17、18）

### T11 · 环境检测 + 预编译安装
- **产出**：GPU/CPU、驱动版本、显存、磁盘、端口检测；上游 release 查询与资产选择；下载→校验→解压→`--version`/`--help` 指纹→冒烟，全部走 T05 作业
- **验收**：空机安装到可用二进制；断网/磁盘不足/资产名变更三种失败均有可执行提示；无 NVIDIA 时选 CPU 构建
- **blocks**：T12、T14

### T12 · 载荷安装与契约探测
- **产出**：从 vendored 载荷装到 `<launcherRoot>/launcher/`；`.payload.json`；`launcherContract` 探测；升级时 diff 与确认
- **验收**：重复安装幂等；用户改过的文件不被静默覆盖；旧载荷下参数视图给出"版本过旧"提示
- **blocks**：T13

### T13 · profile append-only 写入
- **产出**：dry-run diff → 备份 → 原子写 → 重解析校验 → 失败回滚；冲突中止
- **验收**：已有同名行时中止且文件字节不变；写入成功后 profile 可被 DSH 正常加载；回滚路径有测试
- **blocks**：T15

### T14 · 源码构建路径
- **产出**：工具链探测（VS2022/CMake/Ninja/CUDA）、`vcvars64.bat` 同进程调用、`-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=<按卡>`、产物与预编译包并列、导入既有 `llama-server.exe` 兜底
- **验收**：本机完成一次 CUDA 构建并产出可用二进制；缺工具链时给出安装指引而非泛化失败；构建作业可取消、可看日志
- **blocks**：T15

### T15 · 首启向导
- **产出**：无模型态 → 导入 GGUF（分片/mmproj/草稿检查）→ 参数预览与确认 → 起 Router → `/health` → 一次真实推理
- **验收**：空机全程不编译、不手改文件即可出一次回答；缺分片、中文路径、端口占用各有明确提示
- **blocks**：T17

## P4 — 发行（规格 §3 决策 4/5、§7）

### T16 · vendored 载荷 + 一致性门禁
- **产出**：`packages/llamacpp/skill/` 副本；CI 校验与仓库根载荷逐字节一致（版本号除外）；可移植性扫描扩展到插件树（禁用本机绝对路径）
- **验收**：故意改一个字节即失败；插件树内无 `D:\`/`C:\Users` 类字面量
- **blocks**：T17

### T17 · 打包与发布
- **产出**：三包 `@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`、`@kan-h/dsh-llamacpp-suite`；`files` 白名单（排除 `.dev-notes`、`local`、`logs`）；Git 与 npm 双通道；版本矩阵写入 README
- **验收**：干净环境 `npx`/pnpm 安装后可用；安装过程无 build 脚本审批；三包版本可独立演进
- **blocks**：T18、T19、T20

### T18 · 文档
- **产出**：双语 README、PRIVACY、DEVELOPING、迁移说明；技能 `SKILL.md` 版本区间与 §10 SOP 更新
- **验收**：新用户文档路径可独立走通；文档内无本机绝对路径
- **blocks**：无

## P5 — 验收（规格 §8）

### T19 · VM 从零验收 + 清理
- **产出**：可重复的验收脚本与报告模板；清理核验脚本（路径不存在 + 空间回收）
- **验收**：干净 Windows VM 完成安装→推理→管理全流程；测试专用虚拟磁盘/快照/缓存/模型副本全部删除并核验
- **blocks**：无

### T20 · 宿主机 GPU 冒烟
- **产出**：隔离脚本：临时部署目录、独立端口、指定时段、结束卸载并核验 `nvidia-smi`
- **验收**：GPU 推理成功且显存回落；全程未改动现有 `launcher/`、模型目录与运行中的服务
- **blocks**：无

## 里程碑判据

| 里程碑 | 关闭条件 |
|---|---|
| P0 完成 | T01–T06 全绿；规格决策 13 达成 |
| P1 完成 | T07；无裸文案 |
| P2 完成 | T08–T10；能回答"这版比上版快多少" |
| P3 完成 | T11–T15；空机从 0 到一次真实回答 |
| P4 完成 | T16–T18；新用户一条命令装完 |
| v1 完成 | T19、T20；报告分列通过/失败/未验证 |
