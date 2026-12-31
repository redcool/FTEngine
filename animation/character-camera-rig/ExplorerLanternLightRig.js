// ExplorerLanternLightRig.js — 老头环模式室内/洞穴/多层废楼主角随身弱补光契约（纯数学零 GC + 可选 Three.js PointLight 薄绑定）。
// 职责：
//   1. 配合保留实体屋顶后的真实室内/洞穴明暗氛围：在室外强日光下自动平滑收弱至 0（isActive=false，几乎零渲染开销）；
//   2. 进入室内/洞穴/地下掩体 Zone 后自动平滑点亮柔和暖色提灯/腰间战术补光，附带可选轻微呼吸微动，确保任何角落永不死黑；
//   3. 原生支持 100m 整格大世界原点漂移 applyOriginShift(dx, dy, dz) 与显式 dispose() 零泄漏回收。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';

export const LANTERN_ZONE_PRESETS = Object.freeze({
  outdoor: Object.freeze({
    targetIntensity: 0.0,
    colorHex: 0xffc98b,
    rangeMeters: 8.5,
  }),
  indoor: Object.freeze({
    targetIntensity: 1.35,
    colorHex: 0xffc98b,
    rangeMeters: 9.0,
  }),
  cave: Object.freeze({
    targetIntensity: 1.85,
    colorHex: 0xffb36b,
    rangeMeters: 11.5,
  }),
});

function clampNumber(value, minVal, maxVal) {
  if (value < minVal) return minVal;
  if (value > maxVal) return maxVal;
  return value;
}

function sanitizeNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function hexToRgb01(hex) {
  const v = Number(hex) >>> 0;
  return {
    r: ((v >> 16) & 255) / 255,
    g: ((v >> 8) & 255) / 255,
    b: (v & 255) / 255,
  };
}

/**
 * 创建主角随身弱补光控制器（零 GC 复用状态对象，零 DOM/Three.js 硬依赖）。
 * @param {object} [options] - 灯光参数与渐变速度配置。
 * @returns {object} ExplorerLanternLightRig 实例。
 */
export function createExplorerLanternLightRig(options = {}) {
  const outdoorIntensity = Math.max(0, sanitizeNumber(options.outdoorIntensity, LANTERN_ZONE_PRESETS.outdoor.targetIntensity));
  const indoorIntensity = Math.max(0, sanitizeNumber(options.indoorIntensity, LANTERN_ZONE_PRESETS.indoor.targetIntensity));
  const caveIntensity = Math.max(0, sanitizeNumber(options.caveIntensity, LANTERN_ZONE_PRESETS.caveIntensity ?? LANTERN_ZONE_PRESETS.cave.targetIntensity));
  const defaultColorHex = Number.isFinite(options.colorHex) ? options.colorHex : 0xffc98b;
  const caveColorHex = Number.isFinite(options.caveColorHex) ? options.caveColorHex : 0xffb36b;
  const indoorRangeMeters = Math.max(1.0, sanitizeNumber(options.rangeMeters, 9.0));
  const caveRangeMeters = Math.max(1.0, sanitizeNumber(options.caveRangeMeters, 11.5));
  const decay = clampNumber(sanitizeNumber(options.decay, 1.8), 0.5, 4.0);
  const fadeInSpeed = Math.max(0.5, sanitizeNumber(options.fadeInSpeed, 4.5));
  const fadeOutSpeed = Math.max(0.5, sanitizeNumber(options.fadeOutSpeed, 6.0));
  const offThreshold = clampNumber(sanitizeNumber(options.offThreshold, 0.01), 0.001, 0.1);
  const enableBreathing = options.enableBreathing !== false;
  const breathAmplitude = clampNumber(sanitizeNumber(options.breathAmplitude, 0.055), 0, 0.25);
  const breathFrequencyHz = clampNumber(sanitizeNumber(options.breathFrequencyHz, 1.15), 0.1, 5.0);

  const offsetLocal = Object.freeze({
    x: sanitizeNumber(options.offsetLocal?.x, 0.28),
    y: sanitizeNumber(options.offsetLocal?.y, 1.45),
    z: sanitizeNumber(options.offsetLocal?.z, 0.22),
  });

  let zoneMode = options.initialZone === 'cave' ? 'cave' : options.initialZone === 'indoor' ? 'indoor' : 'outdoor';
  let userEnabled = options.enabled !== false;
  let customMultiplier = 1.0;
  let baseIntensity =
    zoneMode === 'cave' ? caveIntensity : zoneMode === 'indoor' ? indoorIntensity : outdoorIntensity;
  let currentRangeMeters = zoneMode === 'cave' ? caveRangeMeters : indoorRangeMeters;
  let breathClockSec = 0;
  let disposed = false;
  let boundLight = null;
  let ownedLightScene = null;
  let ownedBackendAdapter = null;

  // 预分配零 GC 状态对象
  const worldPosition = { x: 0, y: offsetLocal.y, z: 0 };
  const colorRgb = hexToRgb01(zoneMode === 'cave' ? caveColorHex : defaultColorHex);
  const reusableState = {
    zoneMode,
    userEnabled,
    isActive: baseIntensity > offThreshold,
    baseIntensity,
    intensity: baseIntensity,
    rangeMeters: currentRangeMeters,
    decay,
    colorHex: zoneMode === 'cave' ? caveColorHex : defaultColorHex,
    colorRgb,
    position: worldPosition,
    disposed: false,
  };

  /**
   * 更新当前主角所处空间上下文（可直接衔接 ZonePortalGraph 的室内/洞穴 Zone 元数据）。
   * @param {{ isIndoor?: boolean, isCave?: boolean, zoneType?: 'outdoor' | 'indoor' | 'cave', ambientLuminance?: number, intensityMultiplier?: number }} ctx
   */
  function setZoneContext(ctx = {}) {
    if (disposed) return;
    if (ctx.zoneType === 'cave' || ctx.isCave) {
      zoneMode = 'cave';
    } else if (ctx.zoneType === 'indoor' || ctx.isIndoor) {
      zoneMode = 'indoor';
    } else if (ctx.zoneType === 'outdoor' || (ctx.isIndoor === false && !ctx.isCave)) {
      zoneMode = 'outdoor';
    }
    if (Number.isFinite(ctx.ambientLuminance)) {
      // 环境照度越低补光微幅增益，防止极暗地牢死黑
      const darknessBoost = clampNumber(1.0 + (0.35 - ctx.ambientLuminance) * 0.6, 0.75, 1.25);
      customMultiplier = Number.isFinite(ctx.intensityMultiplier)
        ? Math.max(0, ctx.intensityMultiplier) * darknessBoost
        : darknessBoost;
    } else if (Number.isFinite(ctx.intensityMultiplier)) {
      customMultiplier = Math.max(0, ctx.intensityMultiplier);
    }
  }

  function setEnabled(flag) {
    if (disposed) return;
    userEnabled = Boolean(flag);
  }

  /**
   * 推进一帧补光位置与明暗平滑过渡（零运行时堆分配）。
   * @param {number} deltaSeconds - 帧步长（秒）。
   * @param {{ x: number, y: number, z: number }} heroPosition - 主角脚底世界坐标。
   * @param {number} [heroYawRadians=0] - 主角朝向偏航角（弧度）。
   * @returns {typeof reusableState} 复用的当前帧灯光状态引用。
   */
  function update(deltaSecondsOrParams, heroPosition = null, heroYawRadians = 0) {
    if (disposed) {
      reusableState.isActive = false;
      reusableState.intensity = 0;
      reusableState.baseIntensity = 0;
      reusableState.disposed = true;
      return reusableState;
    }

    let rawDt = deltaSecondsOrParams;
    let resolvedHeroPos = heroPosition;
    let resolvedYaw = heroYawRadians;
    if (deltaSecondsOrParams && typeof deltaSecondsOrParams === 'object') {
      rawDt = deltaSecondsOrParams.deltaSeconds ?? deltaSecondsOrParams.dt ?? 1 / 60;
      resolvedHeroPos = deltaSecondsOrParams.heroPosition ?? deltaSecondsOrParams.playerPosition ?? null;
      resolvedYaw = deltaSecondsOrParams.heroYawRadians ?? deltaSecondsOrParams.playerYaw ?? 0;
      if (deltaSecondsOrParams.zoneType || deltaSecondsOrParams.isIndoor !== undefined || deltaSecondsOrParams.isCave !== undefined) {
        const zt = deltaSecondsOrParams.zoneType === 'interior' ? 'indoor' : deltaSecondsOrParams.zoneType === 'exterior' ? 'outdoor' : deltaSecondsOrParams.zoneType;
        setZoneContext({ ...deltaSecondsOrParams, zoneType: zt });
      }
    }

    const dt = clampNumber(sanitizeNumber(rawDt, 1 / 60), 0, 0.1);
    const targetRaw = !userEnabled
      ? 0
      : zoneMode === 'cave'
        ? caveIntensity * customMultiplier
        : zoneMode === 'indoor'
          ? indoorIntensity * customMultiplier
          : outdoorIntensity * customMultiplier;

    const speed = targetRaw >= baseIntensity ? fadeInSpeed : fadeOutSpeed;
    const alpha = dt > 0 ? 1 - Math.exp(-speed * dt) : 0;
    baseIntensity += (targetRaw - baseIntensity) * alpha;
    if (targetRaw === 0 && baseIntensity < offThreshold * 0.5) {
      baseIntensity = 0;
    }

    const targetRange = zoneMode === 'cave' ? caveRangeMeters : indoorRangeMeters;
    currentRangeMeters += (targetRange - currentRangeMeters) * alpha;

    const isActive = baseIntensity > offThreshold;
    let modulatedIntensity = 0;
    if (isActive) {
      breathClockSec += dt;
      const breathWave = enableBreathing
        ? 1.0 + Math.sin(breathClockSec * Math.PI * 2 * breathFrequencyHz) * breathAmplitude
        : 1.0;
      modulatedIntensity = Math.max(0, baseIntensity * breathWave);
    }

    const hx = sanitizeNumber(resolvedHeroPos?.x ?? resolvedHeroPos?.[0], 0);
    const hy = sanitizeNumber(resolvedHeroPos?.y ?? resolvedHeroPos?.[1], 0);
    const hz = sanitizeNumber(resolvedHeroPos?.z ?? resolvedHeroPos?.[2], 0);
    const sinY = Math.sin(sanitizeNumber(resolvedYaw, 0));
    const cosY = Math.cos(sanitizeNumber(resolvedYaw, 0));
    // 右手系前向 (+sinY, 0, +cosY)，右向 (-cosY, 0, +sinY)
    worldPosition.x = hx - cosY * offsetLocal.x + sinY * offsetLocal.z;
    worldPosition.y = hy + offsetLocal.y;
    worldPosition.z = hz + sinY * offsetLocal.x + cosY * offsetLocal.z;

    const targetHex = zoneMode === 'cave' ? caveColorHex : defaultColorHex;
    const targetRgb = hexToRgb01(targetHex);
    colorRgb.r += (targetRgb.r - colorRgb.r) * (alpha || 1);
    colorRgb.g += (targetRgb.g - colorRgb.g) * (alpha || 1);
    colorRgb.b += (targetRgb.b - colorRgb.b) * (alpha || 1);

    reusableState.zoneMode = zoneMode;
    reusableState.userEnabled = userEnabled;
    reusableState.isActive = isActive;
    reusableState.baseIntensity = Number(baseIntensity.toFixed(4));
    reusableState.intensity = Number(modulatedIntensity.toFixed(4));
    reusableState.rangeMeters = Number(currentRangeMeters.toFixed(3));
    reusableState.colorHex = targetHex;
    reusableState.disposed = false;

    if (boundLight) {
      applyToThreePointLight(boundLight);
    }
    return reusableState;
  }

  /**
   * 同步状态至 Three.js PointLight（鸭子类型，零硬依赖）。
   * @param {object} threePointLight - PointLight 实例。
   */
  function applyToThreePointLight(threePointLight) {
    if (!threePointLight || typeof threePointLight !== 'object') return;
    boundLight = threePointLight;
    threePointLight.visible = reusableState.isActive && !disposed;
    threePointLight.intensity = disposed ? 0 : reusableState.intensity;
    if ('distance' in threePointLight) {
      threePointLight.distance = reusableState.rangeMeters;
    }
    if ('decay' in threePointLight) {
      threePointLight.decay = decay;
    }
    if (threePointLight.color && typeof threePointLight.color.setRGB === 'function') {
      threePointLight.color.setRGB(colorRgb.r, colorRgb.g, colorRgb.b);
    } else if (threePointLight.color && typeof threePointLight.color.setHex === 'function') {
      threePointLight.color.setHex(reusableState.colorHex);
    }
    if (threePointLight.position && typeof threePointLight.position.set === 'function') {
      threePointLight.position.set(worldPosition.x, worldPosition.y, worldPosition.z);
    }
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    worldPosition.x += sanitizeNumber(dx, 0);
    worldPosition.y += sanitizeNumber(dy, 0);
    worldPosition.z += sanitizeNumber(dz, 0);
    if (boundLight && boundLight.position && typeof boundLight.position.set === 'function') {
      boundLight.position.set(worldPosition.x, worldPosition.y, worldPosition.z);
    }
  }

  function getState() {
    return {
      zoneMode: reusableState.zoneMode,
      userEnabled: reusableState.userEnabled,
      isActive: reusableState.isActive,
      baseIntensity: reusableState.baseIntensity,
      intensity: reusableState.intensity,
      rangeMeters: reusableState.rangeMeters,
      decay: reusableState.decay,
      colorHex: reusableState.colorHex,
      colorRgb: { ...colorRgb },
      position: { ...worldPosition },
      disposed,
    };
  }

  /**
   * 通过跨框架后端驱动创建并挂载点光源（兼容 backendAdapter 或传统 threeNamespace）。
   */
  function createAndAttachLight({ backendAdapter = null, threeNamespace = null, scene = null } = {}) {
    if (disposed) return null;
    const adapter = resolveSystemsBackendAdapter(backendAdapter || threeNamespace);
    if (!adapter || typeof adapter.createPointLight !== 'function') return null;
    const created = adapter.createPointLight(
      reusableState.colorHex,
      reusableState.intensity,
      reusableState.rangeMeters,
      decay
    );
    if (!created) return null;
    created.name = 'FtExplorerLanternPointLight';
    ownedBackendAdapter = adapter;
    ownedLightScene = scene || null;
    if (ownedLightScene && typeof ownedLightScene.add === 'function') {
      ownedLightScene.add(created);
    }
    applyToThreePointLight(created);
    return created;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    baseIntensity = 0;
    reusableState.isActive = false;
    reusableState.baseIntensity = 0;
    reusableState.intensity = 0;
    reusableState.disposed = true;
    if (boundLight) {
      boundLight.visible = false;
      boundLight.intensity = 0;
      if (ownedLightScene && typeof ownedLightScene.remove === 'function') {
        ownedLightScene.remove(boundLight);
      }
      if (ownedBackendAdapter && typeof ownedBackendAdapter.disposeResource === 'function') {
        ownedBackendAdapter.disposeResource(boundLight);
      }
      boundLight = null;
      ownedLightScene = null;
      ownedBackendAdapter = null;
    }
  }

  return {
    setZoneContext,
    setEnabled,
    update,
    createAndAttachLight,
    applyToPointLight: applyToThreePointLight,
    applyToThreePointLight,
    applyOriginShift,
    getState,
    dispose,
  };
}
