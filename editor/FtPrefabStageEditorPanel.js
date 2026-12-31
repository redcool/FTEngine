// FtPrefabStageEditorPanel.js — Unity/UE 级嵌套 Prefab 隔离舞台与 Override 覆写对比面板（FtPanelFrame · <=300L · 0 innerHTML · 0 Emoji · 4 轮 +0/+0）。
// 顶部：面包屑导航 + 返回主场景 + 自动保存；中部：宋韵天青垂直覆写导引条 (2px solid var(--ft-accent-hi)) + 原值→覆写值 + Apply/Revert；底部：全部应用/还原。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';
import { FT_PREFAB_OVERRIDE_KINDS, createFtPrefabOverrideController } from './FtPrefabOverrideDiffModel.js';

const STYLE_ID = 'ft-prefab-stage-editor-panel-v1-style';

function formatOverrideValue(value) {
  if (value === null || value === undefined) return '无';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(Number(value.toFixed(3)));
  if (typeof value === 'string') return value.length > 26 ? `${value.slice(0, 23)}...` : value;
  if (Array.isArray(value)) return `[${value.map((v) => (typeof v === 'number' ? Number(v.toFixed(2)) : String(v))).join(', ')}]`;
  if (value && typeof value === 'object' && value.type) return `组件 ${value.type}`;
  try {
    const serialized = JSON.stringify(value);
    return serialized.length > 30 ? `${serialized.slice(0, 27)}...` : serialized;
  } catch (err) {
    return String(err?.name || 'Object');
  }
}

function getKindMeta(kind) {
  if (kind === FT_PREFAB_OVERRIDE_KINDS.ADDED_COMPONENT) return { tag: '新增组件', cls: 'is-added' };
  if (kind === FT_PREFAB_OVERRIDE_KINDS.REMOVED_COMPONENT) return { tag: '移除组件', cls: 'is-removed' };
  return { tag: '覆写属性', cls: 'is-modified' };
}

function collectNestedChildPrefabs(stageRootGo) {
  const results = [];
  if (!stageRootGo || stageRootGo.isDestroyed) return results;
  const rootPrefabId = stageRootGo.prefabLink?.prefabId || null;
  const stack = [...(stageRootGo.transform?.children || [])].reverse();
  const seen = new Set();
  while (stack.length > 0) {
    const childGo = stack.pop()?.gameObject;
    if (!childGo || childGo.isDestroyed || seen.has(childGo.id)) continue;
    seen.add(childGo.id);
    if (childGo.prefabLink?.prefabId && childGo.prefabLink.prefabId !== rootPrefabId && childGo.prefabLink.localNodeId === 'root') {
      results.push(childGo);
    } else if (childGo.transform?.children?.length) {
      for (let i = childGo.transform.children.length - 1; i >= 0; i -= 1) stack.push(childGo.transform.children[i]);
    }
  }
  return results;
}

function injectPrefabStageStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = `.ft-pframe.ft-prefab-stage-win{top:52px;right:12px;width:392px;max-height:calc(100vh - 96px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}
.ft-pframe.ft-prefab-stage-win.open{display:flex;}
.ft-pf-wrap{display:flex;flex-direction:column;gap:8px;padding:8px 9px;min-height:0;flex:1;}
.ft-pf-stage-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-focus,rgba(90,143,163,.42));}
.ft-pf-crumbs{display:flex;align-items:center;flex-wrap:wrap;gap:3px;min-width:0;flex:1;}
.ft-pf-crumb{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);font-size:11px;cursor:pointer;}
.ft-pf-crumb:hover{background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);}
.ft-pf-crumb.active{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.55));color:var(--ft-accent-hi,#72A6B9);font-weight:600;}
.ft-pf-sep{color:var(--ft-text-3,#6D6A63);font-size:11px;}
.ft-pf-toolbar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}
.ft-pf-tb-grp{display:inline-flex;align-items:center;gap:6px;}
.ft-pf-btn{height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;transition:background .12s,border-color .12s;}
.ft-pf-btn:hover:not(:disabled){background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);}.ft-pf-btn:disabled{opacity:.4;cursor:not-allowed;}
.ft-pf-btn.primary{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-accent-hi,#72A6B9);color:var(--ft-text-1,#DED9CE);font-weight:600;}
.ft-pf-btn.warn:hover:not(:disabled){border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-pf-autosave{display:inline-flex;align-items:center;gap:5px;font-size:10.8px;color:var(--ft-text-2,#9A968D);cursor:pointer;}
.ft-pf-sw{width:30px;height:16px;border-radius:99px;border:1px solid var(--ft-border,rgba(222,217,206,.2));background:var(--ft-bg-0,#111214);position:relative;cursor:pointer;padding:0;}
.ft-pf-sw::after{content:"";position:absolute;top:2px;left:2px;width:10px;height:10px;border-radius:99px;background:var(--ft-text-2,#9A968D);transition:transform .14s,background .14s;}
.ft-pf-sw.on{background:var(--ft-accent-bg,rgba(90,143,163,.26));border-color:var(--ft-accent-hi,#72A6B9);}.ft-pf-sw.on::after{transform:translateX(14px);background:var(--ft-accent-hi,#72A6B9);}
.ft-pf-nested{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:5px 7px;border-radius:5px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font-size:10.6px;color:var(--ft-text-2,#9A968D);}
.ft-pf-list{display:flex;flex-direction:column;gap:6px;overflow-y:auto;flex:1;min-height:110px;max-height:360px;padding-right:2px;}
.ft-pf-row{display:flex;flex-direction:column;gap:4px;padding:6px 8px 6px 9px;border-radius:5px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));border-left:2px solid var(--ft-accent-hi,#72A6B9);}
.ft-pf-row-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;}
.ft-pf-path{font-size:11px;font-weight:600;color:var(--ft-text-1,#DED9CE);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-pf-tag{padding:1px 5px;border-radius:4px;font:600 9.6px ui-monospace,Consolas,monospace;background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-accent-hi,#72A6B9);flex-shrink:0;}
.ft-pf-tag.is-added{background:var(--ft-play-bg,rgba(90,148,120,.2));color:var(--ft-play,#5A9478);}.ft-pf-tag.is-removed{background:rgba(182,91,82,.2);color:var(--ft-danger,#B65B52);}
.ft-pf-diff{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}
.ft-pf-vals{font:10.6px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;gap:5px;font-variant-numeric:tabular-nums;}
.ft-pf-new{color:var(--ft-accent-hi,#72A6B9);font-weight:600;}.ft-pf-acts{display:inline-flex;align-items:center;gap:4px;}
.ft-pf-mini{height:20px;padding:0 6px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:10.2px;cursor:pointer;}
.ft-pf-mini:hover{border-color:var(--ft-accent-hi,#72A6B9);color:var(--ft-accent-hi,#72A6B9);}.ft-pf-mini.revert:hover{border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-pf-empty{display:flex;align-items:center;justify-content:center;gap:6px;padding:18px 10px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px dashed var(--ft-border,rgba(222,217,206,.16));color:var(--ft-text-2,#9A968D);font-size:11.2px;}
.ft-pf-footer{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:6px;border-top:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}`;
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

/** 创建统一 FtPanelFrame 风格的 Unity/UE 级嵌套 Prefab 隔离舞台编辑器（4 轮 +0/+0，0 innerHTML，0 Emoji）。 */
export function createFtPrefabStageEditorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, world = null, prefabLibrary = null, registry = null, overrideController = null,
  panelId = 'ft_prefab_stage_editor', title = 'Prefab 隔离舞台',
  initiallyOpen = false, initialAutoSave = true, mainSceneLabel = '主场景',
  onOpenChange = null, onStageChange = null, onOverridesChanged = null, onAutoSave = null,
} = {}) {
  const controller = overrideController || createFtPrefabOverrideController({ world, prefabLibrary, registry });
  let openState = Boolean(initiallyOpen), autoSave = Boolean(initialAutoSave), disposed = false;
  let stageRootGo = null, focusedGo = null, currentOverrides = [];
  let frame = null, bodyWrap = null, crumbHost = null, toolbarHost = null, nestedHost = null, listHost = null, footerHost = null, unsubscribeTheme = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);
  const getActiveTarget = () => focusedGo || stageRootGo;
  const computeBreadcrumbs = () => controller.buildBreadcrumbs(stageRootGo, getActiveTarget(), mainSceneLabel);

  function getState() {
    const activeTarget = getActiveTarget();
    return {
      open: openState, inPrefabStage: Boolean(activeTarget), autoSave,
      activePrefabId: activeTarget?.prefabLink?.prefabId || null,
      breadcrumbs: computeBreadcrumbs(), overrideCount: currentOverrides.length,
      overrides: currentOverrides, canUndo: controller.canUndo(), canRedo: controller.canRedo(),
    };
  }

  function emitStageSnapshot(reason) {
    const state = getState();
    onStageChange?.({ reason, ...state });
    if (autoSave && ['apply', 'apply_all', 'revert', 'revert_all'].includes(reason)) {
      onAutoSave?.({ reason, prefabId: state.activePrefabId, overrideCount: state.overrideCount });
    }
  }

  function enterPrefabStage(rootGameObject, { focusedGameObject = null } = {}) {
    if (disposed || !rootGameObject) return false;
    stageRootGo = rootGameObject; focusedGo = focusedGameObject || rootGameObject;
    refresh(); emitStageSnapshot('enter_stage'); return true;
  }

  function exitToMainScene() {
    if (disposed) return false;
    stageRootGo = null; focusedGo = null;
    refresh(); emitStageSnapshot('exit_stage'); return true;
  }

  function navigateBreadcrumb(index) {
    const chosen = computeBreadcrumbs()[index];
    if (!chosen) return false;
    if (chosen.kind === 'scene') return exitToMainScene();
    focusedGo = world?.findById?.(chosen.gameObjectId) || stageRootGo;
    refresh(); emitStageSnapshot('navigate_crumb'); return true;
  }

  function executeOverrideAction(actionKind, entry = null) {
    const target = getActiveTarget();
    if (!target) return { ok: false, count: 0 };
    const result = actionKind === 'apply' ? controller.applyPropertyOverride(entry)
      : actionKind === 'revert' ? controller.revertPropertyOverride(entry)
      : actionKind === 'apply_all' ? controller.applyAllOverrides(target)
      : controller.revertAllOverrides(target);
    refresh();
    if (result.ok) { onOverridesChanged?.({ action: actionKind, count: result.count, overrides: currentOverrides }); emitStageSnapshot(actionKind); }
    return result;
  }

  function renderPanelContent() {
    if (disposed || !doc || !crumbHost) return;
    const crumbs = computeBreadcrumbs();
    const activeTarget = getActiveTarget();
    frame?.setBadge?.(activeTarget ? `${currentOverrides.length} 覆写` : '主场景');

    clearDomChildren(crumbHost);
    crumbs.forEach((crumb, idx) => {
      if (idx > 0) crumbHost.appendChild(el('span', { className: 'ft-pf-sep' }, '›'));
      crumbHost.appendChild(el('button', {
        type: 'button', className: idx === crumbs.length - 1 ? 'ft-pf-crumb active' : 'ft-pf-crumb',
        dataset: { ftPrefabCrumb: String(idx), ftPrefabId: crumb.prefabId || 'main_scene' },
        onClick: () => navigateBreadcrumb(idx),
      }, crumb.kind === 'prefab' ? createFtIcon('prefab', { doc, size: 12 }) : null, crumb.label));
    });

    clearDomChildren(toolbarHost);
    const runHistory = (dir) => { controller[dir](); refresh(); onOverridesChanged?.({ action: dir, overrides: currentOverrides }); };
    toolbarHost.append(
      el('div', { className: 'ft-pf-tb-grp' },
        el('button', { type: 'button', className: 'ft-pf-btn', disabled: !activeTarget, dataset: { ftPrefabExitStage: '1' }, onClick: () => exitToMainScene() }, '返回主场景'),
        el('button', { type: 'button', className: 'ft-pf-btn', disabled: !controller.canUndo(), dataset: { ftPrefabUndo: '1' }, onClick: () => runHistory('undo') }, createFtIcon('undo', { doc, size: 12 }), '撤销'),
        el('button', { type: 'button', className: 'ft-pf-btn', disabled: !controller.canRedo(), dataset: { ftPrefabRedo: '1' }, onClick: () => runHistory('redo') }, createFtIcon('redo', { doc, size: 12 }), '重做')),
      el('label', { className: 'ft-pf-autosave' }, '自动保存', el('button', {
        type: 'button', className: autoSave ? 'ft-pf-sw on' : 'ft-pf-sw', 'aria-pressed': String(autoSave),
        'aria-label': '自动保存 Prefab 修改', dataset: { ftPrefabAutosave: '1' },
        onClick: () => { autoSave = !autoSave; renderPanelContent(); emitStageSnapshot('autosave_toggle'); },
      })),
    );

    clearDomChildren(nestedHost);
    const nestedPrefabs = collectNestedChildPrefabs(activeTarget);
    nestedHost.style.display = nestedPrefabs.length > 0 ? 'flex' : 'none';
    if (nestedPrefabs.length > 0) {
      nestedHost.appendChild(el('span', {}, '嵌套子 Prefab:'));
      for (const childGo of nestedPrefabs) {
        const label = prefabLibrary?.getPrefab?.(childGo.prefabLink.prefabId)?.label || childGo.prefabLink.prefabId;
        nestedHost.appendChild(el('button', {
          type: 'button', className: 'ft-pf-mini', dataset: { ftPrefabDrill: childGo.prefabLink.prefabId },
          onClick: () => { focusedGo = childGo; refresh(); emitStageSnapshot('drill_nested'); },
        }, `${label} ›`));
      }
    }

    clearDomChildren(listHost);
    if (!activeTarget) {
      listHost.appendChild(el('div', { className: 'ft-pf-empty', dataset: { ftPrefabEmpty: 'no_stage' } }, createFtIcon('prefab', { doc, size: 14 }), '请先在大纲或场景中选中 Prefab 实例进入隔离舞台'));
    } else if (currentOverrides.length === 0) {
      listHost.appendChild(el('div', { className: 'ft-pf-empty', dataset: { ftPrefabEmpty: 'clean' } }, createFtIcon('check', { doc, size: 14 }), '当前 Prefab 实例与源 CDO 完全一致（0 项覆写）'));
    } else {
      for (const entry of currentOverrides) {
        const meta = getKindMeta(entry.kind);
        const propPath = entry.field ? `${entry.gameObjectName} · ${entry.componentType}.${entry.field}` : `${entry.gameObjectName} · ${entry.componentType}`;
        listHost.appendChild(el('div', {
          className: 'ft-pf-row', dataset: { ftOverrideRow: entry.overrideId, ftOverrideKind: entry.kind, ftOverrideDepth: String(entry.nestingDepth) },
        },
          el('div', { className: 'ft-pf-row-hd' },
            el('span', { className: 'ft-pf-path', title: `${entry.prefabChain.join(' › ')} / ${propPath}` }, `${entry.prefabLabel} / ${propPath}`),
            el('span', { className: `ft-pf-tag ${meta.cls}` }, meta.tag)),
          el('div', { className: 'ft-pf-diff' },
            el('span', { className: 'ft-pf-vals' }, el('span', {}, formatOverrideValue(entry.cdoValue)), el('span', {}, '→'), el('span', { className: 'ft-pf-new' }, formatOverrideValue(entry.instanceValue))),
            el('div', { className: 'ft-pf-acts' },
              el('button', { type: 'button', className: 'ft-pf-mini', dataset: { ftOverrideApply: entry.overrideId }, onClick: () => executeOverrideAction('apply', entry) }, '应用 Apply'),
              el('button', { type: 'button', className: 'ft-pf-mini revert', dataset: { ftOverrideRevert: entry.overrideId }, onClick: () => executeOverrideAction('revert', entry) }, '还原 Revert'))),
        ));
      }
    }

    clearDomChildren(footerHost);
    const hasOverrides = currentOverrides.length > 0;
    footerHost.append(
      el('button', { type: 'button', className: 'ft-pf-btn primary', disabled: !hasOverrides, dataset: { ftOverrideApplyAll: '1' }, onClick: () => executeOverrideAction('apply_all') }, '全部应用 Apply All'),
      el('button', { type: 'button', className: 'ft-pf-btn warn', disabled: !hasOverrides, dataset: { ftOverrideRevertAll: '1' }, onClick: () => executeOverrideAction('revert_all') }, '全部还原 Revert All'),
    );
  }

  function refresh() {
    const activeTarget = getActiveTarget();
    currentOverrides = activeTarget ? controller.computeDiff(activeTarget) : [];
    renderPanelContent();
    return currentOverrides;
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectPrefabStageStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'prefab', badge: '主场景',
      className: 'ft-prefab-stage-win', minWidth: 360, minHeight: 280,
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftPrefabStagePanel = '1';
    bodyWrap = el('div', { className: 'ft-pf-wrap' });
    crumbHost = el('div', { className: 'ft-pf-crumbs', dataset: { ftPrefabBreadcrumbs: '1' } });
    toolbarHost = el('div', { className: 'ft-pf-toolbar' });
    nestedHost = el('div', { className: 'ft-pf-nested', dataset: { ftPrefabNestedBar: '1' } });
    listHost = el('div', { className: 'ft-pf-list', dataset: { ftPrefabOverridesList: '1' } });
    footerHost = el('div', { className: 'ft-pf-footer', dataset: { ftPrefabFooter: '1' } });
    bodyWrap.append(el('div', { className: 'ft-pf-stage-bar' }, crumbHost), toolbarHost, nestedHost, listHost, footerHost);
    frame.body.appendChild(bodyWrap);
    unsubscribeTheme = subscribeFtUiTheme(() => { if (!disposed) renderPanelContent(); });
    syncOpenClass(); refresh();
  }

  return {
    get root() { return frame?.root || null; },
    get frame() { return frame; },
    get controller() { return controller; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); refresh(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); },
    isOpen: () => openState,
    enterPrefabStage, exitToMainScene, navigateBreadcrumb, refresh,
    setAutoSave(flag) { autoSave = Boolean(flag); renderPanelContent(); return autoSave; },
    getAutoSave: () => autoSave,
    applyPropertyOverride: (entry) => executeOverrideAction('apply', entry),
    revertPropertyOverride: (entry) => executeOverrideAction('revert', entry),
    applyAllOverrides: () => executeOverrideAction('apply_all'),
    revertAllOverrides: () => executeOverrideAction('revert_all'),
    undo: () => { const r = controller.undo(); refresh(); return r; },
    redo: () => { const r = controller.redo(); refresh(); return r; },
    getState,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeTheme?.(); unsubscribeTheme = null;
      frame?.dispose?.(); frame = null;
      bodyWrap = null; crumbHost = null; toolbarHost = null; nestedHost = null; listHost = null; footerHost = null;
    },
  };
}
