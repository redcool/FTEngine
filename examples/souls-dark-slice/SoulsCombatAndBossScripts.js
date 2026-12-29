// SoulsCombatAndBossScripts.js — 决策 #132 Wave 2 2.3× 重甲守卫 Boss 快慢刀/二阶段/韧性处决脚本与统一战斗 Schema 入口（<=360L）。
// 100% 基于 FtScriptBehavior × FtComponentSchema (storage: 'soa')，零 DOM / 零 Three.js 硬绑定。

import {
  FT_FIELD_TYPES,
  FtScriptBehavior,
  defineComponentSchema,
} from '../../foundation/scene-graph/index.js';
import { LIMGRAVE_SLICE_ANCHORS } from './SoulsHeightfieldCollision.js';
import {
  HERO_STATES,
  SoulsHeroControllerScript,
  dampAngleRad,
  setEntityTransformPose,
  wrapAngleRad,
} from './SoulsHeroControllerScript.js';

export { HERO_STATES, SoulsHeroControllerScript };

export const BOSS_STATES = Object.freeze([
  'patrol', 'chase',
  'windup_drag_sweep', 'strike_drag_sweep',
  'windup_leap_slam', 'strike_leap_slam',
  'windup_double_cleave', 'strike_double_1', 'strike_double_2',
  'phase2_burst', 'staggered', 'riposted', 'recover', 'dead',
]);

export class SoulsBossAiScript extends FtScriptBehavior {
  static componentType = 'SoulsBossAiScript';
  static executionOrder = 20;
  static schema = defineComponentSchema({
    type: 'SoulsBossAiScript',
    label: 'Souls Heavy Sentinel Boss AI',
    category: 'Gameplay',
    storage: 'soa',
    executionOrder: 20,
    fields: {
      hp: { type: FT_FIELD_TYPES.NUMBER, default: 680, min: 0, max: 5000 },
      maxHp: { type: FT_FIELD_TYPES.NUMBER, default: 680, min: 1, max: 5000 },
      poise: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 0, max: 300 },
      maxPoise: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 1, max: 300 },
      phase: { type: FT_FIELD_TYPES.NUMBER, default: 1, min: 1, max: 2, step: 1 },
      scaleFactor: { type: FT_FIELD_TYPES.NUMBER, default: 2.3, min: 1.0, max: 3.5 },
      collisionRadius: { type: FT_FIELD_TYPES.NUMBER, default: 1.38, min: 0.4, max: 4.0 },
      halberdReach: { type: FT_FIELD_TYPES.NUMBER, default: 4.55, min: 1.5, max: 8.0 },
      aggro: { type: FT_FIELD_TYPES.BOOLEAN, default: false },
      state: { type: FT_FIELD_TYPES.ENUM, options: BOSS_STATES, default: 'patrol' },
    },
  });

  start() {
    this.yaw = 0;
    this.stateTimer = 0;
    this.stateDuration = 0;
    this.strikeApplied = false;
    this.moveCursor = 0;
    this.poiseRegenTimer = 0;
    this.telegraphFactor = 0;
    this.rimPulse = 0;
    this.patrolAngle = 0;
    this.leapTargetX = 0;
    this.leapTargetZ = -10;
    const pos = this.gameObject.transform.localPosition;
    setEntityTransformPose(this.gameObject.transform, pos[0], pos[1], pos[2], this.yaw, this.props.scaleFactor);
  }

  get isRiposteOpen() { return this.props.state === 'staggered' && this.props.hp > 0; }
  _ctx() { return this.gameObject.world?.getSubsystem('soulsCombatContext') || null; }

  _enter(nextState, duration = 0) {
    this.props.state = nextState;
    this.stateTimer = 0;
    this.stateDuration = duration;
    this.strikeApplied = false;
    this.telegraphFactor = 0;
  }

  resetBossToPatrol() {
    const ctx = this._ctx();
    const sp = ctx?.heightfield?.anchors?.bossSpawnPos || LIMGRAVE_SLICE_ANCHORS.bossSpawnPos;
    const sy = ctx?.heightfield ? ctx.heightfield.sampleHeight(sp[0], sp[2]) : sp[1];
    this.props.hp = this.props.maxHp;
    this.props.poise = this.props.maxPoise;
    this.props.phase = 1;
    this.props.aggro = false;
    this.yaw = 0;
    this.rimPulse = 0;
    setEntityTransformPose(this.gameObject.transform, sp[0], sy, sp[2], this.yaw, this.props.scaleFactor);
    this._enter('patrol', 0);
  }

  triggerAggro() {
    if (this.props.aggro || this.props.hp <= 0) return;
    this.props.aggro = true;
    this._enter('chase', 0);
    this._ctx()?.emitEvent?.({ type: 'boss_aggro', pos: [...this.gameObject.transform.localPosition] });
  }

  beginRiposted() {
    if (this.props.hp <= 0) return;
    this._enter('riposted', 0.92);
  }

  applyRiposteDamage(damage = 180) {
    if (this.props.hp <= 0) return;
    this.props.poise = this.props.maxPoise;
    this.receiveHeroHit({ damage, poiseDamage: 0, heavy: true, isRiposte: true });
    if (this.props.hp > 0) this._enter('recover', 0.85);
  }

  receiveHeroHit({ damage = 45, poiseDamage = 18, heavy = false, isRiposte = false, hitPos = null } = {}) {
    if (this.props.hp <= 0 || this.props.state === 'phase2_burst') return false;
    if (!this.props.aggro) this.triggerAggro();
    const actualDmg = Math.max(1, Math.round(Number(damage) || 40));
    const nextHp = Math.max(0, this.props.hp - actualDmg);
    this.props.hp = nextHp;
    this.rimPulse = 1.0;
    this.poiseRegenTimer = 4.6;
    const bp = this.gameObject.transform.localPosition;
    const ctx = this._ctx();
    ctx?.emitEvent?.({
      type: 'boss_hit',
      damage: actualDmg,
      heavy,
      isRiposte,
      pos: hitPos || [bp[0], bp[1] + 2.1, bp[2]],
    });

    if (nextHp <= 0) {
      this._enter('dead', 999);
      ctx?.emitEvent?.({ type: 'boss_felled', pos: [...bp] });
      return true;
    }
    if (this.props.phase === 1 && nextHp <= this.props.maxHp * 0.5 && !isRiposte) {
      this.props.phase = 2;
      this.props.poise = this.props.maxPoise;
      this._enter('phase2_burst', 1.15);
      ctx?.emitEvent?.({ type: 'boss_phase2', pos: [...bp] });
      return true;
    }
    if (poiseDamage > 0 && this.props.state !== 'staggered' && this.props.state !== 'riposted') {
      const nextPoise = Math.max(0, this.props.poise - poiseDamage);
      this.props.poise = nextPoise;
      if (nextPoise <= 0) {
        this._enter('staggered', 3.25);
        ctx?.emitEvent?.({ type: 'boss_stagger', pos: [...bp] });
      }
    }
    return true;
  }

  _selectNextAttack(distToHero, heroPos) {
    const speedMul = this.props.phase === 2 ? 0.84 : 1.0;
    const pick = this.moveCursor % 3;
    this.moveCursor += 1;
    if (distToHero > 6.2 || pick === 1) {
      this.leapTargetX = heroPos[0];
      this.leapTargetZ = heroPos[2];
      this._enter('windup_leap_slam', 0.78 * speedMul);
      this._ctx()?.emitEvent?.({ type: 'boss_windup', move: 'leap_slam', pos: [...this.gameObject.transform.localPosition] });
    } else if (pick === 0) {
      this._enter('windup_drag_sweep', 1.12 * speedMul);
      this._ctx()?.emitEvent?.({ type: 'boss_windup', move: 'drag_sweep', pos: [...this.gameObject.transform.localPosition] });
    } else {
      this._enter('windup_double_cleave', 0.58 * speedMul);
      this._ctx()?.emitEvent?.({ type: 'boss_windup', move: 'double_cleave', pos: [...this.gameObject.transform.localPosition] });
    }
  }

  _checkStrikeHero(damage, reach, arcHalfRad, isAoe = false) {
    const hero = this._ctx()?.heroScript;
    if (!hero || hero.props.hp <= 0) return;
    const bp = this.gameObject.transform.localPosition;
    const hp = hero.gameObject.transform.localPosition;
    const dx = hp[0] - bp[0];
    const dz = hp[2] - bp[2];
    const dist = Math.hypot(dx, dz);
    if (dist > reach) return;
    if (!isAoe && Math.abs(wrapAngleRad(Math.atan2(dx, dz) - this.yaw)) > arcHalfRad) return;
    hero.receiveDamage(this.props.phase === 2 ? Math.round(damage * 1.15) : damage, bp[0], bp[2]);
  }

  update(dt) {
    const ctx = this._ctx();
    const hero = ctx?.heroScript;
    const hf = ctx?.heightfield;
    const tf = this.gameObject.transform;
    const bp = tf.localPosition;
    let x = bp[0];
    let z = bp[2];
    if (this.rimPulse > 0) this.rimPulse = Math.max(0, this.rimPulse - dt * 2.6);
    if (this.props.state === 'dead') return;

    if (this.poiseRegenTimer > 0) this.poiseRegenTimer = Math.max(0, this.poiseRegenTimer - dt);
    else if (this.props.state !== 'staggered' && this.props.poise < this.props.maxPoise) {
      this.props.poise = Math.min(this.props.maxPoise, this.props.poise + 14 * dt);
    }

    const arena = hf?.anchors?.bossArenaCenter || LIMGRAVE_SLICE_ANCHORS.bossArenaCenter;
    const hp = hero ? hero.gameObject.transform.localPosition : [0, 9, 50];
    const distHeroToArena = Math.hypot(hp[0] - arena[0], hp[2] - arena[2]);
    const distToHero = Math.hypot(hp[0] - x, hp[2] - z);

    if (!this.props.aggro) {
      if (hero && hero.props.hp > 0 && (distHeroToArena <= 22.0 || distToHero <= 18.0)) {
        this.triggerAggro();
      } else {
        this.patrolAngle += dt * 0.34;
        const tx = arena[0] + Math.sin(this.patrolAngle) * 7.5;
        const tz = arena[2] - 4.0 + Math.cos(this.patrolAngle) * 5.5;
        const dx = tx - x;
        const dz = tz - z;
        if (Math.hypot(dx, dz) > 0.25) {
          this.yaw = dampAngleRad(this.yaw, Math.atan2(dx, dz), 4.5, dt);
          x += Math.sin(this.yaw) * 1.85 * dt;
          z += Math.cos(this.yaw) * 1.85 * dt;
        }
        setEntityTransformPose(tf, x, hf ? hf.sampleHeight(x, z) : 0, z, this.yaw, this.props.scaleFactor);
        return;
      }
    }

    this.stateTimer += dt;
    const st = this.props.state;
    const targetYaw = Math.atan2(hp[0] - x, hp[2] - z);

    if (st === 'chase') {
      this.yaw = dampAngleRad(this.yaw, targetYaw, 6.2, dt);
      if (distToHero <= this.props.halberdReach * 0.94 || this.stateTimer >= 2.2) {
        this._selectNextAttack(distToHero, hp);
      } else {
        const moveSpd = this.props.phase === 2 ? 4.4 : 3.7;
        x += Math.sin(this.yaw) * moveSpd * dt;
        z += Math.cos(this.yaw) * moveSpd * dt;
      }
    } else if (st.startsWith('windup_')) {
      this.telegraphFactor = Math.min(1, this.stateTimer / Math.max(0.01, this.stateDuration));
      this.yaw = dampAngleRad(this.yaw, targetYaw, st === 'windup_leap_slam' ? 7.5 : 4.2, dt);
      if (st === 'windup_leap_slam') {
        x += (this.leapTargetX - x) * Math.min(1, dt * 2.6);
        z += (this.leapTargetZ - z) * Math.min(1, dt * 2.6);
      }
      if (this.stateTimer >= this.stateDuration) {
        if (st === 'windup_drag_sweep') {
          this._enter('strike_drag_sweep', 0.28);
          ctx?.emitEvent?.({ type: 'boss_swing', move: 'drag_sweep', phase: this.props.phase, yaw: this.yaw, pos: [x, bp[1], z] });
        } else if (st === 'windup_leap_slam') {
          this._enter('strike_leap_slam', 0.34);
          ctx?.emitEvent?.({ type: 'boss_slam', phase: this.props.phase, pos: [x, bp[1], z] });
        } else {
          this._enter('strike_double_1', 0.26);
          ctx?.emitEvent?.({ type: 'boss_swing', move: 'double_1', phase: this.props.phase, yaw: this.yaw, pos: [x, bp[1], z] });
        }
      }
    } else if (st === 'strike_drag_sweep') {
      x += Math.sin(this.yaw) * 4.5 * dt;
      z += Math.cos(this.yaw) * 4.5 * dt;
      if (!this.strikeApplied && this.stateTimer >= 0.08) {
        this.strikeApplied = true;
        this._checkStrikeHero(28, this.props.halberdReach + 0.35, 1.82, false);
      }
      if (this.stateTimer >= this.stateDuration) this._enter('recover', this.props.phase === 2 ? 0.68 : 0.88);
    } else if (st === 'strike_leap_slam') {
      if (!this.strikeApplied && this.stateTimer >= 0.06) {
        this.strikeApplied = true;
        this._checkStrikeHero(36, 5.25, Math.PI, true);
      }
      if (this.stateTimer >= this.stateDuration) this._enter('recover', this.props.phase === 2 ? 0.78 : 1.02);
    } else if (st === 'strike_double_1') {
      x += Math.sin(this.yaw) * 3.2 * dt;
      z += Math.cos(this.yaw) * 3.2 * dt;
      if (!this.strikeApplied && this.stateTimer >= 0.08) {
        this.strikeApplied = true;
        this._checkStrikeHero(22, this.props.halberdReach, 1.45, false);
      }
      if (this.stateTimer >= this.stateDuration) {
        this.yaw = dampAngleRad(this.yaw, targetYaw, 10, 0.12);
        this._enter('strike_double_2', 0.28);
        ctx?.emitEvent?.({ type: 'boss_swing', move: 'double_2', phase: this.props.phase, yaw: this.yaw, pos: [x, bp[1], z] });
      }
    } else if (st === 'strike_double_2') {
      x += Math.sin(this.yaw) * 3.6 * dt;
      z += Math.cos(this.yaw) * 3.6 * dt;
      if (!this.strikeApplied && this.stateTimer >= 0.08) {
        this.strikeApplied = true;
        this._checkStrikeHero(26, this.props.halberdReach + 0.2, 1.55, false);
      }
      if (this.stateTimer >= this.stateDuration) this._enter('recover', this.props.phase === 2 ? 0.66 : 0.86);
    } else if (st === 'phase2_burst') {
      this.telegraphFactor = 1.0;
      if (!this.strikeApplied && this.stateTimer >= 0.52) {
        this.strikeApplied = true;
        this._checkStrikeHero(24, 5.6, Math.PI, true);
        ctx?.emitEvent?.({ type: 'boss_phase2_shockwave', pos: [x, bp[1], z] });
      }
      if (this.stateTimer >= this.stateDuration) this._enter('chase', 0);
    } else if (st === 'staggered') {
      if (this.stateTimer >= this.stateDuration) {
        this.props.poise = this.props.maxPoise;
        this._enter('recover', 0.5);
      }
    } else if (st === 'recover' && this.stateTimer >= this.stateDuration) {
      this._enter('chase', 0);
    }

    const dxA = x - arena[0];
    const dzA = z - arena[2];
    const rA = Math.hypot(dxA, dzA);
    if (rA > 20.2) {
      x = arena[0] + (dxA / rA) * 20.2;
      z = arena[2] + (dzA / rA) * 20.2;
    }
    setEntityTransformPose(tf, x, hf ? hf.sampleHeight(x, z) : 0, z, this.yaw, this.props.scaleFactor);
  }
}

export function registerSoulsGameplaySchemas(registry) {
  registry.register(SoulsHeroControllerScript);
  registry.register(SoulsBossAiScript);
  return registry;
}
