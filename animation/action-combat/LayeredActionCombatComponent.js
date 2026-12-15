// LayeredActionCombatComponent.js — FTEngine v0.5.5.0 L2 魂系四层动作混合组件（<= 340L，零每帧 GC）。
// 架构铁律（DESIGN-ENG-ANIM-ACTION-001 & SPEC-ENG-ROBUSTNESS-001 R1~R8）：
//   1. 挂载于 @ft/common/scene-graph GameObject，严格单向只读消费 InputSnapshot（零反控、零 import input/）；
//   2. 驱动 CharacterAnimationComponent 与 @ft/common/anim-texture MultiClipBlendTree 四层混合：
//      L0 Base（全身状态/交叉淡入）+ L1 Masked（上半身举盾/瞄准）+ L2 Additive（机甲双肩炮后坐力/T0 微颤）+ L3 IK 白名单；
//   3. 常规 <=5 槽位、硬上限 <=10 槽位、0 额外纹理槽，原生兼容 FTAT v2 (2-Texel Pos+Quat) 与 FTAT v1；
//   4. 零拷贝直连 FT Statistics（输出实时状态、相位、槽位占用、ftatLayout 与双肩炮开火统计）。

import { Component } from '@ft/common/scene-graph/index.js';
import {
  DEFAULT_NORMAL_ACTIVE_SLOTS,
  FTAT_LAYOUT,
  HARD_MAX_ACTIVE_SLOTS,
  advanceMultiClipBlendState,
  createBoneMaskFromNames,
  createMultiClipBlendState,
  packMultiClipBlendBuffer,
  setBlendLayerWeight,
  upsertBlendLayer,
} from '@ft/common/anim-texture/index.js';
import {
  SECONDARY_ACTION_MODES,
  createSoulsMeleeMoveSetProfile,
} from './ActionGraphSchema.js';
import { ActionPhaseAndComboEvaluator } from './ActionPhaseAndComboEvaluator.js';

const DEFAULT_UPPER_BODY_MATCHERS = Object.freeze(['spine', 'chest', 'neck', 'head', 'shoulder', 'arm', 'hand', 'cannon', 'turret']);
const DEFAULT_SHOULDER_MATCHERS = Object.freeze(['shoulder', 'cannon', 'arm', 'spine2', 'chest']);

export class LayeredActionCombatComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'LayeredActionCombatComponent', enabled: options.enabled !== false });
    this.evaluator = new ActionPhaseAndComboEvaluator(options.profile || createSoulsMeleeMoveSetProfile());
    this.characterAnimation = options.characterAnimation || null;
    this.atlas = options.atlas || this.characterAnimation?.atlas || null;
    this._inputSnapshotProvider = typeof options.inputSnapshotProvider === 'function' ? options.inputSnapshotProvider : null;
    this._clipAliasMap = options.clipAliases || null;
    this.crossFadeDurationSec = Math.max(0.02, Number(options.crossFadeDurationSec ?? 0.14));

    this.blendState = null;
    this._upperBodyMask = null;
    this._channelMask = null;
    this._channelLayerIds = [];
    this._prevBaseStateId = this.evaluator.currentState;
    this._prevBaseClip = null;
    this._crossFadeRemaining = 0;

    this._ikLayerActive = false;
    this._ikLayerWeight = 0;
    this._blendSlotBuffer = new Float32Array(HARD_MAX_ACTIVE_SLOTS * 4);
    this._lastPackedSlotCount = 0;
    this._stepCount = 0;

    this._telemetry = {
      profileId: this.evaluator.profile.id,
      stateId: this.evaluator.currentState,
      clipName: this.evaluator.out.clipName,
      normalizedTime: 0,
      phaseLabel: 'idle',
      hasHyperArmor: false,
      rootVelocityScale: 0,
      weaponStance: this.evaluator.weaponStance,
      secondaryMode: this.evaluator.out.secondaryMode,
      guardActive: false,
      aimActive: false,
      guardCounterWindowActive: false,
      t2CounterWindowActive: false,
      chargeRatio: 0,
      activeBlendSlots: 0,
      baseBlendSlots: 0,
      maskedBlendSlots: 0,
      additiveBlendSlots: 0,
      normalSlotBudget: DEFAULT_NORMAL_ACTIVE_SLOTS,
      hardMaxSlots: HARD_MAX_ACTIVE_SLOTS,
      exceededNormalBudget: false,
      trimmedAdditiveCount: 0,
      extraTextureSlotsUsed: 0,
      ftatLayout: 'none',
      texelsPerBone: 0,
      ikLayerActive: false,
      activeAdditiveChannelCount: 0,
      totalCannonFires: 0,
      stepCount: 0,
    };

    if (this.atlas) this._initBlendTree(this.atlas, options);
  }

  onAttach() {
    if (!this.characterAnimation && this.gameObject) {
      this.characterAnimation = this.gameObject.getComponent('CharacterAnimationComponent');
      if (!this.atlas && this.characterAnimation?.atlas) {
        this._initBlendTree(this.characterAnimation.atlas);
      }
    }
  }

  setInputSnapshotProvider(providerFn) {
    this._inputSnapshotProvider = typeof providerFn === 'function' ? providerFn : null;
  }

  setMoveSetProfile(profile) {
    this.evaluator.setProfile(profile);
    this._prevBaseStateId = this.evaluator.currentState;
    this._crossFadeRemaining = 0;
    this._rebuildChannelLayerIds();
    this._telemetry.profileId = profile.id;
    this._telemetry.weaponStance = this.evaluator.weaponStance;
    if (this.atlas) this._initBlendTree(this.atlas);
  }

  setWeaponStance(stance) {
    this.evaluator.setWeaponStance(stance);
    this._telemetry.weaponStance = stance;
    this._telemetry.secondaryMode = this.evaluator.out.secondaryMode;
  }

  setAirborne(airborne) {
    this.evaluator.setAirborne(airborne);
  }

  setCrouching(crouching) {
    this.evaluator.setCrouching(crouching);
  }

  setIkLayerWeight(weight) {
    const w = Math.max(0, Math.min(1, Number(weight) || 0));
    this._ikLayerWeight = w;
    this._ikLayerActive = w > 0.001;
    this._telemetry.ikLayerActive = this._ikLayerActive;
  }

  notifyBlockImpact(options) {
    return this.evaluator.notifyBlockImpact(options);
  }

  triggerHitReaction(tier, options) {
    return this.evaluator.triggerHitReaction(tier, options);
  }

  triggerCriticalRiposte() {
    return this.evaluator.triggerCriticalRiposte();
  }

  _rebuildChannelLayerIds() {
    this._channelLayerIds.length = 0;
    const channels = this.evaluator.additiveChannelStates;
    for (let i = 0; i < channels.length; i += 1) {
      this._channelLayerIds.push(`l2_ch_${channels[i].id}`);
    }
  }

  _resolveAtlasClip(preferredClip) {
    if (!this.atlas || !this.atlas.clips || this.atlas.clips.length === 0) return preferredClip;
    const mapped = this._clipAliasMap && this._clipAliasMap[preferredClip] ? this._clipAliasMap[preferredClip] : preferredClip;
    if (this.atlas.clipMap?.has(mapped)) return mapped;
    const fallbackName = this.atlas.clips[0].name;
    return fallbackName;
  }

  _initBlendTree(atlas, options = {}) {
    this.atlas = atlas;
    this._rebuildChannelLayerIds();
    const profile = this.evaluator.profile;
    const maxSlots = Math.min(HARD_MAX_ACTIVE_SLOTS, Math.max(2, Number(profile.maxActiveBlendSlots ?? HARD_MAX_ACTIVE_SLOTS)));
    const normalBudget = Math.min(maxSlots, Math.max(1, Number(profile.normalSlotBudget ?? DEFAULT_NORMAL_ACTIVE_SLOTS)));
    const initialClip = this._resolveAtlasClip(this.evaluator.out.clipName);

    this.blendState = createMultiClipBlendState(
      atlas,
      [
        { layerId: 'l0_curr', clipName: initialClip, layerMode: 'base', weight: 1.0, priority: 100 },
        { layerId: 'l0_prev', clipName: initialClip, layerMode: 'base', weight: 0.0, priority: 90 },
      ],
      { maxActiveClips: maxSlots, normalSlotBudget: normalBudget }
    );

    this._upperBodyMask = options.upperBodyMask || createBoneMaskFromNames(atlas, DEFAULT_UPPER_BODY_MATCHERS, 0, 1);
    this._channelMask = options.channelMask || createBoneMaskFromNames(atlas, DEFAULT_SHOULDER_MATCHERS, 0, 1);

    // 预登记 L1 上半身遮罩层与 L2 叠加层（初始权重 0，运行期仅改权重，零每帧对象分配）
    const upperClip = this._resolveAtlasClip(profile.upperBodyClips?.guardShield || initialClip);
    upsertBlendLayer(this.blendState, atlas, {
      layerId: 'l1_upper_secondary', clipName: upperClip, layerMode: 'masked',
      boneMask: this._upperBodyMask, weight: 0.0, priority: 80,
    });
    const flinchClip = this._resolveAtlasClip(profile.additiveClips?.microFlinch || initialClip);
    upsertBlendLayer(this.blendState, atlas, {
      layerId: 'l2_t0_flinch', clipName: flinchClip, layerMode: 'additive',
      boneMask: this._upperBodyMask, weight: 0.0, priority: 40,
    });

    const channels = this.evaluator.additiveChannelStates;
    for (let i = 0; i < channels.length; i += 1) {
      const ch = channels[i];
      upsertBlendLayer(this.blendState, atlas, {
        layerId: this._channelLayerIds[i],
        clipName: this._resolveAtlasClip(ch.clipName),
        layerMode: 'additive',
        boneMask: this._channelMask,
        weight: 0.0,
        priority: 70 - i,
      });
    }

    if (this.characterAnimation) {
      this.characterAnimation.blendState = this.blendState;
    }

    const isV2 = atlas.layout === FTAT_LAYOUT.POS_QUAT_2TEXEL || atlas.texelsPerBone === 2;
    this._telemetry.ftatLayout = isV2 ? 'ftat_v2_pos_quat_2texel' : 'ftat_v1_matrix_3x4';
    this._telemetry.texelsPerBone = isV2 ? 2 : 3;
    this._telemetry.normalSlotBudget = normalBudget;
    this._telemetry.hardMaxSlots = maxSlots;
  }

  _syncBlendLayers(dt) {
    if (!this.blendState || !this.atlas) return;
    const out = this.evaluator.out;
    const currClip = this._resolveAtlasClip(out.clipName);

    // L0 Base 交叉淡入淡出
    if (out.stateId !== this._prevBaseStateId) {
      const prevClip = this._prevBaseClip || currClip;
      this._crossFadeRemaining = this.crossFadeDurationSec;
      upsertBlendLayer(this.blendState, this.atlas, { layerId: 'l0_prev', clipName: prevClip, weight: 1.0 });
      upsertBlendLayer(this.blendState, this.atlas, { layerId: 'l0_curr', clipName: currClip, playTimeSeconds: 0, weight: 0.01 });
      this._prevBaseStateId = out.stateId;
    }
    this._prevBaseClip = currClip;

    if (this._crossFadeRemaining > 0) {
      this._crossFadeRemaining = Math.max(0, this._crossFadeRemaining - dt);
      const t = 1 - this._crossFadeRemaining / this.crossFadeDurationSec;
      setBlendLayerWeight(this.blendState, 'l0_curr', Math.max(0.001, t));
      setBlendLayerWeight(this.blendState, 'l0_prev', Math.max(0, 1 - t));
    } else {
      setBlendLayerWeight(this.blendState, 'l0_curr', 1.0);
      setBlendLayerWeight(this.blendState, 'l0_prev', 0.0);
    }

    // L1 Masked 上半身（举盾 / 武器防御 / 远程瞄准）
    const upperClips = this.evaluator.profile.upperBodyClips || {};
    if (out.guardActive || out.aimActive) {
      const desiredUpper = out.aimActive
        ? upperClips.aimUpper
        : out.secondaryMode === SECONDARY_ACTION_MODES.GUARD_SHIELD
          ? upperClips.guardShield
          : upperClips.guardWeapon;
      upsertBlendLayer(this.blendState, this.atlas, {
        layerId: 'l1_upper_secondary',
        clipName: this._resolveAtlasClip(desiredUpper || currClip),
        weight: 1.0,
      });
    } else {
      setBlendLayerWeight(this.blendState, 'l1_upper_secondary', 0.0);
    }

    // L2 Additive：T0 轻受击微颤 + 机甲双肩炮独立并发后坐力通道
    setBlendLayerWeight(this.blendState, 'l2_t0_flinch', out.t0MicroFlinchWeight);

    const channels = this.evaluator.additiveChannelStates;
    let totalFires = 0;
    for (let i = 0; i < channels.length; i += 1) {
      const ch = channels[i];
      totalFires += ch.fireCount;
      const w = ch.activeRemaining > 0 ? (ch.activeRemaining / ch.durationSec) * ch.recoilLayerWeight : 0;
      setBlendLayerWeight(this.blendState, this._channelLayerIds[i], w);
    }
    this._telemetry.totalCannonFires = totalFires;

    advanceMultiClipBlendState(this.blendState, this.atlas, dt);
    const packed = packMultiClipBlendBuffer(this.blendState, this.atlas, this._blendSlotBuffer);
    this._lastPackedSlotCount = packed.activeClipCount;

    this._telemetry.activeBlendSlots = packed.activeClipCount;
    this._telemetry.baseBlendSlots = packed.baseClipCount;
    this._telemetry.maskedBlendSlots = packed.maskedClipCount;
    this._telemetry.additiveBlendSlots = packed.additiveClipCount;
    this._telemetry.exceededNormalBudget = packed.stats.exceededNormalBudget;
    this._telemetry.trimmedAdditiveCount = packed.trimmedAdditiveCount;
  }

  /** 单向消费只读 InputSnapshot 推进四层动作混合（零每帧 GC）。 */
  stepWithInput(snapshot, deltaSeconds = 1 / 60) {
    const dt = Number.isFinite(Number(deltaSeconds)) ? Math.max(0, Number(deltaSeconds)) : 0;
    const out = this.evaluator.step(snapshot, dt);
    this._syncBlendLayers(dt);
    this._stepCount += 1;

    const tel = this._telemetry;
    tel.stateId = out.stateId;
    tel.clipName = out.clipName;
    tel.normalizedTime = out.normalizedTime;
    tel.phaseLabel = out.inActive ? 'active' : out.inWindup ? 'windup' : out.inCancelWindow ? 'cancel' : out.inRecovery ? 'recovery' : 'loop';
    tel.hasHyperArmor = out.hasHyperArmor;
    tel.rootVelocityScale = out.rootVelocityScale;
    tel.secondaryMode = out.secondaryMode;
    tel.guardActive = out.guardActive;
    tel.aimActive = out.aimActive;
    tel.guardCounterWindowActive = out.guardCounterWindowActive;
    tel.t2CounterWindowActive = out.t2CounterWindowActive;
    tel.chargeRatio = out.chargeRatio;
    tel.activeAdditiveChannelCount = out.activeAdditiveChannelCount;
    tel.stepCount = this._stepCount;
    return out;
  }

  update(deltaSeconds) {
    const snap = this._inputSnapshotProvider ? this._inputSnapshotProvider() : null;
    this.stepWithInput(snap, deltaSeconds);
  }

  getBlendSlotBuffer() {
    return this._blendSlotBuffer;
  }

  getActiveBlendSlotCount() {
    return this._lastPackedSlotCount;
  }

  getTelemetry() {
    return this._telemetry;
  }

  onDestroy() {
    this._inputSnapshotProvider = null;
    this.blendState = null;
    this._upperBodyMask = null;
    this._channelMask = null;
    this._channelLayerIds.length = 0;
  }

  dispose() {
    this.onDestroy();
  }
}

export function createLayeredActionCombatComponent(options = {}) {
  return new LayeredActionCombatComponent(options);
}
