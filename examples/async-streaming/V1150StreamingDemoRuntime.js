// V1150StreamingDemoRuntime.js — v1150 异步流式加载多策略可视化压测台 3D 场景与调度核心（backend-adapter · <=340L · 0 innerHTML · 0 空 catch · 0 盘符）。
import * as threeModule from '../../vendor/three/three.module.js';
import {
  FT_MATERIAL_SIDES, FT_TONE_MAPPINGS,
  makeBackendBoxGeometry, makeBackendBufferGeometry, makeBackendDirectionalLight, makeBackendGroup,
  makeBackendMesh, makeBackendPbrMaterial, makeBackendPerspectiveCamera, makeBackendPlaneGeometry,
  makeBackendScene, makeBackendSphereGeometry, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import {
  createFtAsyncAssetLoader, FT_ASYNC_PRIORITIES, FT_ASYNC_STRATEGY_IDS, createDefaultCameraStreamingStrategies,
} from '../../async-loader/index.js';

export const V1150_STATE_COLORS = Object.freeze({
  unloaded: 0x2e333a, queued: 0x465361,
  decoding: 0xc49b5c,   // 敦煌泥金 · Worker 解码中
  uploading: 0xc68b4e,  // 秋香赭 · 待主线程分帧上传
  ready: 0x5a8fa3,      // 汝窑天青 · 已驻留就绪
  evicted: 0x8a4c48,    // 暗朱砂 · LRU 已回收
  canceled: 0x6f617c,   // 暮山紫 · 转向自动取消过时预取
});

const GRID_N = 8, CELL_STEP = 18, CHUNK_BYTES = 64 * 1024;
const FULL_CACHE_BYTES = 5.4 * 1024 * 1024, EVICT_CACHE_BYTES = 1.8 * 1024 * 1024;
const clampVal = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const makeOpt = (ctx, name, args, fallbackFn) => (typeof ctx.rawThree?.[name] === 'function' ? new ctx.rawThree[name](...args) : fallbackFn());

function buildSyntheticFtvmBlobUrl(index, triCount) {
  const buf = new ArrayBuffer(CHUNK_BYTES);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x46; u8[1] = 0x54; u8[2] = 0x56; u8[3] = 0x4d; // 'FTVM'
  const dv = new DataView(buf);
  dv.setUint32(4, 2, true); dv.setUint32(8, 16, true); dv.setUint32(12, triCount, true); dv.setUint32(16, index, true);
  for (let i = 64; i < CHUNK_BYTES; i += 257) u8[i] = (index * 31 + i) & 0xff;
  return URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
}

function runCalibratedUploadWork(buf, targetMs) {
  const t0 = performance.now(), u8 = buf ? new Uint8Array(buf) : null;
  let cs = 0;
  if (u8) { for (let i = 0; i < u8.length; i += 64) cs = (cs + u8[i]) & 0xffff; }
  while (performance.now() - t0 < targetMs) cs = (cs * 33 + 17) & 0xffff;
  return cs;
}

export function createV1150StreamingDemoRuntime({ canvas, backendAdapter = null, loadingChannel = null, noCommercialMode = false, onTelemetry = null } = {}) {
  const ctx = resolveRenderingBackend(backendAdapter, threeModule);
  const driver = ctx.driver, rawNs = ctx.rawThree;
  const renderer = driver.createRenderer({ canvas, antialias: true, powerPreference: 'high-performance', toneMapping: FT_TONE_MAPPINGS.ACES_FILMIC, toneMappingExposure: 1.08 });
  renderer.setClearColor?.(0x111214, 1);

  const scene = makeBackendScene(ctx);
  if (typeof rawNs?.FogExp2 === 'function') scene.fog = new rawNs.FogExp2(0x111214, 0.0046);
  const camera = makeBackendPerspectiveCamera(ctx, { fov: 54, aspect: 16 / 9, near: 0.4, far: 700 });
  camera.position.set(0, 44, 86);
  camera.lookAt?.(0, 3, -6);

  scene.add(makeOpt(ctx, 'HemisphereLight', [0xaec6d0, 0x26231e, 0.92], () => driver.createGroup('HemiLight')));
  const sun = makeBackendDirectionalLight(ctx, 0xf3e7d3, 1.55); sun.position.set(55, 88, 42); scene.add(sun);
  const rim = makeBackendDirectionalLight(ctx, 0x5a8fa3, 0.65); rim.position.set(-60, 36, -55); scene.add(rim);

  const ground = makeBackendMesh(ctx, makeBackendPlaneGeometry(ctx, 340, 340), makeBackendPbrMaterial(ctx, { color: 0x15181c, roughness: 0.92, metalness: 0.06 }), 'Streaming_Ground_Plane');
  ground.rotation.x = -Math.PI / 2; scene.add(ground);
  const gridHelper = makeOpt(ctx, 'GridHelper', [168, 24, 0x3b4852, 0x23282e], () => driver.createGroup('GridHelper'));
  gridHelper.position.y = 0.06; scene.add(gridHelper);

  // 相机周围加载圈 + 视锥前方加权扇区 + 1.5s 速度预测靶点
  const guideGroup = makeBackendGroup(ctx);
  const mkBasicMat = (opts) => (typeof rawNs?.MeshBasicMaterial === 'function'
    ? new rawNs.MeshBasicMaterial({ ...opts, side: rawNs.DoubleSide ?? opts.side })
    : makeBackendPbrMaterial(ctx, { ...opts, side: FT_MATERIAL_SIDES.DOUBLE }));
  const proxRing = makeBackendMesh(ctx, makeOpt(ctx, 'RingGeometry', [25.5, 26.8, 64], () => makeBackendPlaneGeometry(ctx, 53, 53)), mkBasicMat({ color: 0x5a8fa3, transparent: true, opacity: 0.72 }));
  proxRing.rotation.x = -Math.PI / 2; proxRing.position.y = 0.28; guideGroup.add(proxRing);

  let frustumGeo = makeBackendPlaneGeometry(ctx, 66, 66);
  if (typeof rawNs?.Shape === 'function' && typeof rawNs?.ShapeGeometry === 'function') {
    const frustumShape = new rawNs.Shape();
    frustumShape.moveTo(0, 0);
    for (let i = 0; i <= 18; i += 1) { const a = -0.56 + (1.12 * i) / 18; frustumShape.lineTo(Math.sin(a) * 66, -Math.cos(a) * 66); }
    frustumShape.closePath();
    frustumGeo = new rawNs.ShapeGeometry(frustumShape);
  }
  const frustumMesh = makeBackendMesh(ctx, frustumGeo, mkBasicMat({ color: 0x72a6b9, transparent: true, opacity: 0.14, depthWrite: false }));
  frustumMesh.rotation.x = -Math.PI / 2; frustumMesh.position.y = 0.22; guideGroup.add(frustumMesh);

  const predMarker = makeBackendMesh(ctx, makeOpt(ctx, 'OctahedronGeometry', [2.1, 0], () => makeBackendSphereGeometry(ctx, 2.1, 8, 6)), makeBackendPbrMaterial(ctx, { color: 0xc49b5c, emissive: 0xc49b5c, emissiveIntensity: 0.65, roughness: 0.35 }));
  predMarker.position.y = 4.2; guideGroup.add(predMarker);
  const velLineGeo = makeBackendBufferGeometry(ctx);
  velLineGeo.setFromPoints?.([makeBackendVec3(ctx, 0, 0, 0), makeBackendVec3(ctx, 0, 0, -1)]);
  const velLineMat = makeOpt(ctx, 'LineBasicMaterial', [{ color: 0xc49b5c, transparent: true, opacity: 0.85 }], () => makeBackendPbrMaterial(ctx, { color: 0xc49b5c }));
  const velLine = makeOpt(ctx, 'Line', [velLineGeo, velLineMat], () => makeBackendMesh(ctx, velLineGeo, velLineMat));
  scene.add(guideGroup, velLine);

  // 构建 8×8 = 64 个空间 VM 簇区块
  const chunks = [], chunkMap = new Map(), pickTargets = [], blobUrls = [];
  const plinthGeo = makeBackendBoxGeometry(ctx, 14.4, 1.0, 14.4);
  const spireGeo = makeBackendBoxGeometry(ctx, 7.2, 1.0, 7.2);
  const capGeo = makeOpt(ctx, 'OctahedronGeometry', [2.4, 0], () => makeBackendSphereGeometry(ctx, 2.4, 8, 6));

  for (let r = 0; r < GRID_N; r += 1) {
    for (let c = 0; c < GRID_N; c += 1) {
      const idx = r * GRID_N + c;
      const x = (c - (GRID_N - 1) * 0.5) * CELL_STEP, z = (r - (GRID_N - 1) * 0.5) * CELL_STEP;
      const targetH = 3.8 + ((Math.sin(r * 0.9 + c * 0.5) * 0.5 + 0.5) * 9.5);
      const id = `vm_chunk_r${r}c${c}`, triCount = 12800 + (idx % 7) * 2048;
      const url = buildSyntheticFtvmBlobUrl(idx, triCount);
      blobUrls.push(url);

      const mat = makeBackendPbrMaterial(ctx, { color: V1150_STATE_COLORS.unloaded, roughness: 0.68, metalness: 0.16 });
      const plinth = makeBackendMesh(ctx, plinthGeo, mat, `VM_Chunk_R${r}C${c}`);
      plinth.position.set(x, 0.5, z); plinth.userData = { ftChunkId: id, gridRow: r, gridCol: c, triCount };

      const spire = makeBackendMesh(ctx, spireGeo, mat, `VM_Tower_R${r}C${c}`);
      spire.position.set(x, 1.0 + targetH * 0.08, z); spire.scale.y = Math.max(0.16, targetH * 0.16);
      spire.userData = { ftChunkId: id };

      const cap = makeBackendMesh(ctx, capGeo, makeBackendPbrMaterial(ctx, { color: 0xc49b5c, roughness: 0.35, metalness: 0.5 }));
      cap.position.set(x, 1.5 + targetH * 0.16, z); cap.visible = false;

      scene.add(plinth, spire, cap); pickTargets.push(plinth, spire);
      const chunk = {
        id, idx, row: r, col: c, url, triCount, center: [x, 2.0, z], radius: 10.5,
        targetH, curScale: 0.12, targetScale: 0.12, state: 'unloaded', lodLevel: (r + c) % 3,
        plinth, spire, cap, mat, readyOrder: -1,
      };
      chunks.push(chunk); chunkMap.set(id, chunk);
    }
  }

  let strategyMode = 'default', uploadBudgetMs = 1.5, maxFrameMs = 0, lastFrameMs = 0, lastUploadMs = 0;
  let readyOrderSeq = 0, disposed = false, flyDemoTimer = 0, flyDemoPhase = 0, frameCount = 0;
  let coldStartActive = false, coldStartBeginMs = 0, lastColdStartMs = 0;
  const prevEye = makeBackendVec3(ctx, camera.position.x, camera.position.y, camera.position.z);
  const tmpFwd = makeBackendVec3(ctx, 0, 0, -1), curVel = [0, 0, 0];

  function applyChunkState(chunk, nextState) {
    if (!chunk) return;
    chunk.state = nextState;
    const hex = V1150_STATE_COLORS[nextState] ?? V1150_STATE_COLORS.unloaded;
    chunk.mat.color?.setHex?.(hex);
    if (nextState === 'decoding' || nextState === 'uploading') {
      chunk.mat.emissive?.setHex?.(hex); chunk.mat.emissiveIntensity = nextState === 'decoding' ? 0.55 : 0.38;
      chunk.targetScale = nextState === 'decoding' ? 0.42 : 0.68; chunk.cap.visible = false;
    } else if (nextState === 'ready') {
      chunk.mat.emissive?.setHex?.(0x213d48); chunk.mat.emissiveIntensity = 0.28;
      chunk.targetScale = 1.0; chunk.cap.visible = true;
      if (chunk.readyOrder < 0) chunk.readyOrder = ++readyOrderSeq;
    } else if (nextState === 'evicted') {
      chunk.mat.emissive?.setHex?.(0x3a1816); chunk.mat.emissiveIntensity = 0.24;
      chunk.targetScale = 0.28; chunk.cap.visible = false;
    } else {
      chunk.mat.emissive?.setHex?.(0x000000); chunk.mat.emissiveIntensity = 0;
      chunk.targetScale = nextState === 'queued' ? 0.2 : 0.12; chunk.cap.visible = false;
    }
  }

  const loader = createFtAsyncAssetLoader({
    concurrency: 3, uploadBudgetMs, maxUploadBytesPerFrame: 6 * 1024 * 1024, maxCacheBytes: FULL_CACHE_BYTES, noCommercialMode,
    enableIndexedDbCache: true, indexedDbName: 'ftengine_v1150_stream_cache_v1', indexedDbSchemaVersion: 1,
    enableJobBatchBridge: true, jobBatchOptions: { maxWorkers: 2, chunkSliceBytes: 32 * 1024 },
    loadingChannel, loadingTaskId: 'v1150_vm_stream', loadingLabel: 'VM 64 区块流式加载',
    autoCompleteLoadingChannel: false, baseUrl: typeof location !== 'undefined' ? location.href : '',
    onTaskStateChange: (ev) => { const ch = chunkMap.get(ev.id); if (ch && ev.state) applyChunkState(ch, ev.state); },
  });

  function syncCameraToLoader(dtSec, overrideVel = null) {
    camera.getWorldDirection?.(tmpFwd);
    const invDt = dtSec > 1e-4 ? 1 / dtSec : 0;
    if (overrideVel) { curVel[0] = overrideVel[0]; curVel[1] = overrideVel[1]; curVel[2] = overrideVel[2]; }
    else { curVel[0] = (camera.position.x - prevEye.x) * invDt; curVel[1] = (camera.position.y - prevEye.y) * invDt; curVel[2] = (camera.position.z - prevEye.z) * invDt; }
    prevEye.set(camera.position.x, camera.position.y, camera.position.z);
    const eye = [camera.position.x, camera.position.y, camera.position.z];
    const forward = [tmpFwd.x, tmpFwd.y, tmpFwd.z];
    loader.updateCameraState({ eye, forward, velocity: curVel, fovDeg: camera.fov });

    const gx = clampVal(eye[0] + forward[0] * 30, -68, 68), gz = clampVal(eye[2] + forward[2] * 30, -68, 68);
    guideGroup.position.set(gx, 0, gz);
    frustumMesh.rotation.z = Math.atan2(forward[0], -forward[2]);
    const px = clampVal(gx + curVel[0] * 1.5, -72, 72), pz = clampVal(gz + curVel[2] * 1.5, -72, 72);
    predMarker.position.set(px - gx, 4.2, pz - gz);
    const posAttr = velLineGeo.attributes?.position;
    if (posAttr?.setXYZ) { posAttr.setXYZ(0, gx, 1.4, gz); posAttr.setXYZ(1, px, 4.2, pz); posAttr.needsUpdate = true; }
  }

  function enqueueAllChunks({ priority = FT_ASYNC_PRIORITIES.NORMAL, keepCache = false } = {}) {
    if (!keepCache) { loader.getCache().setMaxBytes(FULL_CACHE_BYTES); loader.clearCache(); }
    readyOrderSeq = 0;
    const reqs = [];
    for (let i = 0; i < chunks.length; i += 1) {
      const ch = chunks[i];
      if (!keepCache || ch.state !== 'ready') { ch.readyOrder = -1; applyChunkState(ch, 'unloaded'); }
      reqs.push({
        id: ch.id, label: `区块 R${ch.row}C${ch.col}`, url: ch.url, cacheKey: `ftvm://v1150/${ch.id}`, etag: 'v1150-v2',
        decodeType: 'ftvm_cluster', priority, useJobBatch: true,
        boundsCenter: ch.center, boundsRadius: ch.radius, isVmCluster: true, lodLevel: ch.lodLevel,
        neighborCluster: Math.abs(ch.row - 4) <= 1 && Math.abs(ch.col - 4) <= 1,
        tag: 'v1150_grid', estimatedUploadMs: 0.55,
        onEvict: () => applyChunkState(ch, 'evicted'),
        onUpload: (dec) => ({ ...dec, checksum: runCalibratedUploadWork(dec?.buffer, uploadBudgetMs >= 40 ? 0.65 : 0.45) }),
      });
    }
    loader.enqueueBatch(reqs).catch((err) => { if (!err?.aborted) console.debug?.('[v1150] batch:', err?.message || err); });
  }

  function setStrategy(mode) {
    strategyMode = mode;
    if (mode === 'proximity') loader.setStrategy(FT_ASYNC_STRATEGY_IDS.CAMERA_PROXIMITY);
    else if (mode === 'fifo') loader.setStrategy(FT_ASYNC_STRATEGY_IDS.FIFO_BASELINE);
    else { strategyMode = 'default'; loader.setStrategy(createDefaultCameraStreamingStrategies()); }
    return strategyMode;
  }

  function setUploadBudgetMs(ms) {
    uploadBudgetMs = Math.max(0.4, Math.min(60, Number(ms) || 1.5));
    loader.setUploadBudget({ budgetMs: uploadBudgetMs, maxBytesPerFrame: uploadBudgetMs >= 40 ? 64 * 1024 * 1024 : 6 * 1024 * 1024 });
    return uploadBudgetMs;
  }

  function resetAndReplay({ keepCache = false } = {}) {
    flyDemoPhase = 0; loader.cancel('v1150_grid'); loader.cancel('v1150_fly_prefetch');
    maxFrameMs = 0; syncCameraToLoader(0.016, [0, 0, 0]);
    enqueueAllChunks({ priority: FT_ASYNC_PRIORITIES.NORMAL, keepCache });
  }

  function runFlyTurnDemo() {
    loader.cancel('v1150_fly_prefetch');
    if (strategyMode !== 'default') setStrategy('default');
    loader.clearCache(); syncCameraToLoader(0.016, [0, 0, -28]);
    for (let i = 0; i < 24; i += 1) {
      const ch = chunks[i]; applyChunkState(ch, 'unloaded');
      loader.enqueue({
        id: ch.id, url: ch.url, cacheKey: `${ch.id}_fly_${Date.now()}`, decodeType: 'ftvm_cluster', bypassIndexedDb: true,
        priority: FT_ASYNC_PRIORITIES.PREFETCH, boundsCenter: ch.center, boundsRadius: ch.radius,
        isVmCluster: true, lodLevel: 1, tag: 'v1150_fly_prefetch', estimatedUploadMs: 0.6,
        onUpload: (dec) => ({ ...dec, checksum: runCalibratedUploadWork(dec?.buffer, 0.45) }),
      }).catch((err) => { if (!err?.aborted) console.debug?.('[v1150] fly:', err?.message || err); });
    }
    flyDemoPhase = 1; flyDemoTimer = 0.22;
  }

  const triggerLruEvict = () => loader.getCache().setMaxBytes(EVICT_CACHE_BYTES) + loader.getCache().evictUntilWithinBudget(EVICT_CACHE_BYTES);

  function getStateCounts() {
    const counts = { unloaded: 0, queued: 0, decoding: 0, uploading: 0, ready: 0, evicted: 0, canceled: 0 };
    for (let i = 0; i < chunks.length; i += 1) counts[chunks[i].state] = (counts[chunks[i].state] || 0) + 1;
    return counts;
  }

  async function simulateColdStartFromIdb() {
    await loader.flushPersistentWrites();
    loader.cancel('v1150_grid'); loader.cancel('v1150_fly_prefetch'); loader.resetNetworkFetchCounter();
    coldStartActive = true; coldStartBeginMs = performance.now(); lastColdStartMs = 0; maxFrameMs = 0;
    syncCameraToLoader(0.016, [0, 0, 0]);
    enqueueAllChunks({ priority: FT_ASYNC_PRIORITIES.NORMAL, keepCache: false });
    return true;
  }
  async function clearIndexedDbCache() { await loader.flushPersistentWrites(); await loader.clearPersistentCache(); loader.resetNetworkFetchCounter(); return true; }
  const setIndexedDbEnabled = (v) => loader.setIndexedDbEnabled(Boolean(v));

  function getTelemetry() {
    const counts = getStateCounts();
    if (coldStartActive && counts.ready >= chunks.length) { coldStartActive = false; lastColdStartMs = Number((performance.now() - coldStartBeginMs).toFixed(1)); }
    return {
      ...loader.getTelemetry(), strategyMode, uploadBudgetMs, lastColdStartMs,
      maxFrameMs: Number(maxFrameMs.toFixed(2)), lastFrameMs: Number(lastFrameMs.toFixed(2)),
      lastUploadMs: Number(lastUploadMs.toFixed(2)), chunkCounts: counts, totalChunks: chunks.length,
    };
  }

  function update(dtSec) {
    if (disposed) return;
    const tStart = performance.now(), dt = Math.min(0.05, Math.max(0.001, Number(dtSec) || 0.016));
    if (flyDemoPhase === 1) {
      flyDemoTimer -= dt;
      if (flyDemoTimer <= 0) {
        flyDemoPhase = 0;
        loader.updateCameraState({ eye: [0, 32, 30], forward: [0, -0.1, 0.99], velocity: [0, 0, 34], fovDeg: camera.fov });
      }
    } else syncCameraToLoader(dt);

    lastUploadMs = loader.pumpMainThreadUploads(uploadBudgetMs).elapsedMs;
    const pulse = 0.5 + 0.5 * Math.sin(tStart * 0.009);
    for (let i = 0; i < chunks.length; i += 1) {
      const ch = chunks[i];
      ch.curScale += (ch.targetScale - ch.curScale) * Math.min(1, dt * 9.0);
      const h = Math.max(0.2, ch.targetH * ch.curScale);
      ch.spire.scale.y = h; ch.spire.position.y = 1.0 + h * 0.5; ch.cap.position.y = 1.65 + h;
      if (ch.cap.visible) ch.cap.rotation.y += dt * 1.4;
      if (ch.state === 'decoding') ch.mat.emissiveIntensity = 0.32 + pulse * 0.45;
    }
    predMarker.rotation.y += dt * 2.2;
    renderer.render(scene, camera);
    frameCount += 1;
    lastFrameMs = performance.now() - tStart;
    if (frameCount > 2 && lastFrameMs > maxFrameMs) maxFrameMs = lastFrameMs;
    onTelemetry?.(getTelemetry());
  }

  function resize(width, height, dpr) {
    const w = Math.max(1, Math.floor(width)), h = Math.max(1, Math.floor(height));
    renderer.setPixelRatio?.(Math.min(1.5, Math.max(1, dpr || 1)));
    renderer.setSize?.(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix?.();
  }

  function dispose() {
    if (disposed) return;
    disposed = true; loader.dispose();
    for (const u of blobUrls) URL.revokeObjectURL(u);
    blobUrls.length = 0;
    for (let i = 0; i < chunks.length; i += 1) { chunks[i].mat.dispose(); chunks[i].cap.material.dispose(); }
    const disposeMat = (m) => { if (Array.isArray(m)) m.forEach((x) => x?.dispose?.()); else m?.dispose?.(); };
    for (const obj of [ground, gridHelper, proxRing, frustumMesh, predMarker, velLine]) { obj.geometry?.dispose?.(); disposeMat(obj.material); }
    plinthGeo.dispose?.(); spireGeo.dispose?.(); capGeo.dispose?.(); driver.disposeRenderer(renderer);
  }

  return {
    backendAdapter: driver, renderer, scene, camera, pickTargets, chunks, loader,
    setStrategy, setUploadBudgetMs, resetAndReplay, runFlyTurnDemo, triggerLruEvict,
    simulateColdStartFromIdb, clearIndexedDbCache, setIndexedDbEnabled, getTelemetry, getStateCounts,
    getChunkReadyOrder: () => chunks.map((c) => ({ id: c.id, row: c.row, col: c.col, center: c.center, state: c.state, readyOrder: c.readyOrder })),
    update, resize, dispose,
  };
}
