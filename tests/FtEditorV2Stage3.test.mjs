// FtEditorV2Stage3.test.mjs — 决策 #46 FTEditor v2.0 Stage 3 收官全链路自动化单测（含正式包 0 KB 剥离跨仓只读联动复核）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILTIN_WASTELAND_VFX_RECIPES,
  VFX_RECIPE_ACID_STEAM_VENT,
  VFX_RECIPE_AP_IMPACT_DEBRIS,
  VFX_RECIPE_MECH_MUZZLE_SPARKS,
  VFX_STAGE_NAMES,
  buildVfxComputeWgslContract,
  createDeclarativeGpuVfxSystem,
  validateVfxRecipe,
} from '../rendering/vfx/index.js';
import { createLocalInteractiveField2D } from '../rendering/interactive-field/index.js';
import {
  createAiNavAndFlowFieldEditorState,
  createCharacterAnimClipEditorState,
  createEditorSaveBridge,
  createFolderOutlinerState,
  createFtEditorCommandBridge,
  createInspectorContextRegistry,
  createMultiSceneWorldManager,
  createVfxRecipeEditorState,
  createWorldToolsAndPaletteState,
  validateEditorSavePath,
} from '../editor/index.js';

// 只读导入 FTCommonTools 正式包打包器与发版体检器（严格不修改 FTCommonTools 任何文件）
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('Stage3-1: 独立运行期 vfx-runtime/ 零 ft-editor 反向依赖与零 DOM + FTEngine/index.js 零静态引入 ft-editor', () => {
  const vfxDir = path.join(ENGINE_ROOT, 'rendering', 'vfx');
  const vfxFiles = fs.readdirSync(vfxDir).filter((f) => f.endsWith('.js'));
  assert.ok(vfxFiles.includes('VfxRecipeSchema.js'));
  assert.ok(vfxFiles.includes('DeclarativeGpuVfxSystem.js'));

  for (const file of vfxFiles) {
    const src = fs.readFileSync(path.join(vfxDir, file), 'utf8');
    assert.equal(/ft-editor/i.test(src), false, `vfx-runtime/${file} 禁止反向依赖 ft-editor`);
    assert.equal(/\b(document|window\.document|HTMLElement)\b/.test(src), false, `vfx-runtime/${file} 禁止依赖 DOM`);
    assert.equal(/\.(readPixels|mapAsync)\s*\(/.test(src), false, `vfx-runtime/${file} 禁止运行期 GPU 回读`);
  }

  const rootIndexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/import\s+[^;]*ft-editor|from\s+['"][^'"]*ft-editor/.test(rootIndexSrc), false);
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const verParts = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = verParts.length === 4 && (verParts[0] > 0 || verParts[1] > 0 || verParts[2] > 1 || (verParts[2] === 1 && verParts[3] >= 26));
  assert.ok(isAtLeast, `package.json 版本应 >= 0.0.1.26，当前为 ${pkg.version}`);
  assert.equal(pkg.exports['./rendering'], './rendering/index.js');
});

test('Stage3-2: 5 段式 GPU VFX 执行器（禁节点图 + WGSL 契约 + SharedVfxPool 4 轮显存 +0/+0 + 全局风/滚动场 + ±100m 零误差）', () => {
  assert.deepEqual(VFX_STAGE_NAMES, ['spawn', 'init', 'forces', 'overLifetime', 'render']);
  assert.equal(Object.keys(BUILTIN_WASTELAND_VFX_RECIPES).length, 3);

  // 严禁节点连线图结构
  const badNodeGraph = validateVfxRecipe({ recipeId: 'bad', nodes: [{ id: 1 }], edges: [] });
  assert.equal(badNodeGraph.valid, false);

  for (const rec of [VFX_RECIPE_MECH_MUZZLE_SPARKS, VFX_RECIPE_AP_IMPACT_DEBRIS, VFX_RECIPE_ACID_STEAM_VENT]) {
    const ok = validateVfxRecipe(rec);
    assert.equal(ok.valid, true);
    const wgsl = buildVfxComputeWgslContract(rec);
    assert.ok(wgsl.wgsl.includes('@compute @workgroup_size(64)'));
    assert.equal(wgsl.particleStrideBytes, 64);
    assert.equal(wgsl.uniformStrideBytes, 64);
  }

  // 联动全局风与局部滚动场
  const field = createLocalInteractiveField2D({ resolution: 64, worldSizeMeters: 32, kernel: 'SpringDecay' });
  field.injectImpulse({ worldX: 0, worldZ: 0, radiusMeters: 3.0, strength: 1.0, dirX: 1, dirZ: 0 });
  field.step(1 / 60);

  const sysNoWind = createDeclarativeGpuVfxSystem({ recipe: VFX_RECIPE_ACID_STEAM_VENT, seed: 42 });
  const sysWithWind = createDeclarativeGpuVfxSystem({ recipe: VFX_RECIPE_ACID_STEAM_VENT, seed: 42 });
  sysWithWind.setGlobalWind({ dirX: 1, dirY: 0, dirZ: 0, strength: 8.0 });
  sysWithWind.setInteractiveField(field);

  sysNoWind.burst(20);
  sysWithWind.burst(20);
  for (let i = 0; i < 15; i += 1) {
    sysNoWind.update(1 / 60);
    sysWithWind.update(1 / 60);
  }
  const avgXNoWind = sysNoWind.particles.filter((p) => p.active).reduce((s, p) => s + p.px, 0) / Math.max(1, sysNoWind.getDiagnostics().activeParticles);
  const avgXWithWind = sysWithWind.particles.filter((p) => p.active).reduce((s, p) => s + p.px, 0) / Math.max(1, sysWithWind.getDiagnostics().activeParticles);
  assert.ok(avgXWithWind - avgXNoWind > 0.25, `全局风与滚动场应显著推动粒子向右漂移: diff=${avgXWithWind - avgXNoWind}`);

  // 4 轮高频爆发显存与分配严格 +0/+0（复用 SharedVfxPool）
  const mockRenderer = { info: { memory: { geometries: 5, textures: 2 } } };
  const editorState = createVfxRecipeEditorState({ vfxSystem: sysWithWind });
  const audit = editorState.runFourRoundZeroLeakCheck(mockRenderer);
  assert.equal(audit.passed, true);
  assert.equal(audit.rounds.length, 4);
  for (const r of audit.rounds) {
    assert.equal(r.geoDelta, 0);
    assert.equal(r.texDelta, 0);
    assert.equal(r.runtimeAllocations, 0);
  }

  // ±100m 三连原点漂移 0.000000m 误差
  sysNoWind.reset();
  sysNoWind.burst(12);
  sysNoWind.update(1 / 60);
  const beforePos = sysNoWind.particles.filter((p) => p.active).map((p) => [p.px, p.py, p.pz]);
  sysNoWind.applyOriginShift(100, 0, -100);
  sysNoWind.applyOriginShift(-100, 0, 100);
  sysNoWind.applyOriginShift(100, 0, 100);
  sysNoWind.applyOriginShift(-100, 0, -100);
  const afterPos = sysNoWind.particles.filter((p) => p.active).map((p) => [p.px, p.py, p.pz]);
  assert.equal(beforePos.length, afterPos.length);
  for (let i = 0; i < beforePos.length; i += 1) {
    const err = Math.hypot(
      beforePos[i][0] - afterPos[i][0],
      beforePos[i][1] - afterPos[i][1],
      beforePos[i][2] - afterPos[i][2]
    );
    assert.ok(err < 1e-6, `±100m 漂移误差超标: ${err}`);
  }
});

test('Stage3-3: AiNavAndFlowFieldPanel 2.5D 多层 floorId 叠层 + VerticalPortal + FlowField + 拖障重算 A* + 巡逻与刷怪区序列化', () => {
  const nav = createAiNavAndFlowFieldEditorState({ gridWidth: 24, gridHeight: 24, floorIds: [0, 1] });
  nav.paintRoadRect(0, -10, 10, -2, 1);
  nav.paintShallowWaterRect(0, -10, -4, 3, 8, 6);
  nav.registerVerticalPortal({ id: 'stairs_main', fromFloorId: 0, toFloorId: 1, fromX: -4, fromZ: -4, toX: -4, toZ: -2, bidirectional: true });
  nav.addPatrolSpline({
    id: 'patrol_gate',
    floorId: 0,
    points: [{ x: -6, z: -6 }, { x: 4, z: -6 }, { x: 4, z: 4 }],
  });
  nav.addSpawnVolume({ id: 'spawn_raider_camp', floorId: 0, center: { x: 6, z: -5 }, radius: 4.5, maxAgents: 5 });

  // 初始直达 A*
  const pathBefore = nav.testAStarPath({ x: -8, z: 0, floorId: 0 }, { x: 8, z: 0, floorId: 0 });
  assert.equal(pathBefore.found, true);

  // 拖拽新增一道挡路高墙 -> 立即重算绕行
  nav.addOrMoveObstacle({ id: 'wall_mid', floorId: 0, minX: -1, maxX: 1, minZ: -5, maxZ: 5 });
  const pathAfter = nav.getOverlaySnapshot(0).lastAStarResult;
  assert.equal(pathAfter.found, true);
  assert.ok(pathAfter.waypoints.length >= 3, '新增中段墙体后 A* 应绕障产生折线拐点');
  const maxAbsZ = Math.max(...pathAfter.waypoints.map((p) => Math.abs(p.z)));
  assert.ok(maxAbsZ >= 4.5, `绕障路径应绕过 [-5, 5] 墙体: maxAbsZ=${maxAbsZ}`);

  // 跨楼层 F0 -> F1 经 VerticalPortal 真 2.5D 寻路
  const crossPath = nav.testAStarPath({ x: -8, z: -6, floorId: 0 }, { x: 6, z: 6, floorId: 1 });
  assert.equal(crossPath.found, true);
  assert.equal(crossPath.crossFloor, true);
  assert.equal(crossPath.viaPortalId, 'stairs_main');

  const snapF0 = nav.getOverlaySnapshot(0);
  assert.ok(snapF0.flowVectors.length > 20);
  assert.ok(snapF0.cells.some((c) => c.kind === 'road'));
  assert.ok(snapF0.cells.some((c) => c.kind === 'shallow_water'));
  assert.ok(snapF0.cells.some((c) => c.kind === 'blocked'));

  const serialized = nav.serializeForSceneJson();
  assert.equal(serialized.aiNavigation.patrolSplines.length, 1);
  assert.equal(serialized.aiNavigation.spawnVolumes.length, 1);
  assert.equal(serialized.aiNavigation.verticalPortals.length, 1);
});

test('Stage3-4: CharacterAnimClipPanel 动作裁剪 [trimStart, trimEnd] + 事件帧触发与 .anim.json 白名单保存（不改 .glb）', async () => {
  const fired = [];
  const savedRequests = [];
  const saveBridge = createEditorSaveBridge({
    fetchImpl: async (_url, init) => {
      savedRequests.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  const clipEditor = createCharacterAnimClipEditorState({
    saveBridge,
    onEventTriggered: (ev) => fired.push(ev.kind),
  });
  clipEditor.setTrimRange(0.1, 1.05, { playbackSpeed: 1.2, loopMode: 'once' });
  const st = clipEditor.getState();
  assert.equal(st.clip.trimStartSec, 0.1);
  assert.equal(st.clip.trimEndSec, 1.05);

  clipEditor.seek(0.1, { fireEvents: false });
  const res = clipEditor.seek(0.92, { fireEvents: true });
  assert.deepEqual(res.triggeredEvents.map((e) => e.kind), ['vfxTrigger', 'hitFrame', 'footstep']);
  assert.deepEqual(fired, ['vfxTrigger', 'hitFrame', 'footstep']);

  const saveRes = await clipEditor.saveClipMetadata();
  assert.equal(saveRes.saved, true);
  assert.equal(saveRes.path, 'content/data/animations/anim_mech_melee_slash.anim.json');
  assert.equal(savedRequests.length, 1);
});

test('Stage3-5: WorldToolsAndPalettePanel 四合一闭环 + Story 统一注册 + window.__ftEditor 7 项 Stage 3 指令', async () => {
  const worldManager = createMultiSceneWorldManager();
  worldManager.loadManifest({
    worldId: 'steelbone_valley',
    subScenes: [{ id: 'base', path: 'content/data/scenes/base.scene.json', mode: 'base' }],
  }, { base: { id: 'base', entities: [] } });
  const outliner = createFolderOutlinerState();
  const registry = createInspectorContextRegistry();

  // 确认 Story 与全部 Stage 3 动作均已统一收编至 InspectorContextRegistry
  const registeredIds = registry.listRegisteredActions().map((a) => a.id);
  for (const reqId of ['open_story_editor', 'open_vfx_editor', 'open_ai_nav_overlay', 'open_char_anim_clip', 'open_world_spline_tools', 'inline_material_inspector']) {
    assert.ok(registeredIds.includes(reqId), `缺少统一上下文动作: ${reqId}`);
  }

  const vfxEditor = createVfxRecipeEditorState();
  const aiNav = createAiNavAndFlowFieldEditorState();
  const charAnim = createCharacterAnimClipEditorState();
  const worldTools = createWorldToolsAndPaletteState({ worldManager, outlinerState: outliner });

  // 校验样条控制点、禁炸区、雾盒、--no-commercial 切换、资产实例化与 FT_PBR 材质球
  worldTools.updateSplineControlPoint('road', 'road_steelbone_main', 1, { x: 0, y: 0, z: -1 });
  worldTools.addNoDeformZone({ id: 'safe_bridge', center: { x: 5, z: 2 }, radiusMeters: 3.0 });
  worldTools.upsertFogVolume({ id: 'sphere_fog_basin', kind: 'SphereFog', center: { x: 0, y: 2, z: 0 }, density: 0.55 });
  const noCommList = worldTools.setNoCommercialMode(true);
  assert.ok(noCommList.every((a) => a.effectiveSource === 'procedural_fallback'));

  // 校验 EditorSaveBridge 覆盖全部 9 类运行期 JSON + editor-layouts
  assert.equal(validateEditorSavePath('content/data/vfx/vfx_mech_muzzle_sparks.vfx.json', 'vfx').valid, true);
  assert.equal(validateEditorSavePath('content/data/materials/mat_rust.mat.json', 'material').valid, true);
  assert.equal(validateEditorSavePath('../escape.vfx.json', 'vfx').valid, false);

  const saveBridge = createEditorSaveBridge({
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  });

  const bridge = createFtEditorCommandBridge({
    worldManager,
    outlinerState: outliner,
    vfxEditorState: vfxEditor,
    aiNavState: aiNav,
    charAnimState: charAnim,
    worldToolsState: worldTools,
    contextRegistry: registry,
    saveBridge,
  });

  // 逐一验证全部 7 项 Stage 3 window.__ftEditor 指令
  const loadedRec = bridge.loadVfxRecipe('vfx_ap_impact_debris');
  assert.equal(loadedRec.recipeId, 'vfx_ap_impact_debris');
  const burstRes = bridge.burstVfx(16);
  assert.equal(burstRes.spawned, 16);
  const navSnap = bridge.setNavFloorOverlay(1);
  assert.equal(navSnap.activeFloorId, 1);
  const astarRes = bridge.testAStarPath({ x: -6, z: -6, floorId: 0 }, { x: 6, z: 6, floorId: 0 });
  assert.equal(astarRes.found, true);
  const trimRes = bridge.trimCharacterAnim(0.12, 0.96);
  assert.equal(trimRes.clip.trimStartSec, 0.12);
  const palRes = bridge.selectAssetPalette('mech_strider_mk2', { noCommercialMode: true, instantiate: true, position: { x: 3, y: 0, z: 1 } });
  assert.equal(palRes.asset.effectiveSource, 'procedural_fallback');
  assert.ok(palRes.instantiated.id.startsWith('mech_strider_mk2_inst_'));
  const matRes = bridge.inspectMaterial({ wetness: 0.8, weathering: { rustAmount: 0.7 } });
  assert.equal(matRes.material.wetness, 0.8);
  assert.ok(matRes.previewSphere.effectiveRoughness < matRes.material.roughness);

  const vfxSaveRes = await bridge.save('vfx');
  assert.equal(vfxSaveRes.saved, true);
  assert.equal(vfxSaveRes.path, 'content/data/vfx/vfx_ap_impact_debris.vfx.json');
});

test('Stage3-6: 全仓正式包 0 KB 剥离联动复核（只读调用 FTCommonTools WebBundlePackager + ReleaseBundleAuditor）', async () => {
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-editor-stage3-strip-'));
  try {
    const projectDir = path.join(scratchRoot, 'mock-wasteland-game');
    const outputDir = path.join(scratchRoot, 'dist-web');

    // 1. 构造含全部 9 类运行期声明式 JSON 的模拟游戏工程
    const runtimeJsonFixtures = {
      'content/data/prefabs/mech_hero.prefab.json': { prefabId: 'mech_hero' },
      'content/data/scenes/steelbone.scene.json': { sceneId: 'steelbone', entities: [] },
      'content/data/stories/ch1_intro.story.json': { storyId: 'ch1_intro', steps: [] },
      'content/data/worlds/valley.world.json': { worldId: 'valley', scenes: [] },
      'content/data/animations/hero_run.anim.json': { clipId: 'hero_run', tracks: [] },
      'content/data/daytime/wasteland_default.daytime.json': { presetId: 'wasteland_default' },
      'content/data/weather/wasteland_weather.weather.json': { weatherSetId: 'wasteland_weather' },
      'content/data/audio/sfx_cannon.audio.json': { cueId: 'sfx_cannon', bus: 'SFX' },
      'content/data/vfx/vfx_mech_muzzle_sparks.vfx.json': VFX_RECIPE_MECH_MUZZLE_SPARKS,
    };

    for (const [relPath, payload] of Object.entries(runtimeJsonFixtures)) {
      const abs = path.join(projectDir, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, JSON.stringify(payload, null, 2), 'utf8');
    }

    // 2. 故意混入开发态 ft-editor/、editor-layouts/ 与 *.ft-editor.dev.js（必须被正式包 0 KB 剥离！）
    const devEditorDir = path.join(projectDir, 'FTEngine', 'ft-editor');
    const devLayoutsDir = path.join(projectDir, 'content', 'data', 'editor-layouts');
    fs.mkdirSync(devEditorDir, { recursive: true });
    fs.mkdirSync(devLayoutsDir, { recursive: true });
    fs.writeFileSync(path.join(devEditorDir, 'VfxRecipeEditorPanel.js'), 'export const DEV_ONLY = true;\n', 'utf8');
    fs.writeFileSync(path.join(devLayoutsDir, 'agent.layout.json'), '{"preset":"agent"}\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'boot.ft-editor.dev.js'), '// dev-only hook\n', 'utf8');

    // 3. 混入真实纯运行期 FTEngine 模块（vfx-runtime + ft-animation + weather-daytime）与纯净入口 index.html
    for (const runtimeSubdir of ['rendering/vfx', 'animation/ft-animation', 'world/weather-daytime']) {
      const srcDir = path.join(ENGINE_ROOT, runtimeSubdir);
      const dstDir = path.join(projectDir, 'FTEngine', runtimeSubdir);
      fs.mkdirSync(dstDir, { recursive: true });
      for (const f of fs.readdirSync(srcDir).filter((name) => name.endsWith('.js'))) {
        fs.copyFileSync(path.join(srcDir, f), path.join(dstDir, f));
      }
    }
    fs.writeFileSync(
      path.join(projectDir, 'index.html'),
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Release</title></head><body><script type="module" src="./FTEngine/rendering/vfx/index.js"></script></body></html>\n',
      'utf8'
    );

    // 4. 调用真实 FTCommonTools/WebBundlePackager 打包正式发行包
    const packReport = await packageReleaseWebBundle({
      projectRootDirectory: projectDir,
      outputDirectory: outputDir,
      shellConfig: {
        projectId: 'wasteland-stage3-audit',
        productName: 'Wasteland Stage3 Audit',
        appIdentifier: 'com.feitu.stage3audit',
        version: '0.0.1.26',
        semverVersion: '0.0.26',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine', 'boot.ft-editor.dev.js'],
      },
    });
    assert.ok(packReport.fileCount > 10);

    // 5. 断言全部 9 类运行期 JSON 100% 完整保留，而 ft-editor/ 与 editor-layouts/ 严格 0 KB 剥离
    for (const relPath of Object.keys(runtimeJsonFixtures)) {
      const outPath = path.join(outputDir, relPath);
      assert.equal(fs.existsSync(outPath), true, `正式包必须保留运行期 JSON: ${relPath}`);
    }
    assert.equal(fs.existsSync(path.join(outputDir, 'FTEngine', 'ft-editor')), false, 'ft-editor/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outputDir, 'content', 'data', 'editor-layouts')), false, 'editor-layouts/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outputDir, 'boot.ft-editor.dev.js')), false, '*.ft-editor.dev.js 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outputDir, 'FTEngine', 'rendering', 'vfx', 'DeclarativeGpuVfxSystem.js')), true, '运行期 rendering/vfx 必须保留');

    // 6. 调用真实 FTCommonTools/ReleaseBundleAuditor 执行发版体检
    const audit = auditReleaseBundle({ bundleDirectory: outputDir, targetPlatform: 'web' });
    const errorCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包体检失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errorCount, 0);
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  }
});
