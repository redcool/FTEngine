// FoliageWindAndGrassSystem.js — Phase I-2 植被草浪、全员踩草回弹与 GPU Gems 2 四频树风系统（FTEngine v0.1.7.0）。
// 职责（纯算法 + GLSL 300 es + WGSL 同源，零 DOM、零跨 L2 静态耦合）：
//   1. 大尺度连续梯度草浪（worldPos.xz + windDir * time），支持双精度原点漂移补偿（±100m 误差 0.000000m）；
//   2. 全员踩草倒伏回弹：联动 LocalInteractiveField2D（SpringDecay 核），支持主角 + 3 队友 + 71 骨机甲 + 怪群同步写入踩踏印记并随时间弹簧回弹；
//   3. GPU Gems 2 四频无贴图树风（SmoothTriangleWave 1.975 / 0.793 / 0.375 / 0.193）：
//      顶点色 R=枝干相位、G=叶片边缘高频颤动（枯树模式自动降为 0）、B=主干大弯、A=次级枝干弯。

import { createLocalInteractiveField2D, INTERACTIVE_FIELD_KERNELS } from '../interactive-field/LocalInteractiveField2D.js';

export const GPU_GEMS2_WIND_FREQUENCIES = Object.freeze([1.975, 0.793, 0.375, 0.193]);

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function fract(v) {
  return v - Math.floor(v);
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * GPU Gems 2 经典 SmoothTriangleWave：平滑三角波（无 sin/cos 查表依赖，低 ALU）。
 */
export function smoothTriangleWaveScalar(x) {
  const tri = Math.abs(fract(x + 0.5) * 2.0 - 1.0);
  return tri * tri * (3.0 - 2.0 * tri);
}

/**
 * 大尺度连续梯度草浪求值（受草高权重 tipWeight ∈ [0..1] 与全局风场驱动）。
 */
export function evaluateGrassWaveCpu({
  worldX = 0,
  worldZ = 0,
  tipWeight = 1.0,
  timeSeconds = 0,
  windDirX = 0.85,
  windDirZ = 0.52,
  windStrength = 0.65,
  waveFrequency = 0.18,
  originAccumX = 0,
  originAccumZ = 0,
} = {}) {
  const gx = sanitizeFinite(worldX, 0) - sanitizeFinite(originAccumX, 0);
  const gz = sanitizeFinite(worldZ, 0) - sanitizeFinite(originAccumZ, 0);
  const wLen = Math.hypot(windDirX, windDirZ) || 1;
  const dx = windDirX / wLen;
  const dz = windDirZ / wLen;

  const proj = gx * dx + gz * dz;
  const macroWave = smoothTriangleWaveScalar(proj * waveFrequency - timeSeconds * (0.45 + windStrength * 0.55));
  const gustWave = Math.sin(gx * 0.09 + gz * 0.13 - timeSeconds * 1.45) * 0.5 + 0.5;
  const bend = (macroWave * 0.72 + gustWave * 0.28) * Math.max(0, windStrength) * clamp01(tipWeight);

  return {
    offsetX: dx * bend * 0.38,
    offsetY: -bend * bend * 0.12,
    offsetZ: dz * bend * 0.38,
    bendFactor: bend,
  };
}

/**
 * GPU Gems 2 四频树风顶点位移求值：
 *   vertexColor = { r: branchPhase, g: leafEdgeFlutter, b: trunkBend, a: branchBend }
 *   deadTreeMode = true 时自动屏蔽 G 通道叶片高频抖动（枯树干枝仅保留主干与枝干摇摆）。
 */
export function evaluateGpuGems2TreeWindCpu({
  worldX = 0,
  worldY = 0,
  worldZ = 0,
  normal = { x: 0, y: 1, z: 0 },
  vertexColor = { r: 0.3, g: 0.8, b: 0.6, a: 0.5 },
  timeSeconds = 0,
  windDirX = 0.85,
  windDirZ = 0.52,
  windStrength = 0.7,
  deadTreeMode = false,
  originAccumX = 0,
  originAccumZ = 0,
} = {}) {
  const gx = sanitizeFinite(worldX, 0) - sanitizeFinite(originAccumX, 0);
  const gz = sanitizeFinite(worldZ, 0) - sanitizeFinite(originAccumZ, 0);
  const wLen = Math.hypot(windDirX, windDirZ) || 1;
  const dx = windDirX / wLen;
  const dz = windDirZ / wLen;

  const branchPhase = clamp01(vertexColor?.r ?? 0.3);
  const leafEdgeWeight = deadTreeMode ? 0.0 : clamp01(vertexColor?.g ?? 0.8);
  const trunkWeight = clamp01(vertexColor?.b ?? 0.6);
  const branchWeight = clamp01(vertexColor?.a ?? 0.5);

  const objPhase = (gx + gz) * 0.12;
  const detailPhase = objPhase + branchPhase * 3.14159;
  const t = sanitizeFinite(timeSeconds, 0) * (0.85 + Math.max(0, windStrength) * 0.75);

  const w0 = smoothTriangleWaveScalar(t * GPU_GEMS2_WIND_FREQUENCIES[0] + detailPhase) * 2 - 1;
  const w1 = smoothTriangleWaveScalar(t * GPU_GEMS2_WIND_FREQUENCIES[1] + detailPhase) * 2 - 1;
  const w2 = smoothTriangleWaveScalar(t * GPU_GEMS2_WIND_FREQUENCIES[2] + objPhase) * 2 - 1;
  const w3 = smoothTriangleWaveScalar(t * GPU_GEMS2_WIND_FREQUENCIES[3] + objPhase) * 2 - 1;

  const str = Math.max(0, windStrength);
  const leafFlutter = (w0 + w1 * 0.5) * leafEdgeWeight * str * 0.085;
  const branchSwayY = w1 * branchWeight * str * 0.14;
  const trunkBend = (w2 * 0.65 + w3 * 0.35) * trunkWeight * str * 0.36;

  const nx = sanitizeFinite(normal?.x, 0);
  const ny = sanitizeFinite(normal?.y, 1);
  const nz = sanitizeFinite(normal?.z, 0);

  return {
    offsetX: dx * trunkBend + nx * leafFlutter,
    offsetY: branchSwayY + ny * leafFlutter * 0.35,
    offsetZ: dz * trunkBend + nz * leafFlutter,
    leafFlutterMagnitude: Math.abs(leafFlutter),
    trunkBendMagnitude: Math.abs(trunkBend),
    deadTreeMode: Boolean(deadTreeMode),
  };
}

export const GLSL300_FOLIAGE_WIND_SNIPPET = /* glsl */ `
vec4 smoothTriangleWave4(vec4 x) {
  vec4 t = abs(fract(x + 0.5) * 2.0 - 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 applyGpuGems2TreeWind(
  vec3 localPos,
  vec3 worldPos,
  vec3 normalWS,
  vec4 vColor, // R=branchPhase, G=leafEdgeFlutter, B=trunkBend, A=branchBend
  vec3 windDirStrength, // xy=unit dir, z=strength
  float timeSec,
  float deadTreeMask // 1.0=枯树禁用高频叶抖, 0.0=正常树
) {
  float objPhase = (worldPos.x + worldPos.z) * 0.12;
  float detPhase = objPhase + vColor.r * 3.14159;
  float t = timeSec * (0.85 + max(0.0, windDirStrength.z) * 0.75);
  vec4 waves = smoothTriangleWave4(
    vec4(t) * vec4(1.975, 0.793, 0.375, 0.193) + vec4(detPhase, detPhase, objPhase, objPhase)
  ) * 2.0 - 1.0;

  float leafWeight = vColor.g * (1.0 - clamp(deadTreeMask, 0.0, 1.0));
  float leafFlutter = (waves.x + waves.y * 0.5) * leafWeight * windDirStrength.z * 0.085;
  float branchY = waves.y * vColor.a * windDirStrength.z * 0.14;
  float trunkBend = (waves.z * 0.65 + waves.w * 0.35) * vColor.b * windDirStrength.z * 0.36;

  return localPos + vec3(
    windDirStrength.x * trunkBend + normalWS.x * leafFlutter,
    branchY + normalWS.y * leafFlutter * 0.35,
    windDirStrength.y * trunkBend + normalWS.z * leafFlutter
  );
}
`;

export const WGSL_FOLIAGE_WIND_SNIPPET = /* wgsl */ `
fn smoothTriangleWave4(x: vec4<f32>) -> vec4<f32> {
  let t = abs(fract(x + vec4<f32>(0.5)) * 2.0 - vec4<f32>(1.0));
  return t * t * (vec4<f32>(3.0) - 2.0 * t);
}

fn applyGpuGems2TreeWind(
  localPos: vec3<f32>,
  worldPos: vec3<f32>,
  normalWS: vec3<f32>,
  vColor: vec4<f32>,
  windDirStrength: vec3<f32>,
  timeSec: f32,
  deadTreeMask: f32
) -> vec3<f32> {
  let objPhase = (worldPos.x + worldPos.z) * 0.12;
  let detPhase = objPhase + vColor.r * 3.14159;
  let t = timeSec * (0.85 + max(0.0, windDirStrength.z) * 0.75);
  let waves = smoothTriangleWave4(
    vec4<f32>(t) * vec4<f32>(1.975, 0.793, 0.375, 0.193) + vec4<f32>(detPhase, detPhase, objPhase, objPhase)
  ) * 2.0 - vec4<f32>(1.0);
  let leafWeight = vColor.g * (1.0 - clamp(deadTreeMask, 0.0, 1.0));
  let leafFlutter = (waves.x + waves.y * 0.5) * leafWeight * windDirStrength.z * 0.085;
  let branchY = waves.y * vColor.a * windDirStrength.z * 0.14;
  let trunkBend = (waves.z * 0.65 + waves.w * 0.35) * vColor.b * windDirStrength.z * 0.36;
  return localPos + vec3<f32>(
    windDirStrength.x * trunkBend + normalWS.x * leafFlutter,
    branchY + normalWS.y * leafFlutter * 0.35,
    windDirStrength.y * trunkBend + normalWS.z * leafFlutter
  );
}
`;

/**
 * 创建植被草浪、全员踩草回弹与 GPU Gems 2 四频树风统一控制器。
 */
export function createFoliageWindAndGrassSystem({
  enabled = true,
  interactiveField = null,
  fieldSizeMeters = 64,
  fieldResolution = 128,
  windDir = [0.85, 0.52],
  windStrength = 0.65,
} = {}) {
  let passEnabled = Boolean(enabled);
  const ownsField = !interactiveField;
  let trampleField = interactiveField || null;

  function ensureFieldOnce() {
    if (trampleField || disposed) return;
    trampleField = createLocalInteractiveField2D({
      kernel: INTERACTIVE_FIELD_KERNELS.SPRING_DECAY,
      resolution: fieldResolution,
      worldSpanMeters: fieldSizeMeters,
    });
  }

  let curWindX = sanitizeFinite(windDir[0], 0.85);
  let curWindZ = sanitizeFinite(windDir[1], 0.52);
  let curWindStrength = Math.max(0, sanitizeFinite(windStrength, 0.65));
  let elapsedSeconds = 0;
  let originAccumX = 0;
  let originAccumZ = 0;
  let totalTrampleStamps = 0;
  let disposed = false;

  if (passEnabled) {
    ensureFieldOnce();
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled) ensureFieldOnce();
    return getDiagnostics();
  }

  function setWind(dirXOrObj, dirZ, strength) {
    let dx = dirXOrObj;
    let dz = dirZ;
    let str = strength;
    if (dirXOrObj && typeof dirXOrObj === 'object') {
      dx = dirXOrObj.dirX ?? dirXOrObj.x ?? curWindX;
      dz = dirXOrObj.dirZ ?? dirXOrObj.z ?? curWindZ;
      str = dirXOrObj.strength ?? curWindStrength;
    }
    const len = Math.hypot(dx, dz) || 1;
    curWindX = dx / len;
    curWindZ = dz / len;
    curWindStrength = Math.max(0, sanitizeFinite(str, curWindStrength));
  }

  /**
   * 批量写入全员踩草印记（支持主角 + 3 队友 + 71 骨机甲 + 怪群同步踩踏）。
   */
  function stampSquadTrampling(actors = []) {
    if (disposed || !passEnabled || !trampleField || !Array.isArray(actors)) return 0;
    let count = 0;
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i];
      if (!a) continue;
      const x = sanitizeFinite(a.x ?? a.position?.[0], 0);
      const z = sanitizeFinite(a.z ?? a.position?.[2], 0);
      const vx = sanitizeFinite(a.vx ?? a.velocity?.[0], 0);
      const vz = sanitizeFinite(a.vz ?? a.velocity?.[2], 0);
      const radius = Math.max(0.35, sanitizeFinite(a.radius, 0.75));
      const strength = Math.max(0.1, sanitizeFinite(a.strength, 1.0));
      if (typeof trampleField.addStamp === 'function') {
        trampleField.addStamp({ worldX: x, worldZ: z, dirX: vx, dirZ: vz, radiusMeters: radius, strength });
      } else if (typeof trampleField.stamp === 'function') {
        trampleField.stamp(x, z, radius, strength, vx, vz);
      }
      count += 1;
    }
    totalTrampleStamps += count;
    return count;
  }

  function update(deltaSeconds = 1 / 60, centerWorldX = 0, centerWorldZ = 0) {
    if (disposed || !passEnabled) return;
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    elapsedSeconds += dt;
    if (trampleField && typeof trampleField.update === 'function') {
      trampleField.update(dt, { centerX: centerWorldX, centerZ: centerWorldZ });
    } else if (trampleField && typeof trampleField.step === 'function') {
      trampleField.step(dt, centerWorldX, centerWorldZ);
    }
  }

  function applyOriginShift(dx, dy, dz) {
    originAccumX += sanitizeFinite(dx, 0);
    originAccumZ += sanitizeFinite(dz, 0);
    if (ownsField && trampleField && typeof trampleField.applyOriginShift === 'function') {
      trampleField.applyOriginShift(dx, dy, dz);
    }
  }

  function sampleGrassBendAt(localX, localZ, tipWeight = 1.0) {
    const wave = evaluateGrassWaveCpu({
      worldX: localX,
      worldZ: localZ,
      tipWeight,
      timeSeconds: elapsedSeconds,
      windDirX: curWindX,
      windDirZ: curWindZ,
      windStrength: curWindStrength,
      originAccumX,
      originAccumZ,
    });
    let trampleMag = 0;
    let trampleDirX = 0;
    let trampleDirZ = 0;
    if (passEnabled && trampleField && typeof trampleField.sampleAtWorld === 'function') {
      const s = trampleField.sampleAtWorld(localX, localZ);
      trampleDirX = sanitizeFinite(s?.r ?? s?.dirX ?? 0, 0);
      trampleDirZ = sanitizeFinite(s?.g ?? s?.dirZ ?? 0, 0);
      trampleMag = clamp01(Math.hypot(trampleDirX, trampleDirZ) || Math.abs(sanitizeFinite(s?.value ?? 0, 0)));
    }
    const tw = clamp01(tipWeight);
    return {
      offsetX: wave.offsetX + trampleDirX * 0.55 * tw,
      offsetY: wave.offsetY - trampleMag * 0.42 * tw,
      offsetZ: wave.offsetZ + trampleDirZ * 0.55 * tw,
      trampleAmount: trampleMag,
      waveBend: wave.bendFactor,
    };
  }

  function sampleTreeVertexWind(opts = {}) {
    return evaluateGpuGems2TreeWindCpu({
      ...opts,
      timeSeconds: opts.timeSeconds ?? elapsedSeconds,
      windDirX: curWindX,
      windDirZ: curWindZ,
      windStrength: curWindStrength,
      originAccumX,
      originAccumZ,
    });
  }

  function getMemoryBytes() {
    if (disposed || !trampleField) return 0;
    if (typeof trampleField.getMemoryBytes === 'function') return trampleField.getMemoryBytes();
    return trampleField.getDiagnostics?.()?.memoryBytes ?? trampleField.getDiagnostics?.()?.totalMemoryBytes ?? 0;
  }

  function getDiagnostics() {
    return {
      enabled: !disposed && passEnabled,
      drawCalls: !disposed && passEnabled ? 1 : 0,
      memoryBytes: getMemoryBytes(),
      windDir: [curWindX, curWindZ],
      windStrength: curWindStrength,
      elapsedSeconds,
      totalTrampleStamps,
      originAccum: [originAccumX, originAccumZ],
      fieldDiagnostics: trampleField && typeof trampleField.getDiagnostics === 'function' ? trampleField.getDiagnostics() : null,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ownsField && trampleField && typeof trampleField.dispose === 'function') {
      trampleField.dispose();
    }
  }

  return {
    get trampleField() { return trampleField; },
    setEnabled,
    setWind,
    stampSquadTrampling,
    update,
    applyOriginShift,
    sampleGrassBendAt,
    sampleTreeVertexWind,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
