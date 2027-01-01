// SoulsSceneAssembler.js — 决策 #132 Wave 2 宁姆格福黄金构图 + ECS/SoA × FtSceneGraphRenderBridge × FT-Instance 场景组装器（<=420L · 0 裸 THREE.*）。
// 零拷贝挂载 SharedAssets/glb/souls-dark-slice/ 全部 15 件资产，--no-commercial 模式下 0 404 程序化降级。

import {
  FT_MATERIAL_SIDES, makeBackendBoxGeometry, makeBackendColor, makeBackendDirectionalLight,
  makeBackendMat4, makeBackendPbrMaterial, makeBackendVec3, resolveRenderingBackend,
} from '../../backend-adapter/index.js';
import { createFtComponentRegistry, createFtSceneGraphWorld } from '../../foundation/scene-graph/index.js';
import { createFtSceneGraphRenderBridge } from '../../rendering/pipeline/FtSceneGraphRenderBridge.js';
import { SCENE_RENDER_TRACKS, createSceneRenderTrackDispatcher } from '../../rendering/pipeline/SceneRenderTrackDispatcher.js';
import { computeSunDirectionFromTheme } from './SoulsThemeConfigs.js';
import { createSoulsHeightfieldSampler } from './SoulsHeightfieldCollision.js';
import { registerSoulsGameplaySchemas } from './SoulsCombatAndBossScripts.js';
import { buildProceduralLandmarkFallbacks, buildProceduralTerrainMesh, createAtmosphericSkyDome, enhanceSoulsMaterial } from './SoulsAtmosphereAndShaders.js';
import { buildAnimatedSoulsFighter, loadSoulsSharedClipBank } from './SoulsRigAndWeaponBinder.js';

const SLICE_GLB_BASE = '/shared-assets/glb/souls-dark-slice';
const seeded01 = (seed) => { const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };

export async function assembleSoulsDarkSliceScene({
  THREE = null, backendAdapter = null, scene, gltfLoader = null,
  themeController, forceNoCommercial = false, onCombatEvent = null,
} = {}) {
  const ctx = resolveRenderingBackend(backendAdapter, THREE);
  const ns = ctx.rawThree;
  const optNew = (name, args, fb = null) => (typeof ns?.[name] === 'function' ? new ns[name](...args) : (fb ? fb() : null));
  const makePtLight = (col, int, dist, dec) => optNew('PointLight', [col, int, dist, dec], () => makeBackendDirectionalLight(ctx, col, int));
  const protoGeo = (name, args, ty = 0, scl = null) => () => {
    const g = optNew(name, args, () => makeBackendBoxGeometry(ctx, 1, 1, 1));
    if (scl) g.scale?.(...scl);
    if (ty) g.translate?.(0, ty, 0);
    return g;
  };

  let commercialAvailable = !forceNoCommercial && Boolean(gltfLoader);
  if (commercialAvailable && typeof fetch === 'function') {
    try {
      const capResp = await fetch('/__demo-capabilities.json', { cache: 'no-store' });
      if (capResp.ok) {
        const cap = await capResp.json();
        if (cap.noCommercialMode || cap.soulsDarkSliceAvailable === false) commercialAvailable = false;
      }
    } catch (err) {
      console.debug?.('[SoulsAssembler] capabilities probe fallback:', err?.message || err);
    }
  }

  let heightfieldRaw = null;
  if (commercialAvailable && typeof fetch === 'function') {
    try {
      const hfResp = await fetch(`${SLICE_GLB_BASE}/souls_overlook_heightfield.json`);
      if (hfResp.ok) heightfieldRaw = await hfResp.json();
    } catch (err) {
      console.debug?.('[SoulsAssembler] procedural heightfield fallback:', err?.message || err);
    }
  }
  const heightfield = createSoulsHeightfieldSampler(heightfieldRaw);
  const anchors = heightfield.anchors;
  const initTheme = themeController.getTheme();

  const sunDirInit = makeBackendVec3(ctx, ...computeSunDirectionFromTheme(initTheme));
  sunDirInit.normalize?.();
  const sharedFogUniforms = {
    uTime: { value: 0 },
    uFogNear: { value: makeBackendColor(ctx, initTheme.fog.nearColor) },
    uFogMid: { value: makeBackendColor(ctx, initTheme.fog.midColor) },
    uFogHorizon: { value: makeBackendColor(ctx, initTheme.fog.farHorizonColor) },
    uSunDir: { value: sunDirInit },
    uFogDensity: { value: initTheme.fog.density },
    uFogHeightBase: { value: initTheme.fog.heightBase },
    uFogHeightFalloff: { value: initTheme.fog.heightFalloff },
    uFogMax: { value: initTheme.fog.maxFogFactor },
    uSpireEmissive: { value: makeBackendColor(ctx, initTheme.accents.spireWindowEmissive) },
    uSpireEmissiveInt: { value: initTheme.accents.spireEmissiveIntensity },
  };

  const skyDome = createAtmosphericSkyDome(ctx.driver, initTheme);
  scene.add(skyDome.mesh);
  const hemiLight = optNew('HemisphereLight', [initTheme.sun.ambientSkyColor, initTheme.sun.ambientGroundColor, initTheme.sun.ambientIntensity], () => makeBackendDirectionalLight(ctx, initTheme.sun.ambientSkyColor, initTheme.sun.ambientIntensity));
  const sunLight = makeBackendDirectionalLight(ctx, initTheme.sun.color, initTheme.sun.intensity);
  sunLight.castShadow = true; sunLight.shadow.mapSize.set(2048, 2048);
  Object.assign(sunLight.shadow.camera, { near: 4, far: 210, left: -58, right: 58, top: 58, bottom: -58 });
  sunLight.shadow.bias = -0.00045; sunLight.shadow.normalBias = 0.035;
  scene.add(hemiLight); scene.add(sunLight); if (sunLight.target) scene.add(sunLight.target);

  const registry = createFtComponentRegistry({ registerBuiltins: true });
  registerSoulsGameplaySchemas(registry);
  const world = createFtSceneGraphWorld({ worldName: 'LimgraveDarkFantasySlice', initialTransformCapacity: 128 });

  const ownedResources = { geos: [skyDome.geo], mats: [skyDome.mat], dispatchers: [], mixers: [] };
  const entityVisualMap = new Map();
  const entityLightMap = new Map();
  const dispatcherByEntityId = new Map();
  const obstacles = [
    { x: 4.1 - 6.4, z: 31.6, radius: 1.35 },
    { x: 4.1 + 6.4, z: 31.6, radius: 1.35 },
    { x: anchors.bonfirePos[0], z: anchors.bonfirePos[2], radius: 0.95 },
  ];

  function attachSoaComp(go, type, props = {}) {
    const res = registry.instantiate(type, props, { ignoreReadonly: true });
    if (!res.ok) throw new Error(res.message);
    go.addComponent(res.component);
    return res.component;
  }

  async function loadGlbOrFallback(url, fallbackBuilder, enhanceOpts = {}) {
    if (commercialAvailable && gltfLoader) {
      try {
        const gltf = await gltfLoader.loadAsync(url);
        gltf.scene.traverse((c) => {
          if (c.isMesh) {
            c.castShadow = !enhanceOpts.noCastShadow;
            c.receiveShadow = true;
            if (Array.isArray(c.material)) c.material.forEach((m) => enhanceSoulsMaterial(ctx.driver, m, sharedFogUniforms, enhanceOpts));
            else enhanceSoulsMaterial(ctx.driver, c.material, sharedFogUniforms, enhanceOpts);
          }
        });
        return { root: gltf.scene, gltf, isCommercial: true };
      } catch (err) {
        console.warn('[SoulsAssembler] GLB fallback:', url, err?.message || err);
      }
    }
    return { root: fallbackBuilder(), gltf: null, isCommercial: false };
  }

  // 1. 地形 + 76.5m 暗金王城巨塔 + 高台哥特残拱 + 赐福篝火
  const lmFallbacks = buildProceduralLandmarkFallbacks(ctx.driver, sharedFogUniforms);
  const terrainLoaded = await loadGlbOrFallback(
    `${SLICE_GLB_BASE}/souls_overlook_terrain.glb`,
    () => buildProceduralTerrainMesh(ctx.driver, heightfield, sharedFogUniforms),
    { noCastShadow: true }
  );
  scene.add(terrainLoaded.root);
  const terrainGo = world.createGameObject({ name: 'Terrain_Limgrave_Overlook', tag: 'Environment' });
  attachSoaComp(terrainGo, 'FtMeshRenderer', { materialId: 1, roughness: 0.9, castShadow: false });
  entityVisualMap.set(terrainGo.entityId, terrainLoaded.root);

  const spireLoaded = await loadGlbOrFallback(`${SLICE_GLB_BASE}/souls_citadel_monolith_spire.glb`, lmFallbacks.spire, { isSpire: true });
  scene.add(spireLoaded.root);
  const spireGo = world.createGameObject({ name: 'Landmark_Citadel_Monolith_Spire_76m', tag: 'Landmark' });
  spireGo.transform.setLocalPosition(...anchors.citadelSpirePos);
  attachSoaComp(spireGo, 'FtMeshRenderer', { materialId: 2, roughness: 0.82 });
  entityVisualMap.set(spireGo.entityId, spireLoaded.root);

  const archLoaded = await loadGlbOrFallback(`${SLICE_GLB_BASE}/souls_gothic_arch_ruin.glb`, lmFallbacks.arch);
  scene.add(archLoaded.root);
  const archGo = world.createGameObject({ name: 'Overlook_Gothic_Arch_Frame', tag: 'Architecture' });
  archGo.transform.setLocalPosition(4.1, heightfield.sampleHeight(4.1, 31.6) - 0.35, 31.6);
  archGo.transform.setLocalRotation(0, Math.sin(0.03), 0, Math.cos(0.03));
  archGo.transform.setLocalScale(1.85, 2.28, 1.12);
  attachSoaComp(archGo, 'FtMeshRenderer', { materialId: 3, roughness: 0.85 });
  entityVisualMap.set(archGo.entityId, archLoaded.root);

  const bonfirePosExact = [anchors.bonfirePos[0], heightfield.sampleHeight(anchors.bonfirePos[0], anchors.bonfirePos[2]), anchors.bonfirePos[2]];
  const bonfireLoaded = await loadGlbOrFallback(`${SLICE_GLB_BASE}/souls_grace_bonfire.glb`, lmFallbacks.bonfire);
  scene.add(bonfireLoaded.root);
  const bonfireGo = world.createGameObject({ name: 'Site_Of_Grace_Bonfire', tag: 'Grace' });
  bonfireGo.transform.setLocalPosition(...bonfirePosExact);
  attachSoaComp(bonfireGo, 'FtMeshRenderer', { materialId: 4, roughness: 0.75 });
  attachSoaComp(bonfireGo, 'FtLightComponent', { lightType: 'point', color: initTheme.accents.bonfireLightColor, intensity: 11.5, radius: 18.0 });
  const bonfireLight = makePtLight(initTheme.accents.bonfireLightColor, 11.5, 18.0, 1.6);
  scene.add(bonfireLight);
  entityVisualMap.set(bonfireGo.entityId, bonfireLoaded.root);
  entityLightMap.set(bonfireGo.entityId, { light: bonfireLight, yOffset: 1.15 });

  // 2. 下坡石径 6 盏火盆点光（沿峡谷小径两侧引导至遗迹广场入口，不遮挡中轴视线）
  const brazierXZ = [[7.4, 26.5], [1.2, 22.8], [6.4, 16.5], [-4.2, 12.5], [-8.5, 5.2], [8.5, 5.2]];
  const brazierPositions = brazierXZ.map(([bx, bz]) => [bx, heightfield.sampleHeight(bx, bz), bz]);
  for (let i = 0; i < brazierPositions.length; i += 1) {
    const bp = brazierPositions[i];
    const bGo = world.createGameObject({ name: `Path_Iron_Brazier_${i + 1}`, tag: 'Lighting' });
    bGo.transform.setLocalPosition(bp[0], bp[1], bp[2]);
    attachSoaComp(bGo, 'FtLightComponent', { lightType: 'point', color: initTheme.accents.brazierLightColor, intensity: 6.2, radius: 13.0 });
    const pt = makePtLight(initTheme.accents.brazierLightColor, 6.2, 13.0, 1.7);
    scene.add(pt);
    entityLightMap.set(bGo.entityId, { light: pt, yOffset: 1.75 });
    obstacles.push({ x: bp[0], z: bp[2], radius: 0.75 });
  }

  // 3. FT-Instance 四轨高密批次（740 簇随风草海 + 残柱/断墙/碎石/枯树/巨岩/火盆）
  async function extractFirstMeshProto(glbFile, fallbackGeoFn, fallbackColor, enhanceOpts = {}) {
    if (commercialAvailable && gltfLoader) {
      try {
        const gltf = await gltfLoader.loadAsync(`${SLICE_GLB_BASE}/${glbFile}`);
        let found = null;
        gltf.scene.traverse((c) => { if (c.isMesh && !found) found = c; });
        if (found) {
          const geo = found.geometry.clone();
          geo.applyMatrix4(found.matrixWorld);
          const mat = found.material.clone();
          enhanceSoulsMaterial(ctx.driver, mat, sharedFogUniforms, enhanceOpts);
          ownedResources.geos.push(geo); ownedResources.mats.push(mat);
          return { geo, mat };
        }
      } catch (err) {
        console.debug?.('[SoulsAssembler] batch fallback:', glbFile, err?.message || err);
      }
    }
    const geo = fallbackGeoFn();
    const mat = enhanceSoulsMaterial(ctx.driver, makeBackendPbrMaterial(ctx, { color: fallbackColor, roughness: 0.88, side: FT_MATERIAL_SIDES.DOUBLE }), sharedFogUniforms, enhanceOpts);
    ownedResources.geos.push(geo); ownedResources.mats.push(mat);
    return { geo, mat };
  }

  function registerInstancedTrackEntity(name, proto, instances, cullDist = 175) {
    const disp = createSceneRenderTrackDispatcher({
      THREE: ns || ctx.driver, backendAdapter: ctx.driver, scene, geometries: [proto.geo], materials: [proto.mat],
      maxInstances: instances.length + 4, lod0Distance: cullDist, lod1Distance: cullDist, cullDistance: cullDist,
      preferredTrack: SCENE_RENDER_TRACKS.FT_INSTANCE,
    });
    disp.setInstances(instances);
    ownedResources.dispatchers.push(disp);
    const batchGo = world.createGameObject({ name, tag: 'FTInstanceBatch' });
    attachSoaComp(batchGo, 'FtRenderTrackBridgeComponent', { track: 'ft_instance', assetRef: name, instanceCount: instances.length });
    dispatcherByEntityId.set(batchGo.entityId, disp);
  }

  const grassProto = await extractFirstMeshProto('souls_grass_tuft.glb', protoGeo('ConeGeometry', [0.38, 0.85, 5], 0.42), 0x3a4a28, { isGrass: true, noCastShadow: true });
  const grassList = [];
  for (let i = 0; i < 860 && grassList.length < 740; i += 1) {
    const gx = (seeded01(i * 3.1 + 1) * 2 - 1) * 44;
    const gz = -42 + seeded01(i * 5.7 + 2) * 96;
    if (Math.hypot(gx - anchors.bossArenaCenter[0], gz - anchors.bossArenaCenter[2]) < 15.5) continue;
    if (Math.abs(gx) < 2.2 && gz > 14 && gz < 44) continue;
    if (heightfield.sampleSlopeDeg(gx, gz) > 39) continue;
    grassList.push({ x: gx, y: heightfield.sampleHeight(gx, gz) - 0.04, z: gz, scale: 0.82 + seeded01(i * 7.3) * 0.68, rotY: seeded01(i * 11.1) * Math.PI * 2, radius: 0.9 });
  }
  registerInstancedTrackEntity('Batch_Limgrave_GrassSea_740', grassProto, grassList, 145);

  const pillarProto = await extractFirstMeshProto('souls_broken_pillar.glb', protoGeo('CylinderGeometry', [0.55, 0.65, 3.4, 8], 1.7), 0x3d3a36);
  const pillarList = [];
  for (let i = 0; i < 24; i += 1) {
    const ang = (i / 24) * Math.PI * 2;
    if (Math.abs(Math.sin(ang)) < 0.24 && Math.cos(ang) > 0) continue;
    const r = 19.8 + (i % 2) * 2.2;
    const px = anchors.bossArenaCenter[0] + Math.sin(ang) * r;
    const pz = anchors.bossArenaCenter[2] + Math.cos(ang) * r;
    pillarList.push({ x: px, y: heightfield.sampleHeight(px, pz), z: pz, scale: 0.92 + (i % 3) * 0.16, rotY: ang, radius: 2.2 });
    obstacles.push({ x: px, z: pz, radius: 0.95 });
  }
  registerInstancedTrackEntity('Batch_Arena_BrokenPillars', pillarProto, pillarList, 195);

  const wallProto = await extractFirstMeshProto('souls_ruin_wall_seg.glb', protoGeo('BoxGeometry', [2.2, 3.6, 0.45], 1.8), 0x363430);
  const wallList = [];
  for (let i = 0; i < 18; i += 1) {
    const ang = (i / 18) * Math.PI * 2 + 0.18;
    if (Math.abs(Math.sin(ang)) < 0.35 && Math.cos(ang) > 0) continue;
    const wx = anchors.bossArenaCenter[0] + Math.sin(ang) * 22.2;
    const wz = anchors.bossArenaCenter[2] + Math.cos(ang) * 22.2;
    wallList.push({ x: wx, y: heightfield.sampleHeight(wx, wz), z: wz, scale: 1.05, rotY: ang + Math.PI * 0.5, radius: 2.6 });
  }
  registerInstancedTrackEntity('Batch_Arena_RuinWalls', wallProto, wallList, 195);

  const rubbleProto = await extractFirstMeshProto('souls_ruin_rubble.glb', protoGeo('DodecahedronGeometry', [1.1, 0], 0.3, [1.4, 0.45, 1.2]), 0x34312d);
  const rubbleList = [];
  for (let i = 0; i < 32; i += 1) {
    const rx = (seeded01(i * 9.2 + 4) * 2 - 1) * 34;
    const rz = -30 + seeded01(i * 4.8 + 7) * 76;
    if (Math.hypot(rx, rz + 6) < 15.0) continue;
    rubbleList.push({ x: rx, y: heightfield.sampleHeight(rx, rz) - 0.05, z: rz, scale: 0.72 + seeded01(i * 2.7) * 0.55, rotY: seeded01(i * 6.1) * 6.28, radius: 2.4 });
  }
  registerInstancedTrackEntity('Batch_Valley_Rubble', rubbleProto, rubbleList, 185);

  const treeProto = await extractFirstMeshProto('souls_gnarled_tree.glb', protoGeo('ConeGeometry', [1.4, 6.2, 6], 3.1), 0x2b241d);
  const treeCoords = [[-2.6, 23.8], [10.8, 24.8], [-11.5, 34.0], [13.4, 30.5], [-17.5, 22.0], [16.8, 19.5], [-24.5, 8.0], [24.2, 6.5], [-27.0, -8.0], [26.5, -10.5], [-23.5, -24.0], [23.8, -25.0], [-16.0, 47.0], [15.5, 46.5]];
  registerInstancedTrackEntity('Batch_Limgrave_GnarledTrees', treeProto, treeCoords.map(([tx, tz], idx) => {
    obstacles.push({ x: tx, z: tz, radius: 0.85 });
    return { x: tx, y: heightfield.sampleHeight(tx, tz) - 0.1, z: tz, scale: 0.92 + (idx % 3) * 0.18, rotY: idx * 1.15, radius: 4.5 };
  }), 220);

  const boulderProto = await extractFirstMeshProto('souls_cliff_boulder.glb', protoGeo('DodecahedronGeometry', [1.9, 0], 1.4), 0x2a2c30);
  const boulderList = Array.from({ length: 24 }, (_, i) => {
    const bz = -42 + (i / 24) * 94;
    const minSide = bz > 18 ? 25.5 : 22;
    const bx = (i % 2 === 0 ? -1 : 1) * (minSide + seeded01(i * 3.7) * 18);
    return { x: bx, y: heightfield.sampleHeight(bx, bz) - 0.35, z: bz, scale: 0.9 + seeded01(i * 8.1) * 0.95, rotY: i * 0.9, radius: 3.5 };
  });
  registerInstancedTrackEntity('Batch_Valley_CliffBoulders', boulderProto, boulderList, 230);

  const brazierProto = await extractFirstMeshProto('souls_iron_brazier.glb', protoGeo('CylinderGeometry', [0.45, 0.32, 1.45, 8], 0.72), 0x262422);
  registerInstancedTrackEntity('Batch_Path_IronBraziers', brazierProto, brazierPositions.map((p) => ({ x: p[0], y: p[1], z: p[2], scale: 0.56, rotY: 0, radius: 1.4 })), 180);

  // 4. 49 骨角色与武器装配（主角出生在高台哥特残拱前俯瞰全谷，Boss 2.3× 实高 4.19m）
  const rawClipBank = await loadSoulsSharedClipBank(commercialAvailable, gltfLoader);
  const heroGo = world.createGameObject({ name: 'Hero_Tarnished_Knight', tag: 'Player' });
  heroGo.transform.setLocalPosition(3.95, heightfield.sampleHeight(3.95, 33.8), 33.8);
  attachSoaComp(heroGo, 'FtMeshRenderer', { materialId: 10, roughness: 0.42, metallic: 0.72 });
  const heroScript = attachSoaComp(heroGo, 'SoulsHeroControllerScript', {});
  const heroRig = await buildAnimatedSoulsFighter({
    THREE: ns, backendAdapter: ctx.driver, scene, commercialAvailable, gltfLoader, loadGlbOrFallback, rawClipBank, sharedFogUniforms,
    mixersOut: ownedResources.mixers, sliceGlbBase: SLICE_GLB_BASE,
    charGlb: 'souls_hero_knight.glb', weaponGlb: 'souls_hero_greatsword.glb', gripOffsetY: 0.22, isBoss: false,
  });
  entityVisualMap.set(heroGo.entityId, heroRig.holder);

  const bossGo = world.createGameObject({ name: 'Boss_Grave_Sentinel_2p3x', tag: 'Boss' });
  bossGo.transform.setLocalPosition(anchors.bossSpawnPos[0], heightfield.sampleHeight(anchors.bossSpawnPos[0], anchors.bossSpawnPos[2]), anchors.bossSpawnPos[2]);
  bossGo.transform.setLocalScale(2.3, 2.3, 2.3);
  attachSoaComp(bossGo, 'FtMeshRenderer', { materialId: 11, roughness: 0.40, metallic: 0.75 });
  const bossScript = attachSoaComp(bossGo, 'SoulsBossAiScript', { scaleFactor: 2.3, collisionRadius: 1.38, halberdReach: 4.55 });
  const bossRig = await buildAnimatedSoulsFighter({
    THREE: ns, backendAdapter: ctx.driver, scene, commercialAvailable, gltfLoader, loadGlbOrFallback, rawClipBank, sharedFogUniforms,
    mixersOut: ownedResources.mixers, sliceGlbBase: SLICE_GLB_BASE,
    charGlb: 'souls_boss_sentinel.glb', weaponGlb: 'souls_boss_halberd.glb', gripOffsetY: 0.72, isBoss: true,
  });
  entityVisualMap.set(bossGo.entityId, bossRig.holder);

  const combatInput = { moveX: 0, moveZ: 0, cameraYaw: 0 };
  world.registerSubsystem('soulsCombatContext', {
    heightfield, obstacles, heroScript, bossScript, input: combatInput,
    emitEvent: (ev) => {
      if (ev.type === 'hero_swing' && !ev.pos) ev.pos = heroRig.getWeaponWorldPos();
      onCombatEvent?.(ev);
    },
  });
  world.flushPendingStarts();

  // 5. L3 FtSceneGraphRenderBridge 直读 SoA 连续数组驱动全场景渲染与四轨裁剪
  let activeCameraRef = null;
  const mat4Scratch = makeBackendMat4(ctx);
  const renderBridge = createFtSceneGraphRenderBridge({
    world,
    onMeshEntry: (slot, entityId) => {
      const obj3d = entityVisualMap.get(entityId);
      if (!obj3d) return;
      mat4Scratch.fromArray?.(slot.matrix16);
      mat4Scratch.decompose?.(obj3d.position, obj3d.quaternion, obj3d.scale);
    },
    onLightEntry: (lSlot, entityId) => {
      const entry = entityLightMap.get(entityId);
      if (entry) { entry.light.position.set(lSlot.x, lSlot.y + entry.yOffset, lSlot.z); entry.light.intensity = lSlot.intensity; }
    },
    onTrackBridgeEntry: (_bSlot, entityId) => {
      const disp = dispatcherByEntityId.get(entityId);
      if (disp && activeCameraRef) disp.update(activeCameraRef);
    },
  });

  function applyTheme(theme) {
    const sunDir = computeSunDirectionFromTheme(theme);
    skyDome.uniforms.uZenith.value?.set?.(theme.sky.zenithColor);
    skyDome.uniforms.uMidSky.value?.set?.(theme.sky.midSkyColor);
    skyDome.uniforms.uHorizon.value?.set?.(theme.sky.horizonColor);
    skyDome.uniforms.uSunGlow.value?.set?.(theme.sky.sunGlowColor);
    skyDome.uniforms.uSunDir.value?.set?.(sunDir[0], sunDir[1], sunDir[2])?.normalize?.();
    skyDome.uniforms.uSunSize.value = theme.sky.sunDiscSize;
    skyDome.uniforms.uHazeExp.value = theme.sky.hazeExponent;

    hemiLight.color?.set?.(theme.sun.ambientSkyColor);
    hemiLight.groundColor?.set?.(theme.sun.ambientGroundColor);
    hemiLight.intensity = theme.sun.ambientIntensity;
    sunLight.color?.set?.(theme.sun.color);
    sunLight.intensity = theme.sun.intensity;

    sharedFogUniforms.uFogNear.value?.set?.(theme.fog.nearColor);
    sharedFogUniforms.uFogMid.value?.set?.(theme.fog.midColor);
    sharedFogUniforms.uFogHorizon.value?.set?.(theme.fog.farHorizonColor);
    sharedFogUniforms.uSunDir.value?.set?.(sunDir[0], sunDir[1], sunDir[2])?.normalize?.();
    sharedFogUniforms.uFogDensity.value = theme.fog.density;
    sharedFogUniforms.uFogHeightBase.value = theme.fog.heightBase;
    sharedFogUniforms.uFogHeightFalloff.value = theme.fog.heightFalloff;
    sharedFogUniforms.uFogMax.value = theme.fog.maxFogFactor;
    sharedFogUniforms.uSpireEmissive.value?.set?.(theme.accents.spireWindowEmissive);
    sharedFogUniforms.uSpireEmissiveInt.value = theme.accents.spireEmissiveIntensity;

    bonfireLight.color?.set?.(theme.accents.bonfireLightColor);
    for (const [eid, entry] of entityLightMap.entries()) {
      if (eid !== bonfireGo.entityId) entry.light.color?.set?.(theme.accents.brazierLightColor);
    }
  }
  applyTheme(initTheme);

  function stepFrame(simDt, rawDt, camera) {
    sharedFogUniforms.uTime.value += rawDt;
    activeCameraRef = camera;
    if (simDt > 0) world.stepUpdate(simDt);
    renderBridge.sync(camera);

    const hp = heroGo.transform.localPosition;
    const sunDir = computeSunDirectionFromTheme(themeController.getTheme());
    sunLight.target?.position?.set?.(hp[0], hp[1], hp[2] - 12);
    sunLight.position.set(hp[0] + sunDir[0] * 85, hp[1] + sunDir[1] * 85, hp[2] - 12 + sunDir[2] * 85);
    skyDome.mesh.position.copy(camera.position);

    heroRig.syncAnimAndWeapon(rawDt, heroScript.props.state, heroScript.rimPulse, 0, 0);
    const bossArmorGlow = Math.max(bossScript.telegraphFactor * 0.52, bossScript.props.phase === 2 ? 0.24 : 0);
    const bossWeaponGlow = Math.max(bossScript.telegraphFactor * 1.15, bossScript.props.phase === 2 ? 0.88 : 0);
    bossRig.syncAnimAndWeapon(rawDt, bossScript.props.state, bossScript.rimPulse, bossArmorGlow, bossWeaponGlow);
  }

  function dispose() {
    ownedResources.mixers.forEach((m) => m.stopAllAction?.());
    ownedResources.dispatchers.forEach((d) => d.dispose?.());
    renderBridge.dispose();
    world.dispose();
    ownedResources.geos.forEach((g) => g.dispose?.());
    ownedResources.mats.forEach((m) => m.dispose?.());
    scene.clear?.();
  }

  return {
    commercialAvailable, world, registry, renderBridge, heightfield,
    bonfirePosExact, brazierPositions, heroGo, bossGo, heroScript, bossScript,
    heroRig, bossRig, combatInput, applyTheme, stepFrame, dispose,
  };
}
