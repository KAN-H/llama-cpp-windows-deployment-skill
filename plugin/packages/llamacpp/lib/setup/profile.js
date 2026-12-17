/**
 * Append-only write into a DSH profile's `cordis.patch.yml` (T13).
 *
 * Contract from spec §5.5:
 *   1. parse failure -> abort, never guess;
 *   2. the same loader row id or bundle already present -> abort with the conflict;
 *   3. otherwise: backup -> atomic write -> re-parse to verify -> restore on failure;
 *   4. dry-run diff first; writing needs an explicit `apply: true` (and the
 *      caller's own write switch, enforced in core).
 *
 * The file is only ever appended to: existing bytes are preserved verbatim,
 * the new block is a fresh `- insert:` entry at column 0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseYamlLite, YamlLiteError } from './yaml-lite.js';
import { L } from '../msg.js';

export const SUITE_BUNDLE = '@kan-h/dsh-llamacpp-suite';

export const DEFAULT_APPEND_ROWS = [
  { id: 'local-llm-shim', name: '@kan-h/dsh-local-llm-shim', config: {} },
  { id: 'llamacpp', name: '@kan-h/dsh-llamacpp', config: {} },
];

const ID_RE = /^[A-Za-z0-9._-]+$/;
const NAME_RE = /^[@A-Za-z0-9._/-]+$/;

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Render the block to append. Only `id`, `name` and a JSON-compatible `config`
 * are accepted; anything else is rejected rather than serialized loosely.
 */
export function renderInsertBlock(rows = DEFAULT_APPEND_ROWS) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(L("rows 必须是非空数组"));
  const lines = ['- insert:'];
  for (const row of rows) {
    const id = String(row?.id ?? '');
    const name = String(row?.name ?? '');
    if (!ID_RE.test(id)) throw new Error(L("非法行 id：{0}", [id]));
    if (!NAME_RE.test(name)) throw new Error(L("非法插件名：{0}", [name]));
    const config = row?.config === undefined ? {} : row.config;
    lines.push(`    - id: ${id}`);
    lines.push(`      name: '${name}'`);
    lines.push(`      config: ${JSON.stringify(config)}`);
  }
  return `${lines.join('\n')}\n`;
}

function validatePatchDocument(parsed) {
  if (parsed === null) return { ok: true, value: [] };
  if (!Array.isArray(parsed)) {
    return { ok: false, error: L("cordis.patch.yml 顶层必须是 YAML 数组（loader patch entries）") };
  }
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: L("第 {0} 个 patch 条目必须是映射", [i + 1]) };
    }
  }
  return { ok: true, value: parsed };
}

/** Every string stored under an `id` or `name` key anywhere in the document. */
export function collectIdsAndNames(parsed) {
  const ids = new Set();
  const names = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' && typeof value === 'string') ids.add(value);
      if (key === 'name' && typeof value === 'string') names.add(value);
      visit(value);
    }
  };
  visit(parsed);
  return { ids, names };
}

function collectStrings(node, out = new Set()) {
  if (typeof node === 'string') { out.add(node); return out; }
  if (Array.isArray(node)) { node.forEach((item) => collectStrings(item, out)); return out; }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) { out.add(key); collectStrings(value, out); }
  }
  return out;
}

function readManifestStrings(manifestPath) {
  if (!manifestPath) return new Set();
  try {
    return collectStrings(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
  } catch {
    return new Set();
  }
}

export function findProfileConflicts(parsed, rows, manifestPath) {
  const { ids, names } = collectIdsAndNames(parsed);
  const manifest = readManifestStrings(manifestPath);
  const conflicts = [];
  for (const row of rows) {
    if (ids.has(row.id)) conflicts.push({ type: 'id', value: row.id, message: L("profile 已存在 id 为 {0} 的条目", [row.id]) });
    if (names.has(row.name)) conflicts.push({ type: 'name', value: row.name, message: L("profile 已存在插件 {0}", [row.name]) });
    if (manifest.has(row.name)) conflicts.push({ type: 'bundle', value: row.name, message: L("profile 已依赖同名 bundle {0}", [row.name]) });
  }
  if (manifest.has(SUITE_BUNDLE)) {
    conflicts.push({ type: 'bundle', value: SUITE_BUNDLE, message: L("profile 已依赖套件包 {0}", [SUITE_BUNDLE]) });
  }
  return conflicts;
}

/** Small LCS line diff for the dry-run preview. */
export function lineDiff(beforeText, afterText) {
  const a = beforeText === '' ? [] : beforeText.split(/\r?\n/);
  const b = afterText === '' ? [] : afterText.split(/\r?\n/);
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i] }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ op: '-', text: a[i] }); i += 1; }
    else { out.push({ op: '+', text: b[j] }); j += 1; }
  }
  while (i < n) { out.push({ op: '-', text: a[i] }); i += 1; }
  while (j < m) { out.push({ op: '+', text: b[j] }); j += 1; }
  return out;
}

function parseDocument(text, parse) {
  const parsed = parse(text);
  const valid = validatePatchDocument(parsed);
  if (!valid.ok) return valid;
  return { ok: true, value: valid.value };
}

/**
 * Read-only plan: diff + conflicts + preview of the resulting text.
 * @param {{ profilePath: string, rows?: object[], manifestPath?: string, parse?: Function }} options
 */
export function planProfileAppend(options) {
  const { profilePath, rows = DEFAULT_APPEND_ROWS, manifestPath, parse = parseYamlLite } = options;
  if (!profilePath || typeof profilePath !== 'string') {
    return { ok: false, code: 'bad_request', error: L("缺少 profilePath（profile 的 cordis.patch.yml 路径）") };
  }
  let existed = false;
  let before = '';
  try {
    before = fs.readFileSync(profilePath, 'utf8');
    existed = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      return { ok: false, code: 'profile_read_failed', error: L("读不到 {0}：{1}", [profilePath, String(error?.message ?? error)]) };
    }
  }
  let document;
  try {
    document = parseDocument(before, parse);
  } catch (error) {
    if (error instanceof YamlLiteError || error?.name === 'YamlLiteError') {
      return {
        ok: false, code: 'profile_parse_failed',
        error: L("cordis.patch.yml 解析失败：{0}", [error.message]),
        hint: L("先修复该文件（或从备份恢复）；本工具不会猜测格式。"),
      };
    }
    return { ok: false, code: 'profile_parse_failed', error: L("cordis.patch.yml 解析失败：{0}", [String(error?.message ?? error)]) };
  }
  if (!document.ok) {
    return {
      ok: false, code: 'profile_parse_failed', error: L("cordis.patch.yml 解析失败：{0}", [document.error]),
      hint: L("先修复该文件（或从备份恢复）；本工具不会猜测格式。"),
    };
  }

  let block;
  try {
    block = renderInsertBlock(rows);
  } catch (error) {
    return { ok: false, code: 'bad_request', error: String(error?.message ?? error) };
  }

  const effectiveManifest = manifestPath === undefined
    ? path.join(path.dirname(profilePath), 'package.json')
    : manifestPath;
  const conflicts = findProfileConflicts(document.value, rows, effectiveManifest);
  if (conflicts.length) {
    return {
      ok: false,
      code: 'profile_conflict',
      error: L("profile 已包含同名条目，已中止：{0}", [conflicts.map((item) => item.message).join(L("；"))]),
      hint: L("移除 profile 里已有的同名行/依赖后再试，或无需重复安装。"),
      conflicts,
    };
  }

  const needsSeparator = existed && before !== '' && !before.endsWith('\n');
  const nextText = `${before}${needsSeparator ? '\n' : ''}${block}`;
  return {
    ok: true,
    profilePath,
    existed,
    rows,
    conflicts: [],
    changed: nextText !== before,
    beforeSha256: existed ? sha256Text(before) : null,
    afterSha256: sha256Text(nextText),
    diff: lineDiff(before, nextText),
    preview: nextText,
  };
}

function backupFile(profilePath, now) {
  const dir = path.join(path.dirname(profilePath), '.backups');
  fs.mkdirSync(dir, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let candidate = path.join(dir, `${path.basename(profilePath)}.bak-${stamp}`);
  for (let i = 1; fs.existsSync(candidate); i += 1) candidate = path.join(dir, `${path.basename(profilePath)}.bak-${stamp}-${i}`);
  fs.copyFileSync(profilePath, candidate);
  return candidate;
}

function atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* renamed */ }
  }
}

/**
 * Dry-run (default) or apply the append.
 * @param {{
 *   profilePath: string, rows?: object[], manifestPath?: string,
 *   apply?: boolean, expectedSha?: string,
 *   now?: () => Date, parse?: Function, writeImpl?: (file: string, text: string) => void,
 * }} options
 */
export function appendProfilePatch(options) {
  const {
    apply = false, expectedSha, now = () => new Date(),
    parse = parseYamlLite, writeImpl = atomicWrite,
  } = options;
  const plan = planProfileAppend({ ...options, parse });
  if (!plan.ok) return plan;
  if (!apply) return { ...plan, dryRun: true, applied: false };
  if (expectedSha && expectedSha !== plan.beforeSha256) {
    return {
      ok: false, code: 'profile_changed', applied: false,
      error: L("cordis.patch.yml 在预检之后被改动过，请重新预检"), plan,
    };
  }
  if (!plan.changed) {
    return {
      ok: true, applied: true, changed: false, profilePath: plan.profilePath,
      diff: [], backup: null, afterSha256: plan.afterSha256,
    };
  }
  let backup = null;
  let before = '';
  if (plan.existed) {
    try {
      before = fs.readFileSync(plan.profilePath, 'utf8');
      backup = backupFile(plan.profilePath, now());
    } catch (error) {
      return { ok: false, code: 'profile_backup_failed', applied: false, error: L("备份失败：{0}", [String(error?.message ?? error)]) };
    }
  }
  try {
    writeImpl(plan.profilePath, plan.preview);
  } catch (error) {
    return { ok: false, code: 'profile_write_failed', applied: false, error: L("写入失败：{0}", [String(error?.message ?? error)]), backup };
  }

  // Re-parse what actually landed on disk; restore on any doubt.
  try {
    const written = fs.readFileSync(plan.profilePath, 'utf8');
    const reparsed = parseDocument(written, parse);
    if (!reparsed.ok) throw new Error(reparsed.error);
    const ids = collectIdsAndNames(reparsed.value).ids;
    for (const row of plan.rows) {
      if (!ids.has(row.id)) throw new Error(L("回读校验失败：找不到已追加的行 {0}", [row.id]));
    }
  } catch (error) {
    try {
      if (plan.existed) writeImpl(plan.profilePath, before);
      else fs.rmSync(plan.profilePath, { force: true });
    } catch { /* rollback best effort */ }
    return {
      ok: false, code: 'profile_verify_failed', applied: false, rolledBack: true, backup,
      error: L("写入后校验失败，已回滚：{0}", [String(error?.message ?? error)]),
    };
  }

  return {
    ok: true,
    applied: true,
    changed: true,
    profilePath: plan.profilePath,
    addedRows: plan.rows,
    diff: plan.diff,
    backup,
    beforeSha256: plan.beforeSha256,
    afterSha256: plan.afterSha256,
  };
}
