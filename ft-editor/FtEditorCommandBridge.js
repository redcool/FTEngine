// FtEditorCommandBridge.js — FTEditor v2.0 Stage 1 无头/半自动统一命令桥（window.__ftEditor）。
// 完整提供工单要求全部 13 项标准 API：
//   dispatch(cmd) / setLayout(preset) / loadScenes(manifestOrIds) / select(id) / focus(id) /
//   seek(t) / setCameraPreset(name) / setGizmos(visible) / getDiagnostics() / save(kind, relPath) /
//   play() / stop() / applyPlayObjectToEdit(id)

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import { applyGizmoAxisDragDelta } from './GizmoAxisPicker.js';

/**
 * 创建并可挂载至 window.__ftEditor 的统一命令桥（人类与 Agent 共用同一套 Undo/Redo 命令流）。
 */
export function createFtEditorCommandBridge({
  layoutManager,
  worldManager,
  outlinerState,
  playSessionManager,
  timelineState = null,
  dayTimeSystem = null,
  dayTimeEditorState = null,
  skySystem = null,
  weatherSystem = null,
  audioInspectorState = null,
  vfxEditorState = null,
  aiNavState = null,
  charAnimState = null,
  worldToolsState = null,
  physicsDebugState = null,
  commandStack = null,
  saveBridge = null,
  contextRegistry = null,
  viewportCallbacks = {},
  attachToWindow = false,
} = {}) {
  let selectedEntityId = null;
  let activeCameraPreset = 'perspective';
  let lastSavedResult = null;
  const dispatchHistory = [];

  function setLayout(preset) {
    if (!layoutManager) return null;
    const next = layoutManager.setPreset(preset);
    if (typeof viewportCallbacks.onLayoutChanged === 'function') viewportCallbacks.onLayoutChanged(next);
    return next;
  }

  function loadScenes(manifestOrIds, sceneDataLookup = {}) {
    if (!worldManager) return null;
    if (manifestOrIds && typeof manifestOrIds === 'object' && !Array.isArray(manifestOrIds)) {
      const summary = worldManager.loadManifest(manifestOrIds, sceneDataLookup);
      if (outlinerState) {
        for (const ent of worldManager.getAllEntities()) {
          outlinerState.registerEntity(ent);
        }
      }
      if (typeof viewportCallbacks.onScenesChanged === 'function') viewportCallbacks.onScenesChanged(summary);
      return summary;
    }
    if (Array.isArray(manifestOrIds)) {
      for (const sc of worldManager.loadedScenes.values()) {
        sc.visible = manifestOrIds.includes(sc.meta.id);
      }
      const summary = worldManager.getWorldSummary();
      if (typeof viewportCallbacks.onScenesChanged === 'function') viewportCallbacks.onScenesChanged(summary);
      return summary;
    }
    return worldManager.getWorldSummary();
  }

  function select(id) {
    if (id === null || id === undefined) {
      selectedEntityId = null;
      if (typeof viewportCallbacks.onSelectionChanged === 'function') viewportCallbacks.onSelectionChanged(null);
      return { selected: null, contextActions: [] };
    }
    const targetId = String(id);
    if (outlinerState && !outlinerState.canSelectEntity(targetId)) {
      return { selected: selectedEntityId, blocked: true, reason: 'locked_or_hidden' };
    }
    selectedEntityId = targetId;
    const found = worldManager ? worldManager.findEntity(targetId) : null;
    const entity = found?.entity || outlinerState?.entities.get(targetId) || null;
    const contextActions = contextRegistry && entity ? contextRegistry.resolveActionsForEntity(entity) : [];
    if (typeof viewportCallbacks.onSelectionChanged === 'function') {
      viewportCallbacks.onSelectionChanged(entity, contextActions);
    }
    return { selected: selectedEntityId, entity, contextActions };
  }

  function focus(id = selectedEntityId) {
    const targetId = id ? String(id) : selectedEntityId;
    if (!targetId) return { focused: false };
    const found = worldManager ? worldManager.findEntity(targetId) : null;
    if (typeof viewportCallbacks.onFocusEntity === 'function') {
      viewportCallbacks.onFocusEntity(found?.entity || { id: targetId });
    }
    return { focused: true, entityId: targetId };
  }

  function seek(timeSec, opts = { fireEvents: false }) {
    if (!timelineState?.player) return { seeked: false, currentTime: 0 };
    timelineState.player.seek(Number(timeSec) || 0, opts);
    if (typeof viewportCallbacks.onAnimationSeek === 'function') {
      viewportCallbacks.onAnimationSeek(timelineState.player.getState());
    }
    return { seeked: true, ...timelineState.player.getState() };
  }

  function setCameraPreset(name = 'perspective') {
    activeCameraPreset = String(name || 'perspective');
    if (typeof viewportCallbacks.onCameraPreset === 'function') {
      viewportCallbacks.onCameraPreset(activeCameraPreset);
    }
    return { cameraPreset: activeCameraPreset };
  }

  function setGizmos(visibleOrPatch) {
    if (!layoutManager) return null;
    const next = layoutManager.setGizmoToggles(visibleOrPatch);
    if (typeof viewportCallbacks.onGizmosChanged === 'function') viewportCallbacks.onGizmosChanged(next);
    return next;
  }

  function play() {
    if (!playSessionManager) return { entered: false };
    const res = playSessionManager.enterPlay();
    if (timelineState?.player) timelineState.player.play();
    if (typeof viewportCallbacks.onPlayStateChanged === 'function') viewportCallbacks.onPlayStateChanged(true, res);
    return res;
  }

  function stop() {
    if (!playSessionManager) return { exited: false };
    if (timelineState?.player) timelineState.player.pause();
    const res = playSessionManager.exitPlay();
    if (typeof viewportCallbacks.onPlayStateChanged === 'function') viewportCallbacks.onPlayStateChanged(false, res);
    return res;
  }

  function applyPlayObjectToEdit(id = selectedEntityId, explicitState = null) {
    if (!playSessionManager) return { marked: false };
    const targetId = id ? String(id) : selectedEntityId;
    const res = playSessionManager.applyPlayObjectToEdit(targetId, explicitState);
    if (typeof viewportCallbacks.onApplyMarked === 'function') viewportCallbacks.onApplyMarked(res);
    return res;
  }

  function setTimeOfDay(hours0to24) {
    if (!dayTimeSystem) return null;
    const frame = dayTimeSystem.setTimeOfDay(hours0to24);
    if (typeof viewportCallbacks.onDayTimeChanged === 'function') viewportCallbacks.onDayTimeChanged(frame);
    return frame;
  }

  function jumpDayTimeAnchor(anchorId) {
    if (!dayTimeSystem) return null;
    const frame = dayTimeSystem.jumpToAnchor(anchorId);
    if (typeof viewportCallbacks.onDayTimeChanged === 'function') viewportCallbacks.onDayTimeChanged(frame);
    return frame;
  }

  function setWeather(stateName, opts = { instant: true }) {
    if (!weatherSystem) return null;
    const frame = weatherSystem.setWeather(stateName, opts);
    if (typeof viewportCallbacks.onWeatherChanged === 'function') viewportCallbacks.onWeatherChanged(frame);
    return frame;
  }

  function triggerThunder() {
    if (!weatherSystem) return null;
    const pulse = weatherSystem.triggerThunder();
    if (typeof viewportCallbacks.onWeatherChanged === 'function') {
      viewportCallbacks.onWeatherChanged(weatherSystem.getFrameState());
    }
    return pulse;
  }

  function inspectAudioCue(entityIdOrCue) {
    if (!audioInspectorState) return null;
    let entity = null;
    if (typeof entityIdOrCue === 'string') {
      select(entityIdOrCue);
      entity = worldManager?.findEntity(entityIdOrCue)?.entity || outlinerState?.entities.get(entityIdOrCue) || null;
      if (entity?.components?.audio) audioInspectorState.setCue(entity.components.audio);
    } else if (entityIdOrCue && typeof entityIdOrCue === 'object') {
      audioInspectorState.setCue(entityIdOrCue);
    }
    const gizmo = audioInspectorState.buildGizmoForEntity(entity || { id: selectedEntityId || 'audio_preview' });
    if (typeof viewportCallbacks.onAudioCueInspected === 'function') {
      viewportCallbacks.onAudioCueInspected(audioInspectorState.getCue(), gizmo);
    }
    return { inlineOnly: true, cue: audioInspectorState.getCue(), gizmo };
  }

  function loadVfxRecipe(recipeOrId) {
    if (!vfxEditorState) return null;
    const rec = vfxEditorState.loadRecipe(recipeOrId);
    if (typeof viewportCallbacks.onVfxChanged === 'function') viewportCallbacks.onVfxChanged(rec);
    return rec;
  }

  function burstVfx(count = null) {
    if (!vfxEditorState) return null;
    const spawned = vfxEditorState.triggerBurst(count);
    const diag = vfxEditorState.vfxSystem.getDiagnostics();
    if (typeof viewportCallbacks.onVfxChanged === 'function') viewportCallbacks.onVfxChanged(diag);
    return { spawned, diagnostics: diag };
  }

  function setNavFloorOverlay(floorId, opts = {}) {
    if (!aiNavState) return null;
    const snap = aiNavState.setFloorOverlay(floorId, opts);
    if (typeof viewportCallbacks.onNavOverlayChanged === 'function') viewportCallbacks.onNavOverlayChanged(snap);
    return snap;
  }

  function testAStarPath(start, end) {
    if (!aiNavState) return null;
    const res = aiNavState.testAStarPath(start, end);
    if (typeof viewportCallbacks.onNavOverlayChanged === 'function') viewportCallbacks.onNavOverlayChanged(aiNavState.getOverlaySnapshot());
    return res;
  }

  function trimCharacterAnim(trimStartSec, trimEndSec, opts = {}) {
    if (!charAnimState) return null;
    const st = charAnimState.setTrimRange(trimStartSec, trimEndSec, opts);
    if (typeof viewportCallbacks.onCharAnimChanged === 'function') viewportCallbacks.onCharAnimChanged(st);
    return st;
  }

  function selectAssetPalette(assetId, opts = {}) {
    if (!worldToolsState) return null;
    if (opts.noCommercialMode !== undefined) {
      worldToolsState.setNoCommercialMode(opts.noCommercialMode);
    }
    const asset = worldToolsState.selectAsset(assetId);
    const instantiated = opts.instantiate ? worldToolsState.instantiateSelectedAsset({ position: opts.position, assetId }) : null;
    if (typeof viewportCallbacks.onAssetPaletteChanged === 'function') viewportCallbacks.onAssetPaletteChanged({ asset, instantiated });
    return { asset, instantiated };
  }

  function inspectMaterial(patch = {}) {
    if (!worldToolsState) return null;
    const res = worldToolsState.inspectMaterial(patch);
    if (typeof viewportCallbacks.onMaterialInspected === 'function') viewportCallbacks.onMaterialInspected(res);
    return res;
  }

  function setSkyCloudParams(patch = {}) {
    let updated = null;
    if (dayTimeEditorState && typeof dayTimeEditorState.setSkyCloudParams === 'function') {
      updated = dayTimeEditorState.setSkyCloudParams(patch);
    } else if (skySystem && typeof skySystem.applySkyAndCloudsPreset === 'function') {
      skySystem.applySkyAndCloudsPreset(patch);
      updated = skySystem.getUniformSnapshot();
    }
    if (typeof viewportCallbacks.onSkyCloudChanged === 'function') viewportCallbacks.onSkyCloudChanged(updated);
    return updated;
  }

  function placeEnvironmentProbe(spec = {}) {
    if (!worldToolsState || typeof worldToolsState.placeEnvironmentProbe !== 'function') return null;
    const gizmo = worldToolsState.placeEnvironmentProbe(spec);
    if (typeof viewportCallbacks.onEnvironmentProbeChanged === 'function') viewportCallbacks.onEnvironmentProbeChanged(gizmo);
    return gizmo;
  }

  function bakeEnvironmentProbe(probeId = null) {
    if (!worldToolsState || typeof worldToolsState.bakeEnvironmentProbe !== 'function') return null;
    const report = worldToolsState.bakeEnvironmentProbe(probeId);
    if (typeof viewportCallbacks.onEnvironmentProbeBaked === 'function') viewportCallbacks.onEnvironmentProbeBaked(report);
    return report;
  }

  function setShMode(mode) {
    if (!worldToolsState || typeof worldToolsState.setShMode !== 'function') return null;
    const next = worldToolsState.setShMode(mode);
    if (typeof viewportCallbacks.onShModeChanged === 'function') viewportCallbacks.onShModeChanged(next);
    return next;
  }

  function setFogAlgorithm(algorithm) {
    if (!worldToolsState || typeof worldToolsState.setFogAlgorithm !== 'function') return null;
    const next = worldToolsState.setFogAlgorithm(algorithm);
    if (typeof viewportCallbacks.onFogAlgorithmChanged === 'function') viewportCallbacks.onFogAlgorithmChanged(next);
    return next;
  }

  /**
   * Phase H1：编程式沿 Gizmo 轴拖拽选中物体（自动合并进 commandStack 支持 Undo/Redo）。
   */
  function dragGizmoAxis(axis, delta, options = {}) {
    const targetId = options.entityId || selectedEntityId;
    const mode = options.mode || GIZMO_MODES.TRANSLATE;
    const space = options.space || GIZMO_SPACES.WORLD;
    const snapEnabled = Boolean(options.snapEnabled);

    let entity = null;
    if (worldManager && targetId) {
      const all = worldManager.getAllEntities();
      entity = all.find((e) => e.id === targetId) || null;
    }
    if (!entity && typeof viewportCallbacks.getSelectedEntity === 'function') {
      entity = viewportCallbacks.getSelectedEntity(targetId);
    }
    if (!entity) {
      return { applied: false, reason: 'no_selected_entity', axis, delta };
    }

    const beforeTransform = structuredClone(entity.transform || {
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    });
    const afterTransform = applyGizmoAxisDragDelta({
      startTransform: beforeTransform,
      mode,
      handle: axis,
      delta,
      planeOffset: options.planeOffset || null,
      space,
      snapEnabled,
      gridStepMeters: options.gridStepMeters,
      angleStepDegrees: options.angleStepDegrees,
      scaleStep: options.scaleStep,
    });

    const applyTransform = (nextT) => {
      entity.transform = structuredClone(nextT);
      if (typeof viewportCallbacks.onEntityTransformChanged === 'function') {
        viewportCallbacks.onEntityTransformChanged(entity.id, entity.transform, { axis, mode, space });
      }
    };

    if (commandStack && typeof commandStack.execute === 'function') {
      commandStack.execute({
        label: `Gizmo ${mode}(${axis}) ${entity.id}`,
        do: () => applyTransform(afterTransform),
        undo: () => applyTransform(beforeTransform),
      });
    } else {
      applyTransform(afterTransform);
    }

    return {
      applied: true,
      entityId: entity.id,
      axis,
      mode,
      space,
      beforeTransform,
      afterTransform: structuredClone(entity.transform),
    };
  }

  async function save(kind = 'scene', relPath = null) {
    if (!saveBridge) return { saved: false, reason: 'no_save_bridge' };
    let targetPath = relPath;
    let content = null;

    if (kind === 'animation' && timelineState) {
      targetPath = targetPath || 'content/data/animations/active.anim.json';
      content = timelineState.exportJson();
    } else if (kind === 'daytime' && dayTimeSystem) {
      const id = dayTimeSystem.getFrameState().activePresetId;
      targetPath = targetPath || `content/data/daytime/${id}.daytime.json`;
      content = dayTimeSystem.exportActivePresetJson();
    } else if (kind === 'weather' && weatherSystem) {
      const id = weatherSystem.config.weatherSetId || 'wasteland_weather';
      targetPath = targetPath || `content/data/weather/${id}.weather.json`;
      content = weatherSystem.exportPresetJson();
    } else if (kind === 'audio' && audioInspectorState) {
      const cue = audioInspectorState.getCue();
      targetPath = targetPath || `content/data/audio/${cue.cueId}.audio.json`;
      content = JSON.stringify(cue, null, 2);
    } else if (kind === 'vfx' && vfxEditorState) {
      const rec = vfxEditorState.getActiveRecipe();
      targetPath = targetPath || `content/data/vfx/${rec.recipeId}.vfx.json`;
      content = vfxEditorState.exportJson();
    } else if (kind === 'material' && worldToolsState) {
      const mat = worldToolsState.getWorldToolsSnapshot().material;
      targetPath = targetPath || `content/data/materials/${mat.materialId}.mat.json`;
      content = worldToolsState.exportMaterialJson();
    } else if (kind === 'layout' && layoutManager) {
      targetPath = targetPath || `content/data/editor-layouts/${layoutManager.getState().preset}.layout.json`;
      content = layoutManager.exportLayoutJson();
    } else if (kind === 'world' && worldManager?.manifest) {
      targetPath = targetPath || `content/data/worlds/${worldManager.manifest.worldId}.world.json`;
      content = JSON.stringify(worldManager.manifest, null, 2);
    } else if (kind === 'scene' && worldManager?.activeSceneId) {
      const scId = worldManager.activeSceneId;
      const scObj = worldManager.exportSceneObject(scId, outlinerState ? outlinerState.serializeForScene(scId).folders : null);
      targetPath = targetPath || scObj.path || `content/data/scenes/${scId}.scene.json`;
      content = JSON.stringify(scObj, null, 2);
    } else {
      throw new Error(`无法序列化保存类型: ${kind}`);
    }

    lastSavedResult = await saveBridge.saveDocument({ targetPath, content, kind });
    if (kind === 'scene' && worldManager?.activeSceneId && lastSavedResult.saved) {
      worldManager.markSceneSaved(worldManager.activeSceneId);
    }
    return lastSavedResult;
  }

  /**
   * 统一命令分发入口（Agent 与脚本通过纯 JSON 命令驱动全部编辑器功能）。
   */
  function dispatch(cmd = {}) {
    if (!cmd || typeof cmd.type !== 'string') {
      throw new Error('dispatch(cmd) 需要包含字符串字段 type');
    }
    dispatchHistory.push({ type: cmd.type, atMs: Date.now() });
    switch (cmd.type) {
      case 'setLayout':
        return setLayout(cmd.preset);
      case 'loadScenes':
        return loadScenes(cmd.manifest || cmd.sceneIds, cmd.sceneDataLookup);
      case 'setActiveScene':
        return worldManager ? { activeSceneId: worldManager.setActiveScene(cmd.sceneId) } : null;
      case 'select':
        return select(cmd.id);
      case 'focus':
        return focus(cmd.id);
      case 'seek':
        return seek(cmd.time, { fireEvents: Boolean(cmd.fireEvents) });
      case 'setCameraPreset':
        return setCameraPreset(cmd.preset || cmd.name);
      case 'setGizmos':
        return setGizmos(cmd.visible !== undefined ? cmd.visible : cmd.toggles);
      case 'moveToFolder':
        return outlinerState ? outlinerState.moveEntityToFolder(cmd.entityId, cmd.folderId ?? null) : null;
      case 'play':
        return play();
      case 'stop':
        return stop();
      case 'applyPlayObjectToEdit':
        return applyPlayObjectToEdit(cmd.id, cmd.state ?? null);
      case 'setTimeOfDay':
        return setTimeOfDay(cmd.hour ?? cmd.hours);
      case 'jumpDayTimeAnchor':
        return jumpDayTimeAnchor(cmd.anchor ?? cmd.anchorId);
      case 'setWeather':
        return setWeather(cmd.state ?? cmd.weatherState, { instant: cmd.instant !== false });
      case 'triggerThunder':
        return triggerThunder();
      case 'inspectAudioCue':
        return inspectAudioCue(cmd.entityId ?? cmd.cue);
      case 'loadVfxRecipe':
        return loadVfxRecipe(cmd.recipe ?? cmd.recipeId);
      case 'burstVfx':
        return burstVfx(cmd.count ?? null);
      case 'setNavFloorOverlay':
        return setNavFloorOverlay(cmd.floorId, { showAll: Boolean(cmd.showAll) });
      case 'testAStarPath':
        return testAStarPath(cmd.start, cmd.end);
      case 'trimCharacterAnim':
        return trimCharacterAnim(cmd.trimStartSec, cmd.trimEndSec, cmd);
      case 'selectAssetPalette':
        return selectAssetPalette(cmd.assetId, cmd);
      case 'inspectMaterial':
        return inspectMaterial(cmd.patch ?? cmd);
      case 'setSkyCloudParams':
        return setSkyCloudParams(cmd.patch ?? cmd);
      case 'placeEnvironmentProbe':
        return placeEnvironmentProbe(cmd.spec ?? cmd);
      case 'bakeEnvironmentProbe':
        return bakeEnvironmentProbe(cmd.probeId ?? null);
      case 'setShMode':
        return setShMode(cmd.mode ?? cmd.shMode);
      case 'setFogAlgorithm':
        return setFogAlgorithm(cmd.algorithm ?? cmd.fogAlgorithm);
      case 'dragGizmoAxis':
        return dragGizmoAxis(cmd.axis ?? cmd.handle, cmd.delta, cmd);
      case 'setPhysicsDebugOverlay':
        return setPhysicsDebugOverlay(cmd.toggles ?? cmd.enabled ?? cmd);
      case 'getPhysicsDebugStats':
        return getPhysicsDebugStats();
      case 'undo':
        return commandStack ? commandStack.undo() : { undone: false };
      case 'redo':
        return commandStack ? commandStack.redo() : { redone: false };
      case 'save':
        return save(cmd.kind, cmd.relPath);
      default:
        throw new Error(`未知 FTEditor 命令类型: ${cmd.type}`);
    }
  }

  function setPhysicsDebugOverlay(togglesOrBool) {
    if (!physicsDebugState) return { enabled: false, reason: 'physicsDebugState_not_attached' };
    const next = physicsDebugState.setToggles(togglesOrBool);
    if (typeof viewportCallbacks.onPhysicsDebugChanged === 'function') {
      viewportCallbacks.onPhysicsDebugChanged(next);
    }
    return next;
  }

  function getPhysicsDebugStats() {
    if (!physicsDebugState) return null;
    return physicsDebugState.getStats();
  }

  function getDiagnostics(viewportWidthPx = 1280, viewportHeightPx = 800) {
    const layoutMetrics = layoutManager ? layoutManager.getMetrics(viewportWidthPx, viewportHeightPx) : null;
    return {
      layoutPreset: layoutManager ? layoutManager.getState().preset : 'human',
      layoutMetrics,
      selectedEntityId,
      activeCameraPreset,
      world: worldManager ? worldManager.getWorldSummary() : null,
      playSession: playSessionManager ? playSessionManager.getState() : null,
      animation: timelineState?.player ? timelineState.player.getDiagnostics() : null,
      dayTime: dayTimeSystem ? dayTimeSystem.getDiagnostics() : null,
      weather: weatherSystem ? weatherSystem.getDiagnostics() : null,
      audioCue: audioInspectorState ? audioInspectorState.getCue() : null,
      vfx: vfxEditorState ? vfxEditorState.vfxSystem.getDiagnostics() : null,
      aiNav: aiNavState ? { activeFloorId: aiNavState.getOverlaySnapshot().activeFloorId, lastAStarResult: aiNavState.getOverlaySnapshot().lastAStarResult } : null,
      charAnim: charAnimState ? charAnimState.getState().clip : null,
      worldTools: worldToolsState ? worldToolsState.getWorldToolsSnapshot() : null,
      physicsDebug: physicsDebugState ? physicsDebugState.getStats() : null,
      undoSummary: commandStack ? commandStack.getHistorySummary() : null,
      dispatchCount: dispatchHistory.length,
      lastSavedPath: lastSavedResult?.path || null,
    };
  }

  const bridgeApi = {
    dispatch,
    setLayout,
    loadScenes,
    select,
    focus,
    seek,
    setCameraPreset,
    setGizmos,
    getDiagnostics,
    save,
    play,
    stop,
    applyPlayObjectToEdit,
    setTimeOfDay,
    jumpDayTimeAnchor,
    setWeather,
    triggerThunder,
    inspectAudioCue,
    loadVfxRecipe,
    burstVfx,
    setNavFloorOverlay,
    testAStarPath,
    trimCharacterAnim,
    selectAssetPalette,
    inspectMaterial,
    setSkyCloudParams,
    placeEnvironmentProbe,
    bakeEnvironmentProbe,
    setShMode,
    setFogAlgorithm,
    dragGizmoAxis,
    setPhysicsDebugOverlay,
    getPhysicsDebugStats,
  };

  if (attachToWindow && typeof globalThis.window !== 'undefined') {
    globalThis.window.__ftEditor = bridgeApi;
  }

  return bridgeApi;
}
