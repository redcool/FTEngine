import test from 'node:test';
import assert from 'node:assert/strict';

import { COLLIDER_TYPES, PREFAB_CATEGORIES } from '../world/prefab-assembly/PrefabValidator.js';
import {
  GIZMO_MODES,
  RIGHT_HAND_PREVIEW_POSES,
  THREE_STANDARD_AXES,
  computeFocusCameraState,
  computeRightHandPreviewPose,
  createEditorCameraController,
  createEditorCommandStack,
  createEditorSaveBridge,
  createPrefabStageState,
  createTransformChangeCommand,
  mountFtEditorIfDev,
  snapTransformValues,
  validateEditorSavePath,
} from '../editor/index.js';

test('EditorCommandStack: Undo/Redo、mergeKey 时间窗合并与显式连续拖拽事务合并', () => {
  let clock = 1000;
  const stack = createEditorCommandStack({
    maxHistory: 50,
    mergeWindowMs: 300,
    nowProvider: () => clock,
  });

  let pos = { x: 0, y: 0, z: 0 };

  // 连续 3 次同 mergeKey 拖拽在 300ms 窗口内自动合并为 1 条 Undo
  stack.execute(
    createTransformChangeCommand({
      objectId: 'obj_1',
      label: 'Move obj_1',
      beforeTransform: { x: 0, y: 0, z: 0 },
      afterTransform: { x: 1, y: 0, z: 0 },
      applyTransform: (t) => { pos = t; },
    })
  );
  clock += 100;
  stack.execute(
    createTransformChangeCommand({
      objectId: 'obj_1',
      label: 'Move obj_1',
      beforeTransform: { x: 1, y: 0, z: 0 },
      afterTransform: { x: 3.5, y: 0, z: 0 },
      applyTransform: (t) => { pos = t; },
    })
  );
  assert.equal(pos.x, 3.5);
  assert.equal(stack.getHistorySummary().undoCount, 1, '时间窗内同 mergeKey 必须合并为单条历史');

  // 显式 Gizmo 拖拽事务：多步更新折叠为 1 次撤销
  clock += 500;
  stack.beginTransaction('Gizmo Translate');
  for (let i = 1; i <= 5; i += 1) {
    const prev = { ...pos };
    const next = { x: 3.5 + i, y: 0, z: 0 };
    stack.execute({
      label: `step_${i}`,
      do: () => { pos = next; },
      undo: () => { pos = prev; },
    });
  }
  const txRes = stack.commitTransaction();
  assert.equal(txRes.committed, true);
  assert.equal(txRes.count, 5);
  assert.equal(pos.x, 8.5);
  assert.equal(stack.getHistorySummary().undoCount, 2);

  // 撤销 1 次回到 3.5，再撤销 1 次回到 0，重做恢复 3.5
  stack.undo();
  assert.equal(pos.x, 3.5);
  stack.undo();
  assert.equal(pos.x, 0);
  assert.equal(stack.canUndo(), false);
  stack.redo();
  assert.equal(pos.x, 3.5);
});

test('EditorCameraMath: Three.js 标准坐标系、F 键包围盒聚焦、WASD 漫游与 Gizmo 网格/角度吸附', () => {
  assert.equal(THREE_STANDARD_AXES.HANDEDNESS, 'right-handed');
  assert.deepEqual(THREE_STANDARD_AXES.FORWARD, [0, 0, -1]);

  // F 键聚焦：计算包围盒中心与自适应视距（大物体距离必大于小物体）
  const smallFocus = computeFocusCameraState({
    boundsMin: { x: -0.5, y: 0, z: -0.5 },
    boundsMax: { x: 0.5, y: 1.0, z: 0.5 },
    fovDegrees: 55,
    aspect: 16 / 10,
  });
  const bigFocus = computeFocusCameraState({
    boundsMin: { x: 10, y: 0, z: 10 },
    boundsMax: { x: 20, y: 8, z: 20 },
    fovDegrees: 55,
    aspect: 16 / 10,
  });
  assert.deepEqual(bigFocus.target, { x: 15, y: 4, z: 15 });
  assert.ok(bigFocus.distance > smallFocus.distance * 4, '大包围盒聚焦视距必须按比例拉远');

  // 相机聚焦平滑逼近 + 右键 WASD 飞行漫游
  const cam = createEditorCameraController({ target: { x: 0, y: 0, z: 0 }, yawRadians: 0, pitchRadians: 0, distance: 10 });
  cam.focusOnBounds({ x: 10, y: 0, z: 10 }, { x: 14, y: 4, z: 14 }, { immediate: false });
  for (let i = 0; i < 60; i += 1) cam.step(1 / 30);
  const focusedPose = cam.getCameraPose();
  assert.ok(Math.hypot(focusedPose.target.x - 12, focusedPose.target.y - 2, focusedPose.target.z - 12) < 0.05);

  const beforeFly = cam.getCameraPose();
  cam.flyMove({ forward: 1, right: 0, up: 0.5, sprint: true }, 0.5);
  const afterFly = cam.getCameraPose();
  assert.ok(afterFly.position.z < beforeFly.position.z, 'yaw=0 按 W 应沿 Three.js 标准 -Z 前进');
  assert.ok(afterFly.position.y > beforeFly.position.y, '按 E 应沿 +Y 上升');

  // Ctrl 吸附算法校验（0.25m 网格 / 15° 旋转 / 0.1 缩放）
  assert.deepEqual(
    snapTransformValues({ mode: GIZMO_MODES.TRANSLATE, values: [1.13, -0.39, 2.61], snapEnabled: true }),
    [1.25, -0.5, 2.5]
  );
  assert.deepEqual(
    snapTransformValues({ mode: GIZMO_MODES.ROTATE, values: [23.4, -82.1, 173.9], snapEnabled: true }),
    [30, -75, 180]
  );
  assert.deepEqual(
    snapTransformValues({ mode: GIZMO_MODES.SCALE, values: [1.04, 0.01, 2.16], snapEnabled: true }),
    [1.0, 0.1, 2.2]
  );
});

test('PrefabStageState: 任意自定义武器朝向零锁定无损往返、Collider 编辑与 PrefabValidator 实时校验', () => {
  const stage = createPrefabStageState({
    id: 'weapon_custom_machete',
    name: '自定义任意朝向砍刀',
    category: PREFAB_CATEGORIES.PROP,
    isPassThrough: true,
    visual: {
      proceduralFallback: { type: 'scrap_machete' },
      offset: [0.025, -0.04, 0.015],
      rotationDeg: [-137.5, 42.3, 219.8], // 任意非标准自由角度，严禁被钳制或自动归正
      scale: [1.15, 1.0, 0.95],
    },
    colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.35, 0], size: [0.1, 0.7, 0.04] }],
  });

  // 序列化 JSON 后反序列化必须 100% 精确保留任意自定义朝向与偏移
  const jsonText = stage.serializeToJson(true);
  const reloaded = createPrefabStageState();
  reloaded.loadFromJson(jsonText);
  const def = reloaded.getDefinition();
  assert.deepEqual(def.visual.rotationDeg, [-137.5, 42.3, 219.8]);
  assert.deepEqual(def.visual.offset, [0.025, -0.04, 0.015]);
  assert.equal(reloaded.validate().valid, true);

  // 实体家具移除全部 Collider 后 PrefabValidator 必须即时拦截，补回后立即恢复 PASS
  const furnStage = createPrefabStageState({
    id: 'furn_table_check',
    category: PREFAB_CATEGORIES.FURNITURE,
    isPassThrough: false,
    visual: { proceduralFallback: { type: 'box', size: [1.2, 0.8, 0.7] } },
    colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.4, 0], size: [1.2, 0.8, 0.7] }],
  });
  assert.equal(furnStage.validate().valid, true);
  assert.equal(furnStage.removeCollider(0), true);
  assert.equal(furnStage.validate().valid, false, '实体家具缺失 Collider 必须被 PrefabValidator 拦截');
  furnStage.addCollider({ type: COLLIDER_TYPES.BOX, offset: [0, 0.4, 0], size: [1.2, 0.8, 0.7] });
  assert.equal(furnStage.validate().valid, true);

  // 主角右手三态试握姿态确定性校验
  const idlePose = computeRightHandPreviewPose(RIGHT_HAND_PREVIEW_POSES.IDLE, 0.5);
  const atkPose = computeRightHandPreviewPose(RIGHT_HAND_PREVIEW_POSES.ATTACK, 0.25);
  const rollPose = computeRightHandPreviewPose(RIGHT_HAND_PREVIEW_POSES.ROLL, 0.3);
  assert.equal(idlePose.pose, 'idle');
  assert.equal(atkPose.pose, 'attack');
  assert.equal(rollPose.pose, 'roll');
  assert.notDeepEqual(atkPose.wristRotationDeg, idlePose.wristRotationDeg);
});

test('EditorSaveBridge & mountFtEditorIfDev: 保存白名单防护、离线兜底与非开发态零加载保护', async () => {
  // 1. 保存路径白名单安全校验
  assert.equal(validateEditorSavePath('content/data/prefabs/machete.prefab.json', 'prefab').valid, true);
  assert.equal(validateEditorSavePath('content/data/scenes/village.scene.json', 'scene').valid, true);
  assert.equal(validateEditorSavePath('../evil.prefab.json', 'prefab').valid, false);
  assert.equal(validateEditorSavePath('C:\\temp\\bad.prefab.json', 'prefab').valid, false);
  assert.equal(validateEditorSavePath('content/data/prefabs/bad.js', 'prefab').valid, false);

  // 2. 在线 dev-server 写回成功 & 离线 404 自动降级兜底
  const onlineBridge = createEditorSaveBridge({
    fetchImpl: async (url, init) => ({
      ok: true,
      status: 200,
      json: async () => ({ saved: true, url, len: init.body.length }),
    }),
  });
  const okSave = await onlineBridge.saveDocument({
    targetPath: 'content/data/prefabs/machete.prefab.json',
    content: { id: 'machete' },
    kind: 'prefab',
  });
  assert.equal(okSave.saved, true);
  assert.equal(okSave.mode, 'dev_server');

  const offlineBridge = createEditorSaveBridge({
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  const fbSave = await offlineBridge.saveDocument({
    targetPath: 'content/data/prefabs/machete.prefab.json',
    content: { id: 'machete' },
    kind: 'prefab',
  });
  assert.equal(fbSave.saved, false);
  assert.equal(fbSave.mode, 'offline_fallback');

  // 3. mountFtEditorIfDev 非开发态严格零加载保护
  let loaderInvocations = 0;
  const prodHandle = mountFtEditorIfDev({
    isDev: false,
    workbenchLoader: async () => {
      loaderInvocations += 1;
      return { createFtEditorWorkbench: () => ({}) };
    },
  });
  assert.equal(prodHandle.isDev, false);
  assert.equal(prodHandle.reason, 'production_disabled');
  await prodHandle.mountNow();
  await prodHandle.toggle();
  assert.equal(loaderInvocations, 0, '非开发态严禁触发任何编辑器模块加载');

  // 4. 开发态未带 ?editor=1 时按需懒加载：仅当按下 F1 时才动态加载
  const listeners = new Map();
  const fakeWindow = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
  };
  let workbenchVisible = true;
  const devHandle = mountFtEditorIfDev({
    isDev: true,
    windowObj: fakeWindow,
    locationObj: { hostname: '127.0.0.1', search: '' },
    workbenchLoader: async () => {
      loaderInvocations += 1;
      return {
        createFtEditorWorkbench: () => ({
          isVisible: () => workbenchVisible,
          setVisible: (v) => { workbenchVisible = v; },
          dispose: () => {},
        }),
      };
    },
  });
  assert.equal(loaderInvocations, 0, '未按 F1 且无 ?editor=1 时应保持 0 加载');
  listeners.get('keydown')({ key: 'F1', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(loaderInvocations, 1, '首次按下 F1 后应触发动态加载');
  assert.equal(devHandle.isMounted(), true);
  devHandle.dispose();
});
