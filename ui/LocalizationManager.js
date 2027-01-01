// LocalizationManager.js — L2 UI 域多语言国际化管理器（FTEngine v0.3.1.0 · 决策 #63 Phase L3B）。
// 核心能力：
//   1. 支持 zh-CN / en-US 及任意 locale 按命名空间加载与运行时热切；
//   2. 确定性回退链（如 zh-HK -> zh-CN -> en-US -> key），绝不返回 undefined；
//   3. 支持 {var} 插值、zero/one/other 复数与缺键告警回调；
//   4. collectPrewarmGlyphs() + prewarmSdfTextTarget() 直连 ui/SdfTextCore.js / SdfTextRenderer.js 预热 3D 世界文字图集，切语零缺字零抖动；
//   5. 严守 L2 零 DOM 硬依赖、零兄弟域耦合、SPEC-ENG-KISS-001 <= 450L。

import {
  DEFAULT_FALLBACK_LOCALE,
  DEFAULT_LOCALE,
  buildLocaleFallbackChain,
  extractUniqueGlyphsFromNamespaces,
  formatLocalizedTemplate,
  normalizeLocaleTag,
  resolvePluralTemplate,
} from './localization/I18nFormatterAndCharset.js';

export const DEFAULT_I18N_NAMESPACE = 'common';

function parseNamespacedKey(rawKey, explicitNamespace = null) {
  const key = String(rawKey ?? '').trim();
  if (explicitNamespace) {
    return { namespace: String(explicitNamespace), entryKey: key };
  }
  const colonIdx = key.indexOf(':');
  if (colonIdx > 0) {
    return { namespace: key.slice(0, colonIdx), entryKey: key.slice(colonIdx + 1) };
  }
  const dotIdx = key.indexOf('.');
  if (dotIdx > 0) {
    return { namespace: key.slice(0, dotIdx), entryKey: key.slice(dotIdx + 1) };
  }
  return { namespace: DEFAULT_I18N_NAMESPACE, entryKey: key };
}

/**
 * 创建 FTEngine L2 多语言国际化管理器。
 * @param {object} [options]
 */
export function createLocalizationManager(options = {}) {
  let activeLocale = normalizeLocaleTag(options.defaultLocale || options.locale || DEFAULT_LOCALE);
  const fallbackLocale = normalizeLocaleTag(options.fallbackLocale || DEFAULT_FALLBACK_LOCALE);
  const customFallbackMap = options.fallbackMap ? { ...options.fallbackMap } : null;
  const eventBus = options.eventBus || null;
  let onMissingKey = typeof options.onMissingKey === 'function' ? options.onMissingKey : null;

  /** @type {Map<string, Map<string, Record<string, any>>>} locale -> (namespace -> entries) */
  const store = new Map();
  /** @type {Set<Function>} */
  const listeners = new Set();

  let missingKeyCount = 0;
  let localeSwitchCount = 0;
  let prewarmInvokeCount = 0;
  let disposed = false;

  function ensureLocaleMap(locale) {
    const norm = normalizeLocaleTag(locale);
    let nsMap = store.get(norm);
    if (!nsMap) {
      nsMap = new Map();
      store.set(norm, nsMap);
    }
    return nsMap;
  }

  /**
   * 按语言与命名空间合并注册词条。
   */
  function registerNamespace(locale, namespace, entries) {
    if (disposed || !entries || typeof entries !== 'object') return 0;
    const nsMap = ensureLocaleMap(locale);
    const ns = String(namespace || DEFAULT_I18N_NAMESPACE).trim() || DEFAULT_I18N_NAMESPACE;
    const existing = nsMap.get(ns) || {};
    const keys = Object.keys(entries);
    for (let i = 0; i < keys.length; i += 1) {
      existing[keys[i]] = entries[keys[i]];
    }
    nsMap.set(ns, existing);
    return keys.length;
  }

  /**
   * 批量注册单个 locale 下的多命名空间词典（如 { ui: {...}, combat: {...} }）。
   */
  function registerDictionary(locale, nsBundles) {
    if (disposed || !nsBundles || typeof nsBundles !== 'object') return 0;
    let total = 0;
    for (const [key, val] of Object.entries(nsBundles)) {
      if (val && typeof val === 'object' && !('zero' in val || 'one' in val || 'other' in val)) {
        total += registerNamespace(locale, key, val);
      } else {
        total += registerNamespace(locale, DEFAULT_I18N_NAMESPACE, { [key]: val });
      }
    }
    return total;
  }

  if (options.dictionaries && typeof options.dictionaries === 'object') {
    for (const [loc, bundle] of Object.entries(options.dictionaries)) {
      registerDictionary(loc, bundle);
    }
  }

  function lookupRawEntry(rawKey, targetLocale, explicitNamespace = null) {
    const parsed = parseNamespacedKey(rawKey, explicitNamespace);
    const chain = buildLocaleFallbackChain(targetLocale, fallbackLocale, customFallbackMap);

    for (let i = 0; i < chain.length; i += 1) {
      const loc = chain[i];
      const nsMap = store.get(loc);
      if (!nsMap) continue;

      const nsTable = nsMap.get(parsed.namespace);
      if (nsTable && Object.prototype.hasOwnProperty.call(nsTable, parsed.entryKey)) {
        return { found: true, locale: loc, namespace: parsed.namespace, entry: nsTable[parsed.entryKey], chain };
      }

      // 兼容扁平键直接注册在 common 命名空间（例如 'hud.hp' 整体为键名）
      const commonTable = nsMap.get(DEFAULT_I18N_NAMESPACE);
      if (commonTable && Object.prototype.hasOwnProperty.call(commonTable, rawKey)) {
        return { found: true, locale: loc, namespace: DEFAULT_I18N_NAMESPACE, entry: commonTable[rawKey], chain };
      }
    }

    return { found: false, locale: null, namespace: parsed.namespace, entry: null, chain };
  }

  /**
   * 翻译并格式化词条（按回退链查找、支持复数与 {var} 插值，绝不返回 undefined）。
   */
  function t(rawKey, params = null, opts = {}) {
    const key = String(rawKey ?? '');
    if (!key) return '';
    const targetLocale = opts?.locale ? normalizeLocaleTag(opts.locale) : activeLocale;
    const hit = lookupRawEntry(key, targetLocale, opts?.namespace || null);

    if (hit.found) {
      const template = resolvePluralTemplate(hit.entry, params);
      if (typeof template === 'string') {
        return formatLocalizedTemplate(template, params);
      }
    }

    missingKeyCount += 1;
    if (onMissingKey) {
      try {
        onMissingKey({ key, locale: targetLocale, chain: hit.chain, namespace: hit.namespace });
      } catch (err) { void err; }
    }
    if (opts && typeof opts.defaultValue === 'string') {
      return formatLocalizedTemplate(opts.defaultValue, params);
    }
    return key;
  }

  function hasKey(rawKey, locale = activeLocale, namespace = null) {
    return lookupRawEntry(String(rawKey ?? ''), normalizeLocaleTag(locale), namespace).found;
  }

  /**
   * 提取指定语言与命名空间的去重 3D SDF 预热字符集字符串（直连 SdfTextCore.prewarm）。
   */
  function collectPrewarmGlyphs(locale = activeLocale, namespaces = null, opts = {}) {
    const norm = normalizeLocaleTag(locale);
    const nsMap = store.get(norm) || new Map();
    return extractUniqueGlyphsFromNamespaces(nsMap, {
      namespaces,
      includeBaseAscii: opts.includeBaseAscii !== false,
      extraChars: opts.extraChars || '',
    }).glyphString;
  }

  function collectPrewarmGlyphReport(locale = activeLocale, namespaces = null, opts = {}) {
    const norm = normalizeLocaleTag(locale);
    const nsMap = store.get(norm) || new Map();
    const report = extractUniqueGlyphsFromNamespaces(nsMap, {
      namespaces,
      includeBaseAscii: opts.includeBaseAscii !== false,
      extraChars: opts.extraChars || '',
    });
    return { locale: norm, ...report };
  }

  /**
   * 一键将指定语言去重字符集预热至 SdfTextRenderer / SdfTextCore（兼容 prewarm / atlasManager / atlas），
   * 支持 maxGlyphs 预算告警并在切语后自动刷新 GPU 脏字形队列。
   */
  function prewarmSdfTextTarget(sdfTarget, opts = {}) {
    if (!sdfTarget) return { locale: activeLocale, glyphCount: 0, warmedCount: 0, budgetExceeded: false };
    const targetLocale = normalizeLocaleTag(opts.locale || activeLocale);
    const fullGlyphs = collectPrewarmGlyphs(targetLocale, opts.namespaces || null, opts);
    const maxGlyphs = Math.max(0, Math.trunc(Number(opts.maxGlyphs ?? 256) || 0));
    const allChars = Array.from(fullGlyphs);
    const budgetExceeded = maxGlyphs > 0 && allChars.length > maxGlyphs;
    const glyphs = budgetExceeded ? allChars.slice(0, maxGlyphs).join('') : fullGlyphs;
    if (budgetExceeded && typeof opts.onBudgetExceeded === 'function') {
      try { opts.onBudgetExceeded({ locale: targetLocale, glyphCount: allChars.length, maxGlyphs }); } catch (err) { void err; }
    }

    let warmedCount = 0;
    if (typeof sdfTarget.prewarm === 'function') {
      warmedCount = Number(sdfTarget.prewarm(glyphs)) || 0;
    } else if (sdfTarget.atlasManager && typeof sdfTarget.atlasManager.prewarm === 'function') {
      warmedCount = Number(sdfTarget.atlasManager.prewarm(glyphs)) || 0;
    } else if (sdfTarget.atlas && typeof sdfTarget.atlas.prewarm === 'function') {
      warmedCount = Number(sdfTarget.atlas.prewarm(glyphs)) || 0;
    }
    if (sdfTarget.atlasTexture && warmedCount > 0) {
      sdfTarget.atlasTexture.unpackAlignment = 1;
      sdfTarget.atlasTexture.needsUpdate = true;
    }
    prewarmInvokeCount += 1;
    return {
      locale: targetLocale,
      glyphString: glyphs,
      glyphCount: Array.from(glyphs).length,
      totalUniqueGlyphs: allChars.length,
      budgetExceeded,
      warmedCount,
    };
  }

  /**
   * 运行时热切换语言：支持联动预热 3D SDF 目标，并通知全部订阅者与 EngineEventBus。
   */
  function setLocale(nextLocale, opts = {}) {
    if (disposed) return { changed: false, locale: activeLocale };
    const normalized = normalizeLocaleTag(nextLocale);
    const prevLocale = activeLocale;
    const changed = normalized !== prevLocale;
    activeLocale = normalized;

    let prewarmResult = null;
    if (opts.prewarmTarget) {
      prewarmResult = prewarmSdfTextTarget(opts.prewarmTarget, {
        locale: activeLocale,
        namespaces: opts.prewarmNamespaces || null,
      });
    }

    if (changed) {
      localeSwitchCount += 1;
      const payload = { previousLocale: prevLocale, locale: activeLocale, prewarmResult };
      for (const fn of listeners) {
        try {
          fn(payload);
        } catch (err) { void err; }
      }
      if (eventBus && typeof eventBus.emit === 'function') {
        eventBus.emit('ui:locale_changed', payload);
      }
    }

    return { changed, previousLocale: prevLocale, locale: activeLocale, prewarmResult };
  }

  function onLocaleChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getDiagnostics() {
    const locales = Array.from(store.keys());
    return {
      activeLocale,
      fallbackLocale,
      fallbackChain: buildLocaleFallbackChain(activeLocale, fallbackLocale, customFallbackMap),
      registeredLocales: locales,
      listenerCount: listeners.size,
      missingKeyCount,
      localeSwitchCount,
      prewarmInvokeCount,
      disposed,
    };
  }

  return {
    registerNamespace,
    registerDictionary,
    t,
    hasKey,
    setLocale,
    getLocale: () => activeLocale,
    getAvailableLocales: () => Array.from(store.keys()),
    getFallbackChain: (loc = activeLocale) =>
      buildLocaleFallbackChain(loc, fallbackLocale, customFallbackMap),
    collectPrewarmGlyphs,
    collectPrewarmGlyphReport,
    prewarmSdfTextTarget,
    onLocaleChange,
    setMissingKeyHandler: (fn) => {
      onMissingKey = typeof fn === 'function' ? fn : null;
    },
    getDiagnostics,
    dispose: () => {
      listeners.clear();
      store.clear();
      disposed = true;
    },
  };
}
