// VisualTemporalMetrics.mjs — 图形动态录屏逐帧时序异常量化分析核（纯数学零依赖，专抓静态闪烁/平滑运镜突变/相机瞬移/帧率崩塌 · <=185L）。

/** 计算相邻两帧缩略 RGB 缓冲的全局均值差、变化像素占比与 8×6 分块最大突变值（抓局部物体突现/消失与切边）。 */
export function analyzeFramePairDiff(prevRgba, currRgba, width, height, { pixelDiffThreshold = 14, gridCols = 8, gridRows = 6 } = {}) {
  const totalPx = Math.max(1, width * height);
  if (!prevRgba || !currRgba || prevRgba.length < totalPx * 4 || currRgba.length < totalPx * 4) {
    return { meanAbsDiff: 0, changedPixelRatio: 0, maxBlockJump: 0, maxBlockIndex: -1 };
  }
  const blockSums = new Float64Array(gridCols * gridRows);
  const blockCounts = new Uint32Array(gridCols * gridRows);
  let sumDiff = 0;
  let changedPx = 0;

  for (let y = 0; y < height; y += 1) {
    const by = Math.min(gridRows - 1, Math.floor((y * gridRows) / height));
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const d = (
        Math.abs(currRgba[i] - prevRgba[i]) +
        Math.abs(currRgba[i + 1] - prevRgba[i + 1]) +
        Math.abs(currRgba[i + 2] - prevRgba[i + 2])
      ) / 3;
      sumDiff += d;
      if (d >= pixelDiffThreshold) changedPx += 1;
      const bx = Math.min(gridCols - 1, Math.floor((x * gridCols) / width));
      const bIdx = by * gridCols + bx;
      blockSums[bIdx] += d;
      blockCounts[bIdx] += 1;
    }
  }

  let maxBlockJump = 0;
  let maxBlockIndex = -1;
  for (let b = 0; b < blockSums.length; b += 1) {
    const avg = blockCounts[b] > 0 ? blockSums[b] / blockCounts[b] : 0;
    if (avg > maxBlockJump) {
      maxBlockJump = avg;
      maxBlockIndex = b;
    }
  }

  return {
    meanAbsDiff: Number((sumDiff / totalPx).toFixed(3)),
    changedPixelRatio: Number((changedPx / totalPx).toFixed(4)),
    maxBlockJump: Number(maxBlockJump.toFixed(2)),
    maxBlockIndex,
  };
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)));
  return s[idx];
}

/**
 * 对一整段录屏采样的时序帧样本执行综合体检，输出机器可读结论与精确异常时间戳。
 * sample 结构：{ tMs, phase, rgba, width, height, fps, hwGpuMs, inFlightFrames, maxFramesInFlight, cameraPose: { position, yaw, pitch } }
 */
export function analyzeTemporalSequence(samples = [], {
  consoleErrors = [],
  pageErrors = [],
  staticFlickerMaxRatio = 0.035,
  staticMeanDiffMax = 3.2,
  smoothPoppingBlockJumpMin = 42,
  smoothPoppingSpikeFactor = 2.8,
  minMedianFps = 20,
  maxCameraStepMeters = 24,
  maxCameraStepYawRad = 0.68,
} = {}) {
  const issues = [];
  const byPhase = {};
  const validFps = [];
  const frameMsList = [];
  let maxInFlightSeen = 0;
  let maxInFlightCap = 3;

  const ensurePhase = (name) => {
    if (!byPhase[name]) {
      byPhase[name] = {
        sampleCount: 0,
        pairCount: 0,
        meanDiffs: [],
        changedRatios: [],
        blockJumps: [],
        pairTimestamps: [],
      };
    }
    return byPhase[name];
  };

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const phaseName = String(s.phase || 'default');
    const bucket = ensurePhase(phaseName);
    bucket.sampleCount += 1;
    if (Number.isFinite(s.fps) && s.fps > 0) {
      validFps.push(s.fps);
      frameMsList.push(1000 / s.fps);
    }
    if (Number.isFinite(s.inFlightFrames)) maxInFlightSeen = Math.max(maxInFlightSeen, s.inFlightFrames);
    if (Number.isFinite(s.maxFramesInFlight) && s.maxFramesInFlight > 0) maxInFlightCap = s.maxFramesInFlight;

    if (i > 0 && samples[i - 1].phase === phaseName) {
      const prev = samples[i - 1];
      const diff = analyzeFramePairDiff(prev.rgba, s.rgba, s.width, s.height);
      bucket.pairCount += 1;
      bucket.meanDiffs.push(diff.meanAbsDiff);
      bucket.changedRatios.push(diff.changedPixelRatio);
      bucket.blockJumps.push(diff.maxBlockJump);
      bucket.pairTimestamps.push(s.tMs);

      // 连续阶段内的相机瞬移检测（排除显式 preset 瞬切阶段）
      if (phaseName.startsWith('orbit') || phaseName.startsWith('zoom') || phaseName.startsWith('chord') || phaseName.startsWith('static')) {
        const p0 = prev.cameraPose?.position;
        const p1 = s.cameraPose?.position;
        if (p0 && p1) {
          const dp = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
          if (dp > maxCameraStepMeters) {
            issues.push({
              code: 'CAMERA_TELEPORT',
              severity: 'error',
              phase: phaseName,
              tMs: s.tMs,
              detail: `连续操控阶段 ${phaseName} 在 ${s.tMs}ms 发生位置突变 Δ=${dp.toFixed(2)}m (阈值 ${maxCameraStepMeters}m)`,
            });
          }
        }
        if (Number.isFinite(prev.cameraPose?.yaw) && Number.isFinite(s.cameraPose?.yaw)) {
          let dy = Math.abs(s.cameraPose.yaw - prev.cameraPose.yaw) % (Math.PI * 2);
          if (dy > Math.PI) dy = Math.PI * 2 - dy;
          if (dy > maxCameraStepYawRad) {
            issues.push({
              code: 'CAMERA_YAW_JUMP',
              severity: 'error',
              phase: phaseName,
              tMs: s.tMs,
              detail: `连续操控阶段 ${phaseName} 在 ${s.tMs}ms 发生视角偏航跳变 Δyaw=${dy.toFixed(2)}rad`,
            });
          }
        }
      }
    }
  }

  // 分阶段统计与闪烁/突变判定
  const summaryByPhase = {};
  for (const [phase, b] of Object.entries(byPhase)) {
    const maxRatio = b.changedRatios.length ? Math.max(...b.changedRatios) : 0;
    const avgMeanDiff = b.meanDiffs.length ? b.meanDiffs.reduce((a, x) => a + x, 0) / b.meanDiffs.length : 0;
    const medBlock = median(b.blockJumps);
    const maxBlock = b.blockJumps.length ? Math.max(...b.blockJumps) : 0;
    summaryByPhase[phase] = {
      samples: b.sampleCount,
      avgMeanDiff: Number(avgMeanDiff.toFixed(3)),
      maxChangedRatio: Number(maxRatio.toFixed(4)),
      medianBlockJump: Number(medBlock.toFixed(2)),
      maxBlockJump: Number(maxBlock.toFixed(2)),
    };

    if (phase.startsWith('static') && b.pairCount >= 2) {
      if (maxRatio > staticFlickerMaxRatio || avgMeanDiff > staticMeanDiffMax) {
        issues.push({
          code: 'STATIC_FLICKER',
          severity: 'warn',
          phase,
          tMs: b.pairTimestamps[0] || 0,
          detail: `静置阶段 ${phase} 检测到画面闪烁/漂移（最大变化像素比 ${(maxRatio * 100).toFixed(2)}%，均值差 ${avgMeanDiff.toFixed(2)}）`,
        });
      }
    }

    if ((phase.startsWith('orbit') || phase.startsWith('zoom')) && b.pairCount >= 3) {
      for (let k = 0; k < b.blockJumps.length; k += 1) {
        const bj = b.blockJumps[k];
        if (bj >= smoothPoppingBlockJumpMin && bj > Math.max(8, medBlock * smoothPoppingSpikeFactor)) {
          issues.push({
            code: 'MOTION_POPPING_SPIKE',
            severity: 'warn',
            phase,
            tMs: b.pairTimestamps[k],
            detail: `平滑运镜阶段 ${phase} 在 ${b.pairTimestamps[k]}ms 出现局部块突变 jump=${bj.toFixed(1)}（中位 ${medBlock.toFixed(1)}），疑似物体剔除/LOD/切边穿帮`,
          });
          break;
        }
      }
    }
  }

  const medianFps = Number(median(validFps).toFixed(1));
  const minFps = validFps.length ? Number(Math.min(...validFps).toFixed(1)) : 0;
  const maxFps = validFps.length ? Number(Math.max(...validFps).toFixed(1)) : 0;
  const p95FrameMs = Number(percentile(frameMsList, 0.95).toFixed(2));

  if (validFps.length > 0 && medianFps < minMedianFps) {
    issues.push({
      code: 'FPS_COLLAPSE',
      severity: 'error',
      phase: 'global',
      tMs: 0,
      detail: `持续中位帧率仅 ${medianFps} FPS（低于底线 ${minMedianFps} FPS）`,
    });
  }
  if (maxInFlightSeen > maxInFlightCap + 1) {
    issues.push({
      code: 'INFLIGHT_LEAK',
      severity: 'error',
      phase: 'global',
      tMs: 0,
      detail: `WebGPU inFlightFrames 峰值达到 ${maxInFlightSeen}（超出上限 ${maxInFlightCap}）`,
    });
  }
  if (consoleErrors.length > 0 || pageErrors.length > 0) {
    issues.push({
      code: 'RUNTIME_ERROR',
      severity: 'error',
      phase: 'global',
      tMs: 0,
      detail: `运行期出现错误：consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}`,
    });
  }

  const hasHardError = issues.some((it) => it.severity === 'error');
  return {
    passed: !hasHardError,
    verdict: hasHardError ? 'FAIL' : (issues.length ? 'PASS_WITH_WARNINGS' : 'PASS'),
    issues,
    summaryByPhase,
    metrics: {
      sampleCount: samples.length,
      medianFps,
      minFps,
      maxFps,
      p95FrameMs,
      maxInFlightSeen,
      consoleErrorCount: consoleErrors.length,
      pageErrorCount: pageErrors.length,
    },
  };
}
