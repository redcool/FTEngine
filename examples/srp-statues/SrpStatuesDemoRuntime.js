// SrpStatuesDemoRuntime.js — FT-SRPBatcher 雕像逐物渲染演示台运行期控制器（backend-adapter · 三态提交对照 + Per-Material 持久化池 · <=310L）。
// 绝不伪装成 Instancing 或 StaticBatch：全部 240/1,000/2,000 尊雕像均走 FtSrpSingleObjectBatcher 独立单物体 DrawCall。

import {
  makeBackendBoxGeometry, makeBackendDirectionalLight, makeBackendInstancedMesh, makeBackendObject3D,
  makeBackendPbrMaterial, makeBackendPerspectiveCamera, makeBackendScene, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { FT_LOOP_MODES, FT_THERMAL_PACING_MODES } from '../../foundation/render-pipeline/FtUncappedFrameLoop.js';
import { createFtShowcaseHost as defaultCreateShowcaseHost } from '../common/FtShowcaseHost.js';
import { createFtSrpSingleObjectBatcher, FT_SRP_PER_OBJECT_PAYLOAD_BYTES, FT_SRP_PER_OBJECT_PAYLOAD_FLOATS } from '../../rendering/pipeline/FtSrpSingleObjectBatcher.js';
import { SRP_STATUE_ARCHETYPES, SRP_VARIANT_BUCKET_META, loadSrpStatueArchetypeMeshes, buildSrpStatuePlazaDescriptors, countNaiveScatteredPipelineSwitches } from './SrpStatuesSceneBuilder.js';
import { SRP_UBO_BINDING_INDEX, createSrpStatueVariantMaterials, bindSrpUboOnCompiledPrograms, createSrpPlazaEnvironment } from './SrpStatuesShaderMaterials.js';
import { SRP_SUBMIT_MODES, registerStatuePerMaterials, createWebGpuSubmitProbe, applyStatueMaterialHotParam } from './SrpStatuesSubmitBenchmark.js';

const CAM_PRESETS = Object.freeze({
  plaza_overview: { eye: [-2.4, 9.4, 27.2], target: [-1.4, 3.3, -22.0] },
  hero_closeup: { eye: [1.6, 3.4, 18.8], target: [2.2, 2.2, 8.2] },
  aerial_buckets: { eye: [-2.0, 62.0, 44.0], target: [-1.0, 2.5, -42.0] },
});
const formatBytes = (b) => (b <= 0 ? '0 B' : (b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`));

export async function bootSrpStatuesDemo({ THREE = null, backendAdapter = null, createFtShowcaseHost = defaultCreateShowcaseHost, win = window, doc = document }) {
  win.__ftManagesOwnUncappedLoop = true;
  const ctx = resolveRenderingBackend(backendAdapter, THREE);
  const driver = ctx.driver, rawNs = ctx.rawThree;
  const urlParams = new URLSearchParams(win.location.search);
  const forceNoCommercial = urlParams.get('mode') === 'no-commercial' || urlParams.get('noCommercial') === '1';
  const initialUncapped = urlParams.get('uncapped') === '1';

  const canvas = doc.getElementById('stage');
  const renderer = driver.createRenderer({ canvas, antialias: true, powerPreference: 'high-performance', pixelRatio: Math.min(win.devicePixelRatio || 1, 1.5), width: win.innerWidth, height: win.innerHeight });
  const gl = renderer.getContext(), scene = makeBackendScene(ctx);
  const camera = makeBackendPerspectiveCamera(ctx, { fov: 52, aspect: win.innerWidth / Math.max(1, win.innerHeight), near: 0.25, far: 720 });
  let host = null, camBinder = null;

  const env = createSrpPlazaEnvironment(driver, scene), variantMaterials = createSrpStatueVariantMaterials(driver);
  const boundPrograms = new Set(), webGpuProbe = createWebGpuSubmitProbe();
  const uboAlign = Math.max(256, Number(gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT)) || 256);
  const batcher = createFtSrpSingleObjectBatcher({ THREE: rawNs, backendAdapter: driver, scene, gl, slotAlignmentBytes: uboAlign, initialCapacity: 2048, cullDistance: 520, baseRenderOrder: 10 });
  registerStatuePerMaterials(batcher, SRP_VARIANT_BUCKET_META);
  const slotStrideBytes = batcher.slotStrideBytes, slotStrideFloats = slotStrideBytes >>> 2;

  const naiveScratchUbo = gl.createBuffer();
  gl.bindBuffer(gl.UNIFORM_BUFFER, naiveScratchUbo);
  gl.bufferData(gl.UNIFORM_BUFFER, slotStrideBytes, gl.DYNAMIC_DRAW);

  const plinthGeo = typeof rawNs?.CylinderGeometry === 'function' ? new rawNs.CylinderGeometry(1.42, 1.58, 1.0, 16, 1) : makeBackendBoxGeometry(ctx, 2.8, 1.0, 2.8);
  plinthGeo.translate?.(0, 0.5, 0);
  const plinthMat = typeof rawNs?.MeshLambertMaterial === 'function' ? new rawNs.MeshLambertMaterial({ color: 0x3b4454 }) : makeBackendPbrMaterial(ctx, { color: 0x3b4454, roughness: 0.85 });
  const dirLight = makeBackendDirectionalLight(ctx, 0xfff1d6, 2.1); dirLight.position.set(28, 42, 24);
  const hemiLight = typeof rawNs?.HemisphereLight === 'function' ? new rawNs.HemisphereLight(0x8bb6f2, 0x2c2520, 0.85) : driver.createGroup('HemiLight');
  scene.add(dirLight, hemiLight);

  const legendEl = doc.getElementById('bucket-legend');
  const legendCountSpans = SRP_VARIANT_BUCKET_META.map((b) => {
    const row = doc.createElement('div'); row.className = 'leg-item';
    const left = doc.createElement('span'); left.className = 'leg-left';
    const sw = doc.createElement('span'); sw.className = 'swatch'; sw.style.background = b.hex;
    const lbl = doc.createElement('span'); lbl.textContent = b.shortName; left.append(sw, lbl);
    const cnt = doc.createElement('span'); cnt.textContent = '0'; cnt.style.color = '#93c5fd';
    row.append(left, cnt); legendEl.appendChild(row); return cnt;
  });

  let archetypeLoadResult = null, statueGeometries = [], descriptors = [], dynamicIndices = [];
  let plinthInstancedMesh = null, baselineProgramCount = 0, disposed = false;
  let submitMode = SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE, srpEnabled = true, viewMode = 'pbr', dynamicRotation = false, statueCount = 1000, simTimeSec = 0;
  let measuredPipeSwitches = 0, measuredUploadBytes = 0, measuredUploadRanges = 0, measuredMatUploadBytes = 0, naiveVisibleSwitches = 0;
  let probeStats = { setPipelineCalls: 0, bucketBindGroup0Calls: 0, perObjectBindGroupCalls: 0, drawCalls: 0, firstInstanceActive: false };
  let latestLoopStats = { fps: 60, frameMs: 16.67 };
  const visibleScratch = new Uint8Array(4096), dummyObj = makeBackendObject3D(ctx);

  function applyDrawOrderMode() {
    const grp = batcher.group; if (!grp) return;
    const key = srpEnabled ? 'ftSrpSortedOrder' : 'ftOriginalIndex';
    const ordered = grp.children.slice().sort((a, b) => (a.userData[key] ?? 0) - (b.userData[key] ?? 0));
    grp.children.length = 0;
    for (let i = 0; i < ordered.length; i += 1) { ordered[i].renderOrder = 10 + i; grp.children.push(ordered[i]); }
  }

  function rebuildPlaza(nextCount) {
    statueCount = Math.max(1, Math.min(4096, Math.trunc(nextCount) || 1000));
    descriptors = buildSrpStatuePlazaDescriptors(statueCount, { pedestalTopY: 0.48 }); dynamicIndices = [];
    if (plinthInstancedMesh) { scene.remove(plinthInstancedMesh); plinthInstancedMesh.dispose(); }
    plinthInstancedMesh = makeBackendInstancedMesh(ctx, plinthGeo, plinthMat, statueCount); plinthInstancedMesh.renderOrder = 2;

    const specs = new Array(statueCount);
    for (let i = 0; i < statueCount; i += 1) {
      const d = descriptors[i]; if (d.isDynamicMover) dynamicIndices.push(i);
      specs[i] = { ...d, materialId: `mat_bucket_${d.variantIndex}`, geometry: statueGeometries[d.statueTypeIndex], material: variantMaterials[d.variantIndex], radius: archetypeLoadResult.archetypes[d.statueTypeIndex].boundingRadius };
      dummyObj.position.set(d.x, 0, d.z); dummyObj.scale.set(d.scale * 0.96, d.plinthHeight, d.scale * 0.96); dummyObj.rotation.set(0, d.rotY, 0);
      dummyObj.updateMatrix(); plinthInstancedMesh.setMatrixAt(i, dummyObj.matrix);
    }
    plinthInstancedMesh.instanceMatrix.needsUpdate = true; scene.add(plinthInstancedMesh);
    batcher.setInstances(specs); batcher.flushDirtyRanges(); batcher.flushMaterialDirtyRanges();

    let activeFrameId = -1, lastVariantInFrame = -1;
    const children = batcher.group.children;
    for (let sortedIdx = 0; sortedIdx < children.length; sortedIdx += 1) {
      const mesh = children[sortedIdx], slot = mesh.userData.ftSrpSlot, desc = descriptors[slot], vIdx = desc ? desc.variantIndex : 0;
      mesh.frustumCulled = false; mesh.matrixAutoUpdate = false;
      mesh.userData.ftSrpSortedOrder = sortedIdx; mesh.userData.ftOriginalIndex = desc ? desc.index : slot;
      mesh.onBeforeRender = () => {
        if (renderer.info.programs.length !== boundPrograms.size) bindSrpUboOnCompiledPrograms(gl, renderer, boundPrograms, SRP_UBO_BINDING_INDEX);
        const rFrame = renderer.info.render.frame;
        if (rFrame !== activeFrameId) { activeFrameId = rFrame; lastVariantInFrame = -1; }
        if (vIdx !== lastVariantInFrame) { measuredPipeSwitches += 1; lastVariantInFrame = vIdx; }
        if (srpEnabled) {
          gl.bindBufferRange(gl.UNIFORM_BUFFER, SRP_UBO_BINDING_INDEX, batcher.getWebGl2Ubo(), slot * slotStrideBytes, slotStrideBytes);
        } else {
          gl.bindBuffer(gl.UNIFORM_BUFFER, naiveScratchUbo);
          gl.bufferSubData(gl.UNIFORM_BUFFER, 0, batcher.getPerObjectBufferView(), slot * slotStrideFloats, FT_SRP_PER_OBJECT_PAYLOAD_FLOATS);
          gl.bindBufferRange(gl.UNIFORM_BUFFER, SRP_UBO_BINDING_INDEX, naiveScratchUbo, 0, slotStrideBytes);
          measuredUploadBytes += FT_SRP_PER_OBJECT_PAYLOAD_BYTES; measuredUploadRanges += 1;
        }
      };
    }
    renderer.compile(scene, camera); bindSrpUboOnCompiledPrograms(gl, renderer, boundPrograms, SRP_UBO_BINDING_INDEX);
    if (!baselineProgramCount) baselineProgramCount = renderer.info.programs.length;
    applyDrawOrderMode();
  }

  function renderSingleFrame(dtSec, camAlreadyUpdated = false) {
    if (disposed) return;
    if (!camAlreadyUpdated) camBinder?.update(dtSec);
    if (dynamicRotation && dynamicIndices.length > 0) {
      simTimeSec += dtSec; const deltaAngle = simTimeSec * 1.65;
      for (let k = 0; k < dynamicIndices.length; k += 1) { const d = descriptors[dynamicIndices[k]]; batcher.updateObject(d.itemId, { rotY: d.baseRotY + deltaAngle }); }
    }
    const bStats = batcher.update(camera), bucketVis = [0, 0, 0, 0, 0, 0], children = batcher.group.children;
    for (let i = 0; i < children.length; i += 1) {
      const m = children[i], idx = m.userData.ftOriginalIndex ?? i, v = m.visible ? 1 : 0;
      visibleScratch[idx] = v; if (v && descriptors[idx]) bucketVis[descriptors[idx].variantIndex] += 1;
    }
    naiveVisibleSwitches = countNaiveScatteredPipelineSwitches(descriptors, visibleScratch);
    measuredPipeSwitches = 0; measuredUploadBytes = 0; measuredUploadRanges = 0; measuredMatUploadBytes = bStats.perMaterialDirtyUploadBytes;
    renderer.render(scene, camera);
    if (srpEnabled) { measuredUploadBytes = bStats.dirtyUploadBytes; measuredUploadRanges = bStats.dirtyRangeCount; }
    probeStats = webGpuProbe.sample(batcher, submitMode, naiveVisibleSwitches, bStats.visibleTotal);
    for (let b = 0; b < 6; b += 1) legendCountSpans[b].textContent = String(bucketVis[b]);
  }

  function refreshHudText() {
    const bStats = batcher.getStats();
    doc.getElementById('st-fps').textContent = latestLoopStats.fps > 0 ? `${latestLoopStats.fps.toFixed(1)} FPS · ${latestLoopStats.frameMs.toFixed(2)} ms` : '测量中…';
    doc.getElementById('st-dc').textContent = `${bStats.drawCalls.toLocaleString()} / ${statueCount.toLocaleString()} DC (总 ${renderer.info.render.calls.toLocaleString()})`;
    const redPct = naiveVisibleSwitches > 0 ? (((naiveVisibleSwitches - Math.min(naiveVisibleSwitches, measuredPipeSwitches)) / naiveVisibleSwitches) * 100).toFixed(1) : '0.0';
    const pipeEl = doc.getElementById('st-pipe'), bgEl = doc.getElementById('st-bg'), upEl = doc.getElementById('st-upload');
    pipeEl.className = srpEnabled ? 'v ok' : 'v warn';
    pipeEl.textContent = srpEnabled ? `${measuredPipeSwitches} 次 ≤ 6（较传统直画 ${naiveVisibleSwitches} 次立降 -${redPct}%）` : `${measuredPipeSwitches} 次（散乱切 Shader · 切 SRP 可降至 ≤6）`;
    if (bgEl) {
      bgEl.className = probeStats.perObjectBindGroupCalls === 0 ? 'v ok' : 'v warn';
      bgEl.textContent = submitMode === SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE
        ? `逐物 0 次 · 桶级 ${probeStats.bucketBindGroup0Calls} 次 (firstInstance=slot)`
        : `逐物 ${probeStats.perObjectBindGroupCalls.toLocaleString()} 次（${submitMode === SRP_SUBMIT_MODES.DYNAMIC_OFFSET ? 'DynamicOffset' : '传统散乱'}）`;
    }
    upEl.className = (srpEnabled && measuredUploadBytes === 0 && measuredMatUploadBytes === 0) ? 'v ok' : 'v warn';
    upEl.textContent = srpEnabled
      ? `Obj ${formatBytes(measuredUploadBytes)}(${measuredUploadRanges}段) · Mat ${formatBytes(measuredMatUploadBytes)} (${bStats.materialSlotCount}槽)`
      : `Obj ${formatBytes(measuredUploadBytes)}/帧（${measuredUploadRanges} 次逐物上传）`;
    const progDelta = Math.max(0, renderer.info.programs.length - baselineProgramCount);
    const srcTag = archetypeLoadResult?.source === 'ftvm_real_scans' ? '5类真扫描 .ftvm' : '5类程序化精雕 (--no-commercial)';
    doc.getElementById('st-source').textContent = `${srcTag} · UBO/SSBO(${slotStrideBytes}B) · PSO Δ=${progDelta}`;
    const tplTris = archetypeLoadResult ? archetypeLoadResult.archetypes.reduce((s, a) => s + a.triCount, 0) : 0;
    doc.getElementById('st-tris').textContent = `模板 ${tplTris.toLocaleString()} 面`;
  }

  function pickStatueByRay({ rayOrigin, rayDir, intersectRayAabb }) {
    let best = null, bestT = Infinity;
    for (let i = 0; i < descriptors.length; i += 1) {
      const d = descriptors[i], arch = SRP_STATUE_ARCHETYPES[d.statueTypeIndex] || SRP_STATUE_ARCHETYPES[0];
      const r = 0.88 * d.scale, h = 2.65 * d.scale, mn = [d.x - r, d.plinthHeight, d.z - r], mx = [d.x + r, d.plinthHeight + h, d.z + r];
      const t = intersectRayAabb(rayOrigin, rayDir, mn, mx);
      if (t >= 0 && t < bestT) {
        bestT = t; const bMeta = SRP_VARIANT_BUCKET_META[d.variantIndex] || SRP_VARIANT_BUCKET_META[0];
        best = {
          id: d.itemId, name: `${arch.shortLabel} #${d.index}`, kind: `SRP 变体桶 B${d.variantIndex}`, track: 'FT-SingleObject (SRP)',
          position: [d.x, d.plinthHeight + h * 0.5, d.z], bounds: { min: mn, max: mx }, material: bMeta.shortName, distance: t,
          extra: { 'Obj/Mat槽': `#${d.index} / M#${d.variantIndex}`, 'PBR': `R=${d.roughness.toFixed(2)} M=${d.metallic.toFixed(2)}`, '动态槽': d.isDynamicMover ? '10% 旋转' : '静止 0B' },
        };
      }
    }
    return best;
  }

  const syncBtn = (id, attr, val) => { const el = doc.getElementById(id); if (el) for (const b of el.querySelectorAll('button')) b.classList.toggle('active', b.getAttribute(attr) === String(val)); };
  host = createFtShowcaseHost({
    THREE: rawNs, renderer, scene, camera, windowObj: win, docObj: doc, loopMode: FT_LOOP_MODES.CHANNEL_UNCAPPED,
    thermalPacing: initialUncapped ? FT_THERMAL_PACING_MODES.UNCAPPED : FT_THERMAL_PACING_MODES.VSYNC_60, maxDpr: 1.5, autoStart: false,
    cameraOptions: { eye: CAM_PRESETS.plaza_overview.eye, target: CAM_PRESETS.plaza_overview.target, moveSpeed: 28, maxSpeed: 320 },
    ignorePredicate: () => true, pickProvider: pickStatueByRay,
    onPacingChange: (m) => syncBtn('grp-pace', 'data-pace', m), onFrame: (dt) => { renderSingleFrame(dt, true); },
    onUiOverlay: () => { refreshHudText(); }, onStats1s: (st) => { latestLoopStats = st; refreshHudText(); },
  });
  camBinder = host.camBinder; const frameLoop = host.loop;

  archetypeLoadResult = await loadSrpStatueArchetypeMeshes({ noCommercial: forceNoCommercial, targetMaxTris: 6500 });
  statueGeometries = archetypeLoadResult.archetypes.map((m) => {
    const g = driver.createBufferGeometry({
      attributes: { position: { array: m.positions, itemSize: 3 }, normal: { array: m.normals, itemSize: 3 }, uv: { array: m.uvs, itemSize: 2 } },
      index: m.indices,
    });
    g.computeBoundingSphere?.(); return g;
  });
  doc.getElementById('top-asset-pill').textContent = archetypeLoadResult.source === 'ftvm_real_scans'
    ? `真源已就绪：${SRP_STATUE_ARCHETYPES.map((a) => a.shortLabel).join(' / ')}` : '无商业资产降级：5 类程序化精雕雕像 (0 404)';

  rebuildPlaza(1000); renderSingleFrame(0.016); renderSingleFrame(0.016); refreshHudText(); host.start();

  const api = {
    ready: true, waitUntilReady: async () => api.getStats(),
    setCount(cnt) { rebuildPlaza(cnt); syncBtn('grp-scale', 'data-count', statueCount); renderSingleFrame(0.016); renderSingleFrame(0.016); refreshHudText(); return api.getStats(); },
    setScale(cnt) { return api.setCount(cnt); },
    setSubmitMode(nextMode) {
      submitMode = Object.values(SRP_SUBMIT_MODES).includes(nextMode) ? nextMode : SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE;
      srpEnabled = submitMode !== SRP_SUBMIT_MODES.LEGACY_SCATTERED; syncBtn('grp-submit', 'data-submit', submitMode);
      const tag = doc.getElementById('st-ab-tag');
      if (tag) { tag.textContent = submitMode === SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE ? 'STORAGE (0 BG)' : (submitMode === SRP_SUBMIT_MODES.DYNAMIC_OFFSET ? 'DYNAMIC OFFSET' : 'LEGACY OFF'); tag.className = srpEnabled ? 'ok' : 'warn'; }
      applyDrawOrderMode(); renderSingleFrame(0.016); refreshHudText(); return api.getStats();
    },
    setSrpEnabled(flag) { return api.setSubmitMode(flag ? SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE : SRP_SUBMIT_MODES.LEGACY_SCATTERED); },
    setMaterialCustomParam(bucketIdx, fieldName, val) { applyStatueMaterialHotParam(batcher, variantMaterials, bucketIdx, fieldName, val); renderSingleFrame(0.016); refreshHudText(); return api.getStats(); },
    setViewMode(nextMode) {
      viewMode = (nextMode === 'variant_buckets' || nextMode === 'heatmap' || nextMode === 'buckets') ? 'variant_buckets' : 'pbr';
      for (const m of variantMaterials) m.uniforms.uViewMode.value = viewMode === 'variant_buckets' ? 1.0 : 0.0;
      doc.getElementById('st-view-label').textContent = viewMode === 'variant_buckets' ? '6 变体分桶热力' : 'FT_PBR 写实';
      syncBtn('grp-view', 'data-view', viewMode); renderSingleFrame(0.016); refreshHudText(); return api.getStats();
    },
    setDynamicRotation(flag) {
      dynamicRotation = Boolean(flag); const btn = doc.getElementById('btn-dyn-rot'); btn.classList.toggle('active', dynamicRotation);
      btn.textContent = `动态旋转 10% 雕像（验合并脏段）：${dynamicRotation ? '开' : '关'}`;
      if (!dynamicRotation) batcher.flushDirtyRanges();
      renderSingleFrame(0.016); refreshHudText(); return api.getStats();
    },
    setDynamicTenPercent(flag) { return api.setDynamicRotation(flag); },
    setThermalPacing(mode) { host.setThermalPacing(mode); syncBtn('grp-pace', 'data-pace', host.getThermalPacing()); refreshHudText(); return api.getStats(); },
    setCameraPreset(id) {
      const p = CAM_PRESETS[id] || CAM_PRESETS.plaza_overview;
      camBinder.lookAt(p.eye, p.target, true); syncBtn('grp-cam', 'data-cam', CAM_PRESETS[id] ? id : 'plaza_overview');
      renderSingleFrame(0.016); refreshHudText(); return api.getStats();
    },
    stepFrames(n = 2, dt = 0.016) { const s = Math.max(1, Math.min(120, Math.trunc(n) || 1)); for (let i = 0; i < s; i += 1) renderSingleFrame(dt); refreshHudText(); return api.getStats(); },
    getStats() {
      const b = batcher.getStats(), red = naiveVisibleSwitches > 0 ? Number((((naiveVisibleSwitches - Math.min(naiveVisibleSwitches, measuredPipeSwitches)) / naiveVisibleSwitches) * 100).toFixed(2)) : 0;
      return {
        ready: true, assetSource: archetypeLoadResult.source, statueCount, visibleStatues: b.visibleTotal, culledStatues: b.culledCount,
        drawCalls: b.drawCalls, rendererDrawCalls: renderer.info.render.calls, srpEnabled, submitMode,
        pipelineSwitches: measuredPipeSwitches, batcherBucketSwitches: b.pipelineSwitches, naivePipelineSwitches: naiveVisibleSwitches, switchReductionPct: red,
        perObjectBindGroupCalls: probeStats.perObjectBindGroupCalls, bucketBindGroup0Calls: probeStats.bucketBindGroup0Calls, firstInstanceVerified: probeStats.firstInstanceActive,
        dirtyUploadBytes: measuredUploadBytes, dirtyRangeCount: measuredUploadRanges, perMaterialDirtyUploadBytes: measuredMatUploadBytes, materialSlotCount: b.materialSlotCount,
        slotStrideBytes, viewMode, dynamicRotation, dynamicCount: dynamicIndices.length, thermalPacing: frameLoop.getThermalPacing(),
        fps: latestLoopStats.fps, frameMs: latestLoopStats.frameMs, buckets: batcher.getBuckets(),
        archetypes: archetypeLoadResult.archetypes.map((a) => ({ id: a.id, label: a.label, lodLevel: a.lodLevel, triCount: a.triCount, minY: a.minY, height: Number(a.height.toFixed(3)) })),
        threeMemory: { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs.length, programDelta: Math.max(0, renderer.info.programs.length - baselineProgramCount) },
        glError: gl.getError(),
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true; win.removeEventListener('beforeunload', onBeforeUnload);
      frameLoop.dispose(); camBinder.dispose(); host.dispose(); batcher.dispose(); env.dispose();
      if (plinthInstancedMesh) { scene.remove(plinthInstancedMesh); plinthInstancedMesh.dispose(); plinthInstancedMesh = null; }
      plinthGeo.dispose(); plinthMat.dispose(); statueGeometries.forEach((g) => g.dispose()); variantMaterials.forEach((m) => m.dispose());
      gl.deleteBuffer(naiveScratchUbo); boundPrograms.clear(); renderer.dispose();
      if (win.__FT_SRP_STATUES_API__ === api) delete win.__FT_SRP_STATUES_API__;
    },
  };

  doc.getElementById('btn-collapse-top').addEventListener('click', () => doc.body.classList.add('top-collapsed'));
  doc.getElementById('btn-restore-top').addEventListener('click', () => doc.body.classList.remove('top-collapsed'));
  doc.getElementById('grp-submit')?.addEventListener('click', (e) => { const m = e.target.closest('button')?.dataset?.submit; if (m) api.setSubmitMode(m); });
  doc.getElementById('btn-dyn-rot').addEventListener('click', () => api.setDynamicRotation(!dynamicRotation));
  doc.getElementById('grp-scale').addEventListener('click', (e) => { const c = e.target.closest('button')?.dataset?.count; if (c) api.setCount(Number(c)); });
  doc.getElementById('grp-view').addEventListener('click', (e) => { const v = e.target.closest('button')?.dataset?.view; if (v) api.setViewMode(v); });
  doc.getElementById('grp-pace').addEventListener('click', (e) => { const p = e.target.closest('button')?.dataset?.pace; if (p) api.setThermalPacing(p); });
  doc.getElementById('grp-cam').addEventListener('click', (e) => { const c = e.target.closest('button')?.dataset?.cam; if (c) api.setCameraPreset(c); });
  const selMat = doc.getElementById('sel-mat-bucket'), rngRim = doc.getElementById('rng-mat-rim'), rngEm = doc.getElementById('rng-mat-emissive');
  rngRim?.addEventListener('input', () => api.setMaterialCustomParam(Number(selMat?.value || 0), 'rimBoost', Number(rngRim.value)));
  rngEm?.addEventListener('input', () => api.setMaterialCustomParam(Number(selMat?.value || 0), 'emissiveBoost', Number(rngEm.value)));
  if (initialUncapped) syncBtn('grp-pace', 'data-pace', 'uncapped');
  const onBeforeUnload = () => api.dispose();
  win.addEventListener('beforeunload', onBeforeUnload); win.__FT_SRP_STATUES_API__ = api; return api;
}
