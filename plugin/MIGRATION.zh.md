# 迁移到插件套件

[English](./MIGRATION.md) | 中文

套件是增量式的：它就地读取现有启动器目录、`models-config.ini`、Router 与模型文件。
迁移**不会**搬动模型、改写启动器脚本，也不会改变正在运行部署的端口。

## 开始之前

- 备份你的 DSH profile 文件（尤其是纳入了版本管理或手改过的 `cordis.patch.yml`）。
  套件本身无需手改该文件；但若你以前为旧 `dsh-llamacpp` 插件写过自定义行，动它之前先留副本。
- 记下 `launcherRoot`（含 `llama-hub.bat` 与 `launcher/` 的目录）、模型目录和正在使用的端口。
  默认端口与技能标准布局一致：Router `8082`、shim 状态 `8090`。
- 决定要开哪些开关。两个开关默认**关闭**：`allowLaunch`（启动/停止/切换，占用显存）与
  `allowLauncherWrites`（参数/更新写入，先备份）。只读面板两个都不用开。

## 1. 从私人/手写的 DSH 插件行迁移

如果 `cordis.patch.yml` 里已挂着旧的 llama.cpp 自定义插件：

1. 先停止该 profile 的 DSH。
2. 删除或注释旧行（指向私人插件的 `- id:` 块）。不要保留两个相同 `id` 的行。
3. 把套件装进同一个 profile：

   ```sh
   # 直接从 npm 安装（已发布 0.1.0；早于 2026-12-17 的服务端英文文案，需要这些改动请打源码 tarball）：
   dsh plugin --profile web add @kan-h/dsh-llamacpp-suite
   # 或安装本地打包的 tarball：
   dsh plugin --profile web add file:<release-dir>/kan-h-dsh-llamacpp-0.1.0.tgz
   dsh plugin --profile web add file:<release-dir>/kan-h-dsh-local-llm-shim-0.1.0.tgz
   ```

   `dsh plugin add` 会自动把新依赖并入 `dsh.profile.bundles`；用
   `dsh --profile web --dump-config` 确认 `llamacpp` 行（以及装了 shim 时的 `local-llm-shim`）只出现一次。
4. 在 profile 的 `cordis.patch.yml` 配置该行（包的 `cordis.patch.yml` 列出了所有键）：填写 `launcherRoot`、
   保持默认端口，只在确实需要时打开 `allowLaunch` / `allowLauncherWrites`。
5. 重启 DSH，打开“本地模型”面板。概览应显示原来的 Router 与模型。若首次打开缺少组件会自动进入向导，
   此时直接退出即可 —— 既有部署不需要跑向导。

shim 插件保持模型 id `local-auto`；若私人部署用过别的别名，把客户端指向 `local-auto` 或调整 shim 配置
（`packages/local-llm-shim/cordis.patch.yml`）。shim 端口必须空闲 —— 不要在与正在运行的私人实例相同的端口上再起一个 shim。

## 2. 从纯独立技能迁移（尚未装 DSH 插件）

磁盘上无需迁移：套件挂载的是同一个启动器 CLI 与 `models-config.ini`。三种等价选择：

- **继续只用技能**：把 `plugin/packages/llamacpp/skill/`（或仓库根载荷）复制到 agent 技能目录，命名为
  `llama-cpp-windows-deployment`，不用插件也不用 DSH。
- **加独立 Web UI**：`node node_modules/@kan-h/dsh-llamacpp/bin/serve.mjs --root <launcherRoot>
  --allow-writes --allow-launch --data-dir <userDataDir>`，不碰 DSH。
- **加 DSH 面板**：按上面安装 tarball。向导的“DSH profile 追加”步骤可以替你写入 `cordis.patch.yml`
  （先 dry-run、`.backups/` 备份、回读校验、失败回滚）—— 只在 profile 没有冲突行时使用。

## 3. 让向导追加 profile 行

向导步骤（`POST /api/dsh-llamacpp/setup/profile-append`）只向 `- insert:` 下追加；若存在冲突行（`profile_conflict`）
或文件在 dry-run 后被改动（`profile_changed`）则拒绝执行。它把旧文件备份到 `.backups/`，报告成功前回读校验；
校验失败自动还原备份（`profile_verify_failed` → 502）。全新 profile 很安全；已有自定义内容的 profile 建议按第 1 节手改。

## 4. 回退 / 回滚

- **profile 回滚**：恢复你备份的 `cordis.patch.yml` 或 `.backups/` 下最新副本；从 profile 的
  `node_modules` / `package.json` 移除 `@kan-h/dsh-llamacpp`、`@kan-h/dsh-local-llm-shim`、
  `@kan-h/dsh-llamacpp-suite`（或换新 profile：`dsh --profile <new> ...`）。
- **写入回滚**：参数写入与载荷安装都是先备份再覆盖。参数写入后重建失败时，apply 流程用
  `llama_hub.py --param-restore` 加双哈希校验（`--expected-sha` 与备份哈希）自动回滚；
  备份文件仍留在启动器的备份目录，可手工恢复。安装记录（`<userDataDir>/install-record.json`）
  保存已放置文件及其哈希，可区分原有文件与安装文件。
- **卸载**：从 profile 移除插件；删除 `<userDataDir>`（`jobs/`、`metrics.jsonl`、`install-record.json`、
  `smoke.json`、`router.json`、`panel.log`）即可清除插件状态。模型文件、启动器目录与 `models-config.ini`
  默认位于 `<launcherRoot>`，除你手动删除外不会被改动。

## 兼容性说明

- 原有 19 条 HTTP 旧路由语义不变；新路由都是 `/api/dsh-llamacpp/...` 下的增量路由。原有工具名
  （`llamacpp_launch`、`llamacpp_router`、`llamacpp_params` 等）保留，仍受同样的能力开关约束。
- 套件**不会**运行 `llama_hub.py --write-docs`（会把明文 API key 写进 `launcher/docs/*.md`），也绝不打印 API key。
- 停止服务必须验证属主（进程名、路径、`--port` 与实际监听端口）；套件不会仅凭进程名或端口就杀进程。
- 新安装的数据目录默认值只是位置变化（`<launcherRoot>/.llamacpp-panel`）；需要沿用旧路径可传 `--data-dir` / `userDataDir`。
