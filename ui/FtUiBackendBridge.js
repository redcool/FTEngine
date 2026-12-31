// FtUiBackendBridge.js — L2 UI 域跨 Web 3D 框架轻量适配桥（决策 #175 Wave 1C · <= 240L · 0 editor 依赖 · 0 DOM）。
// 职责：统一收口 ui/ 对底层 3D 框架（IFtWeb3dBackendDriver / 旧版 deps.THREE / 无头纯 JS）的几何、纹理、着色器与渲染器调用，
// 原生兼容 backend-adapter 的 FtThreeBackendDriver 与 FtMockWeb3dDriver，同时 100% 向后兼容旧版 { THREE } 入参。

function ensureVec3BillboardMethods(vec) {
  if (!vec || typeof vec !== 'object') return vec;
  if (typeof vec.setFromMatrixColumn !== 'function') {
    vec.setFromMatrixColumn = (mat, colIndex) => {
      const e = mat?.elements;
      if (e && e.length >= 16) {
        const offset = colIndex * 4;
        vec.x = Number(e[offset]) || 0;
        vec.y = Number(e[offset + 1]) || 0;
        vec.z = Number(e[offset + 2]) || 0;
      }
      return vec;
    };
  }
  if (typeof vec.normalize !== 'function') {
    vec.normalize = () => {
      const len = Math.hypot(vec.x, vec.y, vec.z) || 1;
      vec.x /= len; vec.y /= len; vec.z /= len;
      return vec;
    };
  }
  return vec;
}

function createPureVec3(x = 0, y = 0, z = 0) {
  return ensureVec3BillboardMethods({
    x: Number(x) || 0,
    y: Number(y) || 0,
    z: Number(z) || 0,
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
  });
}

/** 判定对象是否实现了跨 Web 3D 框架驱动契约（IFtWeb3dBackendDriver）。 */
export function isUiWeb3dBackendDriver(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  return (
    typeof candidate.capabilities === 'function'
    || typeof candidate.createMesh === 'function'
    || typeof candidate.createDataTexture === 'function'
    || typeof candidate.createShaderMaterial === 'function'
    || typeof candidate.math?.createVec3 === 'function'
  );
}

/** 解析并规范化 UI 域跨 3D 框架适配器（优先 backendAdapter，100% 兼容 legacy THREE 命名空间）。 */
export function resolveUiBackendAdapter(options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const driver = isUiWeb3dBackendDriver(opts.backendAdapter)
    ? opts.backendAdapter
    : (isUiWeb3dBackendDriver(options) ? options : null);
  const driverRawNs = typeof driver?.getRawNamespace === 'function' ? driver.getRawNamespace() : null;
  const legacyNs = driverRawNs || (!driver && opts.THREE && typeof opts.THREE === 'object' ? opts.THREE : null);

  function createVec3(x = 0, y = 0, z = 0) {
    if (typeof driver?.math?.createVec3 === 'function') return ensureVec3BillboardMethods(driver.math.createVec3(x, y, z));
    if (typeof legacyNs?.Vector3 === 'function') return ensureVec3BillboardMethods(new legacyNs.Vector3(x, y, z));
    return createPureVec3(x, y, z);
  }

  function supportsInstancedTextMesh() {
    if (driver) {
      return typeof driver.createMesh === 'function'
        && typeof driver.createShaderMaterial === 'function'
        && typeof driver.createDataTexture === 'function';
    }
    return Boolean(legacyNs && typeof legacyNs.InstancedBufferGeometry === 'function' && typeof legacyNs.Mesh === 'function');
  }

  function createSdfInstancedQuadGeometry(attributeSpecs = []) {
    if (!supportsInstancedTextMesh()) return null;
    const attributes = {};
    if (legacyNs?.PlaneGeometry && legacyNs?.InstancedBufferGeometry && legacyNs?.InstancedBufferAttribute) {
      const baseQuad = new legacyNs.PlaneGeometry(1, 1);
      const geometry = new legacyNs.InstancedBufferGeometry();
      geometry.index = baseQuad.index;
      geometry.attributes.position = baseQuad.attributes.position;
      geometry.attributes.uv = baseQuad.attributes.uv;
      baseQuad.dispose?.();
      for (const spec of attributeSpecs) {
        const attr = new legacyNs.InstancedBufferAttribute(spec.array, spec.itemSize);
        if (typeof attr.setUsage === 'function' && legacyNs.DynamicDrawUsage !== undefined) {
          attr.setUsage(legacyNs.DynamicDrawUsage);
        }
        geometry.setAttribute(spec.name, attr);
        attributes[spec.name] = attr;
      }
      geometry.instanceCount = 0;
      return { geometry, attributes };
    }
    if (driver) {
      const attrMap = {};
      for (const spec of attributeSpecs) {
        attrMap[spec.name] = { array: spec.array, itemSize: spec.itemSize, instanced: true, needsUpdate: false };
      }
      const geometry = typeof driver.createBufferGeometry === 'function'
        ? driver.createBufferGeometry({ attributes: attrMap })
        : { attributes: { ...attrMap }, setAttribute(k, v) { this.attributes[k] = v; }, dispose() {} };
      for (const spec of attributeSpecs) {
        attributes[spec.name] = geometry.attributes?.[spec.name] || attrMap[spec.name];
      }
      geometry.instanceCount = 0;
      return { geometry, attributes };
    }
    return null;
  }

  function createSdfAtlasTexture(data, width, height) {
    if (driver && typeof driver.createDataTexture === 'function') {
      const tex = driver.createDataTexture({
        data,
        width,
        height,
        format: 'red',
        type: 'unsigned_byte',
        wrapS: 'clamp_to_edge',
        wrapT: 'clamp_to_edge',
        minFilter: 'linear',
        magFilter: 'linear',
        generateMipmaps: false,
      });
      if (tex && typeof tex === 'object') {
        tex.generateMipmaps = false;
        tex.unpackAlignment = 1;
        tex.anisotropy = 1;
        tex.needsUpdate = true;
      }
      return tex;
    }
    if (!legacyNs?.DataTexture) return null;
    const format = legacyNs.RedFormat ?? legacyNs.LuminanceFormat;
    const tex = new legacyNs.DataTexture(data, width, height, format, legacyNs.UnsignedByteType);
    tex.wrapS = legacyNs.ClampToEdgeWrapping;
    tex.wrapT = legacyNs.ClampToEdgeWrapping;
    tex.minFilter = legacyNs.LinearFilter;
    tex.magFilter = legacyNs.LinearFilter;
    tex.generateMipmaps = false;
    tex.unpackAlignment = 1;
    tex.anisotropy = 1;
    tex.needsUpdate = true;
    return tex;
  }

  function createSdfShaderMaterial({ atlasTexture, outlineColor = [0.05, 0.07, 0.1], vertexShader, fragmentShader }) {
    const uniforms = {
      uSdfAtlas: { value: atlasTexture },
      uOutlineColor: { value: createVec3(outlineColor[0] ?? 0.05, outlineColor[1] ?? 0.07, outlineColor[2] ?? 0.1) },
      uCameraRight: { value: createVec3(1, 0, 0) },
      uCameraUp: { value: createVec3(0, 1, 0) },
    };
    if (driver && typeof driver.createShaderMaterial === 'function') {
      return driver.createShaderMaterial({
        glsl3: true,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        side: 'double',
        uniforms,
        vertexShader,
        fragmentShader,
      });
    }
    if (!legacyNs?.ShaderMaterial) return null;
    return new legacyNs.ShaderMaterial({
      ...(legacyNs.GLSL3 ? { glslVersion: legacyNs.GLSL3 } : {}),
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: legacyNs.DoubleSide,
      uniforms,
      vertexShader,
      fragmentShader,
    });
  }

  function createMesh(geometry, material) {
    if (driver && typeof driver.createMesh === 'function') return driver.createMesh(geometry, material);
    if (legacyNs?.Mesh) return new legacyNs.Mesh(geometry, material);
    return null;
  }

  function createCompressedTexture(spec) {
    if (driver && typeof driver.createCompressedTexture === 'function') return driver.createCompressedTexture(spec);
    return null;
  }

  function disposeResource(resource) {
    if (!resource) return;
    if (driver && typeof driver.disposeResource === 'function') {
      driver.disposeResource(resource);
      return;
    }
    resource.dispose?.();
  }

  return Object.freeze({
    hasBackend: Boolean(driver || legacyNs),
    capabilities: () => (driver?.capabilities?.() || Object.freeze({
      driverName: legacyNs ? 'legacy-three-shim' : 'headless-noop',
      driverVersion: String(legacyNs?.REVISION || '0'),
      supportsWebGpu: false,
      isLegacyShim: Boolean(legacyNs),
    })),
    math: Object.freeze({ createVec3 }),
    supportsInstancedTextMesh,
    createSdfInstancedQuadGeometry,
    createSdfAtlasTexture,
    createSdfShaderMaterial,
    createMesh,
    createCompressedTexture,
    disposeResource,
  });
}

/** 从渲染器或跨 3D 驱动中解析具备 setViewport / setScissor / render 能力的统一渲染宿主。 */
export function resolveUiViewportRenderer(rendererOrAdapter) {
  if (!rendererOrAdapter || typeof rendererOrAdapter !== 'object') return null;
  if (typeof rendererOrAdapter.setViewport === 'function' && typeof rendererOrAdapter.setScissor === 'function') {
    return rendererOrAdapter;
  }
  const inner = typeof rendererOrAdapter.getRenderer === 'function'
    ? rendererOrAdapter.getRenderer()
    : (rendererOrAdapter.renderer || null);
  if (inner && typeof inner.setViewport === 'function' && typeof inner.setScissor === 'function') {
    return inner;
  }
  return null;
}
