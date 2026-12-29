// SoulsHeroControllerScript.js — 决策 #132 Wave 2 主角骑士魂系控制器脚本（<=360L）。
// 基于 FtScriptBehavior × FtComponentSchema (storage: 'soa')：移动、0.32s 无敌帧翻滚防滑步、3 连轻击、蓄力重击、致命处决、喝血瓶与赐福重生。

import {
  FT_FIELD_TYPES,
  FtScriptBehavior,
  defineComponentSchema,
} from '../../foundation/scene-graph/index.js';
import { LIMGRAVE_SLICE_ANCHORS } from './SoulsHeightfieldCollision.js';

export const HERO_STATES = Object.freeze([
  'idle', 'run', 'roll',
  'attack_light_1', 'attack_light_2', 'attack_light_3',
  'attack_heavy_charge', 'attack_heavy', 'riposte',
  'heal', 'hit_stagger', 'rest', 'dead',
]);

export function wrapAngleRad(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function dampAngleRad(cur, target, rate, dt) {
  const diff = wrapAngleRad(target - cur);
  return wrapAngleRad(cur + diff * Math.min(1, rate * dt));
}

export function setEntityTransformPose(tf, x, y, z, yaw, uniformScale = 1) {
  tf.setLocalPosition(x, y, z);
  const half = yaw * 0.5;
  tf.setLocalRotation(0, Math.sin(half), 0, Math.cos(half));
  tf.setLocalScale(uniformScale, uniformScale, uniformScale);
}

export class SoulsHeroControllerScript extends FtScriptBehavior {
  static componentType = 'SoulsHeroControllerScript';
  static executionOrder = 10;
  static schema = defineComponentSchema({
    type: 'SoulsHeroControllerScript',
    label: 'Souls Hero Controller',
    category: 'Gameplay',
    storage: 'soa',
    executionOrder: 10,
    fields: {
      hp: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 0, max: 500 },
      maxHp: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 1, max: 500 },
      stamina: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 0, max: 200 },
      maxStamina: { type: FT_FIELD_TYPES.NUMBER, default: 100, min: 1, max: 200 },
      flasks: { type: FT_FIELD_TYPES.NUMBER, default: 3, min: 0, max: 10 },
      maxFlasks: { type: FT_FIELD_TYPES.NUMBER, default: 3, min: 1, max: 10 },
      moveSpeed: { type: FT_FIELD_TYPES.NUMBER, default: 5.9, min: 1, max: 20 },
      rollSpeed: { type: FT_FIELD_TYPES.NUMBER, default: 10.8, min: 2, max: 25 },
      lockedOn: { type: FT_FIELD_TYPES.BOOLEAN, default: false },
      state: { type: FT_FIELD_TYPES.ENUM, options: HERO_STATES, default: 'idle' },
    },
  });

  start() {
    const pos = this.gameObject.transform.localPosition;
    this.yaw = Math.PI; // 出生正朝北 (-Z) 俯瞰全谷
    this.stateTimer = 0;
    this.stateDuration = 0;
    this.strikeApplied = false;
    this.queuedCombo = false;
    this.rollDirX = 0;
    this.rollDirZ = -1;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.rimPulse = 0;
    this.staminaRegenDelay = 0;
    setEntityTransformPose(this.gameObject.transform, pos[0], pos[1], pos[2], this.yaw, 1.0);
  }

  get isInvulnerable() {
    const st = this.props.state;
    if (st === 'riposte' || st === 'rest' || st === 'dead') return true;
    return st === 'roll' && this.stateTimer >= 0.04 && this.stateTimer <= 0.36;
  }

  _ctx() { return this.gameObject.world?.getSubsystem('soulsCombatContext') || null; }

  _enterState(nextState, duration = 0) {
    this.props.state = nextState;
    this.stateTimer = 0;
    this.stateDuration = duration;
    this.strikeApplied = false;
    if (nextState !== 'attack_light_1' && nextState !== 'attack_light_2') this.queuedCombo = false;
  }

  receiveDamage(amount, srcX = 0, srcZ = 0) {
    if (this.isInvulnerable || this.props.hp <= 0) return false;
    const dmg = Math.max(1, Number(amount) || 10);
    const nextHp = Math.max(0, this.props.hp - dmg);
    this.props.hp = nextHp;
    const pos = this.gameObject.transform.localPosition;
    const dx = pos[0] - srcX;
    const dz = pos[2] - srcZ;
    const d = Math.hypot(dx, dz) || 1;
    this.knockVelX = (dx / d) * 4.4;
    this.knockVelZ = (dz / d) * 4.4;
    this.rimPulse = 1.0;
    const ctx = this._ctx();
    ctx?.emitEvent?.({ type: 'hero_hit', damage: dmg, pos: [pos[0], pos[1] + 1.05, pos[2]] });
    if (nextHp <= 0) {
      this._enterState('dead', 999);
      this.props.lockedOn = false;
      ctx?.emitEvent?.({ type: 'hero_died', pos: [pos[0], pos[1], pos[2]] });
    } else {
      this._enterState('hit_stagger', 0.34);
    }
    return true;
  }

  respawnAtBonfire() {
    const ctx = this._ctx();
    const bf = ctx?.heightfield?.anchors?.bonfirePos || LIMGRAVE_SLICE_ANCHORS.bonfirePos;
    const rx = bf[0] - 1.5;
    const rz = bf[2] + 1.8;
    const ry = ctx?.heightfield ? ctx.heightfield.sampleHeight(rx, rz) : bf[1];
    this.props.hp = this.props.maxHp;
    this.props.stamina = this.props.maxStamina;
    this.props.flasks = this.props.maxFlasks;
    this.props.lockedOn = false;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.rimPulse = 0;
    this.yaw = Math.PI;
    setEntityTransformPose(this.gameObject.transform, rx, ry, rz, this.yaw, 1.0);
    this._enterState('idle', 0);
    ctx?.bossScript?.resetBossToPatrol?.();
    ctx?.emitEvent?.({ type: 'bonfire_rest', respawn: true, pos: [rx, ry, rz] });
  }

  triggerAction(action, dirHint = null) {
    if (this.props.state === 'dead') {
      if (action === 'interact' || action === 'respawn') this.respawnAtBonfire();
      return false;
    }
    const ctx = this._ctx();
    const st = this.props.state;
    if (action === 'lock_toggle') {
      const boss = ctx?.bossScript;
      this.props.lockedOn = Boolean(boss && boss.props.hp > 0 && !this.props.lockedOn);
      return true;
    }
    if (action === 'interact') {
      const bf = ctx?.heightfield?.anchors?.bonfirePos || LIMGRAVE_SLICE_ANCHORS.bonfirePos;
      const pos = this.gameObject.transform.localPosition;
      if (Math.hypot(pos[0] - bf[0], pos[2] - bf[2]) <= 4.35) {
        this.props.hp = this.props.maxHp;
        this.props.stamina = this.props.maxStamina;
        this.props.flasks = this.props.maxFlasks;
        this._enterState('rest', 0.65);
        ctx?.bossScript?.resetBossToPatrol?.();
        ctx?.emitEvent?.({ type: 'bonfire_rest', respawn: false, pos: [...bf] });
        return true;
      }
      return false;
    }
    if (action === 'roll') {
      const canCancel = st === 'idle' || st === 'run' || (st.startsWith('attack_light') && this.stateTimer > 0.34);
      if (!canCancel || this.props.stamina < 18) return false;
      this.props.stamina = Math.max(0, this.props.stamina - 22);
      this.staminaRegenDelay = 0.58;
      if (dirHint && Math.hypot(dirHint[0], dirHint[1]) > 0.1) {
        const len = Math.hypot(dirHint[0], dirHint[1]);
        this.rollDirX = dirHint[0] / len;
        this.rollDirZ = dirHint[1] / len;
        this.yaw = Math.atan2(this.rollDirX, this.rollDirZ);
      } else {
        this.rollDirX = Math.sin(this.yaw);
        this.rollDirZ = Math.cos(this.yaw);
      }
      this._enterState('roll', 0.54);
      ctx?.emitEvent?.({ type: 'hero_roll', pos: [...this.gameObject.transform.localPosition] });
      return true;
    }
    if (action === 'heal') {
      if ((st !== 'idle' && st !== 'run') || this.props.flasks <= 0) return false;
      this.props.flasks -= 1;
      this.props.hp = Math.min(this.props.maxHp, this.props.hp + 60);
      this._enterState('heal', 0.66);
      ctx?.emitEvent?.({ type: 'hero_heal', flasksLeft: this.props.flasks, pos: [...this.gameObject.transform.localPosition] });
      return true;
    }
    if (action === 'attack_light') {
      const boss = ctx?.bossScript;
      if (boss && boss.isRiposteOpen && this._distToBoss(boss) <= 3.65 && (st === 'idle' || st === 'run')) {
        this._faceBoss(boss);
        this._enterState('riposte', 0.86);
        boss.beginRiposted();
        ctx?.emitEvent?.({ type: 'hero_riposte_start', pos: [...this.gameObject.transform.localPosition] });
        return true;
      }
      if (st === 'attack_light_1' || st === 'attack_light_2') {
        if (this.stateTimer >= 0.14) this.queuedCombo = true;
        return true;
      }
      if ((st === 'idle' || st === 'run') && this.props.stamina >= 10) {
        this.props.stamina = Math.max(0, this.props.stamina - 14);
        this.staminaRegenDelay = 0.62;
        if (this.props.lockedOn && boss) this._faceBoss(boss);
        this._enterState('attack_light_1', 0.48);
        ctx?.emitEvent?.({ type: 'hero_swing', move: 'attack_light_1', yaw: this.yaw });
        return true;
      }
    }
    if (action === 'attack_heavy') {
      if ((st === 'idle' || st === 'run') && this.props.stamina >= 20) {
        this.props.stamina = Math.max(0, this.props.stamina - 26);
        this.staminaRegenDelay = 0.78;
        if (this.props.lockedOn && ctx?.bossScript) this._faceBoss(ctx.bossScript);
        this._enterState('attack_heavy_charge', 0.30);
        ctx?.emitEvent?.({ type: 'hero_heavy_charge', yaw: this.yaw });
        return true;
      }
    }
    return false;
  }

  _distToBoss(boss) {
    const hp = this.gameObject.transform.localPosition;
    const bp = boss.gameObject.transform.localPosition;
    return Math.hypot(bp[0] - hp[0], bp[2] - hp[2]);
  }

  _faceBoss(boss) {
    if (!boss || boss.props.hp <= 0) return;
    const hp = this.gameObject.transform.localPosition;
    const bp = boss.gameObject.transform.localPosition;
    this.yaw = Math.atan2(bp[0] - hp[0], bp[2] - hp[2]);
  }

  _tryHitBoss(damage, poiseDamage, reach = 3.1, heavy = false) {
    const boss = this._ctx()?.bossScript;
    if (!boss || boss.props.hp <= 0) return;
    const hp = this.gameObject.transform.localPosition;
    const bp = boss.gameObject.transform.localPosition;
    const dx = bp[0] - hp[0];
    const dz = bp[2] - hp[2];
    const dist = Math.hypot(dx, dz);
    if (dist > reach + boss.props.collisionRadius) return;
    if (Math.abs(wrapAngleRad(Math.atan2(dx, dz) - this.yaw)) <= 1.28 || dist < 1.9) {
      boss.receiveHeroHit({ damage, poiseDamage, heavy, hitPos: [hp[0] + dx * 0.55, hp[1] + 1.35, hp[2] + dz * 0.55] });
    }
  }

  update(dt) {
    const ctx = this._ctx();
    const input = ctx?.input || { moveX: 0, moveZ: 0, cameraYaw: 0 };
    const hf = ctx?.heightfield;
    const tf = this.gameObject.transform;
    const pos = tf.localPosition;
    const x = pos[0];
    const z = pos[2];

    if (this.rimPulse > 0) this.rimPulse = Math.max(0, this.rimPulse - dt * 2.8);
    if (this.staminaRegenDelay > 0) this.staminaRegenDelay = Math.max(0, this.staminaRegenDelay - dt);
    else if (this.props.state === 'idle' || this.props.state === 'run') {
      this.props.stamina = Math.min(this.props.maxStamina, this.props.stamina + 30 * dt);
    }

    const st = this.props.state;
    this.stateTimer += dt;
    let vx = this.knockVelX;
    let vz = this.knockVelZ;
    this.knockVelX *= Math.exp(-9 * dt);
    this.knockVelZ *= Math.exp(-9 * dt);

    const camYaw = Number.isFinite(input.cameraYaw) ? input.cameraYaw : 0;
    const fwdX = -Math.sin(camYaw);
    const fwdZ = -Math.cos(camYaw);
    const rightX = Math.cos(camYaw);
    const rightZ = -Math.sin(camYaw);
    let wishX = rightX * (Number(input.moveX) || 0) + fwdX * (Number(input.moveZ) || 0);
    let wishZ = rightZ * (Number(input.moveX) || 0) + fwdZ * (Number(input.moveZ) || 0);
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1) { wishX /= wishLen; wishZ /= wishLen; }

    if (st === 'idle' || st === 'run') {
      if (wishLen > 0.08) {
        vx += wishX * this.props.moveSpeed;
        vz += wishZ * this.props.moveSpeed;
        if (this.props.lockedOn && ctx?.bossScript?.props.hp > 0) {
          const bp = ctx.bossScript.gameObject.transform.localPosition;
          this.yaw = dampAngleRad(this.yaw, Math.atan2(bp[0] - x, bp[2] - z), 14, dt);
        } else {
          this.yaw = dampAngleRad(this.yaw, Math.atan2(wishX, wishZ), 13, dt);
        }
        if (st !== 'run') this.props.state = 'run';
      } else if (st !== 'idle') {
        this.props.state = 'idle';
      }
    } else if (st === 'roll') {
      const tNorm = Math.min(1, this.stateTimer / Math.max(0.01, this.stateDuration));
      const decay = tNorm < 0.48 ? 1.0 : Math.max(0.08, 1.0 - ((tNorm - 0.48) / 0.52) * 0.92);
      vx += this.rollDirX * this.props.rollSpeed * decay;
      vz += this.rollDirZ * this.props.rollSpeed * decay;
      if (this.stateTimer >= this.stateDuration) this._enterState('idle', 0);
    } else if (st === 'attack_light_1' || st === 'attack_light_2' || st === 'attack_light_3') {
      if (this.stateTimer < 0.22) {
        vx += Math.sin(this.yaw) * 2.1;
        vz += Math.cos(this.yaw) * 2.1;
      }
      if (!this.strikeApplied && this.stateTimer >= 0.19) {
        this.strikeApplied = true;
        const dmg = st === 'attack_light_1' ? 44 : (st === 'attack_light_2' ? 52 : 68);
        const poise = st === 'attack_light_1' ? 18 : (st === 'attack_light_2' ? 22 : 28);
        this._tryHitBoss(dmg, poise, 3.15, st === 'attack_light_3');
      }
      if (this.queuedCombo && this.stateTimer >= 0.34 && this.props.stamina >= 10 && st !== 'attack_light_3') {
        const nextSt = st === 'attack_light_1' ? 'attack_light_2' : 'attack_light_3';
        this.props.stamina = Math.max(0, this.props.stamina - 14);
        this.staminaRegenDelay = 0.62;
        if (this.props.lockedOn && ctx?.bossScript) this._faceBoss(ctx.bossScript);
        this._enterState(nextSt, nextSt === 'attack_light_3' ? 0.56 : 0.48);
        ctx?.emitEvent?.({ type: 'hero_swing', move: nextSt, yaw: this.yaw });
      } else if (this.stateTimer >= this.stateDuration) {
        this._enterState('idle', 0);
      }
    } else if (st === 'attack_heavy_charge') {
      if (this.stateTimer >= this.stateDuration) {
        this._enterState('attack_heavy', 0.46);
        ctx?.emitEvent?.({ type: 'hero_swing', move: 'attack_heavy', heavy: true, yaw: this.yaw });
      }
    } else if (st === 'attack_heavy') {
      if (this.stateTimer < 0.24) {
        vx += Math.sin(this.yaw) * 3.4;
        vz += Math.cos(this.yaw) * 3.4;
      }
      if (!this.strikeApplied && this.stateTimer >= 0.18) {
        this.strikeApplied = true;
        this._tryHitBoss(98, 46, 3.45, true);
      }
      if (this.stateTimer >= this.stateDuration) this._enterState('idle', 0);
    } else if (st === 'riposte') {
      if (!this.strikeApplied && this.stateTimer >= 0.38) {
        this.strikeApplied = true;
        ctx?.bossScript?.applyRiposteDamage?.(180);
      }
      if (this.stateTimer >= this.stateDuration) this._enterState('idle', 0);
    } else if ((st === 'heal' || st === 'hit_stagger' || st === 'rest') && this.stateTimer >= this.stateDuration) {
      this._enterState('idle', 0);
    }

    const dynObs = [...(ctx?.obstacles || [])];
    const boss = ctx?.bossScript;
    if (boss && boss.props.hp > 0) {
      const bp = boss.gameObject.transform.localPosition;
      dynObs.push({ x: bp[0], z: bp[2], radius: boss.props.collisionRadius });
    }
    const moved = hf
      ? hf.resolveCharacterMovement({ x, z, nextX: x + vx * dt, nextZ: z + vz * dt, radius: 0.46, obstacles: dynObs })
      : { x: x + vx * dt, y: pos[1], z: z + vz * dt };
    setEntityTransformPose(tf, moved.x, moved.y, moved.z, this.yaw, 1.0);
  }
}
