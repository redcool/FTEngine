// InspectorContextRegistry.js — FTEditor v2.0 Stage 1 Inspector 上下文驱动跳转注册表。
// 核心原则：不在顶栏堆砌十几个扁平 Tab；选中物体时按挂载组件自动在 Inspector 渲染直达按钮（Open in XXX Editor ↗），
// 并预留清晰插件注册口供 Stage 2（DayTime/Weather/Audio）与 Stage 3（VFX/AI/Spline）零改码扩展。

/**
 * 创建 Inspector 上下文直达注册表（内置 Stage 1 Prefab / FTAnimation / Story 三项，支持 Stage 2/3 插件注册）。
 */
export function createInspectorContextRegistry({ includeDefaultStage1Actions = true } = {}) {
  const entries = [];

  function registerContextAction(spec) {
    if (!spec || !spec.id || typeof spec.matches !== 'function') {
      throw new Error('registerContextAction 需要 id 与 matches(entity) 函数');
    }
    const existingIdx = entries.findIndex((e) => e.id === spec.id);
    const normalized = {
      id: String(spec.id),
      label: String(spec.label || `Open in ${spec.id} ↗`),
      targetEditor: String(spec.targetEditor || spec.id),
      priority: Number.isFinite(Number(spec.priority)) ? Number(spec.priority) : 50,
      stageTag: String(spec.stageTag || 'stage1'),
      matches: spec.matches,
      onOpen: typeof spec.onOpen === 'function' ? spec.onOpen : null,
    };
    if (existingIdx >= 0) entries[existingIdx] = normalized;
    else entries.push(normalized);
    entries.sort((a, b) => a.priority - b.priority);
    return normalized;
  }

  function unregisterContextAction(id) {
    const idx = entries.findIndex((e) => e.id === String(id));
    if (idx >= 0) {
      entries.splice(idx, 1);
      return true;
    }
    return false;
  }

  function resolveActionsForEntity(entity) {
    if (!entity || typeof entity !== 'object') return [];
    const matched = [];
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      try {
        if (e.matches(entity)) {
          matched.push({
            id: e.id,
            label: e.label,
            targetEditor: e.targetEditor,
            stageTag: e.stageTag,
            open: (context = {}) => (e.onOpen ? e.onOpen(entity, context) : { targetEditor: e.targetEditor, entityId: entity.id }),
          });
        }
      } catch {}
    }
    return matched;
  }

  if (includeDefaultStage1Actions) {
    registerContextAction({
      id: 'open_prefab_editor',
      label: 'Open in Prefab Editor ↗',
      targetEditor: 'prefab',
      priority: 10,
      stageTag: 'stage1',
      matches: (ent) => Boolean(ent.prefabId || ent.components?.prefab),
    });
    registerContextAction({
      id: 'open_animation_editor',
      label: 'Open in FTAnimation Editor ↗',
      targetEditor: 'animation',
      priority: 20,
      stageTag: 'stage1',
      matches: (ent) => Boolean(ent.animationClipId || ent.components?.animation || ent.components?.ftAnimation),
    });
    registerContextAction({
      id: 'open_story_editor',
      label: 'Open in Story Editor ↗',
      targetEditor: 'story',
      priority: 30,
      stageTag: 'stage1',
      matches: (ent) => Boolean(ent.storyId || ent.components?.story || ent.components?.storyTrigger),
    });
    registerContextAction({
      id: 'open_daytime_editor',
      label: 'Open in DayTime Editor ↗',
      targetEditor: 'daytime',
      priority: 40,
      stageTag: 'stage2',
      matches: (ent) => Boolean(ent.components?.daytime || ent.type === 'light'),
    });
    registerContextAction({
      id: 'open_weather_editor',
      label: 'Open in Weather Editor ↗',
      targetEditor: 'weather',
      priority: 45,
      stageTag: 'stage2',
      matches: (ent) => Boolean(ent.components?.weather || ent.components?.weatherVolume),
    });
    registerContextAction({
      id: 'inline_audio_inspector',
      label: '🔊 Inline Audio Inspector（右侧就地展开）',
      targetEditor: 'audio_inline',
      priority: 50,
      stageTag: 'stage2',
      matches: (ent) => Boolean(ent.audioCueId || ent.components?.audio || ent.type === 'audio'),
    });
  }

  return {
    registerContextAction,
    unregisterContextAction,
    resolveActionsForEntity,
    listRegisteredActions: () => entries.map((e) => ({ id: e.id, label: e.label, targetEditor: e.targetEditor, stageTag: e.stageTag })),
  };
}
