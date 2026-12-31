// FtQuestAndDialogueGraph.js — 条件分支对话与 DAG 任务流状态机（存档往返 + 防死循环 + FtRuntimeQuestTrackerWidget 直连 · 0 DOM/Three · <= 310L · 决策 #180）。
import { sanitizeFinite } from '../core/NumericGuards.js';

export const FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA = 'ft.gameplay.quest-dialogue-snapshot/v1';
export const FT_QUEST_STATES = Object.freeze({
  LOCKED: 'Locked', AVAILABLE: 'Available', ACTIVE: 'Active', COMPLETED: 'Completed', FAILED: 'Failed',
});

/** 创建分支对话与 DAG 任务流引擎（支持 GAS 标签联动、本地化表直译、多槽存档往返与防死循环护栏）。 */
export function createFtQuestAndDialogueGraph({
  gasSystem = null, localization = null, initialVariables = null,
  onReward = null, onQuestStateChange = null, onDialogueEvent = null,
} = {}) {
  const quests = new Map();
  const dialogues = new Map();
  const variables = new Map(Object.entries(initialVariables || {}));
  const localTags = new Set();

  let activeDialogue = null;
  let totalQuestsCompleted = 0, totalDialogueChoicesSelected = 0, loopGuardTrips = 0, disposed = false;

  const tText = (key, fallback, params = null) => (
    key && typeof localization?.t === 'function' ? localization.t(key, params, { defaultValue: fallback ?? key }) : String(fallback ?? key ?? '')
  );

  function hasTag(tag) {
    const t = String(tag || '').trim();
    if (!t) return false;
    if (gasSystem?.tags?.hasTag?.(t) || localTags.has(t)) return true;
    for (const owned of localTags) if (owned.startsWith(`${t}.`)) return true;
    return false;
  }

  function grantTag(tag) { const t = String(tag || '').trim(); if (!t) return; if (gasSystem?.tags?.addTag) gasSystem.tags.addTag(t, 1); else localTags.add(t); }
  function revokeTag(tag) { const t = String(tag || '').trim(); if (!t) return; if (gasSystem?.tags?.removeTag) gasSystem.tags.removeTag(t, 1); else localTags.delete(t); }

  function evaluateConditions(cond) {
    if (!cond || typeof cond !== 'object') return true;
    if (Array.isArray(cond)) {
      return cond.every((r) => {
        if (!r || typeof r !== 'object') return true;
        if (r.type === 'hasTag') return hasTag(r.tag);
        if (r.type === 'missingTag' || r.type === 'notTag') return !hasTag(r.tag);
        if (r.type === 'completedQuest') return quests.get(r.questId)?.state === FT_QUEST_STATES.COMPLETED;
        if (r.type === 'activeQuest') return quests.get(r.questId)?.state === FT_QUEST_STATES.ACTIVE;
        return evaluateConditions(r);
      });
    }
    if (Array.isArray(cond.completedQuests) && !cond.completedQuests.every((id) => quests.get(id)?.state === FT_QUEST_STATES.COMPLETED)) return false;
    if (Array.isArray(cond.activeQuests) && !cond.activeQuests.every((id) => quests.get(id)?.state === FT_QUEST_STATES.ACTIVE)) return false;
    if (Array.isArray(cond.requiredTags) && !cond.requiredTags.every((t) => hasTag(t))) return false;
    if (Array.isArray(cond.blockedByTags) && cond.blockedByTags.some((t) => hasTag(t))) return false;
    if (cond.minVariables) for (const [k, v] of Object.entries(cond.minVariables)) if (Number(variables.get(k) ?? 0) < Number(v)) return false;
    if (cond.maxVariables) for (const [k, v] of Object.entries(cond.maxVariables)) if (Number(variables.get(k) ?? 0) > Number(v)) return false;
    if (cond.equalsVariables) for (const [k, v] of Object.entries(cond.equalsVariables)) if (variables.get(k) !== v) return false;
    if (cond.minAttributes && typeof gasSystem?.getAttributeValue === 'function') {
      for (const [a, v] of Object.entries(cond.minAttributes)) if ((gasSystem.getAttributeValue(a) ?? 0) < Number(v)) return false;
    }
    if (typeof cond.predicate === 'function' && !cond.predicate({ variables, hasTag, quests, gasSystem })) return false;
    return true;
  }

  function setQuestState(quest, nextState) {
    const prev = quest.state;
    if (prev === nextState) return;
    quest.state = nextState;
    onQuestStateChange?.({ questId: quest.id, from: prev, to: nextState });
  }

  /** 检测任务前置依赖 DAG 是否存在环形死锁（3 色 DFS）。 */
  function validateQuestDag() {
    const color = new Map(), cycleIds = [];
    const dfs = (id) => {
      color.set(id, 1);
      for (const dep of quests.get(id)?.prerequisites || []) {
        if (!quests.has(dep)) continue;
        const c = color.get(dep) || 0;
        if (c === 1) { cycleIds.push(`${id}->${dep}`); return true; }
        if (c === 0 && dfs(dep)) return true;
      }
      color.set(id, 2);
      return false;
    };
    for (const id of quests.keys()) if ((color.get(id) || 0) === 0) dfs(id);
    return { valid: cycleIds.length === 0, cycles: cycleIds };
  }

  function refreshQuestAvailability() {
    let unlocked = 0;
    for (const q of quests.values()) {
      if (q.state !== FT_QUEST_STATES.LOCKED) continue;
      if (q.prerequisites.every((pid) => quests.get(pid)?.state === FT_QUEST_STATES.COMPLETED) && evaluateConditions(q.conditions)) {
        setQuestState(q, q.autoStart ? FT_QUEST_STATES.ACTIVE : FT_QUEST_STATES.AVAILABLE);
        unlocked += 1;
      }
    }
    return unlocked;
  }

  function registerQuest(spec = {}) {
    const id = String(spec.id || '').trim();
    if (!id) throw new Error('registerQuest 需要非空任务 id');
    const objectives = (Array.isArray(spec.objectives) ? spec.objectives : []).map((o, idx) => ({
      id: String(o.id || `obj_${idx}`), labelKey: o.labelKey ? String(o.labelKey) : null,
      label: String(o.label || o.id || `Objective ${idx + 1}`),
      current: Math.max(0, Math.trunc(sanitizeFinite(o.current, 0))),
      target: Math.max(1, Math.trunc(sanitizeFinite(o.target ?? o.targetCount, 1))),
      optional: Boolean(o.optional),
    }));
    const rec = {
      id, titleKey: spec.titleKey ? String(spec.titleKey) : null, title: String(spec.title || id),
      descriptionKey: spec.descriptionKey ? String(spec.descriptionKey) : null, description: String(spec.description || ''),
      distanceMeters: Math.max(0, sanitizeFinite(spec.distanceMeters, 0)),
      prerequisites: Array.isArray(spec.prerequisites) ? spec.prerequisites.map(String) : [],
      conditions: spec.conditions || null, rewards: spec.rewards && typeof spec.rewards === 'object' ? { ...spec.rewards } : {},
      autoStart: Boolean(spec.autoStart), state: FT_QUEST_STATES.LOCKED, objectives,
    };
    quests.set(id, rec);
    const dag = validateQuestDag();
    if (!dag.valid) { quests.delete(id); throw new Error(`任务 DAG 存在环形依赖: ${dag.cycles.join(', ')}`); }
    refreshQuestAvailability();
    return rec;
  }

  function startQuest(questId) {
    const q = quests.get(String(questId));
    if (!q || disposed) return false;
    refreshQuestAvailability();
    if (q.state !== FT_QUEST_STATES.AVAILABLE) return false;
    setQuestState(q, FT_QUEST_STATES.ACTIVE);
    return true;
  }

  function completeQuest(questId) {
    const q = quests.get(String(questId));
    if (!q || q.state === FT_QUEST_STATES.COMPLETED || disposed) return false;
    for (const o of q.objectives) if (!o.optional) o.current = o.target;
    setQuestState(q, FT_QUEST_STATES.COMPLETED);
    totalQuestsCompleted += 1;
    if (Array.isArray(q.rewards.grantTags)) for (const t of q.rewards.grantTags) grantTag(t);
    onReward?.({ questId: q.id, rewards: { ...q.rewards } });
    refreshQuestAvailability();
    return true;
  }

  function advanceObjective(questId, objectiveId, delta = 1) {
    const q = quests.get(String(questId));
    if (!q || q.state !== FT_QUEST_STATES.ACTIVE || disposed) return null;
    const obj = q.objectives.find((o) => o.id === String(objectiveId));
    if (!obj) return null;
    obj.current = Math.max(0, Math.min(obj.target, obj.current + Math.trunc(sanitizeFinite(delta, 1))));
    if (q.objectives.filter((o) => !o.optional).every((o) => o.current >= o.target)) completeQuest(q.id);
    return { questId: q.id, objectiveId: obj.id, current: obj.current, target: obj.target, questState: q.state };
  }

  function failQuest(questId) { const q = quests.get(String(questId)); if (!q || q.state !== FT_QUEST_STATES.ACTIVE) return false; setQuestState(q, FT_QUEST_STATES.FAILED); return true; }

  function executeActions(actions) {
    if (!Array.isArray(actions)) return;
    for (const act of actions) {
      if (!act || typeof act !== 'object') continue;
      if (act.type === 'start_quest') startQuest(act.questId);
      else if (act.type === 'advance_objective') advanceObjective(act.questId, act.objectiveId, act.delta ?? 1);
      else if (act.type === 'complete_quest') completeQuest(act.questId);
      else if (act.type === 'grant_tag') { grantTag(act.tag); refreshQuestAvailability(); }
      else if (act.type === 'remove_tag') revokeTag(act.tag);
      else if (act.type === 'set_var') { variables.set(String(act.key), act.value); refreshQuestAvailability(); }
      else if (act.type === 'add_var') { variables.set(String(act.key), Number(variables.get(String(act.key)) || 0) + sanitizeFinite(act.delta, 1)); refreshQuestAvailability(); }
      else onDialogueEvent?.(act);
    }
  }

  function registerDialogueGraph(spec = {}) {
    const id = String(spec.id || '').trim();
    if (!id || !Array.isArray(spec.nodes) || spec.nodes.length === 0) throw new Error('registerDialogueGraph 需要非空 id 与 nodes 数组');
    const nodesById = new Map();
    for (const n of spec.nodes) {
      if (!n?.id) continue;
      nodesById.set(String(n.id), {
        id: String(n.id), speakerKey: n.speakerKey || null, speaker: String(n.speaker || ''),
        textKey: n.textKey || null, text: String(n.text || ''), textParams: n.textParams || null,
        conditions: n.conditions || null, actions: Array.isArray(n.actions) ? n.actions : [],
        nextNodeId: n.nextNodeId ? String(n.nextNodeId) : null,
        choices: (Array.isArray(n.choices) ? n.choices : []).map((c, idx) => ({
          id: String(c.id || `choice_${idx}`), labelKey: c.labelKey || null, label: String(c.label || c.id || ''),
          nextNodeId: c.nextNodeId ? String(c.nextNodeId) : null,
          conditions: c.conditions || null, actions: Array.isArray(c.actions) ? c.actions : [],
        })),
      });
    }
    const entryNodeId = String(spec.entryNodeId || spec.nodes[0].id);
    if (!nodesById.has(entryNodeId)) throw new Error(`对话图 "${id}" 缺少入口节点 "${entryNodeId}"`);
    const graph = { id, entryNodeId, maxSteps: Math.max(4, Math.trunc(sanitizeFinite(spec.maxStepsPerSession, 48))), nodesById };
    dialogues.set(id, graph);
    return graph;
  }

  function buildDialogueView() {
    if (!activeDialogue) return null;
    const node = dialogues.get(activeDialogue.graphId)?.nodesById.get(activeDialogue.nodeId);
    if (!node) return null;
    const choices = [], lockedChoices = [];
    for (const ch of node.choices) {
      const ok = evaluateConditions(ch.conditions);
      const condLabel = ok ? '' : (Array.isArray(ch.conditions?.requiredTags) ? ch.conditions.requiredTags.join(', ') : (Array.isArray(ch.conditions?.completedQuests) ? ch.conditions.completedQuests.join(', ') : ''));
      const item = { id: ch.id, label: tText(ch.labelKey, ch.label), labelKey: ch.labelKey, nextNodeId: ch.nextNodeId, available: ok, condition: condLabel };
      if (ok) choices.push(item); else lockedChoices.push(item);
    }
    return {
      graphId: activeDialogue.graphId, nodeId: node.id, stepCount: activeDialogue.stepCount,
      speaker: tText(node.speakerKey, node.speaker), textKey: node.textKey,
      text: tText(node.textKey, node.text, node.textParams), choices, lockedChoices, hasNextNode: Boolean(node.nextNodeId),
    };
  }

  function enterDialogueNode(graph, nodeId, runActions = true) {
    if (!nodeId || !graph.nodesById.has(nodeId)) { activeDialogue = null; return null; }
    // 防死循环护栏：单次对话超过步数上限立即安全退出并记录 loopGuardTrips
    if (activeDialogue.stepCount >= graph.maxSteps) { loopGuardTrips += 1; activeDialogue = null; return { ended: true, loopGuardTriggered: true }; }
    activeDialogue.nodeId = nodeId;
    activeDialogue.stepCount += 1;
    activeDialogue.visited.push(nodeId);
    if (runActions) executeActions(graph.nodesById.get(nodeId).actions);
    return buildDialogueView();
  }

  function startDialogue(graphId) {
    const graph = dialogues.get(String(graphId));
    if (!graph || disposed) return null;
    activeDialogue = { graphId: graph.id, nodeId: graph.entryNodeId, stepCount: 0, visited: [] };
    return enterDialogueNode(graph, graph.entryNodeId, true);
  }

  function selectDialogueChoice(choiceId) {
    if (!activeDialogue || disposed) return null;
    const graph = dialogues.get(activeDialogue.graphId);
    const choice = graph?.nodesById.get(activeDialogue.nodeId)?.choices.find((c) => c.id === String(choiceId));
    if (!choice || !evaluateConditions(choice.conditions)) return null;
    totalDialogueChoicesSelected += 1;
    executeActions(choice.actions);
    return enterDialogueNode(graph, choice.nextNodeId, true);
  }

  function toQuestTrackerItems() {
    const items = [];
    for (const q of quests.values()) {
      if (q.state !== FT_QUEST_STATES.ACTIVE) continue;
      items.push({
        id: q.id, title: tText(q.titleKey, q.title), distanceMeters: q.distanceMeters,
        objectives: q.objectives.map((o) => ({ id: o.id, label: tText(o.labelKey, o.label), current: o.current, target: o.target, completed: o.current >= o.target })),
      });
    }
    return items;
  }

  function captureState() {
    return {
      schemaVersion: FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA, variables: Object.fromEntries(variables.entries()), localTags: Array.from(localTags),
      quests: Array.from(quests.values()).map((q) => ({ id: q.id, state: q.state, objectives: q.objectives.map((o) => ({ id: o.id, current: o.current })) })),
      activeDialogue: activeDialogue ? { ...activeDialogue, visited: activeDialogue.visited.slice() } : null,
      counters: { totalQuestsCompleted, totalDialogueChoicesSelected, loopGuardTrips },
    };
  }

  function restoreState(saved) {
    if (!saved || typeof saved !== 'object' || disposed) return false;
    variables.clear(); for (const [k, v] of Object.entries(saved.variables || {})) variables.set(k, v);
    localTags.clear(); for (const t of saved.localTags || []) localTags.add(String(t));
    for (const sq of saved.quests || []) {
      const q = quests.get(sq.id);
      if (!q) continue;
      q.state = sq.state;
      for (const so of sq.objectives || []) {
        const obj = q.objectives.find((o) => o.id === so.id);
        if (obj) obj.current = Math.max(0, Math.min(obj.target, Math.trunc(Number(so.current) || 0)));
      }
    }
    activeDialogue = saved.activeDialogue && dialogues.has(saved.activeDialogue.graphId)
      ? { ...saved.activeDialogue, visited: Array.isArray(saved.activeDialogue.visited) ? saved.activeDialogue.visited.slice() : [] } : null;
    totalQuestsCompleted = Number(saved.counters?.totalQuestsCompleted) || 0;
    totalDialogueChoicesSelected = Number(saved.counters?.totalDialogueChoicesSelected) || 0;
    loopGuardTrips = Number(saved.counters?.loopGuardTrips) || 0;
    return true;
  }

  function getQuestDialogueDebugSnapshot() {
    const view = buildDialogueView();
    return {
      schemaVersion: FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA, locale: localization?.getLocale?.() || 'zh-CN',
      quests: Array.from(quests.values()).map((q) => ({
        id: q.id, title: tText(q.titleKey, q.title), state: q.state, status: q.state.toLowerCase(), prerequisites: q.prerequisites.slice(),
        objectives: q.objectives.map((o) => ({ id: o.id, label: tText(o.labelKey, o.label), current: o.current, target: o.target, completed: o.current >= o.target })),
      })),
      questTrackerItems: toQuestTrackerItems(),
      activeDialogue: view,
      dialogue: view ? { ...view, choices: [...view.choices, ...view.lockedChoices] } : null,
      variables: Object.fromEntries(variables.entries()),
      stats: { totalQuestsCompleted, totalDialogueChoicesSelected, loopGuardTrips, disposed },
    };
  }

  return {
    registerQuest, startQuest, advanceObjective, completeQuest, failQuest, refreshQuestAvailability, validateQuestDag,
    registerDialogueGraph, startDialogue, selectDialogueChoice, endDialogue: () => { activeDialogue = null; }, getActiveDialogue: buildDialogueView,
    setVariable: (k, v) => { variables.set(String(k), v); refreshQuestAvailability(); }, getVariable: (k) => variables.get(String(k)),
    getQuestState: (id) => quests.get(String(id))?.state || null,
    toQuestTrackerItems, captureState, restoreState, getQuestDialogueDebugSnapshot, getDebugSnapshot: getQuestDialogueDebugSnapshot,
    dispose() { disposed = true; activeDialogue = null; quests.clear(); dialogues.clear(); variables.clear(); localTags.clear(); },
  };
}
