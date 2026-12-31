// AssetResourceDisposer.js — L1 核心纯无耦合子单元：跨对象图递归资源销毁与标签规范化（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零 Three.js 硬依赖、零反向导入父模块；
//   2. 通过鸭子类型安全递归回收 geometry / material / texture / AudioBuffer / ImageBitmap / 自定义 dispose()；
//   3. 支持预分配 outStats 槽原地覆写，避免高频卸载路径产生临时统计对象。

export const MATERIAL_TEXTURE_SLOTS = Object.freeze([
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'bumpMap',
  'envMap',
  'lightMap',
  'specularMap',
  'displacementMap',
  'clearcoatMap',
  'sheenColorMap',
]);

/**
 * 规范化资产标签集合（去重、去空、保序），支持单字符串、数组或 Set。
 * @param {string | string[] | Set<string> | null | undefined} rawTags
 * @returns {string[]}
 */
export function normalizeAssetTags(rawTags) {
  if (rawTags == null) return [];
  const source =
    typeof rawTags === 'string'
      ? [rawTags]
      : Array.isArray(rawTags)
        ? rawTags
        : rawTags instanceof Set
          ? Array.from(rawTags)
          : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < source.length; i += 1) {
    const t = String(source[i] ?? '').trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/**
 * 创建预分配销毁统计槽。
 */
export function createDisposeStatsSlot() {
  return {
    disposedCount: 0,
    geometriesDisposed: 0,
    materialsDisposed: 0,
    texturesDisposed: 0,
    audioDisposed: 0,
    customDisposed: 0,
  };
}

/**
 * 重置销毁统计槽（原地清零）。
 */
export function resetDisposeStatsSlot(slot) {
  slot.disposedCount = 0;
  slot.geometriesDisposed = 0;
  slot.materialsDisposed = 0;
  slot.texturesDisposed = 0;
  slot.audioDisposed = 0;
  slot.customDisposed = 0;
  return slot;
}

function disposeWithOptionalBackend(target, backendAdapter) {
  if (backendAdapter && typeof backendAdapter.disposeResource === 'function') {
    return Boolean(backendAdapter.disposeResource(target));
  }
  if (target && typeof target.dispose === 'function') {
    target.dispose();
    return true;
  }
  return false;
}

function disposeSingleMaterial(mat, visited, stats, backendAdapter) {
  if (!mat || typeof mat !== 'object' || visited.has(mat)) return;
  visited.add(mat);
  for (let i = 0; i < MATERIAL_TEXTURE_SLOTS.length; i += 1) {
    const tex = mat[MATERIAL_TEXTURE_SLOTS[i]];
    if (tex && typeof tex === 'object' && !visited.has(tex)) {
      visited.add(tex);
      if (disposeWithOptionalBackend(tex, backendAdapter)) {
        stats.texturesDisposed += 1;
        stats.disposedCount += 1;
      }
    }
  }
  // R1-DEF-10：递归释放 ShaderMaterial.uniforms 中的自定义 Texture / DataTexture / WebGLRenderTarget
  if (mat.uniforms && typeof mat.uniforms === 'object') {
    for (const u of Object.values(mat.uniforms)) {
      const val = u?.value;
      if (!val || typeof val !== 'object') continue;
      const list = Array.isArray(val) ? val : [val];
      for (let j = 0; j < list.length; j += 1) {
        const item = list[j];
        if (
          item &&
          typeof item === 'object' &&
          !visited.has(item) &&
          (item.isTexture || item.isWebGLRenderTarget) &&
          (typeof item.dispose === 'function' || typeof backendAdapter?.disposeResource === 'function')
        ) {
          visited.add(item);
          if (disposeWithOptionalBackend(item, backendAdapter)) {
            stats.texturesDisposed += 1;
            stats.disposedCount += 1;
          }
        }
      }
    }
  }
  if (disposeWithOptionalBackend(mat, backendAdapter)) {
    stats.materialsDisposed += 1;
    stats.disposedCount += 1;
  }
}

function walkAndDispose(node, visited, stats, backendAdapter) {
  if (!node || typeof node !== 'object' || visited.has(node)) return;
  visited.add(node);

  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      walkAndDispose(node[i], visited, stats, backendAdapter);
    }
    return;
  }

  // Three.js / GLTF 常见外包装：{ scene, scenes, animations, textures, ... }
  if (node.scene && typeof node.scene === 'object') {
    walkAndDispose(node.scene, visited, stats, backendAdapter);
  }
  if (Array.isArray(node.scenes)) {
    for (let i = 0; i < node.scenes.length; i += 1) {
      walkAndDispose(node.scenes[i], visited, stats, backendAdapter);
    }
  }

  // Geometry
  if (node.geometry && typeof node.geometry === 'object' && !visited.has(node.geometry)) {
    visited.add(node.geometry);
    if (disposeWithOptionalBackend(node.geometry, backendAdapter)) {
      stats.geometriesDisposed += 1;
      stats.disposedCount += 1;
    }
  }

  // Material（单材质或材质数组）
  if (node.material) {
    if (Array.isArray(node.material)) {
      for (let i = 0; i < node.material.length; i += 1) {
        disposeSingleMaterial(node.material[i], visited, stats, backendAdapter);
      }
    } else {
      disposeSingleMaterial(node.material, visited, stats, backendAdapter);
    }
  }

  // 独立纹理 / RenderTarget / SkinnedMesh 骨骼纹理
  if (node.texture && typeof node.texture === 'object' && !visited.has(node.texture)) {
    visited.add(node.texture);
    if (disposeWithOptionalBackend(node.texture, backendAdapter)) {
      stats.texturesDisposed += 1;
      stats.disposedCount += 1;
    }
  }
  const boneTex = node.skeleton?.boneTexture;
  if (boneTex && typeof boneTex === 'object' && !visited.has(boneTex)) {
    visited.add(boneTex);
    if (disposeWithOptionalBackend(boneTex, backendAdapter)) {
      stats.texturesDisposed += 1;
      stats.disposedCount += 1;
    }
  }

  // 子节点递归（兼容 children 数组）
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i += 1) {
      walkAndDispose(node.children[i], visited, stats, backendAdapter);
    }
  }

  // AudioBuffer / 音频载体清理（浏览器 AudioBuffer 无 dispose，但可带自定义 dispose/release）
  const isAudioLike =
    Boolean(node.isAudioBuffer) ||
    (typeof node.sampleRate === 'number' &&
      typeof node.numberOfChannels === 'number' &&
      typeof node.getChannelData === 'function');
  if (isAudioLike) {
    disposeWithOptionalBackend(node, backendAdapter);
    stats.audioDisposed += 1;
    stats.disposedCount += 1;
    return;
  }

  // 自身为 Texture / BufferGeometry / Material / RenderTarget / 自定义对象
  if (typeof node.dispose === 'function') {
    disposeWithOptionalBackend(node, backendAdapter);
    if (node.isBufferGeometry || node.isGeometry) {
      stats.geometriesDisposed += 1;
    } else if (node.isMaterial) {
      stats.materialsDisposed += 1;
    } else if (node.isTexture || node.isWebGLRenderTarget) {
      stats.texturesDisposed += 1;
    } else {
      stats.customDisposed += 1;
    }
    stats.disposedCount += 1;
    return;
  }

  // ImageBitmap / AudioContext 等 close() 接口
  if (typeof node.close === 'function') {
    try {
      node.close();
      stats.customDisposed += 1;
      stats.disposedCount += 1;
    } catch (closeError) {
      // 某些运行期已关闭的 ImageBitmap/AudioContext 重复 close 可能抛错，安全跳过
      void closeError;
    }
  }
}

/**
 * 安全递归销毁单个资产对象（防环、防二次释放、兼容跨框架后端驱动、Three.js 对象图与纯 JS 模拟句柄）。
 * @param {any} resource
 * @param {object | null} [outStats]
 * @param {object | null} [backendAdapter]
 */
export function disposeAssetResource(resource, outStats = null, backendAdapter = null) {
  const stats = outStats ? resetDisposeStatsSlot(outStats) : createDisposeStatsSlot();
  if (!resource || typeof resource !== 'object') return stats;
  const visited = new Set();
  walkAndDispose(resource, visited, stats, backendAdapter);
  return stats;
}

/**
 * 累加两次销毁统计结果至目标总账对象（零分配原地累加）。
 */
export function accumulateDisposeStats(target, delta) {
  target.disposedCount += delta.disposedCount;
  target.geometriesDisposed += delta.geometriesDisposed;
  target.materialsDisposed += delta.materialsDisposed;
  target.texturesDisposed += delta.texturesDisposed;
  target.audioDisposed += delta.audioDisposed;
  target.customDisposed += delta.customDisposed;
  return target;
}

/**
 * 估算资产显存/内存占用（字节），用于 AssetManager 与 GpuResourceLifecycleContract 总账统计。
 * @param {any} resource
 * @returns {number}
 */
export function estimateResourceVramBytes(resource) {
  if (!resource || typeof resource !== 'object') return 0;
  if (typeof resource.vramBytes === 'number' && Number.isFinite(resource.vramBytes) && resource.vramBytes > 0) {
    return Math.trunc(resource.vramBytes);
  }
  let bytes = 0;
  const img = resource.image;
  if (img && typeof img.width === 'number' && typeof img.height === 'number') {
    bytes += Math.max(0, Math.trunc(img.width * img.height * 4));
  }
  const posArr = resource.attributes?.position?.array ?? resource.geometry?.attributes?.position?.array;
  if (posArr && typeof posArr.byteLength === 'number') {
    bytes += posArr.byteLength;
  }
  return bytes;
}
