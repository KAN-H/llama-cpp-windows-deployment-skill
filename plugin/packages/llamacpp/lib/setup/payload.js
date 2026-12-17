/**
 * Launcher payload installation and contract probing (T12).
 *
 * The vendored skill under `packages/llamacpp/skill/` is the single source for
 * the launcher scripts the panel drives. Installing it into
 * `<launcherRoot>/launcher/` must be:
 *   - idempotent: a second run with no source change writes nothing;
 *   - non-destructive: a file the user edited after the last install is a
 *     conflict, reported with a diff-worthy list, never silently overwritten;
 *   - traceable: `.payload.json` records payloadVersion, skillVersion and the
 *     sha256 of every installed file so later upgrades can tell "unchanged
 *     since install" from "user modified this".
 *
 * The contract probe answers a different question: does the launcher currently
 * on disk understand the flags the panel sends? An old payload must produce a
 * clear "launcher too old" answer instead of a generic command failure.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCapture } from '../procs.js';
import { resolvePython } from '../launcher.js';
import { L } from '../msg.js';

export const DEFAULT_SKILL_ROOT = path.resolve(fileURLToPath(new URL('../../skill/', import.meta.url)));
export const PAYLOAD_RECORD = '.payload.json';

/**
 * Source (relative to `skill/`) -> destination (relative to `<launcherRoot>/launcher/`).
 * `gemma4-menu-scripts.bat` ships under its asset name and must land as the
 * SPECS name `start-Gemma4-Launcher.bat` so `--extract` recognizes it.
 */
export const PAYLOAD_FILES = [
  { source: 'scripts/launcher_gen/llama_hub.py', dest: 'llama_hub.py' },
  { source: 'scripts/launcher_gen/update_launchers.py', dest: 'update_launchers.py' },
  { source: 'scripts/launcher_gen/llama-hub.bat', dest: 'llama-hub.bat' },
  { source: 'scripts/launcher_gen/update-launchers.bat', dest: 'update-launchers.bat' },
  { source: 'references/assets/model-profiles.json', dest: 'model-profiles.json' },
  { source: 'references/assets/start-CPU-Toolcall-Launcher.bat', dest: 'start-CPU-Toolcall-Launcher.bat' },
  { source: 'references/assets/gemma4-menu-scripts.bat', dest: 'start-Gemma4-Launcher.bat' },
];

const HUB_CAPABILITY_FLAGS = {
  paramsPreview: '--params-preview',
  json: '--json',
  paramPlan: '--param-plan',
  paramPlanUnset: '--param-plan-unset',
  paramSet: '--param-set',
  paramUnset: '--param-unset',
  expectedSha: '--expected-sha',
  paramRestore: '--param-restore',
  backupSha: '--backup-sha',
};
const UPDATER_CAPABILITY_FLAGS = {
  acceptNew: '--accept-new',
  routerParams: '--router-params',
  routerPlan: '--router-plan',
  routerSet: '--router-set',
};
/** Capabilities the panel's structured parameter flow needs. */
const REQUIRED_HUB_CAPABILITIES = ['paramsPreview', 'json', 'paramPlan', 'paramSet', 'expectedSha', 'paramRestore', 'backupSha'];

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

/** Skill version from the `> **版本**: vX.Y.Z` line in SKILL.md. */
export function readSkillVersion(skillRoot = DEFAULT_SKILL_ROOT) {
  try {
    const text = fs.readFileSync(path.join(skillRoot, 'SKILL.md'), 'utf8');
    const match = text.match(/^>\s*\*\*版本\*\*:\s*(v?\d+\.\d+\.\d+)/m);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function payloadVersionOf(files) {
  const lines = Object.keys(files).sort().map((name) => `${name}:${files[name]}`);
  return sha256Buffer(lines.join('\n'));
}

function readPayloadRecord(launcherDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(launcherDir, PAYLOAD_RECORD), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.files !== 'object' || parsed.files === null) {
      return { record: null, corrupt: true };
    }
    return { record: parsed, corrupt: false };
  } catch (error) {
    if (error?.code === 'ENOENT') return { record: null, corrupt: false };
    return { record: null, corrupt: true };
  }
}

/**
 * Compare the vendored payload with what is installed. Read-only.
 * @param {{ launcherRoot: string, skillRoot?: string }} options
 */
export function planPayloadInstall({ launcherRoot, skillRoot = DEFAULT_SKILL_ROOT }) {
  if (!launcherRoot) {
    return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
  }
  const launcherDir = path.join(launcherRoot, 'launcher');
  const { record, corrupt } = readPayloadRecord(launcherDir);
  const previousFiles = record?.files && typeof record.files === 'object' ? record.files : {};
  const entries = [];
  const sourceFiles = {};
  const missingSource = [];

  for (const item of PAYLOAD_FILES) {
    const sourceFile = path.join(skillRoot, item.source);
    let bytes;
    try {
      bytes = fs.readFileSync(sourceFile);
    } catch {
      missingSource.push(item.source);
      continue;
    }
    const sha256 = sha256Buffer(bytes);
    sourceFiles[item.dest] = sha256;
    const destFile = path.join(launcherDir, item.dest);
    let action;
    let installedSha = null;
    let size = 0;
    try {
      const installed = fs.readFileSync(destFile);
      installedSha = sha256Buffer(installed);
      size = installed.length;
      if (installedSha === sha256) action = 'same';
      else if (previousFiles[item.dest] === installedSha) action = 'update';
      else action = 'conflict';
    } catch (error) {
      if (error?.code === 'ENOENT') action = 'create';
      else action = 'conflict';
    }
    entries.push({
      name: item.dest, source: item.source, dest: destFile, action,
      sha256, installedSha, installedSize: size, size: bytes.length,
    });
  }
  if (missingSource.length) {
    return {
      ok: false, code: 'payload_source_missing',
      error: L("技能载荷不完整，缺少源文件：{0}", [missingSource.join(', ')]),
      missingSource, entries,
    };
  }
  const payloadVersion = payloadVersionOf(sourceFiles);
  const conflicts = entries.filter((entry) => entry.action === 'conflict');
  const changes = entries.filter((entry) => entry.action === 'create' || entry.action === 'update');
  return {
    ok: true,
    launcherDir,
    skillRoot,
    skillVersion: readSkillVersion(skillRoot),
    payloadVersion,
    previous: record ? {
      payloadVersion: record.payloadVersion || null,
      skillVersion: record.skillVersion || null,
      installedAt: record.installedAt || null,
    } : null,
    recordCorrupt: corrupt,
    entries,
    changes,
    conflicts,
    upToDate: changes.length === 0 && conflicts.length === 0 && Boolean(record && record.payloadVersion === payloadVersion),
    needsRecord: !record || record.payloadVersion !== payloadVersion,
  };
}

function uniqueBackupDir(launcherDir, now) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const base = path.join(launcherDir, 'backup');
  let candidate = path.join(base, `payload-${stamp}`);
  for (let i = 1; fs.existsSync(candidate); i += 1) candidate = path.join(base, `payload-${stamp}-${i}`);
  return candidate;
}

function atomicWrite(file, bytes) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* already renamed */ }
  }
}

/**
 * Install (or preview) the vendored payload.
 * @param {{
 *   launcherRoot: string, skillRoot?: string,
 *   apply?: boolean, force?: boolean,
 *   now?: () => Date,
 * }} options
 */
export function installPayload(options) {
  const { apply = false, force = false, now = () => new Date() } = options;
  const plan = planPayloadInstall(options);
  if (!plan.ok) return plan;
  if (!apply) return { ...plan, dryRun: true, applied: false };
  if (plan.conflicts.length && !force) {
    return {
      ok: false,
      code: 'payload_conflict',
      applied: false,
      error: L("{0} 个载荷文件在安装后被修改过，拒绝静默覆盖：", [plan.conflicts.length])
        + plan.conflicts.map((entry) => entry.name).join(', '),
      hint: L("确认要覆盖时传 force: true（会先把当前文件备份到 launcher/backup/payload-*）。"),
      conflicts: plan.conflicts,
      plan,
    };
  }

  const launcherDir = plan.launcherDir;
  fs.mkdirSync(launcherDir, { recursive: true });
  const touched = plan.entries.filter((entry) => entry.action === 'create' || entry.action === 'update'
    || (entry.action === 'conflict' && force));
  let backupDir = null;
  if (touched.some((entry) => entry.action !== 'create') || touched.some((entry) => entry.action === 'conflict')) {
    backupDir = uniqueBackupDir(launcherDir, now());
    fs.mkdirSync(backupDir, { recursive: true });
    for (const entry of touched) {
      const destFile = entry.dest;
      if (fs.existsSync(destFile) && entry.action !== 'create') {
        fs.copyFileSync(destFile, path.join(backupDir, entry.name));
      }
    }
  }
  for (const entry of touched) {
    atomicWrite(entry.dest, fs.readFileSync(path.join(plan.skillRoot, entry.source)));
  }

  // After a successful apply every manifest entry on disk equals the source
  // (conflicts without force already returned above).
  const files = Object.fromEntries(plan.entries.map((entry) => [entry.name, entry.sha256]));

  const changedAnything = touched.length > 0 || plan.needsRecord;
  if (!changedAnything) {
    return {
      ok: true,
      applied: true,
      changed: [],
      unchanged: plan.entries.filter((entry) => entry.action === 'same').map((entry) => entry.name),
      backupDir: null,
      payload: {
        payloadVersion: plan.payloadVersion,
        skillVersion: plan.skillVersion,
        files,
        installedAt: plan.previous?.installedAt || null,
      },
    };
  }
  const record = {
    payloadVersion: plan.payloadVersion,
    skillVersion: plan.skillVersion,
    files,
    installedAt: (plan.previous && touched.length === 0) ? plan.previous.installedAt : now().toISOString(),
  };
  atomicWrite(path.join(launcherDir, PAYLOAD_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  return {
    ok: true,
    applied: true,
    changed: touched.map((entry) => ({ name: entry.name, action: entry.action })),
    unchanged: plan.entries.filter((entry) => entry.action === 'same').map((entry) => entry.name),
    backupDir,
    payload: record,
  };
}

function flagsIn(helpText) {
  const found = new Set();
  const pattern = /(--[a-z][a-z0-9-]*)/gi;
  let match;
  while ((match = pattern.exec(String(helpText || ''))) !== null) found.add(match[1].toLowerCase());
  return found;
}

function capabilitiesFor(flags, mapping) {
  const out = {};
  for (const [name, flag] of Object.entries(mapping)) out[name] = flags.has(flag);
  return out;
}

/**
 * Probe what the launcher on disk supports by asking its own `--help`.
 *
 * `llama_hub.py` forwards unknown flags to `update_launchers.py`, so the
 * router-knob flags live in the *updater's* help, not the hub's.
 *
 * @param {{ launcherRoot: string, pythonPath?: string, run?: Function, timeoutMs?: number }} options
 */
export async function probeLauncherContract(options = {}) {
  const { launcherRoot, pythonPath = '', run = spawnCapture, timeoutMs = 20000 } = options;
  if (!launcherRoot) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录") };
  const launcherDir = path.join(launcherRoot, 'launcher');
  const hub = path.join(launcherDir, 'llama_hub.py');
  const updater = path.join(launcherDir, 'update_launchers.py');
  if (!fs.existsSync(hub)) {
    return { ok: false, code: 'payload_missing', error: L("未安装启动器载荷：找不到 {0}", [hub]), hint: L("先执行 install-payload。") };
  }
  const python = resolvePython({ root: launcherRoot, pythonPath });
  const [hubHelp, updaterHelp] = await Promise.all([
    run(python.path, [hub, '--help'], timeoutMs),
    fs.existsSync(updater) ? run(python.path, [updater, '--help'], timeoutMs) : Promise.resolve({ status: -1, stdout: '', stderr: '' }),
  ]);
  const hubFlags = flagsIn(`${hubHelp.stdout || ''}\n${hubHelp.stderr || ''}`);
  const updaterFlags = flagsIn(`${updaterHelp.stdout || ''}\n${updaterHelp.stderr || ''}`);
  const capabilities = {
    ...capabilitiesFor(hubFlags, HUB_CAPABILITY_FLAGS),
    ...capabilitiesFor(updaterFlags, UPDATER_CAPABILITY_FLAGS),
  };
  const missing = REQUIRED_HUB_CAPABILITIES.filter((name) => capabilities[name] !== true);
  const old = missing.length > 0;
  return {
    ok: true,
    launcherDir,
    python: python.path,
    probeExit: { hub: hubHelp.status, updater: updaterHelp.status },
    capabilities,
    missing,
    old,
    compatible: !old,
    routerKnobs: capabilities.routerParams === true,
    hint: old
      ? L("启动器载荷过旧或不兼容：缺少 {0}。请升级载荷（install-payload）。", [missing.map((name) => HUB_CAPABILITY_FLAGS[name]).join(', ')])
      : (capabilities.routerParams ? null : L("当前载荷不支持 Router 级参数（缺少 --router-params）；其余参数接口可用。")),
  };
}
