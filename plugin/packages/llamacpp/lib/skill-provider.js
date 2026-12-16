/**
 * Bundled skill provider (T17).
 *
 * The plugin ships the whole skill payload under `skill/` (same bytes as the
 * standalone skill repository root). When the host exposes the DSH `skills`
 * service, this provider registers `llama-cpp-windows-deployment` as a bundled
 * skill with the package's `skill/` directory as its resource base, so a user
 * who installs the DSH plugin gets the skill in the session catalog without a
 * second manual copy. A host without the skills service simply ignores it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_PROVIDER_NAME = 'llamacpp';
export const SKILL_RANK = 600;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLED_SKILL_DIR = path.resolve(HERE, '..', 'skill');
export const BUNDLED_SKILL_FILE = path.join(BUNDLED_SKILL_DIR, 'SKILL.md');

function unquoteYamlScalar(value) {
  const text = String(value || '').trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return text.slice(1, -1);
    }
  }
  return text;
}

/**
 * Split a SKILL.md into YAML frontmatter fields and the markdown body.
 * Only the flat `key: value` shape used by SKILL.md is supported; that is all
 * DSH's skill frontmatter requires (name + description).
 */
export function parseSkillFrontmatter(raw) {
  const text = String(raw || '');
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { meta: {}, body: text.trim() };
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') { close = i; break; }
  }
  if (close < 0) return { meta: {}, body: text.trim() };
  const meta = {};
  let current = null;
  for (let i = 1; i < close; i += 1) {
    const line = lines[i];
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) {
      current = match[1];
      meta[current] = unquoteYamlScalar(match[2]);
    } else if (current && /^\s+\S/.test(line)) {
      meta[current] = `${meta[current] ? `${meta[current]}\n` : ''}${line.trim()}`;
    }
  }
  return { meta, body: lines.slice(close + 1).join('\n').trim() };
}

/**
 * @param {{ skillDir?: string, provider?: string, rank?: number }} [options]
 * @returns {{ provider: object, skillDir: string, skillFile: string }}
 */
export function createBundledSkillProvider(options = {}) {
  const skillDir = path.resolve(options.skillDir || BUNDLED_SKILL_DIR);
  const skillFile = path.join(skillDir, 'SKILL.md');
  const providerName = options.provider || SKILL_PROVIDER_NAME;
  const rank = Number.isFinite(Number(options.rank)) ? Number(options.rank) : SKILL_RANK;

  function readMeta() {
    const raw = fs.readFileSync(skillFile, 'utf8');
    const parsed = parseSkillFrontmatter(raw);
    const name = typeof parsed.meta.name === 'string' && parsed.meta.name.trim()
      ? parsed.meta.name.trim()
      : 'llama-cpp-windows-deployment';
    const description = typeof parsed.meta.description === 'string' && parsed.meta.description.trim()
      ? parsed.meta.description.trim()
      : 'llama.cpp multi-model deployment and optimization on Windows.';
    return {
      name,
      description,
      resourceBase: { kind: 'directory', path: skillDir },
      locator: skillFile,
    };
  }

  const provider = {
    name: providerName,
    async list() {
      try {
        const meta = readMeta();
        return [{
          name: meta.name,
          description: meta.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: providerName,
          source: 'bundled',
          resourceBase: meta.resourceBase,
          rank,
          locator: meta.locator,
        }];
      } catch {
        // A package without the payload (or an unreadable SKILL.md) must not
        // break host skill discovery; it simply contributes no candidate.
        return [];
      }
    },
    async get(candidate) {
      if (!candidate || typeof candidate.name !== 'string') return undefined;
      try {
        const meta = readMeta();
        if (candidate.name !== meta.name) return undefined;
        const raw = await fs.promises.readFile(skillFile, 'utf8');
        const parsed = parseSkillFrontmatter(raw);
        return {
          name: meta.name,
          description: meta.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: providerName,
          source: 'bundled',
          resourceBase: meta.resourceBase,
          content: parsed.body,
        };
      } catch {
        return undefined;
      }
    },
  };

  return { provider, skillDir, skillFile };
}
