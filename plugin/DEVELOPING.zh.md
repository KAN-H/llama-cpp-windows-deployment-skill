# 插件套件开发指南

[English](./DEVELOPING.md) | 中文

需要 Node >= 20 与 pnpm 11（`packageManager: pnpm@11.9.0`）。构建脚本面向 Windows
（调用 `.bat` 工具链脚本时走 cmd.exe）；Node 测试套件跨平台。

## 工作区布局

```text
plugin/
  package.json                 私有根：check / smoke / test
  pnpm-workspace.yaml          packages/*
  packages/
    llamacpp/                  @kan-h/dsh-llamacpp — 插件 + 独立服务
      index.js                 DSH 扩展：工具、路由、内置技能 provider
      client.js                面板 UI（宿主 React；只发 fetch）
      clients/panel/locales/   zh.json / en.json（679 个面板键，一一对应）
      core/                    core.js、jobs/{runner,store}.js、routes/{registry,dispatch,match,guards}.js、
                               adapters/{dsh,standalone,static}.js
      lib/                     setup/*、metrics/*、launcher/hub/router 辅助、i18n.js、msg.js、
                               server-en.json（455 条服务端文案翻译）、skill-provider.js
      bin/serve.mjs            独立入口
      skill/                   公共技能载荷的随包副本（逐字节一致）
      README.md PRIVACY.md
    local-llm-shim/            @kan-h/dsh-local-llm-shim
    suite/                     @kan-h/dsh-llamacpp-suite（仅胶水）
  tools/
    check-workspace.mjs        不变量门禁（零依赖，安装前可跑）
    cleanroom-smoke.mjs        打包向净室冒烟
    extract-i18n.mjs           CJK 字面量扫描/改写辅助
    pack-release.mjs           打三个 tarball、校验、生成 release-manifest.json
  ops/                         证据采集辅助（截图/GIF）
  .dev-notes/                  spec.md、tickets.md、reviews（仅开发，绝不随包）
```

## 命令

以下在 `plugin/` 执行：

```sh
node tools/check-workspace.mjs        # 工作区不变量 + W010/W012 门禁
node tools/cleanroom-smoke.mjs        # 37 项打包/净室检查
pnpm -r test                          # 全部包测试
pnpm test                             # check-workspace + 全部包测试
node tools/pack-release.mjs --out <dir>
```

单包测试在 `packages/llamacpp/` 下执行 `node --test`；指定文件时要传绝对路径
（Windows 上 `node --test <目录>` 会被当成文件路径）：
`node --test (Get-ChildItem lib\metrics\*.test.js).FullName`。

### 验收工具

- `node tools/gpu-smoke.mjs --llama-server <llama-server.exe> --model <file.gguf>
  --port 18099 --guard-url <health-url> --report <out.json>` —— 隔离 GPU 冒烟：
  在非部署端口与一次性工作目录启动自己的 server，剥离全部 `LLAMA_*` 环境变量
  （用户级 `LLAMA_API_KEY` 会意外开启鉴权），发一条短对话请求，用
  `lib/metrics/collect.js` 采集 `/metrics` 与 `/props`，只停自己的 PID，核验显存回落、
  端口释放、守护 URL 前后一致，并删除工作目录。绝不改动模型文件。
- `node tools/acceptance/wizard-e2e.mjs --root <新目录> --model <file.gguf>
  [--import-llama <binDir> | --download-llamacpp] --port 18099 --router-port 18082
  --report <out.json> [--cleanup-root]` —— 通过向导 HTTP API 驱动独立后端
  （state → detect → llama.cpp 安装/构建 → 载荷 → 模型导入 → apply-update 作业 →
  启动 Router → 推理冒烟 → 状态文件 → 停 Router → 可选清理）。干净 VM 用
  `--download-llamacpp`（继承 `LLAMACPP_GH_MIRROR`），离线验证用 `--import-llama`。
- `node tools/acceptance/verify-cleanup.mjs --absent <路径>... --before-free <字节>
  --after-free <字节> --min-reclaim <大小> --json <out.json>` —— 证明路径已消失且回收了
  磁盘空间；自身不删除任何文件。
- `tools/acceptance/report-template.md` —— 每次验收的报告模板：通过/失败/未验证分桶、
  证据清单、清理核验、私人环境未受影响检查。

### 门禁检查什么

- **W010**：随包文本（`plugin/` 下所有文本扩展名，排除 `.dev-notes`、`node_modules`、`dist`）
  不得含本机绝对路径（Windows 用户目录路径、开发者检出目录路径，或 Linux 家目录路径）。用 `<launcherRoot>` 之类占位符。
- **W012**：git 跟踪的技能载荷（`SKILL.md`、`README.md`、`CHANGELOG.md`、`LICENSE`、
  `references/`、`scripts/`）必须全部存在于 `packages/llamacpp/skill/` 且逐字节一致，不许多也不许少。
  改完仓库根技能文件后先复制到 `packages/llamacpp/skill/` 再跑门禁。这个副本既是技能 provider 的载荷，
  也是单独安装技能的来源。
- **i18n 扫描**（`packages/llamacpp/i18n.test.js`）：`client.js` 不得出现裸 CJK 字符串字面量；
  zh/en 词典键集合一致且全部被 `client.js` 引用；英文值不得含 CJK。
- **服务端 i18n 扫描**（`packages/llamacpp/lib/server-i18n.test.js`）：`lib/` + `core/` 中每个 CJK 字符串
  字面量必须包在 `L()` 里或位于模块级标签表中；每条消息必须在 `lib/server-en.json` 有英文条目；
  英文条目不得含 CJK；HTTP 边界必须识别 `x-llamacpp-lang` / `?lang=`。
- 可发布包**无安装脚本**；`workspace:*` 只出现在 `suite`，由 `pack-release.mjs` 展开。

## 扩展方法

### 新增或修改路由

1. 在 `core/routes/registry.js` 增加路由（DSH 与独立适配器共用的唯一真源），保持
   `id`、`method`、`path`、`guard`（`read`/`action`/`none`）与 handler 名。
2. 分发与鉴权共享：`guard: 'action'` 路由受写入/启动开关约束；有风险写入沿用参数写入的一次性令牌模式。
3. 在 `core/core.js` 导出 handler；依赖通过 `createCore({ deps })` 注入，便于测试打桩。
4. 更新 `core/routes/registry.test.js`（路由数/guard）与 `packages/llamacpp/README.md`。

### 新增作业类型

作业运行器与落盘存储位于 `core/jobs/{runner,store}.js`；四种类型
（`download-llamacpp`、`build-llamacpp`、`install-payload`、`apply-update`）在 `core/core.js` 接线。
作业以子进程运行、日志流式写入 `<userDataDir>/jobs/<id>/`、取消时杀进程树，重启时扫描作业库恢复。
新类型在 `core/jobs/jobs.test.js` 补测试。

### 指标

`lib/metrics/prometheus.js`（解析 + 规范指标名）、`collect.js`（`collectLiveMetrics` 永不抛错，
不可用时返回 `unavailable: true`）、`overrides.js`（只读读取启动器的 `preset-overrides.json`）、
`store.js`（原子追加 JSONL、每模型 200 条、总量 20 MB、累计 rollup 行）、
`compare.js`（`params`/`model`/`build` 三视图）。改记录结构需同步
`buildMetricsRecord`、`compare.test.js` 与 `packages/llamacpp/README.md` 的 Metrics 章节。

### 安装/向导库

`lib/setup/`（`detect`、`toolchain`、`build`、`install-llamacpp`、`release`、`payload`、
`models`、`profile`、`router`、`state`）是纯 Node 模块，探针通过依赖注入，测试不依赖真实硬件。真机要点：

- Node 的 `spawn('cmd.exe', ...)` 默认会转义参数里的引号；命令行以 cmd 开头时必须传
  `windowsVerbatimArguments: true`，并把整条 `call "<vcvars64.bat>" >nul && cmake ...` 作为 `/c` 后的一个参数。
- `cudaArchitecture` 同时接受 `"12.0"`（compute capability）与 `"120"`（CMake token），`native` 返回 `null`。
- CUDA 构建配置为 `-G Ninja -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=<arch>`，
  产出的 `llama-server.exe` 与同目录 DLL 复制到 `<launcherRoot>`。

### UI / i18n

面板是单个 `client.js` 模块，仅使用宿主 React 与插件 HTTP API。文案全部走 `t('kNNN')`；
新键要同时加入中英词典（不要重排已有键）。`tools/extract-i18n.mjs` 可扫描裸 CJK 字面量
（`node tools/extract-i18n.mjs <file>`）；`--rewrite --out` 是一次性迁移辅助。

服务端文案走 `lib/msg.js` 的 `L()`：中文源文即词典键（占位符 `{0}`），英文译文在
`lib/server-en.json`。`L()` 从 `AsyncLocalStorage` 作用域读取请求语言，该作用域只在
`core/routes/dispatch.js` 设置一次（来自 `x-llamacpp-lang` 请求头或 `?lang=`）；客户端每次 API
调用都带上当前 UI 语言，切换语言后会重新拉取数据。作业处理函数按提交作业时的语言运行。新增
文案时用 `L("...")` 包住字面量并把同样的键加入 `server-en.json`，`lib/server-i18n.test.js`
会在两者不齐时失败。模块级标签表（`capabilities.js`、`TARGET_META`、`READ_ACTIONS`、`PORT_META`）
保留中文字符串，在请求时用 `localizeDeep()` / `L(meta.label)` 本地化。启动器自带的数据
（CLI stdout、模型备注、菜单标签、Router 级参数 help）按原样显示 —— 这是已记录的边界。

## 手工 DSH 验证

1. `node tools/pack-release.mjs --out <tmp>/release`
2. 用隔离的 `DSH_HOME` 与空的 `USERPROFILE`（或空 cwd），避免本机私人技能掩护了内置 provider 的证明。
3. `dsh plugin --profile web add file:<tmp>/release/kan-h-dsh-llamacpp-0.1.1.tgz`
   （测 shim 时再装 shim tarball；不要占用本机私有实例已在监听的端口）。
4. `dsh --profile web --dump-config` 能看到两行配置。
5. `dsh --profile web --no-open --port <空闲端口>`：面板菜单有“本地模型”；
   输入框 `/` 技能目录出现 `llama-cpp-windows-deployment`，来源为内置 provider。

## 发布清单

1. 按需独立升级各包版本（`suite` 依赖精确 `workspace:*`，打包时展开）。
2. 同步随包技能（`SKILL.md`、`README.md`、`CHANGELOG.md` 及载荷）。
3. `node tools/check-workspace.mjs && pnpm -r test && node tools/cleanroom-smoke.mjs`
4. `node tools/pack-release.mjs --out <dir>`；把 `release-manifest.json` 与 tarball 一起留存（sha256 与条目清单）。
5. 先发布 `@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`，再发布 `@kan-h/dsh-llamacpp-suite`。
   两个叶子包未上 npm 前，套件 tarball 无法离线安装（pnpm 会去 registry 找对应版本的子包）——
   此时直接安装两个叶子 tarball。

## 已知边界

- 启动器自身的输出（CLI stdout、启动器日志、文档正文、模型备注、注册表菜单标签、Router 级参数 help）
  保持启动器的语言；插件的界面文案与插件产生的消息是中英双语的（见 UI / i18n）。
- `lib/`、`core/` 下的 `*.test.js` 因 `files` 白名单列了整目录而会被打进 tarball。
- 三个插件包已发布到 npm（`@kan-h/*@0.1.1`，2026-12-17；初始 `0.1.0` 于 2026-12-16）；技能本身仍通过 Git 检出分发，
  并随 `@kan-h/dsh-llamacpp` 的 `skill/` 一起打包。
