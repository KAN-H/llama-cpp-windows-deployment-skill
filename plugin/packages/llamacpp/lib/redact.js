/**
 * 统一脱敏（P5 v2 评审 B4 / C10）。
 *
 * 三条路径都必须过这里：工具返回、面板路由返回、插件自己的日志。
 * 规则只做"能判定是秘密"的替换，不改普通路径与模型名 —— 排障需要看真实路径。
 *
 * 不记录、不复述任何具体凭据值；本文件也不含任何真实 key 片段。
 */

/** @type {Array<[RegExp, string]>} */
const SECRET_RULES = [
  // OpenAI 风格的 sk-… （本机 llama-server 用的就是这种；值不落盘、不复述）
  [/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***'],
  // Authorization: Bearer ……
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // api_key=… / api-key: … / "authorization": "…" / x-api-key: …（只认带分隔符的写法，
  // 所以 apiKeyEnv 这类"名字"不会被误伤）
  [/((?:"|')?(?:api[-_]key|apikey|access[-_]token|auth[-_]token|authorization|x-api-key)(?:"|')?\s*[:=]\s*(?:"|')?)[^\s"',;}]{4,}/gi, '$1***'],
];

/** 把 Windows/POSIX 家目录替换成占位符（评审 C10：只遮家目录，仓库根照实显示）。 */
function maskHome(text) {
  const home = String(process.env.USERPROFILE || process.env.HOME || '').trim();
  let out = text;
  if (home.length > 2) {
    const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\/g, '\\\\');
    try {
      out = out.replace(new RegExp(escaped, 'gi'), '%USERPROFILE%');
    } catch {
      /* 正则构造失败就不做这一步 */
    }
  }
  return out.replace(/[A-Za-z]:\\\\?Users\\\\?[^\\\s"']+/g, '%USERPROFILE%');
}

/**
 * 脱敏一段文本。
 * @param {unknown} input
 * @returns {string}
 */
export function redact(input) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  if (!text) return text;
  for (const [pattern, replacement] of SECRET_RULES) {
    text = text.replace(pattern, replacement);
  }
  return maskHome(text);
}

/**
 * 递归脱敏任意值（不改原对象；数组/普通对象逐层处理）。
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function redactDeep(value) {
  if (typeof value === 'string') return /** @type {any} */ (redact(value));
  if (Array.isArray(value)) return /** @type {any} */ (value.map((item) => redactDeep(item)));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = redactDeep(value[key]);
    return /** @type {any} */ (out);
  }
  return value;
}

/** 是否有需要脱敏的内容（自检/测试用）。 */
export function hasSecretLike(text) {
  const sample = typeof text === 'string' ? text : String(text ?? '');
  return SECRET_RULES.some(([pattern]) => {
    const re = new RegExp(pattern.source, pattern.flags.replace('g', ''));
    return re.test(sample);
  });
}
