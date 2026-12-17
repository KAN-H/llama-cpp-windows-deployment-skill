# llama.cpp Windows 部署技能 — DSH 插件套件与独立 Web UI

[English](./README.md) | 中文

本工作区用同一份核心，把 `llama-cpp-windows-deployment` 技能打包成三种用法：

| 包 | 作用 |
| --- | --- |
| `@kan-h/dsh-llamacpp` | DSH 插件 + 独立 Web UI 后端。`skill/` 内含完整技能载荷；宿主提供 `skills` 服务时，把 `llama-cpp-windows-deployment` 注册为内置技能。 |
| `@kan-h/dsh-local-llm-shim` | 回环 OpenAI 兼容桥：对客户端保持稳定的模型 id（`local-auto`），llama.cpp Router 在后面切换模型。 |
| `@kan-h/dsh-llamacpp-suite` | 薄套件：依赖上面两个包，一次安装同时挂载两行。 |

技能本身**不依赖** DSH 或本插件：见 [单独使用技能](#3-单独使用技能)。

## 功能亮点

- **从零开始的一站式向导** —— 环境检测（显卡/驱动、VC++ 运行库、磁盘、端口）→ 安装最新 llama.cpp Windows
  预编译包（校验大小与 sha256，可选 GitHub 镜像）或源码构建（CUDA，VS 2022 + CMake + Ninja）或导入已有
  `llama-server.exe` → 安装启动器载荷（契约探测、先备份、幂等）→ 导入 GGUF 模型（分片、`mmproj`、MTP 草稿校验）
  → 生成 `models-config.ini` → 启动 Router → 真实推理冒烟测试。
- **Router 模型管理** —— 不重启端口即可加载/切换/唤醒/卸载模型；区分 `sleeping` 与 `unloaded`；唤醒只发一条
  最小请求；停止只终止通过四项归属校验的进程（进程名、可执行路径、`--port`、端口确实在监听）。
- **不会"半生效"的参数调优** —— 预检（绝不写盘）→ 一次性令牌 → 先备份再写入 → 重建 → 失败自动回滚（留取证副本）；
  红线二次确认（连点两次）；`apply --accept-new` 二阶确认按钮；参数新鲜度按内容哈希判定（`.last-apply.json`），
  不只看 mtime。
- **运维控制台** —— 环境诊断、显存/参数审计、ini 差异、MTP 草稿审计、更新预览（`--check`）与应用、
  启动器菜单窗口、可折叠分段的原始 CLI 输出。
- **持久化作业** —— 队列落盘（`download-llamacpp`、`build-llamacpp`、`install-payload`、`apply-update`），
  带日志、取消（杀进程树）与重启恢复（`running` → `failed(interrupted)`）。
- **指标与 A/B 对比** —— Prometheus `/metrics`、`/props`、`/v1/models` 实时探测，响应 timings、显存与 Windows
  提交内存、规范化 `paramsHash`、JSONL 存储（每模型 200 条、≤20 MB）与对比 API。
- **完整中英双语** —— 中文 / English（跟随系统，中文兜底）。面板词典与所有面板展示的服务端文案（错误、告警、
  原因、退出码结论、能力矩阵、启动器参数标签）都按请求本地化；切换语言会即时刷新当前视图。
- **一套内核，三种用法** —— DSH 插件（面板 + shim + 会话技能目录里的内置技能）、独立 Web UI（回环 + 一次性令牌）、
  纯技能载荷。

## 界面截图

在干净的 Windows 11 虚拟机里、v1 验收时实拍（空机器、自备 GGUF、CPU 版）：

| 向导 · 起点 | Router 在线 + 推理冒烟通过 | 服务 |
| --- | --- | --- |
| ![wizard](./media/screenshots/01-wizard.png) | ![router + smoke](./media/screenshots/02-wizard-router-smoke.png) | ![services](./media/screenshots/03-services.png) |
| **模型** | **运维** | **在 DSH 里挂载** |
| ![models](./media/screenshots/04-models.png) | ![ops](./media/screenshots/05-ops.png) | ![dsh panel](./media/screenshots/06-dsh-panel.png) |

![从零向导流程（8 倍速）](./media/screenshots/wizard-flow.gif)

![DSH 插件流程：面板 + 技能目录（2 倍速）](./media/screenshots/dsh-flow.gif)

会话技能目录里的内置技能（在输入框输入 `/` 可见）：

![DSH 技能目录](./media/screenshots/07-dsh-skill.png)

## 安装

### 1. DSH 插件（面板 + shim + 会话技能目录）

安装到 DSH profile（想隔离测试就设置临时 `DSH_HOME`）：

```sh
# 一条命令装齐面板 + shim + 内置技能（已发布到 npm）
dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
```

> **npm：** `0.1.1`（2026-12-17 发布）为当前版本，包含完整英文界面（服务端文案）与本 README 刷新；
> `0.1.0`（2026-12-16）为初始版本。

从源码检出安装（或想直接装 tarball 而不走 registry）：

```sh
node tools/pack-release.mjs --out dist/release
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-llamacpp-0.1.1.tgz
dsh plugin --profile web add file:<abs-path>/kan-h-dsh-local-llm-shim-0.1.1.tgz
```

`dsh plugin --profile <name> add ...` 会在需要时初始化 profile，把包加入
`dsh.profile.bundles`，安装过程不需要 build 脚本审批。用
`dsh --profile web --dump-config` 检查组合树；面板入口位于面板菜单的“本地模型”，
技能出现在会话技能目录中（在输入框输入 `/` 可见）。

DSH 前置条件（在 Windows 上用 `@deepseek-ai/dsh` 0.3.0-rc.3 实测）：

- Node.js 要匹配 DSH CLI 的 `engines` 区间。0.3.0-rc.3 要求 `^24.22.3 || >=26.13.1`；
  Node 22 能启动但 `dsh --version` 无输出。
- `PATH` 中要有 `pnpm`（`npm i -g pnpm@11`）。`dsh plugin ... add` 内部转发给 pnpm，
  缺少时会报 “pnpm 不是内部或外部命令”。

`cordis.patch.yml` / profile 的 `cordis.patch.yml` 控制插件配置。两个能力开关默认**关闭**：

```yaml
- insert:
    - id: llamacpp
      name: '@kan-h/dsh-llamacpp'
      config:
        launcherRoot: '<launcherRoot>'   # 含 llama-hub.bat 与 launcher/ 的目录
        # launcherRoot 留空时回退到环境变量 LLAMACPP_ROOT
        allowLaunch: true                # 允许启动/停止服务、Router、推理测试
        allowLauncherWrites: true        # 允许安装载荷、写参数、apply-update
```

包内 `cordis.patch.yml` 列出了全部支持的键（`entryScript`、`pythonPath`、`routerBase`、
`shimStatusUrl`、`ports`、`routerApiKeyEnv`、`timeoutMs`、`logFiles`、`logPath`）。

### 2. 独立 Web UI（无需 DSH）

```sh
node packages/llamacpp/bin/serve.mjs --root <launcherRoot> --port 8099 \
  --allow-writes --allow-launch --data-dir <userDataDir>
```

服务只绑定回环地址，启动时打印带随机令牌的一次性 URL 并自动打开浏览器
（令牌存 `sessionStorage`）。路由与能力开关与 DSH 面板完全一致；去掉 `--allow-*` 即为只读面板。

### 3. 单独使用技能

把仓库根的技能载荷（`SKILL.md`、`README.md`、`CHANGELOG.md`、`LICENSE`、
`references/`、`scripts/`）——或打包插件里的 `node_modules/@kan-h/dsh-llamacpp/skill/`——
复制到你的 agent 技能目录，命名为 `llama-cpp-windows-deployment`。
技能只靠 llama.cpp 启动器 CLI 就能工作；插件只是给它加上 UI、作业、指标和自动化。

## 首次运行（空机，自备 GGUF）

1. 打开面板。没有 `llama-server.exe` 或启动器载荷时自动进入**向导**视图。
2. **环境检测**（`/setup/detect`）：显卡/驱动、VC++ 运行库、磁盘、端口占用，推荐 CPU 或 CUDA 构建。
3. **安装 llama.cpp**：从 GitHub Releases 下载最新 Windows 预编译包（校验大小/sha256、解压、验证
   `--version`/`--help`）。GitHub 不通时设置 `LLAMACPP_GH_MIRROR`（例如 `https://gh-proxy.com`），
   Releases API 与资产下载都会走镜像。高级路径：用 VS 2022 + CMake + Ninja（CUDA 还要 nvcc，
   `-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=<arch>`）**源码构建**，或**导入**已有的 `llama-server.exe` 目录。
4. **安装启动器载荷**：把技能自带的 `llama_hub.py`、`update_launchers.py`、模板与 bat 复制到
   `<launcherRoot>/launcher/`。预检不写盘；安装幂等，被改过的文件不静默覆盖，冲突需强制并先备份。
5. **导入模型**：把 `.gguf`（连同分片、`mmproj`、MTP 草稿）复制到模型目录；源文件原地保留。
6. **生成配置**（`apply-update` 作业）：运行 `llama_hub.py --fix-moe --accept-new --yes`，写出 `models-config.ini`。
7. **启动 Router** 并运行**推理测试**：在回环端口启动 `llama-server.exe --models-preset models-config.ini`，
   发一条短对话请求（decode/prefill timings 与显存/提交记录到 `<userDataDir>/metrics.jsonl`）。
8. 可选：**DSH profile 追加**，把套件两行追加到 `cordis.patch.yml`（先 dry-run、备份到 `.backups/`、回读校验、失败回滚）。
   独立 Web UI 或单包装法不需要这一步。

作业输出、记录与日志位于 `<userDataDir>`（默认 `<launcherRoot>/.llamacpp-panel`，可用 `--data-dir` 覆盖）。

## 近期更新

- **完整英文界面（2026-12-17）**：服务端产生的文案——错误、告警、新鲜度原因、退出码结论、能力矩阵、作业进度、
  启动器可调参数标签——通过 `lib/msg.js` + `lib/server-en.json`（455 条）和 `x-llamacpp-lang` 请求头本地化。
  切换英文后不再残留中文；源码扫描测试会在出现未翻译的服务端文案时失败。
- **独立代码复核后的发布加固**：推理冒烟只接受回环 `routerBase`（Router API key 不会发往别处）；
  `downloadToFile` 用 `pipeline` 传播写错误，不再崩进程；运维页新增二阶确认的
  **接受新模型并应用（`--accept-new`）**；`update_launchers.py` 写出 `launcher/backup/.last-apply.json`，
  新装后新鲜度按内容判定；IPv6 `::1` 健康 URL 加方括号；菜单启动包装保持纯 ASCII、路径走环境变量
  （非 ASCII 部署路径可用）。
- **DSH 0.3.0-rc.3 在干净 Windows 11 VM 上验收**（Node `^24.22.3 || >=26.13.1`，`PATH` 有 `pnpm`）。
- **已发布 npm（0.1.1，2026-12-17）**：`@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`、
  `@kan-h/dsh-llamacpp-suite` —— 首个包含完整英文界面（服务端文案）与本 README 刷新的 npm 版本；
  `0.1.0`（2026-12-16）为初始版本。
- 本 README 的截图与 GIF 来自干净 VM 的验收录屏（`media/screenshots/`）。

## 管理功能

- 9 个面板视图：概览、向导、服务、模型、参数、运维、文档、日志、设置 —— 36 条 HTTP 路由，原有 19 条旧路由语义不变。
- Router 模型管理（加载/切换/唤醒/卸载）、端口归属校验、有校验的停止、脚本菜单启动。
- 参数速调：预检 → 一次性令牌 → 先备份再写 → 重建（`apply update`）→ 失败自动回滚。
- 持久化作业（`download-llamacpp`、`build-llamacpp`、`install-payload`、`apply-update`）：日志、取消（杀进程树）、重启恢复。
- 指标：Prometheus `/metrics` 解析、`/props`、`/v1/models` status、响应 `timings`、规范化 `paramsHash`、
  JSONL 存储（每模型 200 条、≤20 MB、累计 rollup）、对比 API（`/metrics/compare`）。
- 中英双语 UI：面板词典 `clients/panel/locales/{zh,en}.json`（679 个 key）+ 服务端文案词典
  `lib/server-en.json`（455 条）。

## 已知边界

- **启动器 CLI 自身输出**（运维里的原始命令输出、启动器日志文件、`MODELS.md`/文档正文）以及启动器写的数据
  （`preset-overrides.json` 里的模型备注、启动器注册表里的菜单项标签、Router 级参数 help）保持启动器写入时的
  语言——它们是数据/内容，不是插件 UI 文案；插件包在它们周围的界面文案都是双语的。
- Router 级参数编辑（`--router-params/--router-plan/--router-set`）需要实现这些 flag 的启动器载荷；公开载荷下
  面板会显示不兼容提示，逐模型参数照常可用。

## 文档

- [DEVELOPING.zh.md](./DEVELOPING.zh.md) — 工作区布局、测试、不变量与发布步骤。
- [MIGRATION.zh.md](./MIGRATION.zh.md) — 从私人插件/旧技能安装迁移到套件。
- [packages/llamacpp/README.md](./packages/llamacpp/README.md) — 路由、作业、指标与安装契约全文。
- [packages/llamacpp/PRIVACY.md](./packages/llamacpp/PRIVACY.md) — 数据、凭据与网络行为。
- `.dev-notes/2026-12-12-dsh-llamacpp-suite/` — 规格与票据状态（仅开发用，不随包发布）。

## 许可证

MIT AND Apache-2.0 — 见 [LICENSE](./packages/llamacpp/LICENSE) 与仓库根 `LICENSE`。
