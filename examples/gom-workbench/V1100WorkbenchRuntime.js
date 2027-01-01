// V1100WorkbenchRuntime.js — 决策 #139 v1100 轻量级关卡组装台 3D 视口、8 大 SoA 组件可视化（Collider线框/GPU粒子/Animator巡逻）与拖拽落点求交运行时（<=380L）。
// 严守：严格零 innerHTML、0 裸 THREE.*、0 空 catch、0 盘符，每帧经 world.ecs.query 零 OOP 散射直读 16B 对齐 SoA 缓冲。

import {
  FT_TONE_MAPPINGS, makeBackendBoxGeometry, makeBackendColor, makeBackendDirectionalLight,
  makeBackendInstancedMesh, makeBackendMat4, makeBackendMesh, makeBackendObject3D,
  makeBackendPbrMaterial, makeBackendPerspectiveCamera, makeBackendPlaneGeometry,
  makeBackendScene, makeBackendSphereGeometry, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { stepFtAnimatorsSoa, raycastFtCollidersSoa } from '../../foundation/scene-graph/index.js';
import { createFtSceneGraphRenderBridge } from '../../rendering/pipeline/FtSceneGraphRenderBridge.js';
import { quatToEulerDeg } from '../../editor/FtSchemaInspectorPanel.js';
import { createFtSceneGraphGizmoBridge } from '../../editor/FtSceneGraphGizmoBridge.js';
import { createFtShowcaseHost } from '../common/FtShowcaseHost.js';

const MAX_VFX_INSTANCES = 192;

export function createV1100ViewportRuntime({
  THREE = null, backendAdapter = null, canvas, viewportWrap, world, bus, hierarchy,
  createHostFn = createFtShowcaseHost, ecsBadgeEl, fpsBadgeEl, onSyncToolbar,
}) {
  const ctx = resolveRenderingBackend(backendAdapter, THREE);
  const ns = ctx.rawThree;
  const makeOpt = (name, args, fb = null) => (typeof ns?.[name] === 'function' ? new ns[name](...args) : (fb ? fb() : null));
  const makeBasicMat = (opts) => makeOpt('MeshBasicMaterial', [opts], () => makeBackendPbrMaterial(ctx, opts));
  const winObj = typeof window !== 'undefined' ? window : null;

  const renderer = ctx.driver.createRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
    pixelRatio: Math.min(winObj?.devicePixelRatio || 1, 1.5),
    toneMapping: FT_TONE_MAPPINGS.ACES_FILMIC, toneMappingExposure: 1.15, shadowMap: { enabled: true },
  });

  const scene = makeBackendScene(ctx);
  scene.background = makeBackendColor(ctx, '#0f1a2c');
  scene.fog = makeOpt('Fog', ['#0f1a2c', 20, 54]);
  const camera = makeBackendPerspectiveCamera(ctx, { fov: 48, aspect: 16 / 9, near: 0.1, far: 140 });
  camera.position.set(0.8, 8.6, 14.4); camera.lookAt?.(0.4, 1.1, 0);

  const hemi = makeOpt('HemisphereLight', ['#93c5fd', '#451a03', 0.96]);
  if (hemi) scene.add(hemi);
  const sun = makeBackendDirectionalLight(ctx, '#fff2d6', 2.45);
  sun.position.set(10, 16, 8); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  scene.add(sun);

  const ground = makeBackendMesh(ctx, makeBackendPlaneGeometry(ctx, 64, 64), makeBackendPbrMaterial(ctx, { color: '#28221c', roughness: 0.88, metalness: 0.05 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const grid = makeOpt('GridHelper', [34, 34, '#38bdf8', '#1e293b']);
  if (grid) { grid.position.y = 0.01; scene.add(grid); }

  const boxGeo = makeBackendBoxGeometry(ctx, 1.0, 1.0, 1.0);
  const cylGeo = makeOpt('CylinderGeometry', [0.48, 0.62, 1.38, 18], () => boxGeo);
  const capGeo = makeOpt('CapsuleGeometry', [0.42, 0.95, 6, 14], () => cylGeo);
  const ringGeo = makeOpt('TorusGeometry', [0.95, 0.055, 10, 32], () => boxGeo);

  const wireBoxEdges = makeOpt('EdgesGeometry', [makeBackendBoxGeometry(ctx, 1, 1, 1)], () => boxGeo);
  const wireSphereGeo = makeBackendSphereGeometry(ctx, 1, 14, 10);
  const wireSolidMat = makeOpt('LineBasicMaterial', [{ color: '#34d399', transparent: true, opacity: 0.82 }], () => makeBasicMat({ color: '#34d399', transparent: true, opacity: 0.82 }));
  const wireTriggerMat = makeOpt('LineBasicMaterial', [{ color: '#38bdf8', transparent: true, opacity: 0.78 }], () => makeBasicMat({ color: '#38bdf8', transparent: true, opacity: 0.78 }));
  const wireSphereSolidMat = makeBasicMat({ color: '#34d399', wireframe: true, transparent: true, opacity: 0.45 });
  const wireSphereTrigMat = makeBasicMat({ color: '#38bdf8', wireframe: true, transparent: true, opacity: 0.45 });

  // 零分配单 DrawCall GPU/Instanced 粒子池（直连 FtParticleEmitter SoA 列池）
  const ptcGeo = makeOpt('OctahedronGeometry', [0.5, 0], () => boxGeo);
  const ptcMat = makeBasicMat({ color: '#ffffff', transparent: true, opacity: 0.9 });
  const ptcInstMesh = makeBackendInstancedMesh(ctx, ptcGeo, ptcMat, MAX_VFX_INSTANCES, '', { dynamicDraw: true });
  ptcInstMesh.count = 0;
  ptcInstMesh.frustumCulled = false;
  ptcInstMesh.userData = { ftEditorHelper: true, ftNonPickable: true };
  scene.add(ptcInstMesh);

  const visualByEntity = new Map();
  const lightByEntity = new Map();
  const colliderWireByEntity = new Map();
  const aliveEntities = new Set();
  const aliveLights = new Set();
  const aliveColliders = new Set();
  const mat4Scratch = makeBackendMat4(ctx);
  const ptcDummy = makeBackendObject3D(ctx);
  const ptcColorScratch = makeBackendColor(ctx);
  let vfxClock = 0;
  let showColliderGizmos = true;

  const renderBridge = createFtSceneGraphRenderBridge({
    world,
    onMeshEntry(entry) {
      const eid = entry.entityId;
      aliveEntities.add(eid);
      const go = world.findByEntityId(eid);
      let rec = visualByEntity.get(eid);
      if (!rec) {
        const isTurret = Boolean(go?.hasTag?.('Unit.Defense.Turret'));
        const isChar = Boolean(go?.hasTag?.('Unit.Character') || world.ecs.hasBit(eid, 'FtAnimator'));
        const mat = makeBackendPbrMaterial(ctx, { color: '#94a3b8', roughness: 0.5, metalness: 0.25 });
        const mesh = makeBackendMesh(ctx, isTurret ? cylGeo : (isChar ? capGeo : boxGeo), mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.ftEntityId = eid;
        const selRing = makeBackendMesh(ctx, ringGeo, makeBasicMat({ color: '#fde047' }));
        selRing.userData = { ftEditorHelper: true, ftNonPickable: true };
        selRing.rotation.x = Math.PI / 2;
        selRing.position.y = -0.52;
        selRing.visible = false;
        mesh.add(selRing);
        scene.add(mesh);
        rec = { mesh, mat, selRing };
        visualByEntity.set(eid, rec);
      }
      rec.mesh.userData.ftEntityId = eid;
      rec.mesh.visible = entry.active;
      mat4Scratch.fromArray?.(entry.matrix16);
      mat4Scratch.decompose?.(rec.mesh.position, rec.mesh.quaternion, rec.mesh.scale);

      // FtAnimator SoA 驱动视觉呼吸/战斗摆动预览
      const animPool = world.ecs.getPool('FtAnimator');
      const animDense = animPool ? animPool.getDenseIndex(eid) : -1;
      if (animDense >= 0 && !world.isEditMode) {
        const normT = animPool.getFieldArray('normalizedTime')[animDense];
        rec.mesh.position.y += Math.abs(Math.sin(normT * Math.PI * 2)) * 0.18;
      }

      rec.mat.color?.setRGB?.(entry.r, entry.g, entry.b);
      rec.mat.roughness = entry.roughness;
      rec.mat.metalness = entry.metallic;
      const spin = go?.getComponent?.('TurretSpinScript');
      rec.mat.emissive?.set?.(spin ? (spin.props.alertColor || '#000000') : '#000000');
      rec.mat.emissiveIntensity = spin ? 0.22 : 0.0;
      rec.selRing.visible = Boolean(go && go.id === hierarchy.getSelectedId());
    },
    onLightEntry(lightEntry) {
      const eid = lightEntry.entityId;
      aliveLights.add(eid);
      let light = lightByEntity.get(eid);
      if (!light) {
        light = makeOpt('PointLight', ['#38bdf8', 0, 20], () => makeBackendDirectionalLight(ctx, '#38bdf8', 0));
        scene.add(light);
        lightByEntity.set(eid, light);
      }
      light.position.set(lightEntry.x, lightEntry.y, lightEntry.z);
      light.color?.setRGB?.(lightEntry.r, lightEntry.g, lightEntry.b);
      light.intensity = lightEntry.intensity;
      light.distance = lightEntry.radius;
    },
    onFrameEnd() {
      for (const [eid, rec] of visualByEntity.entries()) {
        if (!aliveEntities.has(eid)) { scene.remove(rec.mesh); rec.mat.dispose?.(); visualByEntity.delete(eid); }
      }
      for (const [eid, light] of lightByEntity.entries()) {
        if (!aliveLights.has(eid)) { scene.remove(light); lightByEntity.delete(eid); }
      }
      aliveEntities.clear();
      aliveLights.clear();
      syncColliderAndParticleSoaVisuals();
      updateEcsHudBadge();
    },
  });

  function syncColliderAndParticleSoaVisuals() {
    const tfStore = world.transformStore;
    const wPos = tfStore.getFieldArray('worldPosition');
    const wScl = tfStore.getFieldArray('worldScale');

    // 1) FtCollider SoA 线框可视化
    const colPool = world.ecs.getPool('FtCollider');
    if (colPool && colPool.count > 0 && showColliderGizmos) {
      const shapeArr = colPool.getFieldArray('shape');
      const centerArr = colPool.getFieldArray('center');
      const sizeArr = colPool.getFieldArray('size');
      const radArr = colPool.getFieldArray('radius');
      const hgtArr = colPool.getFieldArray('height');
      const trigArr = colPool.getFieldArray('isTrigger');
      const enArr = colPool.getFieldArray('enabled');

      world.ecs.query(['Transform', 'FtCollider'], (eid, dIdx) => {
        const td = dIdx[0], cd = dIdx[1];
        if (enArr[cd] === 0) return;
        const go = world.findByEntityId(eid);
        if (go && !go.activeInHierarchy) return;
        aliveColliders.add(eid);
        const isSphere = shapeArr[cd] === 1;
        const isCap = shapeArr[cd] === 2;
        const isTrig = trigArr[cd] !== 0;
        let rec = colliderWireByEntity.get(eid);
        if (!rec || rec.isSphere !== isSphere) {
          if (rec) scene.remove(rec.obj);
          const obj = isSphere
            ? makeBackendMesh(ctx, wireSphereGeo, isTrig ? wireSphereTrigMat : wireSphereSolidMat)
            : makeOpt('LineSegments', [wireBoxEdges, isTrig ? wireTriggerMat : wireSolidMat], () => makeBackendMesh(ctx, wireBoxEdges, isTrig ? wireTriggerMat : wireSolidMat));
          obj.userData = { ftEditorHelper: true, ftNonPickable: true };
          scene.add(obj);
          rec = { obj, isSphere };
          colliderWireByEntity.set(eid, rec);
        }
        rec.obj.material = isSphere ? (isTrig ? wireSphereTrigMat : wireSphereSolidMat) : (isTrig ? wireTriggerMat : wireSolidMat);
        const sx = Math.abs(wScl[td * 3]) || 1, sy = Math.abs(wScl[td * 3 + 1]) || 1, sz = Math.abs(wScl[td * 3 + 2]) || 1;
        rec.obj.position.set(
          wPos[td * 3] + centerArr[cd * 3] * sx,
          wPos[td * 3 + 1] + centerArr[cd * 3 + 1] * sy,
          wPos[td * 3 + 2] + centerArr[cd * 3 + 2] * sz
        );
        if (isSphere) {
          const r = radArr[cd] * Math.max(sx, sy, sz);
          rec.obj.scale.set(r, r, r);
        } else if (isCap) {
          const d = radArr[cd] * 2 * Math.max(sx, sz);
          rec.obj.scale.set(d, Math.max(d, hgtArr[cd] * sy), d);
        } else {
          rec.obj.scale.set(sizeArr[cd * 3] * sx * 1.02, sizeArr[cd * 3 + 1] * sy * 1.02, sizeArr[cd * 3 + 2] * sz * 1.02);
        }
      });
    }
    for (const [eid, rec] of colliderWireByEntity.entries()) {
      if (!aliveColliders.has(eid)) { scene.remove(rec.obj); colliderWireByEntity.delete(eid); }
    }
    aliveColliders.clear();

    // 2) FtParticleEmitter SoA 单 DrawCall 3D 粒子喷泉可视化
    let written = 0;
    const ptcPool = world.ecs.getPool('FtParticleEmitter');
    if (ptcPool && ptcPool.count > 0) {
      const rateArr = ptcPool.getFieldArray('emitRate');
      const lifeArr = ptcPool.getFieldArray('lifetime');
      const sizeArr = ptcPool.getFieldArray('startSize');
      const colArr = ptcPool.getFieldArray('startColor');
      const autoArr = ptcPool.getFieldArray('autoPlay');

      world.ecs.query(['Transform', 'FtParticleEmitter'], (eid, dIdx) => {
        if (written >= MAX_VFX_INSTANCES) return;
        const td = dIdx[0], pd = dIdx[1];
        if (autoArr[pd] === 0) return;
        const go = world.findByEntityId(eid);
        if (go && !go.activeInHierarchy) return;
        const bx = wPos[td * 3], by = wPos[td * 3 + 1], bz = wPos[td * 3 + 2];
        const count = Math.min(28, Math.max(4, Math.round(rateArr[pd] * 0.55)));
        const life = Math.max(0.25, lifeArr[pd]);
        const pSize = Math.max(0.05, sizeArr[pd]);
        ptcColorScratch.setRGB?.(colArr[pd * 3], colArr[pd * 3 + 1], colArr[pd * 3 + 2]);

        for (let k = 0; k < count && written < MAX_VFX_INSTANCES; k += 1) {
          const seed = eid * 13.7 + k * 7.31;
          const phase = ((vfxClock / life) + (k / count)) % 1.0;
          const spread = 0.25 + phase * 0.85;
          ptcDummy.position.set(
            bx + Math.cos(seed + vfxClock * 1.7) * spread,
            by + 0.35 + phase * (1.5 + life * 0.55),
            bz + Math.sin(seed * 1.3 - vfxClock * 1.5) * spread
          );
          const s = pSize * (1.0 - phase * 0.72);
          ptcDummy.scale.set(s, s, s);
          ptcDummy.rotation.set(phase * 3.1, seed, phase * 2.4);
          ptcDummy.updateMatrix();
          ptcInstMesh.setMatrixAt?.(written, ptcDummy.matrix);
          ptcInstMesh.setColorAt?.(written, ptcColorScratch);
          written += 1;
        }
      });
    }
    ptcInstMesh.count = written;
    if (ptcInstMesh.instanceMatrix) ptcInstMesh.instanceMatrix.needsUpdate = true;
    if (ptcInstMesh.instanceColor) ptcInstMesh.instanceColor.needsUpdate = true;
  }

  function updateEcsHudBadge() {
    const st = renderBridge.getStats();
    const colN = world.ecs.getPool('FtCollider')?.count || 0;
    const animN = world.ecs.getPool('FtAnimator')?.count || 0;
    const ptcN = world.ecs.getPool('FtParticleEmitter')?.count || 0;
    if (ecsBadgeEl) {
      ecsBadgeEl.textContent = `ECS SoA: TF=${st.transformCount} · Mesh=${st.meshCount} · Col=${colN} · Anim=${animN} · Ptc=${ptcN}`;
    }
  }

  let gizmoBridge = null, host = null;

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width)), h = Math.max(1, Math.floor(rect.height));
    renderer.setPixelRatio?.(host ? host.getDpr() : Math.min(winObj?.devicePixelRatio || 1, 1.5));
    renderer.setSize?.(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix?.();
  }

  function renderOnce() {
    renderBridge.sync();
    gizmoBridge?.update();
    renderer.render?.(scene, camera);
  }

  host = createHostFn({
    canvas, container: viewportWrap, THREE: ns, backendAdapter: ctx.driver, renderer, scene, camera,
    maxDpr: 1.5, autoResizeThree: false, pickingMode: 'disabled', showSelectionHud: false, controlBarBottomPx: 130,
    cameraOptions: {
      target: [0.4, 1.1, 0], fovDeg: 48, moveSpeed: 16,
      isKeyboardFlyAllowed: (fc) => fc.isRightMouseFlying(),
      getFocusTarget: () => {
        const p = gizmoBridge?.getSelectedWorldPosition?.();
        return p ? { target: p, distance: 7.5 } : { target: [0.4, 1.1, 0], distance: 12 };
      },
    },
    onResize: () => resize(),
    onStats1s: (st) => { if (fpsBadgeEl) fpsBadgeEl.textContent = `${Math.round(st.fps)} FPS`; },
    onFrame: (rawDt) => {
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      vfxClock += world.isEditMode ? dt * 0.55 : dt * 1.35;
      if (!gizmoBridge?.isDragging?.()) {
        world.stepUpdate(dt);
        if (!world.isEditMode) stepFtAnimatorsSoa(world, dt);
      }
      renderOnce();
    },
  });
  const camBinder = host.camBinder;

  gizmoBridge = createFtSceneGraphGizmoBridge({
    THREE: ns, backendAdapter: ctx.driver, world, bus, scene, camera, canvas, windowObj: winObj,
    getPickableMeshes: () => Array.from(visualByEntity.values(), (r) => r.mesh),
    isCameraFlying: () => camBinder.flyCam.isRightMouseFlying(),
    onSelectObject: (go) => { if (go) hierarchy.selectObject(go.id); },
    onModeChange: () => onSyncToolbar?.(),
    onSpaceChange: () => onSyncToolbar?.(),
    onLivePreview: (go) => {
      const spin = go?.getComponent?.('TurretSpinScript');
      if (go && spin && gizmoBridge.gizmo.mode === 'rotate') {
        spin.props.angleDeg = quatToEulerDeg(go.transform.localRotation)[1];
      }
      renderBridge.sync();
    },
  });

  const raycaster = makeOpt('Raycaster', []);
  const groundPlane = makeOpt('Plane', [makeBackendVec3(ctx, 0, 1, 0), 0]);
  const hitVec = makeBackendVec3(ctx);

  function resolveDropPosition(clientX, clientY, item) {
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    const baseY = Number(item?.baseY ?? 0.65);
    if (raycaster && groundPlane) {
      raycaster.setFromCamera({ x: ndcX, y: ndcY }, camera);
      if (raycaster.ray.intersectPlane(groundPlane, hitVec)) {
        const clampC = (v) => Math.max(-18, Math.min(18, Number(v.toFixed(2))));
        return [clampC(hitVec.x), baseY, clampC(hitVec.z)];
      }
    }
    return [0, baseY, 0];
  }

  return {
    renderer, scene, camera, renderBridge, camBinder, gizmoBridge, host,
    resolveDropPosition, renderOnce,
    raycastColliderFromCamera(ndcX = 0, ndcY = 0) {
      if (!raycaster) return null;
      raycaster.setFromCamera({ x: ndcX, y: ndcY }, camera);
      const o = raycaster.ray.origin, d = raycaster.ray.direction;
      return raycastFtCollidersSoa(world, [o.x, o.y, o.z], [d.x, d.y, d.z]);
    },
    setColliderGizmosVisible(v) { showColliderGizmos = Boolean(v); renderBridge.sync(); },
  };
}
