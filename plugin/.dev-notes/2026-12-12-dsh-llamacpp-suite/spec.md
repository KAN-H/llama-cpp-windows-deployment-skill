# dsh-llamacpp suite — 设计规格 v1

- **状态**：已实施完成（T01–T20 完成并验收；见 `tickets.md`）
- **日期**：2026-12-12（实施完成 2026-12-14；收尾 2026-12-16）
- **基础仓库**：`KAN-H/llama-cpp-windows-deployment-skill`（public / Apache-2.0 / `main`）
- **当前技能版本**：v3.17.2
- **参照上游**：本机 `D:\dev\repos\llama.cpp`（v1.1.1，HEAD `0528f5a`，2026-12-12；最新 tag `b10733`）
- **依据**：19 项共识决策（§3）。任何与本文冲突的旧方案以本文为准。

---

## 1. 目标

v1 交付后，下列五件事必须为真：

1. **技能独立可用**：把仓库载荷装成技能，用户与 Agent 都能调用，行为与 v3.17.2 一致。
2. **插件一次装完**：在 DSH 里安装一次（套件包），同时获得技能 + 「本地模型」面板 + `local-auto` 端点。
3. **脱离 DSH 可用**：同一能力可由独立 Web UI 提供，用户无需安装 DSH。
4. **小白能走完全程**：空机上只需导入自备 GGUF，即可完成检测 → 下载安装 llama.cpp → 生成参数与启动脚本 → 起 Router → 一次真实推理。
5. **参数与数据可比较**：内置参数速调，并记录运行指标（四维），能回答"这版比上一版快多少/慢在哪"。

## 2. 非目标

- 不嵌入官方 llama.cpp UI（Svelte）—— 见 §10。
- 不自动下载模型；模型由用户自备。
- 不在向导里替代用户做参数取舍；只给预设档与显存判据。
- 不修改用户现有的 `launcher/`、模型目录或既有插件。

## 3. 共识决策

| # | 决策 |
|---|---|
| 1 | 一个仓库、一份核心、两种装法 |
| 2 | 仓库根技能载荷**原位不动**；新增 `plugin/` |
| 3 | `plugin/` 为 pnpm workspace，三包：`llamacpp` / `local-llm-shim` / `suite` |
| 4 | npm scope `@kan-h`；Git 与 npm 双通道；裸名 `dsh-llamacpp` 已被占用 |
| 5 | 技能载荷 vendored 进 `plugin/packages/llamacpp/skill/`，CI 校验逐字节一致，安装零 build 脚本 |
| 6 | 官方 UI 首版不嵌入，仅保持 API/令牌可移植 |
| 7 | 小白优先；GPU + CPU 双路；中英双语；高级用户可手调 |
| 8 | 一份 `client.js` + 宿主适配层 |
| 9 | 独立 UI：仅回环 + 随机令牌 + 自动带 token 开浏览器 |
| 10 | 语言跟随系统、兜底中文；稳定 key + `zh.json`/`en.json` + 禁止裸文案检查 |
| 11 | 参数校验/写盘/进程归属仍由启动器 CLI 承担 |
| 12 | P0 = 核心 API 抽离 + 持久化作业模型 |
| 13 | P0 验收：19 路由独立可跑 + 离线测试全绿 + DSH 行为不变 |
| 14 | 独立 UI 首版即可写 |
| 15 | 指标：JSONL 四维、200 条 / ≤20 MB 轮转、不改既有字段 |
| 16 | 写 profile 为 append-only，冲突即中止 |
| 17 | 部署目录用户自选（默认 `%LOCALAPPDATA%\llamacpp`）；载荷装到 `<launcherRoot>/launcher/` |
| 18 | 双轨安装：预编译包（默认）+ 源码构建（高级，复用系统工具链，支持导入既有 exe） |
| 19 | GPU 验收在宿主机用临时目录 + 独立端口 + 空闲时段，结束核验显存回落 |

## 4. 架构

### 4.1 分层

```
core/            与宿主无关：路由处理器、业务编排、作业模型（唯一实现）
  routes/        19 条既有路由 + 14 条 jobs/setup 路由的纯处理器（入参对象 → 结果对象）
  jobs/          持久化作业队列
  adapters/      dsh.js（ctx.webServer 挂载）/ standalone.js（http.createServer）
  metrics/       采集 + JSONL 存储 + 查询
cli/             启动器 CLI（Python，来自技能载荷；core 只调用，不复制逻辑）
clients/
  panel/         原 client.js（宿主适配层：slots / tokens / fetch / errorBoundary）
  standalone/    壳：注入令牌、主题、本地化，加载同一份 panel
```

**铁律**：`clients/*` 不得出现子进程、文件 IO、参数校验或写盘逻辑；所有动作必须能对应一条 CLI/路由。

### 4.2 目录

```
plugin/
  package.json                 workspace 根（private）
  pnpm-workspace.yaml
  packages/
    llamacpp/                  主插件（宿主 + client + skill 载荷副本）
      skill/                   vendored 载荷（CI 校验）
      core/  clients/  lib/
      package.json
    local-llm-shim/            反代（零依赖，源自现有实现）
    suite/                     薄套件：仅依赖上两者 + 一条 insert 行
  .dev-notes/                  设计材料（**排除**出 npm files）
```

### 4.3 前端形态

| 形态 | v1 | 说明 |
|---|---|---|
| DSH 侧栏面板 | ✅ | 沿用现有 slot（`main` + `sidebar.panellist`，order 22） |
| 独立 Web UI | ✅ | 回环 + token；能力与面板一致 |
| 官方 llama.cpp UI | ❌ | 见 §10 |

## 5. 接口契约

### 5.1 路由

**既有 19 条路径保持不变**（避免破坏现有测试与前端）：

```
GET  /api/dsh-llamacpp/status
POST /api/dsh-llamacpp/run
GET  /api/dsh-llamacpp/logs
GET  /api/dsh-llamacpp/inventory
GET  /api/dsh-llamacpp/ini
GET  /api/dsh-llamacpp/docs
POST /api/dsh-llamacpp/param/plan
POST /api/dsh-llamacpp/param/apply
GET  /api/dsh-llamacpp/launch-menu
POST /api/dsh-llamacpp/launch-choice
GET  /api/dsh-llamacpp/router-models
POST /api/dsh-llamacpp/router/load
POST /api/dsh-llamacpp/router/unload
POST /api/dsh-llamacpp/router/wake
GET  /api/dsh-llamacpp/router-knob
POST /api/dsh-llamacpp/router-knob/plan
POST /api/dsh-llamacpp/router-knob/apply
GET  /api/dsh-llamacpp/port-owners
POST /api/dsh-llamacpp/service/stop
```

**新增（仅追加，不改旧语义）**：

```
GET    /api/dsh-llamacpp/jobs
POST   /api/dsh-llamacpp/jobs
GET    /api/dsh-llamacpp/jobs/:id
POST   /api/dsh-llamacpp/jobs/:id/cancel
GET    /api/dsh-llamacpp/jobs/:id/log?tail=N
GET    /api/dsh-llamacpp/metrics
POST   /api/dsh-llamacpp/metrics/compare
GET    /api/dsh-llamacpp/setup/state
POST   /api/dsh-llamacpp/setup/detect
POST   /api/dsh-llamacpp/setup/install-llamacpp
POST   /api/dsh-llamacpp/setup/install-payload
POST   /api/dsh-llamacpp/setup/profile-append
GET    /api/dsh-llamacpp/setup/i18n/:lang
```

T11–T15 实现时补充（同样只追加）：

```
POST   /api/dsh-llamacpp/setup/build-llamacpp    源码构建 / 导入已有 llama-server.exe（job: build-llamacpp）
POST   /api/dsh-llamacpp/setup/import-model      GGUF 预检（plan:true）或复制到模型目录
POST   /api/dsh-llamacpp/setup/start-router      后台启动 llama-server --models-preset <ini>（需 allowLaunch）
POST   /api/dsh-llamacpp/setup/smoke             加载模型并请求一次短对话（需 allowLaunch）
```

- `POST /setup/install-payload` 无 `apply` 时是只读预检（`dryRun:true`）；`apply:true` 提交 `install-payload` 作业（可带 `force:true` 覆盖冲突，先备份）。
- `POST /jobs` 的 `kind` 为 `download-llamacpp` / `build-llamacpp` / `install-payload` / `apply-update`；`apply-update` 等价于 `llama_hub.py --fix-moe --accept-new --yes`（生成 `models-config.ini`）。
- `GET /setup/state` 的 `nextStep`：`install-llamacpp` / `install-payload` / `upgrade-payload` / `fix-model` / `import-model` / `apply-update` / `port-conflict` / `start-router` / `run-inference` / `ready`。
- `GET /jobs/:id` 与 `/jobs/:id/log` 对不存在的 id 返回 404；非法 id 返回 400（同一套 `^[A-Za-z0-9._-]+$` 校验，先于文件访问）。
- DSH 的 webServer 以 (kind, path) 为键、重复即抛：同路径多方法（GET/POST `/jobs`）由适配器合并为一个 exact 挂载、按 method 选 spec；`:param` 路由挂为 prefix 再按最长模板匹配。

路由前缀在独立模式下可配置（默认相同）；**路径字符串本身不变**。

### 5.2 鉴权

| 模式 | 机制 |
|---|---|
| DSH | 同源校验（`sec-fetch-site` / `origin`）+ 写操作要求 `x-dsh-llamacpp: 1` |
| 独立 | 同上 + `x-llamacpp-token`（或 cookie）；令牌在启动时随机生成，仅打印/注入一次 |

独立模式启动流程：生成令牌 → 打印 URL `http://127.0.0.1:<port>/?token=<t>` → 自动打开浏览器 → 前端把 token 存入 `sessionStorage`，之后走请求头。**令牌不接受 URL 之外的持久化**。

### 5.3 作业模型

状态机：`queued → running → (succeeded | failed | cancelled)`；服务重启时，遗留 `running` 记为 `failed(interrupted)`，日志保留。

持久化：

```
<userData>/jobs/<id>.json   { id, kind, state, createdAt, startedAt, endedAt,
                              progress:{phase,pct,detail}, error:{code,message,tail},
                              artifacts:[...], resumable }
<userData>/jobs/<id>.log
```

`kind` 至少包含：`download-llamacpp`、`build-llamacpp`、`install-payload`、`apply-update`。
语义：同一 `kind` 单写者；`cancel` 终止整个进程树；进度必须单调可解释。

### 5.4 指标记录

```
{"ts":"2026-12-12T14:00:00Z",
 "model":"Qwen3.6-35B-A3B-UD-Q4_K_XL",
 "paramsHash":"sha256:…",          // 有效参数的规范化哈希（排序后）
 "build":"v1.1.1/0528f5a",
 "hw":{"gpu":"RTX 5060 Ti 16GB","driver":"610.62","cpu":"U7 270K","ramGiB":47.4},
 "ctx":262144,"kv":"q8_0/q8_0","nCpuMoe":34,
 "mtp":{"type":"draft-mtp","nMax":2},
 "metrics":{"decodeTps":57.4,"prefillTps":967,"vramMiB":14974,"commitGiB":33.2,"draftAcceptance":0.49},
 "source":"panel|standalone|cli|probe",
 "note":"…"}
```

- 数据源：`/metrics`、`/props`、`/v1/models` 的 `status`、生成响应的 `timings`、以及只读关联 `preset-overrides.json` 的 `tuning.measured`。
- **不得**改写 `preset-overrides.json` 既有字段；负结果也入库（用于避免重复踩坑）。
- 轮转：每模型 200 条 / 总量 ≤ 20 MB，超出按最旧裁剪并留一条汇总。
- 默认视图：同模型不同参数档；可切跨模型、跨构建号。

### 5.5 profile 追加

目标：用户 profile 的 `cordis.patch.yml`。

1. 解析失败 → 中止（不猜格式）。
2. 已存在相同 loader 行 id 或已依赖同名 bundle → 中止，输出冲突项与建议。
3. 通过则：备份到 `<profile>/.backups/cordis.patch.yml.bak-<ts>` → 原子写 → 重新解析校验 → 失败回滚。
4. 全过程先 dry-run 展示 diff，需显式确认。

### 5.6 启动器载荷

| 项 | 值 |
|---|---|
| 来源 | `plugin/packages/llamacpp/skill/scripts/launcher_gen` + `references/assets` |
| 目标 | `<launcherRoot>/launcher/` |
| 记录 | `<launcherRoot>/launcher/.payload.json`：`{payloadVersion, skillVersion, files:{name:sha256}, installedAt}` |
| 升级 | 幂等；先备份；检测到用户改动则列出 diff 并要求确认 |
| 契约探测 | 运行 `llama_hub.py --help`，按能力集判定 `launcherContract`（如是否支持 `--param-plan`） |

`launcherContract` 不满足插件要求时，参数视图必须报"启动器版本过旧，请升级载荷"，而非呈现为面板故障。

实现备注（T12）：`start-*Launcher.bat` 既是载荷模板也是生成器（`update_launchers.py`）的输出。
生成器重写过后，它的字节不再等于 `.payload.json` 记录的哈希，再次安装载荷会被判为 conflict 并拒绝静默覆盖
（`force:true` 先备份到 `launcher/backup/payload-*` 再覆盖）；这是设计行为，不是故障。

## 6. i18n

- 现状：`client.js` 3178 行、含中文行 633、**677 条中文字符串字面量**。
- 方案：一次性脚本提取 → 生成 `zh.json` 初稿 → 手工整理 `en.json` → 代码改用 `t('key')`。
- 检查：扫描 `clients/` 内非注释的 CJK 字面量，发现即失败。
- 术语：专有名词（`n-cpu-moe`、`draft-mtp`、`ctx-size` 等）不翻译；中文术语以 `SKILL.md` 为准，英文译名优先沿用上游参数名。

## 7. 版本矩阵

| 维度 | 来源 | 用途 |
|---|---|---|
| `skillVersion` | `SKILL.md` 头部 | 技能发布 |
| `suiteVersion` | `packages/*/package.json` | npm 与 UI |
| `payloadVersion` | 载荷文件哈希集合 | 部署一致性 |
| `launcherContract` | `--help` 能力探测 | 兼容判定 |
| `llamaBuild` | 二进制 `--version` | 参数指纹与指标归因 |

规则：插件声明所需最小 `launcherContract`；不满足时给可执行提示，不降级为静默失败。

## 8. 阶段与验收

| 阶段 | 产出 | 判据 |
|---|---|---|
| S | 本文 + `tickets.md` | 用户签字 |
| P0 | core + jobs + 两种适配器 | 19 路由独立可跑；离线测试全绿；DSH 行为逐字不变 |
| P1 | i18n 词典化 | 中英可切；无裸文案；术语一致 |
| P2 | 指标采集 + 对比 | 可回答"这版比上版快多少"；轮转生效 |
| P3 | 引导（检测/安装/载荷/profile） | 空机从 0 到一次真实回答；小白不编译 |
| P4 | 三包发行 + CI | 新用户一条命令装完；载荷一致性与可移植性检查通过 |
| P5 | VM 验收 + 宿主 GPU 冒烟 + 清理 | 报告分列通过/失败/未验证；路径与空间核验 |

## 9. 风险

1. **vendored 副本漂移** —— CI 逐字节校验，失败即阻断发布。
2. **上游 Svelte 面板演进** —— 移植成本可能上升；有意接受。
3. **宿主机 GPU 冒烟** —— 短暂占用显存；失败不得影响现有服务。
4. **技能兼容上限落后** —— 文档写 `b10056–b12977`，实际已达 1.1.1；P3 一并更新区间，且坚持按指纹探测。
5. **作业模型是新代码面** —— 取消/重启语义需专门测试，不能只测 happy path。

## 10. 后续（不在 v1）

- 官方 UI（`ui/`，Svelte + `@ggml-org/llama-ui`）可移植层：仅消费 HTTP API 与设计令牌。
- WSL2 连通性：文档级，不进 v1 自动验收。
- GPU-P 直通 VM。
