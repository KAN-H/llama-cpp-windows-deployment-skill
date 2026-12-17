/**
 * 启动器调用层（P5 v2 → v3 操作化）。
 *
 * 两层能力：
 *   1. **只读命令**：`--diagnose / --audit / --guide / --params-preview / --paths / --check`
 *      直接跑、捕获输出、超时截断、脱敏。全文件无 `input()`，可无 TTY 运行。
 *   2. **启动服务**：和 `llama_hub.py` 的 `start_bat()` 用**同一种机制** ——
 *      `start "" "<bat>"`，即在新控制台窗口里跑启动脚本。
 *      这一点很关键：脚本结尾有 `pause`、gemma4/qwen/cpu 内部还有 `set /p` 菜单，
 *      但我们**不捕获 stdio**，所以它们在自己的窗口里正常交互、正常暂停；
 *      关掉那个窗口 = 停止服务（与直接用 llama-hub.bat 完全一致）。
 *
 * 因此本插件**没有** stop：进程不在我们手里（`start` 起的窗口独立），
 * 按进程名/pid 去杀是 Windows 上明令禁止的做法（会误杀、会广播 Ctrl+C）。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redact } from './redact.js';
import { L } from './msg.js';

/**
 * 可启动的目标：与 `llama_hub.py` 的 `LAUNCHERS` 键名、端口、脚本一一对应。
 *
 * ⚠️ 2026-12-02：启动器已收敛为「唯一入口 = llama-hub.bat + models-config.bat」，
 * 8080/8081/8084/8086 的单模型启动器与向量服务脚本**已被删除**。
 * 但这里**刻意保留 5 个键**，不删：
 *   1) 删键会改 `cfg.ports` 与动作名的形状，等于改契约（test-llamacpp/test-panel 都有逐字断言）；
 *   2) 用户把脚本放回 `launcher/` 就自动复活，插件不需要跟着改。
 * "这个目标现在能不能用"由 `targetAvailable()` 按**文件是否存在**判断，不信任何硬编码结论。
 */
export const LAUNCH_TARGETS = ['router', 'gemma4', 'qwen', 'cpu', 'embed'];

/**
 * 目标元数据（端口/展示名/脚本/是否交互）。
 * 脚本路径相对 `launcherRoot`；端口与 `llama_hub.py:PORTS` 一致。
 * `interactive` 描述**脚本本身**有没有菜单，与"脚本是否还存在"无关。
 */
export const TARGET_META = {
  router: { port: 8082, label: 'Router 多模型统一入口（推荐）', bat: path.join('launcher', 'models-config.bat'), interactive: false },
  gemma4: { port: 8080, label: 'Gemma4 菜单启动器', bat: path.join('launcher', 'start-Gemma4-Launcher.bat'), interactive: true },
  qwen: { port: 8084, label: 'Qwen 菜单启动器', bat: path.join('launcher', 'start-Qwen-Launcher.bat'), interactive: true },
  cpu: { port: 8086, label: '纯 CPU 工具调用', bat: path.join('launcher', 'start-CPU-Toolcall-Launcher.bat'), interactive: true },
  embed: { port: 8081, label: '向量 / 嵌入服务', bat: path.join('launcher', 'start-embedding.bat'), interactive: false },
};

/**
 * 某个启动目标的脚本是否真的存在（= 现在能不能启动它）。
 *
 * 为什么用文件存在性而不是读启动器的 PORTS：这是**客观事实**，不是业务决策。
 * 插件只报告"脚本不存在"，不判断"用户废弃了 8080"；脚本放回来就自动变回可用。
 * 路径解析失败 / root 未知时返回 `true`（fail-open 到原行为，绝不因为探测不到就禁掉能力）。
 *
 * @param {string} root resolveLauncherRoot().root
 * @param {string} target LAUNCH_TARGETS 之一
 * @returns {boolean}
 */
export function targetAvailable(root, target) {
  const meta = TARGET_META[target];
  if (!meta) return false;
  if (!root) return true; // root 没解析出来：交给调用方原来的报错路径，不要在这里禁能力
  try {
    return fs.existsSync(path.resolve(root, meta.bat));
  } catch {
    return true;
  }
}

/** 所有目标的可用性快照：`{ router: true, gemma4: false, … }`。 */
export function targetAvailability(root) {
  const out = {};
  for (const key of LAUNCH_TARGETS) out[key] = targetAvailable(root, key);
  return out;
}

/** 只读命令：动作 → { args, kind, title, note }。kind 决定退出码怎么解释。
 *  json: true 表示启动器输出是机器可读 JSON（面板直接吃结构化数据，不做文本解析）。 */
export const READ_ACTIONS = {
  diagnose: { args: ['--diagnose'], kind: 'findings', title: '环境诊断', note: '显卡/显存/端口/模型文件体检；exit 非零 = 有阻塞问题' },
  audit: { args: ['--audit'], kind: 'findings', title: '显存与参数审计', note: '逐模型估算显存；exit 非零 = 有发现，不是失败' },
  guide: { args: ['--guide'], kind: 'ok', title: '模型选择指南', note: '该选哪个模型；完整文档 launcher/docs/MODELS.md' },
  'params-preview': { args: ['--params-preview'], kind: 'ok', title: '参数速调表', note: '当前上下文 / MoE 卸载 / KV 量化 + 显存预估（只读）' },
  'params-json': { args: ['--params-preview', '--json'], kind: 'ok', title: '参数速调表（结构化）', note: '逐模型参数 + 显存预估 + 实测 tps（机器可读；不写任何文件）', json: true },
  paths: { args: ['--paths'], kind: 'ok', title: '路径自检', note: '所有解析后的路径（模型目录 / ini / 启动器）' },
  check: { args: ['--check'], kind: 'check', title: '更新预览（--check）', note: '只预览差异，不改任何文件；exit 2 = 有新模型待确认' },
  'ini-diff': { args: ['--ini-diff'], kind: 'ok', title: 'ini 变更预览', note: '只看 models-config.ini 的段/键差异（不写文件）' },
  'audit-drafts': { args: ['--audit-drafts'], kind: 'ok', title: 'MTP 草稿静态审计', note: '草稿配对矩阵 / 孤儿引用 / 命名陷阱（不加载模型）' },
};

/** 写入动作：会改启动器仓库里的生成物（launcher/backup 里会留备份）。 */
export const WRITE_ACTIONS = {
  // kind 'apply' 只为把退出码翻译成人话：exit 2 = 撞上了"新模型待确认"闸门
  // （--fix-moe --yes 不带 --accept-new 时，update_launchers.py 会在写任何文件前中止）。
  apply: { args: ['--fix-moe', '--yes'], kind: 'apply', title: '应用更新（--yes）', note: '正式写入启动器与 models-config.ini' },
};

export function incompatibleLauncherOption(result, options) {
  if (result.exitCode !== 2 || result.timedOut || result.truncated) return null;
  const match = String(result.text || '').match(/(?:^|\n)[^\n]*error:\s*unrecognized arguments:\s*([^\n]*)/i);
  if (!match) return null;
  const rejected = new Set(match[1].trim().split(/\s+/));
  const option = options.find((value) => rejected.has(value));
  return option
    ? { code: 'launcher_contract_old', error: L("启动器版本过旧或不兼容：不支持 {0}。请安装支持结构化参数接口的启动器载荷。", [option]) }
    : null;
}

/** 单次命令输出缓冲上限（字符），防止异常输出把内存吃满。 */
const HARD_OUTPUT_CAP = 4 * 1024 * 1024;

/** 关掉 cmd.exe「在当前目录里找可执行文件」的那个 Windows 环境变量（小写，Windows 变量名不区分大小写）。 */
const NO_DEFAULT_CWD_EXE_VAR = 'nodefaultcurrentdirectoryinexepath';

/**
 * 造一份给子进程用的环境变量：**摘掉 `NoDefaultCurrentDirectoryInExePath`**，再叠加 `overrides`。
 *
 * 为什么必须摘（2026-11-22 实测根因）：DSH 的 CLI 进程（`node --import tsx/esm apps/cli/src/bin.ts web`）
 * 环境里带着 `NoDefaultCurrentDirectoryInExePath=1`，会被整棵进程树继承。cmd.exe 一旦看到它，
 * **不再把当前目录当可执行文件搜索路径**。而本机启动脚本的写法是
 * `cd /d <llama.cpp>` + 裸名 `llama-server.exe`（双击时完全正常），于是从插件里
 * `start "" "<bat>"` 弹出来的那个控制台里就变成
 * `'llama-server.exe' 不是内部或外部命令`（cmd 退出码 9009）—— 8082 Router 起不来的就是这个。
 *
 * 面板要复现的是"用户双击 .bat"的语义，所以这里把变量摘掉；子进程 cwd 仍然是 `launcherRoot`
 * （.bat 自己还会 `cd /d`），因此可执行文件的搜索面并没有扩大——只是恢复双击时的默认行为。
 *
 * @param {Record<string, string>} [overrides] 额外要设/覆盖的变量
 * @returns {Record<string, string>} 新对象（不改 `process.env`）
 */
export function childEnv(overrides) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === NO_DEFAULT_CWD_EXE_VAR) delete env[key];
  }
  return overrides ? { ...env, ...overrides } : env;
}

/**
 * 解析启动器根目录。
 * @param {string} raw 配置值（可为空）
 * @returns {{ root: string, rootExists: boolean, source: string, reason?: string }}
 */
export function resolveLauncherRoot(raw) {
  const fromConfig = typeof raw === 'string' ? raw.trim() : '';
  const fromEnv = String(process.env.LLAMACPP_ROOT || '').trim();
  const value = fromConfig || fromEnv;
  const source = fromConfig ? 'config' : fromEnv ? 'env:LLAMACPP_ROOT' : 'unset';
  if (!value) {
    return {
      root: '',
      rootExists: false,
      source,
      reason: L("未配置 launcherRoot（llama.cpp 启动器仓库根）。见 README「配置」：在 profile 的 llamacpp 行 config 里写 launcherRoot，或设置 LLAMACPP_ROOT 环境变量。"),
    };
  }
  const root = path.resolve(value.replace(/^["']|["']$/g, ''));
  return { root, rootExists: fs.existsSync(root), source, reason: fs.existsSync(root) ? undefined : L("launcherRoot 不存在：{0}", [root]) };
}

/**
 * 探测 python 解释器：配置 > 启动器自带 .venv > PATH。
 * 与 `llama-hub.bat` 的选择顺序一致（脚本只依赖标准库，所以 .venv 不是必须的）。
 * @param {{ root: string, pythonPath?: string }} options
 * @returns {{ path: string, source: 'config'|'venv'|'PATH', exists: boolean }}
 */
export function resolvePython({ root, pythonPath }) {
  const configured = typeof pythonPath === 'string' ? pythonPath.trim() : '';
  if (configured) {
    const resolved = path.resolve(configured.replace(/^["']|["']$/g, ''));
    return { path: resolved, source: 'config', exists: fs.existsSync(resolved) };
  }
  if (root) {
    const candidates = process.platform === 'win32'
      ? [path.join(root, '.venv', 'Scripts', 'python.exe')]
      : [path.join(root, '.venv', 'bin', 'python3'), path.join(root, '.venv', 'bin', 'python')];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return { path: candidate, source: 'venv', exists: true };
    }
  }
  return { path: process.platform === 'win32' ? 'python' : 'python3', source: 'PATH', exists: true };
}

/**
 * 跑一条 llama_hub 命令（只读动作与 --yes 共用）。
 * @param {object} options
 * @param {string} options.root
 * @param {string} options.entryScript 相对 root
 * @param {string} [options.pythonPath]
 * @param {string[]} options.args
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxOutputChars]
 * @returns {Promise<object>}
 */
export function runHubCommand(options) {
  const {
    root, entryScript, pythonPath, args,
    timeoutMs = 60000, maxOutputChars = 16000,
  } = options;
  const started = Date.now();
  const entry = root ? path.resolve(root, entryScript) : '';
  const python = resolvePython({ root, pythonPath });
  const command = { python: python.path, pythonSource: python.source, entry, args: [...args] };

  const fail = (error) => ({
    ok: false, timedOut: false, exitCode: null, signal: null,
    elapsedMs: Date.now() - started, text: '', charCount: 0, truncated: false,
    command, error,
  });

  if (!root || !fs.existsSync(root)) return Promise.resolve(fail(L("launcherRoot 不可用：{0}", [root || L("(未配置)")])));
  if (!fs.existsSync(entry)) return Promise.resolve(fail(L("启动器入口不存在：{0}", [entry])));

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let charCount = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const cap = Math.min(HARD_OUTPUT_CAP, Math.max(4000, Math.trunc(maxOutputChars) * 8));
    const env = childEnv({
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    });
    for (const key of Object.keys(env)) {
      if (['launcher_dir', 'chat_dir'].includes(key.toLowerCase())) delete env[key];
    }
    env.LAUNCHER_DIR = path.join(root, 'launcher');

    let child;
    try {
      child = spawn(python.path, [entry, ...args], {
        cwd: root,
        windowsHide: true,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve(fail(L("python 起不来（{0}）：{1}", [python.path, String(error?.message ?? error)])));
      return;
    }

    const append = (chunk) => {
      charCount += chunk.length;
      if (truncated) return;
      if (stdout.length + stderr.length + chunk.length > cap) {
        const room = cap - (stdout.length + stderr.length);
        if (room > 0) stdout += chunk.slice(0, room);
        truncated = true;
        return;
      }
      stdout += chunk;
    };

    child.stdout?.on('data', (chunk) => append(String(chunk)));
    child.stderr?.on('data', (chunk) => {
      // stderr 单独留一小段，最终拼在正文后面（诊断失败时它就是原因）。
      if (stderr.length < 4000) stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* 已经退出 */ }
    }, Math.max(1000, Math.trunc(timeoutMs)));

    const finish = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // stderr 单独成段（诊断失败时它就是原因），不让它混进 stdout 的表格里。
      // Windows 上启动器输出是 CRLF：统一成 LF，面板 <pre> 与按段折叠都不用处理 \r。
      const normalized = (stderr.trim()
        ? `${stdout}${stdout.endsWith('\n') || !stdout ? '' : '\n'}\n[stderr]\n${stderr}`
        : stdout
      ).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const text = redact(normalized);
      resolve({
        ok: !timedOut && exitCode === 0,
        timedOut,
        exitCode: typeof exitCode === 'number' ? exitCode : null,
        signal: signal ?? null,
        elapsedMs: Date.now() - started,
        text: text.length > maxOutputChars ? L("{0}\n…（已截断，共 {1} 字符）", [text.slice(0, maxOutputChars), text.length]) : text,
        charCount,
        truncated: truncated || text.length > maxOutputChars,
        command,
        error: undefined,
      });
    };

    child.on('error', (error) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve(fail(L("spawn 失败：{0}", [String(error?.message ?? error)])));
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/**
 * 退出码的人话解释。
 * kind: `findings`（非零=有发现）/ `ok`（非零=真错误）/ `check`（2=有新模型待确认）
 * @param {string} kind
 * @param {{ exitCode:number|null, timedOut:boolean, text:string, timeoutMs:number }} result
 */
export function describeExit(kind, result) {
  if (result.timedOut) return L("超时（>{0}s）已终止，输出可能不完整", [Math.round(result.timeoutMs / 1000)]);
  if (result.exitCode === 0) {
    if (kind === 'findings') return L("exit 0：未发现问题");
    return L("exit 0：完成");
  }
  if (kind === 'findings') {
    const findings = (result.text.match(/\[X\]/g) || []).length;
    return L("exit {0}：发现 {1} 项问题（非零=有发现，不是命令失败；正文 [X] 行即清单）", [result.exitCode, findings]);
  }
  if (kind === 'check' && result.exitCode === 3) {
    // 2026-12-06：纯值变更（n-cpu-moe 29 -> 31）以前也算 exit 0 → 调用方会说
    // "已是最新、无需写入"，而实际上 apply 会重写 ini。3 就是"有事要做"。
    return L("exit 3：有待写入的改动（预览在 backup\\preview\\，未写任何文件；确认后点「应用更新（--yes）」）");
  }
  if (kind === 'check' && result.exitCode === 2) {
    return L("exit 2：发现需要确认的新模型（还没写任何文件；确认后点「应用更新」）");
  }
  if (kind === 'apply' && result.exitCode === 2) {
    return L("exit 2：扫描到还没登记的新模型，写前被拦下，什么都没写（看完「更新预览」的候选参数后点「接受新模型并应用（--accept-new）」，或向导第 3 步）");
  }
  return L("exit {0}：命令报错（看正文 / [stderr] 段）", [result.exitCode]);
}

/**
 * 在新控制台窗口里启动一个启动脚本 —— 与 `llama_hub.py:start_bat()` 完全同机制。
 *
 * `start "" "<bat>"` 会为脚本新建控制台：脚本里的 `pause` / `set /p` 菜单照常工作，
 * 我们这边拿到的 cmd 立刻退出，不持有服务进程（所以本插件没有 stop）。
 *
 * @param {{ root: string, target: string }} options
 * @returns {{ ok: boolean, target: string, bat?: string, port?: number, pid?: number, note?: string, error?: string }}
 */
export function launchLauncher({ root, target }) {
  const meta = TARGET_META[target];
  if (!meta) {
    return { ok: false, target, error: L("未知目标「{0}」；可启动的是 {1}。", [target, LAUNCH_TARGETS.join(' / ')]) };
  }
  if (process.platform !== 'win32') {
    return { ok: false, target, error: L("当前平台不是 Windows：launcher 的 .bat 入口只在 Windows 上可用") };
  }
  if (!root || !fs.existsSync(root)) return { ok: false, target, error: L("launcherRoot 不存在：{0}", [root || L("(未配置)")]) };
  const bat = path.resolve(root, meta.bat);
  if (!fs.existsSync(bat)) return { ok: false, target, error: L("启动脚本不存在：{0}", [bat]) };

  try {
    // shell:true 是必须的：`start` 是 cmd 内建命令。路径已加引号，且 bat 来自固定表。
    // env 必须过 childEnv()：否则新控制台继承 NoDefaultCurrentDirectoryInExePath，
    // 脚本里的裸名 llama-server.exe 会解析失败（见 childEnv 注释里的根因）。
    const child = spawn(`start "" "${bat}"`, {
      shell: true,
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: childEnv(),
    });
    child.unref();
    return {
      ok: true,
      target,
      bat,
      port: meta.port,
      pid: child.pid ?? null,
      note: L("已在新控制台窗口里启动（与 llama-hub.bat 的启动方式相同）。窗口里的菜单可以正常操作；")
        + L("**关掉那个窗口就是停止服务** —— 本插件不持有该进程，也不会按进程名/pid 去杀。"),
    };
  } catch (error) {
    return { ok: false, target, error: L("启动失败：{0}", [String(error?.message ?? error)]) };
  }
}

/**
 * 用系统默认程序打开一个目标（URL / 文件夹 / 文件）—— 与菜单第 9 项等价。
 * 只接受 http(s) URL 或绝对路径，避免 shell 拼接任意串。
 * @param {string} target
 * @returns {{ ok: boolean, target: string, error?: string }}
 */
export function openWithShell(target) {
  const value = String(target || '').trim();
  if (!value) return { ok: false, target: value, error: L("空目标") };
  const isUrl = /^https?:\/\//i.test(value);
  if (!isUrl && !path.isAbsolute(value)) {
    return { ok: false, target: value, error: L("只允许 http(s) URL 或绝对路径") };
  }
  if (process.platform !== 'win32') return { ok: false, target: value, error: L("仅在 Windows 上实现（start）") };
  if (!isUrl && !fs.existsSync(value)) return { ok: false, target: value, error: L("目标不存在：{0}", [value]) };
  try {
    const child = spawn(`start "" "${value}"`, {
      shell: true, detached: true, stdio: 'ignore', windowsHide: false, env: childEnv(),
    });
    child.unref();
    return { ok: true, target: value };
  } catch (error) {
    return { ok: false, target: value, error: L("打开失败：{0}", [String(error?.message ?? error)]) };
  }
}
