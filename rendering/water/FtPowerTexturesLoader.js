// FtPowerTexturesLoader.js — SharedAssets/powerTextures 零拷贝探测加载与 --no-commercial 同尺寸无缝程序化回退器（<=230L）。
// 工程铁律：1) 先经 /__demo-capabilities.json 探测 powerTexturesAvailable，在 --no-commercial 下严格 0 次 /shared-assets/* 请求、0 条 404；
//           2) 离线/无商业模式下即时合成同通道语义无缝周期纹理（noise4layers / noise3layers / fractalSimplex / flowSpeedNoise / windwakerFoam）；
//           3) 全部噪声贴图保持线性原始数值（NoColorSpace）+ RepeatWrapping + Mipmap 各向异性过滤，4 轮 dispose 显存严格 +0/+0。

import {
  resolveRenderingBackend, makeBackendDataTexture, makeBackendImageTexture,
  configureBackendTextureSampling, hasBackendImageTextureCtor,
} from '../../backend-adapter/index.js';

export const POWER_TEXTURE_KEYS = Object.freeze([
  'noise4layers',
  'noise3layers',
  'fractalSimplex',
  'flowSpeedNoise',
  'windwakerFoam',
]);

function pHash(ix, iy, period, seed) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function periodicNoise2d(u, v, freq, seed) {
  const x = u * freq, y = v * freq;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = pHash(ix, iy, freq, seed), b = pHash(ix + 1, iy, freq, seed);
  const c = pHash(ix, iy + 1, freq, seed), d = pHash(ix + 1, iy + 1, freq, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function periodicFbm(u, v, baseFreq, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, f = baseFreq;
  for (let o = 0; o < octaves; o += 1) {
    sum += periodicNoise2d(u, v, f, seed + o * 19) * amp;
    norm += amp;
    f *= 2;
    amp *= 0.5;
  }
  return sum / Math.max(1e-5, norm);
}

function periodicVoronoiFoam(u, v, cells, seed) {
  const x = u * cells, y = v * cells;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  let d1 = 9.0, d2 = 9.0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const jx = pHash(ix + dx, iy + dy, cells, seed);
      const jy = pHash(ix + dx, iy + dy, cells, seed + 97);
      const ox = dx + 0.15 + jx * 0.70 - fx;
      const oy = dy + 0.15 + jy * 0.70 - fy;
      const d = Math.hypot(ox, oy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  const edge = Math.max(0, Math.min(1, 1.0 - (d2 - d1) / 0.16));
  const web = edge * edge * (3 - 2 * edge);
  const interior = Math.max(0, Math.min(1, d1 * 0.78));
  return Math.max(0, Math.min(1, interior * 0.55 + web * 0.92));
}

/** 生成与 SharedAssets/powerTextures 五张贴图同通道语义的无缝周期 RGBA8 像素集（纯 CPU，零 DOM 依赖）。 */
export function buildProceduralPowerTextureBuffers(size = 128) {
  const N = Math.max(16, Math.min(512, Math.trunc(size) || 128));
  const total = N * N * 4;
  const noise4layers = new Uint8Array(total);
  const noise3layers = new Uint8Array(total);
  const fractalSimplex = new Uint8Array(total);
  const flowSpeedNoise = new Uint8Array(total);
  const windwakerFoam = new Uint8Array(total);

  for (let y = 0; y < N; y += 1) {
    const v = y / N;
    for (let x = 0; x < N; x += 1) {
      const u = x / N, o = (y * N + x) * 4;
      noise4layers[o] = Math.round(periodicFbm(u, v, 4, 3, 11) * 255);
      noise4layers[o + 1] = Math.round(periodicFbm(u, v, 8, 3, 37) * 255);
      noise4layers[o + 2] = Math.round(periodicFbm(u, v, 12, 2, 73) * 255);
      noise4layers[o + 3] = Math.round(periodicFbm(u, v, 16, 2, 109) * 255);

      noise3layers[o] = Math.round(periodicFbm(u, v, 2, 3, 151) * 255);
      noise3layers[o + 1] = Math.round(periodicFbm(u, v, 4, 3, 193) * 255);
      noise3layers[o + 2] = Math.round(periodicFbm(u, v, 6, 3, 241) * 255);
      noise3layers[o + 3] = 255;

      const simp = Math.round(periodicFbm(u, v, 4, 4, 307) * 255);
      fractalSimplex[o] = simp; fractalSimplex[o + 1] = simp; fractalSimplex[o + 2] = simp; fractalSimplex[o + 3] = 255;

      flowSpeedNoise[o] = Math.round(periodicFbm(u, v, 3, 2, 401) * 255);
      flowSpeedNoise[o + 1] = Math.round(periodicFbm(u, v, 3, 2, 457) * 255);
      flowSpeedNoise[o + 2] = Math.round(periodicFbm(u, v, 5, 2, 509) * 255);
      flowSpeedNoise[o + 3] = 255;

      const fm = Math.round(periodicVoronoiFoam(u, v, 6, 613) * 255);
      windwakerFoam[o] = fm; windwakerFoam[o + 1] = fm; windwakerFoam[o + 2] = fm; windwakerFoam[o + 3] = 255;
    }
  }
  return { size: N, noise4layers, noise3layers, fractalSimplex, flowSpeedNoise, windwakerFoam };
}

const POWER_NOISE_SAMPLING = Object.freeze({
  wrap: 'repeat', minFilter: 'linear_mipmap_linear', magFilter: 'linear',
  generateMipmaps: true, flipY: false, noColorSpace: true, anisotropy: 4,
});

/** 零网络即时创建 5 联程序化周期噪声贴图包（用于首帧 <100ms 瞬开，后台再无缝热换真源 PNG）。 */
export function createProceduralPowerTexturePack({ THREE = null, backendAdapter = null, size = 64 } = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('createProceduralPowerTexturePack requires THREE or backendAdapter');
  const proc = buildProceduralPowerTextureBuffers(size);
  const textures = {};
  for (const key of POWER_TEXTURE_KEYS) {
    const dt = makeBackendDataTexture(backendCtx, {
      data: proc[key], width: proc.size, height: proc.size, format: 'rgba', type: 'unsigned_byte',
    });
    textures[key] = configureBackendTextureSampling(backendCtx, dt, POWER_NOISE_SAMPLING);
  }
  let disposed = false;
  return {
    source: 'procedural_fallback',
    loadedRealCount: 0,
    sharedRequests: 0,
    capabilities: null,
    textures,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const key of POWER_TEXTURE_KEYS) {
        const t = textures[key];
        if (t?.image && typeof t.image.close === 'function') t.image.close();
        t?.dispose?.();
      }
    },
  };
}

/** 创建并异步零拷贝升级 SharedAssets/powerTextures 五联噪声贴图包（--no-commercial 零 404 即时回退）。 */
export async function loadFtPowerTextures({
  THREE = null,
  backendAdapter = null,
  noCommercial = false,
  fallbackSize = 128,
  capabilitiesUrl = '/__demo-capabilities.json',
  fetchImpl = globalThis.fetch,
  asyncLoader = null,
  useBudgetUpload = false,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) throw new Error('loadFtPowerTextures requires THREE or backendAdapter');
  const basePack = createProceduralPowerTexturePack({ backendAdapter: backendCtx.driver, THREE: backendCtx.rawThree, size: fallbackSize });
  const { textures, dispose } = basePack;
  let disposed = false;
  const wrappedDispose = () => { disposed = true; dispose(); };

  if (noCommercial || typeof fetchImpl !== 'function') {
    return { source: 'procedural_fallback', loadedRealCount: 0, sharedRequests: 0, capabilities: null, textures, dispose: wrappedDispose };
  }

  let cap = null;
  try {
    const r = await fetchImpl(capabilitiesUrl, { cache: 'no-store' });
    if (r?.ok) cap = await r.json();
  } catch (err) {
    console.debug?.('[FtPowerTexturesLoader] capability probe fallback:', err?.message || err);
  }
  if (!cap || cap.noCommercialMode || !cap.powerTexturesAvailable || !cap.powerTextureUrls) {
    return { source: 'procedural_fallback', loadedRealCount: 0, sharedRequests: 0, capabilities: cap, textures, dispose: wrappedDispose };
  }

  let sharedRequests = 0, loadedRealCount = 0;
  const hasImgTex = hasBackendImageTextureCtor(backendCtx);

  await Promise.all(POWER_TEXTURE_KEYS.map(async (key) => {
    const url = cap.powerTextureUrls[key];
    if (!url || disposed) return;
    try {
      sharedRequests += 1;
      const mountBmp = (bmp) => {
        if (!bmp) return;
        if (disposed) { bmp.close?.(); return; }
        const prev = textures[key];
        textures[key] = makeBackendImageTexture(backendCtx, bmp, POWER_NOISE_SAMPLING);
        prev?.dispose?.();
        loadedRealCount += 1;
      };
      if (asyncLoader && typeof asyncLoader.enqueue === 'function' && hasImgTex) {
        const dec = await asyncLoader.enqueue({
          id: `power_tex_${key}`, label: `水体贴图 ${key}`, url, decodeType: 'image_bitmap', priority: 1,
          bitmapOptions: { premultiplyAlpha: 'none', imageOrientation: 'none' }, tag: 'water_power_tex', bypassCache: true,
          ...(useBudgetUpload ? { estimatedUploadMs: 0.4, onUpload: (d) => { mountBmp(d?.imageBitmap); return d; } } : {}),
        });
        if (!useBudgetUpload) { if (dec?.imageBitmap) mountBmp(dec.imageBitmap); else if (dec?.buffer) loadedRealCount += 1; }
        return;
      }
      const resp = await fetchImpl(url);
      if (!resp?.ok || disposed) return;
      if (typeof createImageBitmap === 'function' && hasImgTex) {
        mountBmp(await createImageBitmap(await resp.blob(), { premultiplyAlpha: 'none', imageOrientation: 'none' }));
      } else { await resp.arrayBuffer(); loadedRealCount += 1; }
    } catch (err) {
      console.warn?.(`[FtPowerTexturesLoader] fallback on ${key}:`, err?.message || err);
    }
  }));

  return {
    source: loadedRealCount === POWER_TEXTURE_KEYS.length ? 'shared_power_textures' : (loadedRealCount > 0 ? 'hybrid_power_textures' : 'procedural_fallback'),
    loadedRealCount,
    sharedRequests,
    capabilities: cap,
    textures,
    dispose: wrappedDispose,
  };
}
