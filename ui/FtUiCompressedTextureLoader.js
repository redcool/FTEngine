// FtUiCompressedTextureLoader.js — L2 UI 域默认 KTX2 压缩纹理加载器（桌面 BC7_SRGB / 移动 ASTC_4X4_SRGB，禁 6×6/8×8/BC5，Worker + LRU + 零 404 平滑降级，<=240L · 决策 #162）。
import { parseKtx2HeaderAndMetadata, resolveAstcBlockFromVkFormat, unpackKtx2LevelPayload } from '../foundation/worker-job-system/Ktx2BinaryCodec.js';

export const FT_UI_TEXTURE_FORMATS = Object.freeze({ BC7_SRGB: 'bc7-srgb', ASTC_4X4_SRGB: 'astc-4x4-srgb', RGBA8_SRGB: 'rgba8-srgb' });
export const FT_UI_FORBIDDEN_VK_FORMATS = Object.freeze([141, 142, 165, 166, 171, 172]);
const UI_ALLOWED_USAGES = new Set(['ui_sprite_srgb', 'ui_atlas_srgb']);

export function normalizeUiGpuCapabilities(input = null, capabilityProbe = null) {
  const probed = typeof capabilityProbe === 'function' ? capabilityProbe(input) : input;
  if (probed && typeof probed === 'object') {
    if (probed.features && typeof probed.features.has === 'function') {
      return Object.freeze({ bc7: probed.features.has('texture-compression-bc'), astc: probed.features.has('texture-compression-astc'), etc2: probed.features.has('texture-compression-etc2'), source: 'webgpu' });
    }
    return Object.freeze({ bc7: Boolean(probed.hasBc7 ?? probed.bc7), astc: Boolean(probed.hasAstc ?? probed.astc), etc2: Boolean(probed.hasEtc2 ?? probed.etc2), source: probed.source || 'injected' });
  }
  return Object.freeze({ bc7: false, astc: false, etc2: false, source: 'fallback-none' });
}

export function resolveUiCompressedTarget(capabilities = null, capabilityProbe = null) {
  const caps = normalizeUiGpuCapabilities(capabilities, capabilityProbe);
  if (caps.bc7) return Object.freeze({ format: FT_UI_TEXTURE_FORMATS.BC7_SRGB, isCompressed: true, isFallbackUncompressed: false, vramSavingTargetPct: 75, capabilities: caps });
  if (caps.astc) return Object.freeze({ format: FT_UI_TEXTURE_FORMATS.ASTC_4X4_SRGB, isCompressed: true, isFallbackUncompressed: false, vramSavingTargetPct: 75, capabilities: caps });
  return Object.freeze({ format: FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, isCompressed: false, isFallbackUncompressed: true, vramSavingTargetPct: 0, capabilities: caps });
}

export function estimateUiTextureVramBytes(width, height, format = FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, mipLevels = 1) {
  const levels = Math.max(1, Math.floor(mipLevels || 1));
  const is4x4 = format === FT_UI_TEXTURE_FORMATS.BC7_SRGB || format === FT_UI_TEXTURE_FORMATS.ASTC_4X4_SRGB;
  let total = 0; let w = Math.max(1, Math.floor(width || 1)); let h = Math.max(1, Math.floor(height || 1));
  for (let i = 0; i < levels; i += 1) {
    total += is4x4 ? Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 16 : w * h * 4;
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  return total;
}

export function deriveUiKtx2CandidateUrl(url = '') {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (/\.ktx2(?:[?#].*)?$/i.test(clean)) return clean;
  return /\.(?:png|webp|jpe?g)(?:[?#].*)?$/i.test(clean) ? clean.replace(/\.(?:png|webp|jpe?g)(?=[?#]|$)/i, '.ktx2') : '';
}

function validateUiKtx2Container(parsed) {
  const vk = Number(parsed?.vkFormat ?? 0);
  const astcBlock = String(parsed?.astcBlockSize || resolveAstcBlockFromVkFormat(vk) || '').toLowerCase();
  if (FT_UI_FORBIDDEN_VK_FORMATS.includes(vk) || astcBlock === '6x6' || astcBlock === '8x8') {
    return { valid: false, reason: `ui_forbidden_ktx2_format(vk=${vk},astc=${astcBlock || 'none'})` };
  }
  const layout = String(parsed?.ftChannelLayout || '').toLowerCase();
  if (layout === 'normal_xy_linear' || layout === 'dual_normal_rg_ba_linear') {
    return { valid: false, reason: `ui_invalid_channel_layout(${layout})` };
  }
  return { valid: true, reason: null };
}

function toArrayBuffer(raw) {
  if (raw instanceof ArrayBuffer) return raw;
  if (ArrayBuffer.isView(raw)) return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  if (raw?.buffer instanceof ArrayBuffer) return raw.buffer;
  if (ArrayBuffer.isView(raw?.buffer)) return raw.buffer.buffer.slice(raw.buffer.byteOffset, raw.buffer.byteOffset + raw.buffer.byteLength);
  return null;
}

/** 创建 UI 默认 KTX2 压缩纹理加载器（零强 DOM 依赖，支持 Worker 异步加载、LRU 缓存、平滑回退与 4 轮 dispose +0/+0）。 */
export function createFtUiCompressedTextureLoader(options = {}) {
  const capabilityProbe = typeof options.capabilityProbe === 'function' ? options.capabilityProbe : null;
  let activeCapabilities = normalizeUiGpuCapabilities(options.capabilities || null, capabilityProbe);
  const asyncLoader = options.asyncLoader || null;
  const ktx2Transcoder = options.ktx2Transcoder || null;
  const fetchFn = typeof options.fetchImpl === 'function' ? options.fetchImpl : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const defaultNoCommercial = Boolean(options.noCommercial ?? options.noCommercialMode);
  const maxCacheEntries = Math.max(1, Math.floor(options.maxCacheEntries ?? 64));
  const maxCacheBytes = Math.max(65536, Math.floor(options.maxCacheBytes ?? 32 * 1024 * 1024));
  const backendAdapter = options.backendAdapter || null;
  const createGpuTexture = typeof options.createGpuTexture === 'function' ? options.createGpuTexture
    : (typeof backendAdapter?.createCompressedTexture === 'function' ? (entry) => backendAdapter.createCompressedTexture(entry) : null);
  const disposeGpuTexture = typeof options.disposeGpuTexture === 'function' ? options.disposeGpuTexture
    : (typeof backendAdapter?.disposeResource === 'function' ? (tex) => backendAdapter.disposeResource(tex) : null);

  const cache = new Map();
  let cachedVramBytes = 0, compressedHits = 0, fallbackUncompressedHits = 0, cacheHits = 0, workerLoads = 0;
  let rejectedForbiddenFormatCount = 0, evictions = 0, totalRequests = 0, estimatedVramSavedBytes = 0;
  let liveGpuResources = 0, lastFallbackReason = null, disposed = false;

  function disposeEntry(entry) {
    if (!entry) return;
    cachedVramBytes = Math.max(0, cachedVramBytes - (entry.vramBytes || 0));
    if (entry.gpuTexture != null) {
      liveGpuResources = Math.max(0, liveGpuResources - 1);
      if (disposeGpuTexture) {
        try { disposeGpuTexture(entry.gpuTexture, entry); } catch (err) { lastFallbackReason = `gpu_dispose_err:${err?.message || err}`; }
      }
      entry.gpuTexture = null;
    }
  }

  function commitEntry(id, entry) {
    if (createGpuTexture) {
      entry.gpuTexture = createGpuTexture(entry);
      if (entry.gpuTexture != null) liveGpuResources += 1;
    }
    cache.set(id, entry);
    cachedVramBytes += entry.vramBytes;
    while (cache.size > maxCacheEntries || cachedVramBytes > maxCacheBytes) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      disposeEntry(oldest);
      evictions += 1;
    }
    return entry;
  }

  async function fetchBufferSafe(url, tag, noCommercial) {
    if (!url) return { buffer: null, usedWorker: false, reason: 'missing_url' };
    if (asyncLoader && typeof asyncLoader.enqueue === 'function') {
      try {
        const res = await asyncLoader.enqueue({ id: `${tag}:${url}`, url, decodeType: 'arraybuffer', priority: 0, tag, noCommercialMode: noCommercial });
        const buf = toArrayBuffer(res);
        return buf && buf.byteLength > 0 ? { buffer: buf, usedWorker: true, reason: null } : { buffer: null, usedWorker: true, reason: 'worker_empty' };
      } catch (err) {
        return { buffer: null, usedWorker: true, reason: `worker_err:${err?.status || err?.message || err}` };
      }
    }
    if (!fetchFn) return { buffer: null, usedWorker: false, reason: 'no_fetch_impl' };
    try {
      const resp = await fetchFn(url);
      if (!resp || resp.ok === false || Number(resp.status) >= 400) return { buffer: null, usedWorker: false, reason: `http_${resp?.status ?? 'error'}` };
      const buf = toArrayBuffer(await resp.arrayBuffer());
      return buf && buf.byteLength > 0 ? { buffer: buf, usedWorker: false, reason: null } : { buffer: null, usedWorker: false, reason: 'empty_body' };
    } catch (err) {
      return { buffer: null, usedWorker: false, reason: `fetch_err:${err?.message || err}` };
    }
  }

  async function loadUiTexture(specOrUrl) {
    if (disposed) throw new Error('FtUiCompressedTextureLoader is disposed');
    totalRequests += 1;
    const spec = typeof specOrUrl === 'string' ? { url: specOrUrl } : (specOrUrl || {});
    const usage = UI_ALLOWED_USAGES.has(String(spec.usage || '').toLowerCase()) ? String(spec.usage).toLowerCase() : 'ui_sprite_srgb';
    const id = String(spec.id || spec.ktx2Url || spec.url || spec.fallbackUrl || `ui_tex_${totalRequests}`);
    if (cache.has(id) && !spec.bypassCache) {
      const hit = cache.get(id);
      cache.delete(id); cache.set(id, hit); cacheHits += 1;
      return { ...hit, fromCache: true };
    }

    const noCommercial = Boolean(defaultNoCommercial || spec.noCommercial || spec.noCommercialMode);
    const target = resolveUiCompressedTarget(spec.capabilities || activeCapabilities, capabilityProbe);
    const ktx2Url = spec.ktx2Url || deriveUiKtx2CandidateUrl(spec.url || '');
    const fallbackUrl = spec.fallbackUrl || (/\.ktx2(?:[?#].*)?$/i.test(String(spec.url || '')) ? '' : (spec.url || ''));
    let fallbackReason = noCommercial ? 'no_commercial_mode' : (!target.isCompressed ? 'no_hardware_compression' : null);

    if (target.isCompressed && !noCommercial) {
      let rawKtx2 = toArrayBuffer(spec.ktx2Buffer);
      let usedWorker = false;
      if (!rawKtx2 && ktx2Url) {
        const fetched = await fetchBufferSafe(ktx2Url, 'ui_ktx2', false);
        rawKtx2 = fetched.buffer; usedWorker = fetched.usedWorker;
        if (!rawKtx2) fallbackReason = fetched.reason || 'ktx2_unavailable';
      } else if (!rawKtx2) fallbackReason = 'no_ktx2_candidate';

      if (rawKtx2) {
        try {
          const parsed = parseKtx2HeaderAndMetadata(rawKtx2);
          const guard = validateUiKtx2Container(parsed);
          if (!guard.valid) {
            rejectedForbiddenFormatCount += 1; fallbackReason = guard.reason;
          } else {
            let levelBytes;
            if (ktx2Transcoder && typeof ktx2Transcoder.transcodeKtx2 === 'function') {
              const transcoded = await ktx2Transcoder.transcodeKtx2(rawKtx2, { capabilities: target.capabilities, preferredAstcBlock: '4x4' });
              levelBytes = transcoded?.levels?.[0]?.data || new Uint8Array(0);
            } else {
              const lv0 = parsed.levels[0];
              const slice = new Uint8Array(rawKtx2, lv0.byteOffset, Math.min(lv0.byteLength, rawKtx2.byteLength - lv0.byteOffset));
              const unpacked = unpackKtx2LevelPayload(slice, parsed, lv0.uncompressedByteLength || slice.byteLength);
              levelBytes = unpacked.ok ? unpacked.bytes : slice;
            }
            const width = Math.max(1, parsed.pixelWidth || spec.width || 64);
            const height = Math.max(1, parsed.pixelHeight || spec.height || 64);
            const mipLevels = Math.max(1, parsed.levelCount || spec.mipLevels || 1);
            const vramBytes = estimateUiTextureVramBytes(width, height, target.format, mipLevels);
            const rgba8Bytes = estimateUiTextureVramBytes(width, height, FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, mipLevels);
            const vramSavedBytes = Math.max(0, rgba8Bytes - vramBytes);
            compressedHits += 1; if (usedWorker) workerLoads += 1; estimatedVramSavedBytes += vramSavedBytes;
            return commitEntry(id, {
              id, usage, format: target.format, isCompressed: true, isFallbackUncompressed: false,
              width, height, mipLevels, vramBytes, uncompressedRgba8Bytes: rgba8Bytes, vramSavedBytes,
              vramSavingPct: rgba8Bytes > 0 ? Math.round((vramSavedBytes / rgba8Bytes) * 100) : 0,
              sourceUrl: ktx2Url || id, usedWorker, fallbackReason: null, data: levelBytes, gpuTexture: null, fromCache: false,
            });
          }
        } catch (err) { fallbackReason = `ktx2_parse_err:${err?.message || err}`; }
      }
    }

    let fallbackBytes = toArrayBuffer(spec.fallbackBuffer);
    let usedWorkerFallback = false;
    if (!fallbackBytes && fallbackUrl && !noCommercial) {
      const fb = await fetchBufferSafe(fallbackUrl, 'ui_fallback', noCommercial);
      fallbackBytes = fb.buffer; usedWorkerFallback = fb.usedWorker;
      if (!fallbackBytes && !fallbackReason) fallbackReason = fb.reason;
    }
    const width = Math.max(1, Math.floor(spec.width || 64)), height = Math.max(1, Math.floor(spec.height || 64));
    const mipLevels = Math.max(1, Math.floor(spec.mipLevels || 1));
    const rgba8Bytes = estimateUiTextureVramBytes(width, height, FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, mipLevels);
    const data = fallbackBytes ? new Uint8Array(fallbackBytes) : new Uint8Array(width * height * 4);
    fallbackUncompressedHits += 1; if (usedWorkerFallback) workerLoads += 1;
    lastFallbackReason = fallbackReason || 'uncompressed_fallback';
    return commitEntry(id, {
      id, usage, format: FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, isCompressed: false, isFallbackUncompressed: true,
      width, height, mipLevels, vramBytes: rgba8Bytes, uncompressedRgba8Bytes: rgba8Bytes, vramSavedBytes: 0, vramSavingPct: 0,
      sourceUrl: fallbackUrl || id, usedWorker: usedWorkerFallback, fallbackReason: lastFallbackReason, data, gpuTexture: null, fromCache: false,
    });
  }

  function release(id) { const e = cache.get(id); if (!e) return false; cache.delete(id); disposeEntry(e); return true; }
  function clear() { for (const e of cache.values()) disposeEntry(e); cache.clear(); cachedVramBytes = 0; }
  function dispose() { if (disposed) return; clear(); disposed = true; }

  return {
    getTargetFormat: () => resolveUiCompressedTarget(activeCapabilities, capabilityProbe),
    setCapabilities: (caps) => { activeCapabilities = normalizeUiGpuCapabilities(caps, capabilityProbe); return activeCapabilities; },
    loadUiTexture, hasCached: (id) => cache.has(id), release, clear, dispose,
    getStats: () => ({
      targetFormat: resolveUiCompressedTarget(activeCapabilities, capabilityProbe).format,
      compressedHits, fallbackUncompressedHits, cacheHits, workerLoads, rejectedForbiddenFormatCount,
      evictions, totalRequests, liveEntries: cache.size, liveGpuResources,
      estimatedVramBytes: cachedVramBytes, estimatedVramSavedBytes, lastFallbackReason, disposed,
    }),
  };
}
