// PsoPrewarmRegistry.js — 晚生成原型 PSO 预热清单 + 32×32 HDR/阴影微绘制落盘 + 运行期 Shader 重编守卫（FTEngine v0.7.2.0 · <=280L）。
// 职责：
//   1. 解决动态后生成物体（Boss/刀光/Instanced 增援/双面/Dither）战斗首帧 PSO 编译卡顿；
//   2. 在 Loading 期间对 32×32 HalfFloat HDR 离屏 RT（+ 可选阴影通道）真实执行 1 帧微绘制，迫使 ANGLE/D3D12/Vulkan 生成并缓存硬件 PSO，完后立即释放临时 RT（4 轮 +0/+0）；
//   3. 运行期 Shader 重编守卫（createProgramRecompileGuard）：监测 renderer.info.programs.length 突变，第一时间揪出动态增删灯光/改雾宏导致的整场重编译。

import { upgradeMaterialToFtPbr } from '../pbr/FtPbrMaterialAdapter.js';
import { createStandaloneFtPbrMaterial } from '../pbr/FtPbrStandaloneMaterial.js';
import { FT_PBR_VARIANT_CATALOG } from '../pbr/FtPbrVariantMatrix.js';

export const BUILTIN_PSO_ARCHETYPES = Object.freeze([
  'ft_pbr_standalone_zero_macro',
  'ft_pbr_static',
  'ft_pbr_double_sided',
  'ft_pbr_instanced',
  'ft_pbr_dither_opaque',
]);

export const STANDALONE_6_PSO_ARCHETYPES = Object.freeze(FT_PBR_VARIANT_CATALOG.map((v) => v.variantKey));

function attachDummySkinAttrs(geo, THREE) {
  const count = geo?.attributes?.position?.count || 0;
  if (!count || typeof geo.setAttribute !== 'function' || typeof THREE?.BufferAttribute !== 'function') return;
  const idx = new Float32Array(count * 4);
  const wgt = new Float32Array(count * 4);
  for (let i = 0; i < count; i += 1) wgt[i * 4] = 1.0;
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(wgt, 4));
}

function createStandalone6VariantFactories() {
  const map = new Map();
  for (const v of FT_PBR_VARIANT_CATALOG) {
    map.set(v.variantKey, (THREE) => {
      const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
      if (v.vertexDriver === 'gpu_anim_tex') attachDummySkinAttrs(geo, THREE);
      const wrapped = createStandaloneFtPbrMaterial({
        THREE, color: 0xcccccc, vertexDriver: v.vertexDriver, alphaMode: v.alphaMode,
        alphaCutout: v.hasDiscard ? 0.5 : 0.0,
      });
      const mesh = v.vertexDriver === 'instanced' && typeof THREE.InstancedMesh === 'function'
        ? new THREE.InstancedMesh(geo, wrapped.material, 1)
        : new THREE.Mesh(geo, wrapped.material);
      return { mesh, geometries: [geo], materials: [wrapped.material] };
    });
  }
  return map;
}

function createDefaultArchetypeFactories() {
  const map = new Map();
  map.set('ft_pbr_standalone_zero_macro', (THREE) => {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const wrapped = createStandaloneFtPbrMaterial({ THREE, color: 0xcccccc });
    const mesh = new THREE.Mesh(geo, wrapped.material);
    return { mesh, geometries: [geo], materials: [wrapped.material] };
  });
  map.set('ft_pbr_static', (THREE) => {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const srcMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.5, metalness: 0.2 });
    const upgraded = upgradeMaterialToFtPbr(srcMat, { THREE });
    if (upgraded.material !== srcMat) srcMat.dispose?.();
    const mesh = new THREE.Mesh(geo, upgraded.material);
    return { mesh, geometries: [geo], materials: [upgraded.material] };
  });
  map.set('ft_pbr_double_sided', (THREE) => {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const srcMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide ?? 2 });
    const upgraded = upgradeMaterialToFtPbr(srcMat, { THREE });
    if (upgraded.material !== srcMat) srcMat.dispose?.();
    const mesh = new THREE.Mesh(geo, upgraded.material);
    return { mesh, geometries: [geo], materials: [upgraded.material] };
  });
  map.set('ft_pbr_instanced', (THREE) => {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const srcMat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
    const upgraded = upgradeMaterialToFtPbr(srcMat, { THREE });
    if (upgraded.material !== srcMat) srcMat.dispose?.();
    const mesh = typeof THREE.InstancedMesh === 'function'
      ? new THREE.InstancedMesh(geo, upgraded.material, 1)
      : new THREE.Mesh(geo, upgraded.material);
    return { mesh, geometries: [geo], materials: [upgraded.material] };
  });
  map.set('ft_pbr_dither_opaque', (THREE) => {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const srcMat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
    const upgraded = upgradeMaterialToFtPbr(srcMat, { THREE, ditherOpacity: 0.5 });
    if (upgraded.material !== srcMat) srcMat.dispose?.();
    const mesh = new THREE.Mesh(geo, upgraded.material);
    return { mesh, geometries: [geo], materials: [upgraded.material] };
  });
  return map;
}

/** 创建晚生成物体 PSO 原型注册表（preset='standalone_6_variants' 一键预热全 6 个零宏 FT_PBR 变体，4 轮 +0/+0）。 */
export function createPsoPrewarmRegistry(options = {}) {
  const factories = options.includeBuiltins === false
    ? new Map()
    : options.preset === 'standalone_6_variants'
      ? createStandalone6VariantFactories()
      : createDefaultArchetypeFactories();
  let disposed = false;

  function registerArchetype(id, factoryFn) {
    if (disposed || typeof factoryFn !== 'function') return false;
    const key = String(id || '').trim();
    if (!key) return false;
    factories.set(key, factoryFn);
    return true;
  }

  function unregisterArchetype(id) {
    return factories.delete(String(id || '').trim());
  }

  function listArchetypes() {
    return Array.from(factories.keys());
  }

  /** 将全部原型实例化为极小占位 Mesh 挂载到 scene（frustumCulled=false 强制编译与绘制），返回一键销毁句柄。 */
  function mountWarmupProxies(scene, THREE, { archetypeIds = null, castShadow = true } = {}) {
    if (disposed || !scene || !THREE) {
      return { mountedCount: 0, group: null, dispose() {} };
    }
    const keys = Array.isArray(archetypeIds) && archetypeIds.length > 0
      ? archetypeIds.filter((k) => factories.has(k))
      : Array.from(factories.keys());

    const group = new THREE.Group();
    group.name = 'FT_PSO_PrewarmProxies';
    group.userData = { ...(group.userData || {}), ftEditorHelper: true, ftPsoWarmupGroup: true };

    const ownedGeos = [];
    const ownedMats = [];
    let mountedCount = 0;

    for (let i = 0; i < keys.length; i += 1) {
      const fn = factories.get(keys[i]);
      const built = fn(THREE);
      if (!built?.mesh) continue;
      built.mesh.name = `FT_PSO_Proxy_${keys[i]}`;
      built.mesh.frustumCulled = false;
      built.mesh.castShadow = Boolean(castShadow);
      built.mesh.receiveShadow = true;
      built.mesh.position?.set?.(0, -1000, 0);
      group.add(built.mesh);
      if (Array.isArray(built.geometries)) ownedGeos.push(...built.geometries);
      if (Array.isArray(built.materials)) ownedMats.push(...built.materials);
      mountedCount += 1;
    }

    scene.add(group);
    let handleDisposed = false;
    return {
      mountedCount,
      archetypeIds: keys,
      group,
      dispose() {
        if (handleDisposed) return;
        handleDisposed = true;
        scene.remove(group);
        for (let i = 0; i < ownedGeos.length; i += 1) ownedGeos[i]?.dispose?.();
        for (let i = 0; i < ownedMats.length; i += 1) ownedMats[i]?.dispose?.();
        ownedGeos.length = 0;
        ownedMats.length = 0;
      },
    };
  }

  function dispose() {
    disposed = true;
    factories.clear();
  }

  return {
    registerArchetype,
    unregisterArchetype,
    listArchetypes,
    mountWarmupProxies,
    dispose,
  };
}

/**
 * 真实 32×32 HDR 离屏微绘制预热（强迫 ANGLE/D3D12/Vulkan 生成主通道 + 阴影通道硬件 PSO，完后立刻释放临时 RT）。
 */
export function runPsoMicroDrawWarmup({ renderer, scene, camera, THREE = null, size = 32, includeShadowPass = true } = {}) {
  if (!renderer || !scene || !camera || typeof renderer.render !== 'function') {
    return { executed: false, reason: 'missing_renderer_or_scene', elapsedMs: 0, usedHdrRt: false };
  }
  const nowFn = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
  const t0 = nowFn();
  const prevTarget = typeof renderer.getRenderTarget === 'function' ? renderer.getRenderTarget() : null;
  const prevAutoUpdate = renderer.shadowMap ? renderer.shadowMap.autoUpdate : undefined;

  let microRt = null;
  let usedHdrRt = false;
  try {
    if (THREE && typeof THREE.WebGLRenderTarget === 'function' && typeof renderer.setRenderTarget === 'function') {
      const rtOpts = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
      };
      if (THREE.HalfFloatType !== undefined) {
        rtOpts.type = THREE.HalfFloatType;
        usedHdrRt = true;
      }
      microRt = new THREE.WebGLRenderTarget(size, size, rtOpts);
      if (typeof THREE.DepthTexture === 'function') {
        microRt.depthTexture = new THREE.DepthTexture(size, size);
      }
      renderer.setRenderTarget(microRt);
    }
    if (includeShadowPass && renderer.shadowMap?.enabled) {
      renderer.shadowMap.needsUpdate = true;
    }
    renderer.render(scene, camera);
  } finally {
    if (typeof renderer.setRenderTarget === 'function') {
      renderer.setRenderTarget(prevTarget);
    }
    if (prevAutoUpdate !== undefined && renderer.shadowMap) {
      renderer.shadowMap.autoUpdate = prevAutoUpdate;
    }
    if (microRt) {
      microRt.depthTexture?.dispose?.();
      microRt.dispose?.();
      microRt = null;
    }
  }

  return {
    executed: true,
    usedHdrRt,
    shadowPassWarmed: Boolean(includeShadowPass && renderer.shadowMap?.enabled),
    elapsedMs: Math.max(0, nowFn() - t0),
  };
}

/**
 * 运行期 Shader 重编译稳定性守卫（监测 renderer.info.programs.length 突变，防运行期动态增删光源/切雾宏导致整场卡顿）。
 */
export function createProgramRecompileGuard({ renderer = null, onRecompileWarning = null } = {}) {
  const readCount = () => (Array.isArray(renderer?.info?.programs) ? renderer.info.programs.length : 0);
  let baselinePrograms = readCount();
  let peakPrograms = baselinePrograms;
  let warningCount = 0;
  let lastWarning = null;

  function snapshotBaseline() {
    baselinePrograms = readCount();
    peakPrograms = Math.max(peakPrograms, baselinePrograms);
    return baselinePrograms;
  }

  function checkStability(contextLabel = 'runtime') {
    const currentPrograms = readCount();
    const recompileDelta = Math.max(0, currentPrograms - baselinePrograms);
    const stable = recompileDelta === 0;
    if (currentPrograms > peakPrograms) {
      const added = currentPrograms - peakPrograms;
      peakPrograms = currentPrograms;
      warningCount += 1;
      lastWarning = `[FTEngine PSO Guard] Detected +${added} runtime shader recompile(s) during "${contextLabel}" (baseline=${baselinePrograms} -> now=${currentPrograms}). Avoid adding/removing lights or mutating Three.js #define macros at runtime; use fixed light slots (intensity=0) or Standalone Zero-Macro FT_PBR.`;
      if (typeof onRecompileWarning === 'function') {
        onRecompileWarning({ contextLabel, baselinePrograms, currentPrograms, added, recompileDelta, message: lastWarning });
      }
    }
    return { baselinePrograms, currentPrograms, peakPrograms, recompileDelta, stable, warningCount, lastWarning };
  }

  return {
    snapshotBaseline,
    checkStability,
    getStats: () => ({ baselinePrograms, currentPrograms: readCount(), peakPrograms, recompileDelta: Math.max(0, readCount() - baselinePrograms), warningCount, lastWarning }),
  };
}
