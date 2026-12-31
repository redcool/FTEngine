// Decision175SystemsBackendDecouple.test.mjs — 决策 #175 Wave 1B 四大非图形子域去 Three.js 直调解耦专项单测（<= 240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveSystemsBackendAdapter, createHeadlessMockBackendDriver, uploadSubTextureSafe, disposeAssetResource } from '../core/index.js';
import { createFtMockWeb3dDriver } from '../backend-adapter/FtMockWeb3dDriver.js';
import { createPhysicsBackendAdapter } from '../physics/ThreePhysicsAdapter.js';
import { createMechWeaponMountSync } from '../animation/character-camera-rig/MechWeaponMountSync.js';
import { createExplorerLanternLightRig } from '../animation/character-camera-rig/ExplorerLanternLightRig.js';
import { cloneSkinnedHierarchy, applySharedMaterialPreservingDoubleSide } from '../animation/character-camera-rig/SkinnedModelCloner.js';
import { createHumanoidAnimationClipPlayer } from '../animation/character-camera-rig/HumanoidAnimationClipPlayer.js';
import { groundObjectToFloorY } from '../animation/character-controller/CharacterGroundingAndSockets.js';
import { createCameraDebugVisualizer } from '../world/camera/CameraDebugVisualizer.js';
import { createDayTimeWeatherBackendAdapter } from '../world/weather-daytime/ThreeDayTimeWeatherAdapter.js';
import { createManagedProceduralTextureCache } from '../world/procedural-assets/ProceduralPbrTextureGenerator.js';
import { buildRoadSegmentGeometry, toBackendBufferGeometry } from '../world/procedural-assets/WastelandMeshGeometryBuilder.js';
import { createPrefabRegistry } from '../world/prefab-assembly/PrefabRegistry.js';
import { assembleProceduralBlueprint, createHighwayCheckpointBlueprint, mountAssembledBlueprintToBackend } from '../world/procedural-assets/ProceduralBlueprintAssembler.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createLegacyThreeStyleNamespace({ useOldEncoding = false } = {}) {
  const stats = { disposedGeos: 0, disposedMats: 0, disposedTexs: 0, createdGeos: 0, createdMats: 0, createdTexs: 0 };
  const mkNode = () => ({ name: '', visible: true, children: [], position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } }, add(c) { this.children.push(c); }, remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); } });
  const mkGeo = () => { stats.createdGeos += 1; return { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, setIndex(v) { this.index = v; }, computeBoundingSphere() {}, dispose() { stats.disposedGeos += 1; } }; };
  const mkMat = (p = {}) => { stats.createdMats += 1; return { ...p, dispose() { stats.disposedMats += 1; } }; };
  class Group { constructor() { Object.assign(this, mkNode()); } }
  class Mesh { constructor(g, m) { Object.assign(this, mkNode(), { isMesh: true, geometry: g, material: m }); } }
  class Line { constructor(g, m) { Object.assign(this, mkNode(), { isLine: true, geometry: g, material: m }); } }
  class BufferGeometry { constructor() { Object.assign(this, mkGeo()); } }
  class SphereGeometry { constructor() { Object.assign(this, mkGeo()); } }
  class BoxGeometry { constructor() { Object.assign(this, mkGeo()); } }
  class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; } }
  class MeshBasicMaterial { constructor(p) { Object.assign(this, mkMat(p)); } }
  class MeshStandardMaterial { constructor(p) { Object.assign(this, mkMat(p)); } }
  class LineBasicMaterial { constructor(p) { Object.assign(this, mkMat(p)); } }
  class DataTexture { constructor(d, w, h, f) { stats.createdTexs += 1; this.image = { data: d, width: w, height: h }; this.format = f; this.repeat = { x: 1, y: 1, set(rx, ry) { this.x = rx; this.y = ry; } }; } dispose() { stats.disposedTexs += 1; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } }
  class Quaternion { constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } }
  class DirectionalLight { constructor(c, i) { Object.assign(this, mkNode(), { color: { setRGB() {} }, intensity: i, target: mkNode() }); } }
  class HemisphereLight { constructor(s, g, i) { Object.assign(this, mkNode(), { color: { setRGB() {} }, groundColor: { setRGB() {} }, intensity: i }); } }
  return {
    Group, Mesh, Line, BufferGeometry, SphereGeometry, BoxGeometry, BufferAttribute,
    MeshBasicMaterial, MeshStandardMaterial, LineBasicMaterial, DataTexture, Vector3, Quaternion,
    DirectionalLight, HemisphereLight, DoubleSide: 2, RepeatWrapping: 1000, RGBAFormat: 1023,
    ...(useOldEncoding ? { sRGBEncoding: 3001, LinearEncoding: 3000 } : { SRGBColorSpace: 'srgb', LinearSRGBColorSpace: 'srgb-linear' }),
    __stats: stats,
  };
}

test('D175-SYS-1: core 桥接器兼容 r155/r170+、FtMockWeb3dDriver 与资产释放', () => {
  const legacyOld = createLegacyThreeStyleNamespace({ useOldEncoding: true });
  const legacyModern = createLegacyThreeStyleNamespace({ useOldEncoding: false });
  const drvOld = resolveSystemsBackendAdapter(legacyOld);
  assert.equal(resolveSystemsBackendAdapter(legacyOld), drvOld, 'WeakMap 必须复用同一驱动实例（0 GC）');
  assert.equal(drvOld.createDataTexture({ data: new Uint8Array(16), width: 2, height: 2, colorSpace: 'srgb' }).encoding, 3001);
  assert.equal(resolveSystemsBackendAdapter(legacyModern).createDataTexture({ data: new Uint8Array(16), width: 2, height: 2, colorSpace: 'srgb' }).colorSpace, 'srgb');

  const bridgedT51 = resolveSystemsBackendAdapter(createFtMockWeb3dDriver());
  assert.equal(bridgedT51.capabilities().hasBufferGeometry, true);
  assert.equal(bridgedT51.capabilities().hasDataTexture, true);

  const mockTex = { unpackAlignment: 4, needsUpdate: false };
  const up = uploadSubTextureSafe(null, null, { width: 4, height: 4, pixels: new Uint8Array(16), backendTexture: mockTex });
  assert.equal(up.usedBackendFallback, true);
  assert.equal(mockTex.unpackAlignment, 1);

  const mockDriver = createHeadlessMockBackendDriver();
  const ds = disposeAssetResource(
    { geometry: mockDriver.createBoxGeometry(1, 1, 1), material: mockDriver.createPbrMaterial({ map: mockDriver.createDataTexture({ data: new Uint8Array(16), width: 2, height: 2 }) }) },
    null, mockDriver
  );
  assert.equal(ds.geometriesDisposed + ds.materialsDisposed + ds.texturesDisposed, 3);
  assert.equal(mockDriver.getStats().activeGeometries + mockDriver.getStats().activeMaterials + mockDriver.getStats().activeTextures, 0);
});

test('D175-SYS-2: physics + animation 全热点模块脱离 Three.js 在无头 Mock 与 T-051 驱动上完整运行', () => {
  const mockDriver = createHeadlessMockBackendDriver();
  const t51Mock = createFtMockWeb3dDriver();
  const legacyNs = createLegacyThreeStyleNamespace();

  let syncedCamPos = null;
  const phys = createPhysicsBackendAdapter({ backendAdapter: { ...mockDriver, syncNodePosition(_c, p) { syncedCamPos = { ...p }; } } });
  phys.update(1 / 60, { pivotPosition: [0, 1.5, 0], desiredCameraPosition: [0, 2.0, 5.0], camera: { position: { x: 0, y: 0, z: 0 } } });
  assert.ok(syncedCamPos && Number.isFinite(syncedCamPos.z));
  assert.equal(phys.getDiagnostics().backendName, 'headless-mock-driver');
  phys.dispose();

  const bone = { name: 'Hand_R', getWorldPosition(o) { o.x = 1; o.y = 2; o.z = 3; return o; }, getWorldQuaternion(o) { o.x = 0; o.y = 0; o.z = 0; o.w = 1; return o; } };
  const mountSync = createMechWeaponMountSync({ rootObject: { name: 'Root', children: [bone] }, boundSlots: { rightHand: { bone, modelRestQuaternion: { x: 0, y: 0, z: 0, w: 1 } } }, getHasAnimatedSinceRest: () => false });
  for (const drv of [mockDriver, t51Mock, legacyNs]) {
    const ext = { position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } };
    assert.equal(mountSync.syncExternalWeaponMount('rightHand', ext, drv, { coordinateSpace: 'world' }), true);
    assert.equal(ext.position.x, 1);
  }

  const scene = mockDriver.createGroup('Scene');
  const lantern = createExplorerLanternLightRig({ initialZone: 'cave' });
  assert.ok(scene.children.includes(lantern.createAndAttachLight({ backendAdapter: mockDriver, scene })));
  lantern.update(1 / 60, { x: 2, y: 0, z: -3 }, 0);
  lantern.dispose();
  assert.equal(mockDriver.getStats().activeLights, 0);

  const rootBone = { name: 'Hips', children: [], clone() { return { name: 'Hips', children: [] }; } };
  const meshNode = { name: 'Armor', isSkinnedMesh: true, isMesh: true, children: [], material: { side: 2, doubleSided: true }, skeleton: { bones: [rootBone], boneInverses: [] }, bind(s) { this.skeleton = s; }, clone() { return { ...this, children: [], bind(s) { this.skeleton = s; } }; } };
  const rigRoot = { name: 'Hero', children: [rootBone, meshNode], clone() { return { name: 'Hero', children: [rootBone.clone(), meshNode.clone()] }; } };
  const cloned = cloneSkinnedHierarchy(rigRoot, { backendAdapter: mockDriver });
  const matRes = applySharedMaterialPreservingDoubleSide(cloned, mockDriver.createPbrMaterial({ side: 0 }), mockDriver);
  assert.equal(matRes.doubleSidedMeshCount, 1);
  assert.equal(matRes.doubleSidedMaterial.side, 2);

  const clipPlayer = createHumanoidAnimationClipPlayer(cloned, {
    backendAdapter: mockDriver,
    clips: { idle: { name: 'Idle', duration: 1, tracks: [{ name: 'Hips.quaternion', times: [0, 1], values: [0, 0, 0, 1, 0, 0, 0, 1] }] } },
  });
  clipPlayer.update({ deltaSeconds: 1 / 60, speedMetersPerSec: 0 });
  assert.equal(mockDriver.getStats().mixersCreated, 1);
  clipPlayer.dispose();

  const npc = { position: { x: 0, y: 1.5, z: 0 }, mockWorldBounds: { min: { x: -0.5, y: 1.2, z: -0.5 }, max: { x: 0.5, y: 3.0, z: 0.5 } } };
  assert.equal(groundObjectToFloorY(npc, 0.0, { backendAdapter: mockDriver }).appliedDeltaY, -1.2);
});

test('D175-SYS-3: world 六大热点在 Mock + T-051 FtMockWeb3dDriver + Legacy Three 4 轮创建/销毁 +0/+0', () => {
  const mockDriver = createHeadlessMockBackendDriver();
  const scene = mockDriver.createGroup('WorldScene');
  const rigState = { cameraPosition: { x: 0, y: 2, z: 5 }, pivotPosition: { x: 0, y: 1.4, z: 0 }, safePoint: { x: 0, y: 1.8, z: 3 }, idealPoint: { x: 0, y: 2, z: 5 }, lockOnActive: true, lockOnTargetPoint: { x: 0, y: 1.5, z: -4 }, sphereRadius: 0.28 };
  for (let r = 0; r < 4; r += 1) {
    const vis = createCameraDebugVisualizer({ backendAdapter: mockDriver, scene });
    vis.executeCommand('cam.DebugSphere 1');
    vis.executeCommand('cam.LockOnDebug 1');
    vis.syncFromRigState(rigState);
    vis.dispose();
  }
  assert.equal(mockDriver.getStats().activeGeometries + mockDriver.getStats().activeMaterials, 0);

  const legacyNs = createLegacyThreeStyleNamespace();
  const legVis = createCameraDebugVisualizer({ THREE: legacyNs, scene: new legacyNs.Group() });
  legVis.executeCommand('cam.DebugSphere 1');
  legVis.syncFromRigState(rigState);
  legVis.dispose();
  assert.equal(legacyNs.__stats.createdGeos, legacyNs.__stats.disposedGeos);
  assert.equal(legacyNs.__stats.createdMats, legacyNs.__stats.disposedMats);

  const weather = createDayTimeWeatherBackendAdapter({ backendAdapter: mockDriver, scene });
  assert.ok(weather.sunLight && weather.hemiLight);
  weather.update(1 / 60, { cameraPosition: [0, 2, 0], playerPosition: [0, 0, 0] });
  weather.dispose();
  assert.equal(mockDriver.getStats().activeLights, 0);

  const t51Mock = createFtMockWeb3dDriver();
  const texCache = createManagedProceduralTextureCache({ defaultSize: 16 });
  const roadGeo = toBackendBufferGeometry(buildRoadSegmentGeometry({ lengthMeters: 8, widthMeters: 4 }), t51Mock);
  assert.ok(roadGeo.attributes.position);
  t51Mock.disposeResource(roadGeo);

  const mounted = mountAssembledBlueprintToBackend(assembleProceduralBlueprint(createHighwayCheckpointBlueprint(7), { batchMode: 'merged' }), t51Mock, { textureSize: 16, textureCache: texCache });
  assert.ok(mounted.group.children.length > 0);
  mounted.dispose();
  texCache.disposeAll();
  assert.equal(t51Mock.getResourceLedger().active, 0, 'T-051 FtMockWeb3dDriver 显存台账必须严格归零');

  const reg = createPrefabRegistry();
  reg.register({ id: 'crate_decouple', category: 'prop', visual: { proceduralFallback: { shape: 'box', size: [1, 1, 1] } }, colliders: [{ type: 'box', size: [1, 1, 1] }] });
  const inst = reg.instantiate('crate_decouple', { position: [1, 0, 2] }, { backendAdapter: mockDriver });
  assert.equal(inst.object3D.children.length, 1);
  inst.dispose();
  assert.equal(mockDriver.getStats().activeGeometries + mockDriver.getStats().activeMaterials, 0);
});

test('D175-SYS-4: 四大子域裸 THREE. / threeNamespace 直调归零量化门禁与代码纪律校验', () => {
  let staticImports = 0;
  let rawThreeAll = 0;
  let directNsCtor = 0;
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        const src = fs.readFileSync(p, 'utf8');
        if (/from\s+['"]three['"]/.test(src)) staticImports += 1;
        rawThreeAll += (src.match(/\bTHREE\./g) || []).length;
        for (const ln of src.split(/\r?\n/)) {
          const t = ln.trim();
          if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
          directNsCtor += (ln.match(/\b(threeNamespace|threeNs|three)\.[A-Z]/g) || []).length;
        }
      }
    }
  }
  ['core', 'physics', 'animation', 'world'].forEach((d) => walk(path.join(ENGINE_ROOT, d)));
  assert.equal(staticImports, 0, '四大子域严禁静态 import three');
  assert.equal(rawThreeAll, 0, '四大子域裸 THREE. 须从基线 26 降至 0（-100%）');
  assert.equal(directNsCtor, 0, '四大子域直接 threeNamespace.<Ctor> 须从基线 45 降至 0（-100%）');

  const caps = [
    ['core/FtBackendAdapterBridge.js', 240],
    ['core/FtHeadlessMockBackendDriver.js', 240],
    ['world/camera/CameraDebugVisualizer.js', 240],
    ['world/weather-daytime/ThreeDayTimeWeatherAdapter.js', 240],
    ['tests/Decision175SystemsBackendDecouple.test.mjs', 240],
  ];
  for (const [rel, maxLines] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    assert.ok(lineCount <= maxLines, `${rel} 行数 ${lineCount} 超出上限 ${maxLines}`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 严禁 .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
  }
});
