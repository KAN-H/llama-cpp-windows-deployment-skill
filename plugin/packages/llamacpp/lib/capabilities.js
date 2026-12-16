/**
 * 能力映射表（唯一真源：`llama_hub.py` 的交互菜单 + `update_launchers.py --help`）。
 *
 * 面板的「设置 → 能力矩阵」直接渲染这两张表 —— 前端不自己编造"支持/不支持"。
 * 每条都写清楚：在本面板里怎么用（panel / split / menu / disabled / internal），
 * 以及不做的原因。改这里时同步 README §1.1 与 llm 启动器的真实菜单。
 *
 * 注意：本文件刻意与 lib/launcher.js 分开 —— launcher.js 的动作表是"能传给启动器的
 * 参数白名单"，测试会断言那里不出现 --write-docs / --tune-sweep 等禁用 flag；
 * 这里只是**描述**它们为什么不做，不是可执行的 argv。
 */

/**
 * `llama_hub.py:menu()` 的真实菜单（2026-12-01 核对：7 项 + 退出）。
 *
 * 历史：旧版是 11 项（含 8080/8084/8086/8081 四个单模型启动器与"向量/嵌入服务"）。
 * 启动器 v1.1.0 收敛为「唯一入口 = llama-hub.bat + models-config.bat（Router 8082）」，
 * 单模型启动器已归档删除，旧 8（参数调优）与旧 11（参数速调）合并成新 5。
 * 旧编号兼容映射：7 → 4、9 → 6、11 → 5（6 不映射，避免把「看指南」的老习惯送进文档页）。
 *
 * mode：panel=面板内直接做，split=部分直接做/部分去窗口，menu=只能去窗口，internal=面板不做。
 */
export const MENU_MAP = [
  {
    no: 1, id: 'update', title: '更新模型清单 / 同步启动器（先预览再确认）',
    mode: 'panel', where: 'ops', actions: ['check', 'apply'],
    note: '预览（--check，不写文件）→ 应用更新（--fix-moe --yes，二阶确认 + allowLauncherWrites）。--check 返回 exit 2 时说明扫描到新模型，应用时需 --accept-new（面板会提示）。',
  },
  {
    no: 2, id: 'launch-router', title: '启动 Router 模式 · 端口 8082 · ★推荐★',
    mode: 'panel', where: 'services',
    actions: ['launch:router', 'router:list', 'router:load', 'router:unload', 'router:wake', 'router-knob'],
    note: '新控制台窗口跑 models-config.bat；起来后**不需要重启**：「服务」视图的 Router 模型管理直接加载/切换/卸载/唤醒模型。'
      + '⚠️ 子实例状态有 loaded / sleeping / unloaded 三种，**sleeping 不是 unloaded**：'
      + '`--sleep-idle-seconds` 到点后进程还在、权重已释放，下一条请求会自动唤醒（实测约 24 s）；'
      + '对它调 /models/load 上游必回 400 "model is already running"，所以面板对 sleeping 只给「唤醒」不给「加载」。',
  },
  {
    no: 3, id: 'guide', title: '模型选择指南（该选哪个一看就懂）',
    mode: 'panel', where: 'models', actions: ['guide'],
    note: '面板「模型」视图顶部直接跑；完整文档在「文档」视图里看 MODELS.md。',
  },
  {
    no: 4, id: 'diagnose', title: '环境诊断（显卡/显存/端口/模型文件/草稿体检）',
    mode: 'panel', where: 'ops', actions: ['diagnose'],
    note: '直接跑（~3.5s），结果在结果面板里分段显示。旧编号 7 会自动映射到这里。',
  },
  {
    no: 5, id: 'tune', title: '参数调优中心（速调 / 审计 / 阶梯扫描 / 草稿校验）★',
    mode: 'split', where: 'params', actions: ['param-plan', 'param-apply', 'audit', 'audit-drafts', 'router-knob'],
    note: '6 个子项：1 速调（≈面板「参数」视图）、2 审计、3 n-cpu-moe 阶梯（占显存/分钟级 → 菜单窗口）、'
      + '4 草稿环境、5 MTP 逐个加载实测（→ 菜单窗口）、6 Router 级参数（= 面板「参数」视图顶部的 '
      + 'sleep-idle-seconds / load-mode 卡片）。旧编号 11 会自动进入速调。',
  },
  {
    no: 6, id: 'docs', title: '打开文档与 Web UI 地址',
    mode: 'panel', where: 'docs', actions: ['open:docs', 'open:models'],
    note: '「文档」视图：端口/WebUI 表 + launcher/docs 白名单文件在面板内查看 + 用系统程序打开。旧编号 9 会自动映射到这里。',
  },
  {
    no: 0, id: 'exit', title: '退出',
    mode: 'internal', where: 'ops', actions: [],
    note: '面板不需要"退出"：关掉菜单窗口即结束脚本；面板自己不持有启动器进程。',
  },
];

/** `update_launchers.py --help` 与 `llama_hub.py` 自带 flag 的全量映射。 */
export const FLAG_MAP = [
  { flag: '--check', kind: 'read', mode: 'panel', where: 'ops', note: '更新预览，不写任何文件。' },
  { flag: '--yes', kind: 'write', mode: 'panel', where: 'ops', note: '正式写入启动器（配合 --fix-moe），需 allowLauncherWrites + 二阶确认。' },
  { flag: '--fix-moe', kind: 'write', mode: 'panel', where: 'ops', note: '包含在「应用更新」里：-ngl → --n-cpu-moe、修陈旧值、去装饰性 --fit。' },
  { flag: '--accept-new', kind: 'write', mode: 'panel', where: 'ops', note: '--check 返回 exit 2 后，应用更新会提示接受扫描到的新模型。' },
  { flag: '--ini-diff', kind: 'read', mode: 'panel', where: 'ops', note: '只看 models-config.ini 段/键差异（只读）。' },
  { flag: '--audit', kind: 'read', mode: 'panel', where: 'ops', note: '显存与参数审计（exit 1 = 有发现，不是失败）。' },
  { flag: '--paths', kind: 'read', mode: 'panel', where: 'ops', note: '所有解析后的路径（只读自检）。' },
  { flag: '--audit-drafts', kind: 'read', mode: 'panel', where: 'ops', note: 'MTP 草稿静态审计（不加载模型，只读）。' },
  { flag: '--extract', kind: 'write', mode: 'menu', where: 'ops', note: '重新扫描磁盘重建 launcher-models.json；菜单第 1 项已覆盖，单列容易半扫描，只走菜单窗口。' },
  { flag: '--derive-params', kind: 'write', mode: 'menu', where: 'ops', note: '给磁盘上每个模型补默认参数（不覆盖已有值）；同属菜单第 1 项生态。' },
  { flag: '--fix-mmproj', kind: 'write', mode: 'menu', where: 'ops', note: '按磁盘实际文件修正 mmproj 引用；同属菜单第 1 项生态。' },
  { flag: '--fix-bodies', kind: 'write', mode: 'menu', where: 'ops', note: '修复启动器里的空行断行（FND-014）；同属菜单第 1 项生态。' },
  { flag: '--tune-sweep', kind: 'long', mode: 'menu', where: 'ops', note: 'n-cpu-moe 阶梯实测：占显存、分钟级、需先关服务 → 菜单窗口。' },
  { flag: '--reps', kind: 'long', mode: 'menu', where: 'ops', note: '配合 --tune-sweep 的重复次数。' },
  { flag: '--ctx', kind: 'long', mode: 'menu', where: 'ops', note: '配合 --tune-sweep 的实测上下文（-p N，成本高）。' },
  { flag: '--validate-drafts', kind: 'long', mode: 'menu', where: 'ops', note: '逐个加载 MTP 草稿实测（分钟级、占显存）→ 菜单窗口；只读版用 --audit-drafts。' },
  { flag: '--configured-only', kind: 'long', mode: 'menu', where: 'ops', note: '配合 --validate-drafts 只测 preset 里点名的组合。' },
  { flag: '--fast', kind: 'long', mode: 'menu', where: 'ops', note: '配合 --validate-drafts 只做元数据检查（不加载模型）。' },
  { flag: '--blacklist-drafts', kind: 'write', mode: 'menu', where: 'ops', note: '把校验失败的草稿写入 draft-blacklist.json（跟随 --validate-drafts）。' },
  { flag: '--no-scan', kind: 'internal', mode: 'disabled', where: 'ops', note: '按注册表原样渲染的回归测试开关，面板不提供。' },
  { flag: '--chat', kind: 'config', mode: 'disabled', where: 'settings', note: '模型目录；由启动器注册表记录，面板只读展示。' },
  { flag: '--audit-drafts-json', kind: 'read', mode: 'panel', where: 'ops', note: '（本插件新增的机器可读入口：--params-preview --json 之外不额外新增。）' },
  { flag: '--guide', kind: 'read', mode: 'panel', where: 'models', note: '模型选择指南表格。' },
  { flag: '--diagnose', kind: 'read', mode: 'panel', where: 'ops', note: '环境体检（exit 非零 = 有阻塞问题）。' },
  { flag: '--params-preview', kind: 'read', mode: 'panel', where: 'params', note: '参数表（面板用 --params-preview --json 拿结构化数据）。' },
  { flag: '--params', kind: 'interactive', mode: 'menu', where: 'params', note: '交互式参数编辑器；面板内改值走 --param-plan/--param-set，菜单窗口里也能改。' },
  { flag: '--param-plan', kind: 'read', mode: 'panel', where: 'params', note: '本插件驱动的预检命令：只校验不写文件。' },
  { flag: '--param-plan-unset', kind: 'read', mode: 'panel', where: 'params', note: '清除覆盖前的只读预检，不写文件。' },
  { flag: '--param-set', kind: 'write', mode: 'panel', where: 'params', note: '本插件驱动的写入命令：校验后写 preset-overrides.json（自动备份，需 --yes）。' },
  { flag: '--param-unset', kind: 'write', mode: 'panel', where: 'params', note: '清除某项本地覆盖、回退到全局值（需 --yes）。' },
  // ── Router 级参数（只能写 models-config.bat：CLI 参数优先级高于 ini 段） ──
  { flag: '--router-params', kind: 'read', mode: 'panel', where: 'params', note: '只读列出 Router 级参数（sleep-idle-seconds / load-mode）的当前值与 help；面板「参数」顶部卡片的数据源。' },
  { flag: '--router-plan', kind: 'read', mode: 'panel', where: 'params', note: 'Router 级改动预检：只校验不写文件。0 在这里就被拒（上游 --sleep-idle-seconds 不允许 0）。' },
  { flag: '--router-set', kind: 'write', mode: 'panel', where: 'params', note: '写入 models-config.bat 的单个 flag（字节级、保留 CRLF、只改一行、自动备份；需 --yes）。面板走两段式令牌 + bat sha 校验。' },
  { flag: '--allow-unsafe', kind: 'write', mode: 'panel', where: 'params', note: '兼容保留（2026-11-29 起无行为差异）：MTP/np 红线现在只告警不拒绝；面板另用「红色常显 + 连点两次确认」把关。' },
  { flag: '--json', kind: 'read', mode: 'panel', where: 'params', note: '机器可读输出；面板所有结构化读都走 --json。' },
  { flag: '--write-docs', kind: 'write', mode: 'disabled', where: 'docs', note: '刻意不提供：它会把硬编码 api-key 明文写进 launcher/docs/*.md（llama_hub.py:911/1089）。需要就在菜单窗口里自己跑。' },
  { flag: '--menu', kind: 'interactive', mode: 'panel', where: 'ops', note: '「打开 llama-hub 菜单窗口」= 真窗口，脚本自己的 pause/set /p 照常。' },
];

/** 侧栏/设置页用的能力开关说明（面板不写配置，只解释怎么开）。 */
export const CAPABILITY_NOTES = [
  {
    key: 'allowLaunch',
    title: '启动 / 切模型 / 唤醒 / 停止服务（allowLaunch）',
    effect: '关闭时：「启动」「选模型启动」「Router 加载/切换/卸载/唤醒」「停止服务」全部置灰，且不注册 llamacpp_launch 工具。',
    how: '在 profile 的 llamacpp 行 config 里写 allowLaunch: true，然后 dsh stop → dsh start。',
  },
  {
    key: 'allowLauncherWrites',
    title: '写启动器仓库（allowLauncherWrites）',
    effect: '关闭时：「应用更新（--yes）」「参数写入（preset-overrides.json）」与「Router 级参数写入（models-config.bat）」全部拒绝（403 + 原因）；预检不受影响。',
    how: '同上，写 allowLauncherWrites: true。写之前启动器会在 launcher/backup 留备份。',
  },
  {
    key: 'allowParamWrites',
    title: '写参数（preset-overrides.json / models-config.bat）',
    effect: '与 allowLauncherWrites 联动：它关闭时预检仍可用，写入被拒。',
    how: '面板不单独引入新开关，避免出现"能写参数却不能重建"的半开状态。',
  },
];

/** 启动器语义边界（面板里明确写出来，避免用户以为按钮坏了）。 */
export const BOUNDARIES = [
  { title: '停止只终止"校验通过"的 llama-server', detail: '先查端口 LISTEN 进程，四项全匹配（进程名 llama-server.exe / 可执行路径 = launcherRoot\\llama-server.exe / 命令行含 --port N / 该端口确实在监听）才 taskkill 该 PID 进程树；不按进程名杀、不按端口盲杀、不用 os.kill(pid,0)。控制台窗口可能停在 pause，关掉即可。' },
  { title: 'Router 读模型列表/加载/卸载/唤醒需要 API key', detail: 'router 用 --api-key 启动；key 从 DSH credentials 服务（名字 = routerApiKeyEnv，默认 LOCAL_LLM_8082_API_KEY）或进程环境变量解析，只进请求头，永远不进入返回值/日志/错误串。' },
  {
    title: '「唤醒」= 一条最小推理请求，会消耗 1 个 token',
    detail: 'sleeping 的模型不能靠 /models/load 唤醒（上游 is_running() 含 SLEEPING，必回 400 "model is already running"）；'
      + '面板的「唤醒」发的是 POST /v1/chat/completions（messages 一个字符 + max_tokens:1 + stream:false），实测约 24 s。'
      + '只记录耗时与用量数字，不记录 prompt/响应正文；只在用户显式点击时发生，不做后台自动轮询拉起（那会和 sleep-idle 打架）。',
  },
  { title: '不探测需鉴权的其它端点', detail: '除 router 管理需要的 /v1/models、/models/load、/models/unload、/v1/chat/completions（唤醒用，本机回环）外，不碰 /props、/metrics 等；无 key 探测会在 router 日志里刷 unauthorized。' },
  { title: '不调 --write-docs', detail: '它会把硬编码 api-key 明文写进 launcher/docs/*.md。' },
  { title: '不改数据库/不写其它文件', detail: '写入只有四条：--fix-moe --yes（应用更新）、--param-set/--param-unset（preset-overrides.json，先备份）、--router-set（models-config.bat，先备份）、以及系统默认程序打开文件夹（open）。' },
  { title: '菜单项启动 = 喂给脚本自己的菜单', detail: '面板只把"第 N 项"通过 stdin 交给 .bat 的 set /p，脚本的检查/横幅/参数/pause 全部照跑；插件不在 JS 里重建 llama-server 命令行。' },
  { title: 'Router 级参数改完必须重启 Router', detail: '这些参数是 llama-server 的 CLI flag，只有重启进程才生效；面板只负责把值写进 models-config.bat，不会替你重启（避免在推理中途把服务掐掉）。' },
];
