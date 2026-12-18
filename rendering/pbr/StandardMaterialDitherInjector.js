// StandardMaterialDitherInjector.js — L2 渲染域共享图集独立材质壳 IGN 屏门 Dither 注入器（FTEngine v0.1.2.0 Stage R3A）。
// 将双游戏重复维护的「共享图集独立材质壳 + onBeforeCompile + depthWrite=true + textures +0」沉淀为引擎标准组件：
//   1. 严格使用 Interleaved Gradient Noise (IGN) 数学计算，0 额外纹理槽（textures +0）；
//   2. 强制保持 depthWrite = true 与 transparent = false，彻底根治透明排序错乱与半透明脏写；
//   3. 独立材质壳隔离每个角色的 uFtDitherOpacity uniform，共享底层 Albedo/ORM/Normal 图集零显存暴涨、零跨角色串透。

import { clamp01 } from '../../core/NumericGuards.js';
import {
  GLSL300_COMMON_IGN_SNIPPET,
  evaluateIgnNoiseCpu,
} from '../common/ShaderLibTools.js';

/**
 * CPU 同源 Interleaved Gradient Noise（统一委托至 ShaderLibTools.evaluateIgnNoiseCpu 单源）。
 */
export function evaluateInterleavedGradientNoise(pixelX, pixelY) {
  return evaluateIgnNoiseCpu(pixelX, pixelY);
}

/**
 * 判定给定屏幕像素在指定不透明度下是否应被 IGN 屏门 Dither 丢弃（opacity >= 0.999 严格不丢弃，<= 0.001 全丢弃）。
 */
export function evaluateIgnScreenDoorDiscard(pixelX, pixelY, opacity = 1.0) {
  const op = clamp01(Number(opacity));
  if (op >= 0.999) return false;
  if (op <= 0.001) return true;
  return evaluateInterleavedGradientNoise(pixelX, pixelY) > op;
}

export const GLSL_IGN_DITHER_UNIFORMS_CHUNK = /* glsl */ `
uniform float uFtDitherOpacity;
uniform float uFtDitherMinOpacity;
${GLSL300_COMMON_IGN_SNIPPET}
float ftInterleavedGradientNoise(vec2 screenPos) {
  return ftIgnNoise(screenPos);
}
`;

export const GLSL_IGN_DITHER_DISCARD_CHUNK = /* glsl */ `
#include <dithering_fragment>
if (uFtDitherOpacity < 0.999) {
  float ftEffOpacity = max(uFtDitherOpacity, uFtDitherMinOpacity);
  float ftIgn = ftInterleavedGradientNoise(gl_FragCoord.xy);
  if (ftIgn > ftEffOpacity) discard;
}
`;

/**
 * 向 Three.js MeshStandardMaterial / MeshPhysicalMaterial 注入零纹理槽 IGN 屏门 Dither（depthWrite=true, textures +0）。
 */
export function injectIgnScreenDoorDither(
  material,
  { initialOpacity = 1.0, minOpacity = 0.08, programCacheSuffix = 'ft_ign_dither_v1' } = {}
) {
  if (!material || typeof material !== 'object') {
    throw new Error('injectIgnScreenDoorDither 需要有效的材质对象');
  }

  // 硬锁死 depthWrite=true 与 transparent=false，杜绝排序伪影与半透明糊灰
  material.depthWrite = true;
  material.transparent = false;
  material.userData = material.userData || {};

  // ENG-V065-02 双向防重入守卫：若材质已受 FT_PBR 管理或已注入 IGN Dither，直接复用其统一 Uniform 槽，严禁二次包裹 onBeforeCompile！
  const existingUniforms = (material.userData.ftPbrManaged === true && material.userData.ftPbrUniforms?.uFtDitherOpacity)
    ? {
        uFtDitherOpacity: material.userData.ftPbrUniforms.uFtDitherOpacity,
        uFtDitherMinOpacity: material.userData.ftPbrUniforms.uFtDitherMinOpacity || { value: clamp01(Number(minOpacity)) },
      }
    : (material.userData.ftIgnDither?.injected === true && material.userData.ftIgnDither?.uniforms?.uFtDitherOpacity
        ? material.userData.ftIgnDither.uniforms
        : null);

  if (existingUniforms) {
    existingUniforms.uFtDitherOpacity.value = clamp01(Number(initialOpacity));
    if (existingUniforms.uFtDitherMinOpacity) {
      existingUniforms.uFtDitherMinOpacity.value = clamp01(Number(minOpacity));
    }
    const existingHandle = material.userData.ftIgnDither && material.userData.ftIgnDither.uniforms === existingUniforms
      ? material.userData.ftIgnDither
      : {
          injected: true,
          reusedExistingPbrUniforms: Boolean(material.userData.ftPbrManaged),
          extraTextureSlots: 0,
          depthWriteLocked: true,
          uniforms: existingUniforms,
          setOpacity(nextOpacity) {
            existingUniforms.uFtDitherOpacity.value = clamp01(Number(nextOpacity));
            return existingUniforms.uFtDitherOpacity.value;
          },
          getOpacity() {
            return existingUniforms.uFtDitherOpacity.value;
          },
        };
    material.userData.ftIgnDither = existingHandle;
    return {
      material,
      uniforms: existingUniforms,
      extraTextureSlots: 0,
      depthWrite: material.depthWrite,
      reusedExistingHook: true,
      setOpacity: existingHandle.setOpacity,
      getOpacity: existingHandle.getOpacity,
    };
  }

  const uniformState = {
    uFtDitherOpacity: { value: clamp01(Number(initialOpacity)) },
    uFtDitherMinOpacity: { value: clamp01(Number(minOpacity)) },
  };

  const prevOnBeforeCompile = typeof material.onBeforeCompile === 'function' ? material.onBeforeCompile : null;
  const prevCacheKey = typeof material.customProgramCacheKey === 'function' ? material.customProgramCacheKey.bind(material) : null;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) prevOnBeforeCompile(shader, renderer);
    shader.uniforms = shader.uniforms || {};
    shader.uniforms.uFtDitherOpacity = uniformState.uFtDitherOpacity;
    shader.uniforms.uFtDitherMinOpacity = uniformState.uFtDitherMinOpacity;
    if (typeof shader.fragmentShader === 'string') {
      const frag = shader.fragmentShader;
      const alreadyHasDitherDecl =
        frag.includes('ftInterleavedGradientNoise') ||
        frag.includes('uFtDitherOpacity') ||
        frag.includes('ftIgnNoise');
      if (!alreadyHasDitherDecl) {
        shader.fragmentShader = frag
          .replace('#include <common>', `#include <common>\n${GLSL_IGN_DITHER_UNIFORMS_CHUNK}`)
          .replace('#include <dithering_fragment>', GLSL_IGN_DITHER_DISCARD_CHUNK);
      }
    }
  };

  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? String(prevCacheKey()) : 'std';
    return `${base}:${programCacheSuffix}`;
  };

  material.userData = material.userData || {};
  material.userData.ftIgnDither = {
    injected: true,
    extraTextureSlots: 0,
    depthWriteLocked: true,
    uniforms: uniformState,
    setOpacity(nextOpacity) {
      uniformState.uFtDitherOpacity.value = clamp01(Number(nextOpacity));
      return uniformState.uFtDitherOpacity.value;
    },
    getOpacity() {
      return uniformState.uFtDitherOpacity.value;
    },
  };

  return {
    material,
    uniforms: uniformState,
    extraTextureSlots: 0,
    depthWrite: material.depthWrite,
    setOpacity: material.userData.ftIgnDither.setOpacity,
    getOpacity: material.userData.ftIgnDither.getOpacity,
  };
}

/**
 * 为共享图集模型克隆「独立材质壳」（复用原图集引用 textures +0，隔离单个角色 uFtDitherOpacity 防跨单位串透）。
 */
export function createDitheredStandardMaterialShell(baseMaterial, options = {}) {
  if (!baseMaterial || typeof baseMaterial !== 'object') {
    throw new Error('createDitheredStandardMaterialShell 需要有效的共享基础材质');
  }
  // 浅克隆材质壳并严格共享全部纹理引用（map / normalMap / roughnessMap / metalnessMap / aoMap -> textures +0）
  const shell = typeof baseMaterial.clone === 'function' ? baseMaterial.clone() : { ...baseMaterial };
  const sharedTexKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap'];
  for (let i = 0; i < sharedTexKeys.length; i += 1) {
    const k = sharedTexKeys[i];
    if (baseMaterial[k] !== undefined) shell[k] = baseMaterial[k];
  }
  const injected = injectIgnScreenDoorDither(shell, options);
  return {
    ...injected,
    sharesAtlasTexturesWithBase: sharedTexKeys.every((k) => shell[k] === baseMaterial[k]),
    dispose() {
      // 仅释放独立壳本身，严禁 dispose 共享底层纹理图集！
      if (typeof shell.dispose === 'function') shell.dispose();
    },
  };
}
