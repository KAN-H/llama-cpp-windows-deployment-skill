#!/usr/bin/env node
/**
 * One-time i18n extraction helper (T07).
 *
 * Scans the panel bundle for CJK string literals (outside comments), assigns
 * stable sequential keys (`k001`, `k002`, ...) by first occurrence and can
 * rewrite the source so each literal becomes `t('kNNN')`.
 *
 * Usage:
 *   node tools/extract-i18n.mjs <source.js>                 print a JSON draft
 *   node tools/extract-i18n.mjs <source.js> --rewrite --out <zh.json>
 *
 * The scan that guards the repository lives in the same module so the
 * extraction and the check can never disagree about what a literal is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** True when `text` contains any CJK ideograph or full-width punctuation. */
export function hasCjk(text) {
  return CJK_RE.test(String(text || ''));
}

function isKeyword(word) {
  return ['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'else', 'do',
    'yield', 'await', 'instanceof'].includes(word);
}

/**
 * Minimal JavaScript lexer: returns string, template and regex literals with
 * exact source offsets. Comments are skipped entirely.
 *
 * @param {string} src
 * @returns {{ type: 'string'|'template'|'regex', start: number, end: number, raw: string, quote?: string, line: number }[]}
 */
export function scanLiterals(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let prevSig = '';
  let prevWord = '';
  let line = 1;
  const advance = (count) => {
    for (let k = 0; k < count && i < n; k += 1) {
      if (src[i] === '\n') line += 1;
      i += 1;
    }
  };
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      advance(2);
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) advance(1);
      advance(2);
      continue;
    }
    if (c === "'" || c === '"') {
      const q = c;
      const start = i;
      const startLine = line;
      advance(1);
      let raw = '';
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') {
          raw += src[i] + (src[i + 1] ?? '');
          advance(2);
        } else {
          raw += src[i];
          advance(1);
        }
      }
      advance(1);
      out.push({ type: 'string', start, end: i, raw, quote: q, line: startLine });
      prevSig = q;
      prevWord = '';
      continue;
    }
    if (c === '`') {
      const start = i;
      const startLine = line;
      advance(1);
      let raw = '';
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') {
          raw += src[i] + (src[i + 1] ?? '');
          advance(2);
        } else {
          raw += src[i];
          advance(1);
        }
      }
      advance(1);
      out.push({ type: 'template', start, end: i, raw, line: startLine });
      prevSig = '`';
      prevWord = '';
      continue;
    }
    if (c === '/') {
      const canRegex = prevSig === '' || '([{:;,=!&|?+-*%^~<>'.includes(prevSig) || isKeyword(prevWord);
      if (canRegex) {
        const start = i;
        const startLine = line;
        advance(1);
        let inClass = false;
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') { advance(2); continue; }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) { advance(1); break; }
          else if (ch === '\n') break;
          advance(1);
        }
        while (i < n && /[a-z]/i.test(src[i])) advance(1);
        out.push({ type: 'regex', start, end: i, raw: src.slice(start, i), line: startLine });
        prevSig = '/';
        prevWord = '';
        continue;
      }
    }
    if (/[A-Za-z_$0-9]/.test(c)) {
      const start = i;
      while (i < n && /[A-Za-z_$0-9]/.test(src[i])) i += 1;
      prevWord = src.slice(start, i);
      prevSig = 'a';
      continue;
    }
    if (!/\s/.test(c)) {
      prevSig = c;
      prevWord = '';
    }
    advance(1);
  }
  return out;
}

/** Decode the raw body of a single/double-quoted JS string literal. */
export function decodeJsString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c !== '\\') { out += c; continue; }
    const n = raw[i + 1];
    i += 1;
    if (n === undefined) break;
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === 'v') out += '\v';
    else if (n === '0') out += '\0';
    else if (n === 'x') {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (n === 'u') {
      if (raw[i + 1] === '{') {
        const close = raw.indexOf('}', i + 2);
        out += String.fromCodePoint(parseInt(raw.slice(i + 2, close), 16));
        i = close;
      } else {
        out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
        i += 4;
      }
    } else if (n === '\n') {
      // line continuation
    } else if (n === '\r') {
      if (raw[i + 1] === '\n') i += 1;
    } else {
      out += n;
    }
  }
  return out;
}

/** Every literal (string, template, regex) that carries bare CJK copy. */
export function findBareCjk(src) {
  return scanLiterals(src).filter((lit) => hasCjk(lit.raw));
}

function pad(n) {
  return String(n).padStart(3, '0');
}

/**
 * Assign keys by first occurrence and optionally rewrite the source.
 * @param {string} src
 * @returns {{ key: string, type: string, line: number, raw: string, value: string }[]}
 */
export function extractStrings(src) {
  const literals = scanLiterals(src).filter((lit) => lit.type === 'string' && hasCjk(lit.raw));
  const byRaw = new Map();
  const entries = [];
  for (const lit of literals) {
    if (byRaw.has(lit.raw)) continue;
    const key = `k${pad(entries.length + 1)}`;
    const entry = { key, type: lit.type, line: lit.line, raw: lit.raw, value: decodeJsString(lit.raw) };
    byRaw.set(lit.raw, entry);
    entries.push(entry);
  }
  return entries;
}

function rewriteSource(src) {
  const literalScanner = scanLiterals(src);
  const targets = literalScanner.filter((lit) => hasCjk(lit.raw));
  const unsupported = targets.filter((lit) => lit.type !== 'string');
  if (unsupported.length) {
    throw new Error(`CJK inside ${unsupported[0].type} literal at line ${unsupported[0].line}; handle it manually first`);
  }
  const byRaw = new Map();
  let seq = 0;
  for (const lit of targets) {
    if (!byRaw.has(lit.raw)) {
      seq += 1;
      byRaw.set(lit.raw, `k${pad(seq)}`);
    }
  }
  let out = '';
  let cursor = 0;
  for (const lit of targets) {
    out += src.slice(cursor, lit.start) + `t('${byRaw.get(lit.raw)}')`;
    cursor = lit.end;
  }
  out += src.slice(cursor);
  const zh = {};
  for (const [raw, key] of byRaw) zh[key] = decodeJsString(raw);
  return { source: out, zh, count: targets.length, unique: byRaw.size };
}

function main(argv) {
  const args = argv.slice(2);
  const sourceFile = args.find((arg) => !arg.startsWith('--'));
  if (!sourceFile) {
    console.error('usage: node tools/extract-i18n.mjs <source.js> [--rewrite --out <zh.json>]');
    process.exit(2);
  }
  const src = fs.readFileSync(sourceFile, 'utf8');
  if (args.includes('--rewrite')) {
    const outIndex = args.indexOf('--out');
    if (outIndex < 0 || !args[outIndex + 1]) {
      console.error('--rewrite needs --out <zh.json>');
      process.exit(2);
    }
    const result = rewriteSource(src);
    fs.writeFileSync(sourceFile, result.source, 'utf8');
    fs.mkdirSync(path.dirname(path.resolve(args[outIndex + 1])), { recursive: true });
    fs.writeFileSync(args[outIndex + 1], `${JSON.stringify(result.zh, null, 2)}\n`, 'utf8');
    console.log(`rewrote ${result.count} literals (${result.unique} unique keys) into ${args[outIndex + 1]}`);
    return;
  }
  const entries = extractStrings(src);
  const draft = {};
  for (const entry of entries) draft[entry.key] = entry.value;
  console.log(JSON.stringify(draft, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv);
}
