/**
 * 插件自有日志：追加写 + 2 MB 滚动（P5 v2 §3.2）。
 *
 * 纪律（PRIVACY.md 会重复一遍）：
 *   - 只写"发生了什么"（动作名、耗时、退出码、错误首行），不写命令原文里的敏感片段；
 *   - 每行都过 redact()，即使调用方忘了也不会落 key；
 *   - 日志失败绝不影响主流程（面板/工具照常工作）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { redact } from './redact.js';

/** 超过这个大小就滚动成 `<file>.1`（覆盖旧的 .1）。 */
export const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** tail 时最多读这么多字节，避免把大文件整个读进内存。 */
const TAIL_READ_BYTES = 512 * 1024;

/**
 * @param {string} filePath 绝对路径；空串 = 关闭日志
 * @returns {{ enabled: boolean, path: string, write: (line: string) => void }}
 */
export function createLogger(filePath) {
  if (!filePath) {
    return { enabled: false, path: '', write() {} };
  }
  return {
    enabled: true,
    path: filePath,
    write(line) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        try {
          if (fs.statSync(filePath).size > MAX_LOG_BYTES) fs.renameSync(filePath, `${filePath}.1`);
        } catch {
          /* 文件还不存在 / 滚动失败：继续追加即可 */
        }
        const stamp = new Date().toISOString();
        fs.appendFileSync(filePath, `${stamp} ${redact(String(line ?? ''))}\n`, 'utf8');
      } catch {
        /* 日志永远不是主流程的一部分 */
      }
    },
  };
}

/**
 * 读文件尾部若干行（脱敏后的原文由调用方决定要不要再处理）。
 * @param {string} filePath
 * @param {number} [limit]
 * @returns {{ path: string, exists: boolean, lines: string[], bytes: number, error?: string }}
 */
export function tailLines(filePath, limit = 200) {
  const capped = Math.max(1, Math.min(2000, Math.trunc(Number(limit) || 200)));
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - TAIL_READ_BYTES);
    const length = stat.size - start;
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    const text = buffer.toString('utf8');
    const all = text.split(/\r?\n/);
    // 从中间截断时，第一行通常是半行 —— 只有真的截断了才丢掉它。
    const lines = (start > 0 ? all.slice(1) : all).filter((line) => line.length > 0);
    return { path: filePath, exists: true, lines: lines.slice(-capped), bytes: stat.size };
  } catch (error) {
    return {
      path: filePath,
      exists: false,
      lines: [],
      bytes: 0,
      error: String(error?.code ?? error?.message ?? error),
    };
  }
}
