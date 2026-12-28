// SceneUndoCommandFactories.js — 场景全类型操作的独立无耦合撤销/重做命令工厂（零 DOM / 零 Three.js · <=220L）。
// 覆盖：物体/光源 Transform、动态实例生成/墓碑软删除、光源增删改与清空恢复、引擎 JSON 配置、SFC 管线开关与视效切换。

function cloneTransformSnapshot(transform) {
  return {
    position: [Number(transform?.position?.[0]) || 0, Number(transform?.position?.[1]) || 0, Number(transform?.position?.[2]) || 0],
    rotationDeg: [Number(transform?.rotationDeg?.[0]) || 0, Number(transform?.rotationDeg?.[1]) || 0, Number(transform?.rotationDeg?.[2]) || 0],
    scale: [
      transform?.scale?.[0] != null ? Number(transform.scale[0]) : 1,
      transform?.scale?.[1] != null ? Number(transform.scale[1]) : 1,
      transform?.scale?.[2] != null ? Number(transform.scale[2]) : 1,
    ],
  };
}

function cloneLightsArray(lights) {
  if (!Array.isArray(lights)) return [];
  return lights.map((light) => ({
    ...light,
    color: Array.isArray(light?.color) ? [...light.color] : [1, 1, 1],
    direction: Array.isArray(light?.direction) ? [...light.direction] : undefined,
  }));
}

/** 比较两份 Transform 快照是否实质等价（用于过滤点击但未拖动的空事务，绝不污染历史栈）。 */
export function areTransformsEqual(leftTransform, rightTransform, epsilon = 1e-4) {
  if (!leftTransform || !rightTransform) return false;
  const left = cloneTransformSnapshot(leftTransform);
  const right = cloneTransformSnapshot(rightTransform);
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs(left.position[i] - right.position[i]) > epsilon) return false;
    if (Math.abs(left.rotationDeg[i] - right.rotationDeg[i]) > epsilon) return false;
    if (Math.abs(left.scale[i] - right.scale[i]) > epsilon) return false;
  }
  return true;
}

/** 1. 构造物体或光源 Transform 修改命令（支持拖拽提交、微调合并、撤销/重做自动回选目标）。 */
export function createSceneTransformUndoCommand({
  targetKind = 'mesh',
  targetId,
  label = '变换物体',
  beforeTransform,
  afterTransform,
  applyTransform,
  onSelectTarget = null,
  mergeKey = null,
  timestampMs,
}) {
  const initialSnapshot = cloneTransformSnapshot(beforeTransform);
  let latestSnapshot = cloneTransformSnapshot(afterTransform);
  return {
    label,
    mergeKey,
    timestampMs,
    do() {
      applyTransform(targetKind, targetId, cloneTransformSnapshot(latestSnapshot), 'do');
      onSelectTarget?.(targetKind, targetId);
    },
    undo() {
      applyTransform(targetKind, targetId, cloneTransformSnapshot(initialSnapshot), 'undo');
      onSelectTarget?.(targetKind, targetId);
    },
    merge(nextCommand) {
      if (nextCommand?._getLatestTransform) {
        latestSnapshot = cloneTransformSnapshot(nextCommand._getLatestTransform());
      }
    },
    _getLatestTransform: () => latestSnapshot,
  };
}

/** 2. 构造动态物体生成命令（墓碑软删除机制：撤销隐藏保留原槽位 ID，重做原位原 ID 复活，淘汰时 onEvict 真正释放）。 */
export function createDynamicSpawnUndoCommand({
  label = '生成动态物体',
  spawnSpec,
  spawnInstance,
  setInstanceVisible,
  purgeInstance = null,
  onSelectSlot = null,
  onClearSelection = null,
  timestampMs,
}) {
  let allocatedSlot = -1;
  let currentlyAlive = false;
  const savedTransform = {
    position: [Number(spawnSpec?.x) || 0, Number(spawnSpec?.y) || 0, Number(spawnSpec?.z) || 0],
    rotationDeg: Array.isArray(spawnSpec?.rotation)
      ? spawnSpec.rotation.map((rad) => (Number(rad) || 0) * (180 / Math.PI))
      : [0, 0, 0],
    scale: Array.isArray(spawnSpec?.scale)
      ? [Number(spawnSpec.scale[0]) || 1, Number(spawnSpec.scale[1]) || 1, Number(spawnSpec.scale[2]) || 1]
      : [Number(spawnSpec?.scale) || 1, Number(spawnSpec?.scale) || 1, Number(spawnSpec?.scale) || 1],
  };

  return {
    label,
    mergeKey: null,
    timestampMs,
    get slot() { return allocatedSlot; },
    do() {
      if (allocatedSlot < 0) {
        allocatedSlot = spawnInstance(spawnSpec);
      } else {
        setInstanceVisible(allocatedSlot, true, cloneTransformSnapshot(savedTransform));
      }
      currentlyAlive = allocatedSlot >= 0;
      if (currentlyAlive) onSelectSlot?.(allocatedSlot);
    },
    undo() {
      if (allocatedSlot < 0) return;
      setInstanceVisible(allocatedSlot, false, cloneTransformSnapshot(savedTransform));
      currentlyAlive = false;
      onClearSelection?.(allocatedSlot);
    },
    onEvict() {
      if (!currentlyAlive && allocatedSlot >= 0) {
        purgeInstance?.(allocatedSlot);
        allocatedSlot = -1;
      }
    },
  };
}

/** 3. 构造物体软删除命令（隐藏为墓碑，Undo 100% 复活原 ID 与位姿并重新选中）。 */
export function createInstanceDeleteUndoCommand({
  slotId,
  label = '删除物体',
  beforeTransform,
  setInstanceVisible,
  purgeInstance = null,
  onSelectSlot = null,
  onClearSelection = null,
  timestampMs,
}) {
  const savedTransform = cloneTransformSnapshot(beforeTransform);
  let currentlyDeleted = false;
  return {
    label,
    mergeKey: null,
    timestampMs,
    do() {
      setInstanceVisible(slotId, false, cloneTransformSnapshot(savedTransform));
      currentlyDeleted = true;
      onClearSelection?.(slotId);
    },
    undo() {
      setInstanceVisible(slotId, true, cloneTransformSnapshot(savedTransform));
      currentlyDeleted = false;
      onSelectSlot?.(slotId);
    },
    onEvict() {
      if (currentlyDeleted) purgeInstance?.(slotId);
    },
  };
}

/** 4. 构造动态光源快照命令（统一覆盖新增点光/聚光、删除单灯、清空全部光源与属性修改）。 */
export function createLightsSnapshotUndoCommand({
  label = '编辑光源',
  beforeLights,
  afterLights,
  applyLights,
  beforeSelectedLightIndex = -1,
  afterSelectedLightIndex = -1,
  selectLight = null,
  mergeKey = null,
  timestampMs,
}) {
  const initialLights = cloneLightsArray(beforeLights);
  let latestLights = cloneLightsArray(afterLights);
  let latestSelectedIndex = afterSelectedLightIndex;
  return {
    label,
    mergeKey,
    timestampMs,
    do() {
      applyLights(cloneLightsArray(latestLights), 'do');
      if (typeof selectLight === 'function') selectLight(latestSelectedIndex);
    },
    undo() {
      applyLights(cloneLightsArray(initialLights), 'undo');
      if (typeof selectLight === 'function') selectLight(beforeSelectedLightIndex);
    },
    merge(nextCommand) {
      if (nextCommand?._getLatestLights) {
        latestLights = cloneLightsArray(nextCommand._getLatestLights());
        latestSelectedIndex = nextCommand._getLatestSelectedIndex();
      }
    },
    _getLatestLights: () => latestLights,
    _getLatestSelectedIndex: () => latestSelectedIndex,
  };
}

/** 5. 构造引擎 JSON 配置修改命令（支持 350ms 滑块连续拖动自动合并）。 */
export function createConfigValueUndoCommand({
  configRegistry,
  domain,
  keyPath,
  beforeValue,
  afterValue,
  label = null,
  timestampMs,
}) {
  const initialValue = structuredClone(beforeValue);
  let latestValue = structuredClone(afterValue);
  const applyConfigValue = (val) => {
    if (typeof configRegistry.setParam === 'function') configRegistry.setParam(domain, keyPath, val);
    else configRegistry.set?.(domain, keyPath, val);
  };
  return {
    label: label || `修改配置 ${domain}.${keyPath}`,
    mergeKey: `config:${domain}:${keyPath}`,
    timestampMs,
    do() { applyConfigValue(structuredClone(latestValue)); },
    undo() { applyConfigValue(structuredClone(initialValue)); },
    merge(nextCommand) {
      if (nextCommand?._getLatestValue) latestValue = structuredClone(nextCommand._getLatestValue());
    },
    _getLatestValue: () => latestValue,
  };
}

/** 6. 构造 SFC 渲染管线特性开关命令。 */
export function createPipelineFeatureToggleUndoCommand({
  label,
  featureId,
  beforeEnabled,
  afterEnabled,
  applyFeatureEnabled,
  timestampMs,
}) {
  const initialEnabled = Boolean(beforeEnabled);
  const nextEnabled = Boolean(afterEnabled);
  return {
    label: label || `${nextEnabled ? '开启' : '关闭'} ${featureId}`,
    mergeKey: null,
    timestampMs,
    do() { applyFeatureEnabled(featureId, nextEnabled, 'do'); },
    undo() { applyFeatureEnabled(featureId, initialEnabled, 'undo'); },
  };
}
