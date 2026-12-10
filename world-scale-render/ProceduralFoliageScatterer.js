// ProceduralFoliageScatterer.js — 0~60m 植被与碎石程序化散布通道（绝不进 BVH、不进物理、不存逐棵 JSON）。
// 职责：
//   1. 基于逻辑世界地块坐标确定性哈希种子 + 排除遮罩（建筑室内/道路 0 误长）实时生成 10,000+ 实例矩阵与根部地表底色混入参数。
//   2. 最外圈 50~60m（fadeStartMeters..maxRadiusMeters）执行高度沉地（heightSink: 0→1）+ Bayer 4×4 屏幕 Dither 淡隐（ditherAlpha: 1→0），
//      与远处地表草地/碎石纹理无缝衔接。
//   3. 原生支持 applyOriginShift(dx, dy, dz) 逻辑种子零漂移跳跃，输出 WebGL2 InstancedMesh / WebGPU Compute 双轨紧凑缓冲。

export const FOLIAGE_SCATTER_CONTRACT = Object.freeze({
  entersBvh: false,
  entersPhysics: false,
  serializedPerInstanceJson: false,
  defaultMaxRadiusMeters: 60,
  defaultFadeStartMeters: 50,
});

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function hash2i(ix, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function nextHashFloat(stateObj) {
  stateObj.s = (Math.imul(stateObj.s, 1664525) + 1013904223) >>> 0;
  return stateObj.s / 4294967296;
}

/**
 * 计算外圈平滑退场参数：0~fadeStart 满高度不透明；fadeStart~maxRadius 单调沉地（0→1）并淡隐（1→0）。
 */
export function evaluateFoliageEdgeFade(distanceMeters, fadeStartMeters = 50, maxRadiusMeters = 60) {
  const d = Math.max(0, sanitizeFinite(distanceMeters, 0));
  if (d <= fadeStartMeters) {
    return { visible: true, heightSink: 0, ditherAlpha: 1 };
  }
  if (d >= maxRadiusMeters) {
    return { visible: false, heightSink: 1, ditherAlpha: 0 };
  }
  const t = (d - fadeStartMeters) / Math.max(0.001, maxRadiusMeters - fadeStartMeters);
  const smooth = t * t * (3 - 2 * t);
  return {
    visible: true,
    heightSink: smooth,
    ditherAlpha: 1 - smooth,
  };
}

/**
 * WebGL2 GLSL 300 es Bayer 4×4 屏幕 Dither 淡隐 + 根部地表底色混入片段。
 */
export const GLSL300_FOLIAGE_DITHER_SNIPPET = /* glsl */ `
float bayer4x4(vec2 fragCoord) {
  int x = int(mod(fragCoord.x, 4.0));
  int y = int(mod(fragCoord.y, 4.0));
  int idx = y * 4 + x;
  const float m[16] = float[16](
    0.0/16.0,  8.0/16.0,  2.0/16.0, 10.0/16.0,
    12.0/16.0, 4.0/16.0, 14.0/16.0,  6.0/16.0,
    3.0/16.0, 11.0/16.0,  1.0/16.0,  9.0/16.0,
    15.0/16.0, 7.0/16.0, 13.0/16.0,  5.0/16.0
  );
  return m[idx];
}

void applyFoliageEdgeDitherAndGroundBlend(
  inout vec3 bladeColor,
  vec3 groundTint,
  float bladeHeightNorm,
  float ditherAlpha,
  vec2 fragCoord
) {
  if (ditherAlpha < bayer4x4(fragCoord)) {
    discard;
  }
  // 草片根部 30% 混入脚下地表贴图主色，与远处草地地表无缝衔接
  float rootBlend = (1.0 - smoothstep(0.0, 0.35, bladeHeightNorm)) * 0.72;
  bladeColor = mix(bladeColor, groundTint, rootBlend);
}
`;

/**
 * WebGPU WGSL Compute 散布与 Bayer Dither 渲染同源契约片段。
 */
export const WGSL_FOLIAGE_SCATTER_SNIPPET = /* wgsl */ `
struct FoliageInstance {
  posScale: vec4<f32>,      // xyz = worldPos, w = scale
  rotSinkAlphaType: vec4<f32>, // x = rotY, y = heightSink, z = ditherAlpha, w = kind (0=grass, 1=rubble)
  groundTintPad: vec4<f32>, // xyz = groundTintRgb, w = bladeHeight
};

fn evaluateEdgeFade(dist: f32, fadeStart: f32, maxRadius: f32) -> vec2<f32> {
  let t = clamp((dist - fadeStart) / max(0.001, maxRadius - fadeStart), 0.0, 1.0);
  let s = t * t * (3.0 - 2.0 * t);
  return vec2<f32>(s, 1.0 - s); // x = heightSink, y = ditherAlpha
}
`;

/**
 * WebGL2 GLSL 300 es 踩草顺向倒伏回弹（LocalInteractiveField2D SpringDecay）+ Phase F1 共享风场（windDir + windTime）顶点偏移片段。
 */
export const GLSL300_FOLIAGE_BEND_AND_WIND_VERT_SNIPPET = /* glsl */ `
vec3 applyFoliageBendAndWind(
  vec3 localBladePos,
  float bladeHeightNorm,
  vec3 instanceWorldPos,
  vec2 trampleBendXZ,
  vec2 windDir,
  float windTime,
  float windStrength
) {
  float h = clamp(bladeHeightNorm, 0.0, 1.0);
  float flex = h * h;
  // 1. 共享 Phase F1 日式风浪相位（与地表草皮滚动风浪同源同向）
  float wavePhase = dot(instanceWorldPos.xz, windDir) * 0.28 - windTime * 2.1;
  float gust = (sin(wavePhase) * 0.65 + sin(wavePhase * 1.9 + instanceWorldPos.x * 0.13) * 0.35) * windStrength;
  vec2 windOffset = windDir * (gust * 0.24 * flex);

  // 2. LocalInteractiveField2D('SpringDecay') 角色/外骨骼/载具碾压顺向倒伏矢量
  float bendMag = clamp(length(trampleBendXZ), 0.0, 1.0);
  vec2 totalXZ = trampleBendXZ * (0.78 * flex) + windOffset * (1.0 - bendMag * 0.65);

  // 3. 近似保持草叶弧长：倒伏越大，草尖高度按 sqrt(1 - bend^2) 压低贴地
  float ySquash = 1.0 - (1.0 - sqrt(max(0.18, 1.0 - bendMag * bendMag * 0.82))) * flex;
  return vec3(localBladePos.x + totalXZ.x, localBladePos.y * ySquash, localBladePos.z + totalXZ.y);
}
`;

/**
 * WebGPU WGSL 同源踩草倒伏回弹 + 共享风场顶点偏移片段。
 */
export const WGSL_FOLIAGE_BEND_AND_WIND_VERT_SNIPPET = /* wgsl */ `
fn applyFoliageBendAndWind(
  localBladePos: vec3<f32>,
  bladeHeightNorm: f32,
  instanceWorldPos: vec3<f32>,
  trampleBendXZ: vec2<f32>,
  windDir: vec2<f32>,
  windTime: f32,
  windStrength: f32
) -> vec3<f32> {
  let h = clamp(bladeHeightNorm, 0.0, 1.0);
  let flex = h * h;
  let wavePhase = dot(instanceWorldPos.xz, windDir) * 0.28 - windTime * 2.1;
  let gust = (sin(wavePhase) * 0.65 + sin(wavePhase * 1.9 + instanceWorldPos.x * 0.13) * 0.35) * windStrength;
  let windOffset = windDir * (gust * 0.24 * flex);
  let bendMag = clamp(length(trampleBendXZ), 0.0, 1.0);
  let totalXZ = trampleBendXZ * (0.78 * flex) + windOffset * (1.0 - bendMag * 0.65);
  let ySquash = 1.0 - (1.0 - sqrt(max(0.18, 1.0 - bendMag * bendMag * 0.82))) * flex;
  return vec3<f32>(localBladePos.x + totalXZ.x, localBladePos.y * ySquash, localBladePos.z + totalXZ.y);
}
`;

/**
 * 创建 0~60m 零 GC 程序化植被与碎石散布器（支持 10,000+ 实例与 100m 原点漂移零跳跃）。
 */
export function createProceduralFoliageScatterer(options = {}) {
  const maxRadiusMeters = Math.max(10, sanitizeFinite(options.maxRadiusMeters, FOLIAGE_SCATTER_CONTRACT.defaultMaxRadiusMeters));
  const fadeStartMeters = Math.max(
    5,
    Math.min(maxRadiusMeters - 1, sanitizeFinite(options.fadeStartMeters, FOLIAGE_SCATTER_CONTRACT.defaultFadeStartMeters))
  );
  const tileSizeMeters = Math.max(4, sanitizeFinite(options.tileSizeMeters, 10));
  const instancesPerTile = Math.max(8, Math.floor(sanitizeFinite(options.instancesPerTile, 128)));
  const maxInstances = Math.max(1024, Math.floor(sanitizeFinite(options.maxInstances, 16384)));
  const seed = Math.floor(sanitizeFinite(options.seed, 20261209)) | 0;
  const rubbleRatio = Math.max(0, Math.min(0.6, sanitizeFinite(options.rubbleRatio, 0.18)));

  const exclusionRects = []; // { minX, maxX, minZ, maxZ } 逻辑坐标，用于排除道路与建筑室内
  const customExclusionFn = typeof options.isExcluded === 'function' ? options.isExcluded : null;
  const sampleHeightFn = typeof options.sampleTerrainHeight === 'function' ? options.sampleTerrainHeight : () => 0;
  const sampleGroundColorFn =
    typeof options.sampleGroundColor === 'function'
      ? options.sampleGroundColor
      : (lx, lz) => {
          const patch = Math.sin(lx * 0.05) * Math.cos(lz * 0.05) * 0.5 + 0.5;
          return [0.24 + patch * 0.08, 0.29 + patch * 0.10, 0.16 + patch * 0.04];
        };

  // FP64 原点漂移偏置，所有种子基于逻辑坐标 (logicalX, logicalZ)，漂移后草丛零跳跃！
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;

  // 零 GC 预分配紧凑输出缓冲（适配 WebGL2 InstancedMesh 与 WebGPU StorageBuffer）
  const posScaleBuffer = new Float32Array(maxInstances * 4);       // [x, y, z, scale]
  const rotSinkAlphaTypeBuffer = new Float32Array(maxInstances * 4); // [rotY, heightSink, ditherAlpha, kind]
  const groundTintBuffer = new Float32Array(maxInstances * 3);     // [r, g, b]
  const bendVectorBuffer = new Float32Array(maxInstances * 2);     // [bendX, bendZ]（Phase F2 SpringDecay 踩草倒伏回弹）

  // Phase F2 可选踩草交互场绑定（零破坏向后兼容）与 Phase F1 共享风场参数
  let interactiveField = options.interactiveField || null;
  let windDirX = sanitizeFinite(options.windDir?.[0], 0.85);
  let windDirZ = sanitizeFinite(options.windDir?.[1], 0.52);
  const wLen = Math.hypot(windDirX, windDirZ);
  if (wLen > 1e-5) {
    windDirX /= wLen;
    windDirZ /= wLen;
  } else {
    windDirX = 0.85;
    windDirZ = 0.52;
  }
  let windTime = sanitizeFinite(options.windTime, 0);
  let windStrength = Math.max(0, Math.min(2.0, sanitizeFinite(options.windStrength, 0.42)));

  let activeInstanceCount = 0;
  let grassCount = 0;
  let rubbleCount = 0;
  let excludedSkipCount = 0;
  let bentGrassInstanceCount = 0;
  let lastBuildMs = 0;

  function setInteractiveField(field) {
    interactiveField = field || null;
  }

  function setWindState({ windDir, windTime: nextWindTime, windStrength: nextWindStrength } = {}) {
    if (Array.isArray(windDir) && windDir.length >= 2) {
      const dx = sanitizeFinite(windDir[0], windDirX);
      const dz = sanitizeFinite(windDir[1], windDirZ);
      const len = Math.hypot(dx, dz);
      if (len > 1e-5) {
        windDirX = dx / len;
        windDirZ = dz / len;
      }
    }
    if (nextWindTime !== undefined) {
      windTime = sanitizeFinite(nextWindTime, windTime);
    }
    if (nextWindStrength !== undefined) {
      windStrength = Math.max(0, Math.min(2.0, sanitizeFinite(nextWindStrength, windStrength)));
    }
  }

  function addExclusionRect(minX, maxX, minZ, maxZ) {
    // 转为当前逻辑坐标，后续漂移自动跟随
    exclusionRects.push({
      minX: Math.min(minX, maxX) - originShiftX,
      maxX: Math.max(minX, maxX) - originShiftX,
      minZ: Math.min(minZ, maxZ) - originShiftZ,
      maxZ: Math.max(minZ, maxZ) - originShiftZ,
    });
  }

  function clearExclusionRects() {
    exclusionRects.length = 0;
  }

  function isLogicalExcluded(lx, lz) {
    for (let i = 0; i < exclusionRects.length; i += 1) {
      const r = exclusionRects[i];
      if (lx >= r.minX && lx <= r.maxX && lz >= r.minZ && lz <= r.maxZ) return true;
    }
    if (customExclusionFn && customExclusionFn(lx, lz)) return true;
    return false;
  }

  /**
   * 围绕当前主角/相机世界坐标重建 0~60m 活跃植被/碎石实例缓冲（100% 确定性，零每帧堆分配）。
   */
  function updateAroundFocus(focusWorldPos) {
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const t0 = nowFn();

    const focusLx = sanitizeFinite(focusWorldPos?.x, 0) - originShiftX;
    const focusLz = sanitizeFinite(focusWorldPos?.z, 0) - originShiftZ;
    const maxRadiusSq = maxRadiusMeters * maxRadiusMeters;

    const minTx = Math.floor((focusLx - maxRadiusMeters) / tileSizeMeters);
    const maxTx = Math.floor((focusLx + maxRadiusMeters) / tileSizeMeters);
    const minTz = Math.floor((focusLz - maxRadiusMeters) / tileSizeMeters);
    const maxTz = Math.floor((focusLz + maxRadiusMeters) / tileSizeMeters);

    let count = 0;
    let gCnt = 0;
    let rCnt = 0;
    let skipped = 0;
    let bentCnt = 0;
    const hasGrassBendSampler = Boolean(interactiveField && typeof interactiveField.sampleGrassBend === 'function');
    const rngState = { s: 0 };

    for (let tz = minTz; tz <= maxTz && count < maxInstances; tz += 1) {
      const tileBaseZ = tz * tileSizeMeters;
      for (let tx = minTx; tx <= maxTx && count < maxInstances; tx += 1) {
        const tileBaseX = tx * tileSizeMeters;
        // 整块地块快速半径粗筛
        const closestX = Math.max(tileBaseX, Math.min(focusLx, tileBaseX + tileSizeMeters));
        const closestZ = Math.max(tileBaseZ, Math.min(focusLz, tileBaseZ + tileSizeMeters));
        const dxTile = closestX - focusLx;
        const dzTile = closestZ - focusLz;
        if (dxTile * dxTile + dzTile * dzTile >= maxRadiusSq) continue;

        rngState.s = hash2i(tx, tz, seed);
        for (let k = 0; k < instancesPerTile && count < maxInstances; k += 1) {
          const rx = nextHashFloat(rngState);
          const rz = nextHashFloat(rngState);
          const rScale = nextHashFloat(rngState);
          const rRot = nextHashFloat(rngState);
          const rKind = nextHashFloat(rngState);

          const lx = tileBaseX + rx * tileSizeMeters;
          const lz = tileBaseZ + rz * tileSizeMeters;
          const dx = lx - focusLx;
          const dz = lz - focusLz;
          const distSq = dx * dx + dz * dz;
          if (distSq >= maxRadiusSq) continue;

          if (isLogicalExcluded(lx, lz)) {
            skipped += 1;
            continue;
          }

          const dist = Math.sqrt(distSq);
          const fade = evaluateFoliageEdgeFade(dist, fadeStartMeters, maxRadiusMeters);
          if (!fade.visible) continue;

          const isRubble = rKind < rubbleRatio;
          const scale = isRubble ? 0.28 + rScale * 0.42 : 0.65 + rScale * 0.75;
          const baseY = sampleHeightFn(lx, lz);
          // 高度沉地：外圈 50~60m 随 heightSink 平滑沉入地表以下
          const sinkOffset = fade.heightSink * scale * 0.85;

          const wx = lx + originShiftX;
          const wy = baseY - sinkOffset + originShiftY;
          const wz = lz + originShiftZ;

          const pOff = count * 4;
          posScaleBuffer[pOff + 0] = wx;
          posScaleBuffer[pOff + 1] = wy;
          posScaleBuffer[pOff + 2] = wz;
          posScaleBuffer[pOff + 3] = scale;

          rotSinkAlphaTypeBuffer[pOff + 0] = rRot * Math.PI * 2;
          rotSinkAlphaTypeBuffer[pOff + 1] = fade.heightSink;
          rotSinkAlphaTypeBuffer[pOff + 2] = fade.ditherAlpha;
          rotSinkAlphaTypeBuffer[pOff + 3] = isRubble ? 1 : 0;

          const tint = sampleGroundColorFn(lx, lz);
          const tOff = count * 3;
          groundTintBuffer[tOff + 0] = tint[0];
          groundTintBuffer[tOff + 1] = tint[1];
          groundTintBuffer[tOff + 2] = tint[2];

          const bOff = count * 2;
          if (!isRubble && hasGrassBendSampler) {
            const bend = interactiveField.sampleGrassBend(wx, wz);
            bendVectorBuffer[bOff + 0] = bend.bendX;
            bendVectorBuffer[bOff + 1] = bend.bendZ;
            if (bend.bendMagnitude > 0.02) bentCnt += 1;
          } else {
            bendVectorBuffer[bOff + 0] = 0;
            bendVectorBuffer[bOff + 1] = 0;
          }

          count += 1;
          if (isRubble) rCnt += 1;
          else gCnt += 1;
        }
      }
    }

    activeInstanceCount = count;
    grassCount = gCnt;
    rubbleCount = rCnt;
    excludedSkipCount = skipped;
    bentGrassInstanceCount = bentCnt;
    lastBuildMs = nowFn() - t0;

    return {
      activeInstanceCount,
      grassCount,
      rubbleCount,
      excludedSkipCount,
      bentGrassInstanceCount,
      elapsedMs: lastBuildMs,
      posScaleBuffer,
      rotSinkAlphaTypeBuffer,
      groundTintBuffer,
      bendVectorBuffer,
    };
  }

  /**
   * 100m 整格原点漂移（同步更新偏置，下一次或原地同步平移后所有草丛世界位置零跳跃）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sdx = sanitizeFinite(dx, 0);
    const sdy = sanitizeFinite(dy, 0);
    const sdz = sanitizeFinite(dz, 0);
    originShiftX += sdx;
    originShiftY += sdy;
    originShiftZ += sdz;
    for (let i = 0; i < activeInstanceCount; i += 1) {
      const pOff = i * 4;
      posScaleBuffer[pOff + 0] += sdx;
      posScaleBuffer[pOff + 1] += sdy;
      posScaleBuffer[pOff + 2] += sdz;
    }
  }

  /**
   * 仅原地刷新所有活跃草叶实例的倒伏矢量缓冲（不重建位置，零 GC，适配每帧与 SpringDecay 联动）。
   */
  function refreshGrassBendBuffer() {
    let bentCnt = 0;
    const hasGrassBendSampler = Boolean(interactiveField && typeof interactiveField.sampleGrassBend === 'function');
    for (let i = 0; i < activeInstanceCount; i += 1) {
      const pOff = i * 4;
      const bOff = i * 2;
      const isRubble = rotSinkAlphaTypeBuffer[pOff + 3] > 0.5;
      if (!isRubble && hasGrassBendSampler) {
        const bend = interactiveField.sampleGrassBend(posScaleBuffer[pOff + 0], posScaleBuffer[pOff + 2]);
        bendVectorBuffer[bOff + 0] = bend.bendX;
        bendVectorBuffer[bOff + 1] = bend.bendZ;
        if (bend.bendMagnitude > 0.02) bentCnt += 1;
      } else {
        bendVectorBuffer[bOff + 0] = 0;
        bendVectorBuffer[bOff + 1] = 0;
      }
    }
    bentGrassInstanceCount = bentCnt;
    return bentCnt;
  }

  function getStats() {
    const fieldDiag =
      interactiveField && typeof interactiveField.getDiagnostics === 'function'
        ? interactiveField.getDiagnostics()
        : null;
    return {
      ...FOLIAGE_SCATTER_CONTRACT,
      maxRadiusMeters,
      fadeStartMeters,
      activeInstanceCount,
      grassCount,
      rubbleCount,
      excludedSkipCount,
      bentGrassInstanceCount,
      grassBendActiveCells: fieldDiag ? fieldDiag.grassBendActiveCells : 0,
      interactiveFieldConnected: Boolean(interactiveField),
      windState: { windDir: [windDirX, windDirZ], windTime, windStrength },
      lastBuildMs,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
    };
  }

  function getDiagnostics() {
    return getStats();
  }

  return {
    contract: FOLIAGE_SCATTER_CONTRACT,
    entersBvh: false,
    entersPhysics: false,
    serializedPerInstanceJson: false,
    maxRadiusMeters,
    fadeStartMeters,
    posScaleBuffer,
    rotSinkAlphaTypeBuffer,
    groundTintBuffer,
    bendVectorBuffer,
    setInteractiveField,
    setWindState,
    refreshGrassBendBuffer,
    addExclusionRect,
    clearExclusionRects,
    updateAroundFocus,
    applyOriginShift,
    getStats,
    getDiagnostics,
    shaders: {
      glsl300: GLSL300_FOLIAGE_DITHER_SNIPPET,
      wgsl: WGSL_FOLIAGE_SCATTER_SNIPPET,
      glsl300BendAndWind: GLSL300_FOLIAGE_BEND_AND_WIND_VERT_SNIPPET,
      wgslBendAndWind: WGSL_FOLIAGE_BEND_AND_WIND_VERT_SNIPPET,
    },
  };
}
