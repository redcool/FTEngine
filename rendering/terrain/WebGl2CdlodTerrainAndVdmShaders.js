// WebGl2CdlodTerrainAndVdmShaders.js — WebGL2 GLSL 300 es CDLOD 块实例化大世界地形 + 单球体 VS 矢量置换(VDM)自然物着色器对（FTEngine v0.9.1.0 · <=240L）。
// 零 WebGPU / 零浮点纹理依赖：
//   1. 地形 VS 采用 4-Tap texelFetch 手动 RG8 16-bit 双线性解码（彻底规避移动端/WebGL2 硬件线性插值导致的 G 通道回绕毛刺）+ Strugar 逐顶点连续 CDLOD Morph（数学级 0 裂缝）；
//   2. VDM VS 通过 sampler2DArray 读取 8 类 3D 矢量置换场（支持悬挑蘑菇岩/层状砂岩/灌木/树冠），PS 采样配对精确对象空间法线图，杜绝置换后法线穿帮。

export const GLSL_CDLOD_TERRAIN_VERT = `
uniform sampler2D uHeightMap;
uniform int uHeightTexSize;
uniform float uWorldSize;
uniform float uHeightScale;
uniform float uGridN;
uniform float uLodRangeMult;
uniform float uMorphStartRatio;
uniform float uTopPatchSize;
uniform vec2 uOriginShift;

in vec4 aPatch; // [originX, originZ, patchSize, cpuMorph]

out vec3 vWorldPos;
out vec2 vHeightUv;
out float vPatchSize;
out float vMorph;

float decodeRg8Height(ivec2 tc) {
  vec4 t = texelFetch(uHeightMap, tc, 0);
  return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0;
}

float sampleHeightBilinear(vec2 uv) {
  vec2 c = clamp(uv, vec2(0.0), vec2(1.0));
  vec2 f = c * float(uHeightTexSize - 1);
  ivec2 p0 = ivec2(floor(f));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(uHeightTexSize - 1));
  vec2 w = fract(f);
  float h00 = decodeRg8Height(p0);
  float h10 = decodeRg8Height(ivec2(p1.x, p0.y));
  float h01 = decodeRg8Height(ivec2(p0.x, p1.y));
  float h11 = decodeRg8Height(p1);
  return mix(mix(h00, h10, w.x), mix(h01, h11, w.x), w.y) * uHeightScale;
}

void main() {
  vec2 gridUv = position.xz;
  vec2 rawWorldXZ = aPatch.xy + gridUv * aPatch.z;
  vec2 rawUv = (rawWorldXZ - uOriginShift + uWorldSize * 0.5) / uWorldSize;
  float h0 = sampleHeightBilinear(rawUv);

  // Strugar 逐顶点 CDLOD Morph：保证相邻 LOD 接缝处奇数顶点 100% 坍缩至父级偶数顶点，数学级消除 T-Junction 裂缝
  float dist = length(cameraPosition - vec3(rawWorldXZ.x, h0, rawWorldXZ.y));
  float lodRange = aPatch.z * uLodRangeMult;
  float mStart = lodRange * uMorphStartRatio;
  float isTop = step(uTopPatchSize - 0.5, aPatch.z);
  float morph = (1.0 - isTop) * clamp((dist - mStart) / max(1e-3, lodRange - mStart), 0.0, 1.0);

  vec2 fracOdd = fract(gridUv * uGridN * 0.5) * 2.0;
  vec2 morphedUv = gridUv - (fracOdd / uGridN) * morph;
  vec2 finalXZ = aPatch.xy + morphedUv * aPatch.z;
  vec2 hUv = (finalXZ - uOriginShift + uWorldSize * 0.5) / uWorldSize;
  float hFinal = sampleHeightBilinear(hUv);

  vec3 wp = vec3(finalXZ.x, hFinal, finalXZ.y);
  vWorldPos = wp;
  vHeightUv = hUv;
  vPatchSize = aPatch.z;
  vMorph = morph;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const GLSL_CDLOD_TERRAIN_FRAG = `
uniform sampler2D uNormalAoMap;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 uFogColor;
uniform float uHeightScale;
uniform float uFogDensity;
uniform float uViewMode; // 0=Lit PBR, 1=CDLOD Patch & Morph, 2=Normals

in vec3 vWorldPos;
in vec2 vHeightUv;
in float vPatchSize;
in float vMorph;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float detailNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec4 nAo = texture(uNormalAoMap, clamp(vHeightUv, vec2(0.001), vec2(0.999)));
  vec3 N = normalize(nAo.rgb * 2.0 - 1.0);
  float ao = nAo.a;

  if (uViewMode > 1.5) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }
  if (uViewMode > 0.5) {
    float lod = clamp(log2(max(vPatchSize, 16.0) / 16.0), 0.0, 5.0);
    vec3 pal[6];
    pal[0] = vec3(0.14, 0.86, 0.44);
    pal[1] = vec3(0.24, 0.72, 0.96);
    pal[2] = vec3(0.96, 0.80, 0.18);
    pal[3] = vec3(0.96, 0.44, 0.16);
    pal[4] = vec3(0.84, 0.24, 0.72);
    pal[5] = vec3(0.54, 0.34, 0.96);
    vec3 baseCol = pal[int(clamp(floor(lod + 0.5), 0.0, 5.0))];
    vec2 cell = fract(vWorldPos.xz / max(vPatchSize, 1.0));
    float border = smoothstep(0.02, 0.0, min(min(cell.x, 1.0 - cell.x), min(cell.y, 1.0 - cell.y)));
    vec3 col = mix(baseCol, vec3(1.0), vMorph * 0.35) * (0.55 + 0.45 * max(dot(N, normalize(uSunDir)), 0.15));
    col = mix(col, vec3(0.06, 0.07, 0.09), border * 0.75);
    fragColor = vec4(col, 1.0);
    return;
  }

  float hNorm = clamp(vWorldPos.y / max(uHeightScale, 1.0), 0.0, 1.0);
  float slope = 1.0 - clamp(N.y, 0.0, 1.0);
  float micro = detailNoise(vWorldPos.xz * 0.11) * 0.60 + detailNoise(vWorldPos.xz * 0.45) * 0.40;
  float strata = sin(vWorldPos.y * 0.34 + micro * 2.8) * 0.5 + 0.5;
  float strataFine = sin(vWorldPos.y * 1.15 + micro * 1.6) * 0.5 + 0.5;

  // 多生物群系程序化混合：湿润河谷绿洲 -> 暖沙地 -> 赤红台地 -> 沉积层峭壁 -> 风化高峰
  vec3 cValley = mix(vec3(0.18, 0.24, 0.15), vec3(0.32, 0.27, 0.20), micro);
  vec3 cSand   = vec3(0.62, 0.44, 0.28);
  vec3 cMesa   = vec3(0.56, 0.30, 0.19);
  vec3 cCliff  = mix(vec3(0.28, 0.19, 0.15), vec3(0.52, 0.34, 0.23), strata * 0.7 + strataFine * 0.3);
  vec3 cPeak   = vec3(0.66, 0.54, 0.40);

  vec3 albedo = mix(cValley, cSand, smoothstep(0.06, 0.20, hNorm));
  albedo = mix(albedo, cMesa, smoothstep(0.34, 0.64, hNorm));
  albedo = mix(albedo, cPeak, smoothstep(0.72, 0.92, hNorm));
  albedo = mix(albedo, cCliff, smoothstep(0.08, 0.34, slope));
  albedo *= (0.82 + micro * 0.36);

  vec3 L = normalize(uSunDir);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 H = normalize(L + V);
  float ndl = max(dot(N, L), 0.0);
  float ndh = max(dot(N, H), 0.0);
  float rough = mix(0.86, 0.58, smoothstep(0.12, 0.40, slope));
  float specPow = mix(14.0, 56.0, 1.0 - rough);
  float spec = pow(ndh, specPow) * (0.05 + 0.10 * (1.0 - rough)) * ndl;

  vec3 hemi = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5) * ao;
  vec3 lit = albedo * (uSunColor * ndl * 1.55 + hemi * 0.55) + uSunColor * spec;

  float dist = length(cameraPosition - vWorldPos);
  float fogF = 1.0 - exp(-pow(dist * uFogDensity, 1.45));
  lit = mix(lit, uFogColor, clamp(fogF, 0.0, 0.88));
  lit = lit / (lit + vec3(1.0));
  fragColor = vec4(pow(max(lit, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}
`;

export const GLSL_VDM_INSTANCED_VERT = `
precision highp sampler2DArray;
uniform sampler2DArray uVdmArray;

in vec4 aInstPosRot;   // [x, y, z, rotY]
in vec4 aInstScaleDisp;// [sx, sy, sz, dispAmp]
in vec4 aInstMetaTint; // [layerIdx, tintR, tintG, tintB]

out vec3 vWorldPos;
out vec2 vUv;
out float vLayer;
out vec3 vTint;
out float vAo;
out float vRotY;
out vec3 vInvScale;

void main() {
  float layer = aInstMetaTint.x;
  vec4 vdm = textureLod(uVdmArray, vec3(uv, layer), 0.0);
  vec3 disp = (vdm.rgb * 2.0 - 1.0) * aInstScaleDisp.w;
  vec3 localP = (position + disp) * aInstScaleDisp.xyz;

  float c = cos(aInstPosRot.w);
  float s = sin(aInstPosRot.w);
  vec3 rotP = vec3(localP.x * c - localP.z * s, localP.y, localP.x * s + localP.z * c);
  vec3 wp = rotP + aInstPosRot.xyz;

  vWorldPos = wp;
  vUv = uv;
  vLayer = layer;
  vTint = aInstMetaTint.yzw;
  vAo = vdm.a;
  vRotY = aInstPosRot.w;
  vInvScale = 1.0 / max(aInstScaleDisp.xyz, vec3(0.08));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const GLSL_VDM_INSTANCED_FRAG = `
precision highp sampler2DArray;
uniform sampler2DArray uNormalRoughArray;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uViewMode; // 0=Lit PBR, 1=VDM 8-Archetype Color, 2=Normals

in vec3 vWorldPos;
in vec2 vUv;
in float vLayer;
in vec3 vTint;
in float vAo;
in float vRotY;
in vec3 vInvScale;

out vec4 fragColor;

void main() {
  vec4 nr = texture(uNormalRoughArray, vec3(vUv, vLayer));
  vec3 objN = normalize((nr.rgb * 2.0 - 1.0) * vInvScale);
  float c = cos(vRotY), s = sin(vRotY);
  vec3 N = normalize(vec3(objN.x * c - objN.z * s, objN.y, objN.x * s + objN.z * c));
  float rough = nr.a;

  if (uViewMode > 1.5) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }
  if (uViewMode > 0.5) {
    vec3 pal[8];
    pal[0] = vec3(0.92, 0.54, 0.24); // 0: 砂岩巨石
    pal[1] = vec3(0.36, 0.58, 0.94); // 1: 玄武岩柱
    pal[2] = vec3(0.96, 0.28, 0.58); // 2: 悬挑蘑菇岩
    pal[3] = vec3(0.88, 0.78, 0.22); // 3: 风蚀斜崖
    pal[4] = vec3(0.24, 0.84, 0.42); // 4: 荒漠灌木
    pal[5] = vec3(0.14, 0.68, 0.34); // 5: 阔叶树冠
    pal[6] = vec3(0.68, 0.44, 0.24); // 6: 扭曲古木桩
    pal[7] = vec3(0.66, 0.40, 0.96); // 7: 陨石黑曜岩
    vec3 col = pal[int(clamp(floor(vLayer + 0.5), 0.0, 7.0))];
    col *= (0.45 + 0.55 * max(dot(N, normalize(uSunDir)), 0.1)) * (0.65 + 0.35 * vAo);
    fragColor = vec4(col, 1.0);
    return;
  }

  float grain = sin(vWorldPos.x * 2.7 + vWorldPos.z * 2.3) * sin(vWorldPos.y * 3.1) * 0.08 + 0.96;
  vec3 albedo = vTint * grain;
  bool isFoliage = vLayer > 3.5 && vLayer < 5.5;
  if (!isFoliage) {
    // 顶部积尘与沉积层微色差
    float topDust = smoothstep(0.55, 0.92, N.y);
    albedo = mix(albedo, vec3(0.60, 0.48, 0.35), topDust * 0.28);
  }

  vec3 L = normalize(uSunDir);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 H = normalize(L + V);
  float ndl = max(dot(N, L), 0.0);
  float wrapNdl = isFoliage ? max(0.0, (dot(N, L) + 0.38) / 1.38) : ndl;
  float ndh = max(dot(N, H), 0.0);
  float specPow = mix(10.0, 96.0, 1.0 - rough);
  float spec = pow(ndh, specPow) * (isFoliage ? 0.04 : (0.06 + 0.26 * (1.0 - rough))) * ndl;
  float sss = isFoliage ? pow(max(dot(V, -L), 0.0), 3.0) * 0.28 * (1.0 - vAo * 0.4) : 0.0;

  vec3 hemi = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5) * vAo;
  vec3 lit = albedo * (uSunColor * (wrapNdl * 1.32 + sss) + hemi * 0.60) + uSunColor * spec;

  float dist = length(cameraPosition - vWorldPos);
  float fogF = 1.0 - exp(-pow(dist * uFogDensity, 1.55));
  lit = mix(lit, uFogColor, clamp(fogF, 0.0, 0.92));
  lit = lit / (lit + vec3(1.0));
  fragColor = vec4(pow(max(lit, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}
`;
