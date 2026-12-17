/**
 * Server-side message localization.
 *
 * The plugin's own response fields (errors, warnings, reasons, verdicts,
 * capability tables, setup progress) were written in Chinese at the source.
 * `L(source)` keeps that Chinese text as the stable message key (source of
 * truth, readable at the call site) and swaps in the English translation from
 * `server-en.json` when the current request asks for English.
 *
 * The request language is set once at the HTTP boundary
 * (`core/routes/dispatch.js`) through an AsyncLocalStorage scope; jobs capture
 * the language when they are submitted so their logs and results stay in the
 * language of the request that created them. Direct consumers (unit tests,
 * MCP tools) run outside any scope and get the Chinese source text.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLang } from './i18n.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_FILE = path.join(HERE, 'server-en.json');

let catalogCache = null;

function catalog() {
  if (catalogCache) return catalogCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    catalogCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    catalogCache = {};
  }
  return catalogCache;
}

const scope = new AsyncLocalStorage();

/** Current request language: 'zh' (default) or 'en'. */
export function currentLang() {
  return scope.getStore() === 'en' ? 'en' : 'zh';
}

/** Run `fn` with the given language active for every nested L() call. */
export function runWithLang(lang, fn) {
  const value = normalizeLang(lang) === 'en' ? 'en' : 'zh';
  return scope.run(value, fn);
}

/**
 * Localize a server message.
 *
 * @param {string} text Chinese source text; `{0}`, `{1}`… are placeholders.
 * @param {unknown[]} [values] Placeholder values, converted with String().
 * @returns {string}
 */
export function L(text, values) {
  const source = String(text ?? '');
  const lang = currentLang();
  let template = source;
  if (lang === 'en') {
    const table = catalog();
    if (Object.prototype.hasOwnProperty.call(table, source) && typeof table[source] === 'string') {
      template = table[source];
    }
  }
  if (!Array.isArray(values) || values.length === 0) return template;
  return template.replace(/\{(\d+)\}/g, (match, index) => {
    const at = Number(index);
    return at >= 0 && at < values.length ? String(values[at]) : match;
  });
}

const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

let keysByLength = null;

function staticTable() {
  if (keysByLength) return keysByLength;
  keysByLength = Object.keys(catalog()).filter(Boolean).sort((a, b) => b.length - a.length);
  return keysByLength;
}

/**
 * Localize a string that may be a plain message key or several keys joined by
 * `+` at the source (module-level label tables are built that way). A string
 * that is not fully covered by known keys is returned untouched rather than
 * half-translated.
 */
function localizeStatic(text) {
  const source = String(text);
  if (!CJK_RE.test(source)) return source;
  if (currentLang() !== 'en') return source;
  const table = catalog();
  if (typeof table[source] === 'string') return table[source];
  let out = '';
  let at = 0;
  while (at < source.length) {
    let hit = '';
    for (const key of staticTable()) {
      if (source.startsWith(key, at)) { hit = key; break; }
    }
    if (!hit) return source;
    out += table[hit];
    at += hit.length;
  }
  return out;
}

/**
 * Localize every string in a plain data tree (tables built at module load
 * time, such as the capability matrix). Returns a copy; the input is not
 * mutated.
 */
export function localizeDeep(value) {
  if (typeof value === 'string') return localizeStatic(value);
  if (Array.isArray(value)) return value.map((item) => localizeDeep(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = localizeDeep(value[key]);
    return out;
  }
  return value;
}
