/**
 * 参数速调（preset-overrides.json）的宿主薄适配层。
 *
 * 设计要点（playbook §1.1「能力真源」）：
 *   - **所有校验都在启动器里**：范围 / KV 枚举 / np+MTP 绿屏保护 / 显存余量 / ctx 改名，
 *     全部由 `llama_hub.py --param-plan` 的同一个 plan_param_change() 给出；本文件不复制规则。
 *   - 本文件只做三件事：拼 argv、解析启动器输出的 JSON、两段式确认令牌（防误点 + 防文件已变）。
 *   - 预检（plan）绝不写；写入（set/unset）由启动器自己 `backup_file()` 后落盘。
 *
 * 令牌：hash(action|rel|key|value|unset|overridesSha256|expiresAt)，默认 5 分钟。
 * 令牌不是权限边界（权限仍是同源 + x-dsh-llamacpp 头 + allowLauncherWrites），
 * 它保证"你确认的那一版计划"和"真正执行的那一版"是同一版，且文件在两步之间没被别人改过。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { incompatibleLauncherOption, resolveLauncherRoot, runHubCommand } from './launcher.js';
import { L } from './msg.js';

/** overrides 相对启动器根的位置（与 llama_hub.py 的 BASE / preset-overrides.json 一致）。 */
const OVERRIDES_REL = path.join('launcher', 'preset-overrides.json');

/** 计划有效期（毫秒）。 */
export const TOKEN_TTL_MS = 5 * 60 * 1000;

/** @param {object} cfg */
export function overridesPathFor(cfg) {
  const root = resolveLauncherRoot(cfg.launcherRoot).root;
  return root ? path.resolve(root, OVERRIDES_REL) : '';
}

/** @param {string} file */
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/** 稳定令牌：同样输入 → 同样令牌；任何一项变了 → 令牌不同。
 *  `unsafe` 也进令牌：预检时没勾"越线"，写入时必须重新越线预检，不能拿普通计划的令牌越线写。 */
function tokenFor({ action, rel, key, value, unset, unsafe, sha, expiresAt }) {
  const payload = JSON.stringify([action, rel, key, value ?? null, unset === true, unsafe === true, sha, expiresAt]);
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 40);
}

/** 从可能带 [stderr] 尾巴的输出里取出 JSON 主体。 */
function extractJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * 跑一条非交互式参数命令。
 * @returns {Promise<{ ok: boolean, data: object|null, elapsedMs: number, exitCode: number|null, text: string, error?: string }>}
 */
/** Launcher plan payload: localize the fixed tunable label the panel shows. */
function localizePlanData(plan) {
  if (!plan || typeof plan !== 'object') return plan;
  return { ...plan, label: typeof plan.label === 'string' ? L(plan.label) : plan.label };
}
async function runParamCommand(cfg, args) {
  const root = resolveLauncherRoot(cfg.launcherRoot).root;
  const result = await runHubCommand({
    root,
    entryScript: cfg.entryScript,
    pythonPath: cfg.pythonPath,
    args,
    timeoutMs: Math.max(cfg.timeoutMs, 60000),
    maxOutputChars: cfg.maxOutputChars,
  });
  const data = extractJson(result.text);
  if (result.error) {
    return { ok: false, data: null, elapsedMs: result.elapsedMs, exitCode: result.exitCode, text: result.text, error: result.error };
  }
  const contractError = incompatibleLauncherOption(result, [
    '--param-plan', '--param-plan-unset', '--param-set', '--param-unset', '--param-restore',
    '--json', '--allow-unsafe', '--backup-sha',
  ]);
  if (contractError) {
    return { ok: false, data: null, elapsedMs: result.elapsedMs, exitCode: result.exitCode, text: result.text, ...contractError };
  }
  if (!data) {
    return {
      ok: false, data: null, elapsedMs: result.elapsedMs, exitCode: result.exitCode, text: result.text,
      error: L("启动器没有返回 JSON（exit {0}）：{1}", [result.exitCode, String(result.text || '').split('\n')[0] || L("无输出")]),
    };
  }
  return { ok: result.ok === true && data.ok === true, data, elapsedMs: result.elapsedMs, exitCode: result.exitCode, text: result.text };
}

/**
 * 第一步：预检（只读）。
 * @param {object} cfg
 * @param {{ rel: string, key: string, value?: string|number, unset?: boolean }} input
 */
export async function planParamChange(cfg, input) {
  const rel = String(input?.rel || '').trim();
  const key = String(input?.key || '').trim();
  const unset = input?.unset === true;
  // 2026-12-06 更新：启动器 _refuse() 已只告警不拒绝（2026-11-29 起），--allow-unsafe 变成兼容空开关。
  // 这里仍转发 unsafe（老脚本/老令牌不受影响），但面板已不再靠它做安全闸门——
  // 真正的闸门改成「红色常显 + 连点两次确认」（client.js 的写入按钮）。
  const unsafe = input?.unsafe === true;
  if (!rel) return { ok: false, error: L("缺少 rel（模型目录名或模型 id）"), code: 'bad_request' };
  if (!key) return { ok: false, error: L("缺少 key（参数名）"), code: 'bad_request' };
  const args = unset
    ? ['--param-plan-unset', rel, key, '--json']
    : ['--param-plan', rel, key, String(input?.value ?? ''), '--json'];
  if (unsafe) args.push('--allow-unsafe');
  const run = await runParamCommand(cfg, args);
  if (!run.ok) {
    const error = run.data?.error;
    return {
      ok: false,
      error: error?.message || run.error || L("预检失败"),
      code: error?.code || run.code || 'command_failed',
      hint: error?.hint || null,
      unsafe,
      data: run.data,
      elapsedMs: run.elapsedMs,
      exitCode: run.exitCode,
    };
  }
  const sha = sha256File(overridesPathFor(cfg));
  if (!sha || sha !== run.data.overridesSha256) {
    return { ok: false, code: 'file_changed', error: L("参数文件在预检期间发生变化：请重新预检") };
  }
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const value = unset ? null : run.data.new;
  const token = tokenFor({ action: 'param', rel: run.data.rel, key: run.data.key, value, unset, unsafe, sha, expiresAt });
  return {
    ok: true,
    plan: localizePlanData(run.data),
    unsafe,
    token,
    expiresAt,
    ttlMs: TOKEN_TTL_MS,
    overridesSha256: sha,
    elapsedMs: run.elapsedMs,
  };
}

/**
 * 第二步：写入（预检计划 + 令牌 + 文件 sha 校验）。
 * @param {object} cfg
 * @param {{ rel: string, key: string, value?: string|number, unset?: boolean,
 *           confirm?: { token?: string, expiresAt?: number, sha?: string } }} input
 */
export async function applyParamChange(cfg, input) {
  const rel = String(input?.rel || '').trim();
  const key = String(input?.key || '').trim();
  const unset = input?.unset === true;
  const unsafe = input?.unsafe === true;
  const confirm = input?.confirm && typeof input.confirm === 'object' ? input.confirm : {};
  if (!rel || !key) return { ok: false, error: L("缺少 rel / key"), code: 'bad_request' };
  if (!confirm.token) return { ok: false, error: L("缺少一次性确认令牌：请先调「预检」再确认写入"), code: 'token_required' };
  if (!Number.isFinite(Number(confirm.expiresAt)) || Date.now() > Number(confirm.expiresAt)) {
    return { ok: false, error: L("确认令牌已过期（5 分钟）：请重新预检"), code: 'token_expired' };
  }
  const sha = sha256File(overridesPathFor(cfg));
  if (!sha || sha !== String(confirm.sha || '')) {
    return { ok: false, error: L("preset-overrides.json 在预检之后被改动过：请重新预检"), code: 'file_changed' };
  }
  const rawValue = unset ? null : (input?.value ?? null);
  // 预检令牌里的 value 是启动器解析后的 new（int 或枚举字符串）；调用方可能传
  // "131072"（字符串）也可能传 131072（数字），两种都要能被认出来。
  const tokenCandidates = [
    tokenFor({ action: 'param', rel, key, value: rawValue, unset, unsafe, sha, expiresAt: Number(confirm.expiresAt) }),
  ];
  const asString = String(rawValue ?? '');
  const asNumber = Number(rawValue);
  if (rawValue !== null && rawValue !== '' && String(asNumber) === asString) {
    tokenCandidates.push(tokenFor({
      action: 'param', rel, key, value: asNumber, unset, unsafe, sha, expiresAt: Number(confirm.expiresAt),
    }));
  }
  if (!tokenCandidates.includes(String(confirm.token))) {
    return { ok: false, error: L("确认令牌与本次请求不匹配：请重新预检"), code: 'token_mismatch' };
  }

  const args = unset
    ? ['--param-unset', rel, key, '--json', '--yes', '--expected-sha', sha]
    : ['--param-set', rel, key, String(input?.value ?? ''), '--json', '--yes', '--expected-sha', sha];
  if (unsafe) args.push('--allow-unsafe');
  const run = await runParamCommand(cfg, args);
  if (!run.ok) {
    const error = run.data?.error;
    return {
      ok: false,
      error: error?.message || run.error || L("写入失败"),
      code: error?.code || run.code || 'command_failed',
      hint: error?.hint || null,
      data: run.data,
      elapsedMs: run.elapsedMs,
      exitCode: run.exitCode,
    };
  }
  const backupName = run.data.backupName;
  const backup = typeof backupName === 'string'
    && path.basename(backupName) === backupName
    && /^preset-overrides\.json\.bak-[\d-]+$/.test(backupName)
    ? path.join(resolveLauncherRoot(cfg.launcherRoot).root, 'launcher', 'backup', backupName)
    : run.data.backup || null;
  return {
    ok: true,
    plan: localizePlanData(run.data),
    unsafe,
    backup,
    overridesPath: overridesPathFor(cfg),
    overridesSha256: run.data.overridesSha256 || null,
    elapsedMs: run.elapsedMs,
    hint: L("已写入 preset-overrides.json。要让 router / 启动器生效，还需点「应用更新（--yes）」重建。"),
  };
}

// ---------------------------------------------------------------- 写入并重建
// 2026-12-06（阶段 3）：把"写 overrides"和"重建 ini/bat"合成一次用户动作。
// 关键决定（用户拍板）：**重建失败 → 自动回滚 overrides，并红字提示"修改失败"**。
// 这样"面板显示新值、Router 用旧值"的中间态最多存在几秒，而不是一直挂着。

/**
 * 用启动器自己在写入前留下的备份恢复 preset-overrides.json。
 *
 * 由启动器在其跨进程锁内核对写后和备份哈希，再备份当前文件并原子恢复。
 *
 * @param {object} cfg
 * @param {string} backupPath 启动器返回的 backup
 * @param {string} expectedSha 本次写入的哈希
 * @param {string} backupSha 写入前的哈希
 */
export async function restoreOverridesFromBackup(cfg, backupPath, expectedSha, backupSha) {
  const root = resolveLauncherRoot(cfg.launcherRoot).root;
  if (!root) return { ok: false, code: 'launcher_root_missing', error: L("launcherRoot 不可用：{0}", [root || L("(未配置)")]) };
  const backupDir = path.resolve(root, 'launcher', 'backup');
  let source;
  try {
    source = path.resolve(String(backupPath || ''));
  } catch {
    return { ok: false, code: 'bad_backup_path', error: L("备份路径非法") };
  }
  if (!source.toLowerCase().startsWith(backupDir.toLowerCase() + path.sep)
    || path.dirname(source).toLowerCase() !== backupDir.toLowerCase()
    || !/^preset-overrides\.json\.bak-\d{8}-\d{6}(?:-\d+)?$/.test(path.basename(source))) {
    return {
      ok: false, code: 'bad_backup_path',
      error: L("拒绝从非启动器备份恢复：{0}", [source]),
    };
  }
  if (!/^[a-f0-9]{64}$/.test(expectedSha || '') || !/^[a-f0-9]{64}$/.test(backupSha || '')) {
    return { ok: false, code: 'missing_hash', error: L("缺少可靠的写后或备份哈希：拒绝自动回滚") };
  }
  const run = await runParamCommand(cfg, [
    '--param-restore', path.basename(source), '--expected-sha', expectedSha,
    '--backup-sha', backupSha, '--json', '--yes',
  ]);
  if (!run.ok) return {
    ok: false,
    code: run.data?.error?.code || run.code || 'restore_failed',
    error: run.data?.error?.message || run.error || L("启动器回滚失败"),
  };
  const forensicName = run.data.forensicName;
  return {
    ok: true,
    restoredFrom: source,
    forensic: typeof forensicName === 'string'
      && /^preset-overrides\.json\.bak-\d{8}-\d{6}(?:-\d+)?$/.test(forensicName)
      ? path.join(backupDir, forensicName) : null,
    restoredMtimeMs: run.data.restoredMtimeMs,
  };
}

/**
 * 写入 + 重建（一次动作）。重建失败时自动回滚，并按回滚结果给出可读的错误。
 *
 * 依赖注入是为了测试：`write` 默认就是 applyParamChange，`runRebuild` 由宿主提供
 * （= `--fix-moe --yes`，与「应用更新」完全相同的那条路径）。
 *
 * @param {object} cfg
 * @param {object} input 与 applyParamChange 相同（可带 rebuild，但这里不用它）
 * @param {{ runRebuild: Function, write?: Function, restore?: Function }} options
 */
export async function applyParamAndRebuild(cfg, input, options = {}) {
  const runRebuild = options.runRebuild;
  const write = typeof options.write === 'function' ? options.write : applyParamChange;
  const restore = typeof options.restore === 'function' ? options.restore : restoreOverridesFromBackup;
  if (typeof runRebuild !== 'function') {
    // 没有重建执行器就绝不落盘：半开状态正是这次要消灭的东西。
    return { ok: false, code: 'rebuild_unavailable', error: L("缺少重建执行器：拒绝写入，避免留下\"写了但没重建\"的状态") };
  }
  const written = await write(cfg, input);
  if (!written || written.ok !== true) return written;
  if (!written.backup || !/^[a-f0-9]{64}$/.test(written.overridesSha256 || '')) {
    return {
      ...written,
      ok: false,
      code: 'rollback_unavailable',
      applied: false,
      rebuild: { ok: false, skipped: true, reason: L("启动器没有返回可靠的备份路径或写后哈希，已跳过重建") },
      hint: L("参数可能已写入，但无法安全自动回滚。请核对文件与备份后手动重建。"),
    };
  }
  // 重建执行器抛异常也必须走回滚：把它统一收成 {ok:false}，绝不能让它把
  // "already written, not rebuilt" 的异常直接抛给调用方。
  const callRebuild = async () => {
    try {
      const result = await runRebuild();
      return result && typeof result === 'object' ? result : { ok: false, verdict: L("重建执行器没有返回结果") };
    } catch (error) {
      return { ok: false, verdict: L("重建执行器抛异常"), error: String(error?.message ?? error) };
    }
  };
  const rebuild = await callRebuild();
  if (rebuild.ok === true) {
    return {
      ...written,
      ok: true,
      applied: true,
      rolledBack: false,
      rebuild,
      hint: L("已写入并重建。运行中的 Router 仍需重启才会读到新 ini。"),
    };
  }
  // —— 重建失败：回滚 overrides，再用原值重建一次把生成物带回一致 ——
  const rollback = await restore(cfg, written.backup, written.overridesSha256, input?.confirm?.sha);
  const recovery = rollback.ok ? await callRebuild() : null;
  const rolledBack = rollback.ok === true;
  const verdict = rebuild.verdict || rebuild.error || (rebuild.timedOut ? L("重建超时") : L("重建失败"));
  if (!rolledBack) {
    return {
      ok: false,
      code: 'rebuild_failed_rollback_failed',
      error: L("修改失败，且无法安全自动回滚：{0}（备份：{1}）", [rollback.error || L("未知原因"), written.backup]),
      rollbackError: rollback.error || null,
      write: written,
      rebuild,
      rollback,
      recovery,
      rolledBack: false,
      applied: false,
      hint: L("为避免覆盖其他修改，未自动恢复；参数与生成物状态可能不一致，请检查后再重建。"),
    };
  }
  if (recovery && recovery.ok === false) {
    // 参数已经回滚，但"用原值重建"也失败：生成物状态未知，不能只报"已回滚"就完事。
    return {
      ok: false,
      code: 'rebuild_failed_recovery_failed',
      error: L("修改失败：参数已回滚到修改前，但回滚后的重建也没有成功")
        + L("（{0}）—— 启动器生成物的状态未知。", [recovery.verdict || recovery.error || L("未知原因")]),
      write: written,
      rebuild,
      rollback,
      recovery,
      rolledBack: true,
      applied: false,
      hint: L("参数是安全的（已回到原值），但 ini/.bat 可能停在中间状态：点一次「应用更新（--yes）」核对后再加载模型。"),
    };
  }
  return {
    ok: false,
    code: 'rebuild_failed',
    error: L("修改失败：重建没有成功，参数已自动回滚到修改前（原值未变）。原因：{0}", [verdict]),
    write: written,
    rebuild,
    rollback,
    recovery,
    rolledBack: true,
    applied: false,
    hint: L("参数已回到修改前；修好上面的原因后再试。"),
  };
}
