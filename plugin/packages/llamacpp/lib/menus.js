/**
 * 启动器菜单适配层：把 `launcher/launcher-models.json` 的菜单结构映射成面板可选项。
 *
 * 为什么不解析 .bat 文本：注册表就是生成 .bat 的数据源（`update_launchers.py` 用它渲染
 * `echo {N}) {LABEL}` 与 `if "%c%"=="N" goto ...`），所以从注册表拿"第 N 项是什么"最准；
 * 面板只在**启动时**把第 N 项喂给脚本自己的菜单（stdin），脚本原有的检查/横幅/参数/
 * pause 全部照跑 —— 不在 JS 里重建 llama-server 命令行。
 *
 * 菜单项编号约定（生成的 .bat 实测）：entries[0] 是菜单 1，entries[len-1] 是菜单 len，
 * 退出项是 len+1。每个 entry 的 body 里若还有 `set /p`（如 Qwen 的 GLM-OCR 会问
 * `确认启动? (Y/N)`），就按顺序补一个回答（Y/N 类给 Y，其余给空行）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnv, resolveLauncherRoot, TARGET_META, targetAvailable } from './launcher.js';
import { L } from './msg.js';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const LAUNCH_DIR = path.join(PLUGIN_DIR, '..', 'local', 'launch');
const REGISTRY_REL = path.join('launcher', 'launcher-models.json');

/** 有交互菜单的启动目标（与 TARGET_META.interactive 一致，但这里固定成白名单）。 */
export const MENU_TARGETS = ['gemma4', 'qwen', 'cpu'];

const MAX_ANSWERS = 5;

/** 从 entry body 里推断需要补的回答。 */
function answersForEntry(entry) {
  const answers = [];
  const body = String((entry && entry.body) || '');
  const re = /set\s+\/p\s+\w+\s*=\s*([^\r\n]*)/gi;
  let match;
  while ((match = re.exec(body)) && answers.length < MAX_ANSWERS) {
    const prompt = match[1] || '';
    // Y/N、yes/no、"确认…" 这类问句给 Y；其余（很少见）给空行，等于用默认值。
    answers.push(/Y\s*\/\s*N|yes\s*\/\s*no|确认|continue\?/i.test(prompt) ? 'Y' : '');
  }
  return answers;
}

/** 读注册表里的菜单结构（只读）。 */
export function readLaunchMenus(cfg) {
  const root = resolveLauncherRoot(cfg.launcherRoot).root;
  if (!root) {
    return { ok: false, code: 'launcher_root_missing', error: L("未配置 launcherRoot，读不到菜单结构。"), targets: [] };
  }
  const registryPath = path.join(root, REGISTRY_REL);
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch (error) {
    return {
      ok: false, code: 'registry_missing',
      error: L("读不到 {0}（{1}）", [registryPath, error?.code ?? error?.message ?? error]),
      targets: [],
    };
  }
  const launchers = registry.launchers && typeof registry.launchers === 'object' ? registry.launchers : {};
  // 注册表是**生成物**，会比磁盘上的脚本活得久（用户删了脚本、没重跑 --extract）。
  // 所以这里按"脚本是否存在"过滤：脚本没了的目标不再产菜单项 ——
  // 否则面板会对着一个不存在的 .bat 显示「脚本菜单 2 项」，点下去只有 bat_missing。
  const skipped = [];
  const targets = MENU_TARGETS.map((key) => {
    const meta = TARGET_META[key];
    const entry = launchers[key] || null;
    const entries = Array.isArray(entry?.entries) ? entry.entries : [];
    const available = targetAvailable(root, key);
    return {
      key,
      port: meta.port,
      label: L(meta.label),
      script: entry?.script || path.basename(meta.bat),
      encoding: entry?.encoding || null,
      interactive: true,
      available,
      entries: entries.map((item, index) => ({
        n: index + 1,
        label: String(item?.label || item?.goto || L("项目 {0}", [index + 1])),
        goto: item?.goto || null,
        answers: answersForEntry(item),
      })),
      exitChoice: entries.length + 1,
      registryPath,
    };
  });
  const usable = targets.filter((item) => {
    if (item.available !== false) return true;
    skipped.push({ key: item.key, script: item.script, reason: L("启动脚本不存在（该目标已废弃）") });
    return false;
  });
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    root,
    registryPath,
    targets: usable,
    // 被过滤掉的目标：面板据此说明"为什么少了几个"，不静默消失。
    skipped,
    // 非交互目标也列出来，前端统一渲染（没有 entries）。
    staticTargets: Object.keys(TARGET_META).filter((key) => MENU_TARGETS.indexOf(key) < 0).map((key) => ({
      key, port: TARGET_META[key].port, label: L(TARGET_META[key].label),
      script: path.basename(TARGET_META[key].bat), interactive: Boolean(TARGET_META[key].interactive),
      available: targetAvailable(root, key),
    })),
  };
}

/**
 * 生成"把选择喂给脚本菜单"的 .cmd 包装（纯函数，便于测试）。
 * 根目录与目标 .bat 走环境变量（DSH_LLAMACPP_ROOT / DSH_LLAMACPP_BAT）：包装文件按 ASCII
 * 落盘，直接内嵌非 ASCII 路径会被替换成 '?'，中文用户目录下就 cd 失败。
 */
export function buildLaunchWrapper({ choice, answers, exitChoice }) {
  const feed = [String(choice)];
  for (const answer of answers || []) feed.push(answer === '' ? '' : String(answer));
  // 服务器退出后脚本会 `pause & goto menu`：补一个空行给 pause，再补退出项让菜单正常退出，
  // 避免 stdin 到 EOF 后 `set /p` 立刻返回、菜单空转刷屏。
  feed.push('');
  feed.push(String(exitChoice));
  const lines = [
    '@echo off',
    'setlocal',
    'cd /d "%DSH_LLAMACPP_ROOT%"',
    `( ${feed.map((item) => (item === '' ? 'echo.' : `echo ${item}`)).join(' & ')} )|call "%DSH_LLAMACPP_BAT%"`,
    'echo.',
    'echo [dsh-llamacpp] model process exited - you can close this window.',
    'pause',
    '',
  ];
  return {
    content: lines.join('\r\n'),
    feed,
  };
}

/**
 * 在**新控制台窗口**里启动脚本，并把菜单选择喂给它。
 * 与 launchLauncher 同样的 `start ""` 机制：窗口独立，关掉即停；插件不持有服务进程。
 */
export function launchWithChoice({ root, target, choice, label, exitChoice, answers, bat }) {
  const meta = TARGET_META[target];
  if (!meta) return { ok: false, code: 'target_unknown', error: L("未知启动目标：{0}", [target]) };
  if (MENU_TARGETS.indexOf(target) < 0) {
    return { ok: false, code: 'target_not_interactive', error: L("{0} 没有交互菜单，请用普通「启动」。", [target]) };
  }
  const n = Math.trunc(Number(choice));
  if (!Number.isFinite(n) || n < 1) return { ok: false, code: 'choice_invalid', error: L("选择项必须是正整数。") };
  if (process.platform !== 'win32') {
    return { ok: false, code: 'platform_unsupported', error: L("启动器的 .bat 菜单只在 Windows 上可用。") };
  }
  const batPath = path.resolve(bat || path.resolve(root, meta.bat));
  if (!fs.existsSync(batPath)) return { ok: false, code: 'bat_missing', error: L("启动脚本不存在：{0}", [batPath]) };

  const wrapper = buildLaunchWrapper({
    choice: n,
    answers: answers || [],
    exitChoice: Number.isFinite(Number(exitChoice)) ? Number(exitChoice) : n + 1,
  });
  let wrapperPath;
  try {
    fs.mkdirSync(LAUNCH_DIR, { recursive: true });
    wrapperPath = path.join(LAUNCH_DIR, `${target}-${n}-${Date.now()}.cmd`);
    fs.writeFileSync(wrapperPath, wrapper.content, 'ascii');
  } catch (error) {
    return { ok: false, code: 'wrapper_write_failed', error: L("写启动包装失败：{0}", [String(error?.message ?? error)]) };
  }
  try {
    // env: childEnv() 与 launchLauncher 同理 —— 摘掉 NoDefaultCurrentDirectoryInExePath，
    // 让包装脚本里的 `call "<bat>"` 恢复双击语义（脚本里是裸名 llama-server.exe）。
    const child = spawn(`start "" "${wrapperPath}"`, {
      shell: true,
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: childEnv({ DSH_LLAMACPP_ROOT: root, DSH_LLAMACPP_BAT: batPath }),
    });
    child.unref();
    return {
      ok: true,
      target,
      port: meta.port,
      choice: n,
      label: label || null,
      bat: batPath,
      wrapper: wrapperPath,
      feed: wrapper.feed,
      note: L("已在新控制台窗口里启动所选菜单项（脚本自己的检查/横幅/参数/pause 全部照跑）。")
        + L("关掉那个窗口 = 停止该服务；插件不持有该进程。"),
    };
  } catch (error) {
    return { ok: false, code: 'launch_failed', error: L("启动失败：{0}", [String(error?.message ?? error)]) };
  }
}
