// V0920DeleteUndoBridge.js — v0920 全 7 类实体（mesh/empty/directional_light/point_light/spot_light/audio/gi_volume）统一删除与新建撤销桥接器（<=260L · 决策 #192）。
// 工程铁律：100% 路由至 commandStack（预留 Wave 2 无缝挂接 FtTransactionService / FtSceneMutationGateway），0 DOM / 0 Three / 0 空 catch / 0 盘符。

export const V0920_UNDO_SUPPORTED_KINDS = Object.freeze([
  'mesh', 'empty', 'directional_light', 'point_light', 'spot_light', 'audio', 'gi_volume',
]);

const cloneAudio = (a) => (a ? { ...a, position: Array.isArray(a.position) ? a.position.slice(0, 3) : [0, 0, 0] } : null);
const cloneGiVol = (g) => (g ? { ...g, position: Array.isArray(g.position) ? g.position.slice(0, 3) : [0, 0, 0], boundsSize: Array.isArray(g.boundsSize) ? g.boundsSize.slice(0, 3) : [24, 14, 24] } : null);
const cloneDir = (d) => (d ? {
  ...d,
  position: Array.isArray(d.position) ? d.position.slice(0, 3) : [0, 12, 0],
  direction: Array.isArray(d.direction) ? d.direction.slice(0, 3) : [0.76, 0.36, 0.54],
  rotationDeg: Array.isArray(d.rotationDeg) ? d.rotationDeg.slice(0, 3) : [-21, 35, 0],
  color: Array.isArray(d.color) ? d.color.slice(0, 3) : [1, 0.9, 0.78],
  shadowColor: Array.isArray(d.shadowColor) ? d.shadowColor.slice(0, 3) : [0, 0, 0],
} : null);

/** 创建 v0920 全 7 类实体统一删除/新建撤销桥接器（Ctrl+Z 原位复活 · Ctrl+Y 重做 · 兼容 Wave 2 FtTransactionService）。 */
export function createV0920DeleteUndoBridge({
  commandStack = null,
  transactionService = null,
  sceneEditorController = null,
  lightStore = null,
  getAudioSources = () => [],
  setAudioSources = null,
  getGiVolumes = () => [],
  setGiVolumes = null,
  getPrimitiveSpawner = () => null,
  getSelection = () => null,
  clearSelection = () => {},
  selectDirectionalLight = () => {},
  selectAudioSourceById = () => {},
  selectGiVolumeById = () => {},
  syncMainLight = () => {},
  syncGiVolumes = () => {},
  refreshOutliner = () => {},
  showToast = () => {},
  onDirectionalRemovedSelection = null,
} = {}) {
  let boundTxService = transactionService || null;

  function runCommand(cmd) {
    if (!cmd) return false;
    if (boundTxService?.isLocked || commandStack?.isLocked) { showToast('Play 运行态已锁定编辑操作'); return false; }
    if (boundTxService && typeof boundTxService.runTransaction === 'function') {
      boundTxService.runTransaction(cmd.label || '场景编辑', (scope) => {
        if (scope && typeof scope.recordOperation === 'function') {
          scope.recordOperation({ label: cmd.label || '场景编辑', doFn: cmd.do, undoFn: cmd.undo });
        } else if (commandStack?.execute) {
          commandStack.execute(cmd);
        } else {
          cmd.do();
        }
      });
    } else if (commandStack?.execute) {
      commandStack.execute(cmd);
    } else {
      cmd.do();
    }
    return true;
  }

  function mutateListRemove(getList, setList, id) {
    const cur = getList() || [];
    if (typeof setList === 'function') setList(cur.filter((x) => String(x?.id) !== String(id)));
    else { const i = cur.findIndex((x) => String(x?.id) === String(id)); if (i >= 0) cur.splice(i, 1); }
  }

  function mutateListInsert(getList, setList, item, atIndex) {
    const cur = getList() || [];
    if (cur.some((x) => String(x?.id) === String(item.id))) return;
    const pos = Number.isInteger(atIndex) ? Math.max(0, Math.min(atIndex, cur.length)) : cur.length;
    if (typeof setList === 'function') { const next = [...cur]; next.splice(pos, 0, item); setList(next); }
    else cur.splice(pos, 0, item);
  }

  /** 1. 删除平行光（完整保留 shadowColor / isPrimarySun / 角度 / 位置，Ctrl+Z 原位复活）。 */
  function deleteDirectionalLightWithUndo(lightId = null) {
    if (!lightStore) return false;
    const raw = (lightId && lightStore.getById?.(lightId)?.type === 'directional')
      ? lightStore.getById(lightId) : lightStore.getPrimaryDirectionalLight?.();
    if (!raw) return false;
    const snap = cloneDir(raw);
    const prevPrimaryIds = (lightStore.listByType?.('directional') || []).filter((l) => l.isPrimarySun).map((l) => l.id);

    return runCommand({
      label: `删除 ${snap.label || 'Directional Light'}`,
      do() {
        lightStore.removeLight?.(snap.id);
        syncMainLight();
        const nextSun = lightStore.resolveActiveSunLight?.() || { exists: false };
        if (typeof onDirectionalRemovedSelection === 'function') onDirectionalRemovedSelection(snap, nextSun);
        else clearSelection(false);
        refreshOutliner();
        showToast(`已删除 ${snap.label || 'Directional Light'}（Ctrl+Z 可恢复）`);
      },
      undo() {
        if (!lightStore.getById?.(snap.id)) lightStore.addLight?.(cloneDir(snap));
        if (prevPrimaryIds.includes(snap.id)) lightStore.setPrimarySunLight?.(snap.id);
        syncMainLight();
        refreshOutliner();
        selectDirectionalLight(snap.id);
        showToast(`已恢复 ${snap.label || 'Directional Light'}`);
      },
    });
  }

  /** 2. 新建平行光（Ctrl+Z 移除，Ctrl+Y 以原 ID 与属性复原）。 */
  function addDirectionalLightWithUndo(patch = {}, createSpec = null) {
    if (!lightStore) return null;
    let createdSnap = null;
    const ok = runCommand({
      label: `新建 ${patch?.label || 'Directional Light'}`,
      do() {
        if (!createdSnap) {
          const spec = typeof createSpec === 'function' ? createSpec(patch) : { type: 'directional', enabled: true, ...patch };
          const added = lightStore.addLight?.(spec);
          if (!added) return;
          createdSnap = cloneDir(added);
        } else if (!lightStore.getById?.(createdSnap.id)) {
          lightStore.addLight?.(cloneDir(createdSnap));
        }
        syncMainLight();
        refreshOutliner();
        if (createdSnap) selectDirectionalLight(createdSnap.id);
      },
      undo() {
        if (!createdSnap) return;
        lightStore.removeLight?.(createdSnap.id);
        syncMainLight();
        const nextSun = lightStore.resolveActiveSunLight?.() || { exists: false };
        if (typeof onDirectionalRemovedSelection === 'function') onDirectionalRemovedSelection(createdSnap, nextSun);
        else clearSelection(false);
        refreshOutliner();
      },
    });
    return ok && createdSnap ? { ...cloneDir(createdSnap), exists: true } : null;
  }

  function makeListUndoHandlers({ getList, setList, cloneFn, defaultLabel, afterSync = null, selectById }) {
    const deleteById = (id) => {
      const list = getList() || [];
      const idx = list.findIndex((x) => String(x?.id) === String(id));
      if (idx < 0) return false;
      const snap = cloneFn(list[idx]);
      return runCommand({
        label: `删除 ${snap.label || defaultLabel}`,
        do() {
          mutateListRemove(getList, setList, snap.id);
          afterSync?.();
          clearSelection(false);
          refreshOutliner();
          showToast(`已删除 ${snap.label || defaultLabel}（Ctrl+Z 可恢复）`);
        },
        undo() {
          mutateListInsert(getList, setList, cloneFn(snap), idx);
          afterSync?.();
          refreshOutliner();
          selectById(snap.id);
          showToast(`已恢复 ${snap.label || defaultLabel}`);
        },
      });
    };
    const addItem = (item) => {
      if (!item || !item.id) return null;
      const snap = cloneFn(item);
      const ok = runCommand({
        label: `新建 ${snap.label || defaultLabel}`,
        do() {
          mutateListInsert(getList, setList, cloneFn(snap), null);
          afterSync?.();
          refreshOutliner();
          selectById(snap.id);
        },
        undo() {
          mutateListRemove(getList, setList, snap.id);
          afterSync?.();
          clearSelection(false);
          refreshOutliner();
        },
      });
      return ok ? cloneFn(snap) : null;
    };
    return { deleteById, addItem };
  }

  const audioOps = makeListUndoHandlers({ getList: getAudioSources, setList: setAudioSources, cloneFn: cloneAudio, defaultLabel: 'AudioSource', selectById: selectAudioSourceById });
  const giOps = makeListUndoHandlers({ getList: getGiVolumes, setList: setGiVolumes, cloneFn: cloneGiVol, defaultLabel: 'GiVolume', afterSync: syncGiVolumes, selectById: selectGiVolumeById });

  /** 统一全 7 类实体删除入口（mesh / empty / directional_light / point_light / spot_light / audio / gi_volume）。 */
  function deleteSceneEntityWithUndo(entity = null) {
    const sel = entity || getSelection();
    if (!sel) return false;
    if (commandStack?.isLocked) { showToast('Play 运行态已锁定编辑删除'); return false; }
    if (sel.kind === 'directional_light') return deleteDirectionalLightWithUndo(sel.id);
    if (sel.kind === 'audio') return audioOps.deleteById(sel.id);
    if (sel.kind === 'gi_volume') return giOps.deleteById(sel.id);
    if (sel.kind === 'empty') return Boolean(getPrimitiveSpawner()?.deleteEmptyNode?.(sel.id));
    if (sel.kind === 'light' || sel.kind === 'point_light' || sel.kind === 'spot_light' || sel.kind === 'mesh') {
      const normalized = (sel.kind === 'point_light' || sel.kind === 'spot_light') ? { ...sel, kind: 'light' } : sel;
      return Boolean(sceneEditorController?.executeDeleteSelected?.(normalized));
    }
    return false;
  }

  return {
    deleteDirectionalLightWithUndo,
    addDirectionalLightWithUndo,
    deleteAudioSourceWithUndo: audioOps.deleteById,
    addAudioSourceWithUndo: audioOps.addItem,
    deleteGiVolumeWithUndo: giOps.deleteById,
    addGiVolumeWithUndo: giOps.addItem,
    deleteSceneEntityWithUndo,
    attachTransactionService(svc) { boundTxService = svc || null; },
    getSupportedEntityTypes: () => [...V0920_UNDO_SUPPORTED_KINDS],
  };
}
