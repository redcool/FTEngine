// Decision178FullEngineCapstoneKernel.test.mjs — 决策 #178 Wave 1B 全栈单关示范内核 14 域实战合流验证（<= 240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  V1170_STATE_SCHEMA,
  createV1170FullEngineGameplayKernel,
} from '../examples/v1170-full-engine-showcase/V1170FullEngineGameplayKernel.js';
import { createFtPlayInEditorSandbox, FT_PIE_MODES } from '../editor/FtPlayInEditorSandbox.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D178-SYS-1: 180 帧商业单关全栈合流（过场+KCC上坡+BlendTree+材质声学+穿墙AI警戒+世界分区+暴击飘字池+火焰图）', async () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: true, cellSizeM: 16 });
  let sawIntroCamera = false;
  let sawSlopeClimb = false;
  let sawConcreteSurface = false;
  let sawCritFloatingText = false;
  let maxHeroY = 0;

  // 阶段 A（帧 1~30 · 0.5s）：开场 Sequencer 运镜 + 字幕播放（每帧让出微任务模拟真实 rAF 推进异步 World Partition）
  for (let f = 0; f < 30; f += 1) {
    const snap = kernel.step(1 / 60, {});
    assert.equal(snap.schemaVersion, V1170_STATE_SCHEMA);
    if (snap.sequencer.evaluated.camera?.cameraId === 'cam_crane') sawIntroCamera = true;
    await Promise.resolve();
  }
  assert.equal(sawIntroCamera, true, '开场前 30 帧必须由 Sequencer 导演机位接管');

  // 阶段 B（帧 31~105 · 1.25s）：跳过开场，沿 -Z 冲刺攀爬 18 度混凝土石坡并触发脚步声学与 AI 听觉警戒
  kernel.skipIntro();
  for (let f = 0; f < 75; f += 1) {
    const snap = kernel.step(1 / 60, { moveX: 0, moveZ: -1, sprint: true, attack: f % 20 === 5 });
    if (snap.hero.position[1] > maxHeroY) maxHeroY = snap.hero.position[1];
    if (snap.hero.position[1] > 0.25 && snap.hero.slopeDeg > 10) sawSlopeClimb = true;
    if (snap.hero.surfaceMaterial === 'concrete') sawConcreteSurface = true;
    if (snap.hud3d.floatingTexts.some((t) => t.isCrit)) sawCritFloatingText = true;
    if (f % 5 === 0) await Promise.resolve();
  }
  assert.equal(sawSlopeClimb, true, '主角沿 -Z 冲刺必须平滑爬上 18° 石坡');
  assert.equal(sawConcreteSurface, true, '爬坡区间必须自动识别 concrete 物理材质');
  assert.ok(maxHeroY > 0.5, `爬坡高度应显著抬升，实测 ${maxHeroY.toFixed(3)}m`);

  // 阶段 C（帧 106~180 · 1.25s）：继续巡航触发 World Partition 细胞装卸与战斗弹道命中/暴击飘字池复用
  for (let f = 0; f < 75; f += 1) {
    const snap = kernel.step(1 / 60, { moveX: f < 35 ? 0 : 0.6, moveZ: -1, sprint: f % 2 === 0, fireProjectile: f % 12 === 0 });
    if (snap.hud3d.floatingTexts.some((t) => t.isCrit)) sawCritFloatingText = true;
    if (f % 5 === 0) await Promise.resolve();
  }

  const finalSnap = kernel.getSnapshot();
  assert.equal(finalSnap.frameIndex, 180);
  assert.ok(finalSnap.hero.position.every(Number.isFinite), '180 帧后主角坐标严禁出现 NaN');
  assert.ok(finalSnap.animation.dominantClip1D === 'sprint' || finalSnap.animation.dominantClip1D === 'run');
  assert.equal(finalSnap.physics.collisionMatrixLayerCount, 32);
  assert.ok(finalSnap.audio.footstepsPlayed >= 1, 'AnimNotify 必须驱动至少 1 次材质脚步声学事件');
  assert.ok(finalSnap.audio.impactsPlayed >= 3, '战斗攻击/命中必须触发撞击声学事件');
  assert.ok(finalSnap.audio.aiAudioEvents >= 2, '撞击声学必须联动 AI 听觉事件');
  assert.ok(finalSnap.worldPartition.activeCount >= 4 && finalSnap.worldPartition.totalActivated >= 4, 'World Partition 须激活周边细胞');
  assert.equal(sawCritFloatingText, true, '32x32 弹道命中守卫必须通过零 GC 对象池生成 3D 暴击飘字');
  assert.ok(finalSnap.pools.projectiles.reuseHits >= 1, '弹道池必须产生真实零 GC 复用命中');
  assert.ok(finalSnap.ai.guards.some((g) => g.hp < g.maxHp), '至少 1 名守卫应受到战斗伤害');

  // 验证火焰图 Chrome Trace JSON 导出与 Top-5 热点
  assert.ok(finalSnap.flameGraph.bufferedSamples >= 180 * 5);
  assert.ok(finalSnap.flameGraph.topHotspots.length >= 4);
  const trace = JSON.parse(kernel.exportFlameGraphJson());
  assert.ok(Array.isArray(trace.traceEvents) && trace.traceEvents.length > 50);

  kernel.dispose();
});

test('D178-SYS-2: 混凝土隔墙穿墙听觉遮挡衰减实证 + Sequencer 随时反拖 Scrubbing 幂等', () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: true });
  // 站立在原点 (0,0,0) 触发一次高冲量攻击：guard_open (-1.5,-9.5) 无遮挡，guard_walled (10.5,0) 被 X∈[4.2,5.0] 混凝土墙遮挡
  kernel.step(1 / 60, { attack: true });
  const snap = kernel.getSnapshot();
  const openGuard = snap.ai.guards.find((g) => g.id === 'guard_open');
  const walledGuard = snap.ai.guards.find((g) => g.id === 'guard_walled');
  assert.ok(openGuard && walledGuard);
  assert.ok(openGuard.awareness > walledGuard.awareness, '无遮挡前哨守卫警戒增量必须严格高于混凝土墙后守卫');
  assert.ok(walledGuard.lastOcclusionFactor === 1 || walledGuard.awareness === 0, '墙后守卫须受到混凝土隔墙完整声学遮挡');

  // Sequencer 来回 Scrubbing 幂等校验
  const at15 = kernel.seekSequencer(1.5).state;
  kernel.seekSequencer(2.9);
  kernel.seekSequencer(0.2);
  const back15 = kernel.seekSequencer(1.5).state;
  assert.deepEqual(back15, at15, '单关内嵌 Sequencer 任意反拖 Scrubbing 必须严格幂等');
  kernel.dispose();
});

test('D178-SYS-3: 联调 FtPlayInEditorSandbox 4 轮 Play->任意破坏->Stop 100% 原子无损回滚 + +0/+0 释放', () => {
  const kernel = createV1170FullEngineGameplayKernel({ autoPlayIntro: false });
  kernel.step(1 / 60, {});
  const baseline = kernel.captureStateSnapshot();

  const pie = createFtPlayInEditorSandbox({
    captureExtraState: () => kernel.captureStateSnapshot(),
    restoreExtraState: (saved) => kernel.restoreStateSnapshot(saved),
  });

  for (let round = 0; round < 4; round += 1) {
    pie.play();
    assert.equal(pie.getMode(), FT_PIE_MODES.PLAYING);
    // 运行期破坏：高速移动 + 连续发射弹道 + 改变过场时间与守卫状态
    for (let f = 0; f < 30; f += 1) {
      kernel.step(1 / 60, { moveX: 0.4, moveZ: -1, sprint: true, fireProjectile: f % 10 === 0 });
    }
    const dirtySnap = kernel.getSnapshot();
    assert.ok(dirtySnap.frameIndex > baseline.frameIndex);
    assert.notDeepEqual(dirtySnap.hero.position, [baseline.hero.pos[0], baseline.hero.pos[1], baseline.hero.pos[2]]);

    // Stop 触发 100% 无损回滚
    pie.stop();
    assert.equal(pie.getMode(), FT_PIE_MODES.EDITING);
    const restored = kernel.captureStateSnapshot();
    assert.deepEqual(restored, baseline, `第 ${round + 1} 轮 PIE Stop 后单关内核状态必须与 Play 前逐字段 100% 一致`);
  }

  pie.dispose();
  kernel.dispose();

  // 4 轮完整创建/步进/销毁零泄漏校验
  for (let r = 0; r < 4; r += 1) {
    const k = createV1170FullEngineGameplayKernel({ autoPlayIntro: true });
    for (let f = 0; f < 10; f += 1) k.step(1 / 60, { moveZ: -1, attack: f === 5 });
    k.dispose();
    assert.equal(k.isDisposed(), true);
  }
});

test('D178-SYS-4: 代码卫生、单文件行数上限（<=300L）与 0 DOM / 0 Three 强依赖红线门禁', () => {
  const caps = [
    ['examples/v1170-full-engine-showcase/V1170CapstoneLevelData.js', 200],
    ['examples/v1170-full-engine-showcase/V1170SnapshotAndPieSerializer.js', 160],
    ['examples/v1170-full-engine-showcase/V1170FullEngineGameplayKernel.js', 300],
    ['tests/Decision178FullEngineCapstoneKernel.test.mjs', 240],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}`);
    assert.equal(/\.innerHTML\s*=/.test(src), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false);
    assert.equal(/[A-Za-z]:\\/.test(src), false);
    assert.equal(/\b(document|window)\./.test(src), false, `${rel} 严禁 DOM 强依赖`);
    assert.equal(/from\s+['"]three['"]/.test(src), false, `${rel} 严禁 Three 静态依赖`);
  }
});
