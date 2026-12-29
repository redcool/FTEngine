// Decision86FtTimeDualEditorSoftLockOn.test.mjs — 决策 #86 Wave 1A（FTEngine v0.6.2.0）五大核心模块硬单测：
//   D86-01: FtTime (TimeManager.js) 多源暂停原因栈 / <=0.05s dt 钳制 / unscaledDeltaTime 永不冻结 / stepOneFrame / ESC 与 pointerlockchange 触发 / 4 轮 +0
//   D86-02: BoxBlur + Vignette 暂停/未锁指针后效（GLSL 300 es + WGSL 双轨）与 FTEditor 暂停严格 0 模糊豁免 + ThreePostProcessComposer 零 RT 接入
//   D86-03: PC 默认 POINTER_LOCK 鼠标直控 + window capture 全局禁右键（放行 input/textarea）+ FTEditor 暂停态自定义右键菜单（<5px 弹菜单 vs >5px 环绕）
//   D86-04: 单画布 EditorSceneCamera 接管还原 + DualWindowEditorBridge 双窗同步与 Editor 独占写回 + Inspector 全 GameObject.components 折叠卡 + --release 0 B 剥离
//   D86-05: 相机最高铁律「宁不动旋转」+ 软视野安全走廊（±15° 内区 Δyaw=0.000° 零旋转，越界限速柔转 + 双人安全框 + 0 跳变脱锁）
//   D86-06: 设计案归仓 FTEngine/docs/architecture/ + docs 0 断链 + v0.6.2.0 对齐 + 规模上限与 R8 0 空 catch

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSceneGraphWorld, Component } from '@ft/common/scene-graph/index.js';
import { createTimeManager, PAUSE_REASONS } from '../core/index.js';
import {
  THREE_GLSL3_PAUSE_BOX_BLUR_VERT,
  THREE_GLSL3_PAUSE_BOX_BLUR_FRAG,
  WGSL_PAUSE_BOX_BLUR_SHADER,
  createPauseBoxBlurPass,
  createThreePostProcessComposer,
} from '../rendering/post-process/index.js';
import { createPhysicsWorld } from '../physics/index.js';
import {
  CAMERA_INPUT_MODES,
  LOCK_ON_DEFAULTS,
  evaluateSoftCorridorHold,
  stepEldenRingLockOnYaw,
  createSoulsCameraRig,
} from '../world/camera/index.js';
import {
  DUAL_EDITOR_ROLES,
  DUAL_EDITOR_MSG_TYPES,
  createEditorSceneCamera,
  createEditorContextMenu,
  createDualWindowEditorBridge,
  extractObjectInspectionSnapshot,
  applyObjectInspectorEdit,
  createObjectInspectorPanel,
  createUnityEditorWorkspace,
} from '../editor/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';
import { startStaticDevServer } from '../../FTCommonTools/static-dev-server/StaticDevServer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockEventTarget() {
  const map = new Map();
  const toCap = (opt) => (typeof opt === 'object' && opt !== null ? Boolean(opt.capture) : Boolean(opt));
  return {
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${toCap(capture)}`;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${toCap(capture)}`;
      map.get(key)?.delete(fn);
    },
    dispatch(type, ev = {}, capture = false) {
      const key = `${type}:${toCap(capture)}`;
      for (const fn of Array.from(map.get(key) || [])) fn(ev);
    },
    countListeners() {
      let n = 0;
      for (const set of map.values()) n += set.size;
      return n;
    },
  };
}

function createMockDomEnv() {
  const win = createMockEventTarget();
  win.innerWidth = 1280;
  win.innerHeight = 800;
  const docTarget = createMockEventTarget();
  const mkEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      parentNode: null,
      textContent: '',
      value: '',
      checked: false,
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { this.children = this.children.filter((c) => c !== child); child.parentNode = null; },
      addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, new Set()); this.listeners.get(t).add(fn); },
      removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); },
      contains(target) { return target === this || this.children.some((c) => c.contains?.(target)); },
      querySelectorAll(sel) {
        const res = [];
        const visit = (n) => {
          const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (m) {
            const val = n.attributes?.get(m[1]);
            if (val !== undefined && (m[2] === undefined || val === m[2])) res.push(n);
          }
          for (const ch of n.children || []) visit(ch);
        };
        visit(this);
        return res;
      },
    };
    return el;
  };
  const body = mkEl('body');
  const doc = {
    body,
    hidden: false,
    pointerLockElement: null,
    exitCalls: 0,
    exitPointerLock() { this.exitCalls += 1; this.pointerLockElement = null; },
    createElement: mkEl,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatch: docTarget.dispatch.bind(docTarget),
    countListeners: docTarget.countListeners.bind(docTarget),
    defaultView: win,
  };
  win.document = doc;
  return { win, doc, body };
}

test('D86-01: FtTime 多源暂停栈 / dt<=0.05s / unscaledDeltaTime 永不冻结 / stepOneFrame / ESC 与 pointerlockchange 触发 / 4 轮 +0', () => {
  const ft = createTimeManager({ maxDeltaSeconds: 0.05, fixedDeltaTime: 1 / 60 });
  // 大卡顿 0.5s 必须钳制到 <=0.05s
  const f1 = ft.beginFrame(0.5);
  assert.ok(f1.deltaTime <= 0.05 + 1e-9);
  assert.ok(f1.unscaledDeltaTime <= 0.05 + 1e-9);
  assert.equal(f1.paused, false);

  // 多源暂停原因栈：同时压入 esc_menu 与 editor_pause，弹出其中一个绝不误恢复
  ft.pushPause(PAUSE_REASONS.ESC_MENU);
  ft.pushPause(PAUSE_REASONS.EDITOR_PAUSE);
  assert.equal(ft.isPaused(), true);
  assert.equal(ft.timeScale, 0);
  const fPaused = ft.beginFrame(0.016);
  assert.equal(fPaused.deltaTime, 0);
  assert.ok(Math.abs(fPaused.unscaledDeltaTime - 0.016) < 1e-6, '暂停期 unscaledDeltaTime 严禁冻结');

  // 单帧精确步进：仅当帧放行 fixedDeltaTime，次帧立即回停
  ft.stepOneFrame();
  const fStep = ft.beginFrame(0.03);
  assert.equal(fStep.steppedThisFrame, true);
  assert.ok(Math.abs(fStep.deltaTime - (1 / 60)) < 1e-6);
  assert.equal(ft.beginFrame(0.016).deltaTime, 0);

  ft.popPause(PAUSE_REASONS.ESC_MENU);
  assert.equal(ft.isPaused(), true, 'editor_pause 仍在栈中，弹出 esc_menu 绝不解除暂停');
  ft.popPause(PAUSE_REASONS.EDITOR_PAUSE);
  assert.equal(ft.isPaused(), false);
  assert.equal(ft.timeScale, 1);

  // ESC 与 pointerlockchange 触发 + 4 轮挂载/卸载严格 0 监听泄漏
  const { win, doc } = createMockDomEnv();
  const mockCanvas = createMockEventTarget();
  for (let r = 0; r < 4; r += 1) {
    const detach = ft.attachPauseTriggers({ windowObj: win, documentObj: doc, canvas: mockCanvas });
    doc.pointerLockElement = mockCanvas;
    doc.dispatch('pointerlockchange');
    // 退出指针锁自动唤起 esc_menu 暂停
    doc.pointerLockElement = null;
    doc.dispatch('pointerlockchange');
    assert.equal(ft.hasPauseReason(PAUSE_REASONS.ESC_MENU), true);
    // 再按 ESC 恢复
    win.dispatch('keydown', { code: 'Escape', target: {} });
    assert.equal(ft.hasPauseReason(PAUSE_REASONS.ESC_MENU), false);
    detach();
  }
  assert.equal(win.countListeners(), 0, 'window 监听 4 轮后必须归零');
  assert.equal(doc.countListeners(), 0, 'document 监听 4 轮后必须归零');
  ft.dispose();
});

test('D86-02: BoxBlur + Vignette（GLSL3 + WGSL）暂停平滑淡入与 FTEditor 暂停严格 0 模糊豁免', () => {
  assert.ok(THREE_GLSL3_PAUSE_BOX_BLUR_VERT.includes('gl_Position'));
  assert.ok(THREE_GLSL3_PAUSE_BOX_BLUR_FRAG.includes('ftSampleCrossBoxBlur') && THREE_GLSL3_PAUSE_BOX_BLUR_FRAG.includes('ftCalcPauseVignette'));
  assert.ok(WGSL_PAUSE_BOX_BLUR_SHADER.includes('@vertex') && WGSL_PAUSE_BOX_BLUR_SHADER.includes('@fragment'));

  const ft = createTimeManager();
  const blurPass = createPauseBoxBlurPass({ maxBlurSize: 2.25, maxVignetteIntensity: 0.42 });

  // 1) 正常游玩锁指针态：0 模糊 0 暗角
  let s = blurPass.update({ unscaledDeltaSeconds: 0.016, timeManager: ft, isPointerLocked: true, instant: true });
  assert.equal(s.blurSize, 0);
  assert.equal(s.vignetteIntensity, 0);

  // 2) ESC 暂停态：用 unscaledDeltaTime 平滑淡入 BoxBlur + Vignette
  ft.pushPause(PAUSE_REASONS.ESC_MENU);
  for (let i = 0; i < 30; i += 1) {
    s = blurPass.update({ unscaledDeltaSeconds: 0.016, timeManager: ft, isPointerLocked: false });
  }
  assert.ok(s.blurSize > 1.8 && s.vignetteIntensity > 0.34, `ESC 暂停应淡入模糊与暗角，实测 blur=${s.blurSize.toFixed(2)} vig=${s.vignetteIntensity.toFixed(2)}`);
  assert.equal(s.editorExempt, false);

  // 3) FTEditor 暂停排障态：严格 0 模糊 0 暗角瞬时豁免！
  ft.pushPause(PAUSE_REASONS.EDITOR_PAUSE);
  s = blurPass.update({ unscaledDeltaSeconds: 0.016, timeManager: ft, isPointerLocked: false });
  assert.equal(s.blurSize, 0, 'FTEditor 暂停必须严格 0 模糊');
  assert.equal(s.vignetteIntensity, 0, 'FTEditor 暂停必须严格 0 暗角');
  assert.equal(s.editorExempt, true);

  // 4) ThreePostProcessComposer 零破坏挂接 setPauseEffect 豁免校验
  const composer = createThreePostProcessComposer({ pauseBoxBlurPass: blurPass, enabled: false });
  const manualRes = composer.setPauseEffect({ blurSize: 2.5, vignetteIntensity: 0.5, editorExempt: true });
  assert.equal(manualRes.blurSize, 0);
  assert.equal(manualRes.vignetteIntensity, 0);
  composer.dispose();
  ft.dispose();
});

test('D86-03: PC 默认 POINTER_LOCK + window capture 全局禁右键（放行 input）+ FTEditor 自定义右键菜单', () => {
  const { win, doc, body } = createMockDomEnv();
  const canvas = createMockEventTarget();
  canvas.ownerDocument = doc;
  let lockRequested = 0;
  canvas.requestPointerLock = () => { lockRequested += 1; };

  const rig = createSoulsCameraRig();
  assert.equal(rig.components.inputFeel.mode, CAMERA_INPUT_MODES.POINTER_LOCK, 'PC 默认模式必须为 POINTER_LOCK 鼠标直控');

  const detach = rig.attachDomInput(canvas, { blockGlobalContextMenu: true });
  // 全局 capture 阶段屏蔽非输入元素的浏览器右键
  let preventedCanvas = false;
  win.dispatch('contextmenu', { target: { tagName: 'DIV' }, preventDefault() { preventedCanvas = true; } }, true);
  assert.equal(preventedCanvas, true, 'window capture 阶段必须屏蔽非输入区右键菜单');

  // <input> / <textarea> 必须放行原生右键
  let preventedInput = false;
  win.dispatch('contextmenu', { target: { tagName: 'INPUT' }, preventDefault() { preventedInput = true; } }, true);
  assert.equal(preventedInput, false, 'input 输入框必须放行原生右键菜单');

  // 左键点击画布请求 PointerLock
  canvas.dispatch('pointerdown', { button: 0 });
  assert.equal(lockRequested, 1);
  detach();
  assert.equal(win.countListeners(), 0);
  assert.equal(canvas.countListeners(), 0);
  rig.dispose();

  // FTEditor 自定义右键菜单 5 项动作 + 4 轮挂载/销毁 +0/+0
  const triggered = [];
  for (let r = 0; r < 4; r += 1) {
    const menu = createEditorContextMenu({
      documentObj: doc,
      windowObj: win,
      onAction: (id, target, payload) => triggered.push({ id, name: target?.name, hasPayload: Boolean(payload) }),
    });
    menu.mount(body);
    assert.equal(menu.getItems().length, 5);
    menu.openAt(420, 260, { name: 'HeroVanguard', position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
    assert.equal(menu.open, true);
    const res = menu.executeAction('copy_transform');
    assert.equal(res.ok, true);
    assert.ok(menu.lastCopiedTransformJson.includes('"HeroVanguard"'));
    assert.equal(menu.open, false);
    menu.dispose();
  }
  assert.equal(body.children.length, 0, '4 轮后右键菜单 DOM 必须归零');
  assert.equal(win.countListeners(), 0, '4 轮后右键菜单监听必须归零');
  assert.equal(triggered.length, 4);
});

test('D86-04: EditorSceneCamera 接管还原 + DualWindowEditorBridge 双窗同步/独占写回 + 全 GameObject.components 检视 + --release 0 B 剥离', async () => {
  const { win, doc, body } = createMockDomEnv();
  const canvas = createMockEventTarget();
  const cam = {
    position: { x: 0, y: 2, z: 6, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    quaternion: { x: 0, y: 0, z: 0, w: 1, set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } },
    fov: 54,
    lookAt() {},
    updateProjectionMatrix() {},
  };

  // 1) EditorSceneCamera：暂停接管 + unscaledDt WASD 飞行 + RMB 拖拽 >5px 环绕 vs <5px 短按菜单 + Play 精确还原
  let shortClicks = 0;
  const edCam = createEditorSceneCamera({
    threeCamera: cam, canvas, windowObj: win,
    onRightClickShort: () => { shortClicks += 1; },
  });
  edCam.enter(cam);
  const zBeforeFly = cam.position.z;
  win.dispatch('keydown', { code: 'KeyW', target: {} });
  edCam.update(0.05); // 即使 FtTime.timeScale=0，unscaledDt 照样流畅飞移
  win.dispatch('keyup', { code: 'KeyW', target: {} });
  assert.notEqual(cam.position.z, zBeforeFly, '暂停态 EditorSceneCamera 必须响应 unscaledDt WASD 飞行');

  // 短按右键 (<5px) 触发右键菜单而非环绕
  canvas.dispatch('pointerdown', { button: 2, clientX: 300, clientY: 200 });
  win.dispatch('pointerup', { button: 2, clientX: 302, clientY: 201 });
  assert.equal(shortClicks, 1);

  // 拖拽右键 (>5px) 环绕而不弹菜单
  const yawBeforeOrbit = edCam.yawRad;
  canvas.dispatch('pointerdown', { button: 2, clientX: 300, clientY: 200 });
  win.dispatch('pointermove', { clientX: 360, clientY: 220 });
  win.dispatch('pointerup', { button: 2, clientX: 360, clientY: 220 });
  assert.notEqual(edCam.yawRad, yawBeforeOrbit);
  assert.equal(shortClicks, 1);

  // 点击 Play 精确还原游戏相机位置
  edCam.exit();
  assert.deepEqual([cam.position.x, cam.position.y, cam.position.z], [0, 2, 6]);
  edCam.dispose();
  assert.equal(win.countListeners(), 0);
  assert.equal(canvas.countListeners(), 0);

  // 2) DualWindowEditorBridge：Game ↔ Editor 双向同步 + Game 窗禁写回 + Editor 窗独占写回
  const peers = [];
  class MockBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; peers.push(this); }
    postMessage(data) {
      for (const p of peers) {
        if (p !== this && p.name === this.name && typeof p.onmessage === 'function') p.onmessage({ data });
      }
    }
    close() { const idx = peers.indexOf(this); if (idx >= 0) peers.splice(idx, 1); }
  }
  const gameInbox = [];
  const editorInbox = [];
  let savedPayload = null;
  const gameBridge = createDualWindowEditorBridge({
    role: DUAL_EDITOR_ROLES.GAME, channelName: 'ft-test-ch', BroadcastChannelCtor: MockBroadcastChannel,
    onMessage: (m) => gameInbox.push(m),
  });
  const editorBridge = createDualWindowEditorBridge({
    role: DUAL_EDITOR_ROLES.EDITOR, channelName: 'ft-test-ch', BroadcastChannelCtor: MockBroadcastChannel,
    saveHandler: async (p) => { savedPayload = p; return { saved: true }; },
    onMessage: (m) => editorInbox.push(m),
  });
  assert.equal(gameBridge.canWriteJson, false);
  assert.equal(editorBridge.canWriteJson, true);

  editorBridge.sendPropertyEdit('hero_uuid', 'pos.x', 4.5);
  assert.equal(gameInbox.length, 1);
  assert.equal(gameInbox[0].type, DUAL_EDITOR_MSG_TYPES.PROPERTY_EDIT);
  assert.equal(gameInbox[0].payload.value, 4.5);

  const blockedSave = await gameBridge.saveSceneJson({ level: 'wasteland_01' });
  assert.equal(blockedSave.ok, false);
  assert.equal(blockedSave.reason, 'writeback_forbidden_on_game_window');

  const okSave = await editorBridge.saveSceneJson({ level: 'wasteland_01' }, { filePath: 'levels/wasteland_01.json' });
  assert.equal(okSave.ok, true);
  assert.equal(savedPayload.filePath, 'levels/wasteland_01.json');
  assert.equal(gameInbox.some((m) => m.type === DUAL_EDITOR_MSG_TYPES.JSON_SAVED), true);
  gameBridge.dispose();
  editorBridge.dispose();
  assert.equal(peers.length, 0);

  // 3) ObjectInspectionModel + ObjectInspectorPanel 完整遍历并实时编辑 GameObject.components
  const sgWorld = createSceneGraphWorld({ worldName: 'InspectorCompTest' });
  const go = sgWorld.createGameObject({ name: 'HeroUnit' });
  class DemoCombatComp extends Component {
    constructor() {
      super({ componentType: 'DemoCombatComp', enabled: true });
      this.attackPower = 120;
      this.critEnabled = false;
      this.offset = { x: 0, y: 1.5, z: 0 };
    }
  }
  const compInst = go.addComponent(new DemoCombatComp());
  const meshObj = { uuid: 'u_hero', name: 'HeroUnit', isMesh: true, visible: true, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, userData: { gameObject: go } };

  const snap = extractObjectInspectionSnapshot(meshObj);
  assert.equal(snap.components.length, 1);
  assert.equal(snap.components[0].componentType, 'DemoCombatComp');
  assert.equal(applyObjectInspectorEdit(meshObj, 'comp.0.attackPower', 250), true);
  assert.equal(applyObjectInspectorEdit(meshObj, 'comp.0.critEnabled', true), true);
  assert.equal(applyObjectInspectorEdit(meshObj, 'comp.0.offset.y', 2.2), true);
  assert.equal(applyObjectInspectorEdit(meshObj, 'comp.0.enabled', false), true);
  assert.equal(compInst.attackPower, 250);
  assert.equal(compInst.critEnabled, true);
  assert.equal(compInst.offset.y, 2.2);
  assert.equal(compInst.enabled, false);

  const panel = createObjectInspectorPanel({ documentObj: doc });
  panel.mount(body);
  panel.setSelectedObject(meshObj);
  assert.equal(body.querySelectorAll('[data-ft-inspector-component="DemoCombatComp"]').length, 1);
  panel.dispose();
  assert.equal(body.children.length, 0);

  // 4) 跨仓验证新增 4 份 editor/ 文件 --release 严格 0 B 物理剥离
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0620-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), 'export const ok = true;\n');
    for (const edFile of [
      'EditorSceneCamera.js',
      'EditorContextMenu.js',
      'DualWindowEditorBridge.js',
      'ComponentInspectionHelper.js',
    ]) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', edFile), path.join(srcRoot, 'FTEngine', 'editor', edFile));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0620-strip-check', productName: 'FTEngine v0.6.2.0', appIdentifier: 'com.feitu.v0620',
        version: '0.6.2.0', semverVersion: '0.6.2', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.errors)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, 'FTEngine/editor/ 必须在 --release 包中 0 B 物理剥离');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 5) createUnityEditorWorkspace 联动 FtTime 4 轮挂载/销毁 +0/+0
  const ft = createTimeManager();
  for (let r = 0; r < 4; r += 1) {
    const ws = createUnityEditorWorkspace({
      threeScene: { children: [meshObj] }, threeCamera: cam, canvas, documentObj: doc, windowObj: win,
      timeManager: ft, initialPaused: true,
    });
    assert.equal(ft.hasPauseReason(PAUSE_REASONS.EDITOR_PAUSE), true);
    assert.equal(ws.editorSceneCamera.active, true);
    ws.play();
    assert.equal(ft.hasPauseReason(PAUSE_REASONS.EDITOR_PAUSE), false);
    assert.equal(ws.editorSceneCamera.active, false);
    ws.dispose();
  }
  assert.equal(body.children.length, 0);
  assert.equal(win.countListeners(), 0);
  ft.dispose();
});

test('D86-05: 相机最高铁律「宁不动旋转」— 锁怪软视野安全走廊 ±15° 内区 Δyaw=0.000° 零旋转，越界限速柔转 + 双人安全框', () => {
  // 1) 纯数学校验：±15° 内区绝对零旋转，越界仅追余量且受 3.2 rad/s 与近身 0.25x 限速
  const deg = Math.PI / 180;
  const innerCheck = evaluateSoftCorridorHold(0, 12 * deg);
  assert.equal(innerCheck.inCorridor, true);
  assert.equal(innerCheck.excessYawRad, 0);
  const heldYaw = stepEldenRingLockOnYaw({ currentYawRad: 0.4, targetYawRad: 0.4 + 13 * deg, horizDist: 5.0, deltaSeconds: 1 / 60 });
  assert.ok(Math.abs(heldYaw - 0.4) < 1e-12, `±15° 内区必须严格 Δyaw === 0，实测 ${heldYaw - 0.4}`);

  // 越界到 28° 时，开始温和纠偏但绝不瞬转
  const outerYaw = stepEldenRingLockOnYaw({ currentYawRad: 0, targetYawRad: 28 * deg, horizDist: 5.0, deltaSeconds: 1 / 60 });
  assert.ok(outerYaw > 0 && outerYaw <= LOCK_ON_DEFAULTS.maxYawRateRadPerSec / 60 + 1e-6);

  // 2) 全链路 SoulsCameraRig 锁怪内区横移 90 帧：Δyaw === 0.000°、Δpitch === 0.000°、双人稳留安全框
  const world = createPhysicsWorld();
  const rig = createSoulsCameraRig({ physicsWorld: world, aspect: 16 / 10, cameraOptions: { initialYawRadians: Math.PI } });
  const boss = { id: 'boss_corridor', position: { x: 0, y: 0, z: -6.2 }, boundsHeightMeters: 4.0, isBoss: true, alive: true };
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, groundHeight: 0, instant: true });
  rig.acquireLockOn([boss]);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss], groundHeight: 0, instant: true });

  const baseYaw = rig.components.targetPipeline._outState.resolvedYawRad;
  const basePitch = rig.components.targetPipeline._outState.resolvedPitchRad;
  for (let i = 0; i < 90; i += 1) {
    const x = Math.sin((i / 60) * 2.0) * 1.15; // |atan2(1.15, 6.2)| ≈ 10.5° <= 15°
    rig.update({ deltaSeconds: 1 / 60, targetPosition: { x, y: 0, z: 0 }, lockOnCandidates: [boss], groundHeight: 0 });
    const out = rig.components.targetPipeline._outState;
    assert.equal(out.softCorridorHoldActive, true, `第 ${i} 帧应维持内区零旋转`);
    assert.ok(Math.abs(out.resolvedYawRad - baseYaw) < 1e-9, `第 ${i} 帧内区严禁水平旋转`);
    assert.ok(Math.abs(out.resolvedPitchRad - basePitch) < 1e-9, `第 ${i} 帧内区严禁俯仰旋转`);
    assert.equal(rig.getCameraTelemetry().lockOnBothInSafeBox, true);
  }

  // 当敌人大幅横移到走廊外（x=5.0m, 约 39° >> 15°）时，相机温和追踪并继续保双人同屏
  boss.position.x = 5.0;
  for (let i = 0; i < 45; i += 1) {
    rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss], groundHeight: 0 });
  }
  assert.ok(Math.abs(rig.components.targetPipeline._outState.resolvedYawRad - baseYaw) > 0.15, '目标越出 ±15° 后应开始温和追踪');
  assert.equal(rig.getCameraTelemetry().lockOnBothInSafeBox, true);

  rig.dispose();
  world.dispose();
});

test('D86-06: 设计案归仓单一真源 + docs 0 断链 + v0.6.x 对齐 + 文件规模与 R8 0 空 catch 守门', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const archDoc = path.join(ENGINE_ROOT, 'docs', 'architecture', 'FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md');
  assert.equal(fs.existsSync(archDoc), true);
  const erDoc = path.join(ENGINE_ROOT, 'docs', 'camera', '艾尔登法环锁怪相机深度研究与改造设计案.md');
  const erText = fs.readFileSync(erDoc, 'utf8');
  assert.ok(erText.includes('v1.1') && erText.includes('软视野安全走廊'));
  assert.ok(erText.split(/\r?\n/).length <= 180);

  const readmeText = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'README.md'), 'utf8');
  assert.ok(readmeText.includes('FTEngine_v0.6.2_时间系统_双屏编辑器_不旋转相机与HybridSoA演进方案.md'));
  const linkRe = /\]\(\.\/([^)]+)\)/g;
  let m;
  let checkedLinks = 0;
  while ((m = linkRe.exec(readmeText)) !== null) {
    const target = path.join(ENGINE_ROOT, 'docs', m[1]);
    assert.equal(fs.existsSync(target), true, `FTEngine/docs/README.md 断链: ${m[1]}`);
    checkedLinks += 1;
  }
  assert.ok(checkedLinks >= 26, `应至少校验 26 份归仓文档，实测 ${checkedLinks}`);

  const caps = [
    ['core/TimeManager.js', 450],
    ['rendering/post-process/PauseBoxBlurPass.js', 280],
    ['rendering/post-process/PostProcessShaderSources.js', 450],
    ['rendering/post-process/ThreePostProcessComposer.js', 450],
    ['world/camera/CameraInputFeelComponent.js', 320],
    ['world/camera/CameraLockOnMath.js', 280],
    ['world/camera/CameraTargetPipelineComponent.js', 350],
    ['editor/EditorSceneCamera.js', 300],
    ['editor/EditorContextMenu.js', 220],
    ['editor/DualWindowEditorBridge.js', 260],
    ['editor/ComponentInspectionHelper.js', 180],
    ['editor/ObjectInspectionModel.js', 220],
    ['editor/ObjectInspectorPanel.js', 400],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/mountFtDevToolsDefault.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});

test('D86-07: 真跨仓 StaticDevServer E2E — DualWindowEditorBridge 具名 SSE 实时广播 + Editor saveSceneJson 200 OK 原子落盘 + Game 窗硬拒', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d86-e2e-'));
  let server = null;
  let gameBridge = null;
  let editorBridge = null;

  // 严格遵循 WHATWG EventSource 语义的 Node HTTP SSE 客户端（具名 event 仅派发给 addEventListener，绝不漏给 onmessage！）
  const activeEventSources = [];
  class NodeWhatwgEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this._listeners = new Map();
      this._buf = '';
      this._closed = false;
      this._connectedResolve = null;
      this._connectedReject = null;
      this.readyPromise = new Promise((res, rej) => { this._connectedResolve = res; this._connectedReject = rej; });
      this._req = http.get(url, (res) => {
        if (res.statusCode !== 200) {
          if (this._connectedReject) { this._connectedReject(new Error(`SSE HTTP ${res.statusCode} for ${url}`)); this._connectedReject = null; }
          res.resume();
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (this._closed) return;
          this._buf += chunk;
          let idx;
          while ((idx = this._buf.indexOf('\n\n')) >= 0) {
            const rawBlock = this._buf.slice(0, idx);
            this._buf = this._buf.slice(idx + 2);
            let eventType = 'message';
            const dataLines = [];
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event:')) eventType = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (eventType === 'connected' && this._connectedResolve) {
              this._connectedResolve();
              this._connectedResolve = null;
            }
            if (dataLines.length === 0) continue;
            const ev = { type: eventType, data: dataLines.join('\n') };
            if (eventType === 'message') {
              if (typeof this.onmessage === 'function') this.onmessage(ev);
            } else {
              for (const fn of Array.from(this._listeners.get(eventType) || [])) fn(ev);
            }
          }
        });
      });
      this._req.on('error', () => { /* closed during teardown */ });
      activeEventSources.push(this);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
    getListenerCount() {
      let n = 0;
      for (const s of this._listeners.values()) n += s.size;
      return n;
    }
    close() {
      this._closed = true;
      this._req?.destroy();
    }
  }

  try {
    server = await startStaticDevServer({
      rootDirectory: tmpDir,
      host: '127.0.0.1',
      port: 48210 + Math.floor(Math.random() * 500),
      enableEditorSave: true,
      onReady: () => {},
    });
    const baseUrl = server.url.replace(/\/+$/, '');
    const syncUrl = `${baseUrl}/api/editor/sync`;
    const saveUrl = `${baseUrl}/api/editor/save-json`;

    const gameReceived = [];
    const editorReceived = [];
    gameBridge = createDualWindowEditorBridge({
      role: DUAL_EDITOR_ROLES.GAME,
      syncEndpoint: syncUrl,
      saveEndpoint: saveUrl,
      BroadcastChannelCtor: null,
      EventSourceCtor: NodeWhatwgEventSource,
      onMessage: (msg) => gameReceived.push(msg),
    });
    editorBridge = createDualWindowEditorBridge({
      role: DUAL_EDITOR_ROLES.EDITOR,
      syncEndpoint: syncUrl,
      saveEndpoint: saveUrl,
      BroadcastChannelCtor: null,
      EventSourceCtor: NodeWhatwgEventSource,
      onMessage: (msg) => editorReceived.push(msg),
    });

    assert.equal(activeEventSources.length, 2);
    assert.ok(activeEventSources[0].url.includes('clientId=') && activeEventSources[0].url.includes('role=game'));
    assert.ok(activeEventSources[1].url.includes('clientId=') && activeEventSources[1].url.includes('role=editor'));
    await Promise.all(activeEventSources.map((es) => es.readyPromise));

    // 1) Editor 发送 property_edit -> 经真实 EditorSyncRouter 下发具名 event: property_edit -> Game 端收到且 Editor 端不自回声
    editorBridge.sendPropertyEdit('hero_01', 'pos.x', 7.25);
    await new Promise((r) => setTimeout(r, 120));
    const propMsg = gameReceived.find((m) => m.type === DUAL_EDITOR_MSG_TYPES.PROPERTY_EDIT);
    assert.ok(propMsg, 'Game 窗必须通过具名 SSE 监听收到 property_edit 广播');
    assert.equal(propMsg.payload.uuid, 'hero_01');
    assert.equal(propMsg.payload.value, 7.25);
    assert.equal(editorReceived.length, 0, '附带 clientId 后发送端不得收到自身回声');

    // 2) Game 窗调用 saveSceneJson 严格硬拒且不创建磁盘文件
    const blocked = await gameBridge.saveSceneJson({ level: 'wasteland' }, { filePath: 'levels/e2e_scene.json' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'writeback_forbidden_on_game_window');
    assert.equal(fs.existsSync(path.join(tmpDir, 'levels', 'e2e_scene.json')), false);

    // 3) Editor 窗调用 saveSceneJson 附带 path 字段 -> 真 200 OK 原子写盘 + 经 SSE 广播 json_saved 至 Game 窗
    const saved = await editorBridge.saveSceneJson({ level: 'wasteland_e2e', heroHp: 1200 }, { filePath: 'levels/e2e_scene.json' });
    assert.equal(saved.ok, true, `真实 StaticDevServer saveSceneJson 必须 200 OK，实得 ${JSON.stringify(saved)}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.path, 'levels/e2e_scene.json');

    const diskJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'levels', 'e2e_scene.json'), 'utf8'));
    assert.equal(diskJson.level, 'wasteland_e2e');
    assert.equal(diskJson.heroHp, 1200);

    await new Promise((r) => setTimeout(r, 120));
    const savedEvt = gameReceived.find((m) => m.type === DUAL_EDITOR_MSG_TYPES.JSON_SAVED);
    assert.ok(savedEvt, 'Editor 落盘成功后 Game 窗必须经具名 SSE 收到 json_saved 通知');
    assert.equal(savedEvt.payload.path, 'levels/e2e_scene.json');

    // 4) disconnect() 100% 清理全部具名 SSE 监听
    gameBridge.dispose();
    editorBridge.dispose();
    assert.equal(activeEventSources[0].getListenerCount(), 0);
    assert.equal(activeEventSources[1].getListenerCount(), 0);
  } finally {
    gameBridge?.dispose();
    editorBridge?.dispose();
    if (server) await server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
