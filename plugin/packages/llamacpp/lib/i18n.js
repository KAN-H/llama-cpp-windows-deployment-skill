/**
 * Locale dictionaries for the panel (T07).
 *
 * Dictionaries live as plain JSON next to the panel sources so the DSH client
 * bundle and the standalone Web UI load the exact same text. Keys are stable
 * (`k001`...) and are never derived from the text itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOCALES_DIR = path.resolve(HERE, '..', 'clients', 'panel', 'locales');
export const SUPPORTED_LANGS = ['zh', 'en'];
export const DEFAULT_LANG = 'zh';

export function normalizeLang(value) {
  const raw = String(value || '').trim().toLowerCase();
  const base = raw.split(/[-_]/)[0];
  return SUPPORTED_LANGS.includes(base) ? base : '';
}

/**
 * @param {string} lang
 * @param {string} [dir]
 * @returns {{ ok: true, lang: string, strings: Record<string, string>, count: number } | { ok: false, code: string, error: string }}
 */
export function readLocale(lang, dir = LOCALES_DIR) {
  const normalized = normalizeLang(lang);
  if (!normalized) {
    return { ok: false, code: 'not_found', error: `unsupported language: ${lang}` };
  }
  const file = path.join(dir, `${normalized}.json`);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { ok: false, code: 'not_found', error: `language pack unavailable: ${normalized} (${error.code || error.message})` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'not_found', error: `language pack is malformed: ${normalized}` };
  }
  const strings = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') strings[key] = value;
  }
  return { ok: true, lang: normalized, strings, count: Object.keys(strings).length };
}
