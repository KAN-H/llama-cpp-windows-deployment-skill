# 任务票 — dsh-llamacpp suite v1

- **配套规格**：[spec.md](./spec.md)
- **状态**：待审（未动代码）
- **用法**：每票可独立验证；实现时一票一提交，不做跨票顺手改动。`blocks` 未清空前不开工。

## 进度

| 票 | 状态 | 证据 |
|---|---|---|
| T01 | **done** | `check-workspace` 红→绿 + 临时副本负向对照；`pnpm install` 解析三包 |
| T02 | **done** | 19 条路由声明式契约 + 全部 handler + 配置规范化；失败码映射与同源判定有测试 |
| T03 | **done** | 独立壳：token、401/403/404/405/413、19 条全部挂载 |
| T04 | **done** | DSH 适配器：默认 6 工具、`allowLaunch` 时 7 个、19 条 exact 路由、无 webServer 时仍可用 |
| T05 | **done** | 作业模型：状态机、单调进度、重启后 `interrupted`、同 kind 串行、取消（运行中/排队中）、id 防穿越 |
| T06 | **done** | 单一源 → 两种入口：DSH bundle 原样、standalone 由 `clients/panel/build.mjs` 生成（不改面板源码）；真机 8 视图截图 0 错误 |
| T07 | 未开始 | 面板文案仍是中文硬编码（677 条），词典化待做 |
| T08–T20 | 未开始 | — |

当前 **81 项 `node --test` 全绿**，`pnpm test`（含 workspace 不变量）退出 0。
真机取证：`ops/capture-evidence.mjs`（8 视图 + report.json）与 `ops/compose-gif.py`（动图）。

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
