// FtPbrVariantMatrix.js — 确定性 <=10 变体矩阵与 Early-Z 零 discard 防火墙（FTEngine v0.7.3.0 · <=270L）。
// 工程铁律（移动端实机血泪总结 + 人类主理人拍板）：
//   1. 总变体规模硬顶 <= 10（当前 2 条正交结构大块轴 3 × 2 = 6 个确定性变体，留足 4 槽安全余量）：
//      - 顶点驱动大块轴（vertexDriver）：static / instanced / gpu_anim_tex（隔离寄存器压力与顶点布局）；
//      - 深度契约大块轴（alphaMode）：opaque（严格 0 discard/clip，保移动端 TBDR 100% 硬件 Early-Z）/ alpha_cutout_dither（隔离裁剪与屏门透明）；
//   2. 全部小功能开关（0→4 槽局部点光、Uniform 指数雾、雨湿雪、SH16/SH9/Off、双面法线翻转、受击闪白、Bloom 掩码、1×1 兜底贴图）100% 走 Uniform，0 新增变体、0 运行期重编；
//   3. 全部 6 套 GLSL 300 es 顶点/片元对均显式导出，自动纳入 npm run audit:shaders 真 WebGL2 编译与 gl.linkProgram 门禁。

import { buildPosQuat2TexelGlslSnippet } from '@ft/common/anim-texture/index.js';
import {
  THREE_GLSL3_FT_PBR_RUNTIME_VERT,
  THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
} from './FtPbrRuntimeShaders.js';

export const FT_PBR_MAX_VARIANT_BUDGET = 10;

export const FT_PBR_VERTEX_DRIVERS = Object.freeze({
  STATIC: 'static',
  INSTANCED: 'instanced',
  GPU_ANIM_TEX: 'gpu_anim_tex',
});

export const FT_PBR_ALPHA_MODES = Object.freeze({
  OPAQUE: 'opaque',
  ALPHA_CUTOUT_DITHER: 'alpha_cutout_dither',
});

const VARIANT_KEY_TABLE = Object.freeze({
  'static:opaque': 'ft_pbr_standalone_zero_macro_v1',
  'static:alpha_cutout_dither': 'ft_pbr_standalone_static_cutout_v1',
  'instanced:opaque': 'ft_pbr_standalone_instanced_opaque_v1',
  'instanced:alpha_cutout_dither': 'ft_pbr_standalone_instanced_cutout_v1',
  'gpu_anim_tex:opaque': 'ft_pbr_standalone_animtex_opaque_v1',
  'gpu_anim_tex:alpha_cutout_dither': 'ft_pbr_standalone_animtex_cutout_v1',
});

const POS_QUAT_2TEXEL_GLSL = buildPosQuat2TexelGlslSnippet();

const INSTANCED_VERT_GLSL = /* glsl */ `
precision highp float;
precision highp int;

#ifndef USE_INSTANCING
in mat4 instanceMatrix;
#endif
uniform vec3 uVertexColorTint;
uniform float uUseVertexColors;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vVertexColor;

void main() {
  mat4 worldM = modelMatrix * instanceMatrix;
  vec4 wp = worldM * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(worldM) * normal);
  vUv = uv;
  vVertexColor = mix(vec3(1.0), uVertexColorTint, clamp(uUseVertexColors, 0.0, 1.0));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const GPU_ANIM_TEX_VERT_GLSL = /* glsl */ `
precision highp float;
precision highp int;

in vec4 skinIndex;
in vec4 skinWeight;
uniform vec3 uVertexColorTint;
uniform float uUseVertexColors;
uniform sampler2D uBoneTexture;
uniform vec2 uBoneTexSize;
uniform int uActiveBlendSlots;
uniform vec4 uBlendSlots[10];

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vVertexColor;

${POS_QUAT_2TEXEL_GLSL}

void ftSampleBlendedBone(float boneIdx, out vec4 outQ, out vec4 outPS) {
  vec4 accQ = vec4(0.0);
  vec4 accPS = vec4(0.0);
  vec4 refQ = vec4(0.0, 0.0, 0.0, 1.0);
  int slotCount = clamp(uActiveBlendSlots, 1, 10);
  for (int i = 0; i < 10; i++) {
    if (i >= slotCount) break;
    vec4 slot = uBlendSlots[i];
    if (slot.w <= 0.0001) continue;
    vec4 qS;
    vec4 psS;
    ftSampleBonePosQuat(uBoneTexture, uBoneTexSize, boneIdx, slot.x, slot.y, slot.z, qS, psS);
    if (i == 0) refQ = qS;
    else if (dot(refQ, qS) < 0.0) qS = -qS;
    accQ += qS * slot.w;
    accPS += psS * slot.w;
  }
  float lenQ = length(accQ);
  outQ = lenQ > 0.0001 ? accQ / lenQ : vec4(0.0, 0.0, 0.0, 1.0);
  outPS = lenQ > 0.0001 ? accPS : vec4(0.0, 0.0, 0.0, 1.0);
}

void main() {
  vec3 skinnedPos = vec3(0.0);
  vec3 skinnedNorm = vec3(0.0);
  float totalW = 0.0;
  for (int k = 0; k < 4; k++) {
    float w = skinWeight[k];
    if (w <= 0.0001) continue;
    vec4 qB;
    vec4 psB;
    ftSampleBlendedBone(skinIndex[k], qB, psB);
    skinnedPos += (ftQuatRotate(qB, position * psB.w) + psB.xyz) * w;
    skinnedNorm += ftQuatRotate(qB, normal) * w;
    totalW += w;
  }
  vec3 localPos = totalW > 0.0001 ? skinnedPos : position;
  vec3 localNorm = totalW > 0.0001 ? normalize(skinnedNorm) : normal;
  vec4 wp = modelMatrix * vec4(localPos, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * localNorm);
  vUv = uv;
  vVertexColor = mix(vec3(1.0), uVertexColorTint, clamp(uUseVertexColors, 0.0, 1.0));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/** 剥离 GLSL 单行/多行注释，确保 Early-Z 静态审计只检查真实可执行代码。 */
export function stripGlslComments(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/** 硬件 Early-Z 静态防火墙：不透明变体片元源码中严格禁止出现任何 discard / clip 语句。 */
export function auditOpaqueVariantEarlyZ(fragmentShader) {
  const code = stripGlslComments(fragmentShader);
  const matches = code.match(/\b(?:discard|clip)\b/g) || [];
  return {
    passed: matches.length === 0,
    forbiddenTokensFound: matches,
  };
}

function buildCutoutDitherFragGlsl() {
  const base = THREE_GLSL3_FT_PBR_RUNTIME_FRAG;
  const withUniform = base.replace(
    'uniform float uDitherOpacity;',
    'uniform float uAlphaCutout;\nuniform float uDitherOpacity;'
  );
  return withUniform.replace(
    'vec4 albedoSample = texture(uAlbedoMap, sampleUv);',
    `vec4 albedoSample = texture(uAlbedoMap, sampleUv);
  // 独立 ALPHA_CUTOUT_DITHER 变体：唯一允许执行 discard 的片元通道，避免污染不透明通道 Early-Z
  if (uAlphaCutout > 0.001 && albedoSample.a < uAlphaCutout) discard;
  if (uDitherOpacity < 0.999) {
    float effOp = max(uDitherOpacity, uDitherMinOpacity);
    if (ftIgnNoise(gl_FragCoord.xy) > effOp) discard;
  }`
  );
}

const CUTOUT_DITHER_FRAG_GLSL = buildCutoutDitherFragGlsl();

export function normalizeFtPbrVertexDriver(driver) {
  const v = String(driver || 'static').trim().toLowerCase();
  if (v === 'instanced' || v === 'instance') return FT_PBR_VERTEX_DRIVERS.INSTANCED;
  if (v === 'gpu_anim_tex' || v === 'animtex' || v === 'vat' || v === 'skinned') return FT_PBR_VERTEX_DRIVERS.GPU_ANIM_TEX;
  return FT_PBR_VERTEX_DRIVERS.STATIC;
}

export function normalizeFtPbrAlphaMode(mode) {
  const m = String(mode || 'opaque').trim().toLowerCase();
  if (m === 'alpha_cutout_dither' || m === 'cutout' || m === 'dither' || m === 'alphatest') {
    return FT_PBR_ALPHA_MODES.ALPHA_CUTOUT_DITHER;
  }
  return FT_PBR_ALPHA_MODES.OPAQUE;
}

/** 按两条结构大块轴构建确定性零 Three.js 宏 FT_PBR 变体源码与元数据。 */
export function buildFtPbrVariantSources({ vertexDriver = 'static', alphaMode = 'opaque' } = {}) {
  const vd = normalizeFtPbrVertexDriver(vertexDriver);
  const am = normalizeFtPbrAlphaMode(alphaMode);
  const id = `${vd}:${am}`;
  const variantKey = VARIANT_KEY_TABLE[id] || VARIANT_KEY_TABLE['static:opaque'];

  const vertexShader =
    vd === FT_PBR_VERTEX_DRIVERS.INSTANCED
      ? INSTANCED_VERT_GLSL
      : vd === FT_PBR_VERTEX_DRIVERS.GPU_ANIM_TEX
        ? GPU_ANIM_TEX_VERT_GLSL
        : THREE_GLSL3_FT_PBR_RUNTIME_VERT;

  const isCutout = am === FT_PBR_ALPHA_MODES.ALPHA_CUTOUT_DITHER;
  const fragmentShader = isCutout ? CUTOUT_DITHER_FRAG_GLSL : THREE_GLSL3_FT_PBR_RUNTIME_FRAG;
  const earlyZAudit = isCutout ? { passed: true, forbiddenTokensFound: [] } : auditOpaqueVariantEarlyZ(fragmentShader);

  return {
    id,
    variantKey,
    vertexDriver: vd,
    alphaMode: am,
    vertexShader,
    fragmentShader,
    hasDiscard: isCutout,
    earlyZSafe: !isCutout && earlyZAudit.passed,
    threeMacroCount: 0,
  };
}

/** 全部 6 个确定性 FT_PBR 变体总表（3 顶点驱动 × 2 深度契约 = 6 <= 10 硬预算）。 */
export const FT_PBR_VARIANT_CATALOG = Object.freeze([
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'static', alphaMode: 'opaque' })),
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'static', alphaMode: 'alpha_cutout_dither' })),
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'instanced', alphaMode: 'opaque' })),
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'instanced', alphaMode: 'alpha_cutout_dither' })),
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'gpu_anim_tex', alphaMode: 'opaque' })),
  Object.freeze(buildFtPbrVariantSources({ vertexDriver: 'gpu_anim_tex', alphaMode: 'alpha_cutout_dither' })),
]);

// 显式导出全部 6 组成对 GLSL 300 es 着色器，自动纳入 npm run audit:shaders 真 WebGL2 编译与 gl.linkProgram 门禁！
export const THREE_GLSL3_FT_PBR_V_STATIC_OPAQUE_VERT = FT_PBR_VARIANT_CATALOG[0].vertexShader;
export const THREE_GLSL3_FT_PBR_V_STATIC_OPAQUE_FRAG = FT_PBR_VARIANT_CATALOG[0].fragmentShader;
export const THREE_GLSL3_FT_PBR_V_STATIC_CUTOUT_VERT = FT_PBR_VARIANT_CATALOG[1].vertexShader;
export const THREE_GLSL3_FT_PBR_V_STATIC_CUTOUT_FRAG = FT_PBR_VARIANT_CATALOG[1].fragmentShader;
export const THREE_GLSL3_FT_PBR_V_INSTANCED_OPAQUE_VERT = FT_PBR_VARIANT_CATALOG[2].vertexShader;
export const THREE_GLSL3_FT_PBR_V_INSTANCED_OPAQUE_FRAG = FT_PBR_VARIANT_CATALOG[2].fragmentShader;
export const THREE_GLSL3_FT_PBR_V_INSTANCED_CUTOUT_VERT = FT_PBR_VARIANT_CATALOG[3].vertexShader;
export const THREE_GLSL3_FT_PBR_V_INSTANCED_CUTOUT_FRAG = FT_PBR_VARIANT_CATALOG[3].fragmentShader;
export const THREE_GLSL3_FT_PBR_V_ANIMTEX_OPAQUE_VERT = FT_PBR_VARIANT_CATALOG[4].vertexShader;
export const THREE_GLSL3_FT_PBR_V_ANIMTEX_OPAQUE_FRAG = FT_PBR_VARIANT_CATALOG[4].fragmentShader;
export const THREE_GLSL3_FT_PBR_V_ANIMTEX_CUTOUT_VERT = FT_PBR_VARIANT_CATALOG[5].vertexShader;
export const THREE_GLSL3_FT_PBR_V_ANIMTEX_CUTOUT_FRAG = FT_PBR_VARIANT_CATALOG[5].fragmentShader;
