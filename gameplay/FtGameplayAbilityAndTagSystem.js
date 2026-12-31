// FtGameplayAbilityAndTagSystem.js — UE5 GAS 风格技能/层级标签计数/属性集/叠层 Buff 与 DoT/HoT 系统（0 DOM/Three · <= 310L · 决策 #179）。
import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';

export const FT_GAS_SNAPSHOT_SCHEMA = 'ft.gameplay.gas-snapshot/v1';

export const FT_EFFECT_STACK_POLICIES = Object.freeze({
  REFRESH_DURATION: 'refresh_duration', EXTEND_DURATION: 'extend_duration', INDEPENDENT: 'independent', IGNORE: 'ignore',
});

export const FT_DEFAULT_GAS_ATTRIBUTES = Object.freeze({
  HP:        Object.freeze({ base: 100, min: 0, max: 100 }),
  MP:        Object.freeze({ base: 80,  min: 0, max: 80 }),
  Stamina:   Object.freeze({ base: 100, min: 0, max: 100 }),
  Attack:    Object.freeze({ base: 24,  min: 0, max: 9999 }),
  MoveSpeed: Object.freeze({ base: 4.5, min: 0, max: 30 }),
});

function splitHierarchyTags(rawTag) {
  const cleaned = String(rawTag || '').trim();
  if (!cleaned) return [];
  const parts = cleaned.split('.').map((p) => p.trim()).filter(Boolean);
  const chain = [];
  for (let i = 0; i < parts.length; i += 1) chain.push(i === 0 ? parts[0] : `${chain[i - 1]}.${parts[i]}`);
  return chain;
}

/** 创建引用计数层级 GameplayTag 容器（如 State.Debuff.Stunned 自动激活父标签 State.Debuff，防多重 Buff 过早清零）。 */
export function createFtGameplayTagContainer() {
  const exactCounts = new Map();
  const hierarchyCounts = new Map();

  function addTag(rawTag, delta = 1) {
    const chain = splitHierarchyTags(rawTag);
    if (chain.length === 0) return 0;
    const step = Math.max(1, Math.trunc(sanitizeFinite(delta, 1)));
    const leaf = chain[chain.length - 1];
    exactCounts.set(leaf, (exactCounts.get(leaf) || 0) + step);
    for (let i = 0; i < chain.length; i += 1) hierarchyCounts.set(chain[i], (hierarchyCounts.get(chain[i]) || 0) + step);
    return exactCounts.get(leaf);
  }

  function removeTag(rawTag, delta = 1) {
    const chain = splitHierarchyTags(rawTag);
    if (chain.length === 0) return 0;
    const leaf = chain[chain.length - 1];
    const prev = exactCounts.get(leaf) || 0;
    if (prev <= 0) return 0;
    const sub = Math.min(prev, Math.max(1, Math.trunc(sanitizeFinite(delta, 1))));
    const nextExact = prev - sub;
    if (nextExact <= 0) exactCounts.delete(leaf); else exactCounts.set(leaf, nextExact);
    for (let i = 0; i < chain.length; i += 1) {
      const nextH = (hierarchyCounts.get(chain[i]) || 0) - sub;
      if (nextH <= 0) hierarchyCounts.delete(chain[i]); else hierarchyCounts.set(chain[i], nextH);
    }
    return nextExact;
  }

  const hasTag = (rawTag) => (hierarchyCounts.get(String(rawTag || '').trim()) || 0) > 0;
  const hasExactTag = (rawTag) => (exactCounts.get(String(rawTag || '').trim()) || 0) > 0;
  const getTagCount = (rawTag) => hierarchyCounts.get(String(rawTag || '').trim()) || 0;
  return {
    addTag, removeTag, hasTag, hasExactTag, getTagCount,
    hasAllTags: (tags = []) => !Array.isArray(tags) || tags.every((t) => hasTag(t)),
    hasAnyTag: (tags = []) => Array.isArray(tags) && tags.some((t) => hasTag(t)),
    clear() { exactCounts.clear(); hierarchyCounts.clear(); },
    getActiveTags: () => Array.from(exactCounts.entries()).map(([tag, count]) => ({ tag, count })),
    getHierarchyTags: () => Array.from(hierarchyCounts.entries()).map(([tag, count]) => ({ tag, count })),
  };
}

/** 创建 UE5 GAS 风格技能/标签/属性/Buff 持续效果控制器。 */
export function createFtGameplayAbilityAndTagSystem({ ownerId = 'actor_0', initialAttributes = null } = {}) {
  const tags = createFtGameplayTagContainer();
  const attributes = new Map(), abilities = new Map(), activeEffects = new Map(), cooldowns = new Map(), activeAbilities = new Map();
  let simTimeSec = 0, effectInstanceSeq = 1, disposed = false;
  let totalActivations = 0, totalBlocked = 0, totalCanceled = 0, totalPeriodicTicks = 0;

  function defineAttribute(name, { base = 100, min = 0, max = 9999 } = {}) {
    const key = String(name || '').trim();
    if (!key) throw new Error('defineAttribute 需要非空属性名称');
    const safeMin = sanitizeFinite(min, 0), safeMax = Math.max(safeMin, sanitizeFinite(max, 9999));
    const safeBase = clampScalar(sanitizeFinite(base, safeMin), safeMin, safeMax);
    const rec = { name: key, baseValue: safeBase, currentValue: safeBase, minValue: safeMin, maxValue: safeMax, flatBonus: 0, multiplierBonus: 0 };
    attributes.set(key, rec);
    return rec;
  }

  for (const [k, spec] of Object.entries(FT_DEFAULT_GAS_ATTRIBUTES)) defineAttribute(k, spec);
  if (initialAttributes && typeof initialAttributes === 'object') {
    for (const [k, spec] of Object.entries(initialAttributes)) {
      defineAttribute(k, typeof spec === 'number' ? { base: spec, min: 0, max: Math.max(spec, 9999) } : spec);
    }
  }

  function recalculateAttributes() {
    for (const attr of attributes.values()) { attr.flatBonus = 0; attr.multiplierBonus = 0; }
    for (const eff of activeEffects.values()) {
      for (let i = 0; i < eff.attributeModifiers.length; i += 1) {
        const mod = eff.attributeModifiers[i], attr = attributes.get(mod.attribute);
        if (!attr) continue;
        const scaled = sanitizeFinite(mod.value, 0) * eff.stacks;
        if (mod.op === 'mul' || mod.op === 'multiply') attr.multiplierBonus += scaled;
        else attr.flatBonus += scaled;
      }
    }
    for (const attr of attributes.values()) {
      const raw = (attr.baseValue + attr.flatBonus) * Math.max(0, 1 + attr.multiplierBonus);
      attr.currentValue = Number(clampScalar(sanitizeFinite(raw, attr.baseValue), attr.minValue, attr.maxValue).toFixed(4));
    }
  }

  function modifyAttributeBaseValue(name, delta) {
    const attr = attributes.get(String(name));
    if (!attr) return null;
    attr.baseValue = Number(clampScalar(attr.baseValue + sanitizeFinite(delta, 0), attr.minValue, attr.maxValue).toFixed(4));
    recalculateAttributes();
    return attr.currentValue;
  }

  function setAttributeBaseValue(name, value) {
    const attr = attributes.get(String(name));
    if (!attr) return null;
    attr.baseValue = Number(clampScalar(sanitizeFinite(value, attr.baseValue), attr.minValue, attr.maxValue).toFixed(4));
    recalculateAttributes();
    return attr.currentValue;
  }

  function removeEffectByKey(effectKey) {
    const eff = activeEffects.get(effectKey);
    if (!eff) return false;
    activeEffects.delete(effectKey);
    for (let i = 0; i < eff.grantedTags.length; i += 1) tags.removeTag(eff.grantedTags[i], 1);
    recalculateAttributes();
    return true;
  }

  function applyEffect(spec = {}) {
    if (disposed) return null;
    const baseId = String(spec.id || `eff_${effectInstanceSeq++}`);
    const stackPolicy = Object.values(FT_EFFECT_STACK_POLICIES).includes(spec.stackPolicy) ? spec.stackPolicy : FT_EFFECT_STACK_POLICIES.REFRESH_DURATION;
    const durationSec = Math.max(0, sanitizeFinite(spec.durationSec, 0));
    const maxStacks = Math.max(1, Math.trunc(sanitizeFinite(spec.maxStacks, 1)));
    const grantedTags = Array.isArray(spec.grantedTags) ? spec.grantedTags.map(String) : [];
    const attributeModifiers = Array.isArray(spec.attributeModifiers) ? spec.attributeModifiers.map((m) => ({ attribute: String(m.attribute), op: String(m.op || 'add'), value: sanitizeFinite(m.value, 0) })) : [];
    const periodicDeltas = Array.isArray(spec.periodicDeltas) ? spec.periodicDeltas.map((d) => ({ attribute: String(d.attribute), value: sanitizeFinite(d.value, 0) })) : [];

    // 瞬时效果（durationSec === 0）直接作用于基值
    if (durationSec <= 0) {
      for (const d of periodicDeltas) modifyAttributeBaseValue(d.attribute, d.value);
      for (const m of attributeModifiers) if (m.op !== 'mul' && m.op !== 'multiply') modifyAttributeBaseValue(m.attribute, m.value);
      return { id: baseId, instant: true, stacks: 1 };
    }

    const key = stackPolicy === FT_EFFECT_STACK_POLICIES.INDEPENDENT ? `${baseId}#${effectInstanceSeq++}` : baseId;
    const existing = activeEffects.get(key);
    if (existing) {
      if (stackPolicy === FT_EFFECT_STACK_POLICIES.IGNORE) return { id: existing.id, stacks: existing.stacks, ignored: true };
      existing.stacks = Math.min(existing.maxStacks, existing.stacks + 1);
      existing.remainingSec = stackPolicy === FT_EFFECT_STACK_POLICIES.EXTEND_DURATION ? existing.remainingSec + durationSec : durationSec;
      recalculateAttributes();
      return { id: existing.id, stacks: existing.stacks, remainingSec: existing.remainingSec };
    }

    const record = {
      key, id: baseId, name: String(spec.name || baseId),
      durationSec, remainingSec: durationSec, periodSec: Math.max(0, sanitizeFinite(spec.periodSec, 0)), periodAccumulator: 0,
      stacks: 1, maxStacks, stackPolicy, grantedTags, attributeModifiers, periodicDeltas,
    };
    activeEffects.set(key, record);
    for (let i = 0; i < grantedTags.length; i += 1) tags.addTag(grantedTags[i], 1);
    recalculateAttributes();
    return { id: record.id, stacks: record.stacks, remainingSec: record.remainingSec };
  }

  function registerAbility(spec = {}) {
    const id = String(spec.id || '').trim();
    if (!id) throw new Error('registerAbility 需要非空技能 id');
    const rec = {
      id, name: String(spec.name || id),
      abilityTags: Array.isArray(spec.abilityTags) ? spec.abilityTags.map(String) : [],
      requiredTags: Array.isArray(spec.requiredTags) ? spec.requiredTags.map(String) : [],
      blockedByTags: Array.isArray(spec.blockedByTags) ? spec.blockedByTags.map(String) : [],
      cancelAbilitiesWithTags: Array.isArray(spec.cancelAbilitiesWithTags) ? spec.cancelAbilitiesWithTags.map(String) : [],
      grantedActiveTags: Array.isArray(spec.grantedActiveTags) ? spec.grantedActiveTags.map(String) : [],
      cost: spec.cost && typeof spec.cost === 'object' ? { ...spec.cost } : {},
      cooldownSec: Math.max(0, sanitizeFinite(spec.cooldownSec, 0)),
      durationSec: Math.max(0, sanitizeFinite(spec.durationSec, 0)),
      applyEffectsOnActivate: Array.isArray(spec.applyEffectsOnActivate) ? spec.applyEffectsOnActivate : [],
      onActivate: typeof spec.onActivate === 'function' ? spec.onActivate : null,
      onCancel: typeof spec.onCancel === 'function' ? spec.onCancel : null,
    };
    abilities.set(id, rec);
    return rec;
  }

  function canActivateAbility(abilityId) {
    const ab = abilities.get(String(abilityId));
    const deny = (reason, extra = {}) => ({ canActivate: false, reason, blockingTags: [], missingTags: [], cooldownRemainingSec: 0, insufficientAttributes: [], ...extra });
    if (!ab || disposed) return deny(disposed ? 'disposed' : 'unknown_ability');
    const cd = cooldowns.get(ab.id)?.remainingSec || 0;
    if (cd > 1e-6) return deny('on_cooldown', { cooldownRemainingSec: Number(cd.toFixed(4)) });
    const blockingTags = ab.blockedByTags.filter((t) => tags.hasTag(t));
    if (blockingTags.length > 0) return deny('blocked_by_tag', { blockingTags });
    const missingTags = ab.requiredTags.filter((t) => !tags.hasTag(t));
    if (missingTags.length > 0) return deny('missing_required_tag', { missingTags });
    const insufficientAttributes = [];
    for (const [attrName, reqCost] of Object.entries(ab.cost)) {
      if ((attributes.get(attrName)?.currentValue ?? 0) + 1e-6 < Math.max(0, sanitizeFinite(reqCost, 0))) insufficientAttributes.push(attrName);
    }
    if (insufficientAttributes.length > 0) return deny('insufficient_cost', { insufficientAttributes });
    return { canActivate: true, reason: 'ok', blockingTags: [], missingTags: [], cooldownRemainingSec: 0, insufficientAttributes: [] };
  }

  function cancelAbility(abilityId, reason = 'canceled') {
    const act = activeAbilities.get(String(abilityId));
    if (!act) return false;
    activeAbilities.delete(act.id);
    for (const gt of act.ability.grantedActiveTags) tags.removeTag(gt, 1);
    totalCanceled += 1;
    act.ability.onCancel?.({ abilityId: act.id, reason });
    return true;
  }

  function cancelAbilitiesWithTags(targetTags = [], reason = 'interrupted') {
    if (!Array.isArray(targetTags) || targetTags.length === 0) return 0;
    let count = 0;
    for (const [id, act] of Array.from(activeAbilities.entries())) {
      const matched = act.ability.abilityTags.some((aTag) => targetTags.some((q) => aTag === q || aTag.startsWith(`${q}.`)));
      if (matched && cancelAbility(id, reason)) count += 1;
    }
    return count;
  }

  function tryActivateAbility(abilityId, context = null) {
    const check = canActivateAbility(abilityId);
    if (!check.canActivate) { totalBlocked += 1; return { activated: false, ...check }; }
    const ab = abilities.get(String(abilityId));
    if (ab.cancelAbilitiesWithTags.length > 0) cancelAbilitiesWithTags(ab.cancelAbilitiesWithTags, `canceled_by_${ab.id}`);
    for (const [attrName, reqCost] of Object.entries(ab.cost)) modifyAttributeBaseValue(attrName, -Math.max(0, sanitizeFinite(reqCost, 0)));
    if (ab.cooldownSec > 0) cooldowns.set(ab.id, { remainingSec: ab.cooldownSec, totalSec: ab.cooldownSec });
    if (ab.durationSec > 0) {
      if (activeAbilities.has(ab.id)) cancelAbility(ab.id, 'retriggered');
      activeAbilities.set(ab.id, { id: ab.id, ability: ab, remainingSec: ab.durationSec });
      for (const gt of ab.grantedActiveTags) tags.addTag(gt, 1);
    }
    for (const effSpec of ab.applyEffectsOnActivate) applyEffect(effSpec);
    totalActivations += 1;
    ab.onActivate?.({ abilityId: ab.id, context, simTimeSec });
    return { activated: true, reason: 'ok', abilityId: ab.id };
  }

  function step(dtSec = 1 / 60) {
    if (disposed) return;
    const dt = clampScalar(sanitizeFinite(dtSec, 1 / 60), 0, 1.0);
    simTimeSec += dt;
    for (const [id, cd] of Array.from(cooldowns.entries())) { cd.remainingSec -= dt; if (cd.remainingSec <= 1e-6) cooldowns.delete(id); }
    for (const [id, act] of Array.from(activeAbilities.entries())) {
      act.remainingSec -= dt;
      if (act.remainingSec <= 1e-6) { activeAbilities.delete(id); for (const gt of act.ability.grantedActiveTags) tags.removeTag(gt, 1); }
    }
    for (const eff of Array.from(activeEffects.values())) {
      eff.remainingSec -= dt;
      if (eff.periodSec > 1e-6 && eff.periodicDeltas.length > 0) {
        eff.periodAccumulator += dt;
        while (eff.periodAccumulator + 1e-9 >= eff.periodSec) {
          eff.periodAccumulator -= eff.periodSec;
          for (const d of eff.periodicDeltas) modifyAttributeBaseValue(d.attribute, d.value * eff.stacks);
          totalPeriodicTicks += 1;
        }
      }
      if (eff.remainingSec <= 1e-6) removeEffectByKey(eff.key);
    }
  }

  function getGasDebugSnapshot() {
    const attrSnap = {};
    for (const [k, a] of attributes.entries()) attrSnap[k] = { base: a.baseValue, current: a.currentValue, min: a.minValue, max: a.maxValue };
    return {
      schemaVersion: FT_GAS_SNAPSHOT_SCHEMA, ownerId: String(ownerId), simTimeSec: Number(simTimeSec.toFixed(4)),
      activeTags: tags.getActiveTags(), hierarchyTags: tags.getHierarchyTags(), attributes: attrSnap,
      abilities: Array.from(abilities.values()).map((ab) => {
        const cd = cooldowns.get(ab.id), chk = canActivateAbility(ab.id);
        const cdRem = cd ? Number(cd.remainingSec.toFixed(3)) : 0;
        return {
          id: ab.id, name: ab.name, active: activeAbilities.has(ab.id),
          cooldownRemainingSec: cdRem, cooldownRemaining: cdRem, cooldownTotalSec: ab.cooldownSec, cooldownSec: ab.cooldownSec,
          cooldownRatio: cd && cd.totalSec > 0 ? Number((cd.remainingSec / cd.totalSec).toFixed(3)) : 0,
          canActivate: chk.canActivate, ready: chk.canActivate, blockReason: chk.reason, blockedBy: chk.blockingTags,
        };
      }),
      effects: Array.from(activeEffects.values()).map((e) => ({
        id: e.id, name: e.name, stacks: e.stacks, maxStacks: e.maxStacks,
        remainingSec: Number(Math.max(0, e.remainingSec).toFixed(3)), durationSec: e.durationSec, grantedTags: e.grantedTags.slice(),
      })),
      stats: { totalActivations, totalBlocked, totalCanceled, totalPeriodicTicks, disposed },
    };
  }

  const clearAllEffects = () => { for (const k of Array.from(activeEffects.keys())) removeEffectByKey(k); };
  return {
    tags, defineAttribute, setAttributeBaseValue, modifyAttributeBaseValue,
    getAttributeValue: (name) => attributes.get(String(name))?.currentValue ?? null,
    getAttributeBaseValue: (name) => attributes.get(String(name))?.baseValue ?? null,
    applyEffect, removeEffect: removeEffectByKey, clearAllEffects,
    registerAbility, canActivateAbility, tryActivateAbility, cancelAbility, cancelAbilitiesWithTags,
    step, getGasDebugSnapshot,
    dispose() { disposed = true; clearAllEffects(); activeAbilities.clear(); cooldowns.clear(); tags.clear(); },
  };
}
