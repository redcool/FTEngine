// Decision132SoulsDarkSliceCore.test.mjs — 决策 #132 Wave 2 暗黑奇幻老头环 3 分钟垂直切片专项单测（<=380L）。
// 覆盖：81×81 高度场双线性采样与防穿地、ECS/SoA × FtSceneGraphRenderBridge 装配、2.3× 重甲 Boss 快慢刀/二阶段/处决/重生全状态机、T 键双主题热切、4 轮销毁 +0/+0 与静态卫生红线。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createFtComponentRegistry,
  createFtSceneGraphWorld,
} from '../foundation/scene-graph/index.js';
import { createFtSceneGraphRenderBridge } from '../rendering/pipeline/FtSceneGraphRenderBridge.js';
import {
  SOULS_THEMES,
  SOULS_THEME_IDS,
  computeSunDirectionFromTheme,
  createSoulsThemeController,
} from '../examples/souls-dark-slice/SoulsThemeConfigs.js';
import {
  LIMGRAVE_SLICE_ANCHORS,
  createSoulsHeightfieldSampler,
} from '../examples/souls-dark-slice/SoulsHeightfieldCollision.js';
import {
  registerSoulsGameplaySchemas,
} from '../examples/souls-dark-slice/SoulsCombatAndBossScripts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const SLICE_DIR = path.join(ENGINE_ROOT, 'examples', 'souls-dark-slice');

test('D132-01: 81x81 高度场双线性插值、陡崖滑移阻挡与第三人称相机防穿地', () => {
  const sharedHfPath = path.resolve(ENGINE_ROOT, '..', 'SharedAssets', 'glb', 'souls-dark-slice', 'souls_overlook_heightfield.json');
  const samplers = [createSoulsHeightfieldSampler(null)];
  if (fs.existsSync(sharedHfPath)) {
    samplers.push(createSoulsHeightfieldSampler(JSON.parse(fs.readFileSync(sharedHfPath, 'utf8'))));
  }

  for (const hf of samplers) {
    assert.equal(hf.gridSize, 81);
    const hSpawn = hf.sampleHeight(0, 50);
    const hBonfire = hf.sampleHeight(4.6, 29.0);
    const hArena = hf.sampleHeight(0, -6.0);
    const hSpire = hf.sampleHeight(0, -68.0);
    assert.ok(hSpawn >= 8.2 && hSpawn <= 9.8, `overlookSpawn height=${hSpawn}`);
    assert.ok(hBonfire >= 4.5 && hBonfire <= 7.5, `bonfirePos height=${hBonfire}`);
    assert.ok(Math.abs(hArena) < 0.08, `bossArenaCenter flat y=0 got ${hArena}`);
    assert.ok(hSpire >= 7.5, `citadelSpirePos height=${hSpire}`);

    // 圆形石柱碰撞推离验证
    const obstacles = [{ x: 0, z: 0, radius: 1.2 }];
    const pushed = hf.resolveCharacterMovement({ x: 0, z: 3, nextX: 0, nextZ: 0.4, radius: 0.5, obstacles });
    assert.equal(pushed.collidedObstacle, true);
    assert.ok(Math.hypot(pushed.x, pushed.z) >= 1.69, '角色不得穿入石柱半径内部');

    // 相机防穿地下：即使目标点压到地下 -12m，解算后仍严格高于地面 + minClearance
    const cam = hf.resolveCameraPosition({
      focusX: 0, focusY: hSpawn + 1.5, focusZ: 48,
      desiredX: 0, desiredY: -12.0, desiredZ: 52.5,
      minClearance: 0.62,
    });
    assert.ok(cam.groundClearance >= 0.619, `camera clearance=${cam.groundClearance}`);
    assert.ok(cam.y >= hf.sampleHeight(cam.x, cam.z) + 0.619);
  }
});

test('D132-02: 双主题 JSON 色盘 (dark_fantasy / wasteland_scifi) T 键热切换与低角度斜阳契约', () => {
  const df = SOULS_THEMES[SOULS_THEME_IDS.DARK_FANTASY];
  const ws = SOULS_THEMES[SOULS_THEME_IDS.WASTELAND_SCIFI];
  assert.ok(df.sun.elevationDeg >= 14 && df.sun.elevationDeg <= 18, '宁姆格福低角度暖金斜阳须在 14°~18°');
  assert.notEqual(df.accents.spireWindowEmissive, ws.accents.spireWindowEmissive);

  const dir = computeSunDirectionFromTheme(df);
  assert.ok(Math.abs(Math.hypot(dir[0], dir[1], dir[2]) - 1.0) < 1e-5);
  assert.ok(dir[1] > 0.22 && dir[1] < 0.35);

  const events = [];
  const ctrl = createSoulsThemeController({
    initialTheme: SOULS_THEME_IDS.DARK_FANTASY,
    onThemeChange: (_theme, id) => events.push(id),
  });
  assert.equal(ctrl.getThemeId(), SOULS_THEME_IDS.DARK_FANTASY);
  ctrl.toggleTheme();
  assert.equal(ctrl.getThemeId(), SOULS_THEME_IDS.WASTELAND_SCIFI);
  ctrl.toggleTheme();
  assert.equal(ctrl.getThemeId(), SOULS_THEME_IDS.DARK_FANTASY);
  assert.deepEqual(events, [SOULS_THEME_IDS.WASTELAND_SCIFI, SOULS_THEME_IDS.DARK_FANTASY]);
  ctrl.dispose();
});

test('D132-03: ECS/SoA × FtSceneGraphRenderBridge 装配 + 2.3x Boss 快慢刀/二阶段/韧性处决/死亡重生 + 4 轮销毁 +0/+0', () => {
  const hf = createSoulsHeightfieldSampler(null);

  for (let round = 0; round < 4; round += 1) {
    const registry = createFtComponentRegistry({ registerBuiltins: true });
    registerSoulsGameplaySchemas(registry);
    const world = createFtSceneGraphWorld({ worldName: `SoulsRound_${round}` });
    const combatEvents = [];

    const heroGo = world.createGameObject({ name: 'Hero_Knight', tag: 'Player' });
    heroGo.transform.setLocalPosition(0, hf.sampleHeight(0, 47.4), 47.4);
    heroGo.addComponent(registry.instantiate('FtMeshRenderer', { materialId: 10 }).component);
    const heroScript = registry.instantiate('SoulsHeroControllerScript', {}).component;
    heroGo.addComponent(heroScript);

    const bossGo = world.createGameObject({ name: 'Boss_Sentinel_2p3x', tag: 'Boss' });
    bossGo.transform.setLocalPosition(0, 0, -15);
    bossGo.transform.setLocalScale(2.3, 2.3, 2.3);
    bossGo.addComponent(registry.instantiate('FtMeshRenderer', { materialId: 11 }).component);
    const bossScript = registry.instantiate('SoulsBossAiScript', { scaleFactor: 2.3 }).component;
    bossGo.addComponent(bossScript);

    const grassBatchGo = world.createGameObject({ name: 'Batch_Grass_740', tag: 'FTInstanceBatch' });
    grassBatchGo.addComponent(registry.instantiate('FtRenderTrackBridgeComponent', {
      track: 'ft_instance', assetRef: 'souls_grass_tuft.glb', instanceCount: 740,
    }).component);

    const input = { moveX: 0, moveZ: 0, cameraYaw: 0 };
    world.registerSubsystem('soulsCombatContext', {
      heightfield: hf,
      obstacles: [],
      heroScript,
      bossScript,
      input,
      emitEvent: (ev) => combatEvents.push(ev),
    });
    world.flushPendingStarts();

    assert.equal(heroScript.isSoaBacked, true, '主角控制器状态须透明映射到底层 SoA 连续数组');
    assert.equal(bossScript.isSoaBacked, true, 'Boss 状态机须透明映射到底层 SoA 连续数组');

    let syncedBossScale = 0;
    let syncedTrackInstances = 0;
    const bridge = createFtSceneGraphRenderBridge({
      world,
      onMeshEntry: (slot, eid) => { if (eid === bossGo.entityId) syncedBossScale = slot.scale; },
      onTrackBridgeEntry: (bSlot) => { syncedTrackInstances = bSlot.instanceCount; },
    });
    bridge.sync();
    assert.ok(Math.abs(syncedBossScale - 2.3) < 1e-4, `Boss SoA worldScale=${syncedBossScale}`);
    assert.equal(syncedTrackInstances, 740);

    // 1. 踏入遗迹广场触发 Boss 战
    assert.equal(bossScript.props.aggro, false);
    heroGo.transform.setLocalPosition(0, 0, -11.5);
    world.stepUpdate(1 / 60);
    assert.equal(bossScript.props.aggro, true, '走入 R=21m 广场须自动触发 Boss 战');
    assert.ok(combatEvents.some((e) => e.type === 'boss_aggro'));

    // 2. 翻滚 0.32s 无敌帧验证：进入无敌窗期间免伤，且末段减速不滑步
    assert.equal(heroScript.triggerAction('roll', [0, -1]), true);
    world.stepUpdate(0.12);
    assert.equal(heroScript.isInvulnerable, true);
    assert.equal(heroScript.receiveDamage(45, 0, -15), false, '翻滚无敌帧内应完全免疫伤害');
    for (let f = 0; f < 30; f += 1) world.stepUpdate(1 / 60);
    assert.equal(heroScript.props.state, 'idle');

    // 3. Boss 三套快慢刀招式轮转验证
    const seenBossStates = new Set();
    for (let f = 0; f < 260; f += 1) {
      world.stepUpdate(1 / 30);
      seenBossStates.add(bossScript.props.state);
    }
    assert.ok(
      seenBossStates.has('windup_drag_sweep') || seenBossStates.has('windup_leap_slam') || seenBossStates.has('windup_double_cleave'),
      `Boss 招式集合=${[...seenBossStates].join(',')}`
    );

    // 4. 打空韧性触发跪地处决窗口 -> 主角左键触发致命处决 (riposte)
    heroScript.props.hp = 100;
    heroScript.props.stamina = 100;
    heroScript._enterState('idle', 0);
    const bpNow = bossGo.transform.localPosition;
    heroGo.transform.setLocalPosition(bpNow[0], bpNow[1], bpNow[2] + 2.2);
    bossScript.receiveHeroHit({ damage: 60, poiseDamage: 120, heavy: true });
    assert.equal(bossScript.props.state, 'staggered');
    assert.equal(bossScript.isRiposteOpen, true);
    assert.equal(heroScript.triggerAction('attack_light'), true);
    assert.equal(heroScript.props.state, 'riposte');
    for (let f = 0; f < 35; f += 1) world.stepUpdate(1 / 30);
    assert.ok(combatEvents.some((e) => e.type === 'boss_hit' && e.isRiposte === true));

    // 5. 50% HP 触发二阶段暗金爆气
    const toHalf = Math.max(10, bossScript.props.hp - Math.floor(bossScript.props.maxHp * 0.45));
    bossScript.receiveHeroHit({ damage: toHalf, poiseDamage: 10, heavy: true });
    assert.equal(bossScript.props.phase, 2);
    assert.equal(bossScript.props.state, 'phase2_burst');
    assert.ok(combatEvents.some((e) => e.type === 'boss_phase2'));
    for (let f = 0; f < 45; f += 1) world.stepUpdate(1 / 30);

    // 6. 击杀 Boss 触发 GREAT ENEMY FELLED 事件
    bossScript.receiveHeroHit({ damage: 9999, poiseDamage: 50, heavy: true });
    assert.equal(bossScript.props.hp, 0);
    assert.equal(bossScript.props.state, 'dead');
    assert.ok(combatEvents.some((e) => e.type === 'boss_felled'));

    // 7. 主角喝血瓶 & 阵亡 YOU DIED -> 赐福一键重生重置
    heroScript.receiveDamage(40, 0, -15);
    const hpAfterHit = heroScript.props.hp;
    assert.ok(hpAfterHit < 100);
    for (let f = 0; f < 25; f += 1) world.stepUpdate(1 / 60);
    assert.equal(heroScript.triggerAction('heal'), true);
    assert.ok(heroScript.props.hp > hpAfterHit && heroScript.props.flasks === 2);
    for (let f = 0; f < 45; f += 1) world.stepUpdate(1 / 60);

    heroScript.receiveDamage(999, 0, -15);
    assert.equal(heroScript.props.state, 'dead');
    assert.ok(combatEvents.some((e) => e.type === 'hero_died'));
    heroScript.respawnAtBonfire();
    assert.equal(heroScript.props.hp, 100);
    assert.equal(heroScript.props.flasks, 3);
    assert.equal(bossScript.props.hp, bossScript.props.maxHp);
    assert.equal(bossScript.props.aggro, false);
    assert.ok(Math.hypot(
      heroGo.transform.localPosition[0] - LIMGRAVE_SLICE_ANCHORS.bonfirePos[0],
      heroGo.transform.localPosition[2] - LIMGRAVE_SLICE_ANCHORS.bonfirePos[2]
    ) < 3.5);

    bridge.dispose();
    world.dispose();
    assert.equal(world.objectCount, 0);
    assert.equal(world.transformStore.count, 0);
    assert.equal(bridge.getStats().disposed, true);
  }
});

test('D132-04: 静态卫生红线（单文件 <=420L / 0 空 catch / 0 盘符 / 0 .innerHTML / .bat 严格 CRLF）', () => {
  const jsFiles = fs.readdirSync(SLICE_DIR).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 6);
  for (const name of jsFiles) {
    const full = path.join(SLICE_DIR, name);
    const src = fs.readFileSync(full, 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    assert.ok(lineCount <= 420, `${name} 超出 420 行上限 (${lineCount}L)`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${name} 存在空 catch`);
    assert.equal(/[A-Za-z]:\\|file:\/\/\/[A-Za-z]:/i.test(src), false, `${name} 存在盘符硬编码`);
    assert.equal(/\.innerHTML\b/.test(src), false, `${name} 严禁使用 .innerHTML`);
  }

  const demoHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'v1110-souls-dark-fantasy-slice-demo.html'), 'utf8');
  assert.ok(demoHtml.includes('__FT_SOULS_SLICE_API__'));
  assert.equal(/[A-Za-z]:\\|file:\/\/\/[A-Za-z]:/i.test(demoHtml), false);

  const hubHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'index.html'), 'utf8');
  assert.ok(hubHtml.includes('./v1110-souls-dark-fantasy-slice-demo.html'));

  const catalogSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'showcase-catalog.js'), 'utf8');
  assert.ok(catalogSrc.includes('./v1110-souls-dark-fantasy-slice-demo.html'));
  assert.ok(catalogSrc.split(/\r?\n/).length <= 340);

  const batRaw = fs.readFileSync(path.join(ENGINE_ROOT, 'startDarkFantasySlice.bat'), 'utf8');
  assert.equal(batRaw.replace(/\r\n/g, '').includes('\n'), false, 'startDarkFantasySlice.bat 严禁含裸 LF');
  assert.ok((batRaw.match(/\r\n/g) || []).length >= 15);
  assert.equal(/[A-Za-z]:\\/i.test(batRaw), false, 'startDarkFantasySlice.bat 严禁含盘符');
});
