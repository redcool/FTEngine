// FtSky1CloudDome.js — 对标 Unity Sky1 标杆的深钴蓝瑞利天幕 + 高空球壳透视双层层积/卷云天穹（L0 foundation/atmosphere · <=320L）。
// 核心设计：1) 球壳曲率修正透视投影 uv = dir.xz * shellDist，天顶舒展大云、地平线纵深压缩且无 dir.y→0 奇点；
//           2) 零拷贝复用 SharedAssets/powerTextures (Fractal_Simplex_grayscale + noise4layers) 双层错速风场与丝缕腐蚀；
//           3) 太阳方向短步自阴影生成柔银白受光云缘 + 蓝灰云底阴影 + 地平线柔雾消融，WGSL & GLSL 300 es 同源可编译。

export const FT_SKY1_DEFAULTS = Object.freeze({
  domeRadius: 1650,
  zenithColor: Object.freeze([0.020, 0.044, 0.118]),
  midSkyColor: Object.freeze([0.052, 0.096, 0.192]),
  horizonColor: Object.freeze([0.335, 0.445, 0.545]),
  groundColor: Object.freeze([0.115, 0.110, 0.104]),
  cloudLitColor: Object.freeze([0.62, 0.68, 0.76]),
  cloudShadowColor: Object.freeze([0.085, 0.120, 0.195]),
  cloudAltitude: 0.082,
  cloudTiling: 0.165,
  cloudCoverage: 0.50,
  cloudDensity: 0.84,
  cirrusAmount: 0.30,
  windSpeed: 0.010,
  windDirection: Object.freeze([0.82, 0.57]),
  sunDirection: Object.freeze([0.36, 0.42, -0.833]),
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
function hash21Cpu(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function fbm2Cpu(u, v) {
  let acc = 0, amp = 0.5, fx = u * 4.0, fy = v * 4.0;
  for (let o = 0; o < 4; o += 1) {
    const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = hash21Cpu(ix, iy), b = hash21Cpu(ix + 1, iy), c = hash21Cpu(ix, iy + 1), d = hash21Cpu(ix + 1, iy + 1);
    acc += (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy) * amp;
    fx *= 2.03; fy *= 2.01; amp *= 0.5;
  }
  return acc;
}

/** 计算高空球壳透视云面 UV（天顶 shellDist≈1，近地平线平滑压缩至有限远，杜绝 dir.y→0 纹理爆炸）。 */
export function projectSky1CloudShellUv(dir3, cloudAltitude = FT_SKY1_DEFAULTS.cloudAltitude, cloudTiling = FT_SKY1_DEFAULTS.cloudTiling) {
  const len = Math.hypot(dir3[0], dir3[1], dir3[2]) || 1;
  const dx = dir3[0] / len, dy = dir3[1] / len, dz = dir3[2] / len;
  const elev = Math.max(dy, 0.0), h = Math.max(0.02, Number(cloudAltitude) || 0.095);
  const shellDist = (Math.sqrt(elev * elev + h * (2.0 + h)) - elev) / h;
  const scale = shellDist * (Number(cloudTiling) || 0.21);
  return { u: dx * scale, v: dz * scale, shellDist, elevation: dy };
}

/** CPU 同源 Sky1 天幕求值器（供环境反射颜色对齐与 Node 单测透视压缩/地平线连续性验证）。 */
export function evaluateFtSky1CloudDomeCpu(dir3, opts = {}) {
  const cfg = { ...FT_SKY1_DEFAULTS, ...opts };
  const proj = projectSky1CloudShellUv(dir3, cfg.cloudAltitude, cfg.cloudTiling);
  const dy = proj.elevation;
  if (dy < -0.04) {
    const gMix = smoothstep(-0.04, -0.18, dy);
    return {
      rgbLinear: [0, 1, 2].map((i) => cfg.horizonColor[i] * (1 - gMix) + cfg.groundColor[i] * gMix),
      cloudAlpha: 0, shellDist: proj.shellDist,
    };
  }
  const up = clamp(dy, 0, 1), midMix = smoothstep(0.0, 0.26, up), zenMix = Math.pow(smoothstep(0.14, 0.92, up), 0.72);
  const sky = [0, 1, 2].map((i) => {
    const m = cfg.horizonColor[i] * (1 - midMix) + cfg.midSkyColor[i] * midMix;
    return m * (1 - zenMix) + cfg.zenithColor[i] * zenMix;
  });
  const t = Number(opts.timeSeconds) || 0;
  const wx = cfg.windDirection[0] * cfg.windSpeed * t, wz = cfg.windDirection[1] * cfg.windSpeed * t;
  const baseN = fbm2Cpu(proj.u + wx, proj.v + wz);
  const erodeN = fbm2Cpu(proj.u * 2.35 - wz * 1.4, proj.v * 2.35 + wx * 1.4);
  const rawField = baseN * 0.74 + erodeN * 0.34 - (1.0 - cfg.cloudCoverage) * 0.85;
  const cloudAlpha = clamp(smoothstep(0.06, 0.48, rawField) * cfg.cloudDensity * smoothstep(0.008, 0.155, up), 0, 0.94);
  const sunStepN = fbm2Cpu(proj.u + wx + cfg.sunDirection[0] * 0.045, proj.v + wz + cfg.sunDirection[2] * 0.045);
  const lit = 1 - clamp((sunStepN - baseN * 0.42) * 1.85 + rawField * 0.55, 0, 1) * 0.78;
  const rgbLinear = [0, 1, 2].map((i) => {
    const c = cfg.cloudShadowColor[i] * (1 - lit) + cfg.cloudLitColor[i] * lit;
    return sky[i] * (1 - cloudAlpha) + c * cloudAlpha;
  });
  return { rgbLinear, cloudAlpha, shellDist: proj.shellDist };
}

export const THREE_GLSL3_FT_SKY1_VERT = /* glsl */ `
precision highp float;
precision highp int;
out vec3 vSkyDir;
void main() {
  vSkyDir = position;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}
`;

export const THREE_GLSL3_FT_SKY1_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vSkyDir;
uniform sampler2D uFractalSimplexTex;
uniform sampler2D uNoise4LayersTex;
uniform vec3 uSunDir;
uniform vec3 uZenithColor;
uniform vec3 uMidSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform vec3 uCloudLitColor;
uniform vec3 uCloudShadowColor;
uniform vec4 uCloudParams; // x: altitude, y: tiling, z: coverage, w: density
uniform vec4 uWindAndTime; // xy: windDir*speed, z: time, w: cirrusAmount
out vec4 fragColor;

vec3 ftSky1Aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float ftEvalSky1CloudField(vec2 uv, vec2 drift) {
  vec2 uvMacro = uv + drift;
  vec2 rotUv = vec2(uv.x * 0.883 - uv.y * 0.469, uv.x * 0.469 + uv.y * 0.883);
  vec2 uvMid = rotUv * 2.15 + drift * vec2(1.38, -0.92);
  float sMacro = texture(uFractalSimplexTex, uvMacro).r;
  float sMid = texture(uFractalSimplexTex, uvMid).r;
  vec4 n4A = texture(uNoise4LayersTex, uvMacro * 0.62 + vec2(0.13, 0.29));
  vec4 n4B = texture(uNoise4LayersTex, uv * 4.65 - drift * 1.85);
  float billow = sMacro * 0.56 + n4A.r * 0.28 + n4A.g * 0.16;
  float wisps = sMid * 0.52 + n4B.g * 0.28 + n4B.b * 0.20;
  return billow * 0.78 + wisps * 0.36 - (1.0 - uCloudParams.z) * 0.92 - (1.0 - n4B.a) * 0.09;
}

void main() {
  vec3 dir = normalize(vSkyDir), L = normalize(uSunDir);
  float dy = dir.y, up = clamp(dy, 0.0, 1.0);
  vec3 skyCol = mix(uHorizonColor, uMidSkyColor, smoothstep(0.0, 0.24, up));
  skyCol = mix(skyCol, uZenithColor, pow(smoothstep(0.12, 0.92, up), 0.72));
  skyCol += vec3(0.42, 0.49, 0.56) * (exp(-abs(dy) * 18.0) * 0.16);
  if (dy < 0.0) {
    vec3 groundBand = mix(uHorizonColor * 0.95, uGroundColor, smoothstep(0.0, -0.14, dy));
    fragColor = vec4(pow(ftSky1Aces(groundBand), vec3(1.0 / 2.2)), 1.0);
    return;
  }
  float h = max(0.025, uCloudParams.x);
  float shellDist = (sqrt(up * up + h * (2.0 + h)) - up) / h;
  vec2 cloudUv = dir.xz * (shellDist * uCloudParams.y);
  vec2 drift = uWindAndTime.xy * uWindAndTime.z;
  float dCenter = ftEvalSky1CloudField(cloudUv, drift);
  float cloudMask = smoothstep(-0.02, 0.62, dCenter);

  vec2 cirrusUv = vec2(cloudUv.x * 0.46 + cloudUv.y * 0.22, cloudUv.y * 0.82 - cloudUv.x * 0.16);
  float sCirrus = texture(uFractalSimplexTex, cirrusUv + drift * 0.45).r;
  float nCirrus = texture(uNoise4LayersTex, cirrusUv * 1.9 - drift * 0.35).b;
  float cirrusMask = smoothstep(0.46, 0.86, sCirrus * 0.68 + nCirrus * 0.42) * uWindAndTime.w;

  vec2 sunStep = L.xz * (0.038 / max(0.35, L.y + 0.35));
  float dSun = ftEvalSky1CloudField(cloudUv + sunStep, drift);
  float selfOcc = clamp((dSun - dCenter * 0.35) * 2.05 + smoothstep(0.05, 0.62, dCenter) * 0.55, 0.0, 1.0);
  float silverRim = pow(clamp(dot(dir, L), 0.0, 1.0), 8.0) * (1.0 - cloudMask * 0.55) * 0.18;
  float litWeight = clamp(1.0 - selfOcc * 0.82 + silverRim, 0.10, 1.02);
  vec3 cloudRgb = mix(uCloudShadowColor, uCloudLitColor, clamp(litWeight, 0.0, 1.0));

  float horAtmoFade = smoothstep(0.004, 0.105, up) * exp(-shellDist * 0.032);
  float finalAlpha = clamp((cloudMask * uCloudParams.w + cirrusMask * (1.0 - cloudMask * 0.65)) * horAtmoFade, 0.0, 0.88);
  cloudRgb = mix(uHorizonColor * 0.92, cloudRgb, smoothstep(0.008, 0.18, up));
  fragColor = vec4(pow(ftSky1Aces(mix(skyCol, cloudRgb, finalAlpha)), vec3(1.0 / 2.2)), 1.0);
}
`;

export const WGSL_FT_SKY1_CLOUD_DOME_SHADER = /* wgsl */ `
struct FtSky1Uniforms {
  viewProj : mat4x4<f32>,
  sunDirAndAlt : vec4<f32>,
  zenithColor : vec4<f32>,
  midSkyColor : vec4<f32>,
  horizonColor : vec4<f32>,
  cloudLitColor : vec4<f32>,
  cloudShadowColor : vec4<f32>,
  cloudParams : vec4<f32>,
  windAndTime : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uSky1 : FtSky1Uniforms;
@group(0) @binding(1) var uSimplexTex : texture_2d<f32>;
@group(0) @binding(2) var uNoise4Tex : texture_2d<f32>;
@group(0) @binding(3) var uSkySampler : sampler;

struct SkyVsOut { @builtin(position) clipPos : vec4<f32>, @location(0) skyDir : vec3<f32> };

@vertex
fn vsSky1Main(@location(0) pos : vec3<f32>) -> SkyVsOut {
  var o : SkyVsOut; o.skyDir = pos; o.clipPos = uSky1.viewProj * vec4<f32>(pos, 1.0); return o;
}

@fragment
fn fsSky1Main(in : SkyVsOut) -> @location(0) vec4<f32> {
  let dir = normalize(in.skyDir); let L = normalize(uSky1.sunDirAndAlt.xyz); let up = clamp(dir.y, 0.0, 1.0);
  var sky = mix(uSky1.horizonColor.rgb, uSky1.midSkyColor.rgb, smoothstep(0.0, 0.24, up));
  sky = mix(sky, uSky1.zenithColor.rgb, pow(smoothstep(0.12, 0.92, up), 0.72));
  if (dir.y < 0.0) { return vec4<f32>(sky * 0.65, 1.0); }
  let h = max(0.025, uSky1.cloudParams.x);
  let shellDist = (sqrt(up * up + h * (2.0 + h)) - up) / h;
  let uv = dir.xz * (shellDist * uSky1.cloudParams.y);
  let drift = uSky1.windAndTime.xy * uSky1.windAndTime.z;
  let s0 = textureSampleLevel(uSimplexTex, uSkySampler, uv + drift, 0.0).r;
  let n4 = textureSampleLevel(uNoise4Tex, uSkySampler, uv * 2.15 + drift * 1.35, 0.0);
  let d0 = s0 * 0.64 + n4.r * 0.24 + n4.g * 0.22 - (1.0 - uSky1.cloudParams.z) * 0.88;
  let dSun = textureSampleLevel(uSimplexTex, uSkySampler, uv + drift + L.xz * 0.04, 0.0).r * 0.88 - (1.0 - uSky1.cloudParams.z) * 0.7;
  let occ = clamp((dSun - d0 * 0.4) * 2.1 + smoothstep(0.05, 0.55, d0) * 0.5, 0.0, 1.0);
  let cloudCol = mix(uSky1.cloudShadowColor.rgb, uSky1.cloudLitColor.rgb, 1.0 - occ * 0.8);
  let horFade = smoothstep(0.008, 0.165, up) * exp(-shellDist * 0.055);
  let alpha = clamp(smoothstep(0.03, 0.44, d0) * uSky1.cloudParams.w * horFade, 0.0, 0.93);
  return vec4<f32>(mix(sky, cloudCol, alpha), 1.0);
}
`;

function resolveSky1Backend(backendAdapter, rendererNs) {
  const isDrv = (c) => Boolean(c && typeof c === 'object' && typeof c.capabilities === 'function' && c.math && typeof c.createShaderMaterial === 'function');
  const drv = isDrv(backendAdapter) ? backendAdapter : (isDrv(rendererNs) ? rendererNs : null);
  const ns = drv ? (typeof drv.getRawNamespace === 'function' ? drv.getRawNamespace() : null) : (rendererNs && typeof rendererNs === 'object' ? rendererNs : null);
  return { drv, ns, ok: Boolean(drv || ns) };
}

/** 依赖注入式挂载 Sky1 云幕穹顶（支持 IFtWeb3dBackendDriver 与旧版 THREE，零全局耦合，4 轮 dispose +0/+0）。 */
export function createFtSky1CloudDome({ THREE: rendererNs = null, backendAdapter = null, scene = null, fractalSimplexTex = null, noise4LayersTex = null, params = {} } = {}) {
  const { drv, ns, ok } = resolveSky1Backend(backendAdapter, rendererNs);
  if (!ok) throw new Error('createFtSky1CloudDome requires backendAdapter or THREE namespace');
  const cfg = { ...FT_SKY1_DEFAULTS, ...params };
  let ownedFallbackTex = null;
  if (!fractalSimplexTex || !noise4LayersTex) {
    const px = new Uint8Array([168, 172, 180, 200]);
    if (ns && typeof ns.DataTexture === 'function') {
      ownedFallbackTex = new ns.DataTexture(px, 1, 1);
      ownedFallbackTex.wrapS = ns.RepeatWrapping; ownedFallbackTex.wrapT = ns.RepeatWrapping; ownedFallbackTex.needsUpdate = true;
    } else if (drv) {
      ownedFallbackTex = drv.createDataTexture({ data: px, width: 1, height: 1, wrapS: 'repeat', wrapT: 'repeat' });
    }
  }
  const geometry = ns && typeof ns.SphereGeometry === 'function'
    ? new ns.SphereGeometry(cfg.domeRadius, 44, 28)
    : drv.createBufferGeometry({ attributes: { position: { array: new Float32Array(72), itemSize: 3 } } });
  const makeVec3 = (x, y, z) => (ns?.Vector3 ? new ns.Vector3(x, y, z) : drv.math.createVec3(x, y, z));
  const makeVec4 = (x, y, z, w) => (ns?.Vector4 ? new ns.Vector4(x, y, z, w) : drv.math.createVec4(x, y, z, w));
  const makeCol = (r, g, b) => (ns?.Color ? new ns.Color(r, g, b) : { r, g, b });
  const sl0 = Math.hypot(cfg.sunDirection[0], cfg.sunDirection[1], cfg.sunDirection[2]) || 1;
  const uniforms = {
    uFractalSimplexTex: { value: fractalSimplexTex || ownedFallbackTex },
    uNoise4LayersTex: { value: noise4LayersTex || ownedFallbackTex },
    uSunDir: { value: makeVec3(cfg.sunDirection[0] / sl0, cfg.sunDirection[1] / sl0, cfg.sunDirection[2] / sl0) },
    uZenithColor: { value: makeCol(cfg.zenithColor[0], cfg.zenithColor[1], cfg.zenithColor[2]) },
    uMidSkyColor: { value: makeCol(cfg.midSkyColor[0], cfg.midSkyColor[1], cfg.midSkyColor[2]) },
    uHorizonColor: { value: makeCol(cfg.horizonColor[0], cfg.horizonColor[1], cfg.horizonColor[2]) },
    uGroundColor: { value: makeCol(cfg.groundColor[0], cfg.groundColor[1], cfg.groundColor[2]) },
    uCloudLitColor: { value: makeCol(cfg.cloudLitColor[0], cfg.cloudLitColor[1], cfg.cloudLitColor[2]) },
    uCloudShadowColor: { value: makeCol(cfg.cloudShadowColor[0], cfg.cloudShadowColor[1], cfg.cloudShadowColor[2]) },
    uCloudParams: { value: makeVec4(cfg.cloudAltitude, cfg.cloudTiling, cfg.cloudCoverage, cfg.cloudDensity) },
    uWindAndTime: { value: makeVec4(cfg.windDirection[0] * cfg.windSpeed, cfg.windDirection[1] * cfg.windSpeed, 0, cfg.cirrusAmount) },
  };
  const material = ns && typeof ns.ShaderMaterial === 'function'
    ? new ns.ShaderMaterial({
        ...(ns.GLSL3 ? { glslVersion: ns.GLSL3 } : {}),
        side: ns.BackSide, depthWrite: false, uniforms,
        vertexShader: THREE_GLSL3_FT_SKY1_VERT, fragmentShader: THREE_GLSL3_FT_SKY1_FRAG,
      })
    : drv.createShaderMaterial({ glsl3: true, side: 'back', depthWrite: false, uniforms, vertexShader: THREE_GLSL3_FT_SKY1_VERT, fragmentShader: THREE_GLSL3_FT_SKY1_FRAG });
  const mesh = ns && typeof ns.Mesh === 'function' ? new ns.Mesh(geometry, material) : drv.createMesh(geometry, material, 'FtSky1CloudDome');
  mesh.frustumCulled = false; mesh.renderOrder = -20;
  scene?.add?.(mesh);
  let disposed = false;

  return {
    mesh, material, uniforms,
    setTextures({ fractalSimplex, noise4layers } = {}) {
      if (fractalSimplex) uniforms.uFractalSimplexTex.value = fractalSimplex;
      if (noise4layers) uniforms.uNoise4LayersTex.value = noise4layers;
    },
    setParams(next = {}) {
      if (Number.isFinite(Number(next.cloudCoverage))) uniforms.uCloudParams.value.z = clamp(Number(next.cloudCoverage), 0.05, 0.98);
      if (Number.isFinite(Number(next.cloudDensity))) uniforms.uCloudParams.value.w = clamp(Number(next.cloudDensity), 0.0, 1.5);
      if (Number.isFinite(Number(next.cloudAltitude))) uniforms.uCloudParams.value.x = clamp(Number(next.cloudAltitude), 0.025, 0.45);
      if (Number.isFinite(Number(next.cloudTiling))) uniforms.uCloudParams.value.y = clamp(Number(next.cloudTiling), 0.05, 1.2);
      if (Number.isFinite(Number(next.cirrusAmount))) uniforms.uWindAndTime.value.w = clamp(Number(next.cirrusAmount), 0.0, 1.0);
      if (Array.isArray(next.sunDirection) && next.sunDirection.length >= 3) {
        const sl = Math.hypot(next.sunDirection[0], next.sunDirection[1], next.sunDirection[2]) || 1;
        uniforms.uSunDir.value.set(next.sunDirection[0] / sl, next.sunDirection[1] / sl, next.sunDirection[2] / sl);
      }
    },
    update(dtSeconds = 0, cameraPosition = null) {
      if (disposed) return;
      uniforms.uWindAndTime.value.z += Math.max(0, Number(dtSeconds) || 0);
      if (cameraPosition && mesh.position?.set) mesh.position.set(cameraPosition.x || 0, 0, cameraPosition.z || 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      scene?.remove?.(mesh);
      geometry.dispose(); material.dispose(); ownedFallbackTex?.dispose?.();
    },
  };
}
