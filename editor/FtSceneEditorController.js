// FtSceneEditorController.js — 场景编辑器薄控制器：只负责串联独立零件（CommandStack + CommandFactories + UndoHistoryPanel + MenuRegistry + ViewportSession + ConfigRegistry，<=340L）。
// 严格遵循「独立组件做小事 + 控制器串联数据流」架构铁律：零 WebGPU / 零 Three.js 硬耦合，100% Node 可单测。

import { createEditorCommandStack } from './EditorCommandStack.js';
import {
  areTransformsEqual,
  createSceneTransformUndoCommand,
  createDynamicSpawnUndoCommand,
  createInstanceDeleteUndoCommand,
  createLightsSnapshotUndoCommand,
  createConfigValueUndoCommand,
  createPipelineFeatureToggleUndoCommand,
} from './SceneUndoCommandFactories.js';
import { createFtUndoHistoryPanel } from './FtUndoHistoryPanel.js';
import { isTextEditingInputTarget, matchUndoRedoShortcut } from './WorkspaceUndoCommands.js';
import { EDIT_PLAY_MODES } from './FtEditorViewportSession.js';

const MODE_LABELS = Object.freeze({
  translate: '移动',
  rotate: '旋转',
  scale: '缩放',
  universal: '变换',
});

/** 创建统一的场景编辑器薄控制器（统筹撤销/重做、历史面板、快捷键、Edit/Play 隔离、双窗协同与配置监听）。 */
export function createFtSceneEditorController({
  commandStack = null,
  maxHistory = 120,
  mergeWindowMs = 350,
  windowObject = typeof window !== 'undefined' ? window : null,
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null,
  menuRegistry = null,
  viewportSession = null,
  configRegistry = null,
  isCameraFlying = () => false,
  sceneAdapter = {},
} = {}) {
  const stack = commandStack || createEditorCommandStack({ maxHistory, mergeWindowMs });
  const historyPanel = createFtUndoHistoryPanel({
    commandStack: stack,
    container,
    windowManager,
    initiallyOpen: false,
  });

  let isReplayingConfig = false;
  let disposed = false;

  // 1. 接入 Edit/Play 状态隔离：进入 Play 态锁定编辑撤销栈，回到 Edit 态原样解锁
  const syncEditPlayLock = (mode) => {
    const isPlay = mode === EDIT_PLAY_MODES.PLAY;
    stack.setLocked(isPlay, isPlay ? 'Play 态' : '');
  };
  if (viewportSession) syncEditPlayLock(viewportSession.editPlayMode);
  const unsubscribeViewportMode = viewportSession?.onModeChange?.(({ mode }) => syncEditPlayLock(mode));

  // 2. 自动接入 F8 引擎 JSON 配置修改至撤销/重做栈（支持 350ms 滑块连续拖动合并与真实 setParam/getParam 契约）
  const configValueCache = new Map();
  const seedConfigCache = () => {
    if (!configRegistry || typeof configRegistry.getSchemaEntries !== 'function') return;
    for (const domain of (configRegistry.domains || [])) {
      for (const entry of configRegistry.getSchemaEntries(domain)) {
        configValueCache.set(`${domain}:${entry.path}`, structuredClone(entry.value));
      }
    }
  };
  seedConfigCache();

  const unsubscribeConfig = configRegistry?.onChange?.((event) => {
    if (disposed || !event) return;
    const domain = event.domain;
    const keyPath = event.changedPath || event.path;
    if (!domain || !keyPath || keyPath === '*') {
      seedConfigCache();
      return;
    }
    const cacheKey = `${domain}:${keyPath}`;
    const afterValue = typeof configRegistry.getParam === 'function'
      ? configRegistry.getParam(domain, keyPath)
      : event.newValue;
    const beforeValue = configValueCache.has(cacheKey) ? configValueCache.get(cacheKey) : event.oldValue;
    configValueCache.set(cacheKey, structuredClone(afterValue));
    if (isReplayingConfig || stack.isLocked) return;
    if (JSON.stringify(beforeValue) === JSON.stringify(afterValue)) return;
    stack.recordExecuted(createConfigValueUndoCommand({
      configRegistry: {
        setParam(targetDomain, targetPath, value) {
          isReplayingConfig = true;
          try {
            if (typeof configRegistry.setParam === 'function') configRegistry.setParam(targetDomain, targetPath, value);
            else configRegistry.set?.(targetDomain, targetPath, value);
          } finally { isReplayingConfig = false; }
        },
      },
      domain,
      keyPath,
      beforeValue,
      afterValue,
    }));
  });

  function undo() {
    if (stack.isLocked) {
      historyPanel.showToast('Play 运行态已锁定编辑撤销');
      return null;
    }
    const label = stack.undo();
    if (label) historyPanel.showToast(`已撤销：${label}`);
    return label;
  }

  function redo() {
    if (stack.isLocked) {
      historyPanel.showToast('Play 运行态已锁定编辑重做');
      return null;
    }
    const label = stack.redo();
    if (label) historyPanel.showToast(`已重做：${label}`);
    return label;
  }

  /** 提交 Gizmo 拖拽结束事务（点击未移动则自动过滤，不污染历史栈）。 */
  function commitGizmoDrag(selection, beforeTransform, afterTransform, mode = 'translate') {
    if (!selection || areTransformsEqual(beforeTransform, afterTransform)) return false;
    const verb = MODE_LABELS[mode] || '变换';
    const label = `${verb} ${selection.label || `${selection.kind}#${selection.id}`}`;
    stack.recordExecuted(createSceneTransformUndoCommand({
      targetKind: selection.kind,
      targetId: selection.id,
      label,
      beforeTransform,
      afterTransform,
      applyTransform: (kind, id, snap, dir) => sceneAdapter.applyTransform?.(kind, id, snap, dir),
      onSelectTarget: (kind, id) => sceneAdapter.selectTarget?.(kind, id),
    }));
    return true;
  }

  function notifyGizmoDragCancelled() {
    historyPanel.showToast('已取消拖拽并还原位姿');
  }

  /** 执行动态生成物体并记入撤销栈（撤销采用墓碑隐藏，重做原 ID 复活）。 */
  function executeSpawnDynamicInstance(spawnSpec, label = '生成动态物体') {
    const command = createDynamicSpawnUndoCommand({
      label,
      spawnSpec,
      spawnInstance: (spec) => sceneAdapter.spawnDynamicInstance?.(spec) ?? -1,
      setInstanceVisible: (slot, visible, transform) => sceneAdapter.setInstanceVisible?.(slot, visible, transform),
      purgeInstance: (slot) => sceneAdapter.purgeInstance?.(slot),
      onSelectSlot: (slot) => sceneAdapter.selectTarget?.('mesh', slot),
      onClearSelection: (slot) => sceneAdapter.clearSelectionIfMatch?.('mesh', slot),
    });
    stack.execute(command);
    return command.slot;
  }

  /** 执行软删除选中或显式传入的物体/光源/自定义实体（100% 进撤销栈，支持 Ctrl+Z 一键复活）。 */
  function executeDeleteSelected(explicitEntity = null) {
    if (stack.isLocked) {
      historyPanel.showToast('Play 运行态已锁定编辑删除');
      return false;
    }
    const selection = explicitEntity || sceneAdapter.getSelection?.();
    if (!selection) return false;
    if (selection.kind === 'light') {
      const beforeLights = sceneAdapter.getLights?.() || [];
      let index = Number(selection.id);
      if ((!Number.isInteger(index) || index < 0 || index >= beforeLights.length) && selection.lightId != null) {
        index = beforeLights.findIndex((l) => String(l?.id) === String(selection.lightId));
      }
      if (!Number.isInteger(index) || index < 0 || index >= beforeLights.length) return false;
      const afterLights = beforeLights.filter((_, i) => i !== index);
      executeLightsChange(`删除光源 #${index + 1}`, beforeLights, afterLights, index, -1);
      historyPanel.showToast(`已删除 光源 #${index + 1}（Ctrl+Z 可恢复）`);
      return true;
    }
    if (selection.kind === 'mesh') {
      const slotId = Number(selection.id);
      const beforeTransform = {
        position: Array.isArray(selection.position) && selection.position.length >= 3 ? [...selection.position] : [0, 0, 0],
        rotationDeg: Array.isArray(selection.rotationDeg) && selection.rotationDeg.length >= 3 ? [...selection.rotationDeg] : [0, 0, 0],
        scale: Array.isArray(selection.scale) && selection.scale.length >= 3 ? [...selection.scale] : [1, 1, 1],
      };
      stack.execute(createInstanceDeleteUndoCommand({
        slotId, label: `删除 ${selection.label || `物体 #${slotId}`}`, beforeTransform,
        setInstanceVisible: (slot, visible, transform) => sceneAdapter.setInstanceVisible?.(slot, visible, transform),
        purgeInstance: (slot) => sceneAdapter.purgeInstance?.(slot),
        onSelectSlot: (slot) => sceneAdapter.selectTarget?.('mesh', slot),
        onClearSelection: (slot) => sceneAdapter.clearSelectionIfMatch?.('mesh', slot),
      }));
      historyPanel.showToast(`已删除 ${selection.label || `物体 #${slotId}`}（Ctrl+Z 可恢复）`);
      return true;
    }
    if (typeof sceneAdapter.deleteCustomEntity === 'function') return Boolean(sceneAdapter.deleteCustomEntity(selection));
    return false;
  }

  /** 执行动态光源变更（新增点光/聚光、清空光源等）并记入撤销栈。 */
  function executeLightsChange(label, beforeLights, afterLights, beforeSelectedIdx = -1, afterSelectedIdx = -1) {
    stack.execute(createLightsSnapshotUndoCommand({
      label,
      beforeLights,
      afterLights,
      applyLights: (lights, dir) => sceneAdapter.applyLights?.(lights, dir),
      beforeSelectedLightIndex: beforeSelectedIdx,
      afterSelectedLightIndex: afterSelectedIdx,
      selectLight: (idx) => {
        if (idx >= 0) sceneAdapter.selectTarget?.('light', idx);
        else sceneAdapter.clearSelectionIfMatch?.('light', -1);
      },
    }));
  }

  /** 执行 SFC 管线特性开关并记入撤销栈。 */
  function executePipelineFeatureToggle(featureId, label, beforeEnabled, afterEnabled) {
    if (Boolean(beforeEnabled) === Boolean(afterEnabled)) return false;
    stack.execute(createPipelineFeatureToggleUndoCommand({
      featureId,
      label,
      beforeEnabled,
      afterEnabled,
      applyFeatureEnabled: (id, enabled, dir) => sceneAdapter.applyPipelineFeatureEnabled?.(id, enabled, dir),
    }));
    return true;
  }

  function markSaved() { stack.markSaved(); historyPanel.showToast('已标记当前为保存点'); }

  // 3. 零耦合向顶部 FT 菜单栏注册「编辑」分组（严格沿用规范 order 保证跨页菜单顺序 100% 一致）
  if (menuRegistry) {
    menuRegistry.registerGroup({ id: 'edit', label: '编辑', order: 20 });
    menuRegistry.registerItem('edit', {
      id: 'edit_undo',
      label: '撤销',
      shortcut: 'Ctrl+Z',
      order: 10,
      getLabel: () => {
        const s = stack.getHistorySummary();
        return s.lastUndoLabel ? `撤销 · ${s.lastUndoLabel}` : '撤销（无记录）';
      },
      getEnabled: () => stack.canUndo(),
      onAction: () => undo(),
    });
    menuRegistry.registerItem('edit', {
      id: 'edit_redo',
      label: '重做',
      shortcut: 'Ctrl+Y',
      order: 20,
      getLabel: () => {
        const s = stack.getHistorySummary();
        return s.lastRedoLabel ? `重做 · ${s.lastRedoLabel}` : '重做（无记录）';
      },
      getEnabled: () => stack.canRedo(),
      onAction: () => redo(),
    });
    menuRegistry.registerItem('edit', {
      id: 'edit_delete_selected',
      label: '删除选中物体 / 光源',
      shortcut: 'Delete',
      order: 50,
      separatorBefore: true,
      getEnabled: () => !stack.isLocked && Boolean(sceneAdapter.getSelection?.()),
      onAction: () => executeDeleteSelected(),
    });
    menuRegistry.registerItem('edit', {
      id: 'edit_history_menu',
      label: '操作历史',
      order: 60,
      separatorBefore: true,
      enabled: true,
      children: [
        {
          id: 'edit_history_panel',
          label: '操作历史面板',
          shortcut: 'Ctrl+H',
          order: 10,
          enabled: true,
          getChecked: () => historyPanel.isOpen,
          onAction: () => historyPanel.toggle(),
        },
        {
          id: 'edit_clear_history',
          label: '清空操作历史',
          order: 20,
          getEnabled: () => !stack.isLocked && (stack.getHistorySummary().undoCount + stack.getHistorySummary().redoCount) > 0,
          onAction: () => { stack.clear(); historyPanel.showToast('已清空操作历史'); },
        },
      ],
    });
  }

  // 4. 统一全局编辑快捷键（严格豁免文本输入框与右键飞控相机）
  function handleKeyDown(event) {
    if (disposed || !event || isTextEditingInputTarget(event.target) || isCameraFlying()) return;
    const action = matchUndoRedoShortcut(event);
    if (action === 'undo') { event.preventDefault?.(); undo(); return; }
    if (action === 'redo') { event.preventDefault?.(); redo(); return; }
    const mod = Boolean(event.ctrlKey || event.metaKey);
    const key = String(event.key || '').toLowerCase();
    if (mod && !event.altKey && !event.shiftKey && key === 'h') {
      event.preventDefault?.();
      historyPanel.toggle();
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === 's') {
      event.preventDefault?.();
      sceneAdapter.onSaveShortcut?.();
      markSaved();
      return;
    }
    if (!mod && !event.altKey && (event.key === 'Delete' || event.key === 'Backspace')) {
      if (sceneAdapter.getSelection?.()) {
        event.preventDefault?.();
        executeDeleteSelected();
      }
    }
  }
  windowObject?.addEventListener?.('keydown', handleKeyDown);

  return {
    commandStack: stack,
    historyPanel,
    undo,
    redo,
    markSaved,
    commitGizmoDrag,
    notifyGizmoDragCancelled,
    executeSpawnDynamicInstance,
    executeDeleteSelected,
    executeLightsChange,
    executePipelineFeatureToggle,
    showToast: historyPanel.showToast,
    dispose() {
      if (disposed) return;
      disposed = true;
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      unsubscribeViewportMode?.();
      unsubscribeConfig?.();
      historyPanel.dispose();
    },
  };
}
