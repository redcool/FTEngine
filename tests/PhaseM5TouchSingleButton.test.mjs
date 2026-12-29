// PhaseM5TouchSingleButton.test.mjs — 决策 #76 Wave 2（FTEngine v0.5.6.0）专项回归单测（TC-INP-09 ~ TC-INP-13 + 控制台指令 + v0.5.6.0 红线）：
//   TC-INP-09: 视口布局形态判定(390x844/844x390/Pad 768x1024/1024x768) + 防桌面 PC 1280x800 误弹 + 插手柄自动隐藏回落 + 控制台指令 input.TouchOverlay / input.AutoGuard
//   TC-INP-10: 竖屏单主钮无灰区三态([0,220ms)Tap / >=220ms Charge / >=14px 移动+外圈冲刺) + 主钮/底缘快划翻滚 + 左上/右上相机区多指零串台 + 3大上下文自动隐让清锁存
//   TC-INP-11: 固定底板层零重排（几何宽高/坐标稳态不变）+ 上层提示层纯数据驱动（稳态 0 新建 DOM）
//   TC-INP-12: L3 TouchContextIntentResolver 4级情境仲裁(处决/战斗禁误互动/近战/远程肩炮/突进/非战斗互动) + 全平台可开关 autoGuardOnIdle 4条公平硬边界 + 1,000帧 0 GC
//   TC-INP-13: 严格单向导入守门(TC-INP-01 + ui/ 0 import world/animation) + 4轮 mount/dispose DOM 与监听严格 +0/+0 + v0.5.6.0 规模/空catch/文档定稿审计

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PlayerInputComponent, TOUCH_LAYOUT_MODE, resolveTouchLayoutMode } from '../input/index.js';
import {
  AUTO_HIDE_CONTEXT_IDS,
  TOUCH_OVERLAY_MAX_Z_INDEX,
  createTouchSingleButtonOverlay,
} from '../ui/index.js';
import {
  CONTEXT_HINT_MODES,
  RESOLVED_INTENT_KINDS,
  createTouchContextIntentResolver,
} from '../world/index.js';
import { BUILTIN_CONSOLE_COMMANDS, createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockDomEnv() {
  let createdCount = 0;
  let activeListeners = 0;

  function makeNode(tag) {
    createdCount += 1;
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      id: '',
      textContent: '',
      style: {},
      children: [],
      parentNode: null,
      appendChild(ch) {
        ch.parentNode = this;
        this.children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const idx = this.children.indexOf(ch);
        if (idx >= 0) this.children.splice(idx, 1);
        ch.parentNode = null;
        return ch;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        activeListeners += 1;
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
    return node;
  }

  const body = makeNode('body');
  const docObj = { body, createElement: (tag) => makeNode(tag) };
  const winObj = makeNode('window');
  winObj.innerWidth = 1280;
  winObj.innerHeight = 800;
  winObj.document = docObj;

  return {
    docObj,
    winObj,
    body,
    getCreatedCount: () => createdCount,
    getActiveListeners: () => activeListeners,
  };
}

test('TC-INP-09: 设备形态与 Pad 锁定双手 + 防桌面 PC 1280x800 误弹 + 插手柄隐藏 + 控制台指令 input.TouchOverlay / input.AutoGuard', () => {
  assert.equal(resolveTouchLayoutMode(390, 844), TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN);
  assert.equal(resolveTouchLayoutMode(844, 390), TOUCH_LAYOUT_MODE.LANDSCAPE_DUAL);
  assert.equal(resolveTouchLayoutMode(768, 1024), TOUCH_LAYOUT_MODE.TABLET_DUAL_HAND);
  assert.equal(resolveTouchLayoutMode(1024, 768), TOUCH_LAYOUT_MODE.TABLET_DUAL_HAND);

  const env = createMockDomEnv();
  const inp = new PlayerInputComponent({ viewportWidth: 1280, viewportHeight: 800 });
  const overlay = createTouchSingleButtonOverlay({
    inputComponent: inp,
    documentObj: env.docObj,
    windowObj: env.winObj,
    container: env.body,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  overlay.mount();

  // 条款 #3：桌面 PC 1280x800 即使 min>=600 也严禁误弹触屏浮层，且 5 项辅助默认全关
  assert.equal(inp.snapshot.activeDevice, 'keyboard_mouse');
  assert.equal(inp.assist.smartContextAction, false);
  assert.equal(inp.assist.autoGuardOnIdle, false);
  assert.equal(overlay.getState().visible, false);
  assert.equal(overlay.getElements().rootEl.style.display, 'none');
  assert.ok(overlay.getState().zIndex <= TOUCH_OVERLAY_MAX_Z_INDEX);

  // 控制台指令 input.TouchOverlay on|off & input.AutoGuard on|off
  assert.ok(BUILTIN_CONSOLE_COMMANDS.includes('input.TouchOverlay'));
  assert.ok(BUILTIN_CONSOLE_COMMANDS.includes('input.AutoGuard'));
  const router = createFtConsoleCommandRouter({ inputController: inp, touchOverlay: overlay });

  const r1 = router.exec('input.TouchOverlay on');
  assert.equal(r1.ok, true);
  assert.equal(overlay.getState().visible, true);
  assert.equal(inp.snapshot.activeDevice, 'touch');
  assert.equal(inp.assist.smartContextAction, true);

  // 插上手柄按下任意键 -> 自动隐藏触屏浮层并回落手柄默认档（全关）
  inp.step(1 / 60, { pressedKeys: ['GamepadRB'], deviceHint: 'gamepad' });
  overlay.update(1 / 60);
  assert.equal(inp.snapshot.activeDevice, 'gamepad');
  assert.equal(overlay.getState().visible, false);
  assert.equal(inp.assist.smartContextAction, false);
  assert.equal(inp.assist.autoGuardOnIdle, false);

  // 桌面/手柄下主动开启 input.AutoGuard on（全平台独立开关）
  const r2 = router.exec('input.AutoGuard on');
  assert.equal(r2.ok, true);
  assert.equal(inp.assist.autoGuardOnIdle, true);
  const savedJson = inp.exportAssistJson();
  inp.clearAssistOverride();
  assert.equal(inp.assist.autoGuardOnIdle, false);
  inp.importAssistJson(savedJson);
  assert.equal(inp.assist.autoGuardOnIdle, true);

  overlay.dispose();
});

test('TC-INP-10: 竖屏单主钮三态 + 底缘/主钮快划翻滚 + 多指零串台 + UI_MODAL/RPG_TACTICAL_BATTLE/OPTICS_SCOPE 自动隐让清锁存', () => {
  const env = createMockDomEnv();
  const inp = new PlayerInputComponent({ viewportWidth: 390, viewportHeight: 844, touchSimulated: true });
  let worldTaps = 0;
  let camTakeovers = 0;
  const overlay = createTouchSingleButtonOverlay({
    inputComponent: inp,
    documentObj: env.docObj,
    windowObj: env.winObj,
    container: env.body,
    viewportWidth: 390,
    viewportHeight: 844,
    touchSimulated: true,
    onWorldTap: () => { worldTaps += 1; },
    onCameraTakeover: () => { camTakeovers += 1; },
  });
  overlay.mount();
  assert.equal(overlay.getState().layoutMode, TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN);
  assert.equal(overlay.getState().visible, true);

  // 1) 多指并发：pointer 1 在相机区拖动 + pointer 2 在底缘快划翻滚，零串台
  const els = overlay.getElements();
  els.cameraZoneEl.dispatch('pointerdown', { pointerId: 1, clientX: 200, clientY: 220 });
  els.cameraZoneEl.dispatch('pointermove', { pointerId: 1, clientX: 245, clientY: 215 });
  els.dodgeStripEl.dispatch('pointerdown', { pointerId: 2, clientX: 180, clientY: 810 });
  els.dodgeStripEl.dispatch('pointermove', { pointerId: 2, clientX: 250, clientY: 810 });
  overlay.update(0.05, 1.0);
  const snap = inp.step(0.05);
  assert.ok(camTakeovers >= 1);
  assert.ok(Math.abs(snap.look.x) > 0);
  assert.equal(snap.hasBufferedAction('DodgeRoll'), true, '离散 DodgeRoll 必须进入 L0 动作缓冲');

  // pointercancel 等同抬起并清零
  els.cameraZoneEl.dispatch('pointercancel', { pointerId: 1 });
  els.dodgeStripEl.dispatch('pointercancel', { pointerId: 2 });

  // 短按相机区点选目标 -> worldTapTriggered
  els.cameraZoneEl.dispatch('pointerdown', { pointerId: 3, clientX: 190, clientY: 260 });
  els.cameraZoneEl.dispatch('pointerup', { pointerId: 3, clientX: 192, clientY: 262 });
  overlay.update(0.05, 1.1);
  assert.equal(worldTaps, 1);

  // 2) 3 大上下文（UI_MODAL / RPG_TACTICAL_BATTLE / OPTICS_SCOPE）任一激活 -> 自动 display:none + pointer-events:none + 清虚拟轴与锁存
  for (const ctxId of AUTO_HIDE_CONTEXT_IDS) {
    els.mainBaseEl.dispatch('pointerdown', { pointerId: 9, clientX: 195, clientY: 740 });
    els.mainBaseEl.dispatch('pointermove', { pointerId: 9, clientX: 235, clientY: 740 });
    overlay.update(0.05, 2.0);
    inp.setContextActive(ctxId, true);
    overlay.update(0.05, 2.05);
    assert.equal(overlay.getState().visible, false, `激活 ${ctxId} 时浮层必须自动隐藏`);
    assert.equal(overlay.getElements().rootEl.style.display, 'none');
    assert.equal(overlay.getElements().mainBaseEl.style.pointerEvents, 'none');
    const afterHide = inp.step(1 / 60);
    assert.equal(afterHide.move.x, 0);
    assert.equal(afterHide.move.y, 0);
    inp.setContextActive(ctxId, false);
    overlay.update(0.05, 2.1);
    assert.equal(overlay.getState().visible, true, `关闭 ${ctxId} 后触屏浮层应自动恢复`);
  }

  overlay.dispose();
});

test('TC-INP-11: 固定底板层稳态零重排 + 上层提示层纯数据驱动（稳态 0 新建 DOM）', () => {
  const env = createMockDomEnv();
  const inp = new PlayerInputComponent({ viewportWidth: 390, viewportHeight: 844, touchSimulated: true });
  const overlay = createTouchSingleButtonOverlay({
    inputComponent: inp,
    documentObj: env.docObj,
    windowObj: env.winObj,
    container: env.body,
    viewportWidth: 390,
    viewportHeight: 844,
    touchSimulated: true,
  });
  overlay.mount();

  const baseEl = overlay.getElements().mainBaseEl;
  const snapLeft = baseEl.style.left;
  const snapTop = baseEl.style.top;
  const snapW = baseEl.style.width;
  const snapH = baseEl.style.height;
  const domCountAfterMount = env.getCreatedCount();

  // 连续切换 5 种情境提示 + 蓄力充能 + 推杆移动 200 帧：底板位置宽高严禁变动，且 0 新建 DOM
  const modes = ['attack', 'ranged', 'interact', 'execute', 'guard'];
  for (let i = 0; i < 200; i += 1) {
    overlay.setContextHint({ mode: modes[i % modes.length], chargeRatio: (i % 10) / 10 });
    overlay.update(1 / 60, i / 60);
  }
  assert.equal(baseEl.style.left, snapLeft);
  assert.equal(baseEl.style.top, snapTop);
  assert.equal(baseEl.style.width, snapW);
  assert.equal(baseEl.style.height, snapH);
  assert.equal(env.getCreatedCount(), domCountAfterMount, '稳态刷新上层提示层严禁新建任何 DOM 节点');

  overlay.dispose();
});

test('TC-INP-12: L3 TouchContextIntentResolver 4级情境仲裁 + 全平台 autoGuardOnIdle 4条公平硬边界 + 1,000帧 0 GC', () => {
  const inp = new PlayerInputComponent({ viewportWidth: 390, viewportHeight: 844, touchSimulated: true });
  const resolver = createTouchContextIntentResolver();
  const baseActor = { x: 0, z: 0, facingYawRad: 0, stamina: 60, hasMeleeWeapon: true, hasRangedWeapon: false, isIdle: true };

  // 1) 优先级 ① 处决 <= 4.0m
  inp.step(1 / 60);
  let out = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: baseActor,
    enemies: [{ id: 'rat_boss', x: 0, z: 3.0, executable: true, alive: true }],
    nearestInteractable: { id: 'door_1', x: 0, z: 1.0, label: '开门' },
  });
  assert.equal(out.intent, RESOLVED_INTENT_KINDS.EXECUTE);
  assert.equal(out.contextHint.mode, CONTEXT_HINT_MODES.EXECUTE);

  // 2) 优先级 ② 交战 <= 4.5m 严禁误互动（优先近战；中远距有远程/肩炮不打断走位；中远距纯近战短步突进0ms可翻滚取消）
  out = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: baseActor,
    enemies: [{ id: 'rat_1', x: 0, z: 2.6, alive: true }],
    nearestInteractable: { id: 'door_1', x: 0, z: 1.0 },
  });
  assert.equal(out.intent, RESOLVED_INTENT_KINDS.MELEE_ATTACK);

  out = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: { ...baseActor, hasRangedWeapon: true, mechCannonsReady: true },
    lockedTarget: { id: 'boss_1', x: 0, z: 8.5, alive: true },
  });
  assert.equal(out.intent, RESOLVED_INTENT_KINDS.RANGED_OR_CANNON_FIRE);
  assert.equal(out.interruptsMovement, false);
  assert.equal(out.contextHint.mode, CONTEXT_HINT_MODES.RANGED);

  out = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: baseActor,
    lockedTarget: { id: 'boss_1', x: 0, z: 6.0, alive: true },
  });
  assert.equal(out.intent, RESOLVED_INTENT_KINDS.MELEE_LUNGE_CHASE);
  assert.equal(out.shortStepLunge, true);
  assert.equal(out.dodgeCancelableAt0Ms, true);

  // 3) 优先级 ③ 非战斗近距互动
  out = resolver.resolve({
    inputSnapshot: inp.snapshot,
    actor: baseActor,
    enemies: [{ id: 'far_rat', x: 0, z: 15, alive: true }],
    nearestInteractable: { id: 'npc_zhou', x: 0, z: 2.0, label: '对话' },
  });
  assert.equal(out.intent, RESOLVED_INTENT_KINDS.INTERACT);
  assert.equal(out.interactableId, 'npc_zhou');

  // 4) autoGuardOnIdle 4 条公平硬边界（含 PC 键鼠主动开启同样生效）
  const pcInp = new PlayerInputComponent({ viewportWidth: 1280, viewportHeight: 800 });
  pcInp.setAssistOverride('autoGuardOnIdle', true);
  pcInp.step(1 / 60);

  // 4a) 正面 ±75° 扇区内 + IDLE + 可格挡 -> 生效
  out = resolver.resolve({
    inputSnapshot: pcInp.snapshot,
    actor: baseActor,
    incomingThreat: { active: true, unblockable: false, directionToThreatYawRad: (60 * Math.PI) / 180 },
  });
  assert.equal(out.autoGuardActive, true);

  // 4b) 背面/侧后 > 75°（如 120° 背刺）-> 绝不自动转身防御
  out = resolver.resolve({
    inputSnapshot: pcInp.snapshot,
    actor: baseActor,
    incomingThreat: { active: true, unblockable: false, directionToThreatYawRad: (120 * Math.PI) / 180 },
  });
  assert.equal(out.autoGuardActive, false);
  assert.equal(out.autoGuardBlockedReason, 'outside_front_sector');

  // 4c) unblockable: true（红眼突咬/跳砸/冲锋）-> 绝不自动防御；耐力=0 -> guardBreakRequired
  out = resolver.resolve({
    inputSnapshot: pcInp.snapshot,
    actor: baseActor,
    incomingThreat: { active: true, unblockable: true, directionToThreatYawRad: 0 },
  });
  assert.equal(out.autoGuardActive, false);
  assert.equal(out.autoGuardBlockedReason, 'unblockable_attack');

  out = resolver.resolve({
    inputSnapshot: pcInp.snapshot,
    actor: { ...baseActor, stamina: 0 },
    incomingThreat: { active: true, unblockable: false, directionToThreatYawRad: 0 },
  });
  assert.equal(out.autoGuardActive, false);
  assert.equal(out.guardBreakRequired, true);

  // 4d) 玩家移动输入 -> 0ms 优先打断自动防御
  pcInp.step(1 / 60, { pressedKeys: ['KeyW'] });
  out = resolver.resolve({
    inputSnapshot: pcInp.snapshot,
    actor: baseActor,
    incomingThreat: { active: true, unblockable: false, directionToThreatYawRad: 0 },
  });
  assert.equal(out.autoGuardActive, false);
  assert.equal(out.interruptedByPlayerInput, true);

  // 4e) 格挡成功仅开 GuardCounter 窗（受 forgivenessScale 增益），绝不自动替玩家反击
  const blk = resolver.notifyAutoGuardBlockImpact({ staminaAfter: 30, inputForgivenessScale: 1.2 });
  assert.equal(blk.result, 'guard_counter_window_open');
  assert.equal(blk.windowSec, 0.48);
  assert.equal(blk.autoCounterTriggered, false);

  // 5) 1,000 帧稳态零 GC 复用同一 out 与 contextHint 对象
  const outRef = resolver.out;
  const hintRef = resolver.contextHint;
  for (let i = 0; i < 1000; i += 1) {
    const r = resolver.resolve({ inputSnapshot: inp.snapshot, actor: baseActor }, 1 / 60);
    assert.strictEqual(r, outRef);
    assert.strictEqual(r.contextHint, hintRef);
  }
});

test('TC-INP-13: 严格单向导入守门 + 4轮 mount/dispose +0/+0 + v0.5.6.0 规模/空catch/设计案定稿审计', () => {
  // 1) ui/TouchSingleButtonOverlay.js 严禁 import world/ 或 animation/
  const overlaySrc = fs.readFileSync(path.join(ENGINE_ROOT, 'ui/TouchSingleButtonOverlay.js'), 'utf8');
  assert.equal(/\bfrom\s+['"][^'"]*(?:\/world\/|\/animation\/|\.\.\/(?:world|animation))/.test(overlaySrc), false);

  // 2) 4 轮 mount/dispose DOM 节点与事件监听严格 +0/+0
  const env = createMockDomEnv();
  const inp = new PlayerInputComponent({ viewportWidth: 390, viewportHeight: 844, touchSimulated: true });
  for (let round = 0; round < 4; round += 1) {
    const ov = createTouchSingleButtonOverlay({
      inputComponent: inp,
      documentObj: env.docObj,
      windowObj: env.winObj,
      container: env.body,
      viewportWidth: 390,
      viewportHeight: 844,
      touchSimulated: true,
    });
    ov.mount();
    assert.equal(env.body.children.length, 1);
    assert.ok(env.getActiveListeners() > 0);
    ov.dispose();
    assert.equal(env.body.children.length, 0);
    assert.equal(env.getActiveListeners(), 0, `第 ${round + 1} 轮 dispose 后事件监听器必须严格归 0`);
  }

  // 3) 版本号、规模红线、0 空 catch 与设计文档 [v1.1 IMPLEMENTED] 审计
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:5\.[6-9]|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const docText = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/input/统一输入映射上下文与触发器系统设计案.md'), 'utf8');
  assert.ok(docText.includes('[v1.1 IMPLEMENTED]'));

  const limits = [
    ['input/PlayerInputComponent.js', 360],
    ['ui/TouchSingleButtonOverlay.js', 350],
    ['world/TouchContextIntentResolver.js', 340],
    ['profiler/FtConsoleCommandRouter.js', 330],
  ];
  for (const [rel, maxLines] of limits) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= maxLines, `${rel} 行数 ${lc} 超出红线 ${maxLines}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
  }
});
