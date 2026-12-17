/**
 * Router 级参数（models-config.bat 里的 `--sleep-idle-seconds`）的宿主薄适配层。
 *
 * 为什么单独一个文件：这些参数**不能写 ini**（Router 的 CLI 参数优先级高于 ini 段），
 * 只能改 models-config.bat；而 bat 是手写维护的 ASCII 工件，写入必须走启动器的
 * `--router-set`（字节级、保留 CRLF、只改一行、自动备份）。本文件不复制任何校验规则。
 *
 * 设计要点（与 params.js 同一套纪律）：
 *   - **真正的校验在启动器**：范围（-1 或 1..86400；0 非法）、-1 的常驻内存警告，
 *     全部由 `plan_router_change()` 给出。
 *   - ⚠️ `--load-mode` 已不在这个列表里（2026-12-05）：它下沉到 preset 的 `[*]` 段，
 *     因为 CLI 会覆盖每个模型段，而 Qwen4 的 engram 必须 mmap、其它模型保持 none。
 *     改它请走「参数」视图（写 preset-overrides.json）而不是 Router 级参数。
 *   - 本文件只做三件事：拼 argv、解析 JSON、两段式确认令牌。
 *   - 令牌绑定 **models-config.bat 的 sha256**（不是 preset-overrides.json）：
 *     预检之后 bat 被别人改过，令牌就失效。
 *   - 权限复用 `allowLauncherWrites`（与「应用更新」共用，避免出现"半开"的写入能力）。
 *
 * 绝对不做：不手写 bat、不按字符串替换、不在 Node 里解析 ini。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { incompatibleLauncherOption, resolveLauncherRoot, runHubCommand } from './launcher.js';
import { L } from './msg.js';

/** models-config.bat 相对启动器根的位置（与 llama_hub.py 的 ROUTER_BAT 一致）。 */
const ROUTER_BAT_REL = path.join('launcher', 'models-config.bat');

/** 计划有效期（毫秒）。改完必须重启 Router 才生效，5 分钟够点两次。 */
export const ROUTER_TOKEN_TTL_MS = 5 * 60 * 1000;

/** @param {object} cfg */
export function routerBatPathFor(cfg) {
  const root = resolveLauncherRoot(cfg.launcherRoot).root;
  return root ? path.resolve(root, ROUTER_BAT_REL) : '';
}

/** @param {string} file */
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/** 稳定令牌：同样输入 → 同样令牌；任何一项变了 → 令牌不同。 */
function tokenFor({ key, value, sha, expiresAt }) {
  const payload = JSON.stringify(['router-knob', key, value ?? null, sha, expiresAt]);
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
 * 跑一条非交互式 Router 参数命令。
 * @returns {Promise<{ ok: boolean, data: object|null, elapsedMs: number, exitCode: number|null, text: string, error?: string }>}
 */
async function runRouterCommand(cfg, args) {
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
    '--router-params', '--router-plan', '--router-set', '--json', '--yes',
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
  return { ok: data.ok === true, data, elapsedMs: result.elapsedMs, exitCode: result.exitCode, text: result.text };
}

/**
 * 只读：当前 Router 级参数值。
 * 数据源 `llama_hub.py --router-params --json` → { ok, bat, knobs: [{key,label,kind,help,value}] }
 * @param {object} cfg
 */
export async function readRouterKnobs(cfg) {
  const run = await runRouterCommand(cfg, ['--router-params', '--json']);
  if (!run.ok) {
    return {
      ok: false,
      code: run.code || run.data?.error?.code || 'command_failed',
      error: run.data?.error?.message || run.error || L("读不到 Router 级参数"),
      hint: run.hint || run.data?.error?.hint || null,
      elapsedMs: run.elapsedMs,
    };
  }
  const knobs = Array.isArray(run.data?.knobs) ? run.data.knobs : [];
  return {
    ok: true,
    bat: run.data?.bat || routerBatPathFor(cfg),
    knobs: knobs.map((item) => ({
      key: String(item?.key ?? ''),
      label: L(String(item?.label ?? item?.key ?? '')),
      kind: String(item?.kind ?? ''),
      help: String(item?.help ?? ''),
      value: item?.value === null || item?.value === undefined ? null : String(item.value),
    })),
    elapsedMs: run.elapsedMs,
  };
}

/**
 * 第一步：预检（只读）。
 * @param {object} cfg
 * @param {{ key: string, value: string|number }} input
 */
export async function planRouterKnob(cfg, input) {
  const key = String(input?.key || '').trim();
  if (!key) return { ok: false, error: L("缺少 key（参数名）"), code: 'bad_request' };
  const raw = input?.value === undefined || input?.value === null ? '' : String(input.value);
  if (raw === '') return { ok: false, error: L("缺少 value"), code: 'bad_request' };
  const run = await runRouterCommand(cfg, ['--router-plan', key, raw, '--json']);
  if (!run.ok) {
    const error = run.data?.error;
    return {
      ok: false,
      error: error?.message || run.error || L("预检失败"),
      code: run.code || error?.code || 'command_failed',
      hint: run.hint || error?.hint || null,
      key,
      value: raw,
      data: run.data,
      elapsedMs: run.elapsedMs,
      exitCode: run.exitCode,
    };
  }
  const sha = sha256File(routerBatPathFor(cfg));
  const expiresAt = Date.now() + ROUTER_TOKEN_TTL_MS;
  const token = tokenFor({ key, value: run.data?.new ?? raw, sha, expiresAt });
  return {
    ok: true,
    plan: {
      key: run.data?.key,
      label: typeof run.data?.label === 'string' ? L(run.data.label) : run.data?.label,
      old: run.data?.old ?? null,
      new: run.data?.new ?? null,
      changed: run.data?.changed === true,
      warnings: Array.isArray(run.data?.warnings) ? run.data.warnings : [],
      bat: run.data?.bat || routerBatPathFor(cfg),
    },
    token,
    expiresAt,
    ttlMs: ROUTER_TOKEN_TTL_MS,
    batSha256: sha,
    elapsedMs: run.elapsedMs,
    hint: run.data?.changed === true
      ? L("预检通过（没有写任何文件）。确认写入后必须重启 Router 才生效。")
      : L("预检通过，但当前值就是这个，写入不会有变化。"),
  };
}

/**
 * 第二步：写入（令牌 + bat sha 校验；需 allowLauncherWrites，由调用方先判）。
 * @param {object} cfg
 * @param {{ key: string, value: string|number, confirm?: { token?: string, expiresAt?: number, sha?: string } }} input
 */
export async function applyRouterKnob(cfg, input) {
  const key = String(input?.key || '').trim();
  const confirm = input?.confirm && typeof input.confirm === 'object' ? input.confirm : {};
  if (!key) return { ok: false, error: L("缺少 key（参数名）"), code: 'bad_request' };
  const raw = input?.value === undefined || input?.value === null ? '' : String(input.value);
  if (raw === '') return { ok: false, error: L("缺少 value"), code: 'bad_request' };
  if (!confirm.token) {
    return { ok: false, error: L("缺少一次性确认令牌：请先调「预检」再确认写入"), code: 'token_required' };
  }
  if (!Number.isFinite(Number(confirm.expiresAt)) || Date.now() > Number(confirm.expiresAt)) {
    return { ok: false, error: L("确认令牌已过期（5 分钟）：请重新预检"), code: 'token_expired' };
  }
  const sha = sha256File(routerBatPathFor(cfg));
  if (!sha || sha !== String(confirm.sha || '')) {
    return { ok: false, error: L("models-config.bat 在预检之后被改动过：请重新预检"), code: 'file_changed' };
  }
  // 预检令牌里的 value 是启动器解析后的 new（int 或枚举字符串）；调用方可能传
  // "1800"（字符串）也可能传 1800（数字），两种都要能对上。
  const expiresAt = Number(confirm.expiresAt);
  const candidates = [tokenFor({ key, value: raw, sha, expiresAt })];
  const asNumber = Number(raw);
  if (String(asNumber) === raw && Number.isFinite(asNumber)) {
    candidates.push(tokenFor({ key, value: asNumber, sha, expiresAt }));
  }
  if (!candidates.includes(String(confirm.token))) {
    return { ok: false, error: L("确认令牌与本次请求不匹配：请重新预检"), code: 'token_mismatch' };
  }

  const run = await runRouterCommand(cfg, ['--router-set', key, raw, '--json', '--yes']);
  if (!run.ok) {
    const error = run.data?.error;
    return {
      ok: false,
      error: error?.message || run.error || L("写入失败"),
      code: run.code || error?.code || 'command_failed',
      hint: run.hint || error?.hint || null,
      data: run.data,
      elapsedMs: run.elapsedMs,
      exitCode: run.exitCode,
    };
  }
  const wrote = run.data?.wrote === true;
  return {
    ok: true,
    key,
    old: run.data?.old ?? null,
    new: run.data?.new ?? null,
    wrote,
    backup: run.data?.backup || null,
    bat: run.data?.bat || routerBatPathFor(cfg),
    batSha256: sha256File(routerBatPathFor(cfg)),
    elapsedMs: run.elapsedMs,
    warnings: Array.isArray(run.data?.warnings) ? run.data.warnings : [],
    hint: wrote
      ? L("已写入 models-config.bat（旧文件已备份）。必须重启 Router 才生效：停止 8082 后用 models-config.bat 重新启动。")
      : (run.data?.note || L("文件内容未变（值本来就一致），没有写盘。")),
  };
}
