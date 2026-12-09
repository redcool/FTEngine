// StorySchemaValidator.js — 通用配置化剧情 .story.json（Schema v1.0）零依赖静态校验器。
// 职责：校验必填顶层字段、触发器、6 类原子指令与 parallel 并行轨、goto 目标存在性、环路/非法坐标/未声明角色告警。

export const STORY_SCHEMA_VERSION = 1;

export const STORY_TRIGGER_TYPES = Object.freeze({
  AFTER_DIALOGUE: 'after_dialogue',
  ENTER_ZONE: 'enter_zone',
  BINOCULARS_SPOT: 'binoculars_spot',
  FLAG_CHANGED: 'flag_changed',
  MANUAL: 'manual',
});

export const STORY_STEP_TYPES = Object.freeze({
  DIALOGUE: 'dialogue',
  ACTOR_MOVE: 'actor_move',
  CHOICE: 'choice',
  CUE: 'cue',
  STATE: 'state',
  WAIT: 'wait',
  PARALLEL: 'parallel',
});

export const DIALOGUE_MODES = Object.freeze({
  BARK: 'bark',
  MODAL: 'modal',
});

export const MOVE_SPEED_PRESETS = Object.freeze({
  walk: 1.9,
  jog: 3.6,
  run: 5.4,
});

const VALID_TRIGGER_SET = new Set(Object.values(STORY_TRIGGER_TYPES));
const VALID_STEP_SET = new Set(Object.values(STORY_STEP_TYPES));
const VALID_DIALOGUE_MODE_SET = new Set(Object.values(DIALOGUE_MODES));

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidVec3(vec) {
  return (
    Array.isArray(vec) &&
    vec.length === 3 &&
    vec.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function validateAnchorOrVec3(value, fieldLabel, errors) {
  if (value === undefined || value === null) return;
  if (isNonEmptyString(value)) return;
  if (isValidVec3(value)) return;
  errors.push(`${fieldLabel} 必须是命名锚点字符串或 3 维有限数值坐标 [x, y, z]`);
}

function validateSpeedSpec(speed, fieldLabel, errors) {
  if (speed === undefined || speed === null) return;
  if (typeof speed === 'string' && Object.prototype.hasOwnProperty.call(MOVE_SPEED_PRESETS, speed)) return;
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0 && speed <= 30) return;
  errors.push(`${fieldLabel} 速度非法：应为 "walk"|"jog"|"run" 或 (0, 30] m/s 数值`);
}

function checkActorDeclared(actorId, declaredActors, hasDeclaredList, contextLabel, warnings) {
  if (!hasDeclaredList || !isNonEmptyString(actorId)) return;
  if (!declaredActors.has(actorId.trim())) {
    warnings.push(`${contextLabel} 引用了未在顶层 actors 中声明的角色 "${actorId}"`);
  }
}

/**
 * 校验单份 .story.json 剧本配置是否满足 Schema v1.0 规范。
 * @param {object} story - 待校验剧本对象。
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }} 静态校验结果。
 */
export function validateStoryScript(story) {
  const errors = [];
  const warnings = [];

  if (!story || typeof story !== 'object') {
    return { valid: false, errors: ['剧情配置必须是非空对象'], warnings };
  }

  if (story.schemaVersion !== STORY_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须为 ${STORY_SCHEMA_VERSION}，实际为 ${String(story.schemaVersion)}`);
  }

  if (!isNonEmptyString(story.id)) {
    errors.push('缺少非空字符串 id');
  }
  if (!isNonEmptyString(story.title)) {
    errors.push('缺少非空字符串 title');
  }

  // 触发器校验
  if (!story.trigger || typeof story.trigger !== 'object') {
    errors.push('缺少 trigger 触发器配置对象');
  } else {
    if (!VALID_TRIGGER_SET.has(story.trigger.type)) {
      errors.push(`trigger.type "${String(story.trigger.type)}" 非法，允许值：${[...VALID_TRIGGER_SET].join(', ')}`);
    }
    if (story.trigger.requireFlags !== undefined && !Array.isArray(story.trigger.requireFlags)) {
      errors.push('trigger.requireFlags 必须为字符串数组');
    }
    if (story.trigger.forbidFlags !== undefined && !Array.isArray(story.trigger.forbidFlags)) {
      errors.push('trigger.forbidFlags 必须为字符串数组');
    }
  }

  const hasDeclaredActors = Array.isArray(story.actors) && story.actors.length > 0;
  const declaredActors = new Set(
    hasDeclaredActors ? story.actors.filter((a) => isNonEmptyString(a)).map((a) => a.trim()) : []
  );

  if (!Array.isArray(story.steps) || story.steps.length === 0) {
    errors.push('steps 必须为非空指令数组');
    return { valid: false, errors, warnings };
  }

  // 先收集顶层所有具名步骤 ID 与索引（用于 goto 目标存在性与环路风险检测）
  const stepIndexById = new Map();
  for (let i = 0; i < story.steps.length; i += 1) {
    const st = story.steps[i];
    if (st && isNonEmptyString(st.id)) {
      const id = st.id.trim();
      if (stepIndexById.has(id)) {
        errors.push(`steps[${i}] 的步骤 id "${id}" 重复定义`);
      } else {
        stepIndexById.set(id, i);
      }
    }
  }

  function validateStep(step, pathLabel, topLevelIndex, inParallel) {
    if (!step || typeof step !== 'object') {
      errors.push(`${pathLabel} 必须是非空对象`);
      return;
    }
    if (!VALID_STEP_SET.has(step.type)) {
      errors.push(`${pathLabel} 指令类型 "${String(step.type)}" 未知`);
      return;
    }

    if (step.type === STORY_STEP_TYPES.DIALOGUE) {
      if (!isNonEmptyString(step.text)) {
        errors.push(`${pathLabel} (dialogue) 缺少非空台词 text`);
      }
      if (step.mode !== undefined && !VALID_DIALOGUE_MODE_SET.has(step.mode)) {
        errors.push(`${pathLabel} (dialogue) mode "${String(step.mode)}" 非法（仅允许 bark / modal）`);
      }
      if (step.durationSec !== undefined && (!Number.isFinite(Number(step.durationSec)) || Number(step.durationSec) <= 0)) {
        errors.push(`${pathLabel} (dialogue) durationSec 必须大于 0`);
      }
      checkActorDeclared(step.actor, declaredActors, hasDeclaredActors, pathLabel, warnings);
      return;
    }

    if (step.type === STORY_STEP_TYPES.ACTOR_MOVE) {
      if (!isNonEmptyString(step.actor)) {
        errors.push(`${pathLabel} (actor_move) 缺少非空 actor`);
      } else {
        checkActorDeclared(step.actor, declaredActors, hasDeclaredActors, pathLabel, warnings);
      }
      const hasTo = step.to !== undefined && step.to !== null && step.to !== '';
      const hasFollow = isNonEmptyString(step.follow);
      if (!hasTo && !hasFollow) {
        errors.push(`${pathLabel} (actor_move) 必须提供目标 to 或跟随目标 follow`);
      }
      validateAnchorOrVec3(step.from, `${pathLabel}.from`, errors);
      validateAnchorOrVec3(step.to, `${pathLabel}.to`, errors);
      if (step.offset !== undefined && !isValidVec3(step.offset)) {
        errors.push(`${pathLabel}.offset 必须是 3 维有限数值坐标 [x, y, z]`);
      }
      validateSpeedSpec(step.speed, `${pathLabel}.speed`, errors);
      if (step.stopDistance !== undefined && (!Number.isFinite(Number(step.stopDistance)) || Number(step.stopDistance) < 0)) {
        errors.push(`${pathLabel}.stopDistance 必须是非负有限数值`);
      }
      checkActorDeclared(step.follow, declaredActors, hasDeclaredActors, `${pathLabel}.follow`, warnings);
      checkActorDeclared(step.faceTarget, declaredActors, hasDeclaredActors, `${pathLabel}.faceTarget`, warnings);
      return;
    }

    if (step.type === STORY_STEP_TYPES.CHOICE) {
      if (inParallel) {
        errors.push(`${pathLabel} 不允许在 parallel 并行轨内嵌套 choice 交互分支`);
        return;
      }
      if (!Array.isArray(step.options) || step.options.length === 0) {
        errors.push(`${pathLabel} (choice) 必须提供非空 options 数组`);
        return;
      }
      const seenOptionIds = new Set();
      for (let oi = 0; oi < step.options.length; oi += 1) {
        const opt = step.options[oi];
        const optLabel = `${pathLabel}.options[${oi}]`;
        if (!opt || !isNonEmptyString(opt.id) || !isNonEmptyString(opt.label)) {
          errors.push(`${optLabel} 必须提供非空 id 与 label`);
          continue;
        }
        if (seenOptionIds.has(opt.id.trim())) {
          errors.push(`${optLabel} 选项 id "${opt.id}" 重复`);
        }
        seenOptionIds.add(opt.id.trim());

        if (opt.goto !== undefined && opt.goto !== null && opt.goto !== '') {
          if (!isNonEmptyString(opt.goto) || !stepIndexById.has(opt.goto.trim())) {
            errors.push(`${optLabel} 的 goto 目标 "${String(opt.goto)}" 在 steps 中不存在`);
          } else {
            const targetIdx = stepIndexById.get(opt.goto.trim());
            if (targetIdx <= topLevelIndex) {
              warnings.push(`${optLabel} 的 goto "${opt.goto}" 向前跳转至 steps[${targetIdx}]，存在环路风险`);
            }
          }
        }
      }
      return;
    }

    if (step.type === STORY_STEP_TYPES.CUE) {
      if (step.durationSec !== undefined && (!Number.isFinite(Number(step.durationSec)) || Number(step.durationSec) < 0)) {
        errors.push(`${pathLabel} (cue) durationSec 必须为非负数值`);
      }
      checkActorDeclared(step.actor, declaredActors, hasDeclaredActors, pathLabel, warnings);
      return;
    }

    if (step.type === STORY_STEP_TYPES.STATE) {
      if (step.setFlags !== undefined && (typeof step.setFlags !== 'object' || step.setFlags === null || Array.isArray(step.setFlags))) {
        errors.push(`${pathLabel} (state) setFlags 必须为键值对对象`);
      }
      return;
    }

    if (step.type === STORY_STEP_TYPES.WAIT) {
      const hasDur = Number.isFinite(Number(step.durationSec)) && Number(step.durationSec) > 0;
      const hasFlag = isNonEmptyString(step.untilFlag);
      if (!hasDur && !hasFlag) {
        errors.push(`${pathLabel} (wait) 必须提供大于 0 的 durationSec 或非空 untilFlag`);
      }
      return;
    }

    if (step.type === STORY_STEP_TYPES.PARALLEL) {
      if (inParallel) {
        errors.push(`${pathLabel} 暂不支持多层嵌套 parallel`);
        return;
      }
      if (!Array.isArray(step.tracks) || step.tracks.length === 0) {
        errors.push(`${pathLabel} (parallel) 必须提供非空 tracks 数组`);
        return;
      }
      if (step.waitMode !== undefined && step.waitMode !== 'all' && step.waitMode !== 'lead') {
        errors.push(`${pathLabel} (parallel) waitMode "${String(step.waitMode)}" 非法（仅允许 all / lead）`);
      }
      for (let ti = 0; ti < step.tracks.length; ti += 1) {
        validateStep(step.tracks[ti], `${pathLabel}.tracks[${ti}]`, topLevelIndex, true);
      }
    }
  }

  for (let i = 0; i < story.steps.length; i += 1) {
    validateStep(story.steps[i], `steps[${i}]`, i, false);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
