/**
 * A deliberately small YAML reader for DSH profile patch files (T13).
 *
 * Why not a dependency: the plugin ships with zero runtime dependencies
 * (check-workspace enforces no install scripts and the package is used both
 * inside DSH and in a bare `node bin/serve.mjs`). Why not a regex: the profile
 * write must *refuse* anything it cannot parse instead of guessing, because a
 * half-understood `cordis.patch.yml` would break DSH startup.
 *
 * Supported subset (enough for `cordis.patch.yml`, which is a block list of
 * loader patch mappings):
 *   - block sequences and mappings with indentation (spaces only, tabs refused)
 *   - flow collections `{a: 1, b: [x, y]}` on one line
 *   - single/double quoted scalars, booleans, null, numbers, plain strings
 *   - `#` comments, `---` / `...` document markers, `!!tag` values kept as text
 *   - block scalars `|` / `>` (basic)
 * Anything outside that throws `YamlLiteError` with the line number.
 */
import { L } from '../msg.js';

export class YamlLiteError extends Error {
  constructor(message, line) {
    super(line ? L("{0}（第 {1} 行）", [message, line]) : message);
    this.name = 'YamlLiteError';
    this.line = line ?? null;
  }
}

function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") { i += 1; continue; }
        quote = null;
      } else if (ch === '\\' && quote === '"') {
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text;
}

function tokenize(source) {
  let text = String(source ?? '');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const lines = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const lineNo = index + 1;
    const withoutComment = stripComment(raw);
    if (withoutComment.trim() === '') return;
    const indentMatch = /^[ \t]*/.exec(withoutComment)[0];
    if (indentMatch.includes('\t')) throw new YamlLiteError(L("YAML 缩进不能使用制表符"), lineNo);
    const indent = indentMatch.length;
    const content = withoutComment.slice(indent).trimEnd();
    if (content === '---' || content === '...') return;
    lines.push({ indent, content, lineNo });
  });
  return lines;
}

function splitKeyValue(text, lineNo) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") { i += 1; continue; }
        quote = null;
      } else if (ch === '\\' && quote === '"') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
    else if (ch === ':' && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return { key: parseKey(text.slice(0, i).trim(), lineNo), rest: text.slice(i + 1).trim() };
      }
    }
  }
  return null;
}

function parseKey(raw, lineNo) {
  if (raw === '') throw new YamlLiteError(L("映射键不能为空"), lineNo);
  if (raw.startsWith('"') || raw.startsWith("'")) return parseQuoted(raw, lineNo);
  if (raw.startsWith('&') || raw.startsWith('*')) throw new YamlLiteError(L("不支持 YAML 锚点/别名"), lineNo);
  return raw;
}

function parseQuoted(raw, lineNo) {
  const quote = raw[0];
  if (quote === "'") {
    if (raw.length < 2 || !raw.endsWith("'")) throw new YamlLiteError(L("单引号字符串未闭合"), lineNo);
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw.length < 2 || !raw.endsWith('"')) throw new YamlLiteError(L("双引号字符串未闭合"), lineNo);
  try {
    return JSON.parse(raw);
  } catch {
    throw new YamlLiteError(L("双引号字符串无法解析"), lineNo);
  }
}

function parseScalarToken(raw, lineNo) {
  const text = raw.trim();
  if (text === '') return null;
  if (text.startsWith('"') || text.startsWith("'")) {
    const value = parseQuoted(text, lineNo);
    return value;
  }
  if (text.startsWith('&') || text.startsWith('*')) {
    throw new YamlLiteError(L("不支持 YAML 锚点/别名"), lineNo);
  }
  if (text.startsWith('!')) {
    // `!!js "true"` and friends: keep the raw form as text, never evaluate it.
    return text;
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return Number(text);
  return text;
}

function parseFlow(text, lineNo) {
  let pos = 0;
  const skip = () => { while (pos < text.length && /\s/.test(text[pos])) pos += 1; };
  const fail = (message) => { throw new YamlLiteError(message, lineNo); };

  function parseValue(stopAtColon) {
    skip();
    const ch = text[pos];
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"' || ch === "'") return parseFlowQuoted();
    const start = pos;
    while (pos < text.length) {
      const c = text[pos];
      if (c === ',' || c === ']' || c === '}') break;
      if (stopAtColon && c === ':') break;
      pos += 1;
    }
    const token = text.slice(start, pos).trim();
    if (token === '') fail(L("flow 集合里缺值"));
    return parseScalarToken(token, lineNo);
  }

  function parseFlowQuoted() {
    const quote = text[pos];
    const start = pos;
    pos += 1;
    while (pos < text.length) {
      if (text[pos] === '\\' && quote === '"') { pos += 2; continue; }
      if (text[pos] === quote) {
        if (quote === "'" && text[pos + 1] === "'") { pos += 2; continue; }
        pos += 1;
        return parseQuoted(text.slice(start, pos), lineNo);
      }
      pos += 1;
    }
    return fail(L("flow 字符串未闭合"));
  }

  function parseObject() {
    pos += 1; // {
    const out = {};
    skip();
    if (text[pos] === '}') { pos += 1; return out; }
    for (;;) {
      skip();
      let key;
      if (text[pos] === '"' || text[pos] === "'") key = String(parseFlowQuoted());
      else {
        const start = pos;
        while (pos < text.length && text[pos] !== ':' && text[pos] !== '}' && text[pos] !== ',') pos += 1;
        key = text.slice(start, pos).trim();
      }
      if (!key) fail(L("flow 映射缺少键"));
      skip();
      if (text[pos] !== ':') fail(L("flow 映射缺少冒号"));
      pos += 1;
      if (Object.hasOwn(out, key)) fail(L("重复的键：{0}", [key]));
      out[key] = parseValue(false);
      skip();
      if (text[pos] === ',') { pos += 1; continue; }
      if (text[pos] === '}') { pos += 1; return out; }
      fail(L("flow 映射未闭合"));
    }
  }

  function parseArray() {
    pos += 1; // [
    const out = [];
    skip();
    if (text[pos] === ']') { pos += 1; return out; }
    for (;;) {
      out.push(parseValue(false));
      skip();
      if (text[pos] === ',') { pos += 1; continue; }
      if (text[pos] === ']') { pos += 1; return out; }
      fail(L("flow 数组未闭合"));
    }
  }

  const value = parseValue(false);
  skip();
  if (pos !== text.length) fail(L("flow 值后有多余内容：{0}", [text.slice(pos)]));
  return value;
}

/**
 * @param {string} source
 * @returns {unknown} parsed document
 */
export function parseYamlLite(source) {
  const lines = tokenize(source);
  let index = 0;

  const peek = () => lines[index];

  function parseNode(minIndent) {
    const line = peek();
    if (!line || line.indent < minIndent) return null;
    if (line.content === '-' || line.content.startsWith('- ')) return parseSequence(line.indent);
    return parseMapping(line.indent);
  }

  function parseBlockScalar(parentIndent, style, lineNo) {
    const collected = [];
    while (index < lines.length && lines[index].indent > parentIndent) {
      collected.push(lines[index].content);
      index += 1;
    }
    if (style.startsWith('|')) return `${collected.join('\n')}\n`;
    return collected.join(' ');
  }

  function assignEntry(target, key, rest, lineNo, nestedThreshold) {
    if (Object.hasOwn(target, key)) throw new YamlLiteError(L("映射键重复：{0}", [key]), lineNo);
    if (rest === '') {
      const next = peek();
      target[key] = next && next.indent > nestedThreshold ? parseNode(next.indent) : null;
      return;
    }
    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
      target[key] = parseBlockScalar(nestedThreshold, rest, lineNo);
      return;
    }
    if (rest.startsWith('{') || rest.startsWith('[')) {
      target[key] = parseFlow(rest, lineNo);
      return;
    }
    target[key] = parseScalarToken(rest, lineNo);
  }

  function parseMappingInto(target, indent) {
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent !== indent) break;
      if (line.content === '-' || line.content.startsWith('- ')) break;
      const kv = splitKeyValue(line.content, line.lineNo);
      if (!kv) throw new YamlLiteError(L("期望 \"key: value\"，实际是：{0}", [line.content]), line.lineNo);
      index += 1;
      assignEntry(target, kv.key, kv.rest, line.lineNo, indent);
    }
    return target;
  }

  function parseMapping(indent) {
    return parseMappingInto({}, indent);
  }

  function parseSequence(indent) {
    const out = [];
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent !== indent) break;
      if (!(line.content === '-' || line.content.startsWith('- '))) break;
      const rest = line.content.slice(1).trim();
      index += 1;
      if (rest === '') {
        const next = peek();
        out.push(next && next.indent > indent ? parseNode(next.indent) : null);
        continue;
      }
      const kv = splitKeyValue(rest, line.lineNo);
      if (kv) {
        const map = {};
        assignEntry(map, kv.key, kv.rest, line.lineNo, indent);
        const next = peek();
        if (next && next.indent > indent && !(next.content === '-' || next.content.startsWith('- '))) {
          parseMappingInto(map, next.indent);
        }
        out.push(map);
      } else if (rest.startsWith('{') || rest.startsWith('[')) {
        out.push(parseFlow(rest, line.lineNo));
      } else {
        out.push(parseScalarToken(rest, line.lineNo));
      }
    }
    return out;
  }

  if (!lines.length) return null;
  const value = parseNode(0);
  if (index < lines.length) {
    const line = lines[index];
    throw new YamlLiteError(L("缩进不一致或存在无法归属的内容：{0}", [line.content]), line.lineNo);
  }
  return value;
}
