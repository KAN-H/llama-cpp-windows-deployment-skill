/**
 * 只读配置读取器（inventory / ini / docs）。
 *
 * 纪律（playbook §1.1）：这里**只读文件**，不做任何启动器业务计算 ——
 * 显存估算、参数校验、草稿配对仍然只由 Python CLI 产出（见 --params-preview --json /
 * --audit-drafts）。本文件回答的是"启动器目录里现在有什么"，不是"哪个模型能跑"。
 *
 * 安全：所有输出过 redactDeep()；单文件读取有 256KB 上限；docs 只按 basename 白名单取
 * （拒绝 .. / 斜杠 / 盘符），ini 只认 preset-overrides.json 自己记录的 ini_path。
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { resolveLauncherRoot } from './launcher.js';
import { redactDeep } from './redact.js';
import { L } from './msg.js';

const MAX_TEXT_BYTES = 256 * 1024;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const VIEWABLE_EXT = new Set(['.md', '.txt']);
const INI_PATH_HEAD_BYTES = 8 * 1024;

function readJson(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_JSON_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function fileInfo(file, label) {
  try {
    const stat = fs.statSync(file);
    return { id: label, path: file, exists: stat.isFile(), bytes: stat.size, mtimeMs: stat.mtimeMs };
  } catch (error) {
    return { id: label, path: file, exists: false, bytes: 0, mtimeMs: null, error: String(error?.code ?? error?.message ?? error) };
  }
}

/** 启动器根与 launcher/ 子目录。 */
function layout(cfg) {
  const resolved = resolveLauncherRoot(cfg.launcherRoot);
  const root = resolved.root;
  return {
    root,
    rootExists: resolved.rootExists,
    rootSource: resolved.source,
    reason: resolved.reason,
    launcherDir: root ? path.join(root, 'launcher') : '',
    docsDir: root ? path.join(root, 'launcher', 'docs') : '',
  };
}

/**
 * 启动器目录快照：配置文件 stat + docs 列表 + 草稿健康 + 全局参数 + ini 位置。
 * @param {object} cfg
 */
export function readInventory(cfg) {
  const info = layout(cfg);
  if (!info.root) {
    return redactDeep({
      ok: false,
      error: info.reason || L("未配置 launcherRoot"),
      code: 'launcher_root_missing',
      generatedAt: new Date().toISOString(),
    });
  }
  const files = [
    fileInfo(path.join(info.launcherDir, 'preset-overrides.json'), 'preset-overrides'),
    fileInfo(path.join(info.launcherDir, 'launcher-models.json'), 'launcher-models'),
    fileInfo(path.join(info.launcherDir, 'model-profiles.json'), 'model-profiles'),
    fileInfo(path.join(info.launcherDir, 'draft-health.json'), 'draft-health'),
    fileInfo(path.join(info.launcherDir, 'draft-blacklist.json'), 'draft-blacklist'),
  ];
  const overrides = readJson(path.join(info.launcherDir, 'preset-overrides.json')) || {};
  const health = readJson(path.join(info.launcherDir, 'draft-health.json')) || {};
  const blacklist = readJson(path.join(info.launcherDir, 'draft-blacklist.json')) || {};
  const registry = readJson(path.join(info.launcherDir, 'launcher-models.json')) || {};

  let docs = [];
  try {
    docs = fs.readdirSync(info.docsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(info.docsDir, entry.name);
        let stat = { size: 0, mtimeMs: null };
        try { stat = fs.statSync(file); } catch { /* 忽略 */ }
        return {
          name: entry.name,
          bytes: stat.size,
          mtimeMs: stat.mtimeMs,
          viewable: VIEWABLE_EXT.has(path.extname(entry.name).toLowerCase()) && stat.size <= MAX_TEXT_BYTES,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch { /* docs 目录不存在就是空列表 */ }

  const iniPath = typeof overrides.ini_path === 'string' ? overrides.ini_path : '';
  const pairs = Array.isArray(health.pairs) ? health.pairs : [];
  return redactDeep({
    ok: true,
    generatedAt: new Date().toISOString(),
    launcherRoot: info.root,
    rootSource: info.rootSource,
    launcherDir: info.launcherDir,
    docsDir: info.docsDir,
    chatDir: typeof registry.chat_dir === 'string' ? registry.chat_dir : '',
    files,
    docs,
    ini: iniPath ? fileInfo(iniPath, 'models-config.ini') : { id: 'models-config.ini', path: '', exists: false, bytes: 0, mtimeMs: null },
    global: overrides.global || {},
    counts: {
      models: Object.keys(overrides.models || {}).length,
      drafts: Array.isArray(health.drafts) ? health.drafts.length : 0,
      pairs: pairs.length,
      pairsFailed: pairs.filter((item) => item && item.ok === false).length,
      blacklisted: Array.isArray(blacklist.drafts) ? blacklist.drafts.length : 0,
      docs: docs.length,
    },
    drafts: {
      generated: health.generated || null,
      files: (Array.isArray(health.drafts) ? health.drafts : []).slice(0, 40).map((item) => ({
        file: item.file ?? null,
        size: item.size ?? null,
        arch: item.arch ?? null,
        layers: item.layers ?? null,
        metaOk: item.meta_ok ?? null,
        metaNote: item.meta_note ?? null,
      })),
      pairs: pairs.slice(0, 40).map((item) => ({
        model: item.model ?? null,
        draft: item.draft ?? null,
        ok: item.ok ?? null,
        expected: item.expected ?? null,
        reason: item.reason ?? null,
        crash: item.crash ?? null,
        seconds: item.seconds ?? null,
      })),
      blacklist: (Array.isArray(blacklist.drafts) ? blacklist.drafts : []).slice(0, 40),
    },
  });
}

/**
 * 从 preset-overrides.json 头部取 ini_path（只读前 8KB + 正则，避免每次轮询解析 60KB JSON）。
 * 拿不到就退回整份解析；再拿不到返回 ''。任何异常都吞掉（新鲜度检查不该因此抛）。
 */
function readIniPathFromOverrides(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return '';
    const size = Math.min(stat.size, INI_PATH_HEAD_BYTES);
    const buffer = Buffer.alloc(size);
    const handle = fs.openSync(file, 'r');
    try {
      fs.readSync(handle, buffer, 0, size, 0);
    } finally {
      fs.closeSync(handle);
    }
    const match = buffer.toString('utf8').match(/"ini_path"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (match) return String(JSON.parse(`"${match[1]}"`)).trim();
    const parsed = readJson(file) || {};
    return typeof parsed.ini_path === 'string' ? parsed.ini_path.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 启动器最近一次**成功应用**留下的印记：`launcher/backup/.last-apply.json`
 * （由 update_launchers.py 的 write_apply_stamp 写；含它处理过的 overrides sha256）。
 * 读不到 / 格式不对 → null（调用方退回 mtime 口径）。
 */
function readApplyStamp(root) {
  try {
    const file = path.join(root, 'launcher', 'backup', '.last-apply.json');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 4096) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      at: typeof parsed.at === 'string' ? parsed.at : null,
      overridesSha256: typeof parsed.overridesSha256 === 'string' ? parsed.overridesSha256 : '',
      iniPath: typeof parsed.iniPath === 'string' ? parsed.iniPath : null,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

/** 文件 sha256；读不到返回 ''（新鲜度检查不该因此抛）。 */
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/**
 * 新鲜度（2026-12-06）：preset-overrides.json（意图）vs models-config.ini（真值）。
 *
 * 为什么需要它：面板「参数」表读的是 overrides —— `params_rows()` 的 `value` /
 * `effective` 全由 overrides 算出，而 Router 启动时只认 ini。写入后不重建时两边会
 * 长期不一致，面板却没有任何标记，于是出现「面板 31、加载 29」（2026-12-06 现场）。
 *
 * 只做两次 statSync + 一次 8KB 头部读取，可被状态轮询调用。
 * 判断口径宁严勿松：ini 不存在 / 没有 ini_path / 比 overrides 旧 → stale=true。
 *
 * @param {object} cfg
 */
export function readFreshness(cfg) {
  const info = layout(cfg);
  const generatedAt = new Date().toISOString();
  if (!info.root) {
    return {
      ok: false, code: 'launcher_root_missing',
      error: info.reason || L("未配置 launcherRoot"),
      stale: null, staleMs: null, reason: null, generatedAt,
    };
  }
  const overridesPath = path.join(info.launcherDir, 'preset-overrides.json');
  const overrides = fileInfo(overridesPath, 'preset-overrides');
  if (!overrides.exists) {
    return {
      ok: true, overrides, ini: null,
      stale: false, staleMs: null,
      reason: L("preset-overrides.json 不存在：还没有参数源，无需重建"),
      generatedAt,
    };
  }
  const iniPath = readIniPathFromOverrides(overridesPath);
  if (!iniPath) {
    return {
      ok: true, overrides, ini: null,
      stale: true, staleMs: null,
      reason: L("preset-overrides.json 里没有 ini_path：ini 还没生成过，先跑一次「应用更新（--yes）」"),
      generatedAt,
    };
  }
  const ini = fileInfo(iniPath, 'models-config.ini');
  if (!ini.exists) {
    return {
      ok: true, overrides, ini,
      stale: true, staleMs: null, staleBy: 'missing-ini',
      reason: L("models-config.ini 不存在：先跑一次「应用更新（--yes）」"),
      generatedAt,
    };
  }
  // 首选"内容口径"：启动器每次成功应用（含"无需改动"）都会写
  // launcher/backup/.last-apply.json，记下它处理过的 overrides sha256。
  // 只比 mtime 会把"把值改回原值再保存"误判成待重建 —— 那次重建确实跑了，
  // 只是没东西可写，ini 的 mtime 不会前进（2026-12-06 真机回测撞到）。
  const stamp = readApplyStamp(info.root);
  const overridesSha256 = sha256File(overridesPath);
  // stamp 必须属于同一个 ini（多 launcherRoot / 换过 ini_path 时不认它的 sha），
  // 否则"另一个根的旧 sha"可能刚好等于当前 overrides，把真正待重建的改动藏起来。
  const stampMatchesThisIni = Boolean(stamp && stamp.overridesSha256
    && (!stamp.iniPath || path.resolve(stamp.iniPath).toLowerCase() === path.resolve(iniPath).toLowerCase()));
  if (stampMatchesThisIni) {
    const stale = overridesSha256 !== stamp.overridesSha256;
    return {
      ok: true, overrides, ini, stale,
      staleMs: stale ? Math.max(0, Number(overrides.mtimeMs) - Number(ini.mtimeMs)) : 0,
      staleBy: 'content',
      overridesSha256,
      stamp,
      reason: stale
        ? L("preset-overrides.json 在上次成功重建之后又被改过：这些改动还没重建，Router 仍用旧值")
        : null,
      generatedAt,
    };
  }
  // 没有 stamp（老启动器/首次）：退回 mtime 口径。
  const stale = Number(overrides.mtimeMs) > Number(ini.mtimeMs);
  return {
    ok: true, overrides, ini, stale,
    staleMs: stale ? Math.max(0, Number(overrides.mtimeMs) - Number(ini.mtimeMs)) : 0,
    staleBy: 'mtime',
    overridesSha256,
    stamp: null,
    reason: stale
      ? L("preset-overrides.json 比 models-config.ini 新：写入的改动还没重建，Router 仍用旧值")
      : null,
    generatedAt,
  };
}

/**
 * 生成物 models-config.ini 的内容（只读）。
 * 只接受 preset-overrides.json 自己记录的 ini_path —— 不接受调用方传路径。
 * @param {object} cfg
 */
export function readIni(cfg) {
  const info = layout(cfg);
  if (!info.root) return { ok: false, error: info.reason || L("未配置 launcherRoot"), code: 'launcher_root_missing' };
  const overrides = readJson(path.join(info.launcherDir, 'preset-overrides.json')) || {};
  const iniPath = typeof overrides.ini_path === 'string' ? overrides.ini_path.trim() : '';
  if (!iniPath) return { ok: false, error: L("preset-overrides.json 里没有 ini_path：先跑一次「应用更新」生成 ini"), code: 'ini_path_missing' };
  if (!path.isAbsolute(iniPath)) return { ok: false, error: L("ini_path 不是绝对路径：{0}", [iniPath]), code: 'ini_path_invalid' };
  let stat;
  try {
    stat = fs.statSync(iniPath);
  } catch (error) {
    return { ok: false, error: L("读不到 {0}（{1}）", [iniPath, String(error?.code ?? error?.message ?? error)]), code: 'ini_missing' };
  }
  if (!stat.isFile()) return { ok: false, error: L("不是文件：{0}", [iniPath]), code: 'ini_not_file' };
  const readBytes = Math.min(stat.size, MAX_TEXT_BYTES);
  const handle = fs.openSync(iniPath, 'r');
  let text = '';
  try {
    const buffer = Buffer.alloc(readBytes);
    const read = fs.readSync(handle, buffer, 0, readBytes, 0);
    text = buffer.subarray(0, read).toString('utf8');
  } finally {
    fs.closeSync(handle);
  }
  return redactDeep({
    ok: true,
    path: iniPath,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
    truncated: stat.size > MAX_TEXT_BYTES,
    text,
  });
}

/**
 * launcher/docs 下的文档内容（只读，basename 白名单 + 扩展名白名单）。
 * @param {object} cfg
 * @param {string} name
 */
export function readDoc(cfg, name) {
  const info = layout(cfg);
  if (!info.root) return { ok: false, error: info.reason || L("未配置 launcherRoot"), code: 'launcher_root_missing' };
  const requested = String(name || '').trim();
  if (!requested) return { ok: false, error: L("缺少 name（文档文件名）"), code: 'bad_request' };
  // 只接受纯文件名：拒绝目录分隔符、..、盘符、控制字符。
  if (requested !== path.basename(requested) || /[\\/:*?"<>|\u0000-\u001f]/.test(requested) || requested.startsWith('.')) {
    return { ok: false, error: L("非法文档名：{0}", [requested]), code: 'bad_name' };
  }
  if (!VIEWABLE_EXT.has(path.extname(requested).toLowerCase())) {
    return { ok: false, error: L("只支持查看 {0} 文件", [[...VIEWABLE_EXT].join(' / ')]), code: 'bad_ext' };
  }
  const file = path.join(info.docsDir, requested);
  if (path.dirname(file) !== info.docsDir) return { ok: false, error: L("路径越界"), code: 'bad_name' };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    return { ok: false, error: L("读不到 {0}（{1}）", [requested, String(error?.code ?? error?.message ?? error)]), code: 'doc_missing' };
  }
  if (!stat.isFile()) return { ok: false, error: L("不是文件：{0}", [requested]), code: 'doc_not_file' };
  const readBytes = Math.min(stat.size, MAX_TEXT_BYTES);
  const handle = fs.openSync(file, 'r');
  let text = '';
  try {
    const buffer = Buffer.alloc(readBytes);
    const read = fs.readSync(handle, buffer, 0, readBytes, 0);
    text = buffer.subarray(0, read).toString('utf8');
  } finally {
    fs.closeSync(handle);
  }
  return redactDeep({
    ok: true,
    name: requested,
    path: file,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
    truncated: stat.size > MAX_TEXT_BYTES,
    text,
  });
}
