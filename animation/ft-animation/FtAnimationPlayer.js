// FtAnimationPlayer.js — 独立运行期属性动画播放器与通用目标绑定适配器（零 DOM、零编辑器依赖）。
// 预留面向 Stage 2 DayTimeAnimation（太阳/雾效/环境光曲线）与雷电闪光曲线的直接复用接口。

import {
  FT_ANIMATION_LOOP_MODES,
  FT_ANIMATION_VALUE_TYPES,
  normalizeAnimationClip,
} from './FtAnimationClip.js';
import { createFtAnimationEvaluator, wrapAnimationTime } from './FtAnimationEvaluator.js';

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 通用属性路径绑定适配器：
 * 支持点号路径写入普通 JS 对象、Three.js Object3D/Color/Vector3，以及注册自定义属性 setter（如昼夜/天气统一总线）。
 */
export function createFtAnimationTargetBinder(rootTarget = {}, customSetters = null) {
  const setters = new Map();
  if (customSetters && typeof customSetters === 'object') {
    for (const [pathKey, fn] of Object.entries(customSetters)) {
      if (typeof fn === 'function') setters.set(pathKey, fn);
    }
  }

  // 预拆分路径段缓存，避免播放循环里反复 split('.') 产生临时数组 GC
  const pathSegmentsCache = new Map();

  function getSegments(targetPath) {
    let segs = pathSegmentsCache.get(targetPath);
    if (!segs) {
      segs = targetPath.split('.');
      pathSegmentsCache.set(targetPath, segs);
    }
    return segs;
  }

  function registerSetter(targetPath, setterFn) {
    if (typeof targetPath === 'string' && typeof setterFn === 'function') {
      setters.set(targetPath, setterFn);
    }
  }

  function applyTrackSlot(slot) {
    const custom = setters.get(slot.targetPath);
    if (custom) {
      if (slot.valueType === FT_ANIMATION_VALUE_TYPES.VEC3 || slot.valueType === FT_ANIMATION_VALUE_TYPES.COLOR) {
        custom(slot.vec3[0], slot.vec3[1], slot.vec3[2], slot);
      } else if (slot.valueType === FT_ANIMATION_VALUE_TYPES.BOOL) {
        custom(slot.bool, slot);
      } else {
        custom(slot.scalar, slot);
      }
      return true;
    }

    if (!rootTarget || typeof rootTarget !== 'object') return false;
    const segs = getSegments(slot.targetPath);
    let obj = rootTarget;
    for (let i = 0; i < segs.length - 1; i += 1) {
      if (!obj || typeof obj !== 'object') return false;
      obj = obj[segs[i]];
    }
    if (!obj || typeof obj !== 'object') return false;
    const leafKey = segs[segs.length - 1];
    const current = obj[leafKey];

    if (slot.valueType === FT_ANIMATION_VALUE_TYPES.VEC3) {
      if (current && typeof current.set === 'function') {
        current.set(slot.vec3[0], slot.vec3[1], slot.vec3[2]);
      } else if (Array.isArray(current) && current.length >= 3) {
        current[0] = slot.vec3[0];
        current[1] = slot.vec3[1];
        current[2] = slot.vec3[2];
      } else if (current && typeof current === 'object' && 'x' in current) {
        current.x = slot.vec3[0];
        current.y = slot.vec3[1];
        current.z = slot.vec3[2];
      } else {
        obj[leafKey] = [slot.vec3[0], slot.vec3[1], slot.vec3[2]];
      }
      return true;
    }

    if (slot.valueType === FT_ANIMATION_VALUE_TYPES.COLOR) {
      if (current && typeof current.setRGB === 'function') {
        current.setRGB(slot.vec3[0], slot.vec3[1], slot.vec3[2]);
      } else if (Array.isArray(current) && current.length >= 3) {
        current[0] = slot.vec3[0];
        current[1] = slot.vec3[1];
        current[2] = slot.vec3[2];
      } else if (current && typeof current === 'object' && 'r' in current) {
        current.r = slot.vec3[0];
        current.g = slot.vec3[1];
        current.b = slot.vec3[2];
      } else {
        obj[leafKey] = [slot.vec3[0], slot.vec3[1], slot.vec3[2]];
      }
      return true;
    }

    if (slot.valueType === FT_ANIMATION_VALUE_TYPES.BOOL) {
      obj[leafKey] = slot.bool;
      return true;
    }

    obj[leafKey] = slot.scalar;
    return true;
  }

  function applySlots(slots) {
    let applied = 0;
    for (let i = 0; i < slots.length; i += 1) {
      if (applyTrackSlot(slots[i])) applied += 1;
    }
    return applied;
  }

  return {
    registerSetter,
    applyTrackSlot,
    applySlots,
  };
}

/**
 * 创建独立运行期 FTAnimation 播放器。
 */
export function createFtAnimationPlayer({
  clip: rawClip,
  binder = null,
  onEvent = null,
  loopMode: initialLoopMode = null,
  speed: initialSpeed = 1.0,
} = {}) {
  let clip = normalizeAnimationClip(rawClip);
  let evaluator = createFtAnimationEvaluator(clip);
  let activeBinder = binder;
  let eventCallback = typeof onEvent === 'function' ? onEvent : null;
  let loopMode = Object.values(FT_ANIMATION_LOOP_MODES).includes(initialLoopMode)
    ? initialLoopMode
    : clip.loopMode;
  let speed = sanitizeFinite(initialSpeed, 1.0);

  let playing = false;
  let rawTime = 0;
  let currentTime = 0;
  let eventsFiredCount = 0;
  let disposed = false;

  function dispatchEventsInInterval(prevT, nextT, inclusiveStart = false) {
    if (!eventCallback || clip.events.length === 0) return;
    const events = clip.events;
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      const hit = inclusiveStart
        ? ev.time >= prevT && ev.time <= nextT
        : ev.time > prevT && ev.time <= nextT;
      if (hit) {
        eventsFiredCount += 1;
        eventCallback(ev, currentTime);
      }
    }
  }

  function applyCurrentTime() {
    const slots = evaluator.evaluateAt(currentTime, loopMode);
    if (activeBinder && typeof activeBinder.applySlots === 'function') {
      activeBinder.applySlots(slots);
    }
    return slots;
  }

  function play() {
    if (disposed) return;
    playing = true;
  }

  function pause() {
    playing = false;
  }

  function stop() {
    playing = false;
    rawTime = 0;
    currentTime = 0;
    applyCurrentTime();
  }

  /**
   * 确定性跳转至任意时间戳；默认 fireEvents=false 防止进度条拖动/回溯误触发事件。
   */
  function seek(timeSec, { fireEvents = false } = {}) {
    if (disposed) return evaluator.outputSlots;
    const prevWrapped = currentTime;
    rawTime = Math.max(0, sanitizeFinite(timeSec, 0));
    currentTime = wrapAnimationTime(rawTime, clip.duration, loopMode);
    const slots = applyCurrentTime();
    if (fireEvents && currentTime >= prevWrapped) {
      dispatchEventsInInterval(prevWrapped, currentTime, prevWrapped === 0 && currentTime === 0);
    }
    return slots;
  }

  function update(dtSec = 1 / 60) {
    if (disposed || !playing) return evaluator.outputSlots;
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(dtSec, 0))) * speed;
    if (dt === 0) return evaluator.outputSlots;

    const prevWrapped = currentTime;
    const prevRaw = rawTime;
    rawTime = Math.max(0, rawTime + dt);
    currentTime = wrapAnimationTime(rawTime, clip.duration, loopMode);

    if (dt > 0) {
      if (loopMode === FT_ANIMATION_LOOP_MODES.ONCE) {
        dispatchEventsInInterval(prevWrapped, currentTime, prevRaw === 0);
        if (rawTime >= clip.duration) {
          playing = false;
        }
      } else if (loopMode === FT_ANIMATION_LOOP_MODES.LOOP) {
        if (currentTime >= prevWrapped) {
          dispatchEventsInInterval(prevWrapped, currentTime, prevRaw === 0);
        } else {
          // 跨周期回绕：先派发尾部 [prev, duration]，再派发新周期 [0, curr]
          dispatchEventsInInterval(prevWrapped, clip.duration, false);
          dispatchEventsInInterval(0, currentTime, true);
        }
      } else {
        // pingpong 仅在正向推进段派发
        if (currentTime >= prevWrapped) {
          dispatchEventsInInterval(prevWrapped, currentTime, prevRaw === 0);
        }
      }
    }

    return applyCurrentTime();
  }

  function setSpeed(nextSpeed) {
    speed = sanitizeFinite(nextSpeed, 1.0);
  }

  function setLoopMode(nextLoopMode) {
    if (Object.values(FT_ANIMATION_LOOP_MODES).includes(nextLoopMode)) {
      loopMode = nextLoopMode;
    }
  }

  function setClip(nextRawClip, { resetTime = true } = {}) {
    clip = normalizeAnimationClip(nextRawClip);
    evaluator = createFtAnimationEvaluator(clip);
    loopMode = clip.loopMode;
    if (resetTime) {
      rawTime = 0;
      currentTime = 0;
    } else {
      currentTime = wrapAnimationTime(rawTime, clip.duration, loopMode);
    }
    applyCurrentTime();
  }

  function setBinder(nextBinder) {
    activeBinder = nextBinder || null;
  }

  function setOnEvent(fn) {
    eventCallback = typeof fn === 'function' ? fn : null;
  }

  function getState() {
    return {
      animId: clip.animId,
      playing,
      currentTime,
      duration: clip.duration,
      speed,
      loopMode,
      eventsFiredCount,
    };
  }

  function getDiagnostics() {
    return {
      ...getState(),
      evaluator: evaluator.getDiagnostics(),
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    playing = false;
    activeBinder = null;
    eventCallback = null;
  }

  // 初始化采样首帧
  applyCurrentTime();

  return {
    get clip() {
      return clip;
    },
    get outputSlots() {
      return evaluator.outputSlots;
    },
    play,
    pause,
    stop,
    seek,
    update,
    setSpeed,
    setLoopMode,
    setClip,
    setBinder,
    setOnEvent,
    getState,
    getDiagnostics,
    dispose,
  };
}
