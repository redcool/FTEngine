// ProceduralSkyMathAndNoise.js — L2 天空域纯无耦合大气散射数学与 3D Perlin-Worley 云噪声生成子单元（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 严守零 DOM、零 Three.js、零反向导入父模块。

export const SKY_SCATTER_TIERS = Object.freeze({
  HIGH_DUAL_SAMPLE: 'high_dual_sample',
  MOBILE_SINGLE_STEP: 'mobile_single_step',
});

export const CLOUD_NOISE_TIERS = Object.freeze({
  MOBILE_32: 32, // 32 * 32 * 32 * 4 = 131,072 bytes (128 KB)
  PC_64: 64,     // 64 * 64 * 64 * 4 = 1,048,576 bytes (1 MB)
});

// 人类 gamebox1 实测天际线黄金穹顶投影参数：max(y, 0.008 * 4) + 0.015 * 4
export const DEFAULT_CLOUD_DOME_PROJECTION = Object.freeze([0.032, 0.06]);

export const DEFAULT_SKY_AND_CLOUDS_CONFIG = Object.freeze({
  scatterTier: SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE,
  cloudNoiseResolution: CLOUD_NOISE_TIERS.PC_64,
  atmosphereThickness: 1.0,
  skyTint: [0.5, 0.5, 0.5],
  groundColor: [0.369, 0.349, 0.341],
  exposure: 1.3,
  sunSizeRange: [0.9, 1.0],
  moonSizeRange: [0.996, 1.0],
  cloudEnabled: true,
  domeProjection: [0.032, 0.06],
  cloudScale: 0.42,
  cloudSpeed: 0.045,
  cloudDistribution: [0.28, 0.62],
  cloudIntensity: 1.0,
  cloudDisappearHeight: 0.015,
  cloudMaxColor: [1.0, 0.98, 0.94],
  cloudMinColor: [0.36, 0.44, 0.56],
  silverLiningStrength: 0.38,
});

const K_DEFAULT_WAVELENGTH = [0.65, 0.57, 0.475];
const K_VAR_WAVELENGTH = [0.15, 0.15, 0.15];
const K_OUTER_RADIUS = 1.025;
const K_OUTER_RADIUS2 = K_OUTER_RADIUS * K_OUTER_RADIUS;
const K_INNER_RADIUS = 1.0;
const K_INNER_RADIUS2 = 1.0;
const K_CAMERA_HEIGHT = 0.0001;
const K_MIE = 0.001;
const K_SUN_BRIGHTNESS = 20.0;
const K_MAX_SCATTER = 50.0;
const K_HD_SUNDISK_INTENSITY = 15.0;
const K_KM_ESUN = K_MIE * K_SUN_BRIGHTNESS;
const K_KM_4PI = K_MIE * 4.0 * Math.PI;
const K_SCALE = 1.0 / (K_OUTER_RADIUS - 1.0);
const K_SCALE_DEPTH = 0.25;
const K_SCALE_OVER_DEPTH = K_SCALE / K_SCALE_DEPTH;
const K_SAMPLES = 2.0;

export function clampSky(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clampSky01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function sanitizeSkyFinite(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function smoothstepSky(edge0, edge1, x) {
  const t = clampSky01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function lerpSkyScalar(a, b, t) {
  return a + (b - a) * t;
}

export function normalizeSky3(x, y, z, out) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) {
    out[0] = 0; out[1] = 1; out[2] = 0;
    return out;
  }
  const inv = 1 / len;
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

export function evaluateAtmosphereScale(inCos) {
  const x = 1.0 - clampSky(inCos, -1.0, 1.0);
  return 0.25 * Math.exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.8 + x * 5.25))));
}

export function evaluateHenyeyGreenstein(g, cosTheta) {
  const g2 = g * g;
  const num = 1.0 - g2;
  const denom = Math.max(1e-5, 1.0 + g2 - 2.0 * g * cosTheta);
  return num / Math.pow(denom, 1.5);
}

export function evaluateCelestialDiskAtten(lightDir, ray, rangeMin, rangeMax) {
  const d = clampSky01(lightDir[0] * ray[0] + lightDir[1] * ray[1] + lightDir[2] * ray[2]);
  const s = smoothstepSky(rangeMin, rangeMax, d);
  if (s <= 1e-5) return 0;
  return clampSky(s * s * (1.0 + 0.08 * Math.min(25.0, evaluateHenyeyGreenstein(0.88, s))), 0, 3.0);
}

export function projectCloudDomePosition(rayDir, domeProjection = DEFAULT_CLOUD_DOME_PROJECTION, outVec = [0, 0, 0]) {
  const minY = Math.max(0.004, sanitizeSkyFinite(domeProjection?.[0], 0.032));
  const bias = Math.max(0.005, sanitizeSkyFinite(domeProjection?.[1], 0.06));
  const denom = Math.max(rayDir[1], minY) + bias;
  const inv = 1.0 / denom;
  outVec[0] = rayDir[0] * inv;
  outVec[1] = rayDir[1] * inv;
  outVec[2] = rayDir[2] * inv;
  return outVec;
}

function hash3Periodic(ix, iy, iz, period) {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  const wz = ((iz % period) + period) % period;
  let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(wz, 2147483647);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise3D(x, y, z, period) {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  const tx = x - fx;
  const ty = y - fy;
  const tz = z - fz;
  // 五次 C² 连续 Perlin 缓动曲线，彻底消除 3D 晶格边界二阶导折痕块化
  const ux = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const uy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const uz = tz * tz * tz * (tz * (tz * 6 - 15) + 10);

  const x00 = lerpSkyScalar(hash3Periodic(fx, fy, fz, period), hash3Periodic(fx + 1, fy, fz, period), ux);
  const x10 = lerpSkyScalar(hash3Periodic(fx, fy + 1, fz, period), hash3Periodic(fx + 1, fy + 1, fz, period), ux);
  const x01 = lerpSkyScalar(hash3Periodic(fx, fy, fz + 1, period), hash3Periodic(fx + 1, fy, fz + 1, period), ux);
  const x11 = lerpSkyScalar(hash3Periodic(fx, fy + 1, fz + 1, period), hash3Periodic(fx + 1, fy + 1, fz + 1, period), ux);
  return lerpSkyScalar(lerpSkyScalar(x00, x10, uy), lerpSkyScalar(x01, x11, uy), uz);
}

function periodicWorley3D(x, y, z, cells) {
  const gx = Math.floor(x);
  const gy = Math.floor(y);
  const gz = Math.floor(z);
  let minDistSq = 9.0;
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const cx = gx + dx;
        const cy = gy + dy;
        const cz = gz + dz;
        const px = cx + hash3Periodic(cx, cy, cz, cells) - x;
        const py = cy + hash3Periodic(cx + 17, cy + 31, cz + 7, cells) - y;
        const pz = cz + hash3Periodic(cx + 53, cy + 11, cz + 41, cells) - z;
        const d2 = px * px + py * py + pz * pz;
        if (d2 < minDistSq) minDistSq = d2;
      }
    }
  }
  const u = clampSky01(1.0 - Math.sqrt(minDistSq));
  return u * u * (3 - 2 * u);
}

const CLOUD_NOISE_CACHE = new Map();

export function buildProceduralCloudNoise3D(resolution = CLOUD_NOISE_TIERS.PC_64, { useCache = true } = {}) {
  const size = resolution >= 64 ? CLOUD_NOISE_TIERS.PC_64 : CLOUD_NOISE_TIERS.MOBILE_32;
  if (useCache && CLOUD_NOISE_CACHE.has(size)) return CLOUD_NOISE_CACHE.get(size);

  const data = new Uint8Array(size * size * size * 4);
  const invSize = 1.0 / size;
  let offset = 0;

  for (let z = 0; z < size; z += 1) {
    const fz = z * invSize;
    for (let y = 0; y < size; y += 1) {
      const fy = y * invSize;
      for (let x = 0; x < size; x += 1) {
        const fx = x * invSize;
        const pLow = periodicValueNoise3D(fx * 4, fy * 4, fz * 4, 4);
        const pMid = periodicValueNoise3D(fx * 8, fy * 8, fz * 8, 8);
        const pHigh = periodicValueNoise3D(fx * 16, fy * 16, fz * 16, 16);
        const fbm = 0.52 * pLow + 0.32 * pMid + 0.16 * pHigh;
        const wLow = periodicWorley3D(fx * 4, fy * 4, fz * 4, 4);
        const wHigh = periodicWorley3D(fx * 8, fy * 8, fz * 8, 8);

        const baseCloud = clampSky01(0.42 * wLow + 0.58 * fbm);
        const detailMid = clampSky01(0.45 * wHigh + 0.35 * pMid + 0.20 * pHigh);
        const detailFine = clampSky01(0.55 * periodicValueNoise3D(fx * 12, fy * 12, fz * 12, 12) + 0.45 * pHigh);

        data[offset] = Math.round((1.0 - baseCloud) * 255);
        data[offset + 1] = Math.round(detailMid * 255);
        data[offset + 2] = Math.round(detailFine * 255);
        data[offset + 3] = Math.round(baseCloud * 255);
        offset += 4;
      }
    }
  }

  const record = { resolution: size, byteLength: data.byteLength, format: 'RGBA8', data };
  if (useCache) CLOUD_NOISE_CACHE.set(size, record);
  return record;
}

export function sampleProceduralCloudNoise3D(noiseVolume, u, v, w, outRgba = [0, 0, 0, 0]) {
  const size = noiseVolume.resolution;
  const data = noiseVolume.data;
  const wrap = (val) => (((val % 1) + 1) % 1) * size;
  const sx = wrap(u), sy = wrap(v), sz = wrap(w);
  const x0 = Math.floor(sx) % size, y0 = Math.floor(sy) % size, z0 = Math.floor(sz) % size;
  const x1 = (x0 + 1) % size, y1 = (y0 + 1) % size, z1 = (z0 + 1) % size;
  const fx = sx - Math.floor(sx), fy = sy - Math.floor(sy), fz = sz - Math.floor(sz);

  const idx = (ix, iy, iz) => ((iz * size + iy) * size + ix) * 4;
  const i000 = idx(x0, y0, z0), i100 = idx(x1, y0, z0);
  const i010 = idx(x0, y1, z0), i110 = idx(x1, y1, z0);
  const i001 = idx(x0, y0, z1), i101 = idx(x1, y0, z1);
  const i011 = idx(x0, y1, z1), i111 = idx(x1, y1, z1);

  const inv255 = 1 / 255;
  for (let c = 0; c < 4; c += 1) {
    const c00 = lerpSkyScalar(data[i000 + c], data[i100 + c], fx);
    const c10 = lerpSkyScalar(data[i010 + c], data[i110 + c], fx);
    const c01 = lerpSkyScalar(data[i001 + c], data[i101 + c], fx);
    const c11 = lerpSkyScalar(data[i011 + c], data[i111 + c], fx);
    outRgba[c] = lerpSkyScalar(lerpSkyScalar(c00, c10, fy), lerpSkyScalar(c01, c11, fy), fz) * inv255;
  }
  return outRgba;
}

const SCRATCH_INV_W = [0, 0, 0];

/**
 * 零 GC 大气散射顶点色同源求值（支持 PC 双步与移动单步双档）。
 */
export function computeSkyVertexScatterInto(cfg, sunDir, sunColor, rayDir, outSky, outGround, outSun) {
  for (let c = 0; c < 3; c += 1) {
    const tintG = Math.pow(Math.max(1e-4, cfg.skyTint[c]), 1 / 2.2);
    const wl = lerpSkyScalar(K_DEFAULT_WAVELENGTH[c] - K_VAR_WAVELENGTH[c], K_DEFAULT_WAVELENGTH[c] + K_VAR_WAVELENGTH[c], 1 - tintG);
    SCRATCH_INV_W[c] = 1.0 / Math.pow(wl, 4);
  }
  const kRayleigh = 0.0025 * Math.pow(Math.max(0.01, cfg.atmosphereThickness), 2.5);
  const kKrESun = kRayleigh * K_SUN_BRIGHTNESS;
  const kKr4PI = kRayleigh * 4.0 * Math.PI;
  const camY = K_INNER_RADIUS + K_CAMERA_HEIGHT;

  let cIn0 = 0, cIn1 = 0, cIn2 = 0;
  let cOut0 = 0, cOut1 = 0, cOut2 = 0;

  if (rayDir[1] >= 0) {
    const far = Math.sqrt(K_OUTER_RADIUS2 + K_INNER_RADIUS2 * rayDir[1] * rayDir[1] - K_INNER_RADIUS2) - K_INNER_RADIUS * rayDir[1];
    const sampleLen = far / K_SAMPLES;
    const scaledLen = sampleLen * K_SCALE;

    if (cfg.scatterTier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP) {
      const startCos = rayDir[1] * camY;
      const lightCos = sunDir[0] * (rayDir[0] * 0.02) + sunDir[1] * (camY + rayDir[1] * 0.02) + sunDir[2] * (rayDir[2] * 0.02);
      const scatter = clampSky(evaluateAtmosphereScale(startCos) + evaluateAtmosphereScale(lightCos), 0, K_MAX_SCATTER);
      const f0 = Math.exp(-scatter * (SCRATCH_INV_W[0] * kKr4PI + K_KM_4PI)) * scaledLen;
      const f1 = Math.exp(-scatter * (SCRATCH_INV_W[1] * kKr4PI + K_KM_4PI)) * scaledLen;
      const f2 = Math.exp(-scatter * (SCRATCH_INV_W[2] * kKr4PI + K_KM_4PI)) * scaledLen;
      cIn0 = f0 * SCRATCH_INV_W[0] * kKrESun; cIn1 = f1 * SCRATCH_INV_W[1] * kKrESun; cIn2 = f2 * SCRATCH_INV_W[2] * kKrESun;
      cOut0 = f0 * K_KM_ESUN; cOut1 = f1 * K_KM_ESUN; cOut2 = f2 * K_KM_ESUN;
    } else {
      const startDepth = Math.exp(K_SCALE_OVER_DEPTH * -K_CAMERA_HEIGHT);
      const startOffset = startDepth * evaluateAtmosphereScale(rayDir[1]);
      let spx = rayDir[0] * sampleLen * 0.5;
      let spy = camY + rayDir[1] * sampleLen * 0.5;
      let spz = rayDir[2] * sampleLen * 0.5;
      let f0 = 0, f1 = 0, f2 = 0;
      for (let i = 0; i < 2; i += 1) {
        const h = Math.hypot(spx, spy, spz);
        const d = Math.exp(K_SCALE_OVER_DEPTH * (K_INNER_RADIUS - h));
        const lAng = (sunDir[0] * spx + sunDir[1] * spy + sunDir[2] * spz) / h;
        const cAng = (rayDir[0] * spx + rayDir[1] * spy + rayDir[2] * spz) / h;
        const scatter = clampSky(startOffset + d * (evaluateAtmosphereScale(lAng) - evaluateAtmosphereScale(cAng)), 0, K_MAX_SCATTER);
        const w = d * scaledLen;
        f0 += Math.exp(-scatter * (SCRATCH_INV_W[0] * kKr4PI + K_KM_4PI)) * w;
        f1 += Math.exp(-scatter * (SCRATCH_INV_W[1] * kKr4PI + K_KM_4PI)) * w;
        f2 += Math.exp(-scatter * (SCRATCH_INV_W[2] * kKr4PI + K_KM_4PI)) * w;
        spx += rayDir[0] * sampleLen; spy += rayDir[1] * sampleLen; spz += rayDir[2] * sampleLen;
      }
      cIn0 = f0 * SCRATCH_INV_W[0] * kKrESun; cIn1 = f1 * SCRATCH_INV_W[1] * kKrESun; cIn2 = f2 * SCRATCH_INV_W[2] * kKrESun;
      cOut0 = f0 * K_KM_ESUN; cOut1 = f1 * K_KM_ESUN; cOut2 = f2 * K_KM_ESUN;
    }
  } else {
    const far = -K_CAMERA_HEIGHT / Math.min(-0.001, rayDir[1]);
    const px = rayDir[0] * far, py = camY + rayDir[1] * far, pz = rayDir[2] * far;
    const d0 = Math.exp(-K_CAMERA_HEIGHT / K_SCALE_DEPTH);
    const cScale = evaluateAtmosphereScale(-(rayDir[0] * px + rayDir[1] * py + rayDir[2] * pz));
    const lScale = evaluateAtmosphereScale(sunDir[0] * px + sunDir[1] * py + sunDir[2] * pz);
    const scatter = clampSky(d0 * (lScale + cScale) - d0 * cScale, 0, K_MAX_SCATTER);
    const w = d0 * ((far / K_SAMPLES) * K_SCALE);
    const a0 = Math.exp(-scatter * (SCRATCH_INV_W[0] * kKr4PI + K_KM_4PI));
    const a1 = Math.exp(-scatter * (SCRATCH_INV_W[1] * kKr4PI + K_KM_4PI));
    const a2 = Math.exp(-scatter * (SCRATCH_INV_W[2] * kKr4PI + K_KM_4PI));
    cIn0 = a0 * w * (SCRATCH_INV_W[0] * kKrESun + K_KM_ESUN);
    cIn1 = a1 * w * (SCRATCH_INV_W[1] * kKrESun + K_KM_ESUN);
    cIn2 = a2 * w * (SCRATCH_INV_W[2] * kKrESun + K_KM_ESUN);
    cOut0 = clampSky01(a0); cOut1 = clampSky01(a1); cOut2 = clampSky01(a2);
  }

  const eyeCos = -(sunDir[0] * rayDir[0] + sunDir[1] * rayDir[1] + sunDir[2] * rayDir[2]);
  const rayleighP = 0.75 + 0.75 * eyeCos * eyeCos;
  outGround[0] = cfg.exposure * (cIn0 + cfg.groundColor[0] * cOut0);
  outGround[1] = cfg.exposure * (cIn1 + cfg.groundColor[1] * cOut1);
  outGround[2] = cfg.exposure * (cIn2 + cfg.groundColor[2] * cOut2);
  outSky[0] = cfg.exposure * cIn0 * rayleighP;
  outSky[1] = cfg.exposure * cIn1 * rayleighP;
  outSky[2] = cfg.exposure * cIn2 * rayleighP;

  const lightInt = clampSky(Math.hypot(sunColor[0], sunColor[1], sunColor[2]), 0.25, 1.0);
  outSun[0] = K_HD_SUNDISK_INTENSITY * clampSky01(cOut0) * (sunColor[0] / lightInt);
  outSun[1] = K_HD_SUNDISK_INTENSITY * clampSky01(cOut1) * (sunColor[1] / lightInt);
  outSun[2] = K_HD_SUNDISK_INTENSITY * clampSky01(cOut2) * (sunColor[2] / lightInt);
}
