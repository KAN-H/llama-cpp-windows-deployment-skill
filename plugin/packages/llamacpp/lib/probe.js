/**
 * 状态探测（P5 v2 §3.3）：端口 TCP 探活 + router /health + shim /shim/status 汇总。
 *
 * 关键决策（评审 B1）：**当前 loaded 模型的唯一真源是 shim 的 /shim/status**。
 * 8082 只豁免 /health 与静态 UI，/v1/models 需要 key；无 key 直连会在 router 窗口
 * 刷 `unauthorized: Invalid API Key`，还会污染面板要展示的日志。
 *
 * 每个字段都带 `source`，读不到就保留字段 + 写原因（不省略、不抛）。
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { resolveLauncherRoot, resolvePython, targetAvailable } from './launcher.js';
import { redactDeep } from './redact.js';
import { L } from './msg.js';

/** 端口键顺序与启动器一致（llama_hub.py 的 LAUNCHERS）。 */
export const PORT_KEYS = ['gemma4', 'embed', 'router', 'qwen', 'cpu'];

/** 端口 → 展示名 / 启动脚本（键名与入口都不自创）。 */
export const PORT_META = {
  gemma4: { label: 'Gemma4 菜单启动器', bat: 'launcher\\start-Gemma4-Launcher.bat', interactive: true },
  embed: { label: '向量 / 嵌入服务', bat: 'launcher\\start-embedding.bat', interactive: false },
  router: { label: 'Router 多模型统一入口（推荐）', bat: 'launcher\\models-config.bat', interactive: false },
  qwen: { label: 'Qwen 菜单启动器', bat: 'launcher\\start-Qwen-Launcher.bat', interactive: true },
  cpu: { label: '纯 CPU 工具调用', bat: 'launcher\\start-CPU-Toolcall-Launcher.bat', interactive: true },
};

/**
 * TCP 探活（只连不发数据）。
 * @param {number} port
 * @param {{ host?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ listening: boolean, error?: string, ms: number }>}
 */
export function tcpProbe(port, { host = '127.0.0.1', timeoutMs = 500 } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    const finish = (listening, error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ listening, error, ms: Date.now() - started });
    };
    socket.setTimeout(Math.max(100, Math.trunc(timeoutMs)));
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, 'timeout'));
    socket.once('error', (error) => finish(false, String(error?.code ?? error?.message ?? error)));
    try {
      socket.connect(port, host);
    } catch (error) {
      finish(false, String(error?.message ?? error));
    }
  });
}

/**
 * 极简 GET JSON（不引入依赖；只用本机 http）。
 * @param {string} url
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, status: number, json: any, text: string, error?: string, ms: number }>}
 */
export function httpGetJson(url, { timeoutMs = 2000 } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      resolve({ ok: false, status: 0, json: null, text: '', error: L("URL 非法：{0}", [url]), ms: Date.now() - started });
      return;
    }
    if (target.protocol !== 'http:') {
      resolve({ ok: false, status: 0, json: null, text: '', error: L("只允许 http: 端点（收到 {0}）", [target.protocol]), ms: Date.now() - started });
      return;
    }
    const request = http.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: { accept: 'application/json' },
      timeout: Math.max(200, Math.trunc(timeoutMs)),
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        if (body.length < 512 * 1024) body += chunk;
      });
      response.on('end', () => {
        let json = null;
        try {
          json = body ? JSON.parse(body) : null;
        } catch {
          json = null;
        }
        const status = response.statusCode ?? 0;
        resolve({
          ok: status >= 200 && status < 300 && json !== null,
          status,
          json,
          text: body.slice(0, 8192),
          error: undefined,
          ms: Date.now() - started,
        });
      });
    });
    request.on('timeout', () => {
      request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    });
    request.on('error', (error) => {
      resolve({
        ok: false, status: 0, json: null, text: '',
        error: String(error?.code ?? error?.message ?? error),
        ms: Date.now() - started,
      });
    });
    request.end();
  });
}

/** 从 shim 载荷里只取面板需要的字段（避免把整包原样塞进面板）。 */
function pickShim(json) {
  const asRef = (value) => (value && typeof value === 'object' && typeof value.id === 'string'
    ? { id: value.id, aliases: Array.isArray(value.aliases) ? value.aliases.slice(0, 8) : [] }
    : null);
  const loaded = asRef(json?.loaded);
  const sleepingList = Array.isArray(json?.sleeping)
    ? json.sleeping.map(asRef).filter((item) => item !== null)
    : [];
  // active/activeState 是 shim 2026-12-01 起的新口径：loaded 优先，其次 sleeping。
  // 老版本 shim 没有这两个字段 → 退回"loaded 就是 active"，行为不变。
  const active = asRef(json?.active) ?? loaded ?? sleepingList[0] ?? null;
  const activeState = typeof json?.activeState === 'string'
    ? json.activeState
    : (loaded ? 'loaded' : (sleepingList.length > 0 ? 'sleeping' : null));
  const candidates = Array.isArray(json?.candidates)
    ? json.candidates
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => ({ id: item.id, status: item.status ?? 'unknown' }))
    : [];
  return {
    loaded,
    sleeping: sleepingList,
    active,
    activeState,
    policy: typeof json?.policy === 'string' ? json.policy : (json?.config?.policy ?? null),
    candidates,
    upstreamReachable: json?.upstreamReachable ?? null,
    probeError: json?.probeError ?? null,
    resolvedModel: json?.resolvedModel ?? null,
    lastDetectedAt: json?.lastDetectedAt ?? null,
    probeCacheAgeMs: json?.probeCacheAgeMs ?? null,
    // 只有"等没等到凭据"这类元信息，不含任何凭据值（实测形状）。
    credentials: json?.credentials && typeof json.credentials === 'object'
      ? { waitMs: json.credentials.waitMs ?? null, readyAfterMs: json.credentials.readyAfterMs ?? null }
      : null,
    startupProbe: json?.startupProbe && typeof json.startupProbe === 'object'
      ? {
        at: json.startupProbe.at ?? null,
        ok: json.startupProbe.ok ?? null,
        usedKey: json.startupProbe.usedKey ?? null,
        keySource: json.startupProbe.keySource ?? null,
        error: json.startupProbe.error ?? null,
      }
      : null,
  };
}

/**
 * 汇总一次状态（面板 GET /api/dsh-llamacpp/status 与 llamacpp_status 工具共用）。
 * @param {object} cfg 规范化后的配置
 * @returns {Promise<object>}
 */
export async function collectStatus(cfg) {
  const generatedAt = new Date().toISOString();
  const launcherRoot = resolveLauncherRoot(cfg.launcherRoot);
  const entry = launcherRoot.root ? cfg.entryScript : '';
  const entryPath = launcherRoot.root && entry ? path.resolve(launcherRoot.root, entry) : '';
  const python = resolvePython({ root: launcherRoot.root, pythonPath: cfg.pythonPath });

  const warnings = [];
  if (launcherRoot.reason) warnings.push(launcherRoot.reason);

  const portProbes = await Promise.all(PORT_KEYS.map(async (key) => {
    const port = Number(cfg.ports?.[key]);
    const meta = PORT_META[key];
    // 可用性 = 启动脚本是否存在。★ 分母必须用它，不能再用「配置了几个端口」：
    // 启动器收敛后只剩 8082，按 5 个端口算分母会永远显示「1/5 在线」，看着像坏了 4 个。
    const available = targetAvailable(launcherRoot.root, key);
    if (!Number.isFinite(port) || port <= 0) {
      return {
        key, label: L(meta.label), port: null, listening: false, error: L("端口未配置"),
        source: 'config', bat: meta.bat, available, interactive: meta.interactive,
      };
    }
    const probe = await tcpProbe(port);
    return {
      key,
      label: L(meta.label),
      port,
      listening: probe.listening,
      error: probe.listening ? null : (probe.error ?? 'closed'),
      ms: probe.ms,
      source: 'tcp-connect',
      bat: meta.bat,
      available,
      interactive: meta.interactive,
    };
  }));
  const deprecatedTargets = portProbes.filter((item) => item.available === false).map((item) => ({
    key: item.key,
    label: item.label,
    port: item.port,
    bat: item.bat,
  }));
  const portSummary = {
    total: portProbes.length,
    available: portProbes.filter((item) => item.available !== false).length,
    online: portProbes.filter((item) => item.listening).length,
    deprecated: deprecatedTargets.length,
  };

  const routerBase = String(cfg.routerBase || '').replace(/\/+$/, '');
  const healthResult = routerBase ? await httpGetJson(`${routerBase}/health`, { timeoutMs: 1500 }) : null;
  let health = 'down';
  if (healthResult?.ok && healthResult.json && healthResult.json.status === 'ok') health = 'ok';
  else if (healthResult?.status === 401) health = 'unauthorized';
  const router = {
    base: routerBase,
    health,
    status: healthResult?.status ?? 0,
    error: healthResult?.error ?? null,
    source: `${routerBase}/health`,
    note: health === 'unauthorized'
      ? L("鉴权端点不接受匿名探测（/v1/models、/props、/metrics 都需要 key）；插件不持有 key，也不会去探测它们。")
      : undefined,
  };

  const shimUrl = String(cfg.shimStatusUrl || '');
  const shimResult = shimUrl ? await httpGetJson(shimUrl, { timeoutMs: 2500 }) : null;
  let shim;
  if (!shimResult) {
    shim = { url: shimUrl, reachable: false, error: L("未配置 shimStatusUrl"), source: shimUrl };
    warnings.push(L("未配置 shimStatusUrl：面板无法显示\"当前 loaded 模型\"。"));
  } else if (shimResult.ok && shimResult.json) {
    shim = { url: shimUrl, reachable: true, ...pickShim(shimResult.json), source: shimUrl, ms: shimResult.ms };
  } else {
    shim = {
      url: shimUrl,
      reachable: false,
      error: shimResult.error ?? (shimResult.status ? `HTTP ${shimResult.status}` : 'unreachable'),
      source: shimUrl,
      ms: shimResult.ms,
    };
    warnings.push(L("shim 状态端点读不到（{0}）：DSH 的 local-auto 跟随会失效，但 8082 可能仍在跑。", [shim.error]));
  }

  if (health === 'ok' && shim.reachable === false) {
    warnings.push(L("8082 在线但 shim 8090 离线：面板只能确认\"router 活着\"，说不出当前 loaded 模型。"));
  }
  // ⚠️ 只有"真的一个可用模型都没有"时才提示。sleeping 是**可用**（下一条请求会唤醒），
  // 以前把它也算成"没有 loaded"，于是休眠期面板会劝用户去 8082 手动加载 —— 误导。
  if (shim.reachable && shim.active === null && shim.candidates.length > 0) {
    warnings.push(L("router 当前没有任何模型驻留（全是 unloaded）：在「服务」里点「加载 / 切换」选一个，或直接发请求让它自动加载。"));
  }
  if (shim.reachable && shim.activeState === 'sleeping' && shim.active) {
    warnings.push(L("当前模型处于休眠（{0}）：权重已释放、进程还在。", [shim.active.id])
      + L("下一条请求会自动唤醒（实测首字约 +24 s），也可以在「服务」里点「唤醒」。"));
  }
  const listeningPorts = portProbes.filter((item) => item.listening);
  if (listeningPorts.length > 1) {
    warnings.push(L("同时有 {0} 个端口在跑（{1}）：16GB 显存可能不够，同一时刻建议只留一个。", [listeningPorts.length, listeningPorts.map((item) => item.port).join(', ')]));
  }
  if (deprecatedTargets.length > 0) {
    warnings.push(L("有 {0} 个启动目标的脚本已不存在（{1}）：", [deprecatedTargets.length, deprecatedTargets.map((item) => `${item.key}:${item.port}`).join(L("、"))])
      + L("面板不会替你启动它们，也不会再显示它们的菜单项。把脚本放回 launcher/ 就会自动恢复。"));
  }

  const payload = {
    generatedAt,
    launcher: {
      root: launcherRoot.root,
      rootSource: launcherRoot.source,
      rootExists: launcherRoot.rootExists,
      entryScript: entry,
      entryPath,
      entryExists: Boolean(entryPath && fs.existsSync(entryPath)),
      python: { path: python.path, source: python.source, exists: python.exists },
      commandHint: python.path && entryPath ? `"${python.path}" "${entryPath}" --diagnose` : null,
    },
    ports: portProbes,
    // 面板用这两个字段决定分母与「已废弃」分组，避免前端自己数端口算错口径。
    portsSummary: portSummary,
    deprecatedTargets,
    router,
    shim,
    dsh: {
      provider: 'llama-router',
      model: 'local-auto',
      apiKeyEnv: 'LOCAL_LLM_8082_API_KEY',
      baseURL: 'http://127.0.0.1:8090/v1',
      note: L("DSH 侧配置不用改：shim 每次请求都会重新确认 loaded，模型换掉后 local-auto 自动跟随。"),
      source: L("profile llm-pi-ai.providers.llama-router（只读展示）"),
    },
    allowLaunch: Boolean(cfg.allowLaunch),
    allowLauncherWrites: Boolean(cfg.allowLauncherWrites),
    warnings,
  };
  return redactDeep(payload);
}

/**
 * 给人看的一句话状态（工具渲染 + 面板徽标都用它）。
 * @param {object} payload
 */
export function summarizeStatus(payload) {
  if (!payload) return L("无状态");
  const shim = payload.shim;
  if (shim?.reachable && shim.active?.id) {
    return shim.activeState === 'sleeping'
      ? L("router 在线，休眠中 = {0}（下一条请求自动唤醒，首字约 +24 s）", [shim.active.id])
      : L("router 在线，loaded = {0}", [shim.active.id]);
  }
  if (payload.router?.health === 'ok') return L("router 在线，但没有可读的模型状态（shim 离线？）");
  if (payload.ports?.some((item) => item.listening)) {
    const keys = payload.ports.filter((item) => item.listening).map((item) => item.key).join('/');
    return L("{0} 在线，但 8082 router 未响应 /health", [keys]);
  }
  return L("全部离线（这正常：需要先起 router）");
}
