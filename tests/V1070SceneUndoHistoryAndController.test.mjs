// V1070SceneUndoHistoryAndController.test.mjs — 商业级撤销/重做栈（保存点/多步跳转/淘汰回收/Play隔离）+ 独立场景命令工厂 + 操作历史面板 + 场景编辑器薄控制器全覆盖单测。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createEditorCommandStack,
  areTransformsEqual,
  createSceneTransformUndoCommand,
  createDynamicSpawnUndoCommand,
  createInstanceDeleteUndoCommand,
  createLightsSnapshotUndoCommand,
  createConfigValueUndoCommand,
  createPipelineFeatureToggleUndoCommand,
  createFtUndoHistoryPanel,
  createFtEditorMenuRegistry,
  createFtEditorViewportSession,
  EDIT_PLAY_MODES,
  createFtSceneEditorController,
} from '../editor/index.js';
import { createFtConfigRegistry } from '../foundation/config-system/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

describe('V1070 · 场景级撤销/重做体系、操作历史面板与薄编辑器控制器', () => {
  it('TC-V1070-01: EditorCommandStack 保存点脏标记、多步 jumpTo、onEvict 回收、异常隔离与 Play 锁定', () => {
    let value = 0;
    const evicted = [];
    const errors = [];
    const stack = createEditorCommandStack({
      maxHistory: 4,
      onCommandError: (err, cmd, phase) => errors.push(`${phase}:${cmd.label}:${err.message}`),
    });

    const makeAddCmd = (delta, tag) => {
      const prev = value;
      const next = prev + delta;
      return {
        label: tag,
        do: () => { value = next; },
        undo: () => { value = prev; },
        onEvict: (reason) => evicted.push(`${tag}:${reason}`),
      };
    };

    assert.equal(stack.isDirty(), false);
    stack.execute(makeAddCmd(10, '步1'));
    stack.execute(makeAddCmd(20, '步2'));
    assert.equal(value, 30);
    assert.equal(stack.isDirty(), true);

    // 锚定保存点：继续改 2 步后撤 2 步应自动恢复干净态！
    stack.markSaved();
    assert.equal(stack.isDirty(), false);
    stack.execute(makeAddCmd(5, '步3'));
    stack.execute(makeAddCmd(7, '步4'));
    assert.equal(value, 42);
    assert.equal(stack.isDirty(), true);

    // 多步跳转回保存点（index=1 对应 步2）
    const j1 = stack.jumpTo(1);
    assert.equal(j1.movedSteps, 2);
    assert.equal(j1.direction, 'undo');
    assert.equal(value, 30);
    assert.equal(stack.isDirty(), false, '退回保存点后应自动恢复已保存干净态');

    // 再往前跳回步4，再退回步1，然后新分支覆写 Redo 栈（触发 onEvict 且冲掉保存点）
    stack.jumpTo(3);
    assert.equal(value, 42);
    stack.jumpTo(0);
    assert.equal(value, 10);
    stack.execute(makeAddCmd(99, '新分支'));
    assert.equal(value, 109);
    assert.equal(stack.isDirty(), true, '保存点被新分支冲掉后应保持未保存脏态');
    assert.ok(evicted.some((e) => e.startsWith('步4:')), '被覆盖的 Redo 命令应触发 onEvict 回收');

    // Play 态锁定：执行穿透但不污染撤销栈，且禁止 undo/redo
    const beforeCount = stack.getHistorySummary().undoCount;
    stack.setLocked(true, 'Play 态');
    stack.execute({ label: 'Play临时', do: () => { value += 1; }, undo: () => { value -= 1; } });
    assert.equal(value, 110);
    assert.equal(stack.getHistorySummary().undoCount, beforeCount);
    assert.equal(stack.undo(), null);
    stack.setLocked(false);

    // 异常隔离：坏命令 undo 抛错不破坏栈指针
    stack.execute({
      label: '坏命令',
      do: () => {},
      undo: () => { throw new Error('target destroyed'); },
    });
    assert.equal(stack.undo(), null);
    assert.equal(errors.length, 1);
    assert.equal(stack.getHistorySummary().lastUndoLabel, '坏命令');
  });

  it('TC-V1070-02: SceneUndoCommandFactories 覆盖 Transform/墓碑生成删除/光源快照/F8配置合并/SFC开关', () => {
    let now = 1000;
    const stack = createEditorCommandStack({ mergeWindowMs: 350, nowProvider: () => now });

    // 1. 空变更过滤
    const t0 = { position: [1, 2, 3], rotationDeg: [0, 45, 0], scale: [1, 1, 1] };
    assert.equal(areTransformsEqual(t0, { position: [1, 2, 3.00001], rotationDeg: [0, 45, 0], scale: [1, 1, 1] }), true);
    assert.equal(areTransformsEqual(t0, { position: [2, 2, 3], rotationDeg: [0, 45, 0], scale: [1, 1, 1] }), false);

    // 2. 动态物体生成 + 墓碑软删除 + 淘汰真释放
    const instances = new Map();
    const purged = [];
    let nextSlot = 100;
    const spawnCmd = createDynamicSpawnUndoCommand({
      label: '生成雕像',
      spawnSpec: { x: 5, y: 0, z: -10, scale: 2 },
      spawnInstance: (spec) => { const id = nextSlot++; instances.set(id, { visible: true, spec }); return id; },
      setInstanceVisible: (slot, visible) => { instances.get(slot).visible = visible; },
      purgeInstance: (slot) => { purged.push(slot); instances.delete(slot); },
    });
    stack.execute(spawnCmd);
    assert.equal(spawnCmd.slot, 100);
    assert.equal(instances.get(100).visible, true);
    stack.undo();
    assert.equal(instances.get(100).visible, false, '撤销生成应墓碑隐藏保留原槽位 ID');
    stack.redo();
    assert.equal(instances.get(100).visible, true, '重做生成应原槽位 100 无损复活');
    stack.undo();
    stack.clear();
    assert.deepEqual(purged, [100], '历史清空淘汰未存活墓碑应真正回收资源');

    // 3. 动态光源清空与一键恢复
    let lights = [{ type: 'point', x: 1, y: 2, z: 3, color: [1, 0.5, 0] }];
    stack.execute(createLightsSnapshotUndoCommand({
      label: '清空全部光源',
      beforeLights: lights,
      afterLights: [],
      applyLights: (next) => { lights = next; },
    }));
    assert.equal(lights.length, 0);
    stack.undo();
    assert.equal(lights.length, 1);
    assert.equal(lights[0].x, 1);

    // 4. F8 FtConfigRegistry 350ms 滑块连续拖动自动合并为 1 步撤销
    const registry = createFtConfigRegistry();
    const initialBloom = registry.getParam('atmosphere-post', 'simpleBloom.intensity');
    stack.execute(createConfigValueUndoCommand({
      configRegistry: registry, domain: 'atmosphere-post', keyPath: 'simpleBloom.intensity',
      beforeValue: initialBloom, afterValue: 0.72,
    }));
    now += 100;
    stack.execute(createConfigValueUndoCommand({
      configRegistry: registry, domain: 'atmosphere-post', keyPath: 'simpleBloom.intensity',
      beforeValue: 0.72, afterValue: 0.95,
    }));
    assert.equal(registry.getParam('atmosphere-post', 'simpleBloom.intensity'), 0.95);
    assert.equal(stack.getHistorySummary().undoCount, 1, '两次 100ms 内同键配置修改应合并为 1 条');
    stack.undo();
    assert.equal(registry.getParam('atmosphere-post', 'simpleBloom.intensity'), initialBloom, '一次 Ctrl+Z 直接回到拖动前初值');

    // 5. SFC 特性开关命令
    let bloomOn = false;
    stack.execute(createPipelineFeatureToggleUndoCommand({
      featureId: 'simple_bloom',
      label: '开启 Bloom',
      beforeEnabled: false,
      afterEnabled: true,
      applyFeatureEnabled: (_id, v) => { bloomOn = v; },
    }));
    assert.equal(bloomOn, true);
    stack.undo();
    assert.equal(bloomOn, false);
  });

  it('TC-V1070-03: FtSceneEditorController 串联编辑菜单、快捷键防冲突、Edit/Play 隔离与零泄漏释放', () => {
    const winListeners = {};
    const fakeWindow = {
      addEventListener: (ev, fn) => { winListeners[ev] = fn; },
      removeEventListener: (ev) => { delete winListeners[ev]; },
    };
    const menuRegistry = createFtEditorMenuRegistry();
    const viewportSession = createFtEditorViewportSession({ windowObject: null, BroadcastChannelCtor: null, initialMode: EDIT_PLAY_MODES.EDIT });
    const configRegistry = createFtConfigRegistry();
    const initialExposure = configRegistry.getParam('atmosphere-post', 'simpleBloom.intensity');

    let meshTransform = { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] };
    let meshVisible = true;
    let selected = { kind: 'mesh', id: 7, label: '物体 #7', ...meshTransform };
    let isFlying = false;

    const controller = createFtSceneEditorController({
      windowObject: fakeWindow,
      container: null,
      menuRegistry,
      viewportSession,
      configRegistry,
      isCameraFlying: () => isFlying,
      sceneAdapter: {
        getSelection: () => selected,
        applyTransform: (_kind, _id, snap) => { meshTransform = snap; if (selected) Object.assign(selected, snap); },
        selectTarget: (_kind, id) => { selected = { kind: 'mesh', id, label: `物体 #${id}`, ...meshTransform }; },
        clearSelectionIfMatch: () => { selected = null; },
        setInstanceVisible: (_slot, visible, tr) => { meshVisible = visible; if (visible && tr) meshTransform = tr; },
      },
    });

    // Gizmo 拖拽：无位移不入栈，有效位移入栈 1 条
    assert.equal(controller.commitGizmoDrag(selected, meshTransform, meshTransform, 'translate'), false);
    const moved = { position: [5, 0, -2], rotationDeg: [0, 0, 0], scale: [1, 1, 1] };
    meshTransform = moved;
    assert.equal(controller.commitGizmoDrag(selected, { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, moved, 'translate'), true);

    // 顶部「编辑」菜单自动注册且动态文案同步
    const editMenu = menuRegistry.listMenus().find((m) => m.id === 'edit');
    assert.ok(editMenu, '应动态注册 编辑 菜单分组');
    const undoItem = editMenu.items.find((i) => i.id === 'edit_undo');
    assert.equal(undoItem.enabled, true);
    assert.match(undoItem.label, /移动 物体 #7/);

    // 文本输入框焦点与飞控相机均豁免 Ctrl+Z
    winListeners.keydown?.({ ctrlKey: true, key: 'z', target: { tagName: 'INPUT', type: 'text' }, preventDefault() {} });
    assert.equal(meshTransform.position[0], 5);
    isFlying = true;
    winListeners.keydown?.({ ctrlKey: true, key: 'z', target: { tagName: 'CANVAS' }, preventDefault() {} });
    assert.equal(meshTransform.position[0], 5);
    isFlying = false;

    // 正常视口按 Ctrl+Z 撤销、Ctrl+Y 重做、Delete 软删除、Ctrl+Z 复活
    winListeners.keydown?.({ ctrlKey: true, key: 'z', target: { tagName: 'CANVAS' }, preventDefault() {} });
    assert.equal(meshTransform.position[0], 0);
    winListeners.keydown?.({ ctrlKey: true, key: 'y', target: { tagName: 'CANVAS' }, preventDefault() {} });
    assert.equal(meshTransform.position[0], 5);
    winListeners.keydown?.({ key: 'Delete', target: { tagName: 'CANVAS' }, preventDefault() {} });
    assert.equal(meshVisible, false);
    assert.equal(selected, null);
    winListeners.keydown?.({ ctrlKey: true, key: 'z', target: { tagName: 'CANVAS' }, preventDefault() {} });
    assert.equal(meshVisible, true);
    assert.equal(selected?.id, 7);

    // F8 配置修改自动入栈撤销
    configRegistry.setParam('atmosphere-post', 'simpleBloom.intensity', 1.15);
    assert.equal(configRegistry.getParam('atmosphere-post', 'simpleBloom.intensity'), 1.15);
    controller.undo();
    assert.equal(configRegistry.getParam('atmosphere-post', 'simpleBloom.intensity'), initialExposure);

    // 切入 Play 态自动锁定编辑撤销栈，退回 Edit 自动解锁
    viewportSession.setEditPlayMode(EDIT_PLAY_MODES.PLAY);
    assert.equal(controller.commandStack.isLocked, true);
    assert.equal(controller.undo(), null);
    viewportSession.setEditPlayMode(EDIT_PLAY_MODES.EDIT);
    assert.equal(controller.commandStack.isLocked, false);

    controller.dispose();
    viewportSession.dispose();
    assert.equal(winListeners.keydown, undefined, 'dispose 后必须彻底移除 keydown 监听');
  });

  it('TC-V1070-04: 大峡谷 v0920 接入薄编辑器控制器且全部新增/修改文件严守代码纪律', () => {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
    assert.ok(html.includes('createFtSceneEditorController'), 'v0920 必须接入薄编辑器控制器');
    assert.ok(html.includes('commitGizmoDrag'), 'v0920 必须接入 Gizmo 拖拽事务提交');
    assert.ok(html.includes('notifyGizmoDragCancelled'), 'v0920 必须接入 Gizmo Esc/右键拖拽取消');

    const caps = [
      ['editor/EditorCommandStack.js', 420],
      ['editor/SceneUndoCommandFactories.js', 280],
      ['editor/FtUndoHistoryPanel.js', 280],
      ['editor/FtSceneEditorController.js', 350],
      ['editor/WebGpuGizmo2dOverlay.js', 600],
      ['editor/FtEditorMenuRegistry.js', 180],
    ];
    for (const [relPath, maxLines] of caps) {
      const text = fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8');
      const lineCount = text.split(/\r?\n/).length;
      assert.ok(lineCount <= maxLines, `${relPath} 行数 ${lineCount} 超出上限 ${maxLines}L`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(text), false, `${relPath} 严禁空 catch`);
      assert.equal(/[A-Za-z]:\\/.test(text), false, `${relPath} 严禁盘符硬编码`);
    }
  });
});
