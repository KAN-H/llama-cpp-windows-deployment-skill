/**
 * 端口归属与「有校验的停止」。
 *
 * 背景：独立端口（8080/8084/8086）的启动脚本把 llama-server 跑在自己的控制台窗口里，
 * 插件不持有进程；要"切换模型"就必须先停掉当前服务。为了不违反本机纪律
 * （不按进程名杀、不按 pid 盲杀、不用 os.kill(pid,0)），停止流程是：
 *
 *   1. 用 PowerShell 查该端口当前 LISTEN 的进程（只读）：pid / 进程名 / 可执行路径 / 命令行里是否带 `--port N`；
 *   2. **三条全部匹配**才算 verified：进程名 = llama-server.exe、可执行路径 = <launcherRoot>\llama-server.exe、
 *      命令行带 `--port <该端口>`；
 *   3. 只有 verified 才允许 `taskkill /PID <pid> /T /F`（只终止这一个进程树，不广播 Ctrl+C、不按名字杀）；
 *   4. 客户端永远拿不到命令行原文（里面可能有 --api-key），只拿到布尔判定与降级后的路径。
 *
 * 另外：`run` 参数可注入（测试用），PowerShell 只做只读枚举，不写任何东西。
 */

import path from 'node:path';
import { spawn } from 'node:child_process';
import { redactDeep } from './redact.js';
import { L } from './msg.js';

const PS_TIMEOUT_MS = 8000;
const STOP_TIMEOUT_MS = 15000;

/** 默认执行器：跑一个命令并收 stdout/stderr。 */
export function spawnCapture(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ status: -1, stdout: '', stderr: String(error?.message ?? error) });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已退出 */ }
    }, Math.max(1000, Math.trunc(timeoutMs)));
    child.stdout?.on('data', (chunk) => { if (stdout.length < 256 * 1024) stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { if (stderr.length < 64 * 1024) stderr += String(chunk); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: -1, stdout, stderr: String(error?.message ?? error) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: typeof code === 'number' ? code : -1, stdout, stderr });
    });
  });
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] || '';
}

/** 把 ConvertTo-Json 的单对象/数组/空输出统一成数组。 */
export function parseOwnerRows(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') return [parsed];
    return [];
  } catch {
    return [];
  }
}

/**
 * 校验一条端口归属：只有三条都满足才算 verified。
 * @param {{port?:number,pid?:number,name?:string,exe?:string,hasPortFlag?:boolean}} row
 * @param {{root:string, port:number}} expected
 */
export function verifyOwnerRow(row, { root, port }) {
  const reasons = [];
  const name = String(row?.name || '');
  const exe = String(row?.exe || '');
  if (!row || !row.pid) reasons.push(L("端口上没有进程"));
  if (name.toLowerCase() !== 'llama-server.exe') reasons.push(L("进程名不是 llama-server.exe（实际 {0}）", [name || '-']));
  const expectedExe = root ? path.resolve(root, 'llama-server.exe') : '';
  const actualExe = exe ? path.resolve(exe) : '';
  if (!expectedExe || actualExe.toLowerCase() !== expectedExe.toLowerCase()) {
    reasons.push(L("可执行路径与 launcherRoot 下的 llama-server.exe 不一致"));
  }
  if (row?.hasPortFlag !== true) reasons.push(L("命令行里没有匹配该端口的 --port"));
  return { verified: reasons.length === 0, reasons };
}

/** PowerShell 只读枚举脚本（端口是整数数组，不拼接任何外部字符串）。 */
function ownerScript(ports) {
  const list = ports.map((port) => Math.trunc(Number(port))).filter((port) => port > 0 && port < 65536).join(',');
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$ports=@(${list})`,
    '$rows=@()',
    'foreach($p in $ports){',
    '  $c = Get-NetTCPConnection -State Listen -LocalPort $p | Select-Object -First 1',
    '  if($c){',
    '    $proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$c.OwningProcess)',
    "    $cmd = ''",
    '    if($proc.CommandLine){ $cmd = [string]$proc.CommandLine }',
    '    $flag = [bool]($cmd -match ("--port\\s+" + $p + "(\\s|$)"))',
    '    $rows += [pscustomobject]@{ port=[int]$p; pid=[int]$c.OwningProcess; name=[string]$proc.Name; exe=[string]$proc.ExecutablePath; hasPortFlag=$flag }',
    '  }',
    '}',
    'if($rows.Count -eq 0){ "[]" } else { ConvertTo-Json -InputObject @($rows) -Compress -Depth 3 }',
  ].join('\n');
}

/**
 * 查询多个端口的归属进程（只读）。
 * @param {{ports:number[], root:string, run?:Function}} options
 * @returns {Promise<{ok:boolean, generatedAt:string, owners:Array<{port:number,pid:number|null,name:string,exe:string,verified:boolean,reasons:string[]}>}>}
 */
export async function listPortOwners({ ports, root, run }) {
  const executor = typeof run === 'function' ? run : spawnCapture;
  const wanted = (ports || []).map((port) => Math.trunc(Number(port))).filter((port) => port > 0 && port < 65536);
  if (process.platform !== 'win32') {
    return { ok: false, code: 'platform_unsupported', error: L("端口归属查询只在 Windows 上实现。"), owners: [], generatedAt: new Date().toISOString() };
  }
  if (!wanted.length) return { ok: true, owners: [], generatedAt: new Date().toISOString() };
  const result = await executor('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ownerScript(wanted)], PS_TIMEOUT_MS);
  if (result.status !== 0 && !String(result.stdout || '').trim()) {
    return {
      ok: false,
      code: 'owner_query_failed',
      error: firstLine(result.stderr) || L("PowerShell 端口归属查询失败"),
      owners: [],
      generatedAt: new Date().toISOString(),
    };
  }
  const rows = parseOwnerRows(result.stdout);
  const owners = wanted.map((port) => {
    const row = rows.find((item) => Math.trunc(Number(item?.port)) === port) || null;
    if (!row) {
      return { port, pid: null, name: '', exe: '', verified: false, reasons: [L("端口上没有监听进程")] };
    }
    const check = verifyOwnerRow(row, { root, port });
    return {
      port,
      pid: row.pid ?? null,
      name: String(row.name || ''),
      exe: String(row.exe || ''),
      verified: check.verified,
      reasons: check.reasons,
    };
  });
  return redactDeep({ ok: true, generatedAt: new Date().toISOString(), owners });
}

/**
 * 有校验的停止：先重新查一次归属并校验，只有 verified 才 taskkill。
 * @param {{port:number, root:string, run?:Function}} options
 */
export async function stopPortService({ port, root, run }) {
  const executor = typeof run === 'function' ? run : spawnCapture;
  const wanted = Math.trunc(Number(port));
  if (process.platform !== 'win32') {
    return { ok: false, code: 'platform_unsupported', error: L("停止服务只在 Windows 上实现。") };
  }
  if (!(wanted > 0 && wanted < 65536)) return { ok: false, code: 'bad_port', error: L("非法端口。") };
  const owners = await listPortOwners({ ports: [wanted], root, run: executor });
  const owner = owners.owners[0];
  if (!owner || !owner.verified) {
    return {
      ok: false,
      code: 'stop_not_verified',
      error: L("端口 {0} 上没有校验通过的 llama-server.exe 进程，拒绝停止（不按名称/端口盲杀）。", [wanted]),
      reasons: owner?.reasons || [],
      owner: owner || null,
    };
  }
  const result = await executor('taskkill.exe', ['/PID', String(owner.pid), '/T', '/F'], STOP_TIMEOUT_MS);
  if (result.status !== 0) {
    return {
      ok: false,
      code: 'stop_failed',
      error: firstLine(result.stderr) || L("taskkill 退出码 {0}", [result.status]),
      owner,
    };
  }
  return redactDeep({
    ok: true,
    port: wanted,
    pid: owner.pid,
    name: owner.name,
    exe: owner.exe,
    note: L("已终止该端口的 llama-server（只终止这一个进程树）。原来的控制台窗口可能停在 pause，关掉即可。"),
  });
}
