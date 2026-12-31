// FtThreeBackendDriver.js — Driver #1：基于 Three.js r155~r185+ 兼容垫片的 IFtWeb3dBackendDriver 完整实现（<=300L）。

import {
  FT_COLOR_SPACES, FT_MATERIAL_SIDES, FT_SHADOW_MAP_TYPES, FT_TEXTURE_FILTERS,
  FT_TEXTURE_FORMATS, FT_TEXTURE_TYPES, FT_TEXTURE_WRAPS, FT_TONE_MAPPINGS, FT_WEB3D_CONTRACT_VERSION,
} from '../FtWeb3dBackendContract.js';
import {
  applyThreePhysicalLightsCompat, applyThreeRendererColorSpace, applyThreeTextureColorSpace,
  buildThreeRenderTargetOptions, createThreeCompatDiagnostics, disposeThreeObjectSafe,
  patchThreeMaterialShader, resolveThreeFilter, resolveThreeFormat, resolveThreeShadowMapType,
  resolveThreeSide, resolveThreeToneMapping, resolveThreeType, resolveThreeWrap,
} from './FtThreeCompatShim.js';

function applyTextureSampling(texture, options, threeNamespace) {
  texture.minFilter = resolveThreeFilter(options.minFilter || FT_TEXTURE_FILTERS.LINEAR, threeNamespace);
  texture.magFilter = resolveThreeFilter(options.magFilter || FT_TEXTURE_FILTERS.LINEAR, threeNamespace);
  texture.wrapS = resolveThreeWrap(options.wrapS || FT_TEXTURE_WRAPS.CLAMP_TO_EDGE, threeNamespace);
  texture.wrapT = resolveThreeWrap(options.wrapT || FT_TEXTURE_WRAPS.CLAMP_TO_EDGE, threeNamespace);
  if (options.generateMipmaps !== undefined) texture.generateMipmaps = Boolean(options.generateMipmaps);
  if (options.flipY !== undefined) texture.flipY = Boolean(options.flipY);
  if (options.colorSpace !== undefined) applyThreeTextureColorSpace(texture, options.colorSpace, threeNamespace);
  texture.needsUpdate = true;
  return texture;
}

/** 创建 Three.js 后端驱动实例（外部注入 threeNamespace，支持任意 r155~r185+ 构建，零静态强绑）。 */
export function createFtThreeBackendDriver(threeNamespace, options = {}) {
  if (!threeNamespace || typeof threeNamespace !== 'object') {
    throw new Error('[FtThreeBackendDriver] 必须传入有效的 Three.js 命名空间对象');
  }
  const compatDiagnostics = createThreeCompatDiagnostics(threeNamespace);
  const maxTextureDimOverride = Number.isFinite(options.maxTextureDimension2D)
    ? Math.max(256, Math.trunc(options.maxTextureDimension2D))
    : 4096;

  function createRenderer(rendererOptions = {}) {
    const RendererCtor = rendererOptions.preferWebGpu && typeof threeNamespace.WebGPURenderer === 'function'
      ? threeNamespace.WebGPURenderer
      : threeNamespace.WebGLRenderer;
    if (typeof RendererCtor !== 'function') {
      throw new Error('[FtThreeBackendDriver] 当前 Three.js 命名空间缺少 WebGLRenderer 构造器');
    }
    const renderer = new RendererCtor({
      canvas: rendererOptions.canvas,
      antialias: rendererOptions.antialias ?? true,
      alpha: rendererOptions.alpha ?? false,
      powerPreference: rendererOptions.powerPreference || 'high-performance',
      preserveDrawingBuffer: rendererOptions.preserveDrawingBuffer ?? false,
    });
    applyThreePhysicalLightsCompat(renderer, threeNamespace, rendererOptions.usePhysicalLights !== false);
    if (rendererOptions.outputColorSpace) {
      applyThreeRendererColorSpace(renderer, rendererOptions.outputColorSpace, threeNamespace);
    }
    if (rendererOptions.toneMapping) {
      setToneMapping(renderer, rendererOptions.toneMapping, rendererOptions.toneMappingExposure);
    }
    if (rendererOptions.shadowMap) configureShadowMap(renderer, rendererOptions.shadowMap);
    if (Number.isFinite(rendererOptions.pixelRatio) && typeof renderer.setPixelRatio === 'function') {
      renderer.setPixelRatio(rendererOptions.pixelRatio);
    }
    if (Number.isFinite(rendererOptions.width) && Number.isFinite(rendererOptions.height) && typeof renderer.setSize === 'function') {
      renderer.setSize(rendererOptions.width, rendererOptions.height, false);
    }
    return renderer;
  }

  function setOutputColorSpace(renderer, colorSpace = FT_COLOR_SPACES.SRGB) {
    return applyThreeRendererColorSpace(renderer, colorSpace, threeNamespace);
  }

  function setToneMapping(renderer, mode = FT_TONE_MAPPINGS.ACES_FILMIC, exposure = undefined) {
    if (!renderer || typeof renderer !== 'object') return mode;
    renderer.toneMapping = resolveThreeToneMapping(mode, threeNamespace);
    if (Number.isFinite(exposure)) renderer.toneMappingExposure = Number(exposure);
    return mode;
  }

  function configureShadowMap(renderer, shadowOptions = {}) {
    if (!renderer || !renderer.shadowMap) return false;
    renderer.shadowMap.enabled = shadowOptions.enabled !== false;
    renderer.shadowMap.type = resolveThreeShadowMapType(shadowOptions.type || FT_SHADOW_MAP_TYPES.PCF_SOFT, threeNamespace);
    if (shadowOptions.autoUpdate !== undefined) renderer.shadowMap.autoUpdate = Boolean(shadowOptions.autoUpdate);
    return true;
  }

  function disposeRenderer(renderer) {
    if (!renderer || typeof renderer !== 'object') return false;
    if (typeof renderer.dispose === 'function') {
      renderer.dispose();
      return true;
    }
    return false;
  }

  function createDataTexture(texOptions = {}) {
    const format = resolveThreeFormat(texOptions.format || FT_TEXTURE_FORMATS.RGBA, threeNamespace);
    const type = resolveThreeType(texOptions.type || FT_TEXTURE_TYPES.UNSIGNED_BYTE, threeNamespace);
    const texture = new threeNamespace.DataTexture(
      texOptions.data || null,
      texOptions.width || 1,
      texOptions.height || 1,
      format,
      type
    );
    return applyTextureSampling(texture, texOptions, threeNamespace);
  }

  function createDataArrayTexture(texOptions = {}) {
    const TextureCtor = threeNamespace.DataArrayTexture || threeNamespace.DataTexture;
    const texture = new TextureCtor(
      texOptions.data || null,
      texOptions.width || 1,
      texOptions.height || 1,
      texOptions.depth || 1
    );
    texture.format = resolveThreeFormat(texOptions.format || FT_TEXTURE_FORMATS.RGBA, threeNamespace);
    texture.type = resolveThreeType(texOptions.type || FT_TEXTURE_TYPES.UNSIGNED_BYTE, threeNamespace);
    return applyTextureSampling(texture, texOptions, threeNamespace);
  }

  function createCompressedTexture(texOptions = {}) {
    const TextureCtor = threeNamespace.CompressedTexture || threeNamespace.DataTexture;
    const texture = new TextureCtor(
      texOptions.mipmaps || [],
      texOptions.width || 1,
      texOptions.height || 1,
      texOptions.internalFormat ?? resolveThreeFormat(texOptions.format || FT_TEXTURE_FORMATS.RGBA, threeNamespace),
      resolveThreeType(texOptions.type || FT_TEXTURE_TYPES.UNSIGNED_BYTE, threeNamespace)
    );
    return applyTextureSampling(texture, texOptions, threeNamespace);
  }

  function createRenderTarget(rtOptions = {}) {
    const width = Math.max(1, Math.trunc(rtOptions.width || 1));
    const height = Math.max(1, Math.trunc(rtOptions.height || 1));
    const builtOptions = buildThreeRenderTargetOptions({ ...rtOptions, width, height }, threeNamespace);
    const target = new threeNamespace.WebGLRenderTarget(width, height, builtOptions);
    if (rtOptions.colorSpace && target.texture) {
      applyThreeTextureColorSpace(target.texture, rtOptions.colorSpace, threeNamespace);
    }
    return target;
  }

  function setTextureColorSpace(texture, colorSpace = FT_COLOR_SPACES.NONE) {
    return applyThreeTextureColorSpace(texture, colorSpace, threeNamespace);
  }

  function createShaderMaterial(matOptions = {}) {
    const params = {
      vertexShader: matOptions.vertexShader || '',
      fragmentShader: matOptions.fragmentShader || '',
      uniforms: matOptions.uniforms || {},
      transparent: Boolean(matOptions.transparent),
      depthWrite: matOptions.depthWrite !== false,
      depthTest: matOptions.depthTest !== false,
      side: resolveThreeSide(matOptions.side || FT_MATERIAL_SIDES.FRONT, threeNamespace),
    };
    if (matOptions.glsl3 && threeNamespace.GLSL3 !== undefined) params.glslVersion = threeNamespace.GLSL3;
    if (matOptions.defines) params.defines = matOptions.defines;
    const MaterialCtor = matOptions.raw && typeof threeNamespace.RawShaderMaterial === 'function'
      ? threeNamespace.RawShaderMaterial
      : threeNamespace.ShaderMaterial;
    return new MaterialCtor(params);
  }

  function createPbrMaterial(matOptions = {}) {
    const params = {
      color: matOptions.color ?? 0xffffff,
      roughness: matOptions.roughness ?? 0.5,
      metalness: matOptions.metalness ?? 0.0,
      transparent: Boolean(matOptions.transparent),
      opacity: matOptions.opacity ?? 1.0,
      side: resolveThreeSide(matOptions.side || FT_MATERIAL_SIDES.FRONT, threeNamespace),
      depthWrite: matOptions.depthWrite !== false,
    };
    if (matOptions.map) params.map = matOptions.map;
    if (matOptions.normalMap) params.normalMap = matOptions.normalMap;
    if (matOptions.emissive !== undefined) params.emissive = matOptions.emissive;
    if (matOptions.emissiveIntensity !== undefined) params.emissiveIntensity = matOptions.emissiveIntensity;
    return new threeNamespace.MeshStandardMaterial(params);
  }

  function patchMaterialShader(material, hookSpec = {}) {
    return patchThreeMaterialShader(material, hookSpec);
  }

  function createBufferGeometry(geoOptions = {}) {
    const geometry = new threeNamespace.BufferGeometry();
    if (geoOptions.attributes && typeof geometry.setAttribute === 'function') {
      const entries = Object.entries(geoOptions.attributes);
      for (let index = 0; index < entries.length; index += 1) {
        const [attrName, attrSpec] = entries[index];
        if (!attrSpec || !attrSpec.array) continue;
        const AttrCtor = attrSpec.instanced && typeof threeNamespace.InstancedBufferAttribute === 'function'
          ? threeNamespace.InstancedBufferAttribute
          : threeNamespace.BufferAttribute;
        geometry.setAttribute(attrName, new AttrCtor(attrSpec.array, attrSpec.itemSize || 3, Boolean(attrSpec.normalized)));
      }
    }
    if (geoOptions.index && typeof geometry.setIndex === 'function') {
      const wrappedIndex = ArrayBuffer.isView(geoOptions.index) && typeof threeNamespace.BufferAttribute === 'function'
        ? new threeNamespace.BufferAttribute(geoOptions.index, 1)
        : geoOptions.index;
      geometry.setIndex(wrappedIndex);
    }
    return geometry;
  }

  function createMesh(geometry, material, name = '') {
    const mesh = new threeNamespace.Mesh(geometry, material);
    if (name) mesh.name = String(name);
    return mesh;
  }

  function createInstancedMesh(geometry, material, count = 1, name = '') {
    const instanced = new threeNamespace.InstancedMesh(geometry, material, Math.max(0, Math.trunc(count)));
    if (name) instanced.name = String(name);
    return instanced;
  }

  function createGroup(name = '') {
    const group = new threeNamespace.Group();
    if (name) group.name = String(name);
    return group;
  }

  function createPerspectiveCamera({ fov = 55, aspect = 16 / 9, near = 0.1, far = 2000 } = {}) {
    return new threeNamespace.PerspectiveCamera(fov, aspect, near, far);
  }

  function createOrthographicCamera({ left = -10, right = 10, top = 10, bottom = -10, near = 0.1, far = 1000 } = {}) {
    return new threeNamespace.OrthographicCamera(left, right, top, bottom, near, far);
  }

  function disposeResource(resource, disposeOptions = {}) {
    return disposeThreeObjectSafe(resource, disposeOptions);
  }

  const math = Object.freeze({
    createVec2: (x = 0, y = 0) => new threeNamespace.Vector2(x, y),
    createVec3: (x = 0, y = 0, z = 0) => new threeNamespace.Vector3(x, y, z),
    createVec4: (x = 0, y = 0, z = 0, w = 1) => new threeNamespace.Vector4(x, y, z, w),
    createMat3: () => new threeNamespace.Matrix3(),
    createMat4: () => new threeNamespace.Matrix4(),
    createQuat: (x = 0, y = 0, z = 0, w = 1) => new threeNamespace.Quaternion(x, y, z, w),
    createEuler: (x = 0, y = 0, z = 0, order = 'XYZ') => new threeNamespace.Euler(x, y, z, order),
    createBox3: (min = undefined, max = undefined) => new threeNamespace.Box3(min, max),
    createSphere: (center = undefined, radius = -1) => new threeNamespace.Sphere(center, radius),
    createRay: (origin = undefined, direction = undefined) => new threeNamespace.Ray(origin, direction),
    createFrustum: () => new threeNamespace.Frustum(),
    createColor: (value = 0xffffff) => new threeNamespace.Color(value),
  });

  function capabilities() {
    return Object.freeze({
      contractVersion: FT_WEB3D_CONTRACT_VERSION,
      driverName: 'three',
      driverVersion: `r${compatDiagnostics.revision || compatDiagnostics.rawRevision}`,
      revision: compatDiagnostics.revision,
      era: compatDiagnostics.era,
      supportsWebGpu: compatDiagnostics.supportsWebGpuRenderer,
      maxTextureDimension2D: maxTextureDimOverride,
      compatDiagnostics,
    });
  }

  return Object.freeze({
    createRenderer, setOutputColorSpace, setToneMapping, configureShadowMap, disposeRenderer,
    createDataTexture, createDataArrayTexture, createCompressedTexture, createRenderTarget, setTextureColorSpace,
    createShaderMaterial, createPbrMaterial, patchMaterialShader, createBufferGeometry,
    createMesh, createInstancedMesh, createGroup, createPerspectiveCamera, createOrthographicCamera,
    disposeResource, math, capabilities,
    getCompatDiagnostics: () => compatDiagnostics,
    getRawNamespace: () => threeNamespace,
  });
}
