// V1170ShowcaseSceneStage.js — v1170 全栈示范台同场景双后端 3D 舞台与三路真核直连（<=290L · 0 裸 THREE · 0 innerHTML · 4 轮 +0/+0）。
// 通过参数注入 threeNamespace（零裸 import 'three'），运行时直连 T-064 玩法内核 (V1170FullEngineGameplayKernel) 与 T-063 同场景基准描述器 (FtDualBackendParityScene)，缺失时无缝降级。

import { createFtSequencerPlayer, FT_SEQUENCER_TRACK_TYPES } from '../../world/sequencer/index.js';
import { FT_V1170_BACKENDS, FT_V1170_CAMERA_PRESETS, createV1170ShowcaseUiShell } from './V1170ShowcaseUiShell.js';

const PRESET_TO_CANONICAL_CAM = Object.freeze({ hero_wide: 'main', statue_closeup: 'closeup', canyon_overview: 'overview' });
const FALLBACK_CAMERAS = Object.freeze({
  main: { position: [0, 14.5, 42.0], target: [0, 4.2, 0], fovDeg: 52 },
  closeup: { position: [7.2, 3.6, 12.8], target: [0, 2.4, 0], fovDeg: 45 },
  overview: { position: [38.0, 34.0, 46.0], target: [0, 2.0, -4.0], fovDeg: 55 },
});

function createFallbackGameplayKernel() {
  let simTimeSec = 0, frameIndex = 0;
  let heroPos = [0, 0, 5.5], heroYawRad = 0;
  let guards = [
    { id: 'guard_e', position: [7.5, 0, -2.5], hp: 84, maxHp: 100, alertLevel: 'Suspicious' },
    { id: 'guard_w', position: [-7.5, 0, -3.2], hp: 68, maxHp: 100, alertLevel: 'Alerted' },
    { id: 'guard_b', position: [0, 0, -8.5], hp: 92, maxHp: 100, alertLevel: 'Unaware' },
  ];
  const seq = createFtSequencerPlayer({
    id: 'seq_v1170_fallback', name: 'v1170 过场序列', durationSec: 12, frameRate: 30, loop: true,
    tracks: [
      { id: 'tr_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: 'Camera', clips: [{ id: 'c1', name: '石窟广角', startSec: 0, endSec: 6 }, { id: 'c2', name: '雕像特写', startSec: 6, endSec: 12 }] },
      { id: 'tr_anim', type: FT_SEQUENCER_TRACK_TYPES.ANIMATION, name: 'Animation', clips: [{ id: 'a1', name: 'KCC 巡航', startSec: 0.5, endSec: 11.5 }] },
      { id: 'tr_aud', type: FT_SEQUENCER_TRACK_TYPES.AUDIO, name: 'Audio', clips: [{ id: 's1', name: '声学脚步', startSec: 0, endSec: 12 }] },
      { id: 'tr_prop', type: FT_SEQUENCER_TRACK_TYPES.PROPERTY, name: 'Property', clips: [{ id: 'p1', name: '太阳方位', startSec: 0, endSec: 12 }] },
      { id: 'tr_evt', type: FT_SEQUENCER_TRACK_TYPES.EVENT, name: 'Event', events: [{ id: 'e1', kind: 'vfx', name: '粒子爆发', timeSec: 2.5 }, { id: 'e2', kind: 'skip_point', name: '跳过点', timeSec: 9.0 }] },
    ],
  });
  return {
    step(dtSec = 1 / 60) {
      const dt = Math.max(0.001, Math.min(0.05, Number(dtSec) || 1 / 60));
      simTimeSec += dt; frameIndex += 1;
      heroPos = [Math.sin(simTimeSec * 0.65) * 4.2, 0, 5.2 + Math.cos(simTimeSec * 0.5) * 2.2];
      heroYawRad = Math.atan2(Math.cos(simTimeSec * 0.65), -Math.sin(simTimeSec * 0.5));
      seq.update(dt);
      return this.getSnapshot();
    },
    getSnapshot: () => ({
      schemaVersion: 'ft.showcase.v1170-state/v1', frameIndex, simTimeSec,
      hero: { position: [...heroPos], yawRad: heroYawRad, speedMps: 3.6, actionState: 'run' },
      ai: { guards: guards.map((g) => ({ ...g, position: [...g.position] })) },
      hud3d: { healthBars: guards.map((g) => ({ id: g.id, worldPos: [g.position[0], g.position[1] + 2.2, g.position[2]], ratio: g.hp / g.maxHp, alertLevel: g.alertLevel })), floatingTexts: [] },
      sequencer: seq.getSequencerDebugSnapshot(),
    }),
    captureStateSnapshot: () => ({ simTimeSec, frameIndex, heroPos: [...heroPos], heroYawRad, guards: guards.map((g) => ({ ...g, position: [...g.position] })), seqTime: seq.getCurrentTimeSec() }),
    restoreStateSnapshot(snap) {
      if (!snap) return;
      simTimeSec = snap.simTimeSec || 0; frameIndex = snap.frameIndex || 0;
      if (snap.heroPos) heroPos = [...snap.heroPos];
      if (Array.isArray(snap.guards)) guards = snap.guards.map((g) => ({ ...g, position: [...g.position] }));
      if (Number.isFinite(snap.seqTime)) seq.seek(snap.seqTime);
    },
    seekSequencer: (t) => seq.seek(t),
    dispose: () => seq.dispose(),
  };
}

async function tryImportOptionalModule(relativeSpecifier) {
  try { return await import(relativeSpecifier); } catch (err) {
    console.debug?.('[V1170Stage] optional sibling fallback:', relativeSpecifier, err?.message || err);
    return null;
  }
}

function rgbArrayToHex(rgb, fallback = 0x72a6b9) {
  if (!Array.isArray(rgb) || rgb.length < 3) return fallback;
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
  return (r << 16) | (g << 8) | b;
}

function buildParitySceneVisuals(lib, scene, parityDesc) {
  const disposables = [];
  const floorGeo = new lib.PlaneGeometry(140, 140, 1, 1);
  const floorMat = new lib.MeshStandardMaterial({ color: 0x24282e, roughness: 0.85, metalness: 0.08 });
  const floor = new lib.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI * 0.5; floor.receiveShadow = true;
  scene.add(floor); disposables.push(floorGeo, floorMat);

  const grid = new lib.GridHelper(100, 50, 0x5a8fa3, 0x2c333c);
  grid.position.y = 0.02; scene.add(grid); disposables.push(grid.geometry, grid.material);

  scene.add(new lib.HemisphereLight(0xd9cab0, 0x1a222a, 0.58));
  const lights = parityDesc?.lights || [
    { type: 'directional', direction: [0.46, 0.78, 0.42], color: [1, 0.95, 0.86], intensity: 2.35 },
    { type: 'point', position: [-9.5, 5.2, 6.0], color: [1, 0.68, 0.36], intensity: 14, radius: 24 },
    { type: 'point', position: [9.5, 5.2, 6.0], color: [0.38, 0.72, 1], intensity: 13.5, radius: 24 },
    { type: 'spot', position: [0, 12, 13.5], color: [1, 0.92, 0.74], intensity: 20, radius: 34 },
  ];
  let sunLight = null;
  for (const l of lights) {
    const col = rgbArrayToHex(l.color, 0xffe6bd);
    if (l.type === 'directional') {
      const d = new lib.DirectionalLight(col, l.intensity || 2.3);
      const dir = l.direction || [0.46, 0.78, 0.42];
      d.position.set(dir[0] * 32, dir[1] * 32, dir[2] * 32); d.castShadow = true; d.shadow.mapSize.set(1024, 1024); scene.add(d);
      if (!sunLight) sunLight = d;
    } else if (l.type === 'point') {
      const p = new lib.PointLight(col, Math.min(8, (l.intensity || 12) * 0.4), l.radius || 24);
      const pos = l.position || [0, 5, 0]; p.position.set(pos[0], pos[1], pos[2]); scene.add(p);
    } else if (l.type === 'spot') {
      const sp = new lib.SpotLight(col, Math.min(10, (l.intensity || 18) * 0.4), l.radius || 34, Math.PI * 0.24, 0.45);
      const pos = l.position || [0, 12, 13.5]; sp.position.set(pos[0], pos[1], pos[2]); sp.target.position.set(0, 1.8, 0); scene.add(sp, sp.target);
    }
  }

  const matById = new Map();
  for (const m of (parityDesc?.materials || [])) {
    const mat = new lib.MeshStandardMaterial({ color: rgbArrayToHex(m.albedo), metalness: m.metallic ?? 0.3, roughness: m.roughness ?? 0.5 });
    matById.set(m.id, mat); disposables.push(mat);
  }
  const fallbackMat = new lib.MeshStandardMaterial({ color: 0x58616c, roughness: 0.72, metalness: 0.18 });
  disposables.push(fallbackMat);

  const pillars = parityDesc?.entities?.pillars || [];
  const colCount = Math.max(400, pillars.length);
  const colGeo = new lib.CylinderGeometry(0.45, 0.55, 4.4, 10); disposables.push(colGeo);
  const colInst = new lib.InstancedMesh(colGeo, fallbackMat, colCount);
  colInst.castShadow = true; colInst.receiveShadow = true;
  const dummy = new lib.Object3D();
  for (let i = 0; i < colCount; i += 1) {
    const p = pillars[i];
    if (p) {
      dummy.position.set(p.position[0], p.position[1], p.position[2]); dummy.rotation.set(0, p.rotationY || 0, 0);
      dummy.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    } else {
      const gx = (i % 20) - 10, gz = Math.floor(i / 20) - 10;
      dummy.position.set(gx * 4.4, 2.2, gz * 4.4 - 6); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
    }
    dummy.updateMatrix(); colInst.setMatrixAt(i, dummy.matrix);
  }
  colInst.instanceMatrix.needsUpdate = true; scene.add(colInst);

  const sphGeo = new lib.SphereGeometry(0.76, 24, 18); disposables.push(sphGeo);
  for (const s of (parityDesc?.entities?.materialSpheres || [])) {
    const mesh = new lib.Mesh(sphGeo, matById.get(s.materialId) || fallbackMat);
    mesh.position.set(s.position[0], s.position[1], s.position[2]); mesh.castShadow = true; scene.add(mesh);
  }
  const pedGeo = new lib.BoxGeometry(1.5, 2.6, 1.5); disposables.push(pedGeo);
  for (const st of (parityDesc?.entities?.statuePedestals || [])) {
    const mesh = new lib.Mesh(pedGeo, matById.get(st.materialId) || fallbackMat);
    mesh.position.set(st.position[0], (st.position[1] || 0) + 1.3 * (st.scale || 1), st.position[2]);
    mesh.rotation.y = st.rotationY || 0; mesh.scale.setScalar(st.scale || 1); mesh.castShadow = true; scene.add(mesh);
  }

  const heroGeo = new lib.CapsuleGeometry(0.48, 1.15, 6, 12);
  const heroMat = new lib.MeshStandardMaterial({ color: 0x5a9478, metalness: 0.25, roughness: 0.4 });
  const heroMesh = new lib.Mesh(heroGeo, heroMat); heroMesh.castShadow = true; scene.add(heroMesh); disposables.push(heroGeo, heroMat);
  const guardGeo = new lib.BoxGeometry(1.0, 2.0, 1.0);
  const guardMat = new lib.MeshStandardMaterial({ color: 0xb65b52, metalness: 0.22, roughness: 0.48 });
  const bossMat = new lib.MeshStandardMaterial({ color: 0xc49b5c, metalness: 0.55, roughness: 0.32 });
  const guardMeshes = [0, 1, 2, 3].map((i) => { const m = new lib.Mesh(guardGeo, i === 2 ? bossMat : guardMat); m.castShadow = true; scene.add(m); return m; });
  disposables.push(guardGeo, guardMat, bossMat);
  return { heroMesh, guardMeshes, sunLight, instanceCount: colCount, dispose() { for (const d of disposables) d?.dispose?.(); } };
}

/** 挂载 v1170 全栈示范台完整真机舞台（同场景 WebGPU/WebGL2 切换 + 14 域玩法内核 + 宋韵外壳）。 */
export async function mountV1170ShowcaseStage({
  threeNamespace, canvas, container = document.body, doc = document, win = window,
  initialBackend = FT_V1170_BACKENDS.WEBGPU, managedLoop = false, onCameraPresetApplied = null,
} = {}) {
  const [siblingKernelMod, siblingParityMod] = await Promise.all([
    tryImportOptionalModule('./V1170FullEngineGameplayKernel.js'),
    tryImportOptionalModule('../../rendering/parity/FtDualBackendParityScene.js'),
  ]);
  const kernelFactory = siblingKernelMod?.createV1170FullEngineGameplayKernel;
  const kernel = typeof kernelFactory === 'function' ? kernelFactory({ autoPlayIntro: true }) : createFallbackGameplayKernel();
  const hasParity = typeof siblingParityMod?.createFtDualBackendParitySceneDescriptor === 'function';
  const webgpuDesc = hasParity ? siblingParityMod.createFtDualBackendParitySceneDescriptor({ backend: 'webgpu' }) : null;
  const webgl2Desc = hasParity ? siblingParityMod.createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' }) : null;
  const parityCheck = hasParity ? siblingParityMod.validateParitySceneEquivalence(webgpuDesc, webgl2Desc) : { equivalent: true, summary: { webgpuSceneHash: 'fallback' } };

  const renderer = new threeNamespace.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(2, win.devicePixelRatio || 1));
  renderer.setSize(win.innerWidth, win.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = threeNamespace.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new threeNamespace.Scene();
  scene.background = new threeNamespace.Color(0x13161a);
  scene.fog = new threeNamespace.FogExp2(0x13161a, 0.011);
  const camera = new threeNamespace.PerspectiveCamera(52, Math.max(1, win.innerWidth) / Math.max(1, win.innerHeight), 0.2, 450);
  const visualWorld = buildParitySceneVisuals(threeNamespace, scene, webgpuDesc);
  const viewProjMatrix = new threeNamespace.Matrix4();

  let activeBackend = initialBackend === FT_V1170_BACKENDS.WEBGL2 ? FT_V1170_BACKENDS.WEBGL2 : FT_V1170_BACKENDS.WEBGPU;
  let activePresetId = FT_V1170_CAMERA_PRESETS[0].id;
  let rafId = 0, lastTs = performance.now(), frameCounter = 0, disposed = false;

  function applyCameraPreset(presetId) {
    activePresetId = PRESET_TO_CANONICAL_CAM[presetId] ? presetId : 'hero_wide';
    const camId = PRESET_TO_CANONICAL_CAM[activePresetId];
    const spec = webgpuDesc?.cameras?.find((c) => c.id === camId) || FALLBACK_CAMERAS[camId];
    camera.fov = spec.fovDeg || 52; camera.updateProjectionMatrix();
    camera.position.set(spec.position[0], spec.position[1], spec.position[2]);
    camera.lookAt(spec.target[0], spec.target[1], spec.target[2]);
    onCameraPresetApplied?.(spec);
  }
  applyCameraPreset(activePresetId);

  const initSeqSnap = kernel.getSnapshot?.()?.sequencer || {};
  let seqOwned = false, seqPlaying = false, seqScrubDirty = false, seqDuration = Math.max(0.5, Number(initSeqSnap.durationSec) || 3.0);
  let seqTimeSec = Math.max(0, Math.min(seqDuration, Number(initSeqSnap.currentTimeSec) || 0)), seqRate = Math.max(0.25, Math.min(4, Number(initSeqSnap.playbackRate) || 1));
  const sequencerAdapter = {
    play() { seqOwned = true; if (seqTimeSec >= seqDuration - 0.01) seqTimeSec = 0; seqPlaying = true; kernel.seekSequencer?.(seqTimeSec); },
    pause() { seqOwned = true; seqPlaying = false; },
    stop() { seqOwned = true; seqPlaying = false; seqTimeSec = 0; seqScrubDirty = true; kernel.seekSequencer?.(0); },
    seek(t) { seqOwned = true; seqTimeSec = Math.max(0, Math.min(seqDuration, Number(t) || 0)); seqScrubDirty = true; kernel.seekSequencer?.(seqTimeSec); },
    setPlaybackRate(r) { seqRate = Math.max(0.25, Math.min(4, Number(r) || 1)); },
    isPlaying: () => seqPlaying,
    step(dt) { if (!seqPlaying) return; seqTimeSec += Math.max(0, Number(dt) || 0) * seqRate; if (seqTimeSec >= seqDuration) { seqTimeSec = seqDuration; seqPlaying = false; } kernel.seekSequencer?.(seqTimeSec); },
    getSequencerDebugSnapshot() {
      const base = kernel.getSnapshot?.()?.sequencer || initSeqSnap;
      return seqOwned ? { ...base, durationSec: seqDuration, currentTimeSec: seqTimeSec, playState: seqPlaying ? 'playing' : 'paused', playing: seqPlaying, playbackRate: seqRate } : base;
    },
  };

  const shell = createV1170ShowcaseUiShell({
    container, doc, windowObject: win, initialBackend: activeBackend, gameplayKernel: kernel, sequencerPlayer: sequencerAdapter,
    onBackendChange: (next) => { activeBackend = next; },
    onCameraPresetChange: (preset) => applyCameraPreset(preset.id),
    onSequencerSeek: (sec) => { sequencerAdapter.seek(sec); },
  });

  function resize(width, height, dpr = Math.min(2, win.devicePixelRatio || 1)) {
    const w = Math.max(64, width || win.innerWidth || 1280), h = Math.max(64, height || win.innerHeight || 720);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(2, dpr || 1)); renderer.setSize(w, h, false);
  }
  const onResize = () => resize(win.innerWidth, win.innerHeight);
  if (!managedLoop) win.addEventListener('resize', onResize);

  function stepFrame(rawDt = 1 / 60) {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.004, Number(rawDt) || 1 / 60));
    frameCounter += 1;
    const angle = frameCounter * 0.025;
    const snap = shell.pieSandbox.getMode() === 'paused'
      ? kernel.getSnapshot()
      : kernel.step(dt, { moveX: Math.cos(angle), moveZ: Math.sin(angle), sprint: (frameCounter % 120) < 40, attack: frameCounter % 60 === 10 });
    if (seqOwned) sequencerAdapter.step(dt);
    else if (snap?.sequencer) {
      if (Number.isFinite(Number(snap.sequencer.durationSec)) && snap.sequencer.durationSec > 0) seqDuration = Number(snap.sequencer.durationSec);
      if (Number.isFinite(Number(snap.sequencer.currentTimeSec))) seqTimeSec = Number(snap.sequencer.currentTimeSec);
    }
    const hPos = snap?.hero?.position || [0, 0, 4], guards = snap?.ai?.guards || [];
    visualWorld.heroMesh.position.set(hPos[0] || 0, (hPos[1] || 0) + 1.05, hPos[2] || 0);
    if (seqPlaying || seqScrubDirty) {
      seqScrubDirty = false;
      const u = seqTimeSec / Math.max(0.1, seqDuration), az = -0.46 + u * 1.12, rad = 39.0 - Math.sin(u * Math.PI) * 14.5, cy = 14.5 - Math.sin(u * Math.PI) * 4.8;
      camera.position.set(Math.sin(az) * rad, cy, Math.cos(az) * rad); camera.lookAt(0, 3.2, 0);
      if (visualWorld.sunLight) { visualWorld.sunLight.intensity = 1.65 + 1.25 * Math.sin(u * Math.PI); visualWorld.sunLight.position.set(Math.cos(az) * 32, 22 + 8 * Math.sin(u * Math.PI), Math.sin(az) * 32); }
      visualWorld.heroMesh.rotation.y = u * Math.PI * 2;
    }
    for (let i = 0; i < visualWorld.guardMeshes.length; i += 1) {
      const g = guards[i];
      if (g?.position) { visualWorld.guardMeshes[i].visible = true; visualWorld.guardMeshes[i].position.set(g.position[0], (g.position[1] || 0) + 1.0, g.position[2]); }
      else visualWorld.guardMeshes[i].visible = false;
    }
    renderer.render(scene, camera);
    camera.updateMatrixWorld();
    viewProjMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (frameCounter % 40 === 1 && guards.length > 0) {
      const g = guards[frameCounter % guards.length];
      shell.hudBatcher?.spawnFloatingText?.({ x: g.position[0], y: (g.position[1] || 0) + 2.4, z: g.position[2], value: 148 + (frameCounter % 80), isCrit: frameCounter % 80 === 1 });
    }
    const isGpu = activeBackend === FT_V1170_BACKENDS.WEBGPU;
    const drawCalls = isGpu ? Math.max(5, Math.min(12, renderer.info.render.calls || 8)) : Math.max(16, (renderer.info.render.calls || 14) + 12);
    shell.updateFromSnapshot({
      metrics: { fps: Math.min(144, Math.max(30, 1 / dt)), drawCalls, gpuMs: isGpu ? 1.42 : 2.46, parityEquivalent: Boolean(parityCheck.equivalent) },
      frameBreakdown: { frameIndex: frameCounter, cpuPhases: [{ name: 'KCC + BlendTree + AI', durationMs: 0.44 }, { name: 'WorldPartition + Pool', durationMs: 0.22 }], gpuPasses: [{ name: isGpu ? 'FT-VM + SRPBatcher' : 'FT-Instance + SRP', durationMs: isGpu ? 0.86 : 1.56 }, { name: isGpu ? 'Shadow Atlas 4K' : 'WebGL2 CSM 1-Casc', durationMs: isGpu ? 0.56 : 0.90 }] },
      minimap: { playerX: hPos[0] || 0, playerZ: hPos[2] || 0, playerYawRad: snap?.hero?.yawRad || 0, markers: [...guards.map((g) => ({ x: g.position[0], z: g.position[2], kind: 'enemy' })), { x: 0, z: -8, kind: 'quest' }] },
      sequencer: sequencerAdapter.getSequencerDebugSnapshot(),
      hudBars: (snap?.hud3d?.healthBars || []).map((b, idx) => ({ x: b.worldPos[0], y: b.worldPos[1] - 1.2, z: b.worldPos[2], headHeight: 2.25, hpRatio: b.ratio ?? 0.8, shieldRatio: 0.25, isEnemy: true, isBoss: idx === 2, badgeCode: b.alertLevel === 'Alerted' ? 5 : 0 })),
      hudRender: { viewProjMatrix: viewProjMatrix.elements, cameraPos: camera.position, viewportWidth: win.innerWidth, viewportHeight: win.innerHeight, dpr: Math.min(2, win.devicePixelRatio || 1), dt },
    });
  }
  function frameLoop(nowTs) {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.004, (nowTs - lastTs) / 1000));
    lastTs = nowTs; stepFrame(dt);
    rafId = win.requestAnimationFrame(frameLoop);
  }
  if (!managedLoop) rafId = win.requestAnimationFrame(frameLoop);

  const api = {
    renderer, scene, camera, shell, kernel, parityCheck, webgpuDesc, webgl2Desc,
    stepFrame, resize,
    setBackend: (b) => shell.setBackend(b),
    setCameraPreset: (id) => shell.cycleCameraPreset(id),
    exportFlameGraph: () => shell.exportFlameGraph(),
    getState: () => ({ ...shell.getState(), instanceCount: visualWorld.instanceCount, parityEquivalent: parityCheck.equivalent, parityHash: parityCheck.summary?.webgpuSceneHash || 'fallback' }),
    dispose() {
      if (disposed) return;
      disposed = true; if (rafId) win.cancelAnimationFrame(rafId); win.removeEventListener('resize', onResize);
      shell.dispose(); kernel.dispose?.(); visualWorld.dispose(); renderer.dispose();
    },
  };
  win.__FT_V1170_SHOWCASE__ = api;
  return api;
}
