// FtLocalizationTable.js — L1 核心零依赖多语言本地化表（三语热切/多级回退链/防注入参数插值/缺失键审计 · 0 DOM/Three · <= 240L · 决策 #180）。

export const FT_LOCALIZATION_SNAPSHOT_SCHEMA = 'ft.core.localization-snapshot/v1';

const DEFAULT_FALLBACK_CHAIN = Object.freeze(['en-US', 'zh-CN']);

function normalizeLocaleTag(locale) {
  const cleaned = String(locale || '').trim();
  return cleaned || 'en-US';
}

function escapeUnsafeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 安全参数插值：使用函数替换彻底规避 $&/$1 反向注入，可选 HTML 实体转义防 XSS。 */
export function interpolateLocalizedTemplate(template, params = null, { sanitizeHtml = false } = {}) {
  const raw = String(template ?? '');
  if (!params || typeof params !== 'object') return raw;
  return raw.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (fullMatch, tokenKey) => {
    if (!Object.prototype.hasOwnProperty.call(params, tokenKey)) return fullMatch;
    const rawVal = params[tokenKey];
    if (rawVal === null || rawVal === undefined) return '';
    const strVal = String(rawVal);
    return sanitizeHtml ? escapeUnsafeHtml(strVal) : strVal;
  });
}

/** 创建零外部依赖多语言本地化表（支持 zh-CN / en-US / ja-JP 任意语种热切与缺失键回退审计）。 */
export function createFtLocalizationTable({
  defaultLocale = 'zh-CN',
  fallbackChain = DEFAULT_FALLBACK_CHAIN,
  initialLocales = null,
  sanitizeParamsByDefault = false,
} = {}) {
  let activeLocale = normalizeLocaleTag(defaultLocale);
  const baseFallbackChain = Array.isArray(fallbackChain) && fallbackChain.length > 0
    ? fallbackChain.map(normalizeLocaleTag)
    : [...DEFAULT_FALLBACK_CHAIN];
  const sanitizeDefault = Boolean(sanitizeParamsByDefault);

  /** @type {Map<string, Map<string, string>>} */
  const tablesByLocale = new Map();
  /** @type {Map<string, { key: string, locale: string, count: number, fallbackLocale: string | null }>} */
  const missingKeyAudit = new Map();
  const localeListeners = new Set();

  let totalTranslations = 0, totalFallbackHits = 0, totalMissingHits = 0, localeSwitchCount = 0, disposed = false;

  function ensureLocaleMap(locale) {
    const tag = normalizeLocaleTag(locale);
    let table = tablesByLocale.get(tag);
    if (!table) {
      table = new Map();
      tablesByLocale.set(tag, table);
    }
    return table;
  }

  function registerLocale(locale, entries = {}, { merge = true } = {}) {
    if (disposed) return 0;
    const table = ensureLocaleMap(locale);
    if (!merge) table.clear();
    let count = 0;
    if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) {
        const key = String(k || '').trim();
        if (!key) continue;
        table.set(key, String(v ?? ''));
        count += 1;
      }
    }
    return count;
  }

  function setEntry(locale, key, template) {
    if (disposed) return false;
    const cleanKey = String(key || '').trim();
    if (!cleanKey) return false;
    ensureLocaleMap(locale).set(cleanKey, String(template ?? ''));
    return true;
  }

  if (initialLocales && typeof initialLocales === 'object') {
    for (const [loc, dict] of Object.entries(initialLocales)) registerLocale(loc, dict);
  }

  function getFallbackChain(locale = activeLocale) {
    const primary = normalizeLocaleTag(locale);
    const ordered = [primary];
    // 若区域码含子标签（如 ja-JP），自动尝试基础语种（ja）后再进入全局回退链
    const dashIdx = primary.indexOf('-');
    if (dashIdx > 0) {
      const langOnly = primary.slice(0, dashIdx);
      if (!ordered.includes(langOnly)) ordered.push(langOnly);
    }
    for (let i = 0; i < baseFallbackChain.length; i += 1) {
      const fb = baseFallbackChain[i];
      if (!ordered.includes(fb)) ordered.push(fb);
    }
    return ordered;
  }

  function recordMissingAudit(requestedLocale, key, fallbackLocale, fallbackValue = '') {
    const auditKey = `${requestedLocale}::${key}`;
    const prev = missingKeyAudit.get(auditKey);
    if (prev) {
      prev.count += 1;
      prev.fallbackLocale = fallbackLocale;
      prev.fallbackValue = fallbackValue;
    } else {
      missingKeyAudit.set(auditKey, { key, locale: requestedLocale, count: 1, fallbackLocale, fallbackValue });
    }
  }

  /** 按当前语种与逐级回退链翻译文本，支持安全参数插值并记录缺失键审计。 */
  function translate(key, params = null, options = null) {
    const cleanKey = String(key ?? '').trim();
    if (!cleanKey) return '';
    totalTranslations += 1;
    const requestedLocale = options?.locale ? normalizeLocaleTag(options.locale) : activeLocale;
    const chain = getFallbackChain(requestedLocale);
    const sanitizeHtml = options?.sanitizeHtml !== undefined ? Boolean(options.sanitizeHtml) : sanitizeDefault;

    for (let i = 0; i < chain.length; i += 1) {
      const candidateLocale = chain[i];
      const dict = tablesByLocale.get(candidateLocale);
      if (dict && dict.has(cleanKey)) {
        const template = dict.get(cleanKey);
        if (i > 0) {
          totalFallbackHits += 1;
          recordMissingAudit(requestedLocale, cleanKey, candidateLocale, template);
        }
        return interpolateLocalizedTemplate(template, params, { sanitizeHtml });
      }
    }

    totalMissingHits += 1;
    const fallbackText = options?.defaultValue !== undefined ? String(options.defaultValue) : cleanKey;
    recordMissingAudit(requestedLocale, cleanKey, null, fallbackText);
    return interpolateLocalizedTemplate(fallbackText, params, { sanitizeHtml });
  }

  function setLocale(nextLocale) {
    if (disposed) return activeLocale;
    const normalized = normalizeLocaleTag(nextLocale);
    if (normalized === activeLocale) return activeLocale;
    const prev = activeLocale;
    activeLocale = normalized;
    localeSwitchCount += 1;
    for (const fn of [...localeListeners]) fn(activeLocale, prev);
    return activeLocale;
  }

  function subscribeLocaleChange(listener) {
    if (disposed || typeof listener !== 'function') return () => {};
    localeListeners.add(listener);
    return () => { localeListeners.delete(listener); };
  }

  function auditLocaleCoverage(targetLocale, referenceLocale = 'zh-CN') {
    const refTable = tablesByLocale.get(normalizeLocaleTag(referenceLocale));
    const tgtTable = tablesByLocale.get(normalizeLocaleTag(targetLocale));
    const refKeys = refTable ? Array.from(refTable.keys()) : [];
    const missingKeys = refKeys.filter((k) => !tgtTable || !tgtTable.has(k));
    const translatedCount = refKeys.length - missingKeys.length;
    return {
      locale: normalizeLocaleTag(targetLocale),
      referenceLocale: normalizeLocaleTag(referenceLocale),
      totalKeys: refKeys.length,
      translatedCount,
      missingKeys,
      coveragePct: refKeys.length > 0 ? Number(((translatedCount / refKeys.length) * 100).toFixed(2)) : 100,
    };
  }

  function getLocalizationDebugSnapshot() {
    const locales = Array.from(tablesByLocale.keys());
    const totalKeysByLocale = {}, tables = {}, allKeys = new Set();
    for (const [loc, map] of tablesByLocale.entries()) {
      totalKeysByLocale[loc] = map.size;
      tables[loc] = Object.fromEntries(map.entries());
      for (const k of map.keys()) allKeys.add(k);
    }
    // 静态覆盖率缺失键（当前语种相对全量键集缺失的条目）+ 运行时动态审计缺失键合并输出
    const activeMap = tablesByLocale.get(activeLocale);
    const chain = getFallbackChain(activeLocale);
    const missingByKey = new Map();
    for (const k of allKeys) {
      if (activeMap && activeMap.has(k)) continue;
      let fbLoc = null, fbVal = k;
      for (let i = 1; i < chain.length; i += 1) {
        const d = tablesByLocale.get(chain[i]);
        if (d && d.has(k)) { fbLoc = chain[i]; fbVal = d.get(k); break; }
      }
      const audited = missingKeyAudit.get(`${activeLocale}::${k}`);
      missingByKey.set(k, { key: k, locale: activeLocale, count: audited?.count || 0, fallbackLocale: fbLoc, fallbackValue: fbVal });
    }
    for (const m of missingKeyAudit.values()) {
      if (m.locale === activeLocale && !missingByKey.has(m.key)) missingByKey.set(m.key, { ...m });
    }
    return {
      schemaVersion: FT_LOCALIZATION_SNAPSHOT_SCHEMA,
      locale: activeLocale,
      activeLocale,
      locales,
      availableLocales: locales,
      fallbackChain: chain,
      tables,
      totalKeysByLocale,
      missingKeys: Array.from(missingByKey.values()),
      runtimeMissingAudit: Array.from(missingKeyAudit.values()).map((m) => ({ ...m })),
      subscriberCount: localeListeners.size,
      stats: { totalTranslations, totalFallbackHits, totalMissingHits, localeSwitchCount, disposed },
    };
  }

  return {
    registerLocale,
    setEntry,
    setLocale,
    getLocale: () => activeLocale,
    listLocales: () => Array.from(tablesByLocale.keys()),
    getFallbackChain,
    t: translate,
    translate,
    subscribeLocaleChange,
    auditLocaleCoverage,
    getMissingKeyAudit: () => Array.from(missingKeyAudit.values()).map((m) => ({ ...m })),
    clearMissingKeyAudit: () => { missingKeyAudit.clear(); },
    getLocalizationDebugSnapshot,
    getDebugSnapshot: getLocalizationDebugSnapshot,
    dispose() {
      disposed = true;
      localeListeners.clear();
      missingKeyAudit.clear();
      tablesByLocale.clear();
    },
  };
}
