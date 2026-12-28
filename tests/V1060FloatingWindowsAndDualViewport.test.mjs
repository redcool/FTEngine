// V1060FloatingWindowsAndDualViewport.test.mjs — 浮动窗口折叠/移动/缩放/记忆/还原 + 最右上角窗口总控按钮 + Edit/Play 双态快照 + 双窗口 SceneView↔GameView 实时协同回归单测。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createEditorPanelWindowManager,
  createFtFloatingWindowsToggleButton,
  VIEWPORT_ROLES,
  EDIT_PLAY_MODES,
  resolveViewportRoleFromSearch,
  buildSceneViewPopupUrl,
  createFtEditorViewportSession,
} from '../editor/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakePanelElement(initialDisplay = 'flex', initialStyle = {}) {
  return {
    style: { display: initialDisplay, left: '12px', top: '60px', width: '320px', height: '240px', transform: 'translateX(-50%)', ...initialStyle },
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener() {},
    removeEventListener() {},
  };
}

function makeMockBroadcastChannelClass() {
  const channelsByName = new Map();
  return class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      if (!channelsByName.has(name)) channelsByName.set(name, new Set());
      channelsByName.get(name).add(this);
    }
    postMessage(data) {
      for (const peer of channelsByName.get(this.name) || []) {
        if (peer !== this && typeof peer.onmessage === 'function') {
          peer.onmessage({ data: JSON.parse(JSON.stringify(data)) });
        }
      }
    }
    close() {
      channelsByName.get(this.name)?.delete(this);
    }
  };
}

describe('V1060 · 浮动面板持久化/复位 + 右上窗口按钮 + Edit/Play + 真双窗口 SceneView↔GameView 协同', () => {
  it('TC-V1060-01: EditorPanelWindowManager 支持移动/缩放/折叠持久化、单面板复位 resetPanelLayout 与全局显隐记忆恢复', () => {
    const storage = makeMemoryStorage();
    const fakeWindow = { innerWidth: 1600, innerHeight: 900, addEventListener() {}, removeEventListener() {} };

    const panelA = makeFakePanelElement('flex');
    const bodyA = makeFakePanelElement('block');
    const panelB = makeFakePanelElement('none');
    const bodyB = makeFakePanelElement('block');

    const wm1 = createEditorPanelWindowManager({ windowObj: fakeWindow, storage, storageKey: 'test_layout_v1' });
    wm1.registerPanel('panel_a', panelA, { dragHandleEl: makeFakePanelElement(), bodyEl: bodyA });
    wm1.registerPanel('panel_b', panelB, { dragHandleEl: makeFakePanelElement(), bodyEl: bodyB });

    // 移动 + 缩放 + 折叠并持久化
    wm1.setPanelPosition('panel_a', 220, 140, { markDragged: true });
    wm1.setPanelSize('panel_a', 440, 360, { markResized: true });
    wm1.setPanelCollapsed('panel_a', true);
    assert.equal(panelA.style.transform, 'none');
    assert.equal(bodyA.style.display, 'none');

    // 全局隐藏全部浮动窗口，再恢复时 panel_a 恢复 flex、原本关闭的 panel_b 仍保持 none！
    assert.equal(wm1.toggleAllPanelsHidden(), true);
    assert.equal(panelA.style.display, 'none');
    assert.equal(panelB.style.display, 'none');
    assert.equal(wm1.toggleAllPanelsHidden(), false);
    assert.equal(panelA.style.display, 'flex');
    assert.equal(panelB.style.display, 'none');

    // 新会话重挂自动恢复记住的位置、尺寸与折叠态
    const panelAReload = makeFakePanelElement('flex');
    const bodyAReload = makeFakePanelElement('block');
    const wm2 = createEditorPanelWindowManager({ windowObj: fakeWindow, storage, storageKey: 'test_layout_v1' });
    wm2.registerPanel('panel_a', panelAReload, { dragHandleEl: makeFakePanelElement(), bodyEl: bodyAReload });
    const restored = wm2.getPanelState('panel_a');
    assert.equal(restored.left, 220);
    assert.equal(restored.top, 140);
    assert.equal(restored.width, 440);
    assert.equal(restored.height, 360);
    assert.equal(restored.collapsed, true);

    // 单面板还原默认位置、尺寸、transform 与展开态
    assert.equal(wm2.resetPanelLayout('panel_a'), true);
    assert.equal(panelAReload.style.left, '12px');
    assert.equal(panelAReload.style.width, '320px');
    assert.equal(panelAReload.style.transform, 'translateX(-50%)');
    assert.equal(wm2.getPanelState('panel_a').collapsed, false);

    wm1.dispose();
    wm2.dispose();
  });

  it('TC-V1060-02: 最右上角 FtFloatingWindowsToggleButton 支持点击与 Tab 快捷键显隐全部浮动窗口', () => {
    const fakeWindowListeners = {};
    const fakeWindow = {
      innerWidth: 1280, innerHeight: 720,
      addEventListener: (ev, fn) => { fakeWindowListeners[ev] = fn; },
      removeEventListener: (ev) => { delete fakeWindowListeners[ev]; },
    };
    const wm = createEditorPanelWindowManager({ windowObj: fakeWindow, persistLayout: false });
    const panel = makeFakePanelElement('flex');
    wm.registerPanel('p1', panel);

    const toggleBtn = createFtFloatingWindowsToggleButton({ windowManager: wm, container: null, windowObject: fakeWindow });
    assert.equal(toggleBtn.isAllHidden, false);
    fakeWindowListeners.keydown({ key: 'Tab', target: null, preventDefault() {} });
    assert.equal(toggleBtn.isAllHidden, true);
    assert.equal(panel.style.display, 'none');
    toggleBtn.toggleAllWindows();
    assert.equal(toggleBtn.isAllHidden, false);
    assert.equal(panel.style.display, 'flex');

    toggleBtn.dispose();
    wm.dispose();
  });

  it('TC-V1060-03: FtEditorViewportSession 支持单窗 Edit/Play 快照回滚 + 多屏真双窗口 GameView↔SceneView 防回环实时协同', () => {
    assert.equal(resolveViewportRoleFromSearch('?scene=canyon'), VIEWPORT_ROLES.SINGLE);
    assert.equal(resolveViewportRoleFromSearch('?editorRole=scene_view'), VIEWPORT_ROLES.SCENE_VIEW);
    const popupUrl = buildSceneViewPopupUrl('http://127.0.0.1:4173/v0920.html?scene=canyon', 'ch_test');
    assert.ok(popupUrl.includes('editorRole=scene_view'));
    assert.ok(popupUrl.includes('editorChannel=ch_test'));

    // 1. 单窗口 Edit <-> Play 快照捕获与回滚
    let objectPos = [1, 2, 3];
    const singleSession = createFtEditorViewportSession({
      role: VIEWPORT_ROLES.SINGLE,
      windowObject: null,
      BroadcastChannelCtor: null,
      onCaptureEditSnapshot: () => ({ pos: [...objectPos] }),
      onRestoreEditSnapshot: (snap) => { objectPos = [...snap.pos]; },
    });
    singleSession.setEditPlayMode(EDIT_PLAY_MODES.PLAY);
    assert.equal(singleSession.editPlayMode, EDIT_PLAY_MODES.PLAY);
    objectPos = [99, 88, 77]; // Play 期间被改乱
    singleSession.setEditPlayMode(EDIT_PLAY_MODES.EDIT, { restoreSnapshotOnEdit: true });
    assert.deepEqual(objectPos, [1, 2, 3], 'Returning to Edit must restore captured snapshot');
    singleSession.dispose();

    // 2. 真双窗口 GameView <-> SceneView 同源 BroadcastChannel 双向协同与独立布局 Key
    const MockBC = makeMockBroadcastChannelClass();
    const receivedByGame = [];
    const receivedByScene = [];
    let openedPopupUrl = null;
    const fakeHostWin = {
      location: { href: 'http://127.0.0.1:4173/v0920.html', search: '' },
      open: (url) => { openedPopupUrl = url; return { closed: false }; },
      addEventListener() {},
      removeEventListener() {},
    };

    const gameSession = createFtEditorViewportSession({
      role: VIEWPORT_ROLES.SINGLE,
      windowObject: fakeHostWin,
      channelName: 'dual_sync_test',
      BroadcastChannelCtor: MockBC,
      onProvideFullSnapshot: () => ({ viewMode: 'lit', lights: [{ x: 1, y: 2, z: 3 }] }),
      onRemoteTransform: (p) => receivedByGame.push({ type: 'transform', p }),
      onRemoteSelection: (p) => receivedByGame.push({ type: 'selection', p }),
    });
    gameSession.openSceneViewWindow();
    assert.ok(openedPopupUrl.includes('editorRole=scene_view'));
    assert.equal(gameSession.role, VIEWPORT_ROLES.GAME_VIEW);

    const sceneSession = createFtEditorViewportSession({
      role: VIEWPORT_ROLES.SCENE_VIEW,
      windowObject: null,
      channelName: 'dual_sync_test',
      BroadcastChannelCtor: MockBC,
      onApplyFullSnapshot: (snap) => receivedByScene.push({ type: 'snapshot', snap }),
      onRemoteLights: (lights) => receivedByScene.push({ type: 'lights', lights }),
    });

    // SceneView 启动自动握手拉取 GameView 快照，且两窗各自持有独立面板持久化键
    assert.equal(gameSession.peerConnected, true);
    assert.equal(sceneSession.peerConnected, true);
    assert.notEqual(gameSession.layoutStorageKey, sceneSession.layoutStorageKey);
    assert.equal(receivedByScene[0].type, 'snapshot');

    // SceneView 拖动物体 -> GameView 实时收到（且 SceneView 自己不回环）
    sceneSession.syncTransform({ kind: 'mesh', id: 7, position: [5, 6, 7], rotationDeg: [0, 45, 0], scale: [1, 1, 1] });
    assert.equal(receivedByGame.length, 1);
    assert.deepEqual(receivedByGame[0].p.position, [5, 6, 7]);

    // 关闭 SceneView -> GameView 无缝回到 single 模式
    sceneSession.dispose();
    assert.equal(gameSession.peerConnected, false);
    assert.equal(gameSession.role, VIEWPORT_ROLES.SINGLE);
    gameSession.dispose();
  });

  it('TC-V1060-04: 大峡谷 v0920 完整接入统一浮动窗口管理 + 右上窗口按钮 + Edit/Play + 双屏 SceneView，全部新文件严守纪律', () => {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
    for (const token of [
      'createEditorPanelWindowManager',
      'createFtFloatingWindowsToggleButton',
      'createFtEditorViewportSession',
      'toggle_all_floating_windows',
      'reset_all_panel_layouts',
      'open_scene_view_window',
      'toggle_edit_play',
    ]) {
      assert.ok(html.includes(token), `v0920 must wire "${token}"`);
    }

    const files = [
      'editor/EditorPanelWindowManager.js',
      'editor/FtFloatingWindowsToggleButton.js',
      'editor/FtEditorViewportSession.js',
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      const lines = src.split('\n').length;
      assert.ok(lines <= 320, `${rel} exceeds 320L (${lines}L)`);
      assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} has empty catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} has drive letter`);
      assert.equal(/from\s+['"]three['"]/.test(src), false, `${rel} must not import three`);
    }
  });
});
