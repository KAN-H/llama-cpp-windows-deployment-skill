/**
 * GGUF model directory inspection and import (T15).
 *
 * The wizard's "import a model" step must catch the mistakes that make a router
 * fail later instead of succeeding half-way:
 *   - a sharded checkpoint with a missing part (`-00001-of-00003.gguf` present,
 *     `-00002` absent) would load as a single bad file;
 *   - an empty/truncated .gguf file;
 *   - non-ASCII paths, which some Windows console code pages turn into garbage
 *     when a .bat passes them to llama-server.
 *
 * Read-only inspection is separate from the copy so callers can preview.
 */
import fs from 'node:fs';
import path from 'node:path';
import { L } from '../msg.js';

const SHARD_RE = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
const MMPROJ_RE = /^mmproj.*\.gguf$/i;
const DRAFT_RE = /^(?:mtp-|dspark-|dflash|eagle3-|lilicorr-)|(?:^|[-_])mtp[-_.]|draft/i;
const NON_ASCII_RE = /[^\x00-\x7F]/;

function issue(code, message, extra = {}) {
  return { code, message, ...extra };
}

function listGguf(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.gguf'))
    .map((entry) => {
      const file = path.join(dir, entry.name);
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* vanished */ }
      return { name: entry.name, path: file, size };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {string} dir
 */
export function inspectModelDir(dir) {
  const files = listGguf(dir);
  const mmproj = files.filter((file) => MMPROJ_RE.test(file.name));
  const drafts = files.filter((file) => DRAFT_RE.test(file.name) && !MMPROJ_RE.test(file.name));
  const main = files.filter((file) => !mmproj.includes(file) && !drafts.includes(file));

  const issues = [];
  const groups = new Map();
  for (const file of main) {
    const match = SHARD_RE.exec(file.name);
    if (!match) continue;
    const prefix = match[1];
    const total = Number(match[3]);
    const entry = groups.get(prefix) || { total, parts: new Map() };
    entry.parts.set(Number(match[2]), file.name);
    groups.set(prefix, entry);
  }
  for (const [prefix, group] of groups) {
    const missing = [];
    for (let part = 1; part <= group.total; part += 1) {
      if (!group.parts.has(part)) missing.push(`${prefix}-${String(part).padStart(5, '0')}-of-${String(group.total).padStart(5, '0')}.gguf`);
    }
    if (missing.length) {
      issues.push(issue('missing_shard', L("分片不完整：缺少 {0} 个分片", [missing.length]), {
        model: prefix, missing, hint: L("把所有分片（-00001-of-0000N 到 -0000N-of-0000N）放进同一个目录后再导入。"),
      }));
    }
  }
  if (files.length === 0) issues.push(issue('no_gguf', L("目录里没有 .gguf 文件"), { hint: L("把 GGUF 模型文件（分片要放全）放进模型目录。") }));
  for (const file of files) {
    if (file.size === 0) issues.push(issue('empty_file', L("{0} 是 0 字节", [file.name]), { file: file.name, hint: L("下载不完整；重新下载该文件。") }));
  }
  if (NON_ASCII_RE.test(dir)) {
    issues.push(issue('non_ascii_path', L("模型路径包含非 ASCII 字符：{0}", [dir]), {
      hint: L("某些 Windows 控制台代码页会把中文路径变成乱码导致加载失败；建议把模型放在纯英文/数字路径下。"),
      severity: 'warning',
    }));
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  return {
    name: path.basename(dir),
    dir,
    files: { gguf: files.map((file) => file.name), mmproj: mmproj.map((file) => file.name), draft: drafts.map((file) => file.name) },
    mainFiles: main.map((file) => file.name),
    sharded: groups.size > 0,
    shards: [...groups.entries()].map(([prefix, group]) => ({
      prefix, total: group.total, present: group.parts.size,
    })),
    mmproj: mmproj.length > 0,
    draft: drafts.length > 0,
    totalBytes,
    totalMiB: Math.round((totalBytes / 1024 ** 2) * 10) / 10,
    issues,
    ok: issues.every((item) => item.severity === 'warning'),
  };
}

/**
 * @param {{ chatDir: string }} options
 */
export function scanModels({ chatDir }) {
  if (!chatDir) return { ok: true, chatDir: '', exists: false, models: [], warnings: [] };
  let entries;
  try {
    entries = fs.readdirSync(chatDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, chatDir, exists: false, models: [], warnings: [] };
    return { ok: false, chatDir, error: String(error?.message ?? error), models: [], warnings: [] };
  }
  const models = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => inspectModelDir(path.join(chatDir, entry.name)))
    .filter((model) => model.files.gguf.length > 0);
  const warnings = [];
  for (const model of models) {
    for (const item of model.issues) {
      if (item.severity === 'warning') warnings.push({ model: model.name, ...item });
    }
  }
  return { ok: true, chatDir, exists: true, models, warnings };
}

function sanitizeName(name) {
  return String(name || '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '') || 'model';
}

/**
 * Work out where a GGUF (or a model directory) would land and whether the set
 * of files is complete. Nothing is copied here.
 * @param {{ source: string, chatDir: string }} options
 */
export function planModelImport({ source, chatDir }) {
  if (!chatDir) return { ok: false, code: 'bad_request', error: L("缺少模型目录（chatDir）") };
  if (!source) return { ok: false, code: 'bad_request', error: L("缺少 source（GGUF 文件或包含它的目录）") };
  let stat;
  try {
    stat = fs.statSync(source);
  } catch {
    return { ok: false, code: 'source_missing', error: L("找不到要导入的模型：{0}", [source]), hint: L("确认路径存在。") };
  }

  let sourceDir = path.dirname(source);
  let files;
  let name;
  if (stat.isDirectory()) {
    sourceDir = source;
    name = path.basename(source);
    files = listGguf(sourceDir);
  } else {
    if (!source.toLowerCase().endsWith('.gguf')) {
      return { ok: false, code: 'bad_source', error: L("不是 .gguf 文件：{0}", [source]) };
    }
    // A shard or a file inside a dedicated model folder brings its siblings.
    const siblings = listGguf(sourceDir);
    const shard = SHARD_RE.exec(path.basename(source));
    const hasSiblingModel = siblings.some((file) => MMPROJ_RE.test(file.name) || SHARD_RE.test(file.name));
    if (shard || hasSiblingModel) {
      name = path.basename(sourceDir);
      files = siblings;
    } else {
      name = path.basename(source).replace(/\.gguf$/i, '');
      files = siblings.filter((file) => file.name === path.basename(source));
    }
  }
  const gguf = files.filter((file) => !MMPROJ_RE.test(file.name));
  if (gguf.length === 0) {
    return { ok: false, code: 'no_gguf', error: L("{0} 里没有 .gguf 模型文件", [source]), hint: L("选择一个 .gguf 文件，或包含 .gguf 的模型目录。") };
  }

  const issues = [];
  const groups = new Map();
  for (const file of gguf) {
    const match = SHARD_RE.exec(file.name);
    if (!match) continue;
    const entry = groups.get(match[1]) || { total: Number(match[3]), parts: new Set() };
    entry.parts.add(Number(match[2]));
    groups.set(match[1], entry);
  }
  for (const [prefix, group] of groups) {
    const missing = [];
    for (let part = 1; part <= group.total; part += 1) {
      if (!group.parts.has(part)) missing.push(`${prefix}-${String(part).padStart(5, '0')}-of-${String(group.total).padStart(5, '0')}.gguf`);
    }
    if (missing.length) issues.push(issue('missing_shard', L("分片不完整：缺少 {0}", [missing.join(', ')]), { missing }));
  }
  const empty = files.filter((file) => file.size === 0).map((file) => file.name);
  if (empty.length) issues.push(issue('empty_file', L("这些文件是 0 字节：{0}", [empty.join(', ')]), { files: empty }));
  if (issues.length) {
    return {
      ok: false,
      code: issues[0].code === 'missing_shard' ? 'missing_shard' : issues[0].code,
      error: issues[0].message,
      hint: issues[0].code === 'missing_shard'
        ? L("补齐缺失的分片（所有 -XXXXX-of-XXXXX.gguf 放同一目录）后再导入。")
        : L("重新下载损坏/空文件后再导入。"),
      issues,
    };
  }

  const modelName = sanitizeName(name);
  const destDir = path.join(chatDir, modelName);
  const warnings = [];
  if (NON_ASCII_RE.test(destDir)) {
    warnings.push(issue('non_ascii_path', L("目标路径包含非 ASCII 字符：{0}", [destDir]), {
      severity: 'warning',
      hint: L("某些 Windows 控制台代码页会让中文路径在 .bat 中乱码；建议模型目录使用纯英文路径。"),
    }));
  }
  if (fs.existsSync(destDir)) {
    return {
      ok: false, code: 'model_exists',
      error: L("目标目录已存在：{0}", [destDir]),
      hint: L("模型目录里已有同名目录；改一下源目录名，或先移除旧目录后再导入。"),
      destDir, modelName,
    };
  }
  return {
    ok: true,
    source, sourceDir, chatDir, destDir, modelName,
    files: files.map((file) => ({ name: file.name, size: file.size })),
    mmproj: files.some((file) => MMPROJ_RE.test(file.name)),
    draft: files.some((file) => DRAFT_RE.test(file.name) && !MMPROJ_RE.test(file.name)),
    sharded: groups.size > 0,
    warnings,
  };
}

/**
 * Copy the validated files into `<chatDir>/<modelName>/`. Never moves: the
 * source stays where the user put it.
 * @param {{ source: string, chatDir: string }} options
 */
export function importModel({ source, chatDir }) {
  const plan = planModelImport({ source, chatDir });
  if (!plan.ok) return plan;
  try {
    fs.mkdirSync(plan.destDir, { recursive: true });
    for (const file of plan.files) {
      fs.copyFileSync(path.join(plan.sourceDir, file.name), path.join(plan.destDir, file.name));
    }
  } catch (error) {
    try { fs.rmSync(plan.destDir, { recursive: true, force: true }); } catch { /* best effort */ }
    return { ok: false, code: 'copy_failed', error: L("复制模型失败：{0}", [String(error?.message ?? error)]), destDir: plan.destDir };
  }
  const inspected = inspectModelDir(plan.destDir);
  return {
    ok: true,
    destDir: plan.destDir,
    modelName: plan.modelName,
    copied: plan.files.map((file) => file.name),
    warnings: plan.warnings,
    model: inspected,
  };
}
