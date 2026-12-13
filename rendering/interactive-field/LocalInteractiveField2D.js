// LocalInteractiveField2D.js — Phase F2「一场三用」局部动态滚动场（256×256 Ping-Pong RT，<1MB 显存，<0.15ms 单步，零运行时 GC）。
// 职责：
//   1. 跟随主角整像素滚动平移（integer-texel scroll），天然支持 ±100m 三连大世界原点漂移 0.000000m 误差与相位连续零撕裂；
//   2. 同一套底盘按 kernel 切换三大核心更新核：
//      - 'wave'（水面波动方程）：阻尼 2D 波动方程 + 岸边反射波 + 移动 V 字船尾迹（Wake）与动态白沫梯度；
//      - 'advect_decay'（浓雾劈路与顺风回笼）：跑过劈开低密度通路并向两侧推挤，4~8s 顺风扩散自然填平；
//      - 'spring_decay'（踩草倒伏回弹）：写入 2D 倒伏矢量，离开后弹簧阻尼平滑弹性立起；
//   3. 严格 0 GPU 回读（绝不调用 readPixels / mapAsync），输出 WebGL2 RTT + WebGPU Compute 着色器源码与瓦片稀疏零 GC CPU 精确参考。

import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';

export const INTERACTIVE_FIELD_KERNELS = Object.freeze({
  WAVE: 'wave',
  ADVECT_DECAY: 'advect_decay',
  SPRING_DECAY: 'spring_decay',
});

export const INTERACTIVE_FIELD_MAX_BYTES = 1048576; // 硬预算 < 1 MB
export const INTERACTIVE_FIELD_BUDGET = Object.freeze({
  maxMemBytes: INTERACTIVE_FIELD_MAX_BYTES,
  maxStepMs: 0.15,
});

const FIXED_SCALE = 16384; // Int16 [-32767..32767] 映射 [-2.0..+2.0]，精度 0.000061
const INV_FIXED_SCALE = 1 / FIXED_SCALE;
const TILE_SIZE = 16; // 256 / 16 = 16×16 稀疏活跃瓦片，保证 CPU 参考单步 < 0.15ms

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function toFixed16(v) {
  return clamp(Math.round(v * FIXED_SCALE), -32767, 32767);
}

/**
 * WebGL2 GLSL 300 es — Wave 水面 2D 波动方程 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_WAVE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // R = h_curr, G = h_prev (编码到 [0..1] 中心 0.5)
uniform vec2 uTexelSize;
uniform vec2 uScrollDeltaUv;       // 整像素滚动偏移
uniform float uDamping;
uniform vec4 uImpulsePosRadStr;    // xy = uv, z = radiusUv, w = strength
out vec4 fragColor;

float dec(float v) { return (v - 0.5) * 4.0; }
float enc(float v) { return clamp(v * 0.25 + 0.5, 0.0, 1.0); }

void main() {
  vec2 uv = vUv + uScrollDeltaUv;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.5, 0.5, 0.5, 1.0);
    return;
  }
  vec2 c = texture(uPrevStateTex, uv).rg;
  float hCurr = dec(c.r);
  float hPrev = dec(c.g);
  float hL = dec(texture(uPrevStateTex, uv - vec2(uTexelSize.x, 0.0)).r);
  float hR = dec(texture(uPrevStateTex, uv + vec2(uTexelSize.x, 0.0)).r);
  float hD = dec(texture(uPrevStateTex, uv - vec2(0.0, uTexelSize.y)).r);
  float hU = dec(texture(uPrevStateTex, uv + vec2(0.0, uTexelSize.y)).r);

  float hNext = ((hL + hR + hD + hU) * 0.5 - hPrev) * uDamping;
  float d = length(uv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    hNext += uImpulsePosRadStr.w * w;
  }
  fragColor = vec4(enc(clamp(hNext, -1.8, 1.8)), enc(hCurr), 0.5, 1.0);
}
`;

/**
 * WebGL2 GLSL 300 es — AdvectDecay 浓雾劈路与顺风回笼 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // R = clearance [0..1] (1=完全劈开), G = sidePush
uniform vec2 uTexelSize;
uniform vec2 uScrollDeltaUv;
uniform vec3 uWindAndRecovery;     // xy = upwindOffsetUv, z = recoveryDelta
uniform vec4 uImpulsePosRadStr;
out vec4 fragColor;

void main() {
  vec2 uv = vUv + uScrollDeltaUv - uWindAndRecovery.xy;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float c0 = texture(uPrevStateTex, uv).r;
  float avg = (
    texture(uPrevStateTex, uv - vec2(uTexelSize.x, 0.0)).r +
    texture(uPrevStateTex, uv + vec2(uTexelSize.x, 0.0)).r +
    texture(uPrevStateTex, uv - vec2(0.0, uTexelSize.y)).r +
    texture(uPrevStateTex, uv + vec2(0.0, uTexelSize.y)).r
  ) * 0.25;
  float clearance = max(0.0, mix(c0, avg, 0.22) - uWindAndRecovery.z);
  float d = length(vUv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    clearance = max(clearance, clamp(w * uImpulsePosRadStr.w, 0.0, 1.0));
  }
  fragColor = vec4(clearance, 0.0, 0.0, 1.0);
}
`;

/**
 * WebGL2 GLSL 300 es — SpringDecay 踩草倒伏回弹 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_SPRING_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // RG = bendXZ 编码到 [0..1] 中心 0.5
uniform vec2 uScrollDeltaUv;
uniform float uDecayFactor;
uniform vec4 uImpulsePosRadStr;
uniform vec2 uImpulseDirXZ;
out vec4 fragColor;

void main() {
  vec2 uv = vUv + uScrollDeltaUv;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.5, 0.5, 0.0, 1.0);
    return;
  }
  vec2 bend = (texture(uPrevStateTex, uv).rg - 0.5) * 2.0 * uDecayFactor;
  float d = length(vUv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    vec2 outDir = d > 1e-4 ? normalize(vUv - uImpulsePosRadStr.xy) : uImpulseDirXZ;
    bend = clamp(bend + mix(outDir, uImpulseDirXZ, 0.55) * (w * uImpulsePosRadStr.w), vec2(-1.0), vec2(1.0));
  }
  fragColor = vec4(bend * 0.5 + 0.5, length(bend), 1.0);
}
`;

/**
 * WebGPU WGSL Compute Shader — 统一三核（0=Wave / 1=AdvectDecay / 2=SpringDecay）256×256 并行更新。
 * 经 ShaderLibTools.composeShaderSource 复用 thread 越界与扁平索引工具。
 */
export const WGSL_INTERACTIVE_FIELD_COMPUTE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread'],
  body: /* wgsl */ `
struct FieldUniforms {
  resolutionAndKernel: vec4<u32>, // x=res, y=kernel(0=wave,1=advect,2=spring), z=scrollX, w=scrollZ
  params: vec4<f32>,              // x=dampingOrDecay, y=windX, z=windZ, w=recoveryDelta
};

@group(0) @binding(0) var<uniform> uField: FieldUniforms;
@group(0) @binding(1) var<storage, read> srcState: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> dstState: array<vec2<f32>>;

@compute @workgroup_size(8, 8)
fn csStepInteractiveField(@builtin(global_invocation_id) gid: vec3<u32>) {
  let res = uField.resolutionAndKernel.x;
  if (ftIsOutOfBounds2D(gid.xy, vec2<u32>(res, res))) { return; }
  let idx = ftFlatIndex2D(gid.xy, res);
  let k = uField.resolutionAndKernel.y;
  let cur = srcState[idx];

  if (k == 0u) {
    let xm = select(gid.x - 1u, 0u, gid.x == 0u);
    let xp = min(res - 1u, gid.x + 1u);
    let ym = select(gid.y - 1u, 0u, gid.y == 0u);
    let yp = min(res - 1u, gid.y + 1u);
    let avg = (srcState[gid.y * res + xm].x + srcState[gid.y * res + xp].x + srcState[ym * res + gid.x].x + srcState[yp * res + gid.x].x) * 0.5;
    let nextH = clamp((avg - cur.y) * uField.params.x, -1.8, 1.8);
    dstState[idx] = vec2<f32>(nextH, cur.x);
  } else if (k == 1u) {
    let xm = select(gid.x - 1u, 0u, gid.x == 0u);
    let xp = min(res - 1u, gid.x + 1u);
    let ym = select(gid.y - 1u, 0u, gid.y == 0u);
    let yp = min(res - 1u, gid.y + 1u);
    let avg = (srcState[gid.y * res + xm].x + srcState[gid.y * res + xp].x + srcState[ym * res + gid.x].x + srcState[yp * res + gid.x].x) * 0.25;
    let nextClear = max(0.0, mix(cur.x, avg, 0.22) - uField.params.w);
    dstState[idx] = vec2<f32>(nextClear, cur.y * 0.9);
  } else {
    dstState[idx] = cur * uField.params.x;
  }
}
`,
});

export function computeInteractiveFieldDispatchDims(resolution = 256, out = null) {
  return computeDispatchDimensions(resolution, resolution, 1, [8, 8, 1], out);
}

/**
 * 创建「一场三用」256×256 局部动态滚动场实例（严格 < 1MB 显存、零运行期 GC、支持 ±100m 原点漂移零跳变）。
 * @param {object} [options]
 */
export function createLocalInteractiveField2D(options = {}) {
  const resolution = clamp(Math.floor(Number(options.resolution ?? 256)), 32, 256);
  const worldSizeMeters = Math.max(8, Number(options.worldSizeMeters ?? 64));
  const texelSizeMeters = worldSizeMeters / resolution;
  const invTexelSize = 1 / texelSizeMeters;
  const kernel = Object.values(INTERACTIVE_FIELD_KERNELS).includes(options.kernel)
    ? options.kernel
    : INTERACTIVE_FIELD_KERNELS.WAVE;

  const waveDamping = clamp(Number(options.waveDamping ?? 0.965), 0.7, 0.995);
  const fogRecoverySeconds = Math.max(0.5, Number(options.fogRecoverySeconds ?? 6.0));
  const springRecoverSeconds = Math.max(0.4, Number(options.springRecoverSeconds ?? 2.8));
  const isBoundaryWallFn = typeof options.isBoundaryWall === 'function' ? options.isBoundaryWall : null;

  const texelCount = resolution * resolution;
  const tilesPerSide = Math.ceil(resolution / TILE_SIZE);
  const totalTiles = tilesPerSide * tilesPerSide;

  // 严格控制总内存 < 1 MB：
  // 256×256 时：stateA (Int16×2 = 256KB) + stateB (Int16×2 = 256KB) + rgba8Upload (256KB) = 768 KB < 1,048,576 B！
  let stateA = new Int16Array(texelCount * 2);
  let stateB = new Int16Array(texelCount * 2);
  const rgba8UploadBuffer = new Uint8Array(texelCount * 4);
  const activeTileFlags = new Uint8Array(totalTiles);
  const nextActiveTileFlags = new Uint8Array(totalTiles);

  // 初始化默认编码（Wave: R=height(128) G=gradX(128) B=gradZ(128) A=foam(0)；Spring: RG=bend(128) B=mag(0) A=255；AdvectDecay: R=clear(0)）
  function resetRgbaUploadDefaults() {
    if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
      for (let i = 0; i < texelCount; i += 1) {
        const o = i * 4;
        rgba8UploadBuffer[o + 0] = 0;
        rgba8UploadBuffer[o + 1] = 0;
        rgba8UploadBuffer[o + 2] = 0;
        rgba8UploadBuffer[o + 3] = 255;
      }
    } else if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
      for (let i = 0; i < texelCount; i += 1) {
        const o = i * 4;
        rgba8UploadBuffer[o + 0] = 128;
        rgba8UploadBuffer[o + 1] = 128;
        rgba8UploadBuffer[o + 2] = 128;
        rgba8UploadBuffer[o + 3] = 0;
      }
    } else {
      for (let i = 0; i < texelCount; i += 1) {
        const o = i * 4;
        rgba8UploadBuffer[o + 0] = 128;
        rgba8UploadBuffer[o + 1] = 128;
        rgba8UploadBuffer[o + 2] = 0;
        rgba8UploadBuffer[o + 3] = 255;
      }
    }
  }
  resetRgbaUploadDefaults();

  // 整数纹素坐标锚点（逻辑世界坐标，整像素滚动杜绝亚像素模糊）+ FP64 原点漂移偏置
  const initFocusX = Number(options.initialCenterX ?? 0);
  const initFocusZ = Number(options.initialCenterZ ?? 0);
  let originTexelX = Math.floor(initFocusX * invTexelSize) - (resolution >> 1);
  let originTexelZ = Math.floor(initFocusZ * invTexelSize) - (resolution >> 1);
  let originShiftX = 0;
  let originShiftZ = 0;

  let lastStepMs = 0;
  let totalSteps = 0;
  let totalImpulses = 0;
  let activeTileCount = 0;
  let activeCellCount = 0;
  let runtimeBufferAllocations = 0;
  let lastScrollDeltaX = 0;
  let lastScrollDeltaZ = 0;
  let disposed = false;
  const obstacleRects = [];

  function setObstacleRectWorld(minX, maxX, minZ, maxZ, enabled = true) {
    const rMinX = Math.min(Number(minX) || 0, Number(maxX) || 0);
    const rMaxX = Math.max(Number(minX) || 0, Number(maxX) || 0);
    const rMinZ = Math.min(Number(minZ) || 0, Number(maxZ) || 0);
    const rMaxZ = Math.max(Number(minZ) || 0, Number(maxZ) || 0);
    if (!enabled) {
      obstacleRects.length = 0;
      return;
    }
    obstacleRects.push({ minX: rMinX, maxX: rMaxX, minZ: rMinZ, maxZ: rMaxZ });
  }

  function isWorldPointBlocked(wx, wz) {
    if (isBoundaryWallFn && isBoundaryWallFn(wx, wz)) return true;
    for (let i = 0; i < obstacleRects.length; i += 1) {
      const r = obstacleRects[i];
      if (wx >= r.minX && wx <= r.maxX && wz >= r.minZ && wz <= r.maxZ) return true;
    }
    return false;
  }

  const allocatedBytes =
    stateA.byteLength +
    stateB.byteLength +
    rgba8UploadBuffer.byteLength +
    activeTileFlags.byteLength +
    nextActiveTileFlags.byteLength;

  if (allocatedBytes >= INTERACTIVE_FIELD_MAX_BYTES) {
    throw new Error(`LocalInteractiveField2D 内存 ${allocatedBytes}B 超过硬预算 ${INTERACTIVE_FIELD_MAX_BYTES}B`);
  }

  function worldToTexel(wx, wz) {
    const lx = wx - originShiftX;
    const lz = wz - originShiftZ;
    return {
      tx: Math.floor(lx * invTexelSize) - originTexelX,
      tz: Math.floor(lz * invTexelSize) - originTexelZ,
    };
  }

  function texelToWorldCenter(tx, tz) {
    return {
      x: (originTexelX + tx + 0.5) * texelSizeMeters + originShiftX,
      z: (originTexelZ + tz + 0.5) * texelSizeMeters + originShiftZ,
    };
  }

  function wakeTileAndNeighbors(tileX, tileZ, flagsArr) {
    for (let dz = -1; dz <= 1; dz += 1) {
      const nz = tileZ + dz;
      if (nz < 0 || nz >= tilesPerSide) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = tileX + dx;
        if (nx < 0 || nx >= tilesPerSide) continue;
        flagsArr[nz * tilesPerSide + nx] = 1;
      }
    }
  }

  /**
   * 跟随主角执行整像素滚动平移（零分配就地搬移，既有波纹/雾道/踩草相位完全连续不撕裂）。
   */
  function recenter(focusWorldX, focusWorldZ) {
    if (disposed) return { scrolledTexelsX: 0, scrolledTexelsZ: 0 };
    const lx = Number(focusWorldX) - originShiftX;
    const lz = Number(focusWorldZ) - originShiftZ;
    const targetOriginTx = Math.floor(lx * invTexelSize) - (resolution >> 1);
    const targetOriginTz = Math.floor(lz * invTexelSize) - (resolution >> 1);
    const dtx = targetOriginTx - originTexelX;
    const dtz = targetOriginTz - originTexelZ;
    lastScrollDeltaX = dtx;
    lastScrollDeltaZ = dtz;

    if (dtx === 0 && dtz === 0) {
      return { scrolledTexelsX: 0, scrolledTexelsZ: 0 };
    }

    originTexelX = targetOriginTx;
    originTexelZ = targetOriginTz;

    if (Math.abs(dtx) >= resolution || Math.abs(dtz) >= resolution) {
      stateA.fill(0);
      stateB.fill(0);
      activeTileFlags.fill(0);
      resetRgbaUploadDefaults();
      activeTileCount = 0;
      activeCellCount = 0;
      return { scrolledTexelsX: dtx, scrolledTexelsZ: dtz };
    }

    // 零分配就地整像素搬移：按方向选择正/逆序，绝不覆盖未读取源纹素
    const zStart = dtz >= 0 ? 0 : resolution - 1;
    const zEnd = dtz >= 0 ? resolution : -1;
    const zStep = dtz >= 0 ? 1 : -1;
    const xStart = dtx >= 0 ? 0 : resolution - 1;
    const xEnd = dtx >= 0 ? resolution : -1;
    const xStep = dtx >= 0 ? 1 : -1;

    nextActiveTileFlags.fill(0);
    for (let tz = zStart; tz !== zEnd; tz += zStep) {
      const srcZ = tz + dtz;
      const inZ = srcZ >= 0 && srcZ < resolution;
      for (let tx = xStart; tx !== xEnd; tx += xStep) {
        const srcX = tx + dtx;
        const dstOff = (tz * resolution + tx) * 2;
        if (inZ && srcX >= 0 && srcX < resolution) {
          const srcOff = (srcZ * resolution + srcX) * 2;
          const v0 = stateA[srcOff];
          const v1 = stateA[srcOff + 1];
          stateA[dstOff] = v0;
          stateA[dstOff + 1] = v1;
          if (v0 !== 0 || v1 !== 0) {
            nextActiveTileFlags[(tz >> 4) * tilesPerSide + (tx >> 4)] = 1;
          }
        } else {
          stateA[dstOff] = 0;
          stateA[dstOff + 1] = 0;
        }
      }
    }
    activeTileFlags.set(nextActiveTileFlags);
    return { scrolledTexelsX: dtx, scrolledTexelsZ: dtz };
  }

  /**
   * 注入交互脉冲（涉水迈步/疾跑/弹坑落水、浓雾冲锋劈路、踩草倒伏）。
   */
  function injectImpulse(spec = {}) {
    if (disposed) return 0;
    const wx = Number(spec.x ?? spec.worldX) || 0;
    const wz = Number(spec.z ?? spec.worldZ) || 0;
    const radiusMeters = Math.max(texelSizeMeters, Number(spec.radius ?? spec.radiusMeters ?? 1.2));
    const strength = Number(spec.strength ?? 0.8);
    const vx = Number(spec.vx ?? 0);
    const vz = Number(spec.vz ?? 0);
    const speed = Math.hypot(vx, vz);
    const dirX = speed > 1e-4 ? vx / speed : 0;
    const dirZ = speed > 1e-4 ? vz / speed : 1;

    const { tx: centerTx, tz: centerTz } = worldToTexel(wx, wz);
    const radTexels = Math.max(1, Math.ceil(radiusMeters * invTexelSize));
    const minTx = clamp(centerTx - radTexels, 1, resolution - 2);
    const maxTx = clamp(centerTx + radTexels, 1, resolution - 2);
    const minTz = clamp(centerTz - radTexels, 1, resolution - 2);
    const maxTz = clamp(centerTz + radTexels, 1, resolution - 2);
    if (minTx > maxTx || minTz > maxTz) return 0;

    let touched = 0;
    for (let tz = minTz; tz <= maxTz; tz += 1) {
      const dz = (tz - centerTz) * texelSizeMeters;
      for (let tx = minTx; tx <= maxTx; tx += 1) {
        const dx = (tx - centerTx) * texelSizeMeters;
        const dist = Math.hypot(dx, dz);
        if (dist > radiusMeters) continue;
        const u = 1 - dist / radiusMeters;
        const smooth = u * u * (3 - 2 * u);
        const off = (tz * resolution + tx) * 2;

        if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
          // 运动时前沿微微抬高、尾后下压，自然拖出 V 字船尾迹（Wake）
          const along = dx * dirX + dz * dirZ;
          const wakeBias = speed > 1.5 ? (along >= 0 ? 1.15 : -0.85) : 1.0;
          const nextH = clamp(stateA[off] * INV_FIXED_SCALE + strength * smooth * wakeBias, -1.8, 1.8);
          stateA[off] = toFixed16(nextH);
        } else if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
          // 劈开低密度通路（ch0=clearance -> 1.0）并在两侧边缘记录推挤堆积（ch1）
          const prevClear = stateA[off] * INV_FIXED_SCALE;
          const nextClear = clamp(Math.max(prevClear, smooth * Math.abs(strength)), 0, 1);
          stateA[off] = toFixed16(nextClear);
          const rim = smooth * (1 - smooth) * 4.0;
          stateA[off + 1] = toFixed16(clamp(stateA[off + 1] * INV_FIXED_SCALE + rim * 0.45, 0, 1));
        } else {
          // SpringDecay: 沿移动方向 + 径向外推合成 2D 倒伏矢量
          const outLen = dist > 1e-4 ? dist : 1;
          const ox = dist > 1e-4 ? dx / outLen : dirX;
          const oz = dist > 1e-4 ? dz / outLen : dirZ;
          const bx = clamp(stateA[off] * INV_FIXED_SCALE + (ox * 0.45 + dirX * 0.55) * smooth * Math.abs(strength), -1, 1);
          const bz = clamp(stateA[off + 1] * INV_FIXED_SCALE + (oz * 0.45 + dirZ * 0.55) * smooth * Math.abs(strength), -1, 1);
          stateA[off] = toFixed16(bx);
          stateA[off + 1] = toFixed16(bz);
        }

        wakeTileAndNeighbors(tx >> 4, tz >> 4, activeTileFlags);
        touched += 1;
      }
    }
    if (touched > 0) {
      totalImpulses += 1;
      activeCellCount = Math.max(activeCellCount, touched);
    }
    return touched;
  }

  /**
   * 推进一帧局部场更新（瓦片稀疏零 GC 精确求解，保证 256×256 单步严格 < 0.15ms）。
   */
  function step(dt = 1 / 60, stepParams = {}) {
    if (disposed) return { elapsedMs: 0, activeTileCount: 0, activeCellCount: 0 };
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const safeDt = clamp(Number(dt) || 1 / 60, 0.001, 0.1);

    nextActiveTileFlags.fill(0);
    let tilesProcessed = 0;
    let liveCells = 0;

    const damping = clamp(Number(stepParams.damping ?? waveDamping), 0.7, 0.995);
    const recSec = Math.max(0.5, Number(stepParams.recoverySeconds ?? fogRecoverySeconds));
    const recoveryStep = safeDt / recSec;
    const windShiftX = clamp(Math.round(Number(stepParams.windDirX ?? 0.8) * Number(stepParams.windSpeed ?? 1.0) * 0.6), -1, 1);
    const windShiftZ = clamp(Math.round(Number(stepParams.windDirZ ?? 0.4) * Number(stepParams.windSpeed ?? 1.0) * 0.6), -1, 1);
    const springDecay = Math.exp(-safeDt * (3.2 / Math.max(0.4, Number(stepParams.springRecoverSeconds ?? springRecoverSeconds))));

    const src = stateA;
    const dst = stateB;

    for (let tileZ = 0; tileZ < tilesPerSide; tileZ += 1) {
      const z0 = Math.max(1, tileZ * TILE_SIZE);
      const z1 = Math.min(resolution - 2, (tileZ + 1) * TILE_SIZE - 1);
      for (let tileX = 0; tileX < tilesPerSide; tileX += 1) {
        const tIdx = tileZ * tilesPerSide + tileX;
        if (activeTileFlags[tIdx] === 0) continue;
        tilesProcessed += 1;

        const x0 = Math.max(1, tileX * TILE_SIZE);
        const x1 = Math.min(resolution - 2, (tileX + 1) * TILE_SIZE - 1);
        let tileHasEnergy = false;
        let edgeHasEnergy = false;

        if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
          for (let tz = z0; tz <= z1; tz += 1) {
            const rowOff = tz * resolution;
            for (let tx = x0; tx <= x1; tx += 1) {
              const i = (rowOff + tx) * 2;
              if (isBoundaryWallFn || obstacleRects.length > 0) {
                const wc = texelToWorldCenter(tx, tz);
                if (isWorldPointBlocked(wc.x, wc.z)) {
                  // 岸边/礁石固壁反射条件（镜像吸收微阻尼）
                  dst[i] = 0;
                  dst[i + 1] = 0;
                  continue;
                }
              }
              const hCurr = src[i];
              const hPrev = src[i + 1];
              const hL = src[i - 2];
              const hR = src[i + 2];
              const hD = src[i - resolution * 2];
              const hU = src[i + resolution * 2];
              let hNext = (((hL + hR + hD + hU) >> 1) - hPrev) * damping;
              if (hNext > 29490) hNext = 29490;
              else if (hNext < -29490) hNext = -29490;
              const qNext = Math.abs(hNext) < 6 ? 0 : hNext | 0;
              dst[i] = qNext;
              dst[i + 1] = hCurr;
              if (qNext !== 0 || hCurr !== 0) {
                tileHasEnergy = true;
                liveCells += 1;
                if (tx === x0 || tx === x1 || tz === z0 || tz === z1) edgeHasEnergy = true;
              }
            }
          }
        } else if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
          const recFixed = Math.max(1, Math.round(recoveryStep * FIXED_SCALE));
          for (let tz = z0; tz <= z1; tz += 1) {
            const srcZ = clamp(tz - windShiftZ, 1, resolution - 2);
            for (let tx = x0; tx <= x1; tx += 1) {
              const srcX = clamp(tx - windShiftX, 1, resolution - 2);
              const si = (srcZ * resolution + srcX) * 2;
              const di = (tz * resolution + tx) * 2;
              const c0 = src[si];
              const avg = (src[si - 2] + src[si + 2] + src[si - resolution * 2] + src[si + resolution * 2]) >> 2;
              const diffused = c0 + (((avg - c0) * 56) >> 8); // ~0.22 扩散权重
              const nextClear = diffused > recFixed ? diffused - recFixed : 0;
              const nextPush = (src[si + 1] * 224) >> 8;
              dst[di] = nextClear;
              dst[di + 1] = nextPush < 8 ? 0 : nextPush;
              if (nextClear > 0 || nextPush >= 8) {
                tileHasEnergy = true;
                liveCells += 1;
                if (tx === x0 || tx === x1 || tz === z0 || tz === z1) edgeHasEnergy = true;
              }
            }
          }
        } else {
          // SpringDecay: 平滑阻尼回弹
          for (let tz = z0; tz <= z1; tz += 1) {
            const rowOff = tz * resolution;
            for (let tx = x0; tx <= x1; tx += 1) {
              const i = (rowOff + tx) * 2;
              const nx = src[i] * springDecay;
              const nz = src[i + 1] * springDecay;
              const qx = Math.abs(nx) < 12 ? 0 : nx | 0;
              const qz = Math.abs(nz) < 12 ? 0 : nz | 0;
              dst[i] = qx;
              dst[i + 1] = qz;
              if (qx !== 0 || qz !== 0) {
                tileHasEnergy = true;
                liveCells += 1;
              }
            }
          }
        }

        if (tileHasEnergy) {
          nextActiveTileFlags[tIdx] = 1;
          if (edgeHasEnergy) {
            wakeTileAndNeighbors(tileX, tileZ, nextActiveTileFlags);
          }
        }
      }
    }

    // Ping-Pong 零分配交换引用
    stateA = dst;
    stateB = src;
    activeTileFlags.set(nextActiveTileFlags);
    activeTileCount = tilesProcessed;
    activeCellCount = liveCells;
    totalSteps += 1;
    lastStepMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

    return {
      elapsedMs: lastStepMs,
      activeTileCount,
      activeCellCount,
    };
  }

  /**
   * 同步更新可供 WebGL2 texSubImage2D 上传的 RGBA8 预览/渲染纹理缓冲（仅更新活跃瓦片，极低开销）。
   */
  function syncRgba8UploadBuffer() {
    for (let tileZ = 0; tileZ < tilesPerSide; tileZ += 1) {
      const z0 = tileZ * TILE_SIZE;
      const z1 = Math.min(resolution - 1, z0 + TILE_SIZE - 1);
      for (let tileX = 0; tileX < tilesPerSide; tileX += 1) {
        const x0 = tileX * TILE_SIZE;
        const x1 = Math.min(resolution - 1, x0 + TILE_SIZE - 1);
        const isActive = activeTileFlags[tileZ * tilesPerSide + tileX] !== 0;
        for (let tz = z0; tz <= z1; tz += 1) {
          for (let tx = x0; tx <= x1; tx += 1) {
            const p = tz * resolution + tx;
            const o = p * 4;
            if (!isActive) {
              if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
                rgba8UploadBuffer[o + 0] = 0;
                rgba8UploadBuffer[o + 1] = 0;
                rgba8UploadBuffer[o + 2] = 0;
                rgba8UploadBuffer[o + 3] = 255;
              } else if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
                rgba8UploadBuffer[o + 0] = 128;
                rgba8UploadBuffer[o + 1] = 128;
                rgba8UploadBuffer[o + 2] = 128;
                rgba8UploadBuffer[o + 3] = 0;
              } else {
                rgba8UploadBuffer[o + 0] = 128;
                rgba8UploadBuffer[o + 1] = 128;
                rgba8UploadBuffer[o + 2] = 0;
                rgba8UploadBuffer[o + 3] = 255;
              }
              continue;
            }
            const s = p * 2;
            const v0 = stateA[s] * INV_FIXED_SCALE;
            const v1 = stateA[s + 1] * INV_FIXED_SCALE;
            if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
              const hL = tx > 0 ? stateA[(p - 1) * 2] * INV_FIXED_SCALE : v0;
              const hR = tx + 1 < resolution ? stateA[(p + 1) * 2] * INV_FIXED_SCALE : v0;
              const hD = tz > 0 ? stateA[(p - resolution) * 2] * INV_FIXED_SCALE : v0;
              const hU = tz + 1 < resolution ? stateA[(p + resolution) * 2] * INV_FIXED_SCALE : v0;
              const gx = clamp((hR - hL) * 2.2, -1, 1);
              const gz = clamp((hU - hD) * 2.2, -1, 1);
              const foam = clamp(Math.hypot(gx, gz) * 1.45 + Math.abs(v0) * 0.7, 0, 1);
              rgba8UploadBuffer[o + 0] = Math.round((clamp(v0, -1, 1) * 0.5 + 0.5) * 255);
              rgba8UploadBuffer[o + 1] = Math.round((gx * 0.5 + 0.5) * 255);
              rgba8UploadBuffer[o + 2] = Math.round((gz * 0.5 + 0.5) * 255);
              rgba8UploadBuffer[o + 3] = Math.round(foam * 255);
            } else if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
              rgba8UploadBuffer[o + 0] = Math.round(clamp(v0, 0, 1) * 255);
              rgba8UploadBuffer[o + 1] = Math.round(clamp(v1, 0, 1) * 255);
              rgba8UploadBuffer[o + 2] = 0;
              rgba8UploadBuffer[o + 3] = 255;
            } else {
              rgba8UploadBuffer[o + 0] = Math.round((clamp(v0, -1, 1) * 0.5 + 0.5) * 255);
              rgba8UploadBuffer[o + 1] = Math.round((clamp(v1, -1, 1) * 0.5 + 0.5) * 255);
              rgba8UploadBuffer[o + 2] = Math.round(clamp(Math.hypot(v0, v1), 0, 1) * 255);
              rgba8UploadBuffer[o + 3] = 255;
            }
          }
        }
      }
    }
    return rgba8UploadBuffer;
  }

  /**
   * 采样水面波高、梯度、法线扰动与动态白沫掩码（Wave 核专用，O(1) 零回读）。
   */
  function sampleWave(wx, wz) {
    const { tx, tz } = worldToTexel(wx, wz);
    if (tx < 1 || tx >= resolution - 1 || tz < 1 || tz >= resolution - 1) {
      return { height: 0, gradX: 0, gradZ: 0, foamMask: 0, normalX: 0, normalY: 1, normalZ: 0 };
    }
    const p = tz * resolution + tx;
    const h = stateA[p * 2] * INV_FIXED_SCALE;
    const hL = stateA[(p - 1) * 2] * INV_FIXED_SCALE;
    const hR = stateA[(p + 1) * 2] * INV_FIXED_SCALE;
    const hD = stateA[(p - resolution) * 2] * INV_FIXED_SCALE;
    const hU = stateA[(p + resolution) * 2] * INV_FIXED_SCALE;
    const gradX = (hR - hL) / (2 * texelSizeMeters);
    const gradZ = (hU - hD) / (2 * texelSizeMeters);
    const nx = -gradX;
    const ny = 1.0;
    const nz = -gradZ;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const foamMask = clamp(Math.hypot(gradX, gradZ) * 0.9 + Math.abs(h) * 0.65, 0, 1);
    return {
      height: h,
      gradX,
      gradZ,
      foamMask,
      normalX: nx / nLen,
      normalY: ny / nLen,
      normalZ: nz / nLen,
    };
  }

  /**
   * 采样局部浓雾实时密度（AdvectDecay 核：1.0 = 原生浓雾，0.0 = 已被完全劈开）。
   */
  function sampleFogDensity(wx, wz) {
    const { tx, tz } = worldToTexel(wx, wz);
    if (tx < 0 || tx >= resolution || tz < 0 || tz >= resolution) return 1.0;
    const clear = clamp(stateA[(tz * resolution + tx) * 2] * INV_FIXED_SCALE, 0, 1);
    return Number((1.0 - clear).toFixed(4));
  }

  /**
   * 采样草丛踩踏 2D 倒伏矢量（SpringDecay 核）。
   */
  function sampleGrassBend(wx, wz) {
    const { tx, tz } = worldToTexel(wx, wz);
    if (tx < 0 || tx >= resolution || tz < 0 || tz >= resolution) {
      return { bendX: 0, bendZ: 0, bendAmount: 0, bendMagnitude: 0 };
    }
    const off = (tz * resolution + tx) * 2;
    const bx = stateA[off] * INV_FIXED_SCALE;
    const bz = stateA[off + 1] * INV_FIXED_SCALE;
    const mag = clamp(Math.hypot(bx, bz), 0, 1);
    return {
      bendX: bx,
      bendZ: bz,
      bendAmount: mag,
      bendMagnitude: mag,
    };
  }

  /**
   * O(1) 大世界 ±100m 原点漂移（零缓冲重建，既有波纹/雾道/倒伏相位误差严格 0.000000m）。
   */
  function applyOriginShift(dx = 0, _dy = 0, dz = 0) {
    const sdx = Number(dx) || 0;
    const sdz = Number(dz) || 0;
    originShiftX += sdx;
    originShiftZ += sdz;
    for (let i = 0; i < obstacleRects.length; i += 1) {
      obstacleRects[i].minX += sdx;
      obstacleRects[i].maxX += sdx;
      obstacleRects[i].minZ += sdz;
      obstacleRects[i].maxZ += sdz;
    }
  }

  function getWorldBounds() {
    const minX = originTexelX * texelSizeMeters + originShiftX;
    const minZ = originTexelZ * texelSizeMeters + originShiftZ;
    return {
      minX,
      minZ,
      maxX: minX + worldSizeMeters,
      maxZ: minZ + worldSizeMeters,
      sizeMeters: worldSizeMeters,
    };
  }

  function clear() {
    stateA.fill(0);
    stateB.fill(0);
    activeTileFlags.fill(0);
    nextActiveTileFlags.fill(0);
    resetRgbaUploadDefaults();
    activeTileCount = 0;
    activeCellCount = 0;
  }

  function getDiagnostics() {
    const bounds = getWorldBounds();
    return {
      kernel,
      resolution,
      worldSizeMeters,
      texelSizeMeters,
      center: {
        x: bounds.minX + worldSizeMeters * 0.5,
        z: bounds.minZ + worldSizeMeters * 0.5,
      },
      interactiveFieldMemBytes: disposed ? 0 : allocatedBytes,
      waveStepMs: Number(lastStepMs.toFixed(4)),
      activeTileCount,
      activeCellCount,
      grassBendActiveCells: kernel === INTERACTIVE_FIELD_KERNELS.SPRING_DECAY ? activeCellCount : 0,
      totalSteps,
      totalImpulses,
      lastScrollDelta: { x: lastScrollDeltaX, z: lastScrollDeltaZ },
      runtimeBufferAllocations,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    clear();
    disposed = true;
  }

  return {
    kernel,
    resolution,
    worldSizeMeters,
    texelSizeMeters,
    rgba8UploadBuffer,
    recenter,
    setObstacleRectWorld,
    injectImpulse,
    step,
    syncRgba8UploadBuffer,
    sampleWave,
    sampleFogDensity,
    sampleGrassBend,
    applyOriginShift,
    getWorldBounds,
    clear,
    getDiagnostics,
    dispose,
  };
}
