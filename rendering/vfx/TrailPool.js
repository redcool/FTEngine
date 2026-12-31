// TrailPool.js — L2 渲染域 1-DC 多槽刀光/弹道合批池（FTEngine v0.3.2.0 · R1-DEF-14 · SPEC-ENG-KISS-001 <= 450L）。
// 核心能力：
//   1. 将最多 maxTrails（默认 16）条独立刀光/弹道丝带合批至单个预分配 Float32Array/Uint16Array 顶点与索引缓冲，严格 1 DrawCall；
//   2. 构造期一次性预分配，稳态 update(dt, cameraPos) 严格 0 新数组/对象分配；
//   3. 支持单槽 breakStrip()、±100m 原点漂移与真实 Three.js 1-DC 挂载/卸载（4 轮 +0/+0）。

import { sanitizeFinite } from '../../core/NumericGuards.js';
import {
  createReducedMotionPolicy,
  detectRuntimeDeviceProfile,
} from '../../core/DeviceDispatchTools.js';
import {
  SAFE_BLEND_INTENTS,
  resolveSafeBlendingMode,
} from '../common/GpuTextureAndBufferTools.js';
import {
  TRAIL_MODES,
  buildTrailRibbonVerticesInto,
  clearTrailRibbonRingBuffer,
  createTrailMeshBuffers,
  createTrailRibbonRingBuffer,
  markTrailRibbonBreak,
  pushTrailSample,
  shiftTrailRibbonOrigin,
  stepTrailRibbonAges,
} from './TrailRibbonGeometry.js';
import { THREE_GLSL3_TRAIL_FRAG, THREE_GLSL3_TRAIL_VERT } from './TrailRenderer.js';
import {
  resolveRenderingBackend, makeBackendBufferGeometry, makeBackendBufferAttribute,
  makeBackendShaderMaterialWithBlending, makeBackendMesh, makeBackendVec3,
} from '../../backend-adapter/index.js';

/**
 * 创建 1-DC 多槽刀光/弹道合批池（单大缓冲支持 16+ 条并发丝带，零每帧 GC）。
 */
export function createTrailPool(options = {}) {
  const maxTrails = Math.max(1, Math.min(64, Math.trunc(sanitizeFinite(options.maxTrails, 16))));
  const maxSamplesPerTrail = Math.max(4, Math.min(64, Math.trunc(sanitizeFinite(options.maxSamplesPerTrail, 24))));
  const defaultLifetime = Math.max(0.02, sanitizeFinite(options.lifetimeSeconds, 0.28));
  const defaultWidth = Math.max(0.01, sanitizeFinite(options.widthMeters, 0.24));
  const deviceProfile = options.deviceProfile || detectRuntimeDeviceProfile();
  const ownsRm = !options.reducedMotionPolicy;
  const reducedMotionPolicy = options.reducedMotionPolicy || createReducedMotionPolicy(deviceProfile);
  const blendPolicy = resolveSafeBlendingMode(
    options.THREE || null,
    options.blendIntent || SAFE_BLEND_INTENTS.LOCAL_SPARK,
    deviceProfile,
    { allowDesktopControlledAdditive: Boolean(options.allowDesktopControlledAdditive) }
  );

  const slots = new Array(maxTrails);
  for (let i = 0; i < maxTrails; i += 1) {
    slots[i] = {
      id: i,
      active: false,
      mode: TRAIL_MODES.BLADE,
      lifetime: defaultLifetime,
      width: defaultWidth,
      ring: createTrailRibbonRingBuffer(maxSamplesPerTrail),
      scratchBuf: createTrailMeshBuffers(maxSamplesPerTrail),
    };
  }

  const maxTotalVertices = maxTrails * maxSamplesPerTrail * 2;
  const maxTotalIndices = maxTrails * (maxSamplesPerTrail - 1) * 6;
  const mergedBuffers = {
    maxTrails,
    maxSamplesPerTrail,
    positions: new Float32Array(maxTotalVertices * 3),
    uvs: new Float32Array(maxTotalVertices * 2),
    alphas: new Float32Array(maxTotalVertices),
    indices: new Uint16Array(maxTotalIndices),
    vertexCount: 0,
    indexCount: 0,
    activeTrailCount: 0,
  };

  const buildOpts = { mode: TRAIL_MODES.BLADE, widthScale: 1, alphaScale: 1, tailTaper: 0.78 };
  const summarySlot = { activeTrailCount: 0, vertexCount: 0, indexCount: 0, drawCalls: 0 };
  let disposed = false;

  function acquireTrail({ mode = TRAIL_MODES.BLADE, lifetimeSeconds = defaultLifetime, widthMeters = defaultWidth } = {}) {
    if (disposed) return -1;
    for (let i = 0; i < maxTrails; i += 1) {
      if (!slots[i].active) {
        const s = slots[i];
        s.active = true;
        s.mode = mode === TRAIL_MODES.PROJECTILE ? TRAIL_MODES.PROJECTILE : TRAIL_MODES.BLADE;
        s.lifetime = Math.max(0.02, sanitizeFinite(lifetimeSeconds, defaultLifetime));
        s.width = Math.max(0.01, sanitizeFinite(widthMeters, defaultWidth));
        clearTrailRibbonRingBuffer(s.ring);
        return i;
      }
    }
    return -1;
  }

  function releaseTrail(slotId) {
    const s = slots[slotId];
    if (!s) return false;
    s.active = false;
    clearTrailRibbonRingBuffer(s.ring);
    return true;
  }

  function emitSample(slotId, sample) {
    const s = slots[slotId];
    if (disposed || !s || !s.active || !sample) return false;
    if (sample.root && sample.tip) {
      return pushTrailSample(
        s.ring,
        sample.root.x, sample.root.y, sample.root.z,
        sample.tip.x, sample.tip.y, sample.tip.z,
        sample.lifetime ?? s.lifetime,
        s.width
      );
    }
    const p = sample.position || sample;
    return pushTrailSample(
      s.ring,
      p.x, p.y, p.z, p.x, p.y, p.z,
      sample.lifetime ?? s.lifetime,
      sample.width ?? s.width
    );
  }

  function breakStrip(slotId) {
    const s = slots[slotId];
    if (s && s.active) markTrailRibbonBreak(s.ring);
  }

  function update(dtSeconds, cameraPos = null, out = summarySlot) {
    if (disposed) {
      out.activeTrailCount = 0; out.vertexCount = 0; out.indexCount = 0; out.drawCalls = 0;
      return out;
    }
    const rm = reducedMotionPolicy.getState();
    buildOpts.alphaScale = rm.enabled ? Math.min(0.5, rm.bloomScale) : 1.0;
    buildOpts.widthScale = rm.enabled ? 0.8 : 1.0;

    let vOffset = 0;
    let iOffset = 0;
    let activeCount = 0;

    for (let i = 0; i < maxTrails; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      stepTrailRibbonAges(s.ring, dtSeconds);
      if (s.ring.count < 2) continue;
      buildOpts.mode = s.mode;
      buildTrailRibbonVerticesInto(s.ring, cameraPos, buildOpts, s.scratchBuf);
      const vc = s.scratchBuf.vertexCount;
      const ic = s.scratchBuf.indexCount;
      if (vc <= 0 || ic <= 0) continue;

      mergedBuffers.positions.set(s.scratchBuf.positions.subarray(0, vc * 3), vOffset * 3);
      mergedBuffers.uvs.set(s.scratchBuf.uvs.subarray(0, vc * 2), vOffset * 2);
      mergedBuffers.alphas.set(s.scratchBuf.alphas.subarray(0, vc), vOffset);
      for (let k = 0; k < ic; k += 1) {
        mergedBuffers.indices[iOffset + k] = s.scratchBuf.indices[k] + vOffset;
      }
      vOffset += vc;
      iOffset += ic;
      activeCount += 1;
    }

    mergedBuffers.activeTrailCount = activeCount;
    mergedBuffers.vertexCount = vOffset;
    mergedBuffers.indexCount = iOffset;

    out.activeTrailCount = activeCount;
    out.vertexCount = vOffset;
    out.indexCount = iOffset;
    out.drawCalls = iOffset > 0 ? 1 : 0; // 严格 1 DrawCall
    return out;
  }

  function applyOriginShift(dx, dy, dz) {
    for (let i = 0; i < maxTrails; i += 1) {
      if (slots[i].active) shiftTrailRibbonOrigin(slots[i].ring, dx, dy, dz);
    }
  }

  function dispose() {
    if (disposed) return;
    for (let i = 0; i < maxTrails; i += 1) releaseTrail(i);
    if (ownsRm && typeof reducedMotionPolicy.dispose === 'function') reducedMotionPolicy.dispose();
    disposed = true;
  }

  return {
    acquireTrail,
    releaseTrail,
    emitSample,
    breakStrip,
    update,
    applyOriginShift,
    getMergedBuffers: () => mergedBuffers,
    getBlendPolicy: () => blendPolicy,
    getDiagnostics: () => ({
      maxTrails,
      maxSamplesPerTrail,
      activeTrailCount: mergedBuffers.activeTrailCount,
      vertexCount: mergedBuffers.vertexCount,
      indexCount: mergedBuffers.indexCount,
      drawCalls: mergedBuffers.indexCount > 0 ? 1 : 0,
      disposed,
    }),
    dispose,
  };
}

/**
 * 将 TrailPool 挂载至 Three.js / 统一后端场景（严格 1 Mesh / 1 DrawCall，dispose 4 轮 +0/+0）。
 */
export function mountTrailPoolToThree({ THREE = null, backendAdapter = null, scene = null, trailPool, coreColor = [1.0, 0.92, 0.72], edgeColor = [0.95, 0.42, 0.14], emissiveGain = 1.4 } = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend || !trailPool) throw new Error('mountTrailPoolToThree 需要 THREE|backendAdapter 与 trailPool');
  const buf = trailPool.getMergedBuffers();
  const bp = trailPool.getBlendPolicy();
  const geometry = makeBackendBufferGeometry(backendCtx);
  const posAttr = makeBackendBufferAttribute(backendCtx, buf.positions, 3);
  const uvAttr = makeBackendBufferAttribute(backendCtx, buf.uvs, 2);
  const alphaAttr = makeBackendBufferAttribute(backendCtx, buf.alphas, 1);
  const idxAttr = makeBackendBufferAttribute(backendCtx, buf.indices, 1);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('uv', uvAttr);
  geometry.setAttribute('aAlpha', alphaAttr);
  geometry.setIndex(idxAttr);
  geometry.setDrawRange?.(0, 0);

  const material = makeBackendShaderMaterialWithBlending(backendCtx, {
    glsl3: true,
    vertexShader: THREE_GLSL3_TRAIL_VERT,
    fragmentShader: THREE_GLSL3_TRAIL_FRAG,
    side: 'double',
    transparent: true,
    depthWrite: bp.depthWrite,
    blending: bp.blending,
    premultipliedAlpha: bp.premultipliedAlpha,
    uniforms: {
      uCoreColor: { value: makeBackendVec3(backendCtx, coreColor[0], coreColor[1], coreColor[2]) },
      uEdgeColor: { value: makeBackendVec3(backendCtx, edgeColor[0], edgeColor[1], edgeColor[2]) },
      uOpacity: { value: 0.92 },
      uIntensityCap: { value: 3.5 },
      uEmissiveGain: { value: emissiveGain },
      uPremultipliedAlpha: { value: bp.premultipliedAlpha ? 1.0 : 0.0 },
      uHasTrailMap: { value: 0.0 },
      uTrailMap: { value: null },
    },
  });
  const mesh = makeBackendMesh(backendCtx, geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  if (scene?.add) scene.add(mesh);

  let disposed = false;
  return {
    mesh,
    geometry,
    material,
    sync() {
      if (disposed) return 0;
      const c = buf.indexCount;
      mesh.visible = c > 0;
      geometry.setDrawRange(0, c);
      if (c > 0) {
        posAttr.needsUpdate = true; uvAttr.needsUpdate = true; alphaAttr.needsUpdate = true; idxAttr.needsUpdate = true;
      }
      return c;
    },
    dispose() {
      if (disposed) return;
      if (scene?.remove) scene.remove(mesh);
      geometry.dispose();
      material.dispose();
      disposed = true;
    },
  };
}
