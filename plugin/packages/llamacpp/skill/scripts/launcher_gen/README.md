# launcher_gen — 启动器生成器

把 `launcher-models.json`（注册表）＋ `preset-overrides.json`（参数）
渲染成 3 个菜单启动器 `.bat` 和 `models-config.ini`。

```
update_launchers.py    生成器（纯标准库）：扫描 → 渲染 → 校验
llama_hub.py           交互式门面：菜单 / --guide / --diagnose / --write-docs
update-launchers.bat   非交互包装（转发 %* 给 update_launchers.py）
llama-hub.bat          门面包装
```

纯标准库。**刻意不含任何本机路径** —— 见下面的两个环境变量。

> `_sanitize_hub.py`（一次性清除硬编码 key 的维护脚本）**不在发布载荷里**：它被
> `.gitignore` 排除，只留在维护者本地。旧版 README 把它列在文件清单里，会让读者以为
> 装完就有这个文件。

---

## 1. 两个环境变量

| 变量 | 含义 | 解析顺序 |
|---|---|---|
| `LAUNCHER_DIR` | **数据目录**：`launcher-models.json`、`preset-overrides.json`、`model-profiles.json`、`backup/`、`docs/` | 环境变量 → 本文件所在目录（默认） |
| `CHAT_DIR` | **模型目录**（扫描对象） | `--chat` → 环境变量 → 注册表里记的 `chat_dir` → **报错退出 2** |

```powershell
$env:LAUNCHER_DIR = '<launcher-dir>'
$env:CHAT_DIR     = '<models-dir>'
python update_launchers.py --check
```

> **为什么 `CHAT_DIR` 没有内置默认值**：模型目录是机器属性，不是工具属性。
> 旧版把**模型目录**写死在源码里，于是工具只在这一台机器上说得通。
> 现在缺参时它会明确告诉你，而不是猜一个路径。
>
> **注册表回退不算“猜”**：那是某次 `--extract` 明确给过的值 ——
> 让**既有部署**不设任何环境变量也能继续运行；**全新机器**（尚无注册表）则
> 必须给出 `--chat` 或 `CHAT_DIR`，否则报错退出 2。
> 当前实际解析到的值可用 `llama-hub.bat --paths` 查看。
>
> **`LAUNCHER_DIR` 的默认值是"本文件所在目录"**，所以把工具放在 `launcher\` 里
> 原地运行**行为完全不变** —— 迁移没有破坏任何现有安装。

---

## 2. 数据文件各自是什么

| 文件 | 角色 | 缺失时 |
|---|---|---|
| `launcher-models.json` | **注册表**：3 个启动器的模板 + 每个模型的菜单条目 | `--extract` 重建；其余命令报错退出 |
| `preset-overrides.json` | **唯一参数事实源**：每个模型的调参与实测记录 | 取内置骨架 |
| `model-profiles.json` | 参数知识库（含 `moe` 块） | **回退到技能自带的 `references/assets/model-profiles.json`**；两处都没有才返回 `[]` |
| `draft-blacklist.json` / `draft-health.json` | MTP 草稿实测结论与黑名单 | 视为空 |
| `.llama-server-keys.json` | ⚠️ **名字有误导** —— 它是 **332 个 CLI 参数名的白名单**，不是密钥库 | 跳过参数名校验 |

### 2.1 分片模型与 arch 硬门（2026-12-05 修正）

- `scan_chat()` 只把 `-00001-of-NNNNN.gguf` 当模型入口，其余 `-00002-of-...` 进 `shards`。
  旧版把每一片都当模型，于是 Qwen4 这类「shard 2 = engram」的 checkpoint 会生成**两个同名段**，
  第二个指向一个单独加载不起来的文件。
- profile 带 `arch` 参数时是**硬门**：arch 不一致的 profile 直接丢弃，避免 qwen4exp 继承
  qwen35moe 的 `n-cpu-moe`。不传 `arch` 调用时行为不变（向后兼容）。
- `model-profiles.json` 解析顺序：`LAUNCHER_DIR/model-profiles.json` → 技能自带
  `references/assets/model-profiles.json` → 空。技能里不需要再手工复制一份。
- 回归闸门：[`../tests/test_scan_shards.py`](../tests/test_scan_shards.py)（含上面三条）。

---

## 3. ★ 冷启动（全新机器）

**实测评注：`--extract` 是从"既有的启动器 `.bat`"反推注册表的**，
所以它要求机器上**至少已经有一个菜单形态的 `.bat`**。全新机器没有，
于是这条引导链是**循环**的 —— 这正是本项目要消除的那类问题。

### 3.1 可用的引导链（已实测走通）

技能自带的 `references/assets/` 里有现成模板，**其中"菜单形态"的那些可以直接当种子**：

```powershell
# 1. 建目录，放入两个脚本
mkdir <launcher-dir>; cd <launcher-dir>
copy <skill>\scripts\launcher_gen\*.py .

# 2. 用技能模板当种子 —— 注意文件名必须匹配生成器的 SPECS
copy <skill>\references\assets\gemma4-menu-scripts.bat         start-Gemma4-Launcher.bat
copy <skill>\references\assets\start-CPU-Toolcall-Launcher.bat start-CPU-Toolcall-Launcher.bat

# 3. 从种子反推注册表
$env:LAUNCHER_DIR = $PWD; $env:CHAT_DIR = '<models-dir>'
python update_launchers.py --extract
#   [OK] extracted start-Gemma4-Launcher.bat  (9)
#   [OK] extracted start-CPU-Toolcall-Launcher.bat  (8)
#   [OK] registry written: launcher-models.json

# 4. 干跑：扫描 + 渲染差异。磁盘上有新模型时退出码 2，只列候选、不写文件（DEC-001）
python update_launchers.py --check

# 5. 确认新模型并应用：--accept-new 同意候选，--yes 跳过交互确认
python update_launchers.py --accept-new --yes
#   会写 preset-overrides.json / models-config.ini / 启动器，并生成 backup/
```

> ⚠️ 第 4 步的 **exit 2 不是错误**：`--derive-params`、`--check`、以及**不带 `--accept-new`
> 的 `--yes`** 遇到磁盘上的新模型都只打印候选并退出 2（"NEW model(s) found ... confirmation
> required"），**不写任何文件**；带上 `--accept-new --yes` 才会落盘。
> （2026-12-14 在干净 Windows 11 家庭版 VM 实测：前三条均 exit 2，`--accept-new --yes` exit 0 并生成
> `models-config.ini`、`preset-overrides.json` 和更新后的 `start-CPU-Toolcall-Launcher.bat`。）

> ⚠️ 第 2 步的**文件名必须精确匹配**，它们在源码里是常量：
> `start-Gemma4-Launcher.bat` / `start-Qwen-Launcher.bat` / `start-CPU-Toolcall-Launcher.bat`。
> 名字不对就是"文件不存在"。

### 3.2 ⚠️ 不是每个技能模板都能当种子

| 模板 | 形态 | 可作种子 |
|---|---|---|
| `gemma4-menu-scripts.bat` | 有 `goto :menu`、`:menu`、`set /p c=`、`:RUN_*` | ✅ 实测提取 9 条 |
| `start-CPU-Toolcall-Launcher.bat` | 同上 | ✅ 实测提取 8 条 |
| **`qwen-scripts.bat`** | **只有 `goto :eof`，没有菜单循环** —— 它是"顺序跑三套配置"的脚本 | ❌ **`no 'goto :menu' found`** |

提取器需要三件东西，缺一即拒：

1. **至少一个** `set "VAR=%CHAT%\...\xxx.gguf"` 形式的模型路径变量（起始锚点）
2. **`goto :menu`**（菜单区结束位置）
3. 菜单区的 `set /p c=` 与 `if "%c%"=="N" goto RUN_x` 结构

`qwen-scripts.bat` 缺第 2 条。**要给它做种子，得先把它改造成菜单形态**，
或干脆手工写一个最小的菜单 `.bat`（照抄 `gemma4-menu-scripts.bat` 的骨架即可）。

### 3.3 注册表结构（给手工编写者）

```jsonc
{
  "version": 1,
  "chat_dir": "<models-dir>",
  "mtp_dir_name": "gemma4_mtp",
  "family": { "gemma": "gemma4", "qwen": "qwen", "lfm": "cpu", "default": "qwen" },
  "launchers": {
    "gemma4": {
      "script": "start-Gemma4-Launcher.bat",
      "encoding": "gbk",              // cpu 用 "ascii"；gbk 是 ASCII 的超集
      "head": "...",                  // 第一个模型变量之前的全部内容（\r\n 连接）
      "menu_open": "...", "menu_lines": "...", "item_tpl": "...",
      "dispatch_tpl": "...", "prompt_tpl": "...",
      "exit_line_tpl": "...", "exit_dispatch_tpl": "...",
      "post_dispatch": "...", "trailing_newline": true,
      "entries": [
        {
          "label": "12B-QAT [Q4_K_XL] 260K 裸跑 (+mmproj) [推荐 Agent]",
          "item_tpl": "echo  {N}) {LABEL}",
          "goto": "RUN_12B",
          "banner": [""],
          "body": "...",              // 该菜单项的完整批处理正文
          "dirs": ["gemma-4-12B-it-qat-UD-Q4_K_XL"],
          "drafts": [],
          "auto": false
        }
      ]
    }
  }
}
```

**`head` / `menu_*` / `*_tpl` 都是"从既有 .bat 里原样抠出来的结构"** ——
所以最省事的做法永远是：**先有一个能跑的菜单 `.bat`，再 `--extract`**，
而不是从零手写这份 JSON。

---

## 4. 常用命令

| 命令 | 作用 |
|---|---|
| `--paths` | 打印每个数据文件解析到哪、是否存在（排查环境变量用） |
| `--check` | **干跑**：渲染结果写到 `backup/preview/`，不动线上文件 |
| `--yes` | 应用（每次覆盖前自动备份到 `backup/`） |
| `--extract` | 从既有 `.bat` 重建注册表 |
| `--derive-params` | 为磁盘上每个模型补 `preset-overrides.json` 条目（不覆盖已有值） |
| `--ini-diff` | 只看 preset 相对 `models-config.ini` 的变化（只读） |
| `--audit` | 检查注册表 ↔ `model-profiles.json` 一致性 + 显存 |
| `--audit-drafts` / `--validate-drafts` | MTP 草稿健康度（后者会真加载模型） |
| `--tune-sweep` | `n-cpu-moe` 阶梯实测 |
| `--fix-mmproj` | 把静态 mmproj 引用同步为磁盘上最新的 |
| `--fix-bodies` | 修 `^` 续行里的空行（cmd 会静默丢参数） |
| `--fix-moe` | 修与 `preset-overrides.json` 不一致的 MoE 菜单项 |
| `--no-scan` | 不扫描磁盘，逐字渲染注册表（**回归模式**，总是写预览） |
| `--arch-probe <dir>` | **只读**探针：读一个模型目录的 GGUF 头 + 张量表，打印 arch / 层数 / 专家数 / 分片 / engram / 内嵌 MTP / 命中的 profile 及其 required 参数。**不需要注册表**，新机器接第一个模型时就能用 |
| `--add-model <dir>` | 按探针结果往 `preset-overrides.json` 写一条 **AUTO 布局**条目（不写 `n-cpu-moe` / `n-gpu-layers` / `-ot`）；不加 `--yes` 只预览，已存在的键不覆盖 |
| `--minimal` | 配合 `--add-model`：保持最小条目（未实测的 arch 本来就写 AUTO，此项显式声明意图） |

### 4.1 `llama-hub.py` 的参数接口（面板与自动化用）

`update_launchers.py` 负责生成物，`llama_hub.py` 负责参数。面板不复制任何校验规则，
全部走这几条：

| 命令 | 作用 |
|---|---|
| `--params-preview --json` | 打印每个模型的可调项、有效值与上限（只读） |
| `--param-plan <DIR> <KEY> <VALUE> --json` | 只校验一项改动，不写文件 |
| `--param-plan-unset <DIR> <KEY> --json` | 只校验清除一项本地覆盖 |
| `--param-set <DIR> <KEY> <VALUE> --json --yes [--expected-sha SHA]` | 校验并写入（先备份） |
| `--param-unset <DIR> <KEY> --json --yes [--expected-sha SHA]` | 清除本地覆盖 |
| `--param-restore <BACKUP> --expected-sha SHA --backup-sha SHA --json --yes` | 回滚到某次写入前的备份 |

写入与回滚都在**同一个跨进程锁**（`.preset-overrides.lock`）内完成：

- `--expected-sha` 是预检时看到的文件哈希，变了就拒绝写（`file_changed`）；
- `--param-restore` 同时校验**写后哈希**（当前文件）与**备份哈希**（备份内容），
  任一不符即拒绝覆盖，因此失败回滚不会抹掉期间别的进程写进去的改动
  （`file_changed` / `backup_changed`）；
- 回滚前把当前文件另存为一份取证备份，mtime 还原成备份的 mtime，
  避免"内容一样却被判成待重建"。

`--param-restore` 只接受 `backup/preset-overrides.json.bak-<YYYYMMDD-HHMMSS>[-N]`
这种自家命名，路径穿越一律 `bad_backup_path`。

### 4.2 冷启动（全新机器）

注册表里还没有任何启动器定义时，生成器会明确说"这是冷启动"而不是抛
`KeyError: 'launchers'`。引导顺序：

1. 把至少一个模板（`references/assets/start-CPU-Toolcall-Launcher.bat` 不需要 GPU）
   复制进 `launcher/`；
2. `python update_launchers.py --extract` —— 缺哪个模板就跳过哪个并提示，
   一个都没有才报错退出；
3. 之后再 `--fix-moe --yes` 让生成器补菜单项与 `models-config.ini`。

新模型的 family 找不到对应启动器时（例如只有 CPU 启动器却扫到 Qwen 模型），
生成器会回落到注册表的 `default`，并在日志里写明落到了哪个启动器，
而不是抛 `KeyError: 'qwen'`。

---

## 5. 回归模式 —— 改生成器时的第一道防线

```powershell
python update_launchers.py --no-scan     # 总是渲染，总是写 backup/preview/
```

它**跳过磁盘扫描**、逐字渲染注册表，因此输出是**确定的**。
拿改动前后的两次输出做逐字节对比，就能判断改动是否影响渲染 ——
不需要真实模型，也不会碰线上文件。本次迁移就是用这个方法验证的
（3 个 `.bat` 逐字节相同）。
