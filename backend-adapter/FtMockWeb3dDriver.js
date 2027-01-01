// FtMockWeb3dDriver.js — Driver #2：零依赖纯 JS 实现 IFtWeb3dBackendDriver（证明上层引擎可彻底脱离 Three.js · <=200L）。

import {
  FT_COLOR_SPACES, FT_MATERIAL_SIDES, FT_SHADOW_MAP_TYPES, FT_TONE_MAPPINGS, FT_WEB3D_CONTRACT_VERSION,
  normalizeColorSpace, normalizeShadowMapType, normalizeToneMapping,
} from './FtWeb3dBackendContract.js';
import { createMockColor, createMockMat4, createMockMathFactory, createMockVec3 } from './FtMockMathPrimitives.js';

/** 创建零外部依赖的纯 JS Mock 3D 驱动，内置资源台账追踪用于自动化验证显存 +0/+0 无泄与框架替换一致性。 */
export function createFtMockWeb3dDriver({
  driverVersion = '1.0.0-mock',
  supportsWebGpu = true,
  maxTextureDimension2D = 4096,
} = {}) {
  let nextResourceId = 1, createdCount = 0, disposedCount = 0;
  const activeResources = new Map();
  const math = createMockMathFactory();

  function trackResource(kind, payload) {
    const id = nextResourceId++;
    const resource = Object.assign(payload, {
      __ftResourceId: id, __ftKind: kind, __ftDisposed: false,
      dispose() {
        if (resource.__ftDisposed) return false;
        resource.__ftDisposed = true;
        activeResources.delete(id);
        disposedCount += 1;
        return true;
      },
    });
    activeResources.set(id, kind);
    createdCount += 1;
    return resource;
  }

  function createRenderer(options = {}) {
    const renderer = trackResource('renderer', {
      outputColorSpace: normalizeColorSpace(options.outputColorSpace, FT_COLOR_SPACES.SRGB),
      toneMapping: normalizeToneMapping(options.toneMapping, FT_TONE_MAPPINGS.ACES_FILMIC),
      toneMappingExposure: Number.isFinite(options.toneMappingExposure) ? Number(options.toneMappingExposure) : 1.0,
      shadowMap: { enabled: Boolean(options.shadowMap?.enabled), type: normalizeShadowMapType(options.shadowMap?.type, FT_SHADOW_MAP_TYPES.PCF_SOFT), autoUpdate: true },
      pixelRatio: Number.isFinite(options.pixelRatio) ? Number(options.pixelRatio) : 1,
      width: options.width || 1280, height: options.height || 720,
      setPixelRatio(ratio) { renderer.pixelRatio = Number(ratio) || 1; },
      setSize(width, height) { renderer.width = width; renderer.height = height; },
      render() {},
    });
    return renderer;
  }

  function setOutputColorSpace(renderer, colorSpace = FT_COLOR_SPACES.SRGB) {
    const normalized = normalizeColorSpace(colorSpace, FT_COLOR_SPACES.SRGB);
    if (renderer) renderer.outputColorSpace = normalized;
    return normalized;
  }

  function setToneMapping(renderer, mode = FT_TONE_MAPPINGS.ACES_FILMIC, exposure = undefined) {
    const normalized = normalizeToneMapping(mode, FT_TONE_MAPPINGS.ACES_FILMIC);
    if (renderer) { renderer.toneMapping = normalized; if (Number.isFinite(exposure)) renderer.toneMappingExposure = Number(exposure); }
    return normalized;
  }

  function configureShadowMap(renderer, shadowOptions = {}) {
    if (!renderer || !renderer.shadowMap) return false;
    renderer.shadowMap.enabled = shadowOptions.enabled !== false;
    renderer.shadowMap.type = normalizeShadowMapType(shadowOptions.type, FT_SHADOW_MAP_TYPES.PCF_SOFT);
    if (shadowOptions.autoUpdate !== undefined) renderer.shadowMap.autoUpdate = Boolean(shadowOptions.autoUpdate);
    return true;
  }

  const createDataTexture = (opts = {}) => trackResource('data_texture', {
    data: opts.data || null, width: opts.width || 1, height: opts.height || 1,
    format: opts.format || 'rgba', type: opts.type || 'unsigned_byte',
    colorSpace: normalizeColorSpace(opts.colorSpace, FT_COLOR_SPACES.NONE), needsUpdate: true,
  });

  const createDataArrayTexture = (opts = {}) => trackResource('data_array_texture', {
    data: opts.data || null, width: opts.width || 1, height: opts.height || 1, depth: opts.depth || 1,
    format: opts.format || 'rgba', type: opts.type || 'unsigned_byte',
    colorSpace: normalizeColorSpace(opts.colorSpace, FT_COLOR_SPACES.NONE), needsUpdate: true,
  });

  const createCompressedTexture = (opts = {}) => trackResource('compressed_texture', {
    mipmaps: opts.mipmaps || [], width: opts.width || 1, height: opts.height || 1,
    internalFormat: opts.internalFormat || opts.format || 'rgba',
    colorSpace: normalizeColorSpace(opts.colorSpace, FT_COLOR_SPACES.NONE), needsUpdate: true,
  });

  function createRenderTarget(options = {}) {
    const colorTexture = trackResource('rt_texture', { width: options.width || 1, height: options.height || 1, colorSpace: normalizeColorSpace(options.colorSpace, FT_COLOR_SPACES.LINEAR) });
    const depthTexture = options.depthTexture ? trackResource('depth_texture', { width: options.width || 1, height: options.height || 1 }) : null;
    const rt = trackResource('render_target', { width: options.width || 1, height: options.height || 1, samples: options.samples || 0, count: options.count || 1, texture: colorTexture, depthTexture });
    const baseDispose = rt.dispose;
    rt.dispose = () => { const ok = baseDispose(); colorTexture.dispose(); return ok; };
    return rt;
  }

  function setTextureColorSpace(texture, colorSpace = FT_COLOR_SPACES.NONE) {
    const normalized = normalizeColorSpace(colorSpace, FT_COLOR_SPACES.NONE);
    if (texture) texture.colorSpace = normalized;
    return normalized;
  }

  function createShaderMaterial(options = {}) {
    return trackResource('shader_material', {
      vertexShader: options.vertexShader || '', fragmentShader: options.fragmentShader || '',
      uniforms: { ...(options.uniforms || {}) }, transparent: Boolean(options.transparent),
      depthWrite: options.depthWrite !== false, depthTest: options.depthTest !== false,
      side: options.side || FT_MATERIAL_SIDES.FRONT, glsl3: Boolean(options.glsl3), needsUpdate: true,
    });
  }

  function createPbrMaterial(options = {}) {
    return trackResource('pbr_material', {
      color: createMockColor(options.color ?? 0xffffff), roughness: options.roughness ?? 0.5, metalness: options.metalness ?? 0,
      transparent: Boolean(options.transparent), opacity: options.opacity ?? 1, side: options.side || FT_MATERIAL_SIDES.FRONT,
      map: options.map || null, normalMap: options.normalMap || null, needsUpdate: true,
    });
  }

  function patchMaterialShader(material, hookSpec = {}) {
    if (!material) return material;
    const previousCompile = typeof material.onBeforeCompile === 'function' ? material.onBeforeCompile : null;
    material.onBeforeCompile = (shader, renderer) => {
      if (previousCompile) previousCompile(shader, renderer);
      if (hookSpec.uniforms && shader?.uniforms) Object.assign(shader.uniforms, hookSpec.uniforms);
      for (const [field, patches] of [['vertexShader', hookSpec.vertexPatches], ['fragmentShader', hookSpec.fragmentPatches]]) {
        if (!Array.isArray(patches) || typeof shader?.[field] !== 'string') continue;
        for (const patch of patches) {
          const anchorToken = patch.anchor.startsWith('#include') ? patch.anchor : `#include <${patch.anchor}>`;
          if (!shader[field].includes(anchorToken)) continue;
          shader[field] = patch.mode === 'replace' ? shader[field].replace(anchorToken, patch.code)
            : patch.mode === 'before' ? shader[field].replace(anchorToken, `${patch.code}\n${anchorToken}`)
            : shader[field].replace(anchorToken, `${anchorToken}\n${patch.code}`);
        }
      }
      if (typeof hookSpec.onCompile === 'function') hookSpec.onCompile(shader, renderer);
    };
    if (hookSpec.cacheKey) material.customProgramCacheKey = () => String(hookSpec.cacheKey);
    material.needsUpdate = true;
    return material;
  }

  function createBufferGeometry(options = {}) {
    const attributes = {};
    if (options.attributes) {
      for (const [key, spec] of Object.entries(options.attributes)) attributes[key] = { ...spec };
    }
    return trackResource('buffer_geometry', {
      attributes, index: options.index || null,
      setAttribute(name, attribute) { attributes[name] = attribute; },
      getAttribute(name) { return attributes[name]; },
      setIndex(indices) { this.index = indices; },
    });
  }

  function createSceneNode(kind, extra = {}) {
    const node = {
      __ftKind: kind, name: extra.name || '', visible: true, children: [],
      position: createMockVec3(), rotation: { x: 0, y: 0, z: 0, order: 'XYZ' }, scale: createMockVec3(1, 1, 1),
      matrixWorld: createMockMat4(),
      add(child) { if (child) node.children.push(child); return node; },
      remove(child) { node.children = node.children.filter((item) => item !== child); return node; },
      ...extra,
    };
    return node;
  }

  function disposeResource(resource, { disposeChildren = false } = {}) {
    if (!resource || typeof resource !== 'object') return false;
    let disposedAny = typeof resource.dispose === 'function' ? Boolean(resource.dispose()) : false;
    if (resource.texture?.dispose) disposedAny = Boolean(resource.texture.dispose()) || disposedAny;
    if (resource.depthTexture?.dispose) disposedAny = Boolean(resource.depthTexture.dispose()) || disposedAny;
    if (disposeChildren && resource.geometry?.dispose) disposedAny = Boolean(resource.geometry.dispose()) || disposedAny;
    if (disposeChildren && resource.material?.dispose) disposedAny = Boolean(resource.material.dispose()) || disposedAny;
    return disposedAny;
  }

  return Object.freeze({
    createRenderer, setOutputColorSpace, setToneMapping, configureShadowMap,
    disposeRenderer: (renderer) => Boolean(renderer && typeof renderer.dispose === 'function' && renderer.dispose()),
    createDataTexture, createDataArrayTexture, createCompressedTexture, createRenderTarget, setTextureColorSpace,
    createShaderMaterial, createPbrMaterial, patchMaterialShader, createBufferGeometry,
    createMesh: (geometry, material, name = '') => createSceneNode('mesh', { geometry, material, name }),
    createInstancedMesh: (geometry, material, count = 1, name = '') => trackResource('instanced_mesh', createSceneNode('instanced_mesh', { geometry, material, count, name })),
    createGroup: (name = '') => createSceneNode('group', { name }),
    createPerspectiveCamera: ({ fov = 55, aspect = 16 / 9, near = 0.1, far = 2000 } = {}) => createSceneNode('perspective_camera', { fov, aspect, near, far, updateProjectionMatrix() {} }),
    createOrthographicCamera: ({ left = -10, right = 10, top = 10, bottom = -10, near = 0.1, far = 1000 } = {}) => createSceneNode('orthographic_camera', { left, right, top, bottom, near, far, updateProjectionMatrix() {} }),
    disposeResource, math,
    capabilities: () => Object.freeze({ contractVersion: FT_WEB3D_CONTRACT_VERSION, driverName: 'mock', driverVersion, supportsWebGpu: Boolean(supportsWebGpu), maxTextureDimension2D }),
    getResourceLedger: () => ({ created: createdCount, disposed: disposedCount, active: activeResources.size }),
  });
}
