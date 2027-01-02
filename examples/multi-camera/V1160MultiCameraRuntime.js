// V1160MultiCameraRuntime.js — v1160 多相机渲染栈 (Base+Overlay/30Hz PiP RT/1P~4P分屏共享CSM/32-bit CullingMask) 场景运行时（<=360L · 0 裸 THREE.* · 0 innerHTML · 0 Emoji）。
import * as threeModule from '../../vendor/three/three.module.js';
import {
  FT_MATERIAL_SIDES, FT_SHADOW_MAP_TYPES, FT_TONE_MAPPINGS, makeBackendBoxGeometry,
  makeBackendDirectionalLight, makeBackendGroup, makeBackendMesh, makeBackendOrthoCamera,
  makeBackendPbrMaterial, makeBackendPerspectiveCamera, makeBackendPlaneGeometry,
  makeBackendScene, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import {
  LAYER_WORLD, LAYER_VIEWMODEL, LAYER_MINIMAP_ICON, LAYER_WATER, LAYER_VFX, LAYER_UI3D,
  FT_CAMERA_TYPES, applyCullingMaskToObject, createFtRenderCameraStack,
  createFtPipRenderTargetPool, FT_SPLIT_PRESETS, computeSplitScreenLayout,
} from '../../rendering/camera-stack/index.js';
import { createFtHighFpsThermalBudgetGovernor, createFtSplitScreenBudgetPolicy } from '../../world/performance/index.js';

export const V1160_MODES = Object.freeze({
  OVERLAY_VIEWMODEL: 'overlay_viewmodel',
  PIP_DUAL_RT: 'pip_dual_rt',
  SPLIT_2P: 'split_2p',
  SPLIT_4P: 'split_4p',
});

const makeOpt = (ctx, name, args, fb = null) => (
  typeof ctx.rawThree?.[name] === 'function' ? new ctx.rawThree[name](...args) : (fb ? fb() : null)
);
const makeBasicMat = (ctx, opts) => makeOpt(ctx, 'MeshBasicMaterial', [opts], () => makeBackendPbrMaterial(ctx, opts));

function buildViewmodelWeaponGroup(ctx) {
  const g = makeBackendGroup(ctx, 'FP_Viewmodel_Rifle');
  const bodyMat = makeBackendPbrMaterial(ctx, { color: 0x38434e, roughness: 0.38, metalness: 0.72 });
  const trimMat = makeBackendPbrMaterial(ctx, { color: 0xc49b5c, roughness: 0.3, metalness: 0.85 });
  const glowMat = makeBackendPbrMaterial(ctx, { color: 0x72a6b9, emissive: 0x5a8fa3, emissiveIntensity: 0.9, roughness: 0.25 });
  const mkCyl = (rt, rb, h) => makeOpt(ctx, 'CylinderGeometry', [rt, rb, h, 12], () => makeBackendBoxGeometry(ctx, rt * 2, h, rt * 2));

  const body = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 0.11, 0.14, 0.72), bodyMat);
  const barrel = makeBackendMesh(ctx, mkCyl(0.022, 0.026, 0.62), trimMat);
  barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.02, -0.58);
  const rail = makeBackendMesh(ctx, makeBackendBoxGeometry(ctx, 0.036, 0.024, 0.56), glowMat);
  rail.position.set(0, 0.082, -0.14);
  const scope = makeBackendMesh(ctx, mkCyl(0.028, 0.028, 0.22), bodyMat);
  scope.rotation.x = Math.PI / 2; scope.position.set(0, 0.12, -0.05);
  const muzzle = makeBackendMesh(ctx, mkCyl(0.034, 0.03, 0.09), trimMat);
  muzzle.rotation.x = Math.PI / 2; muzzle.position.set(0, 0.02, -0.92);
  [body, barrel, rail, scope, muzzle].forEach((n) => g.add(n));
  applyCullingMaskToObject(g, LAYER_VIEWMODEL, true);
  return g;
}

function createPipCompositeQuad(ctx, { mirrorX = false, borderColor = 0xc49b5c } = {}) {
  const geo = makeBackendPlaneGeometry(ctx, 1, 1);
  if (mirrorX && geo.attributes?.uv) {
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) uv.setX(i, 1 - uv.getX(i));
    uv.needsUpdate = true;
  }
  const mat = makeBasicMat(ctx, { color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false });
  const quad = makeBackendMesh(ctx, geo, mat);
  quad.position.z = 0; quad.renderOrder = 2;
  const border = makeBackendMesh(ctx, makeBackendPlaneGeometry(ctx, 1.03, 1.05), makeBasicMat(ctx, { color: borderColor, depthTest: false, depthWrite: false, toneMapped: false }));
  border.position.z = -0.2; border.renderOrder = 1;
  const grp = makeBackendGroup(ctx); grp.add(border); grp.add(quad);
  return { group: grp, quad, mat, border };
}

export function createV1160MultiCameraRuntime({ canvas, backendAdapter = null, onTelemetry = null } = {}) {
  const ctx = resolveRenderingBackend(backendAdapter, threeModule);
  const renderer = ctx.driver.createRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
    toneMapping: FT_TONE_MAPPINGS.ACES_FILMIC, toneMappingExposure: 1.06,
    shadowMap: { enabled: true, type: FT_SHADOW_MAP_TYPES.PCF_SOFT },
  });
  renderer.setClearColor?.(0x111214, 1);

  const scene = makeBackendScene(ctx);
  scene.fog = makeOpt(ctx, 'FogExp2', [0x121519, 0.0095]);

  const hemi = makeOpt(ctx, 'HemisphereLight', [0xa8c3ce, 0x2a241d, 0.95]);
  if (hemi) { if (hemi.layers) hemi.layers.mask = 0xffffffff >>> 0; scene.add(hemi); }
  const sun = makeBackendDirectionalLight(ctx, 0xf6e6cb, 2.05);
  sun.position.set(28, 42, 22); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.camera.near = 4; sun.shadow.camera.far = 115;
  const sSpan = 38;
  sun.shadow.camera.left = -sSpan; sun.shadow.camera.right = sSpan;
  sun.shadow.camera.top = sSpan; sun.shadow.camera.bottom = -sSpan;
  sun.shadow.bias = -0.0005;
  if (sun.layers) sun.layers.mask = 0xffffffff >>> 0;
  const fill = makeBackendDirectionalLight(ctx, 0x5a8fa3, 0.72);
  fill.position.set(-24, 18, -22);
  if (fill.layers) fill.layers.mask = 0xffffffff >>> 0;
  scene.add(sun); scene.add(fill);

  const pickTargets = [], disposableGeos = [], disposableMats = [];
  const trackMesh = (geo, mat, name, layerMask, cast = true, recv = true) => {
    disposableGeos.push(geo); disposableMats.push(mat);
    const m = makeBackendMesh(ctx, geo, mat, name);
    m.castShadow = cast; m.receiveShadow = recv;
    applyCullingMaskToObject(m, layerMask, false);
    scene.add(m);
    return m;
  };
  const mkGeo = (name, args, fbArgs = [1, 1, 1]) => makeOpt(ctx, name, args, () => makeBackendBoxGeometry(ctx, ...fbArgs));

  // LAYER_WORLD：宋韵石院地板 + 中央高台 + 四角方塔 + 前景贴脸石墙（验证 1P 武器防穿墙）
  const floor = trackMesh(makeBackendPlaneGeometry(ctx, 140, 140), makeBackendPbrMaterial(ctx, { color: 0x1b2026, roughness: 0.88, metalness: 0.08 }), 'Courtyard_Floor', LAYER_WORLD, false, true);
  floor.rotation.x = -Math.PI / 2;
  const grid = makeOpt(ctx, 'GridHelper', [110, 22, 0x3b4852, 0x242a31], () => makeBackendGroup(ctx, 'GridFallback'));
  grid.position.y = 0.04; applyCullingMaskToObject(grid, LAYER_WORLD, false); scene.add(grid);

  const plinth = trackMesh(mkGeo('CylinderGeometry', [6.8, 7.6, 1.2, 8], [14, 1.2, 14]), makeBackendPbrMaterial(ctx, { color: 0x30373f, roughness: 0.75, metalness: 0.14 }), 'Central_Plinth', LAYER_WORLD);
  plinth.position.set(0, 0.6, 0); pickTargets.push(plinth);
  const spire = trackMesh(makeBackendBoxGeometry(ctx, 2.6, 8.6, 2.6), makeBackendPbrMaterial(ctx, { color: 0x4b6a78, roughness: 0.52, metalness: 0.28 }), 'Central_Monolith', LAYER_WORLD);
  spire.position.set(0, 5.5, 0); pickTargets.push(spire);

  // 右侧前景石堡柱（Mode 1 相机位于 x=0.15, z=13.75：左侧畅览庭院水池/金环/四塔，右侧枪管紧贴石柱 0.45m 直观验证防穿墙！）
  const wallMat = makeBackendPbrMaterial(ctx, { color: 0x6f5a47, roughness: 0.82, metalness: 0.1 });
  const frontWall = trackMesh(makeBackendBoxGeometry(ctx, 2.1, 4.4, 0.9), wallMat, 'Close_Bastion_Wall', LAYER_WORLD);
  frontWall.position.set(1.38, 2.2, 12.85); pickTargets.push(frontWall);
  const wallTrim = trackMesh(makeBackendBoxGeometry(ctx, 2.26, 0.24, 1.04), makeBackendPbrMaterial(ctx, { color: 0xc49b5c, roughness: 0.42, metalness: 0.55 }), 'Bastion_Trim', LAYER_WORLD);
  wallTrim.position.set(1.38, 2.15, 12.85);
  const rearArch = trackMesh(makeBackendBoxGeometry(ctx, 11.0, 5.2, 1.4), makeBackendPbrMaterial(ctx, { color: 0x455863, roughness: 0.65, metalness: 0.2 }), 'Rear_Gate_Wall', LAYER_WORLD);
  rearArch.position.set(0, 2.6, 28.5); pickTargets.push(rearArch);

  const towerSpecs = [
    ['Tower_NE', 18, -18, 0x5a8fa3], ['Tower_NW', -18, -18, 0x8b6a4e],
    ['Tower_SE', 18, 18, 0x5a9478], ['Tower_SW', -18, 18, 0x9b5d55],
  ];
  for (const [name, tx, tz, col] of towerSpecs) {
    const t = trackMesh(makeBackendBoxGeometry(ctx, 4.4, 11.5, 4.4), makeBackendPbrMaterial(ctx, { color: col, roughness: 0.58, metalness: 0.22 }), name, LAYER_WORLD);
    t.position.set(tx, 5.75, tz); pickTargets.push(t);
    const icon = trackMesh(mkGeo('OctahedronGeometry', [1.5, 0], [2, 2, 2]), makeBasicMat(ctx, { color: col }), `MinimapIcon_${name}`, LAYER_MINIMAP_ICON, false, false);
    icon.position.set(tx, 14.5, tz);
  }

  // 巡航载具（供后视镜 & 小地图实时观察动态目标）
  const rover = trackMesh(makeBackendBoxGeometry(ctx, 2.6, 1.3, 4.2), makeBackendPbrMaterial(ctx, { color: 0xc49b5c, roughness: 0.42, metalness: 0.55 }), 'Patrol_Rover', LAYER_WORLD);
  rover.position.set(11, 0.9, 6); pickTargets.push(rover);
  const roverIcon = trackMesh(mkGeo('ConeGeometry', [1.3, 2.6, 4], [2, 2.6, 2]), makeBasicMat(ctx, { color: 0xf6c96b }), 'MinimapIcon_Rover', LAYER_MINIMAP_ICON, false, false);
  roverIcon.rotation.x = Math.PI / 2; roverIcon.position.set(11, 14.5, 6);
  const playerIcon = trackMesh(mkGeo('ConeGeometry', [1.4, 2.8, 3], [2, 2.8, 2]), makeBasicMat(ctx, { color: 0x72d0eb }), 'MinimapIcon_Player', LAYER_MINIMAP_ICON, false, false);
  playerIcon.rotation.x = -Math.PI / 2; playerIcon.position.set(0, 14.8, 13.5);

  // LAYER_WATER：中央环池水体
  const waterPool = trackMesh(mkGeo('RingGeometry', [7.7, 13.6, 48], [26, 0.2, 26]), makeBackendPbrMaterial(ctx, { color: 0x2c6e80, roughness: 0.16, metalness: 0.35, transparent: true, opacity: 0.86, side: FT_MATERIAL_SIDES.DOUBLE }), 'Courtyard_Water_Pool', LAYER_WATER, false, true);
  waterPool.rotation.x = -Math.PI / 2; waterPool.position.y = 0.18;

  // LAYER_VFX：浮空敦煌金环与粒子晶簇
  const vfxGroup = makeBackendGroup(ctx, 'VFX_Energy_Cluster');
  const vfxRing = makeBackendMesh(ctx, mkGeo('TorusGeometry', [4.4, 0.14, 12, 48], [8, 0.3, 8]), makeBackendPbrMaterial(ctx, { color: 0xc49b5c, emissive: 0xc49b5c, emissiveIntensity: 0.75 }));
  vfxRing.rotation.x = Math.PI / 2; vfxRing.position.y = 6.2; vfxGroup.add(vfxRing);
  const vfxOrbs = [];
  for (let i = 0; i < 8; i += 1) {
    const orb = makeBackendMesh(ctx, mkGeo('OctahedronGeometry', [0.45, 0], [0.8, 0.8, 0.8]), makeBackendPbrMaterial(ctx, { color: 0xdba557, emissive: 0xc68b4e, emissiveIntensity: 0.85 }));
    vfxGroup.add(orb); vfxOrbs.push(orb);
  }
  applyCullingMaskToObject(vfxGroup, LAYER_VFX, true); scene.add(vfxGroup);

  // LAYER_UI3D：3D 战术目标框与标高指示器
  const ui3dGroup = makeBackendGroup(ctx, 'UI3D_Holo_Markers');
  const holoRing = makeBackendMesh(ctx, mkGeo('RingGeometry', [1.5, 1.82, 32], [3, 3, 0.1]), makeBasicMat(ctx, { color: 0x72a6b9, side: ctx.rawThree?.DoubleSide ?? 2 }));
  holoRing.position.set(0, 11.4, 0); ui3dGroup.add(holoRing);
  applyCullingMaskToObject(ui3dGroup, LAYER_UI3D, true); scene.add(ui3dGroup);

  // 多相机集合
  const mainCam = makeBackendPerspectiveCamera(ctx, { fov: 58, aspect: 16 / 9, near: 0.15, far: 320 });
  const overlayWeaponCam = makeBackendPerspectiveCamera(ctx, { fov: 56, aspect: 16 / 9, near: 0.05, far: 25 });
  const weaponGroup = buildViewmodelWeaponGroup(ctx);
  weaponGroup.position.set(0.32, -0.24, -0.68);
  overlayWeaponCam.add?.(weaponGroup);
  scene.add(overlayWeaponCam);

  const rearMirrorCam = makeBackendPerspectiveCamera(ctx, { fov: 64, aspect: 2.0, near: 0.2, far: 180 });
  const minimapCam = makeBackendOrthoCamera(ctx, -26, 26, 26, -26, 0.5, 120);
  minimapCam.position.set(0, 48, 0); minimapCam.lookAt?.(0, 0, 0);

  const splitCams = [mainCam, makeBackendPerspectiveCamera(ctx, { fov: 58, aspect: 16 / 9, near: 0.2, far: 320 }), makeBackendPerspectiveCamera(ctx, { fov: 58, aspect: 16 / 9, near: 0.2, far: 320 }), makeBackendPerspectiveCamera(ctx, { fov: 58, aspect: 16 / 9, near: 0.2, far: 320 })];

  // GPU 零回读 PiP 叠加层
  const pipScene = makeBackendScene(ctx);
  const pipOrtho = makeBackendOrthoCamera(ctx, -1, 1, 1, -1, -5, 5);
  const mirrorQuad = createPipCompositeQuad(ctx, { mirrorX: true, borderColor: 0xc49b5c });
  mirrorQuad.group.position.set(0.0, 0.71, 0); mirrorQuad.group.scale.set(0.56, 0.36, 1);
  const minimapQuad = createPipCompositeQuad(ctx, { mirrorX: false, borderColor: 0x5a8fa3 });
  minimapQuad.group.position.set(0.75, -0.46, 0); minimapQuad.group.scale.set(0.42, 0.52, 1);
  pipScene.add(mirrorQuad.group); pipScene.add(minimapQuad.group);

  const pipPool = createFtPipRenderTargetPool({ THREE: ctx.rawThree, backendAdapter: ctx.driver });
  pipPool.acquire({ id: 'rear_mirror', width: 512, height: 256, updateHz: 30, mirrorX: true });
  pipPool.acquire({ id: 'top_minimap', width: 256, height: 256, updateHz: 20, mirrorX: false });
  mirrorQuad.mat.map = pipPool.getTexture('rear_mirror'); mirrorQuad.mat.needsUpdate = true;
  minimapQuad.mat.map = pipPool.getTexture('top_minimap'); minimapQuad.mat.needsUpdate = true;

  const cameraStack = createFtRenderCameraStack({ shareMainLightCsm: true });
  let mode = V1160_MODES.OVERLAY_VIEWMODEL;
  let overlayClearDepthEnabled = true;
  let splitPreset = FT_SPLIT_PRESETS.P2_HORIZONTAL;
  let baseCullingMask = (LAYER_WORLD | LAYER_WATER | LAYER_VFX | LAYER_UI3D) >>> 0;
  let viewW = 1280, viewH = 720, simTime = 0, disposed = false;
  let currentLayout = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P1, canvasWidth: viewW, canvasHeight: viewH });
  const tmpDir = makeBackendVec3(ctx);
  const thermalGovernor = createFtHighFpsThermalBudgetGovernor({ targetHz: 120 });
  const splitPolicy = createFtSplitScreenBudgetPolicy({ playerCount: 1, targetHz: 120, surfaceWidth: viewW, surfaceHeight: viewH, governor: thermalGovernor });
  let lastHighFpsBudget = { schema: 'ft.perf.high-fps-thermal-budget/v1', targetHz: 120, frameBudgetMs: 8.33, p95FrameMs: 4.0, headroomPct: 52, thermalState: 'COOL', budgetStatus: 'GREEN_240', mitigationTier: 0, activeViewports: 1, sharedPrimaryCsm: true, savedCsmPasses: 0, secondaryPostScale: 1.0 };

  function sampleHighFpsBudget(tel, dtSec) {
    const ms = Math.max(0.2, (Number(dtSec) || 0.008) * 1000);
    const activeVp = Math.max(1, Number(tel?.baseCamerasRendered) || (mode === V1160_MODES.SPLIT_4P ? 4 : (mode === V1160_MODES.SPLIT_2P ? (currentLayout?.slots?.length || 2) : 1)));
    splitPolicy.setPlayerCount(activeVp); splitPolicy.setSurfaceSize(viewW, viewH);
    const escort = splitPolicy.evaluateEscortReport({ frameMs: ms, gpuMs: ms * 0.85, activeViewports: activeVp });
    const th = escort.thermal || thermalGovernor.getSnapshot(), pol = escort.policy;
    const savedCsm = Math.max(0, Number(tel?.savedShadowPassesThisFrame) ?? pol.savedCsmPasses);
    return (lastHighFpsBudget = { schema: 'ft.perf.high-fps-thermal-budget/v1', targetHz: pol.targetHz, frameBudgetMs: Number(pol.totalFrameBudgetMs.toFixed(2)), p95FrameMs: Number(th.p95FrameMs.toFixed(2)), headroomPct: Math.round(th.headroomPct), thermalState: th.thermalState === 'HOT_THROTTLE' ? 'HOT' : th.thermalState, budgetStatus: th.budgetStatus, mitigationTier: th.tier, activeViewports: activeVp, sharedPrimaryCsm: true, savedCsmPasses: savedCsm, secondaryPostScale: activeVp > 1 ? 0.5 : 1.0, effectiveRenderScale: pol.effectiveRenderScale });
  }

  function rebuildCameraStack() {
    for (const c of cameraStack.listCameras()) cameraStack.removeCamera(c.id);
    if (mode === V1160_MODES.OVERLAY_VIEWMODEL) {
      currentLayout = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P1, canvasWidth: viewW, canvasHeight: viewH });
      const worldMask = overlayClearDepthEnabled ? baseCullingMask : ((baseCullingMask | LAYER_VIEWMODEL) >>> 0);
      cameraStack.addCamera({ id: 'base_main', label: 'Base 世界主相机', type: FT_CAMERA_TYPES.BASE, camera: mainCam, priority: 0, cullingMask: worldMask, viewport: { x: 0, y: 0, w: 1, h: 1 } });
      if (overlayClearDepthEnabled) {
        cameraStack.addCamera({ id: 'overlay_weapon', label: 'Overlay 1P 武器防穿墙', type: FT_CAMERA_TYPES.OVERLAY, camera: overlayWeaponCam, priority: 10, cullingMask: (baseCullingMask & LAYER_VIEWMODEL) || LAYER_VIEWMODEL, clearColor: false, clearDepth: true, viewport: { x: 0, y: 0, w: 1, h: 1 } });
      }
      return;
    }
    if (mode === V1160_MODES.PIP_DUAL_RT) {
      currentLayout = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P1, canvasWidth: viewW, canvasHeight: viewH });
      cameraStack.addCamera({ id: 'pip_rear_mirror', label: '30Hz 后视镜 PiP', type: FT_CAMERA_TYPES.BASE, camera: rearMirrorCam, priority: -20, pipTargetId: 'rear_mirror', mirrorX: true, cullingMask: (baseCullingMask & ~LAYER_VIEWMODEL) >>> 0 });
      cameraStack.addCamera({ id: 'pip_top_minimap', label: '20Hz 俯视小地图 PiP', type: FT_CAMERA_TYPES.BASE, camera: minimapCam, priority: -10, pipTargetId: 'top_minimap', cullingMask: (LAYER_WORLD | LAYER_MINIMAP_ICON | LAYER_WATER) >>> 0 });
      cameraStack.addCamera({ id: 'base_main', label: 'Base 主视口', type: FT_CAMERA_TYPES.BASE, camera: mainCam, priority: 0, cullingMask: baseCullingMask, viewport: { x: 0, y: 0, w: 1, h: 1 } });
      cameraStack.addCamera({ id: 'overlay_pip_hud', label: 'GPU PiP 合成层', type: FT_CAMERA_TYPES.OVERLAY, camera: pipOrtho, priority: 20, clearColor: false, clearDepth: true, customRender: ({ renderer: r, viewport: vp }) => { r.setRenderTarget(null); r.setViewport(vp.px, vp.py, vp.pw, vp.ph); r.setScissorTest(false); r.render(pipScene, pipOrtho); } });
      return;
    }
    const targetPreset = mode === V1160_MODES.SPLIT_4P ? FT_SPLIT_PRESETS.P4_GRID : (splitPreset === FT_SPLIT_PRESETS.P1 ? FT_SPLIT_PRESETS.P2_HORIZONTAL : splitPreset);
    currentLayout = computeSplitScreenLayout({ preset: targetPreset, canvasWidth: viewW, canvasHeight: viewH, baseFovDeg: 58, gapPx: 3 });
    for (let i = 0; i < currentLayout.slots.length; i += 1) {
      const slot = currentLayout.slots[i];
      const cam = splitCams[i] || splitCams[0];
      cam.fov = slot.compensatedFovDeg; cam.updateProjectionMatrix?.();
      const mask = slot.isStatusSlot ? (LAYER_WORLD | LAYER_MINIMAP_ICON | LAYER_WATER) >>> 0 : baseCullingMask;
      cameraStack.addCamera({ id: `split_${slot.id}`, label: slot.label, type: FT_CAMERA_TYPES.BASE, camera: cam, priority: i, cullingMask: mask, viewport: slot.viewport });
    }
  }

  function applyModeCameraPose(camBinder = null) {
    const [eye, target] = mode === V1160_MODES.OVERLAY_VIEWMODEL
      ? [[0.22, 2.35, 13.78], [0.32, 2.25, 0.0]]
      : (mode === V1160_MODES.PIP_DUAL_RT ? [[0, 6.2, 19.5], [0, 2.6, 0]] : [[13.5, 10.5, 14.2], [0, 2.8, 0]]);
    if (camBinder?.lookAt) camBinder.lookAt(eye, target, true);
    else { mainCam.position.set(...eye); mainCam.lookAt?.(...target); }
  }

  function setMode(nextMode, camBinder = null) {
    mode = Object.values(V1160_MODES).includes(nextMode) ? nextMode : V1160_MODES.OVERLAY_VIEWMODEL;
    if (mode === V1160_MODES.SPLIT_2P && (splitPreset === FT_SPLIT_PRESETS.P1 || splitPreset === FT_SPLIT_PRESETS.P4_GRID)) splitPreset = FT_SPLIT_PRESETS.P2_HORIZONTAL;
    if (mode === V1160_MODES.SPLIT_4P) splitPreset = FT_SPLIT_PRESETS.P4_GRID;
    applyModeCameraPose(camBinder);
    rebuildCameraStack();
    return mode;
  }

  const setOverlayClearDepth = (flag) => { overlayClearDepthEnabled = Boolean(flag); rebuildCameraStack(); return overlayClearDepthEnabled; };
  const setSplitPreset = (p) => { splitPreset = p; if (mode === V1160_MODES.SPLIT_2P || mode === V1160_MODES.SPLIT_4P) rebuildCameraStack(); return splitPreset; };
  function setLayerBit(bitMask, enabled) {
    const b = bitMask >>> 0;
    baseCullingMask = enabled ? ((baseCullingMask | b) >>> 0) : ((baseCullingMask & ~b) >>> 0);
    rebuildCameraStack();
    return baseCullingMask;
  }
  function setPipHz(mirrorHz, minimapHz) {
    if (Number.isFinite(Number(mirrorHz))) pipPool.setUpdateHz('rear_mirror', Number(mirrorHz));
    if (Number.isFinite(Number(minimapHz))) pipPool.setUpdateHz('top_minimap', Number(minimapHz));
  }

  function update(dtSec) {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, Number(dtSec) || 0.016));
    simTime += dt;

    const ang = simTime * 0.55;
    rover.position.set(Math.cos(ang) * 14.5, 0.9, Math.sin(ang) * 14.5);
    rover.rotation.y = -ang;
    roverIcon.position.set(rover.position.x, 14.5, rover.position.z);
    roverIcon.rotation.z = ang;
    playerIcon.position.set(mainCam.position.x, 14.8, mainCam.position.z);

    vfxRing.rotation.z = simTime * 0.9;
    for (let i = 0; i < vfxOrbs.length; i += 1) {
      const a = simTime * 1.2 + (i * Math.PI * 2) / vfxOrbs.length;
      vfxOrbs[i].position.set(Math.cos(a) * 5.1, 4.2 + Math.sin(simTime * 2.2 + i) * 1.1, Math.sin(a) * 5.1);
      vfxOrbs[i].rotation.y = a;
    }
    holoRing.rotation.z = -simTime * 0.8;
    holoRing.lookAt?.(mainCam.position);

    overlayWeaponCam.position.copy(mainCam.position);
    overlayWeaponCam.quaternion.copy(mainCam.quaternion);
    weaponGroup.position.set(0.32 + Math.sin(simTime * 2.2) * 0.006, -0.24 + Math.cos(simTime * 3.1) * 0.005, -0.68);
    if (!overlayClearDepthEnabled && mode === V1160_MODES.OVERLAY_VIEWMODEL) weaponGroup.position.z = -0.82;

    mainCam.getWorldDirection?.(tmpDir);
    rearMirrorCam.position.copy(mainCam.position).addScaledVector?.(tmpDir, -0.2);
    rearMirrorCam.position.y += 0.45;
    rearMirrorCam.lookAt?.(mainCam.position.x - tmpDir.x * 20, mainCam.position.y + 0.1, mainCam.position.z - tmpDir.z * 20);

    splitCams[1].position.set(-13.8, 9.6, 13.8); splitCams[1].lookAt?.(rover.position.x * 0.25, 2.8, rover.position.z * 0.25);
    splitCams[2].position.set(0, 11.5, -24.5); splitCams[2].lookAt?.(0, 3.0, 0);
    splitCams[3].position.set(0, 36, 0.1); splitCams[3].lookAt?.(0, 0, 0);

    const tel = cameraStack.renderFrame({ renderer, scene, canvasWidth: viewW, canvasHeight: viewH, dtSec: dt, nowMs: performance.now(), pipPool });
    const highFpsBudget = sampleHighFpsBudget(tel, dt);
    onTelemetry?.({ ...tel, mode, overlayClearDepthEnabled, splitPreset, baseCullingMask, layout: currentLayout, pip: pipPool.getStats(), highFpsBudget });
  }

  function resize(width, height, dpr = 1) {
    viewW = Math.max(2, Math.floor(width)); viewH = Math.max(2, Math.floor(height));
    renderer.setPixelRatio?.(Math.min(1.5, Math.max(1, dpr)));
    renderer.setSize?.(viewW, viewH, false);
    const aspect = viewW / viewH;
    mainCam.aspect = aspect; mainCam.updateProjectionMatrix?.();
    overlayWeaponCam.aspect = aspect; overlayWeaponCam.updateProjectionMatrix?.();
    minimapQuad.group.scale.set(0.42 / Math.max(0.7, aspect * 0.62), 0.42, 1);
    if (mode === V1160_MODES.SPLIT_2P || mode === V1160_MODES.SPLIT_4P) rebuildCameraStack();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    splitPolicy.dispose(); thermalGovernor.dispose();
    cameraStack.dispose(); pipPool.dispose();
    for (const g of disposableGeos) g.dispose?.();
    for (const m of disposableMats) m.dispose?.();
    for (const grp of [grid, vfxGroup, ui3dGroup, weaponGroup]) {
      grp?.traverse?.((n) => { n.geometry?.dispose?.(); if (Array.isArray(n.material)) n.material.forEach((m) => m?.dispose?.()); else n.material?.dispose?.(); });
    }
    for (const q of [mirrorQuad, minimapQuad]) {
      q.quad.geometry?.dispose?.(); q.mat.dispose?.(); q.border.geometry?.dispose?.(); q.border.material?.dispose?.();
    }
    renderer.dispose?.();
  }

  setMode(V1160_MODES.OVERLAY_VIEWMODEL);
  return {
    renderer, scene, camera: mainCam, pickTargets, cameraStack, pipPool,
    setMode, setOverlayClearDepth, setSplitPreset, setLayerBit, setPipHz,
    getState: () => ({ mode, overlayClearDepthEnabled, splitPreset, baseCullingMask, layout: currentLayout, stack: cameraStack.getTelemetry(), pip: pipPool.getStats(), highFpsBudget: { ...lastHighFpsBudget } }),
    update, resize, dispose,
  };
}
