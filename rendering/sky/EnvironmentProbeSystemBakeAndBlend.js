// EnvironmentProbeSystemBakeAndBlend.js — 环境探针 Top-2 权重裁决、IBL/SH 融合求值与分帧 RGBM 天空 PMREM 烘焙内核（L2 · <=190L）。
// 单一职责：隔离探针空间混合计算与 6 面预分配 PMREM 分帧写入逻辑，保证 4 轮分帧重烘显存净增严格 +0/+0。

import {
  SH_MODES,
  blendShProbes,
  cubemapFaceUvToDirection,
  evaluateSh16Cpu,
  evaluateSh9Cpu,
} from './SphericalHarmonicsCore.js';
import {
  clampProbeUnit,
  computeProbeBoxWeight,
  evaluateBoxProjectedDirection,
  normalizeProbeVec3,
  perceptualRoughnessToMipLevel,
  sanitizeProbeFinite,
} from './EnvironmentProbeSystemMath.js';

/**
 * 查询指定世界坐标处的 Top-2 局部探针 + 全局默认探针权重（严格保证 w0 + w1 + wGlobal === 1.0）。
 */
export function resolveProbesAtWorldPosition(context, worldPos) {
  const { spatialIndex, localProbes, defaultGlobalProbe, blendedSh9, blendedSh16 } = context;
  const pos = Array.isArray(worldPos)
    ? [sanitizeProbeFinite(worldPos[0], 0), sanitizeProbeFinite(worldPos[1], 0), sanitizeProbeFinite(worldPos[2], 0)]
    : [sanitizeProbeFinite(worldPos?.x, 0), sanitizeProbeFinite(worldPos?.y, 0), sanitizeProbeFinite(worldPos?.z, 0)];

  let candidates = null;
  if (spatialIndex && typeof spatialIndex.queryDynamicRadius === 'function') {
    const hits = spatialIndex.queryDynamicRadius(pos[0], pos[1], pos[2], 64, 1 << 6);
    if (Array.isArray(hits) && hits.length > 0) {
      candidates = [];
      for (let i = 0; i < hits.length; i += 1) {
        const hit = hits[i];
        const probeId = hit.userData?.probeId || (String(hit.id || '').startsWith('env_probe:') ? String(hit.id).slice(10) : null);
        if (probeId && localProbes.has(probeId)) candidates.push(localProbes.get(probeId));
      }
    }
  }
  if (!candidates || candidates.length === 0) {
    candidates = Array.from(localProbes.values());
  }

  const active = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const probe = candidates[i];
    const desiredWeight = computeProbeBoxWeight(pos, probe.boxMin, probe.boxMax, probe.blendDistance);
    if (desiredWeight > 1e-5) active.push({ probe, desiredWeight });
  }

  // 优先级裁决：importance 高者优先；同级时体积更小的盒优先（室内小盒稳定压过室外大盒）
  active.sort((a, b) => {
    if (b.probe.importance !== a.probe.importance) return b.probe.importance - a.probe.importance;
    return a.probe.volumeDiagSq - b.probe.volumeDiagSq;
  });

  const first = active[0] || null;
  const second = active[1] || null;
  let weight0 = first ? first.desiredWeight : 0;
  let weight1 = second ? Math.min(second.desiredWeight, Math.max(0, 1.0 - weight0)) : 0;
  const localTotal = weight0 + weight1;
  if (localTotal > 1.0) {
    const inv = 1.0 / localTotal;
    weight0 *= inv;
    weight1 *= inv;
  }
  const weightGlobal = Math.max(0, 1.0 - (weight0 + weight1));

  const shWeights = [weight0, weight1, weightGlobal];
  blendShProbes([first?.probe.sh9 || null, second?.probe.sh9 || null, defaultGlobalProbe.sh9], shWeights, blendedSh9, SH_MODES.SH9_IRRADIANCE);
  blendShProbes([first?.probe.sh16 || null, second?.probe.sh16 || null, defaultGlobalProbe.sh16], shWeights, blendedSh16, SH_MODES.SH16_RADIANCE);

  const minAmbientFloor =
    (first ? first.probe.interiorMinAmbientFloor * weight0 : 0) +
    (second ? second.probe.interiorMinAmbientFloor * weight1 : 0);

  return {
    position: pos,
    probe0: first ? first.probe : null,
    probe1: second ? second.probe : null,
    globalProbe: defaultGlobalProbe,
    weight0,
    weight1,
    weightGlobal,
    weightSum: Number((weight0 + weight1 + weightGlobal).toFixed(6)),
    shMode: context.shMode,
    blendedSh9,
    blendedSh16,
    interiorMinAmbientFloor: Number(minAmbientFloor.toFixed(4)),
  };
}

/**
 * 综合评估指定点与法线/反射方向的统一 IBL 镜面反射 + SH 漫反射环境光（含 Box Projection 与室内保底亮度）。
 */
export function evaluateProbesEnvironmentAt(context, {
  worldPos = [0, 1, 0],
  normal = [0, 1, 0],
  viewDir = [0, 0.3, 1],
  roughness = 0.4,
  mode = context.shMode,
  lanternBoost = 0.0,
} = {}) {
  const resolved = resolveProbesAtWorldPosition(context, worldPos);
  const { scratchDir, scratchIblRgb, scratchNormal, scratchView, scratchReflect, scratchShRgb } = context;
  normalizeProbeVec3(normal[0], normal[1], normal[2], scratchNormal);
  normalizeProbeVec3(viewDir[0], viewDir[1], viewDir[2], scratchView);
  const ndv = scratchNormal[0] * scratchView[0] + scratchNormal[1] * scratchView[1] + scratchNormal[2] * scratchView[2];
  normalizeProbeVec3(
    2 * ndv * scratchNormal[0] - scratchView[0],
    2 * ndv * scratchNormal[1] - scratchView[1],
    2 * ndv * scratchNormal[2] - scratchView[2],
    scratchReflect
  );
  const mipLevel = perceptualRoughnessToMipLevel(roughness, 6);
  const mipFade = clampProbeUnit(mipLevel / 6.0);

  let iblR = 0, iblG = 0, iblB = 0;
  const accumulateProbeIbl = (probe, weight) => {
    if (!probe || weight <= 1e-5) return;
    const dir = probe.boxProjection && !probe.isGlobal
      ? evaluateBoxProjectedDirection(scratchReflect, resolved.position, probe.probePos, probe.boxMin, probe.boxMax, true, scratchDir)
      : scratchReflect;
    const raw = probe.sampler(dir[0], dir[1], dir[2]);
    const mean = (raw[0] + raw[1] + raw[2]) / 3.0;
    const fadeKeep = 1 - mipFade * 0.45;
    const fadeMean = mean * mipFade * 0.45;
    iblR += (raw[0] * fadeKeep + fadeMean) * weight;
    iblG += (raw[1] * fadeKeep + fadeMean) * weight;
    iblB += (raw[2] * fadeKeep + fadeMean) * weight;
  };

  accumulateProbeIbl(resolved.probe0, resolved.weight0);
  accumulateProbeIbl(resolved.probe1, resolved.weight1);
  accumulateProbeIbl(resolved.globalProbe, resolved.weightGlobal);
  scratchIblRgb[0] = Math.max(0, iblR);
  scratchIblRgb[1] = Math.max(0, iblG);
  scratchIblRgb[2] = Math.max(0, iblB);

  const shRgb = mode === SH_MODES.SH16_RADIANCE
    ? evaluateSh16Cpu(resolved.blendedSh16, scratchNormal[0], scratchNormal[1], scratchNormal[2], scratchShRgb)
    : evaluateSh9Cpu(resolved.blendedSh9, scratchNormal[0], scratchNormal[1], scratchNormal[2], scratchShRgb);

  const floorBoost = resolved.interiorMinAmbientFloor + Math.max(0, sanitizeProbeFinite(lanternBoost, 0)) * 0.12;
  const shR = Math.max(shRgb[0], floorBoost * 0.96);
  const shG = Math.max(shRgb[1], floorBoost * 0.94);
  const shB = Math.max(shRgb[2], floorBoost * 0.90);

  return {
    iblRgb: [Number(scratchIblRgb[0].toFixed(5)), Number(scratchIblRgb[1].toFixed(5)), Number(scratchIblRgb[2].toFixed(5))],
    shRgb: [Number(shR.toFixed(5)), Number(shG.toFixed(5)), Number(shB.toFixed(5))],
    mipLevel: Number(mipLevel.toFixed(3)),
    weights: { w0: resolved.weight0, w1: resolved.weight1, wGlobal: resolved.weightGlobal },
    probeIds: [resolved.probe0?.id || null, resolved.probe1?.id || null],
    shMode: mode,
    interiorMinAmbientFloor: resolved.interiorMinAmbientFloor,
  };
}

/**
 * 在预分配 6 面 PMREM 帧缓冲上执行一帧分片 RGBM 烘焙（绝不新建 Uint8Array，保证 4 轮显存净增严格 +0/+0）。
 */
export function bakeSkyPmremFacesSlice(pmremFaces, pmremFaceSize, pendingMask, maxFaces, samplerFn, scratchDir) {
  let mask = pendingMask;
  let bakedFaces = 0;
  for (let face = 0; face < 6 && bakedFaces < maxFaces; face += 1) {
    const bit = 1 << face;
    if ((mask & bit) === 0) continue;
    const faceBuffer = pmremFaces[face];
    let offset = 0;
    for (let iy = 0; iy < pmremFaceSize; iy += 1) {
      const v = ((iy + 0.5) / pmremFaceSize) * 2.0 - 1.0;
      for (let ix = 0; ix < pmremFaceSize; ix += 1) {
        const u = ((ix + 0.5) / pmremFaceSize) * 2.0 - 1.0;
        cubemapFaceUvToDirection(face, u, v, scratchDir);
        const rgb = samplerFn(scratchDir[0], scratchDir[1], scratchDir[2]);
        const maxComp = Math.max(rgb[0], rgb[1], rgb[2], 1e-6);
        const mult = clampProbeUnit(Math.ceil((maxComp / 6.0) * 255) / 255);
        const invMult = mult > 1e-5 ? 1.0 / (mult * 6.0) : 0;
        faceBuffer[offset] = Math.round(clampProbeUnit(rgb[0] * invMult) * 255);
        faceBuffer[offset + 1] = Math.round(clampProbeUnit(rgb[1] * invMult) * 255);
        faceBuffer[offset + 2] = Math.round(clampProbeUnit(rgb[2] * invMult) * 255);
        faceBuffer[offset + 3] = Math.round(mult * 255);
        offset += 4;
      }
    }
    mask &= ~bit;
    bakedFaces += 1;
  }
  return { nextPendingMask: mask, bakedFaces };
}
