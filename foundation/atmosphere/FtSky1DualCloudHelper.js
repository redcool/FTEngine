// FtSky1DualCloudHelper.js — Sky1 正交/透视通用天穹射线重建 + 双层球壳积云/卷云自阴影内核（L0 foundation/atmosphere · <=280L）。
// 零 Three.js / 零 DOM / 零外部贴图 / 零 StorageBuffer，CPU 与 WGSL 1:1 同源：
//   1. 彻底根治正交投影下用 (worldPos - camPos) 采样天空盒随相机平移剧烈闪烁与纯色块问题；
//   2. 球壳曲率透视投影 + 4阶积云/3阶错角云丝/高空卷云 + 太阳单步自阴影与前向银边散射，视觉品质对齐 FtSky1CloudDome。

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const fract = (x) => x - Math.floor(x);
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function safeNorm3(x, y, z, fb = [0, 0, -1]) {
  const l = Math.hypot(x, y, z);
  return l > 1e-6 ? [x / l, y / l, z / l] : fb;
}

function unprojectNdcCpu(invVp16, nx, ny, nz) {
  const x = invVp16[0] * nx + invVp16[4] * ny + invVp16[8] * nz + invVp16[12];
  const y = invVp16[1] * nx + invVp16[5] * ny + invVp16[9] * nz + invVp16[13];
  const z = invVp16[2] * nx + invVp16[6] * ny + invVp16[10] * nz + invVp16[14];
  const w = invVp16[3] * nx + invVp16[7] * ny + invVp16[11] * nz + invVp16[15];
  const invW = 1.0 / (Math.abs(w) > 1e-6 ? Math.abs(w) : 1e-6);
  const s = w < 0 ? -1.0 : 1.0;
  return [x * invW * s, y * invW * s, z * invW * s];
}

/**
 * 透视与正交 100% 通用天穹射线重建（CPU 同源参考，与 WGSL ftComputeAtmosphereSkyRay 逐项一致）：
 * - 透视模式：经 pNear(ndcZ=-1) -> pFar(ndcZ=+0.998) 反投影差值重建射线，与相机大坐标解耦；
 * - 正交模式：由 invViewProj 旋转基底 (camRight/camUp/camFwd) 与温和 NDC 展宽合成天穹方向，相机平移/缩放严格 0 跳变、0 闪烁！
 */
export function computeAtmosphereSkyRayCpu(uv2, invVp16, {
  width = 1280, height = 720, platformUvTop = 1, orthoSpreadY = 0.42,
} = {}) {
  const u = Number(uv2?.[0]) || 0.5;
  const v = Number(uv2?.[1]) || 0.5;
  const ndcX = u * 2.0 - 1.0;
  const ndcY = platformUvTop > 0.5 ? (1.0 - v * 2.0) : (v * 2.0 - 1.0);
  const pNear = unprojectNdcCpu(invVp16, ndcX, ndcY, -1.0);
  const pFar = unprojectNdcCpu(invVp16, ndcX, ndcY, 0.998);
  const rawRay = safeNorm3(pFar[0] - pNear[0], pFar[1] - pNear[1], pFar[2] - pNear[2]);

  // 正交矩阵逆投影第 4 行为 [0, 0, 0, 1]（前三列 w 分量绝对值和趋近 0），据此零胶水自动识别正交投影
  const orthoRowSum = Math.abs(invVp16[3]) + Math.abs(invVp16[7]) + Math.abs(invVp16[11]);
  const isOrthographic = orthoRowSum < 1e-4 && Math.abs(invVp16[15]) > 0.5;
  const camRight = safeNorm3(invVp16[0], invVp16[1], invVp16[2], [1, 0, 0]);
  const camUp = safeNorm3(invVp16[4], invVp16[5], invVp16[6], [0, 1, 0]);
  const camFwd = safeNorm3(invVp16[8], invVp16[9], invVp16[10], [0, 0, -1]);
  const aspect = clamp(Math.max(1, width) / Math.max(1, height), 0.5, 2.5);
  const sx = ndcX * orthoSpreadY * aspect;
  const sy = ndcY * orthoSpreadY;
  const orthoSkyDir = safeNorm3(
    camFwd[0] + sx * camRight[0] + sy * camUp[0],
    camFwd[1] + sx * camRight[1] + sy * camUp[1],
    camFwd[2] + sx * camRight[2] + sy * camUp[2],
    camFwd,
  );
  return {
    isOrthographic, rawRay, viewDir: isOrthographic ? orthoSkyDir : rawRay,
    pNear, pFar, camRight, camUp, camFwd,
  };
}

/** 生成 WGSL 透视+正交通用天穹射线重建函数（依赖 CoreShader + SpaceDepthShader）。 */
export function buildAtmosphereSkyRayWgsl() {
  return /* wgsl */ `
struct FtAtmoSkyRay {
  viewDir : vec3<f32>,
  rawRay  : vec3<f32>,
  pNear   : vec3<f32>,
  camFwd  : vec3<f32>,
  isOrtho : f32,
};

fn ftComputeAtmosphereSkyRay(uv : vec2<f32>, dims : vec2<f32>, invVp : mat4x4<f32>) -> FtAtmoSkyRay {
  let ndcXY = ScreenUvToNdc(uv);
  let nearRaw = select(0.0, 1.0, PLATFORM_REVERSED_Z > 0.5);
  let farRaw = select(0.999, 0.001, PLATFORM_REVERSED_Z > 0.5);
  let pNear = ComputeWorldSpacePosition(uv, nearRaw, invVp);
  let pFar = ComputeWorldSpacePosition(uv, farRaw, invVp);
  let rawRay = SafeNormalize(pFar - pNear);

  let orthoRowSum = abs(invVp[0].w) + abs(invVp[1].w) + abs(invVp[2].w);
  let isOrthoBool = (orthoRowSum < 1e-4) && (abs(invVp[3].w) > 0.5);
  let camRight = SafeNormalize(invVp[0].xyz);
  let camUp = SafeNormalize(invVp[1].xyz);
  let camFwd = SafeNormalize(invVp[2].xyz);
  let aspect = clamp(dims.x / max(dims.y, 1.0), 0.5, 2.5);
  let orthoSkyDir = SafeNormalize(camFwd + ndcXY.x * camRight * (0.42 * aspect) + ndcXY.y * camUp * 0.42);

  var r : FtAtmoSkyRay;
  r.viewDir = select(rawRay, orthoSkyDir, isOrthoBool);
  r.rawRay = rawRay;
  r.pNear = pNear;
  r.camFwd = camFwd;
  r.isOrtho = select(0.0, 1.0, isOrthoBool);
  return r;
}
`;
}

function hash21Cloud(px, py) {
  const qx = fract(px * 0.1031);
  const qy = fract(py * 0.1030);
  const d = qx * (qy + 33.33) + qy * (qx + 33.33);
  return fract((qx + qy) * d);
}

function valNoise2Cloud(px, py) {
  const ix = Math.floor(px), iy = Math.floor(py);
  const fx = px - ix, fy = py - iy;
  const ux = fx * fx * (3.0 - 2.0 * fx), uy = fy * fy * (3.0 - 2.0 * fy);
  const a = hash21Cloud(ix, iy), b = hash21Cloud(ix + 1, iy);
  const c = hash21Cloud(ix, iy + 1), d = hash21Cloud(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2Cloud(px, py, octaves) {
  let acc = 0, amp = 0.5, x = px, y = py;
  for (let i = 0; i < octaves; i += 1) {
    acc += valNoise2Cloud(x, y) * amp;
    const nx = x * 1.62 - y * 1.22 + 13.7;
    const ny = x * 1.22 + y * 1.62 + 7.3;
    x = nx; y = ny; amp *= 0.5;
  }
  return acc;
}

function evalCumulusFieldCpu(ux, uy, dx, dy, coverage) {
  const rotX = ux * 0.883 - uy * 0.469, rotY = ux * 0.469 + uy * 0.883;
  const billow = fbm2Cloud((ux + dx) * 2.35 + 1.4, (uy + dy) * 2.35 + 2.1, 4);
  const wisps = fbm2Cloud((rotX * 2.15 + dx * 1.38) * 2.5 + 3.1, (rotY * 2.15 - dy * 0.92) * 2.5 + 7.4, 3);
  const erode = valNoise2Cloud(ux * 9.2 - dx * 1.8, uy * 9.2 - dy * 1.8);
  return billow * 0.74 + wisps * 0.34 - (1.0 - coverage) * 0.74 - (1.0 - erode) * 0.08;
}

/** CPU 同源高颜值双层球壳云求值（积云 Cumulus + 高空卷云 Cirrus + 单步太阳自阴影与银边前向散射）。 */
export function evaluateSky1DualLayerCloudsCpu(ray3, lightDir3, lightCol3, cfg, timeSec = 0) {
  if (ray3[1] <= 0.0) return { cloudRgb: [0, 0, 0], alpha: 0, cumulusMask: 0, cirrusMask: 0, shellDist: 0 };
  const up = clamp(ray3[1], 0, 1);
  const h = 0.082;
  const shellDist = (Math.sqrt(up * up + h * (2.0 + h)) - up) / h;
  const tiling = Math.max(0.05, Number(cfg.cloudScale) || 0.22) * 0.78;
  const ux = ray3[0] * shellDist * tiling, uy = ray3[2] * shellDist * tiling;
  const t = (Number(timeSec) || 0) * (Number(cfg.cloudSpeed) || 0.018);
  const dx = 0.82 * t * 0.9, dy = 0.57 * t * 0.9;
  const distRange = cfg.cloudDistribution || [0.28, 0.66];
  const coverage = clamp(1.0 - (distRange[0] + distRange[1]) * 0.45, 0.28, 0.88);

  const dCenter = evalCumulusFieldCpu(ux, uy, dx, dy, coverage);
  const cumulusMask = smoothstep(-0.02, 0.50, dCenter);
  const cUx = ux * 0.46 + uy * 0.22 + dx * 0.45, cUy = uy * 0.82 - ux * 0.16 + dy * 0.45;
  const cirrusN = fbm2Cloud(cUx * 3.1 + 11.2, cUy * 3.1 + 5.7, 3) * 0.68 + valNoise2Cloud(cUx * 7.8 - dx * 0.35, cUy * 7.8 - dy * 0.35) * 0.32;
  const cirrusMask = smoothstep(0.42, 0.80, cirrusN) * 0.38;

  const sunStepScale = 0.042 / Math.max(0.35, lightDir3[1] + 0.35);
  const dSun = evalCumulusFieldCpu(ux + lightDir3[0] * sunStepScale, uy + lightDir3[2] * sunStepScale, dx, dy, coverage);
  const selfOcc = clamp((dSun - dCenter * 0.35) * 2.05 + smoothstep(0.05, 0.56, dCenter) * 0.52, 0, 1);
  const cosSun = clamp(ray3[0] * lightDir3[0] + ray3[1] * lightDir3[1] + ray3[2] * lightDir3[2], 0, 1);
  const silverRim = Math.pow(cosSun, 8.0) * (1.0 - cumulusMask * 0.52) * 0.34;
  const litWeight = clamp(1.0 - selfOcc * 0.78 + silverRim, 0.16, 1.12);

  const dayVis = smoothstep(-0.08, 0.24, lightDir3[1]);
  const warmMix = smoothstep(0.02, 0.32, lightDir3[1]);
  const expGain = Math.min(Number(cfg.exposure) || 1.15, 1.65);
  const warmSun = [1.0, 0.58 + 0.40 * warmMix, 0.34 + 0.61 * warmMix];
  const shadowBase = [0.04 + 0.10 * dayVis, 0.06 + 0.15 * dayVis, 0.12 + 0.24 * dayVis];
  const cloudRgb = [0, 1, 2].map((i) => {
    const litC = warmSun[i] * (0.40 + 0.60 * clamp(lightCol3[i], 0.25, 1.35)) * (0.18 + 0.94 * dayVis) * expGain;
    const shdC = shadowBase[i] * (0.45 + 0.55 * expGain);
    return shdC + (litC - shdC) * clamp(litWeight, 0, 1) + warmSun[i] * (silverRim * 0.42 * dayVis);
  });

  const cInt = Math.max(0, Number(cfg.cloudIntensity) || 1.05);
  const disH = Math.max(0, Number(cfg.cloudDisappearHeight) || 0.04);
  const horFade = smoothstep(0.0, 0.15, up - disH * 0.45) * Math.exp(-shellDist * 0.030);
  const alpha = clamp((cumulusMask * Math.min(cInt, 1.45) * 0.86 + cirrusMask * (1.0 - cumulusMask * 0.65) * Math.min(cInt, 1.25)) * horFade, 0, 0.90);
  return { cloudRgb, alpha, cumulusMask, cirrusMask, shellDist };
}

/** 生成 WGSL 版双层球壳积云/卷云与太阳自阴影银边着色函数（与 CPU 1:1 同源，0 外部纹理）。 */
export function buildSky1DualLayerCloudsWgsl() {
  return /* wgsl */ `
struct FtSky1CloudSample {
  rgb   : vec3<f32>,
  alpha : f32,
};

fn sky1Hash21(p : vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(0.1031, 0.1030));
  let d = dot(q, q.yx + vec2<f32>(33.33));
  return fract((q.x + q.y) * d);
}
fn sky1ValNoise2(p : vec2<f32>) -> f32 {
  let i = floor(p); let f = p - i; let u = f * f * (3.0 - 2.0 * f);
  let a = sky1Hash21(i); let b = sky1Hash21(i + vec2<f32>(1.0, 0.0));
  let c = sky1Hash21(i + vec2<f32>(0.0, 1.0)); let d = sky1Hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn sky1Fbm4(p0 : vec2<f32>) -> f32 {
  var p = p0; var acc = 0.0; var amp = 0.5;
  for (var i : i32 = 0; i < 4; i = i + 1) {
    acc += sky1ValNoise2(p) * amp;
    p = vec2<f32>(p.x * 1.62 - p.y * 1.22 + 13.7, p.x * 1.22 + p.y * 1.62 + 7.3);
    amp *= 0.5;
  }
  return acc;
}
fn sky1Fbm3(p0 : vec2<f32>) -> f32 {
  var p = p0; var acc = 0.0; var amp = 0.5;
  for (var i : i32 = 0; i < 3; i = i + 1) {
    acc += sky1ValNoise2(p) * amp;
    p = vec2<f32>(p.x * 1.62 - p.y * 1.22 + 13.7, p.x * 1.22 + p.y * 1.62 + 7.3);
    amp *= 0.5;
  }
  return acc;
}
fn sky1EvalCumulusField(uv : vec2<f32>, drift : vec2<f32>, coverage : f32) -> f32 {
  let rotUv = vec2<f32>(uv.x * 0.883 - uv.y * 0.469, uv.x * 0.469 + uv.y * 0.883);
  let billow = sky1Fbm4((uv + drift) * 2.35 + vec2<f32>(1.4, 2.1));
  let wisps = sky1Fbm3((rotUv * 2.15 + drift * vec2<f32>(1.38, -0.92)) * 2.5 + vec2<f32>(3.1, 7.4));
  let erode = sky1ValNoise2(uv * 9.2 - drift * 1.8);
  return billow * 0.74 + wisps * 0.34 - (1.0 - coverage) * 0.74 - (1.0 - erode) * 0.08;
}
fn ftEvalSky1DualClouds(
  ray : vec3<f32>, lightDir : vec3<f32>, lightCol : vec3<f32>,
  scale : f32, speed : f32, distRange : vec2<f32>, cloudInt : f32, disappearH : f32, exposure : f32, timeSec : f32
) -> FtSky1CloudSample {
  var out : FtSky1CloudSample;
  out.rgb = vec3<f32>(0.0); out.alpha = 0.0;
  if (ray.y <= 0.0) { return out; }
  let up = clamp(ray.y, 0.0, 1.0);
  let h = 0.082;
  let shellDist = (sqrt(up * up + h * (2.0 + h)) - up) / h;
  let cloudUv = ray.xz * (shellDist * max(0.05, scale) * 0.78);
  let drift = vec2<f32>(0.82, 0.57) * (timeSec * speed * 0.9);
  let coverage = clamp(1.0 - (distRange.x + distRange.y) * 0.45, 0.28, 0.88);

  let dCenter = sky1EvalCumulusField(cloudUv, drift, coverage);
  let cumulusMask = smoothstep(-0.02, 0.50, dCenter);
  let cUv = vec2<f32>(cloudUv.x * 0.46 + cloudUv.y * 0.22, cloudUv.y * 0.82 - cloudUv.x * 0.16) + drift * 0.45;
  let cirrusN = sky1Fbm3(cUv * 3.1 + vec2<f32>(11.2, 5.7)) * 0.68 + sky1ValNoise2(cUv * 7.8 - drift * 0.35) * 0.32;
  let cirrusMask = smoothstep(0.42, 0.80, cirrusN) * 0.38;

  let sunStep = lightDir.xz * (0.042 / max(0.35, lightDir.y + 0.35));
  let dSun = sky1EvalCumulusField(cloudUv + sunStep, drift, coverage);
  let selfOcc = clamp((dSun - dCenter * 0.35) * 2.05 + smoothstep(0.05, 0.56, dCenter) * 0.52, 0.0, 1.0);
  let silverRim = pow(clamp(dot(ray, lightDir), 0.0, 1.0), 8.0) * (1.0 - cumulusMask * 0.52) * 0.34;
  let litWeight = clamp(1.0 - selfOcc * 0.78 + silverRim, 0.16, 1.12);

  let dayVis = smoothstep(-0.08, 0.24, lightDir.y);
  let warmMix = smoothstep(0.02, 0.32, lightDir.y);
  let expGain = min(exposure, 1.65);
  let warmSun = mix(vec3<f32>(1.0, 0.58, 0.34), vec3<f32>(1.0, 0.98, 0.95), warmMix);
  let litCol = warmSun * (vec3<f32>(0.40) + vec3<f32>(0.60) * clamp(lightCol, vec3<f32>(0.25), vec3<f32>(1.35))) * (0.18 + 0.94 * dayVis) * expGain;
  let shadowCol = mix(vec3<f32>(0.04, 0.06, 0.12), vec3<f32>(0.14, 0.21, 0.36), dayVis) * (0.45 + 0.55 * expGain);
  out.rgb = mix(shadowCol, litCol, clamp(litWeight, 0.0, 1.0)) + warmSun * (silverRim * 0.42 * dayVis);

  let horFade = smoothstep(0.0, 0.15, up - disappearH * 0.45) * exp(-shellDist * 0.030);
  out.alpha = clamp((cumulusMask * min(cloudInt, 1.45) * 0.86 + cirrusMask * (1.0 - cumulusMask * 0.65) * min(cloudInt, 1.25)) * horFade, 0.0, 0.90);
  return out;
}
`;
}
