// WastelandMechWeathering.js — 四参轻量化废土做旧与独立受击闪白材质注入器（W3 vfx-runtime / REQ-ENG-01）。
// 职责：
//   1. 提供 4 组核心 Uniform（零额外贴图采样）：
//      - uDesatStrength：压低高饱和赛博色偏并向暖橄榄灰收敛；
//      - uGrimeHeight / uGrimeColor：沿模型局部高度叠加足底焦土泥灰并推高 roughness；
//      - uRimColor / uRimPower / uRimIntensity：逆向冷轮廓光，防止暗角/黄昏融入背景；
//      - uHitFlash / uHitFlashColor：受击闪白 0..1 指数衰减（兼容 prefersReducedMotion 峰值限幅 <= 0.45）。
//   2. 彻底解决「共享图集材质单单位独立闪白不串闪其他单位」难题：
//      createIsolatedUnitWeatheringMaterial() 复用同一张底层贴图（textures 净增 +0）且共享 customProgramCacheKey（零重复 Shader 编译），
//      每个单位持有独立 Uniform 对象，A 单位受击闪白绝不串闪同图集 B 单位！
//   3. 双轨兼容：WebGL2 onBeforeCompile 实装 + WebGPU TSL 对等 Uniform 契约与 WGSL 片段。

import {
  REDUCED_MOTION_DEFAULTS,
  createReducedMotionPolicy,
} from '../../core/DeviceDispatchTools.js';

export const DEFAULT_WEATHERING_PARAMS = Object.freeze({
  desatStrength: 0.45,
  grimeHeight: 0.85,
  grimeColorHex: 0x382e26,
  rimColorHex: 0x94b8d1,
  rimPower: 2.8,
  rimIntensity: 0.28,
  hitFlash: 0.0,
  hitFlashColorHex: 0xf5faff,
  hitFlashDurationSeconds: 0.16,
  prefersReducedMotion: false,
});

export const WEATHERING_PROGRAM_CACHE_KEY = 'ft_wasteland_mech_weathering_v1';

/**
 * WebGPU WGSL 对等片元片段（供 WebGPU TSL / 定制 WGSL 材质复用与双轨校验）。
 */
export const WGSL_WASTELAND_WEATHERING_SNIPPET = /* wgsl */ `
struct WastelandWeatheringUniforms {
  desatAndGrime: vec4<f32>,    // x=uDesatStrength, y=uGrimeHeight, z=uRimPower, w=uRimIntensity
  grimeColorPad: vec4<f32>,    // xyz=uGrimeColor
  rimColorFlash: vec4<f32>,    // xyz=uRimColor, w=uHitFlash
  hitFlashColorPad: vec4<f32>, // xyz=uHitFlashColor
};

fn applyWastelandWeathering(
  baseColor: vec3<f32>,
  localPosY: f32,
  viewDirWorld: vec3<f32>,
  normalWorld: vec3<f32>,
  u: WastelandWeatheringUniforms
) -> vec3<f32> {
  // 1. 去高饱和赛博残余色偏（仅针对 chroma > 0.35 压低向暖橄榄灰收敛）
  let maxC = max(max(baseColor.r, baseColor.g), baseColor.b);
  let minC = min(min(baseColor.r, baseColor.g), baseColor.b);
  let chroma = maxC - minC;
  let luma = dot(baseColor, vec3<f32>(0.299, 0.587, 0.114));
  let desatMask = smoothstep(0.32, 0.65, chroma) * clamp(u.desatAndGrime.x, 0.0, 1.0);
  var col = mix(baseColor, vec3<f32>(luma) * vec3<f32>(0.98, 0.96, 0.90), desatMask);

  // 2. 足底焦土泥灰渐变
  let grimeFactor = (1.0 - smoothstep(0.0, max(u.desatAndGrime.y, 0.001), localPosY)) * 0.62;
  col = mix(col, u.grimeColorPad.xyz, grimeFactor);

  // 3. 逆向冷轮廓光
  let ndv = clamp(dot(normalize(normalWorld), normalize(viewDirWorld)), 0.0, 1.0);
  let rim = pow(1.0 - ndv, max(u.desatAndGrime.z, 0.5)) * max(u.desatAndGrime.w, 0.0);
  col = col + u.rimColorFlash.xyz * rim;

  // 4. 独立受击闪白（0..1）
  let flash = clamp(u.rimColorFlash.w, 0.0, 1.0);
  col = mix(col, u.hitFlashColorPad.xyz, flash * 0.85) + u.hitFlashColorPad.xyz * (flash * 0.35);
  return col;
}
`;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, lo, hi) {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

function hexToRgbTuple(hexOrColor, fallbackHex) {
  if (hexOrColor && typeof hexOrColor === 'object' && 'r' in hexOrColor) {
    return {
      r: clampScalar(sanitizeFinite(hexOrColor.r, 0.5), 0, 1),
      g: clampScalar(sanitizeFinite(hexOrColor.g, 0.5), 0, 1),
      b: clampScalar(sanitizeFinite(hexOrColor.b, 0.5), 0, 1),
    };
  }
  const n = Number(hexOrColor ?? fallbackHex) >>> 0;
  return {
    r: ((n >>> 16) & 255) / 255,
    g: ((n >>> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

/**
 * 校验并标准化四参废土做旧配置。
 */
export function createWastelandWeatheringConfig(options = {}) {
  const prefersReducedMotion = Boolean(options.prefersReducedMotion);
  const rawHitFlash = clampScalar(
    sanitizeFinite(options.hitFlash, DEFAULT_WEATHERING_PARAMS.hitFlash),
    0,
    1
  );
  return Object.freeze({
    desatStrength: clampScalar(
      sanitizeFinite(options.desatStrength, DEFAULT_WEATHERING_PARAMS.desatStrength),
      0,
      1
    ),
    grimeHeight: clampScalar(
      sanitizeFinite(options.grimeHeight, DEFAULT_WEATHERING_PARAMS.grimeHeight),
      0,
      5.0
    ),
    grimeColor: hexToRgbTuple(options.grimeColor ?? options.grimeColorHex, DEFAULT_WEATHERING_PARAMS.grimeColorHex),
    rimColor: hexToRgbTuple(options.rimColor ?? options.rimColorHex, DEFAULT_WEATHERING_PARAMS.rimColorHex),
    rimPower: clampScalar(sanitizeFinite(options.rimPower, DEFAULT_WEATHERING_PARAMS.rimPower), 0.5, 8.0),
    rimIntensity: clampScalar(
      sanitizeFinite(options.rimIntensity, DEFAULT_WEATHERING_PARAMS.rimIntensity),
      0,
      1.5
    ),
    hitFlash: prefersReducedMotion
      ? Math.min(REDUCED_MOTION_DEFAULTS.hitFlashCap, rawHitFlash)
      : rawHitFlash,
    hitFlashColor: hexToRgbTuple(
      options.hitFlashColor ?? options.hitFlashColorHex,
      DEFAULT_WEATHERING_PARAMS.hitFlashColorHex
    ),
    hitFlashDurationSeconds: Math.max(
      0.04,
      sanitizeFinite(options.hitFlashDurationSeconds, DEFAULT_WEATHERING_PARAMS.hitFlashDurationSeconds)
    ),
    prefersReducedMotion,
  });
}

function makeColorUniformValue(rgb, threeNamespace) {
  if (threeNamespace && typeof threeNamespace.Color === 'function') {
    return new threeNamespace.Color(rgb.r, rgb.g, rgb.b);
  }
  return { r: rgb.r, g: rgb.g, b: rgb.b };
}

/**
 * 为指定 Three.js MeshStandardMaterial（或兼容材质对象）注入 WebGL2 onBeforeCompile 四参做旧与受击闪白。
 * 同一程序通过 customProgramCacheKey 共享编译产物，每个材质实例持有独立 uniforms 防止串闪。
 */
export function applyWastelandMechWeathering(material, options = {}) {
  if (!material || typeof material !== 'object') {
    throw new Error('applyWastelandMechWeathering 需要有效的材质对象');
  }

  const config = createWastelandWeatheringConfig(options);
  const threeNamespace = options.threeNamespace || null;
  const rmPolicy =
    options.reducedMotionPolicy ||
    createReducedMotionPolicy(
      options.deviceProfile || { prefersReducedMotion: config.prefersReducedMotion }
    );
  let prefersReducedMotion = rmPolicy.getState().enabled;
  let flashRemainingSeconds = 0;
  let flashPeakValue = 0;

  const uniforms = {
    uDesatStrength: { value: config.desatStrength },
    uGrimeHeight: { value: config.grimeHeight },
    uGrimeColor: { value: makeColorUniformValue(config.grimeColor, threeNamespace) },
    uRimColor: { value: makeColorUniformValue(config.rimColor, threeNamespace) },
    uRimPower: { value: config.rimPower },
    uRimIntensity: { value: config.rimIntensity },
    uHitFlash: { value: config.hitFlash },
    uHitFlashColor: { value: makeColorUniformValue(config.hitFlashColor, threeNamespace) },
  };

  const previousOnBeforeCompile =
    typeof material.onBeforeCompile === 'function' ? material.onBeforeCompile : null;

  material.customProgramCacheKey = () => WEATHERING_PROGRAM_CACHE_KEY;
  material.onBeforeCompile = (shader, renderer) => {
    if (previousOnBeforeCompile) {
      previousOnBeforeCompile(shader, renderer);
    }
    Object.assign(shader.uniforms, uniforms);

    // 顶点着色器：导出模型局部高度 vWeatherLocalPos
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vWeatherLocalPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nvWeatherLocalPos = position;`
      );

    // 片元着色器：去赛博高饱和 + 足底泥灰 + 推高足底粗糙度 + 冷轮廓光 + 独立受击闪白
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDesatStrength;
uniform float uGrimeHeight;
uniform vec3 uGrimeColor;
uniform vec3 uRimColor;
uniform float uRimPower;
uniform float uRimIntensity;
uniform float uHitFlash;
uniform vec3 uHitFlashColor;
varying vec3 vWeatherLocalPos;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float ftMaxC = max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b);
  float ftMinC = min(min(diffuseColor.r, diffuseColor.g), diffuseColor.b);
  float ftChroma = ftMaxC - ftMinC;
  float ftLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float ftDesatMask = smoothstep(0.32, 0.65, ftChroma) * clamp(uDesatStrength, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(ftLuma) * vec3(0.98, 0.96, 0.90), ftDesatMask);
  float ftGrimeMask = (1.0 - smoothstep(0.0, max(uGrimeHeight, 0.001), vWeatherLocalPos.y)) * 0.62;
  diffuseColor.rgb = mix(diffuseColor.rgb, uGrimeColor, ftGrimeMask);
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
{
  float ftGrimeRoughMask = 1.0 - smoothstep(0.0, max(uGrimeHeight, 0.001), vWeatherLocalPos.y);
  roughnessFactor = mix(roughnessFactor, 0.90, ftGrimeRoughMask * 0.65);
}`
      )
      .replace(
        '#include <dithering_fragment>',
        `{
  vec3 ftViewDir = normalize(vViewPosition);
  float ftNdv = clamp(dot(normalize(normal), ftViewDir), 0.0, 1.0);
  float ftRim = pow(1.0 - ftNdv, max(uRimPower, 0.5)) * max(uRimIntensity, 0.0);
  gl_FragColor.rgb += uRimColor * ftRim;
  float ftFlash = clamp(uHitFlash, 0.0, 1.0);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uHitFlashColor, ftFlash * 0.82) + uHitFlashColor * (ftFlash * 0.32);
}
#include <dithering_fragment>`
      );
  };

  if (material.userData && typeof material.userData === 'object') {
    material.userData.wastelandWeatheringUniforms = uniforms;
  } else {
    material.userData = { wastelandWeatheringUniforms: uniforms };
  }
  material.needsUpdate = true;

  function triggerHitFlash(peakIntensity = 1.0, durationSeconds = config.hitFlashDurationSeconds) {
    const clampedPeak = clampScalar(sanitizeFinite(peakIntensity, 1.0), 0, 1);
    flashPeakValue = rmPolicy.applyHitFlash(clampedPeak);
    flashRemainingSeconds = Math.max(0.04, sanitizeFinite(durationSeconds, config.hitFlashDurationSeconds));
    uniforms.uHitFlash.value = flashPeakValue;
  }

  function update(deltaSeconds) {
    if (flashRemainingSeconds <= 0) return uniforms.uHitFlash.value;
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    flashRemainingSeconds = Math.max(0, flashRemainingSeconds - dt);
    const ratio = flashRemainingSeconds / config.hitFlashDurationSeconds;
    // 指数衰减收尾更利落
    uniforms.uHitFlash.value = Number((flashPeakValue * ratio * ratio).toFixed(4));
    if (flashRemainingSeconds <= 0) {
      uniforms.uHitFlash.value = 0;
    }
    return uniforms.uHitFlash.value;
  }

  function setParams(partial = {}) {
    if (partial.desatStrength !== undefined) {
      uniforms.uDesatStrength.value = clampScalar(sanitizeFinite(partial.desatStrength, 0.45), 0, 1);
    }
    if (partial.grimeHeight !== undefined) {
      uniforms.uGrimeHeight.value = clampScalar(sanitizeFinite(partial.grimeHeight, 0.85), 0, 5);
    }
    if (partial.rimIntensity !== undefined) {
      uniforms.uRimIntensity.value = clampScalar(sanitizeFinite(partial.rimIntensity, 0.28), 0, 1.5);
    }
    if (partial.hitFlash !== undefined) {
      const clamped = clampScalar(sanitizeFinite(partial.hitFlash, 0), 0, 1);
      uniforms.uHitFlash.value = rmPolicy.applyHitFlash(clamped);
    }
    if (partial.prefersReducedMotion !== undefined) {
      rmPolicy.setEnabled(Boolean(partial.prefersReducedMotion));
      prefersReducedMotion = rmPolicy.getState().enabled;
      uniforms.uHitFlash.value = rmPolicy.applyHitFlash(uniforms.uHitFlash.value);
    }
  }

  return {
    material,
    uniforms,
    programCacheKey: WEATHERING_PROGRAM_CACHE_KEY,
    triggerHitFlash,
    update,
    setParams,
    getHitFlash: () => uniforms.uHitFlash.value,
  };
}

/**
 * 为共享图集材质派生单单位独立做旧/受击闪白材质壳：
 * - 100% 复用底层图集贴图引用（map / normalMap / emissiveMap 零拷贝、textures 净增 +0）；
 * - 共享同一 customProgramCacheKey（零重复 Shader 编译）；
 * - 独立持有 uniforms，彻底消灭“单位 A 受击闪白串闪同图集单位 B”的经典 Bug！
 */
export function createIsolatedUnitWeatheringMaterial(sharedAtlasMaterial, options = {}) {
  if (!sharedAtlasMaterial || typeof sharedAtlasMaterial !== 'object') {
    throw new Error('createIsolatedUnitWeatheringMaterial 需要有效的共享图集材质');
  }
  const clonedMaterial =
    typeof sharedAtlasMaterial.clone === 'function'
      ? sharedAtlasMaterial.clone()
      : { ...sharedAtlasMaterial, userData: { ...(sharedAtlasMaterial.userData || {}) } };

  // 显式确保底层贴图对象引用同一份显存纹理（绝不额外创建纹理）
  if ('map' in sharedAtlasMaterial) clonedMaterial.map = sharedAtlasMaterial.map;
  if ('normalMap' in sharedAtlasMaterial) clonedMaterial.normalMap = sharedAtlasMaterial.normalMap;
  if ('emissiveMap' in sharedAtlasMaterial) clonedMaterial.emissiveMap = sharedAtlasMaterial.emissiveMap;

  const controller = applyWastelandMechWeathering(clonedMaterial, options);
  return {
    ...controller,
    sharedTexturesPreserved:
      clonedMaterial.map === sharedAtlasMaterial.map &&
      clonedMaterial.normalMap === sharedAtlasMaterial.normalMap,
    dispose() {
      if (typeof clonedMaterial.dispose === 'function') {
        clonedMaterial.dispose();
      }
    },
  };
}

/**
 * WebGPU TSL 对等四参 Uniform 工厂（与 WebGL2 applyWastelandMechWeathering 100% 参数同源）。
 */
export function createWastelandWeatheringTslUniforms(tslNs, options = {}) {
  if (!tslNs || typeof tslNs.uniform !== 'function') {
    throw new Error('createWastelandWeatheringTslUniforms 需要支持 uniform() 的 three/tsl 命名空间');
  }
  const config = createWastelandWeatheringConfig(options);
  return {
    uDesatStrength: tslNs.uniform(config.desatStrength),
    uGrimeHeight: tslNs.uniform(config.grimeHeight),
    uGrimeColor: tslNs.uniform(config.grimeColor),
    uRimColor: tslNs.uniform(config.rimColor),
    uRimPower: tslNs.uniform(config.rimPower),
    uRimIntensity: tslNs.uniform(config.rimIntensity),
    uHitFlash: tslNs.uniform(config.hitFlash),
    uHitFlashColor: tslNs.uniform(config.hitFlashColor),
    wgslSnippet: WGSL_WASTELAND_WEATHERING_SNIPPET,
  };
}
