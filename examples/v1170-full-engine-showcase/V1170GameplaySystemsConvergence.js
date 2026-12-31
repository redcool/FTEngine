// V1170GameplaySystemsConvergence.js — v1170 决策 #181 全 14 域玩法合流子系统（GAS 技能冷却阻断 + 多槽容灾/迁移存档 + 分支对话任务 DAG + 三语 i18n + PIE 原子回滚 · 0 DOM/Three · <= 290L）。
import { sanitizeFinite } from '../../core/NumericGuards.js';
import { createFtLocalizationTable } from '../../core/FtLocalizationTable.js';
import { createFtGameplayAbilityAndTagSystem, FT_EFFECT_STACK_POLICIES } from '../../gameplay/FtGameplayAbilityAndTagSystem.js';
import { createFtQuestAndDialogueGraph, FT_QUEST_STATES } from '../../gameplay/FtQuestAndDialogueGraph.js';
import { createFtSaveGameSlotManager } from '../../world/FtSaveGameSlotManager.js';

const V1170_LOCALES = Object.freeze({
  'zh-CN': {
    'quest.briefing.title': '哨站报到 · 聆听长老指示', 'quest.briefing.obj_talk': '与守窟长老完成战前对话',
    'quest.patrol.title': '峡谷哨站清剿与声学潜行', 'quest.patrol.obj_dash': '施放疾风冲刺突破石坡',
    'quest.patrol.obj_scorch': '施放烈焰灼烧点燃敌锋', 'quest.patrol.obj_combat': '触发守卫听觉警戒或命中目标',
    'quest.relic.title': '启封敦煌飞天秘印', 'quest.relic.obj_seal': '携秘印返回藏经窟',
    'dlg.elder.name': '守窟长老', 'dlg.elder.greet': '侠客，峡谷前哨已有流寇逼近，请先听候军情。',
    'dlg.elder.accepted': '借助混凝土隔墙掩蔽声息，善用疾风冲刺与烈焰灼烧。', 'dlg.elder.secret': '你已展露哨站密印，后山捷径已开启！',
    'dlg.choice.accept': '接受哨站清剿委托', 'dlg.choice.secret': '展示哨站密印（需已接令）', 'dlg.choice.depart': '即刻动身',
    'ability.dash_surge': '疾风冲刺', 'ability.scorch_burst': '烈焰灼烧', 'hud.hint.cover_wall': '贴近混凝土隔墙可大幅衰减穿墙脚步声',
  },
  'en-US': {
    'quest.briefing.title': 'Outpost Briefing · Elder Orders', 'quest.briefing.obj_talk': 'Speak with the Cave Elder',
    'quest.patrol.title': 'Canyon Patrol & Acoustic Stealth', 'quest.patrol.obj_dash': 'Cast Dash Surge up the stone slope',
    'quest.patrol.obj_scorch': 'Cast Scorch Burst to ignite hostiles', 'quest.patrol.obj_combat': 'Alert or strike outpost guards',
    'quest.relic.title': 'Unseal the Apsaras Relic', 'quest.relic.obj_seal': 'Return to the Scripture Cave',
    'dlg.elder.name': 'Cave Elder', 'dlg.elder.greet': 'Wanderer, raiders approach the canyon outpost. Hear my briefing.',
    'dlg.elder.accepted': 'Use the concrete wall to muffle footsteps, and master Dash Surge & Scorch Burst.', 'dlg.elder.secret': 'Your Outpost Seal is verified; the secret pass is open!',
    'dlg.choice.accept': 'Accept Outpost Patrol', 'dlg.choice.secret': 'Show Outpost Seal (Requires Briefing)', 'dlg.choice.depart': 'Move Out',
    'ability.dash_surge': 'Dash Surge', 'ability.scorch_burst': 'Scorch Burst', 'hud.hint.cover_wall': 'Concrete cover walls strongly attenuate acoustic propagation',
  },
  'ja-JP': {
    'quest.briefing.title': '前哨報告・長老の指令', 'quest.briefing.obj_talk': '窟守の長老と会話する',
    'quest.patrol.title': '渓谷前哨の掃討と音響潜行', 'quest.patrol.obj_dash': '疾風ダッシュで石坂を突破する',
    'quest.patrol.obj_scorch': '烈火バーストで敵陣を焼き払う', 'quest.patrol.obj_combat': '衛兵の聴覚警戒または命中を達成する',
    'quest.relic.title': '飛天秘印の解放', 'quest.relic.obj_seal': '蔵経窟へ帰還する',
    'dlg.elder.name': '窟守の長老', 'dlg.elder.greet': '旅人よ、渓谷の前哨に賊が迫っている。まずは作戦を聞け。',
    'dlg.elder.accepted': 'コンクリートの遮音壁を活用し、疾風ダッシュと烈火バーストを駆使せよ。', 'dlg.elder.secret': '前哨の密印を確認した。隠し通路を開放しよう！',
    'dlg.choice.accept': '前哨掃討の依頼を受ける', 'dlg.choice.secret': '前哨の密印を示す', 'dlg.choice.depart': '直ちに出発する',
    'ability.dash_surge': '疾風ダッシュ', 'ability.scorch_burst': '烈火バースト',
  },
});

const ABILITY_SPECS = Object.freeze({
  dash_surge: {
    id: 'dash_surge', name: '疾风冲刺', abilityTags: ['Ability.Movement.Dash'], blockedByTags: ['State.Debuff.Stunned'],
    cost: { Stamina: 25 }, cooldownSec: 2.0, durationSec: 1.4, grantedActiveTags: ['State.Movement.Dashing'],
    applyEffectsOnActivate: [{
      id: 'buff_dash_surge', name: '疾风加速', durationSec: 1.4, maxStacks: 2, stackPolicy: FT_EFFECT_STACK_POLICIES.REFRESH_DURATION,
      grantedTags: ['State.Buff.DashSurge'], attributeModifiers: [{ attribute: 'MoveSpeed', op: 'add', value: 3.0 }],
    }],
  },
  scorch_burst: {
    id: 'scorch_burst', name: '烈焰灼烧', abilityTags: ['Ability.Combat.Scorch'], blockedByTags: ['State.Debuff.Stunned'],
    cost: { MP: 20 }, cooldownSec: 3.0, durationSec: 0.4, grantedActiveTags: ['State.Combat.Scorching'],
    applyEffectsOnActivate: [{
      id: 'burn_dot', name: '烈焰余烬', durationSec: 4.0, periodSec: 0.5, maxStacks: 3, stackPolicy: FT_EFFECT_STACK_POLICIES.REFRESH_DURATION,
      grantedTags: ['State.Debuff.Burning'], periodicDeltas: [{ attribute: 'HP', value: -2 }],
    }],
  },
});

function createPieMemoryStorage() {
  const map = new Map();
  return {
    map,
    adapter: {
      async getItem(k) { return map.has(k) ? map.get(k) : null; },
      async setItem(k, v) { map.set(k, String(v)); },
      async removeItem(k) { map.delete(k); },
      async keys() { return Array.from(map.keys()); },
    },
  };
}

function buildConfiguredGas(onAbilityActivated) {
  const gas = createFtGameplayAbilityAndTagSystem({
    ownerId: 'v1170_hero',
    initialAttributes: {
      HP: { base: 100, min: 0, max: 100 }, MP: { base: 80, min: 0, max: 80 }, Stamina: { base: 100, min: 0, max: 100 },
      Attack: { base: 34, min: 0, max: 999 }, MoveSpeed: { base: 7.0, min: 0, max: 18 },
    },
  });
  for (const spec of Object.values(ABILITY_SPECS)) gas.registerAbility({ ...spec, onActivate: (ev) => onAbilityActivated?.(ev.abilityId, ev) });
  return gas;
}

function buildConfiguredSaveManager(storageAdapter, clockMs) {
  const mgr = createFtSaveGameSlotManager({
    namespace: 'ft_v1170_save', manualSlotCount: 4, includeAutoSlot: true,
    latestSchemaVersion: 3, storageAdapter, nowMs: clockMs,
  });
  // v1 -> v2：补齐语种与 GAS 迁移标记；v2 -> v3：补齐 v0.30.0.0 全域大收敛标识
  mgr.registerMigration(1, 2, (doc) => ({ ...doc, locale: doc.locale || 'zh-CN', gasMigrated: true, schemaVersion: 2 }));
  mgr.registerMigration(2, 3, (doc) => ({ ...doc, convergenceVersion: '0.30.0.0', schemaVersion: 3 }));
  return mgr;
}

/** 创建 v1170 决策 #181 玩法合流套件（GAS + 多槽容灾存档 + 分支对话任务 DAG + 三语 i18n + PIE 原子快照）。 */
export function createV1170GameplaySystemsConvergence({ defaultLocale = 'zh-CN', clockMs = () => Date.now(), onAbilityFired = null } = {}) {
  const localization = createFtLocalizationTable({ defaultLocale, fallbackChain: ['en-US', 'zh-CN'], initialLocales: V1170_LOCALES });
  let gas = buildConfiguredGas((id, ev) => handleAbilityActivated(id, ev));
  const gasProxy = { get tags() { return gas.tags; }, getAttributeValue: (name) => gas.getAttributeValue(name) };

  const questDialogue = createFtQuestAndDialogueGraph({ gasSystem: gasProxy, localization });
  questDialogue.registerQuest({
    id: 'q_briefing', titleKey: 'quest.briefing.title', distanceMeters: 8,
    rewards: { gold: 50, grantTags: ['Quest.Briefing.Accepted'] },
    objectives: [{ id: 'o_talk', labelKey: 'quest.briefing.obj_talk', target: 1 }],
  });
  questDialogue.registerQuest({
    id: 'q_canyon_patrol', titleKey: 'quest.patrol.title', distanceMeters: 42,
    prerequisites: ['q_briefing'], conditions: { requiredTags: ['Quest.Briefing.Accepted'] },
    rewards: { gold: 240, grantTags: ['Quest.Patrol.Cleared'] },
    objectives: [
      { id: 'o_dash', labelKey: 'quest.patrol.obj_dash', target: 1 },
      { id: 'o_scorch', labelKey: 'quest.patrol.obj_scorch', target: 1 },
      { id: 'o_combat', labelKey: 'quest.patrol.obj_combat', target: 1 },
    ],
  });
  questDialogue.registerQuest({
    id: 'q_relic_seal', titleKey: 'quest.relic.title', distanceMeters: 85,
    prerequisites: ['q_canyon_patrol'], objectives: [{ id: 'o_seal', labelKey: 'quest.relic.obj_seal', target: 1 }],
  });
  questDialogue.registerDialogueGraph({
    id: 'dlg_outpost_elder', entryNodeId: 'n_greet', maxStepsPerSession: 16,
    nodes: [
      {
        id: 'n_greet', speakerKey: 'dlg.elder.name', textKey: 'dlg.elder.greet',
        choices: [
          {
            id: 'c_accept_mission', labelKey: 'dlg.choice.accept', nextNodeId: 'n_accepted',
            actions: [
              { type: 'start_quest', questId: 'q_briefing' },
              { type: 'advance_objective', questId: 'q_briefing', objectiveId: 'o_talk', delta: 1 },
              { type: 'start_quest', questId: 'q_canyon_patrol' },
            ],
          },
          {
            id: 'c_secret_seal', labelKey: 'dlg.choice.secret', nextNodeId: 'n_secret',
            conditions: { requiredTags: ['Quest.Briefing.Accepted'] },
            actions: [{ type: 'set_var', key: 'secretPassUnlocked', value: true }],
          },
        ],
      },
      { id: 'n_accepted', speakerKey: 'dlg.elder.name', textKey: 'dlg.elder.accepted', choices: [{ id: 'c_depart', labelKey: 'dlg.choice.depart', nextNodeId: null }] },
      { id: 'n_secret', speakerKey: 'dlg.elder.name', textKey: 'dlg.elder.secret', choices: [{ id: 'c_depart_s', labelKey: 'dlg.choice.depart', nextNodeId: null }] },
    ],
  });

  const memStore = createPieMemoryStorage();
  let saveSlots = buildConfiguredSaveManager(memStore.adapter, clockMs);
  let lastSaveResult = null, lastLoadResult = null, combatObjectiveCredited = false, disposed = false;

  function handleAbilityActivated(abilityId, ev) {
    if (abilityId === 'dash_surge') questDialogue.advanceObjective('q_canyon_patrol', 'o_dash', 1);
    else if (abilityId === 'scorch_burst') questDialogue.advanceObjective('q_canyon_patrol', 'o_scorch', 1);
    onAbilityFired?.(abilityId, ev);
  }

  function applyStun(durationSec = 1.5) {
    return gas.applyEffect({
      id: 'debuff_stunned', name: '震荡眩晕', durationSec: Math.max(0.1, sanitizeFinite(durationSec, 1.5)),
      maxStacks: 1, stackPolicy: FT_EFFECT_STACK_POLICIES.REFRESH_DURATION, grantedTags: ['State.Debuff.Stunned'],
    });
  }

  function notifyCombatProgress() {
    if (!combatObjectiveCredited && questDialogue.getQuestState('q_canyon_patrol') === FT_QUEST_STATES.ACTIVE) {
      combatObjectiveCredited = true;
      questDialogue.advanceObjective('q_canyon_patrol', 'o_combat', 1);
    }
  }

  async function corruptSlotPrimary(slotId = 'slot_1', mode = 'truncate') {
    return saveSlots.corruptSlotForDrill(slotId, mode);
  }

  async function injectLegacyV1Save(slotId = 'slot_2', payload = {}) {
    return saveSlots.saveSlot(slotId, payload || {}, { schemaVersion: 1, chapter: 'Legacy V1', playTimeSec: 12, label: 'V1 旧档' });
  }

  function captureState() {
    const gSnap = gas.getGasDebugSnapshot();
    return {
      locale: localization.getLocale(), combatObjectiveCredited,
      gas: {
        attributes: Object.fromEntries(Object.entries(gSnap.attributes).map(([k, a]) => [k, a.base])),
        activeTags: gSnap.activeTags.map((t) => ({ tag: t.tag, count: t.count })).sort((a, b) => a.tag.localeCompare(b.tag)),
        cooldowns: gSnap.abilities.filter((a) => a.cooldownRemainingSec > 0).map((a) => ({ id: a.id, remainingSec: a.cooldownRemainingSec })).sort((a, b) => a.id.localeCompare(b.id)),
        effects: gSnap.effects.map((e) => ({ id: e.id, name: e.name, stacks: e.stacks, remainingSec: e.remainingSec, grantedTags: e.grantedTags.slice() })).sort((a, b) => a.id.localeCompare(b.id)),
      },
      questDialogue: questDialogue.captureState(),
      storageEntries: Array.from(memStore.map.entries()).map(([k, v]) => [k, v]),
      lastSaveResult: lastSaveResult ? { ...lastSaveResult } : null,
      lastLoadResult: lastLoadResult ? { ...lastLoadResult } : null,
    };
  }

  function restoreState(saved, { restoreStorage = true } = {}) {
    if (!saved || typeof saved !== 'object' || disposed) return false;
    localization.setLocale(saved.locale || defaultLocale);
    localization.clearMissingKeyAudit();
    combatObjectiveCredited = Boolean(saved.combatObjectiveCredited);

    // 100% 原子重建 GAS 实例并无损回填属性、显式标签、持续 Buff/Debuff 与技能剩余冷却
    gas.dispose();
    gas = buildConfiguredGas((id, ev) => handleAbilityActivated(id, ev));
    const effectTagCounts = new Map();
    for (const eff of saved.gas?.effects || []) {
      for (const gt of eff.grantedTags || []) effectTagCounts.set(gt, (effectTagCounts.get(gt) || 0) + 1);
      const tmpl = Object.values(ABILITY_SPECS).flatMap((a) => a.applyEffectsOnActivate).find((e) => e.id === eff.id);
      const spec = tmpl ? { ...tmpl, durationSec: Math.max(0.01, eff.remainingSec) }
        : { id: eff.id, name: eff.name, durationSec: Math.max(0.01, eff.remainingSec), maxStacks: Math.max(1, eff.stacks), grantedTags: eff.grantedTags || [] };
      for (let s = 0; s < Math.max(1, eff.stacks); s += 1) gas.applyEffect(spec);
    }
    for (const t of saved.gas?.activeTags || []) {
      const rem = t.count - (effectTagCounts.get(t.tag) || 0);
      if (rem > 0) gas.tags.addTag(t.tag, rem);
    }
    for (const [k, baseVal] of Object.entries(saved.gas?.attributes || {})) gas.setAttributeBaseValue(k, baseVal);
    for (const cd of saved.gas?.cooldowns || []) {
      const orig = ABILITY_SPECS[cd.id];
      if (!orig || cd.remainingSec <= 0) continue;
      gas.registerAbility({ id: cd.id, name: orig.name, cooldownSec: cd.remainingSec });
      gas.tryActivateAbility(cd.id);
      gas.registerAbility({ ...orig, onActivate: (ev) => handleAbilityActivated(ev.abilityId, ev) });
    }

    questDialogue.restoreState(saved.questDialogue);
    // PIE Stop 必须连同存档槽位一并原子回滚；游戏内读档 (restoreStorage=false) 须保留磁盘存档
    if (restoreStorage) {
      memStore.map.clear();
      for (const [k, v] of saved.storageEntries || []) memStore.map.set(k, v);
      saveSlots.dispose();
      saveSlots = buildConfiguredSaveManager(memStore.adapter, clockMs);
      lastSaveResult = saved.lastSaveResult ? { ...saved.lastSaveResult } : null;
      lastLoadResult = saved.lastLoadResult ? { ...saved.lastLoadResult } : null;
    }
    return true;
  }

  return {
    get gas() { return gas; }, get saveSlots() { return saveSlots; }, questDialogue, localization,
    step(dtSec) { if (disposed) return; gas.step(dtSec); gas.modifyAttributeBaseValue('Stamina', 6.0 * dtSec); gas.modifyAttributeBaseValue('MP', 3.0 * dtSec); },
    activateAbility: (id, ctx) => gas.tryActivateAbility(id, ctx),
    applyStun, notifyCombatProgress, corruptSlotPrimary, injectLegacyV1Save,
    setLastSaveResult: (r) => { lastSaveResult = r ? { ...r } : null; }, setLastLoadResult: (r) => { lastLoadResult = r ? { ...r } : null; },
    getSnapshotSection() {
      const gasSnap = gas.getGasDebugSnapshot();
      return {
        gas: { ...gasSnap, localizedAbilityNames: { dash_surge: localization.t('ability.dash_surge'), scorch_burst: localization.t('ability.scorch_burst') } },
        questDialogue: questDialogue.getQuestDialogueDebugSnapshot(),
        quests: questDialogue.toQuestTrackerItems(),
        localization: localization.getLocalizationDebugSnapshot(),
        saveSlots: { ...saveSlots.getSaveSlotsDebugSnapshot(), storedKeysCount: memStore.map.size, lastSaveResult: lastSaveResult ? { ...lastSaveResult } : null, lastLoadResult: lastLoadResult ? { ...lastLoadResult } : null },
      };
    },
    captureState, restoreState,
    dispose() { if (disposed) return; disposed = true; gas.dispose(); questDialogue.dispose(); localization.dispose(); saveSlots.dispose(); memStore.map.clear(); },
  };
}
