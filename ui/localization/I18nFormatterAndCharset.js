// I18nFormatterAndCharset.js — L2 UI 域纯无耦合子单元：Locale 回退链、模板插值/复数格式化与 3D SDF 预热字符集提取（FTEngine v0.3.1.0 · 决策 #63 Phase L3B）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零反向导入父模块、零 L2 兄弟域依赖；
//   2. 支持 zh-HK -> zh-CN -> en-US 语义回退链、{var} 安全插值、zero/one/other 复数规则；
//   3. 剥离模板占位符标识符后去重提取高频字形串，直连 ui/SdfTextCore.js prewarm() 确保切换多语言零缺字。

export const DEFAULT_LOCALE = 'zh-CN';
export const DEFAULT_FALLBACK_LOCALE = 'en-US';
export const BASE_PREWARM_ASCII = '0123456789+-%.!/:?()[] ';

const LANGUAGE_DEFAULT_REGIONS = Object.freeze({
  zh: 'zh-CN',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
});

/**
 * 规范化 BCP-47 风格语言标签（如 zh_hk -> zh-HK、zh -> zh-CN、en -> en-US）。
 * @param {string} rawLocale
 * @returns {string}
 */
export function normalizeLocaleTag(rawLocale) {
  const cleaned = String(rawLocale || '').trim().replace(/_/g, '-');
  if (!cleaned) return DEFAULT_LOCALE;
  const parts = cleaned.split('-').filter(Boolean);
  const lang = parts[0].toLowerCase();
  if (parts.length === 1) {
    return LANGUAGE_DEFAULT_REGIONS[lang] || lang;
  }
  const region = parts[1].length === 2 ? parts[1].toUpperCase() : parts[1];
  if (parts.length === 2) return `${lang}-${region}`;
  return `${lang}-${region}-${parts.slice(2).join('-')}`;
}

/**
 * 构建确定性去重回退链（例如 zh-HK -> ['zh-HK', 'zh-CN', 'en-US']）。
 */
export function buildLocaleFallbackChain(
  locale,
  fallbackLocale = DEFAULT_FALLBACK_LOCALE,
  customFallbackMap = null
) {
  const chain = [];
  const seen = new Set();
  const pushUnique = (tag) => {
    const norm = normalizeLocaleTag(tag);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    chain.push(norm);
  };

  const primary = normalizeLocaleTag(locale);
  pushUnique(primary);

  // 支持调用方显式指定回退映射（如 { 'zh-TW': ['zh-HK', 'zh-CN'] }）
  if (customFallbackMap && typeof customFallbackMap === 'object') {
    const mapped = customFallbackMap[primary] ?? customFallbackMap[locale];
    if (Array.isArray(mapped)) {
      for (let i = 0; i < mapped.length; i += 1) pushUnique(mapped[i]);
    } else if (typeof mapped === 'string') {
      pushUnique(mapped);
    }
  }

  // 同语族默认区域回退（如 zh-HK / zh-TW -> zh-CN，en-GB -> en-US）
  const baseLang = primary.split('-')[0];
  if (LANGUAGE_DEFAULT_REGIONS[baseLang]) {
    pushUnique(LANGUAGE_DEFAULT_REGIONS[baseLang]);
  }
  if (baseLang && baseLang !== primary && !seen.has(baseLang)) {
    seen.add(baseLang);
    chain.push(baseLang);
  }

  if (fallbackLocale) {
    pushUnique(fallbackLocale);
  }
  return chain;
}

/**
 * 解析复数词条对象（{ zero, one, other }）或普通字符串词条。
 */
export function resolvePluralTemplate(entry, params = null) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return null;

  const rawCount = params && params.count !== undefined ? Number(params.count) : NaN;
  if (Number.isFinite(rawCount)) {
    if (rawCount === 0 && typeof entry.zero === 'string') return entry.zero;
    if (Math.abs(rawCount) === 1 && typeof entry.one === 'string') return entry.one;
  }
  if (typeof entry.other === 'string') return entry.other;
  if (typeof entry.one === 'string') return entry.one;
  if (typeof entry.zero === 'string') return entry.zero;
  return null;
}

/**
 * 安全格式化 `{varName}` 模板占位符（缺失参数时原样保留 `{varName}`，支持点路径查找）。
 */
export function formatLocalizedTemplate(template, params = null) {
  const text = String(template ?? '');
  if (!params || typeof params !== 'object' || text.indexOf('{') === -1) {
    return text;
  }
  return text.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      const v = params[token];
      return v !== undefined && v !== null ? String(v) : match;
    }
    if (token.indexOf('.') !== -1) {
      const segs = token.split('.');
      let cur = params;
      for (let i = 0; i < segs.length; i += 1) {
        if (cur && typeof cur === 'object' && segs[i] in cur) {
          cur = cur[segs[i]];
        } else {
          return match;
        }
      }
      return cur !== undefined && cur !== null ? String(cur) : match;
    }
    return match;
  });
}

function collectStringsFromValue(value, outStrings) {
  if (typeof value === 'string') {
    outStrings.push(value);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const v of Object.values(value)) {
    collectStringsFromValue(v, outStrings);
  }
}

/**
 * 从命名空间字典中提取去重 3D SDF 预热字符集（自动剥离 `{var}` 占位符标识符与空白控制符）。
 */
export function extractUniqueGlyphsFromNamespaces(
  nsMap,
  { namespaces = null, includeBaseAscii = true, extraChars = '' } = {}
) {
  const targetNamespaces =
    Array.isArray(namespaces) && namespaces.length > 0
      ? namespaces.map((n) => String(n))
      : nsMap instanceof Map
        ? Array.from(nsMap.keys())
        : Object.keys(nsMap || {});

  const collectedStrings = [];
  for (let i = 0; i < targetNamespaces.length; i += 1) {
    const ns = targetNamespaces[i];
    const table = nsMap instanceof Map ? nsMap.get(ns) : nsMap?.[ns];
    if (!table) continue;
    collectStringsFromValue(table, collectedStrings);
  }

  const seen = new Set();
  const glyphs = [];
  const addText = (rawStr) => {
    // 剔除 {placeholder} 变量名，避免占满 256 槽 512² SDF 图集
    const cleaned = String(rawStr || '').replace(/\{[a-zA-Z0-9_.-]+\}/g, '');
    for (const ch of cleaned) {
      if (ch <= ' ' || ch === '\u007f') continue;
      if (seen.has(ch)) continue;
      seen.add(ch);
      glyphs.push(ch);
    }
  };

  if (includeBaseAscii) addText(BASE_PREWARM_ASCII);
  if (extraChars) addText(extraChars);
  for (let i = 0; i < collectedStrings.length; i += 1) {
    addText(collectedStrings[i]);
  }

  return {
    glyphString: glyphs.join(''),
    uniqueCount: glyphs.length,
    sourceEntryCount: collectedStrings.length,
    namespaces: targetNamespaces,
  };
}
