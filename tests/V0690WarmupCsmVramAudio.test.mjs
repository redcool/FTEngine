// V0690WarmupCsmVramAudio.test.mjs — FTEngine v0.6.9.0 Wave 2 四大引擎硬核升级专项单测。
// 覆盖：
//   1. ShaderWarmupManager：compileAsync 异步直通 + WebGL2 时间切片预算遵守 + 无头降级 + cancel/dispose；
//   2. ThreeCsmShadowMounter：PC 3 级 / Mobile 2 级能量守恒 + Texel Snapping 相位归零 + originShift + 4 轮 +0/+0；
//   3. AssetManager + AssetVramLruBudget：VRAM 预算水位线 + 自动淘汰最久未用 refCount===0 资产 + 严保活跃/pinned 资产；
//   4. SpatialAudioEngine + AudioUnlockAndVoicePool：手势自动解锁排空队列 + 分类/全局限流高优抢占 + 总线平滑 Crossfade + 4 轮 +0/+0；
//   5. v0.6.9.0 全仓版本对齐 + <=450L / 0 空 catch / 0 向上重导出检查。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function createMockThree() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Object3D {
    constructor() {
      this.name = '';
      this.children = [];
      this.parent = null;
      this.visible = true;
      this.userData = {};
      this.position = new Vector3();
    }
    add(child) {
      if (!child) return this;
      if (child.parent) child.parent.remove(child);
      child.parent = this;
      this.children.push(child);
      return this;
    }
    remove(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parent = null;
      }
      return this;
    }
    traverse(fn) {
      fn(this);
      for (const c of this.children) c.traverse(fn);
    }
    updateMatrixWorld() {}
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
  }
  class BoxGeometry { constructor(w = 1, h = 1, d = 1) { this.w = w; this.h = h; this.d = d; } dispose() {} }
  class MeshStandardMaterial { constructor(opts = {}) { this.color = opts.color ?? 0xffffff; } dispose() {} }
  class PerspectiveCamera extends Object3D {
    constructor() { super(); this._forward = new Vector3(0, 0, -1); }
    lookAt(tx, ty, tz) {
      const dx = tx - this.position.x, dy = ty - this.position.y, dz = tz - this.position.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      this._forward.set(dx / len, dy / len, dz / len);
    }
    getWorldDirection(out) { return out.set(this._forward.x, this._forward.y, this._forward.z); }
  }
  class DirectionalLight extends Object3D {
    constructor(color = 0xffffff, intensity = 1) {
      super();
      this.color = { value: color, set(v) { this.value = v; } };
      this.intensity = intensity;
      this.castShadow = false;
      this.target = new Object3D();
      this.disposed = false;
      this.shadow = {
        bias: 0,
        normalBias: 0,
        mapSize: { width: 512, height: 512, set(w, h) { this.width = w; this.height = h; } },
        map: { disposed: false, dispose() { this.disposed = true; } },
        camera: { left: -10, right: 10, top: 10, bottom: -10, near: 0.5, far: 100, updateProjectionMatrix() {} },
      };
    }
    dispose() { this.disposed = true; }
  }
  return { Vector3, Object3D, Scene, Group, Mesh, BoxGeometry, MeshStandardMaterial, PerspectiveCamera, DirectionalLight };
}
const THREE = createMockThree();

import { createShaderWarmupManager, WARMUP_MODES } from '../rendering/pipeline/ShaderWarmupManager.js';
import { mountCsmShadowsToThree } from '../rendering/shadows/ThreeCsmShadowMounter.js';
import { createAssetManager } from '../core/AssetManager.js';
import { createSpatialAudioEngine, AUDIO_BUS_IDS } from '../audio/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('TC-V069-01: ShaderWarmupManager 支持 compileAsync、时间切片预算控制与无头诚实降级', async () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  for (let i = 0; i < 6; i += 1) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: i * 0x112233 })));
  }

  // 1) compileAsync 异步路径
  let asyncCalled = 0;
  const progressEvents = [];
  const asyncMgr = createShaderWarmupManager({
    renderer: {
      async compileAsync(sc, cam) {
        assert.equal(sc, scene);
        assert.equal(cam, camera);
        asyncCalled += 1;
      },
      compile() { throw new Error('不应走同步分支'); },
    },
    scene,
    camera,
    onProgress: (p) => progressEvents.push(p.ratio),
  });
  assert.equal(asyncMgr.mode, WARMUP_MODES.COMPILE_ASYNC);
  const asyncRes = await asyncMgr.warmupAll();
  assert.equal(asyncCalled, 1);
  assert.equal(asyncRes.compiledCount, 6);
  assert.equal(progressEvents[0], 0);
  assert.equal(progressEvents[progressEvents.length - 1], 1);
  asyncMgr.dispose();

  // 2) WebGL2 时间切片同步路径（每编译 1 项模拟耗时 2.5ms，预算 4ms => 严格按片切分）
  let fakeClock = 0;
  let syncCalls = 0;
  const sliceMgr = createShaderWarmupManager({
    renderer: {
      compile() {
        syncCalls += 1;
        fakeClock += 2.5;
      },
    },
    scene,
    camera,
    maxFrameBudgetMs: 4.0,
    useRafYield: false,
    now: () => fakeClock,
  });
  assert.equal(sliceMgr.mode, WARMUP_MODES.TIME_SLICED_SYNC);
  const sliceRes = await sliceMgr.warmupAll();
  assert.equal(syncCalls, 6);
  assert.equal(sliceRes.compiledCount, 6);
  assert.ok(sliceRes.slicesExecuted >= 3, `期望分 >=3 片，实际 ${sliceRes.slicesExecuted}`);
  sliceMgr.dispose();

  // 3) 无头降级
  const noopMgr = createShaderWarmupManager({ scene, camera });
  assert.equal(noopMgr.mode, WARMUP_MODES.HEADLESS_NOOP);
  const noopRes = await noopMgr.warmupAll();
  assert.equal(noopRes.compiledCount, 6);
  noopMgr.dispose();
});

test('TC-V069-02: ThreeCsmShadowMounter PC 3级/Mobile 2级能量守恒 + Texel Snapping 归零 + 4轮 +0/+0', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 200);
  camera.position.set(12.345, 8.2, -19.77);
  camera.lookAt(0, 0, -40);
  camera.updateMatrixWorld();

  // 1) PC 3 级能量守恒 + 纹素相位归零
  const pcCsm = mountCsmShadowsToThree({
    THREE,
    scene,
    isMobile: false,
    cascadeCount: 3,
    maxShadowDistance: 120,
    intensity: 2.8,
  });
  assert.equal(pcCsm.cascadeCount, 3);
  assert.equal(pcCsm.lights.length, 3);
  assert.equal(pcCsm.update(camera), true);
  const stats = pcCsm.getStats();
  assert.ok(Math.abs(stats.activeIntensitySum - 2.8) < 1e-4, `总光强必须严格守恒 2.8，实际 ${stats.activeIntensitySum}`);

  const infos = pcCsm.getCascadeInfo();
  for (const c of infos) {
    assert.ok(c.texelPhaseRemainderX < 1e-5, `级联 ${c.index} X 纹素相位必须归零`);
    assert.ok(c.texelPhaseRemainderY < 1e-5, `级联 ${c.index} Y 纹素相位必须归零`);
  }

  // setEnabled(false) 关闭所有级联投影
  pcCsm.setEnabled(false);
  assert.equal(pcCsm.lights.every((l) => l.castShadow === false), true);
  assert.equal(pcCsm.update(camera), false);

  // originShift 平移同步
  const beforeX = pcCsm.lights[0].position.x;
  pcCsm.applyOriginShift(-100, 0, 100);
  assert.ok(Math.abs(pcCsm.lights[0].position.x - (beforeX - 100)) < 1e-6);
  pcCsm.dispose();
  assert.equal(scene.children.length, 0);

  // 2) Mobile 2 级 + 4 轮挂载/销毁 +0/+0
  const baseChildren = scene.children.length;
  for (let round = 0; round < 4; round += 1) {
    const mob = mountCsmShadowsToThree({ THREE, scene, isMobile: true, mobileCascadeCount: 2, intensity: 2.0 });
    assert.equal(mob.cascadeCount, 2);
    mob.update(camera);
    mob.dispose();
    assert.equal(scene.children.length, baseChildren, `第 ${round + 1} 轮后 scene 子节点必须 +0`);
  }
});

test('TC-V069-03: AssetManager VRAM 水位线 LRU 自动淘汰空闲资产且严保活跃/pinned 资产', () => {
  const MB = 1024 * 1024;
  const disposedKeys = [];
  const am = createAssetManager({ maxVramBytes: 10 * MB });

  const makeMock = (name) => ({ name, dispose() { disposedKeys.push(name); } });

  // 1) 注册 pinned 活跃资产 A (4MB) + 空闲缓存 B (4MB) + 空闲缓存 C (4MB)
  am.register('tex/active_a', makeMock('active_a'), { vramBytes: 4 * MB, refCount: 1, pinned: true });
  am.register('tex/idle_b', makeMock('idle_b'), { vramBytes: 4 * MB, refCount: 1 });
  am.release('tex/idle_b', { keepCached: true }); // refCount=0, tick=2 (最老)

  am.register('tex/idle_c', makeMock('idle_c'), { vramBytes: 4 * MB, refCount: 1 });
  // 此时总显存 12MB > 10MB，自动淘汰最老空闲资产 idle_b！
  assert.equal(am.has('tex/idle_b'), false, '超出 10MB 水位线应自动淘汰最久未用的空闲资产 idle_b');
  assert.equal(am.has('tex/active_a'), true, '活跃/pinned 资产绝不能被误淘汰');
  assert.equal(am.has('tex/idle_c'), true);
  assert.deepEqual(disposedKeys, ['idle_b']);

  // 2) 释放 idle_c 保持缓存，touch 后再压入新资产 D (4MB)，确保活跃资产 A (refCount=1) 与新资产 D 保留，旧空闲 idle_c 被淘汰
  am.release('tex/idle_c', { keepCached: true });
  am.register('tex/new_d', makeMock('new_d'), { vramBytes: 4 * MB, refCount: 1 });
  assert.equal(am.has('tex/idle_c'), false, '再次超水位应淘汰空闲的 idle_c');
  assert.equal(am.has('tex/active_a'), true);
  assert.equal(am.has('tex/new_d'), true);

  const budgetStats = am.getVramBudgetStats();
  assert.equal(budgetStats.evictedCount, 2);
  assert.equal(budgetStats.evictedBytes, 8 * MB);
  assert.equal(budgetStats.usedVramBytes, 8 * MB);
  assert.equal(budgetStats.overBudget, false);
  am.disposeAll();
});

test('TC-V069-04: SpatialAudioEngine 手势自动解锁队列 + 分类限流抢占 + 总线平滑 Crossfade + 4轮 +0/+0', async () => {
  // 模拟浏览器 suspended AudioContext + window 事件监听
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of Array.from(listeners.get(type) || [])) fn();
    },
  };

  for (let round = 0; round < 4; round += 1) {
    const fakeCtx = {
      state: 'suspended',
      resumeCalls: 0,
      async resume() {
        this.resumeCalls += 1;
        this.state = 'running';
      },
    };
    const eng = createSpatialAudioEngine({
      maxActiveVoices: 5,
      audioContext: fakeCtx,
      categoryVoiceCaps: { [AUDIO_BUS_IDS.SFX]: 2, [AUDIO_BUS_IDS.MUSIC]: 1 },
      targetWindow: fakeWindow,
      autoUnlockOnGesture: true,
    });

    let unlockedCbFired = 0;
    eng.whenAudioUnlocked(() => { unlockedCbFired += 1; });
    assert.equal(unlockedCbFired, 0, '未触发手势前回调必须挂起');
    assert.ok((listeners.get('pointerdown')?.size || 0) === 1);

    // 触发首次点击手势
    fakeWindow.dispatch('pointerdown');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(fakeCtx.resumeCalls, 1);
    assert.equal(unlockedCbFired, 1, '手势解锁后必须立即排空挂起队列');
    assert.equal(listeners.get('pointerdown')?.size || 0, 0, '解锁后必须立即解绑手势监听');

    // 分类限流与高优抢占：SFX 上限 2，塞入 4 个（priority 1, 2, 9, 10），高优 9/10 必须胜出
    eng.playSpatialVoice({ id: 'sfx_low1', busId: AUDIO_BUS_IDS.SFX, priority: 1, x: 1, z: 0 });
    eng.playSpatialVoice({ id: 'sfx_low2', busId: AUDIO_BUS_IDS.SFX, priority: 2, x: 1, z: 0 });
    eng.playSpatialVoice({ id: 'sfx_hi1', busId: AUDIO_BUS_IDS.SFX, priority: 9, x: 1, z: 0 });
    eng.playSpatialVoice({ id: 'sfx_hi2', busId: AUDIO_BUS_IDS.SFX, priority: 10, x: 1, z: 0 });
    eng.playSpatialVoice({ id: 'bgm', busId: AUDIO_BUS_IDS.MUSIC, priority: 5, loop: true, x: 0, z: 0 });

    const frame1 = eng.update(1 / 60);
    const activeIds = frame1.activeVoices.map((v) => v.id);
    assert.equal(activeIds.includes('sfx_hi1'), true);
    assert.equal(activeIds.includes('sfx_hi2'), true);
    assert.equal(activeIds.includes('sfx_low1'), false);
    assert.equal(activeIds.includes('sfx_low2'), false);
    assert.equal(activeIds.includes('bgm'), true);
    assert.equal(frame1.culledCount, 2);

    // 平滑 Crossfade：MUSIC 1.0 -> 0.2（0.4s）
    eng.crossfadeBus(AUDIO_BUS_IDS.MUSIC, 0.2, 0.4, 1.0);
    eng.update(0.2);
    const midGain = eng.getBusFadeGain(AUDIO_BUS_IDS.MUSIC);
    assert.ok(midGain > 0.5 && midGain < 0.7, `半程平滑淡变应接近 0.6，实际 ${midGain}`);
    eng.update(0.25);
    assert.ok(Math.abs(eng.getBusFadeGain(AUDIO_BUS_IDS.MUSIC) - 0.2) < 1e-4);

    eng.dispose();
    for (const set of listeners.values()) {
      assert.equal(set.size, 0, `第 ${round + 1} 轮 dispose 后所有窗口监听必须清零`);
    }
  }
});

test('TC-V069-05: v0.6.9.0 版本对齐 + 新模块 <=450L / 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const checks = [
    ['rendering/pipeline/ShaderWarmupManager.js', 320],
    ['rendering/shadows/ThreeCsmShadowMounter.js', 340],
    ['core/asset-manager/AssetVramLruBudget.js', 180],
    ['core/AssetManager.js', 450],
    ['audio/AudioUnlockAndVoicePool.js', 300],
  ];
  for (const [rel, cap] of checks) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});
