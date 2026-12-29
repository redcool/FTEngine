// PhaseM5V12MobilityAndTheme.test.mjs — 决策 #77 Wave 2（FTEngine v0.5.7.0）专项回归单测（TC-INP-14 ~ TC-INP-16 + 废土科幻主题 + 窄屏防叠角）：
//   TC-INP-14: 药品 <0.35s 松手喝药 vs >=0.35s 长按切药（松手绝不误喝）+ AIM_ZOOM 消费 DPad Up/Down 不误切药 + input.AutoJump on|off
//   TC-INP-15: L3 EnvironmentMobilityAssist 全平台 autoJumpOnLedge 自动跳跃/下落重击 + 公平硬边界（不免摔伤/无翻滚无敌帧/0ms打断）+ 草丛自动潜行 + 1000帧 0 GC
//   TC-INP-16: 触屏摁住远怪直射(holdTargetFire 不打断不解锁) + 非战斗穿透/交战 <=4.5m 严禁穿透 + 双持右手硬直左手补刀 + 废土科幻极简 SVG 主题(0 emoji/0重排/4轮+0/+0) + 窄屏 <480px 竖排 + v0.5.7.0 红线审计

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PlayerInputComponent } from '../input/PlayerInputComponent.js';
import {
  TOUCH_OVERLAY_THEME_ID,
  TACTICAL_SVG_ICONS,
  createTouchSingleButtonOverlay,
} from '../ui/index.js';
import {
  RESOLVED_INTENT_KINDS,
  createTouchContextIntentResolver,
  createEnvironmentMobilityAssist,
} from '../world/index.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { mountFtDevToolsDefault } from '../editor/mountFtDevToolsDefault.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockDomEnv(viewportWidth = 390, viewportHeight = 844) {
  let activeListeners = 0;
  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      type: '',
      value: '',
      style: {},
      children: [],
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        const set = listeners.get(type);
        if (!set.has(fn)) {
          set.add(fn);
          activeListeners += 1;
        }
      },
      removeEventListener(type, fn) {
        const set = listeners.get(type);
        if (set && set.delete(fn)) activeListeners -= 1;
      },
      dispatch(type, ev = {}) {
        const set = listeners.get(type);
        if (!set) return;
        for (const fn of set) fn(ev);
      },
    };
    return el;
  }

  const body = makeEl('body');
  function findAttr(node, attrName, attrVal) {
    if (node.getAttribute?.(attrName) === attrVal) return node;
    for (let i = 0; i < (node.children?.length || 0); i += 1) {
      const hit = findAttr(node.children[i], attrName, attrVal);
      if (hit) return hit;
    }
    return null;
  }

  const winListeners = new Map();
  const winObj = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      const set = winListeners.get(type);
      if (!set.has(fn)) {
        set.add(fn);
        activeListeners += 1;
      }
    },
    removeEventListener(type, fn) {
      const set = winListeners.get(type);
      if (set && set.delete(fn)) activeListeners -= 1;
    },
    dispatch(type, ev = {}) {
      const set = winListeners.get(type);
      if (!set) return;
      for (const fn of set) fn(ev);
    },
  };
  const docObj = {
    body,
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => {
      const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
      if (m) return findAttr(body, m[1], m[2]);
      return null;
    },
  };
  return { body, docObj, winObj, getActiveListeners: () => activeListeners };
}

test('TC-INP-14: 药品 <0.35s 松手喝药 vs >=0.35s 切药(绝不误喝) + AIM_ZOOM 消费 DPad + input.AutoJump 指令', () => {
  const inp = new PlayerInputComponent({ viewportWidth: 1280, viewportHeight: 800 });

  // 1) 短按 KeyR (< 0.35s) 松手触发喝药，绝不切药
  inp.step(0.05, { pressedKeys: ['KeyR'] });
  assert.equal(inp.snapshot.useItemTriggered, false);
  assert.equal(inp.snapshot.itemCycleNextTriggered, false);
  inp.step(0.10, { pressedKeys: ['KeyR'] });
  inp.step(0.02, { pressedKeys: [] });
  assert.equal(inp.snapshot.useItemTriggered, true, '短按 <0.35s 松手必须触发喝药');
  assert.equal(inp.snapshot.itemCycleNextTriggered, false, '短按绝不能触发切药');

  // 2) 长按 KeyR (>= 0.35s) 触发切药，松手绝不补发喝药（按下首帧为 t=0 起手帧）
  inp.step(0.02, { pressedKeys: ['KeyR'] });
  inp.step(0.20, { pressedKeys: ['KeyR'] });
  assert.equal(inp.snapshot.itemCycleNextTriggered, false);
  inp.step(0.18, { pressedKeys: ['KeyR'] });
  assert.equal(inp.snapshot.itemCycleNextTriggered, true, '按住 >=0.35s 必须触发 ItemCycleNext 切药');
  assert.equal(inp.snapshot.useItemTriggered, false, '长按切药绝不能触发喝药');
  inp.step(0.02, { pressedKeys: [] });
  assert.equal(inp.snapshot.useItemTriggered, false, '长按切药后松手绝不能误补发喝药');

  // 3) 激活 AIM_ZOOM 上下文时，GamepadDPadUp/Down 仅驱动 AimZoom，不误切药
  inp.setContextActive('AIM_ZOOM', true);
  inp.step(1 / 60, { pressedKeys: ['GamepadDPadUp'] });
  assert.equal(inp.snapshot.actions.AimZoomIn, true);
  assert.equal(inp.snapshot.actions.ItemCyclePrev, false, 'AIM_ZOOM 激活时 GamepadDPadUp 不得误切药');
  inp.step(1 / 60, { pressedKeys: ['GamepadDPadDown'] });
  assert.equal(inp.snapshot.actions.AimZoomOut, true);
  assert.equal(inp.snapshot.actions.ItemCycleNext, false, 'AIM_ZOOM 激活时 GamepadDPadDown 不得误切药');
  inp.setContextActive('AIM_ZOOM', false);

  // 4) 控制台 input.AutoJump on|off 直连 PlayerInputComponent.setAssistOverride('autoJumpOnLedge')
  assert.equal(inp.assist.autoJumpOnLedge, false, 'PC 键鼠默认关闭 autoJumpOnLedge');
  const router = createFtConsoleCommandRouter({ inputController: inp });
  const rOn = router.exec('input.AutoJump on');
  assert.equal(rOn.ok, true);
  assert.equal(inp.assist.autoJumpOnLedge, true);
  const rOff = router.exec('input.AutoJump off');
  assert.equal(rOff.ok, true);
  assert.equal(inp.assist.autoJumpOnLedge, false);
});

test('TC-INP-15: L3 EnvironmentMobilityAssist 全平台自动跳跃/下落重击公平边界 + 草丛自动潜行 + 1000帧 0 GC', () => {
  const inp = new PlayerInputComponent({ viewportWidth: 1280, viewportHeight: 800 });
  const mob = createEnvironmentMobilityAssist();

  // 1) PC 默认关闭 autoJumpOnLedge 时不触发自动跳
  inp.step(1 / 60, { pressedKeys: ['KeyW'] });
  let out = mob.evaluate({ inputSnapshot: inp.snapshot, moveForwardMag: 0.9, atJumpableLedge: true }, 0.08);
  assert.equal(out.autoJumpTriggered, false);
  assert.equal(out.autoJumpReason, 'assist_disabled');

  // 2) PC 手动开启 autoJumpOnLedge -> 持续前推遇边缘自动跳，严格不免疫坠落伤害/无翻滚无敌帧
  inp.setAssistOverride('autoJumpOnLedge', true);
  inp.step(1 / 60, { pressedKeys: ['KeyW'] });
  out = mob.evaluate({ inputSnapshot: inp.snapshot, moveForwardMag: 0.9, atJumpableLedge: true }, 0.06);
  assert.equal(out.autoJumpTriggered, true);
  assert.equal(out.fallDamageImmune, false, '严禁免疫坠落伤害');
  assert.equal(out.grantsDodgeIFrames, false, '严禁赠送翻滚无敌帧');

  // 3) 滞空且正下方有敌 -> 自动派生下落重击
  out = mob.evaluate({ inputSnapshot: inp.snapshot, isAirborne: true, enemyInDownwardCone: true }, 1 / 60);
  assert.equal(out.autoPlungeHeavyAttack, true);

  // 4) 玩家翻滚或反向输入 0ms 立即打断自动跳/下落重击
  out = mob.evaluate({ inputSnapshot: inp.snapshot, moveForwardMag: 0.9, atJumpableLedge: true, isRolling: true }, 0.1);
  assert.equal(out.autoJumpTriggered, false);
  assert.equal(out.interruptedByPlayerInput, true);
  out = mob.evaluate({ inputSnapshot: inp.snapshot, moveForwardMag: -0.6, atJumpableLedge: true }, 0.1);
  assert.equal(out.autoJumpTriggered, false);
  assert.equal(out.interruptedByPlayerInput, true);

  // 5) 草丛自动潜行（0 额外按键），被发现或发起攻击立即退出
  inp.step(1 / 60, { pressedKeys: [] });
  out = mob.evaluate({ inputSnapshot: inp.snapshot, inGrassVolume: true, isDetectedByEnemy: false, isAttacking: false, isSprinting: false }, 1 / 60);
  assert.equal(out.stealthCrouching, true);
  assert.ok(out.noiseMultiplier < 0.5 && out.visibilityMultiplier < 0.5);

  out = mob.evaluate({ inputSnapshot: inp.snapshot, inGrassVolume: true, isDetectedByEnemy: true }, 1 / 60);
  assert.equal(out.stealthCrouching, false);
  assert.equal(out.stealthExitReason, 'detected_by_enemy');

  out = mob.evaluate({ inputSnapshot: inp.snapshot, inGrassVolume: true, isDetectedByEnemy: false, isAttacking: true }, 1 / 60);
  assert.equal(out.stealthCrouching, false);
  assert.equal(out.stealthExitReason, 'attacking');

  // 6) 1,000 帧零 GC 复用同一 out 引用
  const outRef = mob.out;
  for (let i = 0; i < 1000; i += 1) {
    const r = mob.evaluate({ inputSnapshot: inp.snapshot, inGrassVolume: true, moveForwardMag: 0.3 }, 1 / 60);
    assert.strictEqual(r, outRef);
  }
});

test('TC-INP-16: 摁住远怪直射 + 非战斗穿透/交战禁穿透 + 双持左手补刀 + 废土科幻 SVG 主题(0 emoji/0重排/4轮+0/+0) + 窄屏防叠角 + v0.5.7.0 红线', () => {
  const inp = new PlayerInputComponent({ viewportWidth: 390, viewportHeight: 844, touchSimulated: true });
  inp.step(1 / 60);
  const resolver = createTouchContextIntentResolver();

  // 1) 双持右手硬直期单击主钮自动派生左手补刀
  const rDual = resolver.resolve({
    inputSnapshot: inp.snapshot,
    mainButtonTriggered: true,
    actor: { x: 0, z: 0, facingYawRad: 0, stamina: 90, hasMeleeWeapon: true, dualWielding: true, rightHandInRecovery: true },
    lockedTarget: { id: 'mob_1', x: 0, z: 2.0, alive: true },
  }, 1 / 60);
  assert.equal(rDual.intent, RESOLVED_INTENT_KINDS.LEFT_HAND_FOLLOWUP);
  assert.equal(rDual.allowPassThroughInteract, false, '交战 <=4.5m 严禁穿透交互');

  // 2) 摁住远怪直射（不打断走位、绝不解锁当前目标）
  const rHoldFire = resolver.resolve({
    inputSnapshot: inp.snapshot,
    holdTargetFire: true,
    holdFireTarget: { id: 'sniper_drone', x: 0, z: 16, alive: true },
    actor: { x: 0, z: 0, facingYawRad: 0, stamina: 90, hasMeleeWeapon: true, hasRangedWeapon: true, mechCannonsReady: true },
    lockedTarget: { id: 'boss_main', x: 0, z: 8, alive: true },
  }, 1 / 60);
  assert.equal(rHoldFire.intent, RESOLVED_INTENT_KINDS.MECH_CANNON_FIRE);
  assert.equal(rHoldFire.holdTargetFireActive, true);
  assert.equal(rHoldFire.interruptsMovement, false);
  assert.equal(rHoldFire.unlocksTarget, false);

  // 3) 非战斗态允许单钮点击穿透交互，交战态严禁穿透
  const rPeace = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: { x: 0, z: 0, facingYawRad: 0, stamina: 100, hasMeleeWeapon: true },
    nearestInteractable: { id: 'supply_crate', x: 0, z: 1.8, label: '拾取' },
  }, 1 / 60);
  assert.equal(rPeace.allowPassThroughInteract, true);

  const env = createMockDomEnv(390, 844);
  const passThroughHits = [];
  const holdFireEvents = [];
  const ov = createTouchSingleButtonOverlay({
    inputComponent: inp,
    documentObj: env.docObj,
    windowObj: env.winObj,
    container: env.body,
    viewportWidth: 390,
    viewportHeight: 844,
    touchSimulated: true,
    showPotionSlot: true,
    onHoldTargetFire: (x, y, active) => holdFireEvents.push({ x, y, active }),
    onWorldPassThroughPick: (x, y) => passThroughHits.push({ x, y }),
  });
  ov.mount();
  assert.equal(ov.getState().themeId, TOUCH_OVERLAY_THEME_ID);

  // 验证纯内联 SVG、零系统 emoji
  const els = ov.getElements();
  const renderedHtml = `${els.hintLayerEl.innerHTML}|${els.hintLayerEl.children.map((c) => c.innerHTML || c.textContent).join('|')}|${els.dodgeStripEl.innerHTML}|${els.bezelEl.innerHTML}|${els.potionBtnEl.innerHTML}`;
  assert.ok(renderedHtml.includes('<svg'), '废土科幻极简主题必须使用内联 SVG 战术图标');
  assert.equal(/[⚔🎯🛡✋💥⇄]/.test(renderedHtml), false, '废土科幻极简 UI 严禁残留任何系统 emoji');
  for (const svgStr of Object.values(TACTICAL_SVG_ICONS)) {
    assert.ok(svgStr.includes('<svg'));
    assert.equal(/[⚔🎯🛡✋💥⇄]/.test(svgStr), false);
  }

  // 验证非战斗穿透放行 vs 交战锁死拦截
  const bpBefore = { ...ov.getBasePlateRect() };
  ov.setCombatPassThroughLocked(false);
  ov.gestureEngine.handlePointerDown(10, 'main_button', 195, 730, 10.0);
  ov.gestureEngine.handlePointerUp(10, 195, 730, 10.08);
  ov.update(1 / 60, 10.09);
  assert.equal(passThroughHits.length, 1, '非战斗态点击主钮必须触发穿透射线拾取回调');

  ov.setCombatPassThroughLocked(true);
  ov.gestureEngine.handlePointerDown(11, 'main_button', 195, 730, 11.0);
  ov.gestureEngine.handlePointerUp(11, 195, 730, 11.08);
  ov.update(1 / 60, 11.09);
  assert.equal(passThroughHits.length, 1, '交战态必须严格锁死穿透拾取');

  // 验证摁住远怪 >= 200ms 触发 onHoldTargetFire，松开归位，底板几何 0 变动
  ov.gestureEngine.handlePointerDown(12, 'camera_zone', 210, 260, 12.0);
  ov.update(0.24, 12.24);
  assert.ok(holdFireEvents.some((e) => e.active === true), '按住远怪 >=200ms 必须触发 onHoldTargetFire');
  ov.gestureEngine.handlePointerUp(12, 210, 260, 12.30);
  ov.update(1 / 60, 12.32);
  assert.equal(holdFireEvents[holdFireEvents.length - 1].active, false);
  assert.deepEqual(ov.getBasePlateRect(), bpBefore, '固定底板在状态变化期间必须 0 变动');

  // 4 轮 mount/dispose 严格 +0/+0
  ov.dispose();
  assert.equal(env.body.children.length, 0);
  assert.equal(env.getActiveListeners(), 0);
  for (let round = 0; round < 4; round += 1) {
    const o2 = createTouchSingleButtonOverlay({
      inputComponent: inp, documentObj: env.docObj, windowObj: env.winObj,
      container: env.body, viewportWidth: 390, viewportHeight: 844, touchSimulated: true, showPotionSlot: true,
    });
    o2.mount();
    o2.dispose();
    assert.equal(env.body.children.length, 0);
    assert.equal(env.getActiveListeners(), 0);
  }

  // 4) 窄屏 <480px mountFtDevToolsDefault 自动竖排防叠角验证
  const narrowEnv = createMockDomEnv(390, 844);
  const mockStatsEl = narrowEnv.docObj.createElement('aside');
  mockStatsEl.setAttribute('data-ft-statistics-overlay', '1');
  narrowEnv.body.appendChild(mockStatsEl);
  const dt = mountFtDevToolsDefault({
    documentObj: narrowEnv.docObj,
    windowObj: narrowEnv.winObj,
    container: narrowEnv.body,
    initialAutoCollapsed: true,
  });
  const statsNode = narrowEnv.docObj.querySelector('[data-ft-statistics-overlay="1"]');
  assert.equal(statsNode?.style?.top, '38px', '390px 窄屏 FT Statistics 必须下移至 38px 与 FTEditor 胶囊零叠角');
  dt.dispose();

  // 5) v0.5.7.0+ 全链路版本、规模红线、0 emoji 源码、0 空 catch 与 [v1.2 IMPLEMENTED] 审计
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:5\.[7-9]|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const docText = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/input/统一输入映射上下文与触发器系统设计案.md'), 'utf8');
  assert.ok(docText.includes('[v1.2 IMPLEMENTED]'));

  const limits = [
    ['ui/TouchOverlayTheme.js', 180],
    ['ui/TouchSingleButtonOverlay.js', 340],
    ['world/EnvironmentMobilityAssist.js', 240],
    ['world/TouchContextIntentResolver.js', 340],
    ['profiler/FtConsoleCommandRouter.js', 330],
  ];
  for (const [rel, maxLines] of limits) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= maxLines, `${rel} 行数 ${lc} 超出红线 ${maxLines}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
    if (rel.startsWith('ui/Touch')) {
      assert.equal(/[⚔🎯🛡✋💥⇄]/.test(txt), false, `${rel} 源码严禁系统 emoji`);
    }
  }
});
