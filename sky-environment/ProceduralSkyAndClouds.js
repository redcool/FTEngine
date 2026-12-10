// ProceduralSkyAndClouds.js — Phase G1 独立运行期过程天空与 1-Tap 3D 远景云（零 DOM、零开发期编辑器依赖、零 GPU 回读）。
// 核心架构：
//   1. 顶点级 Rayleigh + Mie 大气散射与 Horner 多项式光学深度 scale(inCos)，支持双档：
//      - high_dual_sample（PC 高配，kSamples=2 手动展开）
//      - mobile_single_step（移动端极省算力单步核）
//   2. 片元级地平线平滑 lerp(groundColor, skyColor, saturate(ray.y / 0.02)) + HG 相位太阳光晕盘(+L)与夜间月亮盘(-L)。
//   3. 1-Tap 3D 远景云：强制采纳人类实测黄金穹顶投影参数 localPos / (max(localPos.y, 0.032) + 0.06)，
//      仅 1 次 3D 纹理采样即可直达天际线且弱重复；采用能量受控 lerp + 柔和前向银边，杜绝正午/黄昏过曝炸白。
//   4. 启动期纯 JS 确定性生成无缝可平铺 3D Perlin-Worley 噪声纹理（移动 32^3=128KB / PC 64^3=1MB RGBA8），永久缓存复用。
//   5. 原生联动 DayTimeSystem（兼容 *.daytime.json 可选 skyAndClouds 字段）、WeatherSystem（云量/云底暗色/风漂移）与 SphereFogSystem（实时回灌地平线色消除天际线断层）。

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
  cloudNoiseResolution: CLOUD_NOISE_TIERS.MOBILE_32,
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
const SKY_GROUND_THRESHOLD = 0.02;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerpScalar(a, b, t) {
  return a + (b - a) * t;
}

function normalize3(x, y, z, out) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) {
    out[0] = 0; out[1] = 1; out[2] = 0;
    return out;
  }
  const inv = 1 / len;
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

/**
 * Horner 多项式大气光学深度近似函数。
 */
export function evaluateAtmosphereScale(inCos) {
  const x = 1.0 - clamp(inCos, -1.0, 1.0);
  return 0.25 * Math.exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.8 + x * 5.25))));
}

/**
 * Henyey-Greenstein 相位函数（用于太阳/月亮光晕盘）。
 */
export function evaluateHenyeyGreenstein(g, cosTheta) {
  const g2 = g * g;
  const num = 1.0 - g2;
  const denom = Math.max(1e-5, 1.0 + g2 - 2.0 * g * cosTheta);
  return num / Math.pow(denom, 1.5);
}

/**
 * 太阳/月亮光盘衰减计算（平滑截断 + 前向光晕）。
 */
export function evaluateCelestialDiskAtten(lightDir, ray, rangeMin, rangeMax) {
  const d = clamp01(lightDir[0] * ray[0] + lightDir[1] * ray[1] + lightDir[2] * ray[2]);
  const s = smoothstep(rangeMin, rangeMax, d);
  if (s <= 1e-5) return 0;
  // 能量受控前向光晕，既保中心亮盘又不产生无限溢出
  return clamp(s * s * (1.0 + 0.08 * Math.min(25.0, evaluateHenyeyGreenstein(0.88, s))), 0, 3.0);
}

/**
 * 人类实测黄金天际线穹顶投影公式：localPos / (max(localPos.y, minY) + bias)。
 * 默认 [0.032, 0.06]（即 0.008*4 与 0.015*4），使 1 次 3D 采样云层自然延展至天际线且弱重复。
 */
export function projectCloudDomePosition(rayDir, domeProjection = DEFAULT_CLOUD_DOME_PROJECTION, outVec = [0, 0, 0]) {
  const minY = Math.max(0.004, sanitizeFinite(domeProjection?.[0], 0.032));
  const bias = Math.max(0.005, sanitizeFinite(domeProjection?.[1], 0.06));
  const denom = Math.max(rayDir[1], minY) + bias;
  const inv = 1.0 / denom;
  outVec[0] = rayDir[0] * inv;
  outVec[1] = rayDir[1] * inv;
  outVec[2] = rayDir[2] * inv;
  return outVec;
}

// ─── 确定性可无缝平铺 3D Perlin-Worley 云噪声生成器（零商业资产依赖，128KB/1MB） ───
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
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  const uz = tz * tz * (3 - 2 * tz);

  const c000 = hash3Periodic(fx, fy, fz, period);
  const c100 = hash3Periodic(fx + 1, fy, fz, period);
  const c010 = hash3Periodic(fx, fy + 1, fz, period);
  const c110 = hash3Periodic(fx + 1, fy + 1, fz, period);
  const c001 = hash3Periodic(fx, fy, fz + 1, period);
  const c101 = hash3Periodic(fx + 1, fy, fz + 1, period);
  const c011 = hash3Periodic(fx, fy + 1, fz + 1, period);
  const c111 = hash3Periodic(fx + 1, fy + 1, fz + 1, period);

  const x00 = lerpScalar(c000, c100, ux);
  const x10 = lerpScalar(c010, c110, ux);
  const x01 = lerpScalar(c001, c101, ux);
  const x11 = lerpScalar(c011, c111, ux);
  const y0 = lerpScalar(x00, x10, uy);
  const y1 = lerpScalar(x01, x11, uy);
  return lerpScalar(y0, y1, uz);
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
        const jx = hash3Periodic(cx, cy, cz, cells);
        const jy = hash3Periodic(cx + 17, cy + 31, cz + 7, cells);
        const jz = hash3Periodic(cx + 53, cy + 11, cz + 41, cells);
        const px = cx + jx - x;
        const py = cy + jy - y;
        const pz = cz + jz - z;
        const d2 = px * px + py * py + pz * pz;
        if (d2 < minDistSq) minDistSq = d2;
      }
    }
  }
  return clamp01(1.0 - Math.sqrt(minDistSq));
}

const CLOUD_NOISE_CACHE = new Map();

/**
 * 构建确定性无缝可平铺 3D Perlin-Worley 云噪声 RGBA8 纹理数据（32^3 = 128 KB / 64^3 = 1 MB）。
 * R = 主卷云反相空洞密度, G = 中频细节, B = 高频边缘絮状, A = 柔和高度遮罩。
 */
export function buildProceduralCloudNoise3D(resolution = CLOUD_NOISE_TIERS.MOBILE_32, { useCache = true } = {}) {
  const size = resolution >= 64 ? CLOUD_NOISE_TIERS.PC_64 : CLOUD_NOISE_TIERS.MOBILE_32;
  if (useCache && CLOUD_NOISE_CACHE.has(size)) {
    return CLOUD_NOISE_CACHE.get(size);
  }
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
        const wLow = periodicWorley3D(fx * 4, fy * 4, fz * 4, 4);
        const wHigh = periodicWorley3D(fx * 8, fy * 8, fz * 8, 8);

        const baseCloud = clamp01(0.55 * wLow + 0.30 * pLow + 0.15 * pMid);
        const detailMid = clamp01(0.6 * wHigh + 0.4 * pMid);
        const detailFine = clamp01(periodicValueNoise3D(fx * 12, fy * 12, fz * 12, 12));

        data[offset] = Math.round((1.0 - baseCloud) * 255); // R: 1 - density（对齐 1 - noise.x 习惯）
        data[offset + 1] = Math.round(detailMid * 255);     // G: 中频卷云明暗
        data[offset + 2] = Math.round(detailFine * 255);    // B: 高频边缘细节
        data[offset + 3] = Math.round(baseCloud * 255);     // A: 基础覆盖度
        offset += 4;
      }
    }
  }

  const record = {
    resolution: size,
    byteLength: data.byteLength,
    format: 'RGBA8',
    data,
  };
  if (useCache) CLOUD_NOISE_CACHE.set(size, record);
  return record;
}

/**
 * 三线性采样 3D RGBA8 周期性云噪声（CPU 同源参考，严格 1 次等效 3D 采样，零 GC）。
 */
export function sampleProceduralCloudNoise3D(noiseVolume, u, v, w, outRgba = [0, 0, 0, 0]) {
  const size = noiseVolume.resolution;
  const data = noiseVolume.data;
  const wrap = (val) => {
    const f = ((val % 1) + 1) % 1;
    return f * size;
  };
  const sx = wrap(u);
  const sy = wrap(v);
  const sz = wrap(w);
  const x0 = Math.floor(sx) % size;
  const y0 = Math.floor(sy) % size;
  const z0 = Math.floor(sz) % size;
  const x1 = (x0 + 1) % size;
  const y1 = (y0 + 1) % size;
  const z1 = (z0 + 1) % size;
  const fx = sx - Math.floor(sx);
  const fy = sy - Math.floor(sy);
  const fz = sz - Math.floor(sz);

  const idx = (ix, iy, iz) => ((iz * size + iy) * size + ix) * 4;
  const i000 = idx(x0, y0, z0); const i100 = idx(x1, y0, z0);
  const i010 = idx(x0, y1, z0); const i110 = idx(x1, y1, z0);
  const i001 = idx(x0, y0, z1); const i101 = idx(x1, y0, z1);
  const i011 = idx(x0, y1, z1); const i111 = idx(x1, y1, z1);

  const inv255 = 1 / 255;
  for (let c = 0; c < 4; c += 1) {
    const c00 = lerpScalar(data[i000 + c], data[i100 + c], fx);
    const c10 = lerpScalar(data[i010 + c], data[i110 + c], fx);
    const c01 = lerpScalar(data[i001 + c], data[i101 + c], fx);
    const c11 = lerpScalar(data[i011 + c], data[i111 + c], fx);
    const cy0 = lerpScalar(c00, c10, fy);
    const cy1 = lerpScalar(c01, c11, fy);
    outRgba[c] = lerpScalar(cy0, cy1, fz) * inv255;
  }
  return outRgba;
}

// ─── WebGL2 GLSL 300 es 过程天空 + 1-Tap 远景云双轨着色器 ───
export const GLSL300_PROCEDURAL_SKY_VERT = /* glsl */ `#version 300 es
precision highp float;

in vec3 aPosition;

uniform mat4 uViewProjNoTranslate;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTint;
uniform vec3 uGroundColor;
uniform vec4 uSkyAtmoParams; // x=atmosphereThickness, y=exposure, z=mobileSingleStep(0/1), w=0

out vec3 vRayDir;
out vec3 vSkyColor;
out vec3 vGroundColor;
out vec3 vSunColor;

float atmoScale(float inCos) {
  float x = 1.0 - clamp(inCos, -1.0, 1.0);
  return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.80 + x * 5.25))));
}

float rayleighPhase(vec3 lightDir, vec3 negRay) {
  float c = dot(lightDir, negRay);
  return 0.75 + 0.75 * c * c;
}

void main() {
  vec3 eyeRay = normalize(aPosition);
  vRayDir = eyeRay;

  vec3 tintGamma = pow(max(uSkyTint, vec3(1e-4)), vec3(1.0 / 2.2));
  vec3 waveLen = mix(vec3(0.50, 0.42, 0.325), vec3(0.80, 0.72, 0.625), 1.0 - tintGamma);
  vec3 kInvWavelength = 1.0 / pow(waveLen, vec3(4.0));

  float kRayleigh = 0.0025 * pow(max(uSkyAtmoParams.x, 0.01), 2.5);
  float kKrESun = kRayleigh * 20.0;
  float kKr4PI = kRayleigh * 12.5663706;
  float kKmESun = 0.02;
  float kKm4PI = 0.01256637;
  float kOuter2 = 1.050625;
  float kScale = 40.0;
  float kScaleOverDepth = 160.0;
  vec3 camPos = vec3(0.0, 1.0001, 0.0);

  vec3 cIn = vec3(0.0);
  vec3 cOut = vec3(0.0);

  if (eyeRay.y >= 0.0) {
    float far = sqrt(kOuter2 + eyeRay.y * eyeRay.y - 1.0) - eyeRay.y;
    float sampleLen = far * 0.5;
    float scaledLen = sampleLen * kScale;

    if (uSkyAtmoParams.z > 0.5) {
      // 移动端极简单步核（CalcSkyInOut2 思路）
      float startCos = dot(eyeRay, camPos);
      vec3 sp = camPos + eyeRay * 0.02;
      float lightCos = dot(uSunDir, sp);
      float scatter = clamp(atmoScale(startCos) + atmoScale(lightCos), 0.0, 50.0);
      vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
      vec3 frontColor = atten * scaledLen;
      cIn = frontColor * kInvWavelength * kKrESun;
      cOut = frontColor * kKmESun;
    } else {
      // PC 高配双步手动展开核
      float startDepth = exp(kScaleOverDepth * -0.0001);
      float startOffset = startDepth * atmoScale(dot(eyeRay, camPos) / 1.0001);
      vec3 sampleRay = eyeRay * sampleLen;
      vec3 sp = camPos + sampleRay * 0.5;
      vec3 frontColor = vec3(0.0);
      for (int i = 0; i < 2; i++) {
        float h = length(sp);
        float d = exp(kScaleOverDepth * (1.0 - h));
        float lAng = dot(uSunDir, sp) / h;
        float cAng = dot(eyeRay, sp) / h;
        float scatter = clamp(startOffset + d * (atmoScale(lAng) - atmoScale(cAng)), 0.0, 50.0);
        vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
        frontColor += atten * (d * scaledLen);
        sp += sampleRay;
      }
      cIn = frontColor * kInvWavelength * kKrESun;
      cOut = frontColor * kKmESun;
    }
  } else {
    float far = -0.0001 / min(-0.001, eyeRay.y);
    vec3 pos = camPos + far * eyeRay;
    float d0 = exp(-0.0001 / 0.25);
    float cScale = atmoScale(dot(-eyeRay, pos));
    float lScale = atmoScale(dot(uSunDir, pos));
    float scatter = clamp(d0 * (lScale + cScale) - d0 * cScale, 0.0, 50.0);
    vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
    vec3 frontColor = atten * (d0 * (far * 0.5 * kScale));
    cIn = frontColor * (kInvWavelength * kKrESun + kKmESun);
    cOut = clamp(atten, 0.0, 1.0);
  }

  float exposure = uSkyAtmoParams.y;
  vGroundColor = exposure * (cIn + uGroundColor * cOut);
  vSkyColor = exposure * cIn * rayleighPhase(uSunDir, -eyeRay);
  float lightInt = clamp(length(uSunColor), 0.25, 1.0);
  vSunColor = 15.0 * clamp(cOut, 0.0, 1.0) * (uSunColor / lightInt);

  vec4 clip = uViewProjNoTranslate * vec4(aPosition, 1.0);
  gl_Position = clip.xyww;
}
`;

export const GLSL300_PROCEDURAL_SKY_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;

in vec3 vRayDir;
in vec3 vSkyColor;
in vec3 vGroundColor;
in vec3 vSunColor;

uniform sampler3D uCloudNoise3D;
uniform vec3 uSunDir;
uniform vec4 uCelestialRanges;  // xy=sunSizeRange, zw=moonSizeRange
uniform vec4 uCloudDomeScale;   // xy=domeProjection(0.032, 0.06), z=cloudScale, w=cloudIntensity
uniform vec4 uCloudDistHeight;  // xy=distribution(min,max), z=disappearHeight, w=silverLiningStrength
uniform vec4 uCloudScroll;      // xyz=windScrollOffset, w=cloudEnabled(0/1)
uniform vec3 uCloudMaxColor;
uniform vec3 uCloudMinColor;

out vec4 fragColor;

float hgPhase(float g, float cosT) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1e-5, 1.0 + g2 - 2.0 * g * cosT), 1.5);
}

float diskAtten(vec3 dir, vec3 ray, vec2 rng) {
  float s = smoothstep(rng.x, rng.y, clamp(dot(dir, ray), 0.0, 1.0));
  return clamp(s * s * (1.0 + 0.08 * min(25.0, hgPhase(0.88, s))), 0.0, 3.0);
}

void main() {
  vec3 ray = normalize(vRayDir);
  float horizonT = clamp(ray.y / 0.02, 0.0, 1.0);
  vec3 col = mix(vGroundColor, vSkyColor, horizonT);

  if (ray.y > 0.0) {
    float sunDisk = diskAtten(uSunDir, ray, uCelestialRanges.xy);
    float moonDisk = diskAtten(-uSunDir, ray, uCelestialRanges.zw);
    col += vSunColor * sunDisk + vec3(0.68, 0.78, 0.96) * moonDisk * 0.85;

    // 1-Tap 3D 远景云：人类实测天际线黄金投影 localPos / (max(y, 0.032) + 0.06)
    if (uCloudScroll.w > 0.5) {
      vec3 cloudPos = ray / (max(ray.y, uCloudDomeScale.x) + uCloudDomeScale.y);
      vec4 noise = texture(uCloudNoise3D, cloudPos * uCloudDomeScale.z + uCloudScroll.xyz);
      float upAtten = max(0.08, clamp(uSunDir.y, 0.0, 1.0));
      float shapeAtten = clamp(dot(1.0 - noise.xyz, vec3(0.0, 0.45, 0.85)), 0.15, 1.0);
      float rawCloud = smoothstep(uCloudDistHeight.x, uCloudDistHeight.y, 1.0 - noise.x) * uCloudDomeScale.w;
      float horizonFade = smoothstep(0.0, 0.22, ray.y - uCloudDistHeight.z);
      float cloudAlpha = clamp(rawCloud * horizonFade * shapeAtten, 0.0, 0.92);

      // 能量受控混合 + 太阳前向柔和银边，杜绝正午/黄昏过曝炸白
      float silver = pow(clamp(dot(uSunDir, ray), 0.0, 1.0), 8.0) * uCloudDistHeight.w * upAtten;
      vec3 cloudLit = mix(uCloudMinColor, uCloudMaxColor, clamp(shapeAtten * upAtten + 0.2, 0.0, 1.0)) + vSunColor * (silver * 0.12);
      col = mix(col, cloudLit, cloudAlpha);
    }
  }

  fragColor = vec4(col, 1.0);
}
`;

// ─── WebGPU WGSL 同源契约 ───
export const WGSL_PROCEDURAL_SKY_SHADER = /* wgsl */ `
struct ProceduralSkyUniforms {
  viewProjNoTranslate: mat4x4<f32>,
  sunDirAndThickness: vec4<f32>,  // xyz=sunDir, w=atmosphereThickness
  sunColorExposure: vec4<f32>,    // rgb=sunColor, a=exposure
  skyTintMode: vec4<f32>,         // rgb=skyTint, a=mobileSingleStep
  groundColor: vec4<f32>,         // rgb=groundColor, a=0
  celestialRanges: vec4<f32>,     // xy=sunRange, zw=moonRange
  cloudDomeScale: vec4<f32>,      // xy=(0.032, 0.06), z=scale, w=intensity
  cloudDistHeight: vec4<f32>,     // xy=dist, z=disappearHeight, w=silverLining
  cloudScroll: vec4<f32>,         // xyz=scroll, w=enabled
  cloudMaxColor: vec4<f32>,
  cloudMinColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSky: ProceduralSkyUniforms;
@group(0) @binding(1) var uCloudNoise3D: texture_3d<f32>;
@group(0) @binding(2) var uCloudSampler: sampler;

fn projectCloudDomePos(ray: vec3<f32>) -> vec3<f32> {
  return ray / (max(ray.y, uSky.cloudDomeScale.x) + uSky.cloudDomeScale.y);
}

fn sampleFarCloudOneTap(ray: vec3<f32>, skyCol: vec3<f32>, sunCol: vec3<f32>) -> vec3<f32> {
  let cloudPos = projectCloudDomePos(ray);
  let noise = textureSample(uCloudNoise3D, uCloudSampler, cloudPos * uSky.cloudDomeScale.z + uSky.cloudScroll.xyz);
  let upAtten = max(0.08, clamp(uSky.sunDirAndThickness.y, 0.0, 1.0));
  let shapeAtten = clamp(dot(vec3<f32>(1.0) - noise.xyz, vec3<f32>(0.0, 0.45, 0.85)), 0.15, 1.0);
  let rawCloud = smoothstep(uSky.cloudDistHeight.x, uSky.cloudDistHeight.y, 1.0 - noise.x) * uSky.cloudDomeScale.w;
  let horizonFade = smoothstep(0.0, 0.22, ray.y - uSky.cloudDistHeight.z);
  let cloudAlpha = clamp(rawCloud * horizonFade * shapeAtten, 0.0, 0.92);
  let silver = pow(clamp(dot(uSky.sunDirAndThickness.xyz, ray), 0.0, 1.0), 8.0) * uSky.cloudDistHeight.w * upAtten;
  let cloudLit = mix(uSky.cloudMinColor.rgb, uSky.cloudMaxColor.rgb, clamp(shapeAtten * upAtten + 0.2, 0.0, 1.0)) + sunCol * (silver * 0.12);
  return mix(skyCol, cloudLit, cloudAlpha);
}
`;

// 天气状态到远景云分布/云底暗色的纯数据映射
const WEATHER_CLOUD_MODIFIERS = Object.freeze({
  clear: { distMin: 0.34, distMax: 0.68, intensity: 0.88, minColor: [0.46, 0.56, 0.70], maxColor: [1.0, 0.98, 0.94] },
  wind: { distMin: 0.28, distMax: 0.60, intensity: 1.0, minColor: [0.54, 0.48, 0.40], maxColor: [0.96, 0.88, 0.74] },
  snow: { distMin: 0.16, distMax: 0.46, intensity: 1.05, minColor: [0.58, 0.64, 0.72], maxColor: [0.90, 0.94, 0.98] },
  rain: { distMin: 0.12, distMax: 0.40, intensity: 1.15, minColor: [0.22, 0.26, 0.32], maxColor: [0.58, 0.64, 0.70] },
  thunder: { distMin: 0.08, distMax: 0.34, intensity: 1.25, minColor: [0.14, 0.16, 0.22], maxColor: [0.44, 0.48, 0.56] },
});

/**
 * 创建独立运行期过程天空与 1-Tap 3D 远景云控制器。
 */
export function createProceduralSkyAndClouds(options = {}) {
  const cfg = {
    scatterTier: options.scatterTier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      ? SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      : SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE,
    cloudNoiseResolution: options.cloudNoiseResolution >= 64
      ? CLOUD_NOISE_TIERS.PC_64
      : CLOUD_NOISE_TIERS.MOBILE_32,
    atmosphereThickness: clamp(sanitizeFinite(options.atmosphereThickness, DEFAULT_SKY_AND_CLOUDS_CONFIG.atmosphereThickness), 0.05, 5.0),
    skyTint: Array.isArray(options.skyTint) ? [...options.skyTint] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.skyTint],
    groundColor: Array.isArray(options.groundColor) ? [...options.groundColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.groundColor],
    exposure: clamp(sanitizeFinite(options.exposure, DEFAULT_SKY_AND_CLOUDS_CONFIG.exposure), 0.1, 8.0),
    sunSizeRange: Array.isArray(options.sunSizeRange) ? [...options.sunSizeRange] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.sunSizeRange],
    moonSizeRange: Array.isArray(options.moonSizeRange) ? [...options.moonSizeRange] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.moonSizeRange],
    cloudEnabled: options.cloudEnabled !== false,
    domeProjection: Array.isArray(options.domeProjection)
      ? [clamp(sanitizeFinite(options.domeProjection[0], 0.032), 0.004, 0.5), clamp(sanitizeFinite(options.domeProjection[1], 0.06), 0.005, 0.5)]
      : [...DEFAULT_CLOUD_DOME_PROJECTION],
    cloudScale: clamp(sanitizeFinite(options.cloudScale, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudScale), 0.05, 4.0),
    cloudSpeed: clamp(sanitizeFinite(options.cloudSpeed, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudSpeed), 0, 2.0),
    cloudDistribution: Array.isArray(options.cloudDistribution) ? [...options.cloudDistribution] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudDistribution],
    cloudIntensity: clamp(sanitizeFinite(options.cloudIntensity, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudIntensity), 0, 2.5),
    cloudDisappearHeight: clamp(sanitizeFinite(options.cloudDisappearHeight, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudDisappearHeight), -0.2, 0.5),
    cloudMaxColor: Array.isArray(options.cloudMaxColor) ? [...options.cloudMaxColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudMaxColor],
    cloudMinColor: Array.isArray(options.cloudMinColor) ? [...options.cloudMinColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudMinColor],
    silverLiningStrength: clamp(sanitizeFinite(options.silverLiningStrength, DEFAULT_SKY_AND_CLOUDS_CONFIG.silverLiningStrength), 0, 1.5),
  };

  let cloudNoiseVolume = buildProceduralCloudNoise3D(cfg.cloudNoiseResolution);
  let disposed = false;
  let elapsedSec = 0;

  // 预分配零 GC 复用向量
  const sunDir = [0.45, 0.72, 0.52];
  normalize3(sunDir[0], sunDir[1], sunDir[2], sunDir);
  const sunColor = [1.0, 0.96, 0.88];
  const windDir = [1.0, 0.0, 0.2];
  let windStrength = 1.0;
  const cloudScroll = [0, 0, 0];
  const originOffset = { x: 0, y: 0, z: 0 };
  const horizonColor = [0.48, 0.58, 0.70];
  const scratchRay = [0, 1, 0];
  const scratchDome = [0, 0, 0];
  const scratchNoise = [0, 0, 0, 0];
  const scratchSkyCol = [0, 0, 0];
  const scratchGroundCol = [0, 0, 0];
  const scratchSunCol = [0, 0, 0];

  function computeVertexScatterInto(rayDir, outSky, outGround, outSun) {
    const kInvW = [0, 0, 0];
    for (let c = 0; c < 3; c += 1) {
      const tintG = Math.pow(Math.max(1e-4, cfg.skyTint[c]), 1 / 2.2);
      const wl = lerpScalar(K_DEFAULT_WAVELENGTH[c] - K_VAR_WAVELENGTH[c], K_DEFAULT_WAVELENGTH[c] + K_VAR_WAVELENGTH[c], 1 - tintG);
      kInvW[c] = 1.0 / Math.pow(wl, 4);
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
        const spx = rayDir[0] * 0.02;
        const spy = camY + rayDir[1] * 0.02;
        const spz = rayDir[2] * 0.02;
        const lightCos = sunDir[0] * spx + sunDir[1] * spy + sunDir[2] * spz;
        const scatter = clamp(evaluateAtmosphereScale(startCos) + evaluateAtmosphereScale(lightCos), 0, K_MAX_SCATTER);
        const f0 = Math.exp(-scatter * (kInvW[0] * kKr4PI + K_KM_4PI)) * scaledLen;
        const f1 = Math.exp(-scatter * (kInvW[1] * kKr4PI + K_KM_4PI)) * scaledLen;
        const f2 = Math.exp(-scatter * (kInvW[2] * kKr4PI + K_KM_4PI)) * scaledLen;
        cIn0 = f0 * kInvW[0] * kKrESun; cIn1 = f1 * kInvW[1] * kKrESun; cIn2 = f2 * kInvW[2] * kKrESun;
        cOut0 = f0 * K_KM_ESUN; cOut1 = f1 * K_KM_ESUN; cOut2 = f2 * K_KM_ESUN;
      } else {
        const startDepth = Math.exp(K_SCALE_OVER_DEPTH * -K_CAMERA_HEIGHT);
        const startOffset = startDepth * evaluateAtmosphereScale((rayDir[1] * camY) / camY);
        let spx = rayDir[0] * sampleLen * 0.5;
        let spy = camY + rayDir[1] * sampleLen * 0.5;
        let spz = rayDir[2] * sampleLen * 0.5;
        let f0 = 0, f1 = 0, f2 = 0;
        for (let i = 0; i < 2; i += 1) {
          const h = Math.hypot(spx, spy, spz);
          const d = Math.exp(K_SCALE_OVER_DEPTH * (K_INNER_RADIUS - h));
          const lAng = (sunDir[0] * spx + sunDir[1] * spy + sunDir[2] * spz) / h;
          const cAng = (rayDir[0] * spx + rayDir[1] * spy + rayDir[2] * spz) / h;
          const scatter = clamp(startOffset + d * (evaluateAtmosphereScale(lAng) - evaluateAtmosphereScale(cAng)), 0, K_MAX_SCATTER);
          const w = d * scaledLen;
          f0 += Math.exp(-scatter * (kInvW[0] * kKr4PI + K_KM_4PI)) * w;
          f1 += Math.exp(-scatter * (kInvW[1] * kKr4PI + K_KM_4PI)) * w;
          f2 += Math.exp(-scatter * (kInvW[2] * kKr4PI + K_KM_4PI)) * w;
          spx += rayDir[0] * sampleLen;
          spy += rayDir[1] * sampleLen;
          spz += rayDir[2] * sampleLen;
        }
        cIn0 = f0 * kInvW[0] * kKrESun; cIn1 = f1 * kInvW[1] * kKrESun; cIn2 = f2 * kInvW[2] * kKrESun;
        cOut0 = f0 * K_KM_ESUN; cOut1 = f1 * K_KM_ESUN; cOut2 = f2 * K_KM_ESUN;
      }
    } else {
      const far = -K_CAMERA_HEIGHT / Math.min(-0.001, rayDir[1]);
      const px = rayDir[0] * far;
      const py = camY + rayDir[1] * far;
      const pz = rayDir[2] * far;
      const d0 = Math.exp(-K_CAMERA_HEIGHT / K_SCALE_DEPTH);
      const cScale = evaluateAtmosphereScale(-(rayDir[0] * px + rayDir[1] * py + rayDir[2] * pz));
      const lScale = evaluateAtmosphereScale(sunDir[0] * px + sunDir[1] * py + sunDir[2] * pz);
      const scatter = clamp(d0 * (lScale + cScale) - d0 * cScale, 0, K_MAX_SCATTER);
      const w = d0 * ((far / K_SAMPLES) * K_SCALE);
      const a0 = Math.exp(-scatter * (kInvW[0] * kKr4PI + K_KM_4PI));
      const a1 = Math.exp(-scatter * (kInvW[1] * kKr4PI + K_KM_4PI));
      const a2 = Math.exp(-scatter * (kInvW[2] * kKr4PI + K_KM_4PI));
      cIn0 = a0 * w * (kInvW[0] * kKrESun + K_KM_ESUN);
      cIn1 = a1 * w * (kInvW[1] * kKrESun + K_KM_ESUN);
      cIn2 = a2 * w * (kInvW[2] * kKrESun + K_KM_ESUN);
      cOut0 = clamp01(a0); cOut1 = clamp01(a1); cOut2 = clamp01(a2);
    }

    const eyeCos = -(sunDir[0] * rayDir[0] + sunDir[1] * rayDir[1] + sunDir[2] * rayDir[2]);
    const rayleighP = 0.75 + 0.75 * eyeCos * eyeCos;
    outGround[0] = cfg.exposure * (cIn0 + cfg.groundColor[0] * cOut0);
    outGround[1] = cfg.exposure * (cIn1 + cfg.groundColor[1] * cOut1);
    outGround[2] = cfg.exposure * (cIn2 + cfg.groundColor[2] * cOut2);
    outSky[0] = cfg.exposure * cIn0 * rayleighP;
    outSky[1] = cfg.exposure * cIn1 * rayleighP;
    outSky[2] = cfg.exposure * cIn2 * rayleighP;

    const lightInt = clamp(Math.hypot(sunColor[0], sunColor[1], sunColor[2]), 0.25, 1.0);
    outSun[0] = K_HD_SUNDISK_INTENSITY * clamp01(cOut0) * (sunColor[0] / lightInt);
    outSun[1] = K_HD_SUNDISK_INTENSITY * clamp01(cOut1) * (sunColor[1] / lightInt);
    outSun[2] = K_HD_SUNDISK_INTENSITY * clamp01(cOut2) * (sunColor[2] / lightInt);
  }

  /**
   * CPU 同源参考求值（零 GC）：返回指定视线方向的天空颜色、日/月光盘与 1-Tap 远景云混合结果。
   */
  function evaluateSkyAndCloudAtDirection(dirX, dirY, dirZ, { includeClouds = cfg.cloudEnabled } = {}) {
    normalize3(dirX, dirY, dirZ, scratchRay);
    computeVertexScatterInto(scratchRay, scratchSkyCol, scratchGroundCol, scratchSunCol);
    const t = clamp01(scratchRay[1] / SKY_GROUND_THRESHOLD);
    let r = lerpScalar(scratchGroundCol[0], scratchSkyCol[0], t);
    let g = lerpScalar(scratchGroundCol[1], scratchSkyCol[1], t);
    let b = lerpScalar(scratchGroundCol[2], scratchSkyCol[2], t);

    let sunDisk = 0;
    let moonDisk = 0;
    let cloudAlpha = 0;
    let cloudTextureTaps = 0;

    if (scratchRay[1] > 0) {
      sunDisk = evaluateCelestialDiskAtten(sunDir, scratchRay, cfg.sunSizeRange[0], cfg.sunSizeRange[1]);
      const negSun = [-sunDir[0], -sunDir[1], -sunDir[2]];
      moonDisk = evaluateCelestialDiskAtten(negSun, scratchRay, cfg.moonSizeRange[0], cfg.moonSizeRange[1]);
      r += scratchSunCol[0] * sunDisk + 0.68 * moonDisk * 0.85;
      g += scratchSunCol[1] * sunDisk + 0.78 * moonDisk * 0.85;
      b += scratchSunCol[2] * sunDisk + 0.96 * moonDisk * 0.85;

      if (includeClouds && !disposed) {
        projectCloudDomePosition(scratchRay, cfg.domeProjection, scratchDome);
        sampleProceduralCloudNoise3D(
          cloudNoiseVolume,
          scratchDome[0] * cfg.cloudScale + cloudScroll[0],
          scratchDome[1] * cfg.cloudScale + cloudScroll[1],
          scratchDome[2] * cfg.cloudScale + cloudScroll[2],
          scratchNoise
        );
        cloudTextureTaps = 1;
        const upAtten = Math.max(0.08, clamp01(sunDir[1]));
        const shapeAtten = clamp((1 - scratchNoise[1]) * 0.45 + (1 - scratchNoise[2]) * 0.85, 0.15, 1.0);
        const rawCloud = smoothstep(cfg.cloudDistribution[0], cfg.cloudDistribution[1], 1 - scratchNoise[0]) * cfg.cloudIntensity;
        const horizonFade = smoothstep(0, 0.22, scratchRay[1] - cfg.cloudDisappearHeight);
        cloudAlpha = clamp(rawCloud * horizonFade * shapeAtten, 0, 0.92);

        const dotL = clamp01(sunDir[0] * scratchRay[0] + sunDir[1] * scratchRay[1] + sunDir[2] * scratchRay[2]);
        const silver = Math.pow(dotL, 8) * cfg.silverLiningStrength * upAtten;
        const litT = clamp01(shapeAtten * upAtten + 0.2);
        const cr = lerpScalar(cfg.cloudMinColor[0], cfg.cloudMaxColor[0], litT) + scratchSunCol[0] * silver * 0.12;
        const cg = lerpScalar(cfg.cloudMinColor[1], cfg.cloudMaxColor[1], litT) + scratchSunCol[1] * silver * 0.12;
        const cb = lerpScalar(cfg.cloudMinColor[2], cfg.cloudMaxColor[2], litT) + scratchSunCol[2] * silver * 0.12;

        r = lerpScalar(r, cr, cloudAlpha);
        g = lerpScalar(g, cg, cloudAlpha);
        b = lerpScalar(b, cb, cloudAlpha);
      }
    }

    return {
      color: [Number(r.toFixed(5)), Number(g.toFixed(5)), Number(b.toFixed(5))],
      sunDisk: Number(sunDisk.toFixed(5)),
      moonDisk: Number(moonDisk.toFixed(5)),
      cloudAlpha: Number(cloudAlpha.toFixed(5)),
      cloudTextureTaps,
    };
  }

  function recomputeHorizonColor() {
    // 沿水平地平线 4 方向均采计算稳定天际线色（供 SphereFogSystem 同步）
    const samples = [
      evaluateSkyAndCloudAtDirection(1, 0.04, 0, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(-1, 0.04, 0, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(0, 0.04, 1, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(0, 0.04, -1, { includeClouds: false }).color,
    ];
    for (let c = 0; c < 3; c += 1) {
      horizonColor[c] = clamp(
        (samples[0][c] + samples[1][c] + samples[2][c] + samples[3][c]) * 0.25,
        0.02,
        1.5
      );
    }
    return horizonColor;
  }

  function setSunState({ direction = null, color = null, exposure = null } = {}) {
    if (Array.isArray(direction) && direction.length >= 3) {
      normalize3(direction[0], direction[1], direction[2], sunDir);
    } else if (direction && typeof direction === 'object') {
      normalize3(direction.x, direction.y, direction.z, sunDir);
    }
    if (Array.isArray(color) && color.length >= 3) {
      sunColor[0] = clamp(sanitizeFinite(color[0], 1), 0, 4);
      sunColor[1] = clamp(sanitizeFinite(color[1], 1), 0, 4);
      sunColor[2] = clamp(sanitizeFinite(color[2], 1), 0, 4);
    }
    if (exposure !== null && exposure !== undefined) {
      cfg.exposure = clamp(sanitizeFinite(exposure, cfg.exposure), 0.1, 8.0);
    }
    recomputeHorizonColor();
  }

  function setScatterTier(tier) {
    cfg.scatterTier = tier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      ? SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      : SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE;
    recomputeHorizonColor();
    return cfg.scatterTier;
  }

  function applySkyAndCloudsPreset(skyPreset = {}) {
    if (!skyPreset || typeof skyPreset !== 'object') return;
    if (skyPreset.atmosphereThickness !== undefined) {
      cfg.atmosphereThickness = clamp(sanitizeFinite(skyPreset.atmosphereThickness, cfg.atmosphereThickness), 0.05, 5.0);
    }
    if (skyPreset.exposure !== undefined) {
      cfg.exposure = clamp(sanitizeFinite(skyPreset.exposure, cfg.exposure), 0.1, 8.0);
    }
    if (Array.isArray(skyPreset.skyTint) && skyPreset.skyTint.length >= 3) {
      cfg.skyTint = [...skyPreset.skyTint];
    }
    if (Array.isArray(skyPreset.groundColor) && skyPreset.groundColor.length >= 3) {
      cfg.groundColor = [...skyPreset.groundColor];
    }
    if (Array.isArray(skyPreset.domeProjection) && skyPreset.domeProjection.length >= 2) {
      cfg.domeProjection = [
        clamp(sanitizeFinite(skyPreset.domeProjection[0], 0.032), 0.004, 0.5),
        clamp(sanitizeFinite(skyPreset.domeProjection[1], 0.06), 0.005, 0.5),
      ];
    }
    if (Array.isArray(skyPreset.cloudDistribution) && skyPreset.cloudDistribution.length >= 2) {
      cfg.cloudDistribution = [...skyPreset.cloudDistribution];
    }
    if (skyPreset.cloudIntensity !== undefined) {
      cfg.cloudIntensity = clamp(sanitizeFinite(skyPreset.cloudIntensity, cfg.cloudIntensity), 0, 2.5);
    }
    recomputeHorizonColor();
  }

  /**
   * 联动 DayTimeSystem：读取实时太阳方向/光色/曝光，并向后兼容 *.daytime.json 可选 skyAndClouds 块。
   */
  function syncFromDayTime(dayTimeFrameOrSystem) {
    const frame = typeof dayTimeFrameOrSystem?.getFrameState === 'function'
      ? dayTimeFrameOrSystem.getFrameState()
      : dayTimeFrameOrSystem;
    if (!frame || typeof frame !== 'object') return horizonColor;

    // 兼容夜盘（当处于 night 锚点时，将太阳压至地平线下方以触发对向月亮盘）
    const isNight = frame.anchorId === 'night' || (Number.isFinite(frame.hour) && (frame.hour < 4.8 || frame.hour >= 20.0));
    const rawDir = frame.sunDirection || [0.45, 0.72, 0.52];
    const dir = isNight
      ? [rawDir[0], -Math.abs(rawDir[1] || 0.35), rawDir[2]]
      : [rawDir[0], rawDir[1], rawDir[2]];
    setSunState({
      direction: dir,
      color: frame.sunColor || sunColor,
      exposure: frame.skyExposure ?? (isNight ? 0.52 : clamp(0.75 + (frame.sunIntensity ?? 1.0) * 0.42, 0.45, 2.2)),
    });
    if (frame.skyAndClouds) {
      applySkyAndCloudsPreset(frame.skyAndClouds);
    }
    return horizonColor;
  }

  /**
   * 联动 WeatherSystem：消费全局风驱动云漂移，并按雨/雪/风/雷自动调节云量阈值与云底暗色。
   */
  function syncFromWeather(weatherFrameOrSystem) {
    const frame = typeof weatherFrameOrSystem?.getFrameState === 'function'
      ? weatherFrameOrSystem.getFrameState()
      : weatherFrameOrSystem;
    if (!frame || typeof frame !== 'object') return cfg;

    if (Array.isArray(frame.windDir) && frame.windDir.length >= 3) {
      normalize3(frame.windDir[0], 0, frame.windDir[2], windDir);
    } else if (frame.wind && Array.isArray(frame.wind.dir)) {
      normalize3(frame.wind.dir[0], 0, frame.wind.dir[2], windDir);
    }
    windStrength = Math.max(0, sanitizeFinite(frame.windStrength ?? frame.wind?.strength, 1.0));

    const stateName = String(frame.currentState || frame.activeState || 'clear').toLowerCase();
    const mod = WEATHER_CLOUD_MODIFIERS[stateName] || WEATHER_CLOUD_MODIFIERS.clear;
    cfg.cloudDistribution[0] = mod.distMin;
    cfg.cloudDistribution[1] = mod.distMax;
    cfg.cloudIntensity = mod.intensity;
    cfg.cloudMinColor = [...mod.minColor];
    cfg.cloudMaxColor = [...mod.maxColor];
    return cfg;
  }

  /**
   * 将实时地平线色回灌给 SphereFogSystem 室外槽位，消除天际线与大气雾色差断层。
   */
  function syncHorizonToSphereFog(sphereFogSystem, zoneId = 0) {
    recomputeHorizonColor();
    if (!sphereFogSystem) return [...horizonColor];
    const nextFar = [...horizonColor];
    const nextNear = [
      clamp(horizonColor[0] * 1.06, 0, 1.4),
      clamp(horizonColor[1] * 1.04, 0, 1.4),
      clamp(horizonColor[2] * 1.02, 0, 1.4),
    ];
    if (typeof sphereFogSystem.getZone === 'function' && typeof sphereFogSystem.registerZone === 'function') {
      const existing = sphereFogSystem.getZone(zoneId);
      if (existing) {
        sphereFogSystem.registerZone(zoneId, {
          ...existing,
          farColor: nextFar,
          nearColor: nextNear,
        });
      }
    } else if (typeof sphereFogSystem.updateZone === 'function') {
      sphereFogSystem.updateZone(zoneId, { farColor: nextFar, nearColor: nextNear });
    } else if (Array.isArray(sphereFogSystem.zones) && sphereFogSystem.zones[zoneId]) {
      sphereFogSystem.zones[zoneId].farColor = nextFar;
      sphereFogSystem.zones[zoneId].nearColor = nextNear;
    }
    return nextFar;
  }

  function step(dtSec) {
    const dt = clamp(sanitizeFinite(dtSec, 0), 0, 0.25);
    elapsedSec += dt;
    const speed = cfg.cloudSpeed * (0.45 + 0.55 * windStrength);
    cloudScroll[0] = (cloudScroll[0] + windDir[0] * speed * dt) % 1024;
    cloudScroll[2] = (cloudScroll[2] + windDir[2] * speed * dt) % 1024;
    return getDiagnostics();
  }

  /**
   * 大世界 ±100m 三连原点漂移：天空盒为纯方向场，云纹理滚动相位严格保持 0.000000m 误差。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originOffset.x += sanitizeFinite(dx, 0);
    originOffset.y += sanitizeFinite(dy, 0);
    originOffset.z += sanitizeFinite(dz, 0);
  }

  function getUniformSnapshot() {
    return {
      sunDir: [...sunDir],
      sunColor: [...sunColor],
      skyTint: [...cfg.skyTint],
      groundColor: [...cfg.groundColor],
      atmosphereThickness: cfg.atmosphereThickness,
      exposure: cfg.exposure,
      mobileSingleStep: cfg.scatterTier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP ? 1 : 0,
      sunSizeRange: [...cfg.sunSizeRange],
      moonSizeRange: [...cfg.moonSizeRange],
      domeProjection: [...cfg.domeProjection],
      cloudScale: cfg.cloudScale,
      cloudIntensity: cfg.cloudIntensity,
      cloudDistribution: [...cfg.cloudDistribution],
      cloudDisappearHeight: cfg.cloudDisappearHeight,
      silverLiningStrength: cfg.silverLiningStrength,
      cloudScroll: [...cloudScroll],
      cloudEnabled: cfg.cloudEnabled ? 1 : 0,
      cloudMaxColor: [...cfg.cloudMaxColor],
      cloudMinColor: [...cfg.cloudMinColor],
      horizonColor: [...horizonColor],
    };
  }

  function getDiagnostics() {
    return {
      scatterTier: cfg.scatterTier,
      cloudNoiseResolution: cfg.cloudNoiseResolution,
      cloudNoiseBytes: disposed ? 0 : cloudNoiseVolume.byteLength,
      cloudTextureTapsPerPixel: cfg.cloudEnabled ? 1 : 0,
      domeProjection: [...cfg.domeProjection],
      horizonColor: horizonColor.map((c) => Number(c.toFixed(4))),
      sunDir: sunDir.map((c) => Number(c.toFixed(4))),
      cloudScroll: cloudScroll.map((c) => Number(c.toFixed(5))),
      elapsedSec: Number(elapsedSec.toFixed(4)),
      originOffset: { ...originOffset },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cloudNoiseVolume = null;
  }

  recomputeHorizonColor();

  return {
    config: cfg,
    getCloudNoiseVolume: () => cloudNoiseVolume,
    getHorizonColor: () => [...horizonColor],
    setSunState,
    setScatterTier,
    applySkyAndCloudsPreset,
    syncFromDayTime,
    syncFromWeather,
    syncHorizonToSphereFog,
    evaluateSkyAndCloudAtDirection,
    step,
    applyOriginShift,
    getUniformSnapshot,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Vertex: GLSL300_PROCEDURAL_SKY_VERT,
      glsl300Fragment: GLSL300_PROCEDURAL_SKY_FRAG,
      wgsl: WGSL_PROCEDURAL_SKY_SHADER,
    },
  };
}
