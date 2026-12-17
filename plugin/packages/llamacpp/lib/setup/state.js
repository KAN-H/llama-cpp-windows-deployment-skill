/**
 * Setup wizard state (T15): one read that answers "what is still missing?".
 *
 * Sources of truth, in order: the files on disk under `<launcherRoot>`
 * (llama-server.exe, launcher/.payload.json, models/), the launcher contract
 * probe, the router port and `/health`, and the two small records the plugin
 * writes under userData (install-record.json, smoke.json).
 */
import fs from 'node:fs';
import path from 'node:path';
import { httpGetJson, tcpProbe } from '../probe.js';
import { scanModels } from './models.js';
import { PAYLOAD_RECORD } from './payload.js';
import { resolveManagedIniPath } from './router.js';
import { L } from '../msg.js';

export function readChatDir(launcherRoot) {
  const registry = path.join(launcherRoot, 'launcher', 'launcher-models.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(registry, 'utf8'));
    if (typeof parsed.chat_dir === 'string' && parsed.chat_dir.trim()) return parsed.chat_dir.trim();
  } catch { /* fall through */ }
  return path.join(launcherRoot, 'models');
}

function readJson(file) {
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function readInstallRecord(userDataDir) {
  return readJson(userDataDir ? path.join(userDataDir, 'install-record.json') : '');
}

export function readSmokeRecord(userDataDir) {
  return readJson(userDataDir ? path.join(userDataDir, 'smoke.json') : '');
}

export function readPayloadInfo(launcherRoot) {
  const file = path.join(launcherRoot, 'launcher', PAYLOAD_RECORD);
  const record = readJson(file);
  if (!record) return { installed: false, path: file, skillVersion: null, payloadVersion: null, installedAt: null };
  return {
    installed: true,
    path: file,
    skillVersion: record.skillVersion ?? null,
    payloadVersion: record.payloadVersion ?? null,
    installedAt: record.installedAt ?? null,
    files: record.files && typeof record.files === 'object' ? Object.keys(record.files).length : 0,
  };
}

/**
 * @param {{
 *   launcherRoot: string,
 *   chatDir?: string,
 *   userDataDir?: string,
 *   routerBase: string,
 *   routerPort: number,
 *   probePort?: Function,
 *   getJson?: Function,
 *   probeContract?: Function,
 *   timeoutMs?: number,
 * }} options
 */
export async function collectSetupState(options) {
  const {
    launcherRoot, chatDir: explicitChatDir, userDataDir, routerBase, routerPort,
    probePort = tcpProbe, getJson = httpGetJson, probeContract, timeoutMs = 1500,
  } = options;
  if (!launcherRoot) {
    return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录（launcherRoot）") };
  }
  const chatDir = explicitChatDir || readChatDir(launcherRoot);
  const exe = path.join(launcherRoot, 'llama-server.exe');
  let binaryStat = null;
  try { binaryStat = fs.statSync(exe); } catch { /* missing */ }
  const installRecord = readInstallRecord(userDataDir);
  const binary = {
    exists: Boolean(binaryStat && binaryStat.isFile()),
    path: exe,
    bytes: binaryStat?.size ?? 0,
    version: installRecord?.version ?? null,
    build: installRecord?.build ?? null,
    variant: installRecord?.variant ?? null,
  };

  const payload = readPayloadInfo(launcherRoot);
  let contract = null;
  if (typeof probeContract === 'function' && payload.installed) {
    try { contract = await probeContract(); } catch (error) { contract = { ok: false, error: String(error?.message ?? error) }; }
  }
  payload.contract = contract ? {
    ok: contract.ok === true,
    compatible: contract.compatible === true,
    old: contract.old === true,
    missing: contract.missing || [],
    routerKnobs: contract.routerKnobs === true,
    hint: contract.hint || null,
  } : null;

  const models = scanModels({ chatDir });
  const healthyModel = models.models.some((model) => model.ok);
  const brokenModels = models.models.filter((model) => !model.ok);

  // The Router cannot start without this file; it is written by
  // `llama_hub.py --fix-moe --accept-new --yes` after models are scanned.
  const iniPath = resolveManagedIniPath(launcherRoot);
  let iniExists = false;
  try { iniExists = fs.statSync(iniPath).isFile(); } catch { iniExists = false; }
  const config = { iniPath, exists: iniExists };

  const port = Math.trunc(Number(routerPort));
  let listening = false;
  try {
    const probe = await probePort(port, { timeoutMs: 400 });
    listening = probe.listening === true;
  } catch { listening = false; }
  let healthy = false;
  if (listening) {
    try {
      const health = await getJson(`${routerBase}/health`, { timeoutMs });
      healthy = health.ok === true && (health.json?.status === undefined || health.json?.status === 'ok');
    } catch { healthy = false; }
  }
  const routerRecord = readJson(userDataDir ? path.join(userDataDir, 'router.json') : '');
  const router = {
    port, base: routerBase, listening, healthy,
    managedPid: routerRecord?.port === port ? (routerRecord.pid ?? null) : null,
  };
  const smoke = readSmokeRecord(userDataDir);
  const smokeDone = Boolean(smoke && smoke.ok === true);

  const payloadDone = payload.installed && payload.contract?.compatible !== false;
  const steps = [
    { id: 'binary', title: L("安装 llama.cpp"), done: binary.exists },
    { id: 'payload', title: L("安装启动器载荷"), done: payloadDone },
    { id: 'model', title: L("导入 GGUF 模型并生成配置"), done: healthyModel && payload.installed && iniExists },
    { id: 'router', title: L("启动 Router 并通过 /health"), done: listening && healthy },
    { id: 'smoke', title: L("完成一次真实推理"), done: smokeDone },
  ];
  let nextStep = 'ready';
  if (!binary.exists) nextStep = 'install-llamacpp';
  else if (!payload.installed) nextStep = 'install-payload';
  else if (payload.contract && payload.contract.compatible === false) nextStep = 'upgrade-payload';
  else if (brokenModels.length && !healthyModel) nextStep = 'fix-model';
  else if (models.models.length === 0) nextStep = 'import-model';
  else if (!iniExists) nextStep = 'apply-update';
  else if (listening && !healthy) nextStep = 'port-conflict';
  else if (!(listening && healthy)) nextStep = 'start-router';
  else if (!smokeDone) nextStep = 'run-inference';

  const warnings = [];
  if (payload.contract?.old) {
    warnings.push({ code: 'launcher_contract_old', message: payload.contract.hint || L("启动器载荷过旧，请升级载荷") });
  }
  for (const model of models.models) {
    for (const item of model.issues) warnings.push({ model: model.name, code: item.code, message: item.message, hint: item.hint || null });
  }
  if (listening && !healthy) {
    warnings.push({
      code: 'router_port_busy',
      message: L("Router 端口 {0} 被占用，但 /health 不是 ok", [port]),
      hint: L("若是其他程序占用该端口，请关闭它或在配置里改端口；若是尚未就绪的 Router，请稍后刷新。"),
    });
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    launcherRoot,
    chatDir,
    binary,
    payload,
    models,
    config,
    router,
    smoke: smoke ? { ok: smoke.ok === true, model: smoke.model ?? null, at: smoke.at ?? null } : null,
    steps,
    nextStep,
    warnings,
  };
}
