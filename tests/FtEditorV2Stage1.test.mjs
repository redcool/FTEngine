import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_ANIMATION_INTERPOLATIONS,
  FT_ANIMATION_LOOP_MODES,
  FT_ANIMATION_VALUE_TYPES,
  validateAnimationClip,
  serializeAnimationClip,
  evaluateCubicBezierEasing,
  evaluateHermite1D,
  createFtAnimationEvaluator,
  createFtAnimationTargetBinder,
  createFtAnimationPlayer,
} from '../animation/ft-animation/index.js';
import {
  EDITOR_LAYOUT_PRESETS,
  AGENT_VIEWPORT_MIN_RATIO,
  parseLayoutPresetFromUrl,
  createEditorLayoutManager,
  createFolderOutlinerState,
  SUB_SCENE_KINDS,
  projectFp64ToRenderSpace,
  createMultiSceneWorldManager,
  createPlayModeSessionManager,
  createInspectorContextRegistry,
  createAnimationTimelineState,
  createFtEditorCommandBridge,
  createEditorCommandStack,
  validateEditorSavePath,
  createEditorSaveBridge,
  mountFtEditorIfDev,
} from '../editor/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('Stage1-1: 独立运行期 ft-animation/ 4种插值误差<1e-5 + 零GC + 事件派发 + 零 ft-editor 依赖红线', () => {
  // 1. 静态护栏审计：FTEngine/ft-animation/ 严禁任何 ft-editor 或 DOM 依赖
  const animDir = path.join(ENGINE_ROOT, 'animation', 'ft-animation');
  for (const file of fs.readdirSync(animDir)) {
    if (!file.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(animDir, file), 'utf8');
    assert.equal(/ft-editor/i.test(src), false, `ft-animation/${file} must NEVER reference ft-editor`);
    assert.equal(/\bdocument\b|\bwindow\b/.test(src), false, `ft-animation/${file} must be zero-DOM runtime`);
  }

  // 2. 四种插值解析精度验证 (< 1e-5)
  const clip = {
    version: 1,
    animId: 'stage1_precision_clip',
    duration: 2.0,
    loopMode: FT_ANIMATION_LOOP_MODES.LOOP,
    tracks: [
      {
        id: 't_step',
        targetPath: 'flag.active',
        valueType: FT_ANIMATION_VALUE_TYPES.BOOL,
        interpolation: FT_ANIMATION_INTERPOLATIONS.STEP,
        keyframes: [{ time: 0, value: false }, { time: 1.0, value: true }],
      },
      {
        id: 't_linear',
        targetPath: 'fog.density',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [{ time: 0, value: 0.2 }, { time: 2.0, value: 0.8 }],
      },
      {
        id: 't_bezier',
        targetPath: 'transform.position.y',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER,
        keyframes: [
          { time: 0, value: 0, bezier: [0.25, 0.1, 0.25, 1.0] },
          { time: 2.0, value: 10, bezier: [0.25, 0.1, 0.25, 1.0] },
        ],
      },
      {
        id: 't_hermite',
        targetPath: 'sun.intensity',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.HERMITE,
        keyframes: [
          { time: 0, value: 1.0, outTangent: 2.0 },
          { time: 2.0, value: 3.0, inTangent: -1.0 },
        ],
      },
      {
        id: 't_color',
        targetPath: 'sun.color',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [{ time: 0, value: '#000000' }, { time: 2.0, value: '#ffffff' }],
      },
    ],
    events: [
      { time: 0.5, name: 'thunder_flash', payload: { exposure: 2.4 } },
      { time: 1.5, name: 'footstep_right', payload: { foot: 'R' } },
    ],
  };

  assert.equal(validateAnimationClip(clip).valid, true);
  const serialized = serializeAnimationClip(clip);
  assert.equal(validateAnimationClip(JSON.parse(serialized)).valid, true);

  const evaluator = createFtAnimationEvaluator(clip);
  const s1 = evaluator.evaluateAt(0.75);
  const s2 = evaluator.evaluateAt(1.25);
  // 零 GC 验证：返回同一复用数组引用与同一槽位引用
  assert.strictEqual(s1, s2);
  assert.equal(evaluator.getDiagnostics().runtimeAllocations, 0);

  // 精度对比解析解 (< 1e-5)
  const sampleAt1 = evaluator.evaluateAt(1.0);
  assert.equal(sampleAt1[0].bool, true); // step at 1.0
  assert.ok(Math.abs(sampleAt1[1].scalar - 0.5) < 1e-6); // linear midpoint
  const analyticalBezier = 10 * evaluateCubicBezierEasing(0.5, 0.25, 0.1, 0.25, 1.0);
  assert.ok(Math.abs(sampleAt1[2].scalar - analyticalBezier) < 1e-6);
  // Hermite at u=0.5, dt=2, p0=1, p1=3, m0=2, m1=-1: 0.5*1 + 0.125*(4) + 0.5*3 - 0.125*(-2) = 2.75
  const analyticalHermite = evaluateHermite1D(0.5, 1.0, 3.0, 2.0, -1.0, 2.0);
  assert.ok(Math.abs(analyticalHermite - 2.75) < 1e-6);
  assert.ok(Math.abs(sampleAt1[3].scalar - 2.75) < 1e-6);
  assert.ok(Math.abs(sampleAt1[4].vec3[0] - 0.5) < 1e-6);

  // 3. 播放器绑定 + 事件精准派发 + seek 默认不误触
  const targetObj = {
    flag: { active: false },
    fog: { density: 0 },
    transform: { position: { y: 0 } },
    sun: { intensity: 0, color: [0, 0, 0] },
  };
  const firedEvents = [];
  const binder = createFtAnimationTargetBinder(targetObj);
  const player = createFtAnimationPlayer({
    clip,
    binder,
    onEvent: (ev) => firedEvents.push(ev.name),
  });

  // seek 默认 fireEvents=false 不误触发事件
  player.seek(1.8);
  assert.equal(firedEvents.length, 0);
  assert.ok(Math.abs(targetObj.fog.density - 0.74) < 1e-5);

  // 正常播放跨 0.5s 和 1.5s 触发事件
  player.stop();
  player.play();
  for (let i = 0; i < 40; i += 1) player.update(0.05); // 2.0s 完整一周期
  assert.deepEqual(firedEvents, ['thunder_flash', 'footstep_right']);
  player.dispose();
});

test('Stage1-2: EditorLayoutManager Human/Agent 双预设 + Agent 视口 >=80% + URL 解析与 JSON 持久化', () => {
  assert.equal(parseLayoutPresetFromUrl('?editor=1&layout=agent'), EDITOR_LAYOUT_PRESETS.AGENT);
  assert.equal(parseLayoutPresetFromUrl('?layout=human'), EDITOR_LAYOUT_PRESETS.HUMAN);

  const mockStore = new Map();
  const storage = {
    setItem: (k, v) => mockStore.set(k, v),
    getItem: (k) => mockStore.get(k) ?? null,
  };

  const mgr = createEditorLayoutManager({ locationSearch: '?layout=agent', storage });
  const agentMetrics = mgr.getMetrics(1280, 800);
  assert.equal(mgr.getState().preset, EDITOR_LAYOUT_PRESETS.AGENT);
  assert.ok(
    agentMetrics.viewportAreaRatio >= AGENT_VIEWPORT_MIN_RATIO,
    `Agent viewport area ratio must be >= 0.80, got ${agentMetrics.viewportAreaRatio}`
  );
  assert.equal(agentMetrics.meetsAgentViewportGate, true);

  mgr.setPreset(EDITOR_LAYOUT_PRESETS.HUMAN);
  mgr.setPanelSize('left', 280);
  const savedJson = mgr.exportLayoutJson();

  const mgr2 = createEditorLayoutManager({ storage });
  assert.equal(mgr2.loadFromLocalStorage(), true);
  assert.equal(mgr2.getState().leftWidthPx, 280);

  mgr2.importLayoutJson(savedJson);
  assert.equal(mgr2.getState().preset, EDITOR_LAYOUT_PRESETS.HUMAN);
});

test('Stage1-3: FolderOutlinerState UE 零 Transform 虚拟文件夹 + 可见性级联 + 锁定防误选 + scene.json 往返', () => {
  const outliner = createFolderOutlinerState();
  const subFolder = outliner.createFolder({ id: 'folder_ruins', name: 'EastRuins', parentFolderId: 'folder_buildings' });
  assert.equal(subFolder.affectsTransform, false);

  const ent = outliner.registerEntity({
    id: 'tower_01',
    name: '东哨塔',
    type: 'building',
    sceneId: 'village_core',
    folderId: 'folder_buildings',
    parentEntityId: 'root_block',
    transform: { position: [12.5, 0, -48.25], rotation: [0, 1.57, 0], scale: [1.2, 1.2, 1.2] },
  });
  const beforeTransform = JSON.stringify(ent.transform);
  const beforeParent = ent.parentEntityId;

  // 多次移入/移出不同 Folder，绝对不得改变实体的 Transform 与空间父节点
  outliner.moveEntityToFolder('tower_01', 'folder_ruins');
  outliner.moveEntityToFolder('tower_01', 'folder_props');
  outliner.moveEntityToFolder('tower_01', null);
  outliner.moveEntityToFolder('tower_01', 'folder_ruins');
  assert.equal(JSON.stringify(ent.transform), beforeTransform);
  assert.equal(ent.parentEntityId, beforeParent);

  // 父文件夹隐藏 -> 子文件夹与内部实体级联隐藏且不可选中
  outliner.setFolderVisible('folder_buildings', false);
  assert.equal(outliner.isEntityEffectivelyVisible('tower_01'), false);
  assert.equal(outliner.canSelectEntity('tower_01'), false);
  outliner.setFolderVisible('folder_buildings', true);

  // 锁定文件夹防误选
  outliner.setFolderLocked('folder_ruins', true);
  assert.equal(outliner.canSelectEntity('tower_01'), false);
  outliner.setFolderLocked('folder_ruins', false);
  assert.equal(outliner.canSelectEntity('tower_01'), true);

  // 搜索过滤与 scene.json 序列化往返
  outliner.setFilter({ search: '东哨塔', type: 'building' });
  const rows = outliner.getFlattenedRows();
  assert.ok(rows.some((r) => r.rowKind === 'entity' && r.id === 'tower_01'));

  const dumped = outliner.serializeForScene('village_core');
  const restored = createFolderOutlinerState({ initialFolders: [] });
  restored.loadFromSceneData(dumped);
  assert.equal(restored.entities.get('tower_01')?.folderId, 'folder_ruins');
});

test('Stage1-4: MultiSceneWorldManager world.manifest.json 混合多场景 + Active Scene 独立保存 + FP64 坐标', () => {
  const manifest = {
    version: 1,
    worldId: 'wasteland_north',
    chunkSizeMeters: 200,
    subScenes: [
      { id: 'base_terrain', name: '共享地形底座', kind: SUB_SCENE_KINDS.BASE, path: 'content/data/scenes/base_terrain.scene.json' },
      { id: 'village_core', name: '钢骨村核心区', kind: SUB_SCENE_KINDS.SEMANTIC, path: 'content/data/scenes/village_core.scene.json' },
      { id: 'chunk_1_0', name: '荒野区块(1,0)', kind: SUB_SCENE_KINDS.CHUNK, path: 'content/data/scenes/chunk_1_0.scene.json', chunkCoord: [1, 0] },
    ],
  };

  const wm = createMultiSceneWorldManager();
  const summary = wm.loadManifest(manifest, {
    village_core: {
      entities: [{ id: 'gate_b01', name: 'B01 铁门', transform: { position: [125430.125, 0, -98765.375] } }],
    },
  });
  assert.equal(summary.loadedSceneCount, 3);
  assert.equal(wm.findEntity('gate_b01').entity.transform.position[0], 125430.125);

  // Floating Origin 重定位至 [125400, 0, -98800]：渲染空间偏移严格精确无抖动
  wm.setFloatingOrigin(125400, 0, -98800);
  const renderPos = wm.getEntityRenderPosition('gate_b01');
  assert.ok(Math.abs(renderPos[0] - 30.125) < 1e-9 && Math.abs(renderPos[2] - 34.625) < 1e-9);

  // 切换激活场景并放置新物体，按场景独立导出互不污染
  wm.setActiveScene('chunk_1_0');
  wm.addEntityToActiveScene({ id: 'ruin_pillar', name: '断柱', transform: { position: [240.5, 0, 18.25] } });
  const exportedChunk = wm.exportSceneObject('chunk_1_0');
  const exportedVillage = wm.exportSceneObject('village_core');
  assert.equal(exportedChunk.entities.length, 1);
  assert.equal(exportedChunk.entities[0].id, 'ruin_pillar');
  assert.equal(exportedVillage.entities.length, 1);
  assert.equal(exportedVillage.entities[0].id, 'gate_b01');

  // 单独显隐子场景
  wm.setSceneVisible('chunk_1_0', false);
  assert.equal(wm.getAllEntities({ onlyVisibleScenes: true }).length, 1);
});

test('Stage1-5: PlayModeSessionManager 默认 100% 回滚 + UE 单物体 Apply to Edit + Ctrl+Z 撤销栈', () => {
  const stack = createEditorCommandStack();
  const worldState = {
    entities: [
      { id: 'crate_a', position: [0, 0, 0] },
      { id: 'crate_b', position: [5, 0, 0] },
    ],
  };

  const playMgr = createPlayModeSessionManager({
    captureWorldSnapshot: () => worldState,
    restoreWorldSnapshot: (snap) => {
      worldState.entities = snap.entities;
    },
    captureEntityState: (id) => worldState.entities.find((e) => e.id === id) || null,
    applyEntityState: (id, nextState) => {
      const idx = worldState.entities.findIndex((e) => e.id === id);
      if (idx >= 0) worldState.entities[idx] = nextState;
    },
    commandStack: stack,
  });

  // 进入 Play，移动两个箱子，但只对 crate_a 点击 Apply to Edit
  assert.equal(playMgr.enterPlay().entered, true);
  worldState.entities[0].position = [12, 2, -4];
  worldState.entities[1].position = [99, 50, -99];
  assert.equal(playMgr.applyPlayObjectToEdit('crate_a').marked, true);

  // 退出 Play：crate_b 100% 回滚至 [5,0,0]，crate_a 保留 [12,2,-4] 且支持 Ctrl+Z 撤销
  const exitRes = playMgr.exitPlay();
  assert.deepEqual(exitRes.appliedIds, ['crate_a']);
  assert.deepEqual(worldState.entities[0].position, [12, 2, -4]);
  assert.deepEqual(worldState.entities[1].position, [5, 0, 0]);

  // Ctrl+Z 撤销 Apply 变更，Ctrl+Y 重做
  assert.ok(stack.undo());
  assert.deepEqual(worldState.entities[0].position, [0, 0, 0]);
  assert.ok(stack.redo());
  assert.deepEqual(worldState.entities[0].position, [12, 2, -4]);
});

test('Stage1-6: Inspector 上下文跳转 + FTAnimation 底部时间轴 + EditorSaveBridge 扩展白名单 + window.__ftEditor 13项命令桥 + 生产0加载', async () => {
  // 1. Inspector 上下文注册表（内置 Prefab/FTAnimation/Story + 预留 Stage 2/3 插件注册）
  const ctxReg = createInspectorContextRegistry();
  ctxReg.registerContextAction({
    id: 'open_weather_editor',
    label: 'Open in Weather Editor ↗',
    targetEditor: 'weather',
    stageTag: 'stage2',
    matches: (ent) => Boolean(ent.components?.weatherVolume),
  });
  const matched = ctxReg.resolveActionsForEntity({
    id: 'hero_lift',
    prefabId: 'pf_lift',
    animationClipId: 'anim_lift',
    storyId: 'st_intro',
    components: { weatherVolume: true },
  });
  assert.equal(matched.length, 4);

  // 2. EditorSaveBridge 扩展白名单与路径穿越拦截
  assert.equal(validateEditorSavePath('content/data/animations/daytime.anim.json', 'animation').valid, true);
  assert.equal(validateEditorSavePath('content/data/worlds/north.world.json', 'world').valid, true);
  assert.equal(validateEditorSavePath('content/data/editor-layouts/agent.layout.json', 'layout').valid, true);
  assert.equal(validateEditorSavePath('content/data/animations/../../evil.anim.json', 'animation').valid, false);
  assert.equal(validateEditorSavePath('C:/evil/a.anim.json', 'animation').valid, false);

  // 3. 完整联调 window.__ftEditor 命令桥 + 底部时间轴增删关键帧与保存
  const stack = createEditorCommandStack();
  const layoutManager = createEditorLayoutManager({ initialPreset: EDITOR_LAYOUT_PRESETS.HUMAN });
  const outliner = createFolderOutlinerState();
  const worldManager = createMultiSceneWorldManager();
  const savedPayloads = [];
  const saveBridge = createEditorSaveBridge({
    fetchImpl: async (_url, init) => {
      savedPayloads.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  const timeline = createAnimationTimelineState({ commandStack: stack, saveBridge });
  timeline.addOrUpdateKeyframe(0, { time: 1.0, value: 2.2 });
  assert.equal(timeline.getClipData().tracks[0].keyframes.length, 4);
  stack.undo();
  assert.equal(timeline.getClipData().tracks[0].keyframes.length, 3);
  const svgCurve = timeline.sampleTrackCurveSvgPoints(0);
  assert.ok(svgCurve.polylinePoints.length > 10);

  const playMgr = createPlayModeSessionManager({
    captureWorldSnapshot: () => ({ entities: worldManager.getAllEntities() }),
    restoreWorldSnapshot: () => {},
    captureEntityState: (id) => worldManager.findEntity(id)?.entity || null,
    applyEntityState: (id, st) => worldManager.updateEntity(id, st),
    commandStack: stack,
  });

  const bridge = createFtEditorCommandBridge({
    layoutManager,
    worldManager,
    outlinerState: outliner,
    playSessionManager: playMgr,
    timelineState: timeline,
    commandStack: stack,
    saveBridge,
    contextRegistry: ctxReg,
  });

  bridge.loadScenes(
    {
      worldId: 'test_world',
      subScenes: [{ id: 'main', path: 'content/data/scenes/main.scene.json' }],
    },
    {
      main: {
        entities: [{ id: 'e1', name: '灯塔', prefabId: 'pf_beacon', animationClipId: 'anim_lift', folderId: 'folder_lights' }],
      },
    }
  );
  assert.equal(bridge.dispatch({ type: 'setLayout', preset: 'agent' }).preset, 'agent');
  assert.equal(bridge.select('e1').contextActions.length, 2);
  assert.equal(bridge.focus('e1').focused, true);
  assert.equal(bridge.seek(1.5).currentTime, 1.5);
  assert.equal(bridge.setCameraPreset('top').cameraPreset, 'top');
  assert.equal(bridge.setGizmos(false).physics, false);
  assert.equal(bridge.play().entered, true);
  assert.equal(bridge.applyPlayObjectToEdit('e1').marked, true);
  assert.equal(bridge.stop().appliedCount, 1);

  const saveRes = await bridge.save('animation', 'content/data/animations/stage1.anim.json');
  assert.equal(saveRes.saved, true);
  assert.equal(savedPayloads[0].kind, 'animation');

  const diag = bridge.getDiagnostics(1280, 800);
  assert.equal(diag.layoutPreset, 'agent');
  assert.ok(diag.layoutMetrics.viewportAreaRatio >= 0.8);

  // 4. 向后兼容：非开发态 0 加载
  const prodGuard = mountFtEditorIfDev({ isDev: false });
  assert.equal(prodGuard.isDev, false);
  assert.equal(prodGuard.mounted, false);
});
