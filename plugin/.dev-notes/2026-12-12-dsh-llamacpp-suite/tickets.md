# 任务票 — dsh-llamacpp suite v1

- **配套规格**：[spec.md](./spec.md)
- **状态**：开发中；下表按实际集成和验证情况记录，不能把单元测试当作最终验收。
- **用法**：每票可独立验证；实现时一票一提交，不做跨票顺手改动。`blocks` 未清空前不开工。

## 进度

| 票 | 状态 | 证据 |
|---|---|---|
| T01 | 骨架完成 | workspace 有三个包目录；shim 和 suite 已接线，不代表发行可用 |
| T02 | 进行中 | 19 条处理器已声明；参数链路已用真实启动器打通：预览、预检、确认写入、重建、失败回滚、并发拒写（14 条真实子进程用例）；路由注册扩为 33 条（`jobs`/`setup`），`/jobs` 多方法与 `:id` 模板在两种适配器都有测试 |
| T03 | 进行中 | 本地鉴权、静态资源、路由及独立模式显式写入开关有隔离测试；清洁室冒烟覆盖 401/403/404、面板外壳、`setup/state`、`jobs` 全链路；尚无干净 VM 端到端验收 |
| T04 | 进行中 | 适配器按 (kind, path) 合并挂载：同路径多方法合并为一个 exact handler、`:param` 路由挂 prefix；仍需使用实际 DSH 安装包和兼容启动器验证 |
| T05 | 本地通过（待 VM） | 作业队列接入 core：4 种 kind（`download-llamacpp`/`build-llamacpp`/`install-payload`/`apply-update`）、持久化、重启恢复、同 kind 串行、取消经 AbortSignal（构建/下载杀进程树）、失败保留 hint/detail；单测 `jobs.test.js` + `handlers.test.js`，cleanroom 真实跑通 install-payload 与 apply-update 作业 |
| T06 | 进行中 | 两种入口共享面板源码；新增「向导」视图（setup/state 驱动、作业轮询、载荷预检/强制、模型预检、Router 启动、推理测试、profile 追加）；真实浏览器连续视频验收待 VM |
| T07 | 未开始 | 面板文案仍是中文硬编码，词典化待做 |
| T08–T10 | 未开始 | 指标采集/存储/对比（规格 §5.4） |
| T11 | 本地通过（待 VM 真下载） | `lib/setup/detect.js`(9)+`release.js`(12)+`install-llamacpp.js`(14) 与 job 接线：NVIDIA/vcRuntime/磁盘/端口检测，GitHub Releases 选最新含 Windows 资产构建、CUDA 13 架构判定、size/sha256 校验、`--version`/`--help` 指纹、错误码 `runtime_missing`/`network_error`/`disk_full`/`asset_not_found`/`checksum_mismatch` 等均带提示；**尚未在干净 VM 里真实联网下载** |
| T12 | 本地 + cleanroom 通过 | `payload.js`(11)+`router-knobs` 契约映射：幂等安装、冲突拒绝并给 `force`、备份、`.payload.json`、`--help` 契约探测；cleanroom 实测 dry-run→conflict→force（备份）→`setup/state` 报 compatible；旧载荷 `--router-params` 报 `launcher_contract_old` |
| T13 | 本地通过（未在真实 DSH 验证） | `yaml-lite.js`(7)+`profile.js`(13)+`/setup/profile-append`：解析失败/同名 id 或同名包冲突即中止、dry-run diff、`expectedSha`、备份、原子写、回读校验与回滚均有单测；**尚未用真实 DSH profile 验证加载** |
| T14 | 部分完成 | `toolchain.js`(8)+`build.js`(10)：vswhere/VS/cmake/ninja/nvcc/git 检测与安装指引、单行 vcvars64 构建命令、进程树取消、构建作业/日志、`importFrom` 导入；**未在本机做真实 CUDA 源码构建** |
| T15 | 本地 + cleanroom 通过（待 VM 真实推理） | `models.js`(10)+`router.js`(9)+`state.js`(8)+client「向导」视图：缺分片/空文件/非 ASCII 路径提示、模型预检/导入、Router 启动与复用、一次真实推理 smoke；`models-config.ini` 缺失 → `nextStep=apply-update`；cleanroom 验证 setup/state 五步与 jobs 路由；**空机一次真实回答待 VM 验收** |
| T16 | 本地通过 | 68 个公开跟踪文件逐字节校验；缺失、漂移、多余文件、源路径 junction 和脚本路径扫描有负向测试；cleanroom 冒烟复核包内载荷与打包白名单；CI 已接线但尚未远程运行 |
| T17 | 进行中 | 三包打包清单、suite 版本展开与 `npm pack` 实际产物通过 cleanroom 冒烟；真实 DSH 安装与技能注册未完成 |
| T19 | 部分完成 | 2026-12-14 在 Hyper-V 干净 Windows 11 家庭版 25H2 VM（无 GPU）走通手工从零部署：下载 b13263 CPU 包与 Qwen2.5-0.5B Q4_K_M → 发现并安装缺失的 VC++ 运行库 → 技能生成器（`--extract` → `--accept-new --yes`）→ standalone 面板 8 视图、参数预检+写入重建、环境诊断 → llama-server 单实例与 Router 模式（`--models-preset` 生成的 ini）真实推理 → 58.3s 连续录屏 + 各视图截图 + 文本证据；VM/VHDX/ISO 挂载/HTTP 服务/防火墙规则已删除并核验。仍缺 T11–T15 安装向导、DSH 实际安装、GPU 冒烟与清理脚本化 |
| T20 | 未开始 | — |

最近的完整离线回归（T11–T15 后）：主包 **250/250**、shim **6/6**、suite **1/1** 通过。
清洁室冒烟（`pnpm smoke`，从 `npm pack` 产物起）：**36/36**，覆盖冷启动、`--extract`
引导、ini 生成、独立服务鉴权与参数写入重建、`setup/state`、payload 预检/冲突/强制安装与契约探测、
`apply-update` 作业与作业日志；结束时删除临时树并断言不存在。
这些都不等于真实 DSH 安装、真实模型推理或封闭 VM 验收。
之前的 8 张真机截图和拼接动图涉及私人环境，不是连续录屏，也不能作为从零验收证据公开或计为通过。

本轮已修的冷启动缺陷：注册表无 `launchers` 时的 traceback 改为可操作提示；
`--extract` 不再因缺少某一个模板而整体中止；新模型的 family 找不到启动器时
回落到既有启动器而非 `KeyError`。
T11–T15 收尾（已提交）：向导视图在全新部署（无 `llama-server.exe` 或无载荷）首次打开时自动切入；
独立模式 `--data-dir` 与 `<launcherRoot>/.llamacpp-panel/panel.log`（消除日志页 ENOENT）；
`models-config.ini` 缺失时 `nextStep=apply-update`，向导第三步提供 `--accept-new` 生成按钮。
**当前阻塞（仅 T19/T20 真机验收）**：T11–T15 的真实联网安装与真实推理仍需在干净 VM 中跑一遍
（需要 Hyper-V 管理员会话），宿主机私人部署保持未改动。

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
