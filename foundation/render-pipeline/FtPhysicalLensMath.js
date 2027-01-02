// FtPhysicalLensMath.js — L0 物理透镜光学纯数学核（焦距/画幅→FOV、高斯薄透镜 CoC、原生 Panini/鱼眼/柱面曲面投影、Halton 光圈抖动，<=240L）。
// 严守 L0 零跨上级目录导入、零 DOM、零 Web3D 框架，供 FTPhysicalLensCamera 与 FT-VM 微三角曲面投影及双端光学后效共源复用。

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const FT_SENSOR_FORMATS = Object.freeze({
  full_frame: Object.freeze({ id: 'full_frame', label: '35mm Full Frame (36x24mm)', widthMm: 36.0, heightMm: 24.0 }),
  super35: Object.freeze({ id: 'super35', label: 'Super 35 Cinema (24.89x18.66mm)', widthMm: 24.89, heightMm: 18.66 }),
  imax: Object.freeze({ id: 'imax', label: 'IMAX 70mm (70.41x52.63mm)', widthMm: 70.41, heightMm: 52.63 }),
  aps_c: Object.freeze({ id: 'aps_c', label: 'APS-C (23.5x15.6mm)', widthMm: 23.5, heightMm: 15.6 }),
});

export const FT_LENS_PROJECTION_MODELS = Object.freeze({
  PINHOLE: 'pinhole',
  PANINI: 'panini',
  FISHEYE: 'fisheye',
  CYLINDRICAL: 'cylindrical',
});

export function clampLensScalar(value, minVal, maxVal, fallback = minVal) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return num < minVal ? minVal : (num > maxVal ? maxVal : num);
}

/** 解析标准传感器画幅（支持自定义 { widthMm, heightMm } 对象）。 */
export function resolveSensorDimensions(sensorFormat = 'full_frame') {
  if (sensorFormat && typeof sensorFormat === 'object') {
    return {
      id: String(sensorFormat.id || 'custom'),
      label: String(sensorFormat.label || 'Custom Sensor'),
      widthMm: clampLensScalar(sensorFormat.widthMm, 8, 120, 36.0),
      heightMm: clampLensScalar(sensorFormat.heightMm, 6, 90, 24.0),
    };
  }
  return FT_SENSOR_FORMATS[String(sensorFormat || 'full_frame')] || FT_SENSOR_FORMATS.full_frame;
}

/** 物理传感器画幅 + 焦距(14~200mm) + 纵横比 + 变形宽银幕倍率 -> 精确垂直/水平视场角（度）。 */
export function computePhysicalFovDegrees({ focalLengthMm = 35, sensorFormat = 'full_frame', aspect = 16 / 9, anamorphicSqueeze = 1.0 } = {}) {
  const sensor = resolveSensorDimensions(sensorFormat);
  const safeFocal = clampLensScalar(focalLengthMm, 14, 200, 35);
  const safeAspect = clampLensScalar(aspect, 0.3, 4.0, 16 / 9);
  const safeSqueeze = clampLensScalar(anamorphicSqueeze, 1.0, 2.5, 1.0);
  const vFovRad = 2 * Math.atan(sensor.heightMm / (2 * safeFocal));
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * safeAspect * safeSqueeze);
  return {
    focalLengthMm: safeFocal,
    sensorId: sensor.id,
    sensorWidthMm: sensor.widthMm,
    sensorHeightMm: sensor.heightMm,
    aspect: safeAspect,
    vFovDeg: Number((vFovRad * RAD_TO_DEG).toFixed(4)),
    hFovDeg: Number((Math.min(Math.PI * 0.96, hFovRad) * RAD_TO_DEG).toFixed(4)),
  };
}

/** 薄透镜高斯成像公式计算真实物理弥散圆直径（CoC，负值=前景失焦、正值=背景失焦、焦平面严格为 0）。 */
export function computeThinLensCoCDiameter({
  depthMeters = 10, focusDistanceMeters = 5, focalLengthMm = 50, apertureFStop = 2.0, sensorFormat = 'full_frame', maxCoCNormalized = 0.08,
} = {}) {
  const sensor = resolveSensorDimensions(sensorFormat);
  const focalM = clampLensScalar(focalLengthMm, 14, 200, 50) * 0.001;
  const fStop = clampLensScalar(apertureFStop, 1.2, 22.0, 2.0);
  const focusM = Math.max(focalM + 0.05, clampLensScalar(focusDistanceMeters, 0.15, 2000, 5.0));
  const depthM = Math.max(0.05, clampLensScalar(depthMeters, 0.05, 50000, focusM));
  const maxNorm = clampLensScalar(maxCoCNormalized, 0.005, 0.25, 0.08);
  const signedMm = (((focalM * focalM) / (fStop * (focusM - focalM))) * ((depthM - focusM) / depthM)) * 1000.0;
  const cocNormalized = clampLensScalar(signedMm / sensor.heightMm, -maxNorm, maxNorm, 0);
  const hyperfocalMeters = (focalM * focalM) / (fStop * ((sensor.heightMm / 1500.0) * 0.001)) + focalM;
  return {
    signedCocMm: Number(signedMm.toFixed(6)),
    cocMm: Number(Math.abs(signedMm).toFixed(6)),
    cocNormalized: Number(cocNormalized.toFixed(6)),
    absCocNormalized: Number(Math.abs(cocNormalized).toFixed(6)),
    isForeground: signedMm < -1e-6,
    hyperfocalMeters: Number(hyperfocalMeters.toFixed(4)),
  };
}

/**
 * 原生非线性物理曲面投影（专配 FT-VM 微三角：右手相机空间朝 -Z 观察）。
 * 支持 pinhole、panini（115°~150° 超广角抗边缘拉伸且垂直直线 100% 笔直）、fisheye（等距球面）与 cylindrical（柱面宽银幕）。
 */
export function projectPointWithLensModel(viewPos, params = {}) {
  const vx = Number(viewPos?.[0] ?? viewPos?.x) || 0;
  const vy = Number(viewPos?.[1] ?? viewPos?.y) || 0;
  const depth = -(Number(viewPos?.[2] ?? viewPos?.z) || 0);
  const near = Math.max(0.02, clampLensScalar(params.near, 0.02, 10, 0.1));
  const aspect = clampLensScalar(params.aspect, 0.3, 4.0, 16 / 9);
  const model = String(params.projectionModel || FT_LENS_PROJECTION_MODELS.PINHOLE);
  const fov = params.hFovDeg != null && params.vFovDeg != null
    ? { hFovDeg: clampLensScalar(params.hFovDeg, 10, 175, 90), vFovDeg: clampLensScalar(params.vFovDeg, 8, 160, 56) }
    : computePhysicalFovDegrees({ focalLengthMm: params.focalLengthMm ?? 24, sensorFormat: params.sensorFormat ?? 'full_frame', aspect });
  const halfH = Math.min(Math.PI * 0.485, (fov.hFovDeg * 0.5) * DEG_TO_RAD);
  const halfV = Math.min(Math.PI * 0.485, (fov.vFovDeg * 0.5) * DEG_TO_RAD);

  if (depth <= near * 0.25 && model !== FT_LENS_PROJECTION_MODELS.FISHEYE) {
    return { ndcX: 0, ndcY: 0, depth, visible: false, stretchFactor: 1, model };
  }

  let ndcX = 0, ndcY = 0, stretchFactor = 1.0;
  if (model === FT_LENS_PROJECTION_MODELS.PANINI) {
    const d = clampLensScalar(params.paniniCompression, 0.0, 1.0, 0.78);
    const phi = Math.atan2(vx, Math.max(1e-5, depth));
    const rho = Math.max(1e-5, Math.hypot(vx, depth));
    const cosPhi = Math.cos(phi);
    const s = (d + 1.0) / Math.max(1e-4, d + cosPhi);
    const uMax = ((d + 1.0) * Math.sin(halfH)) / Math.max(1e-4, d + Math.cos(halfH));
    ndcX = (s * Math.sin(phi)) / Math.max(1e-5, uMax);
    ndcY = (s * (vy / rho)) / Math.max(1e-5, uMax / aspect);
    stretchFactor = ((d + 1.0) * (d * cosPhi + 1.0)) / Math.pow(Math.max(1e-4, d + cosPhi), 2);
  } else if (model === FT_LENS_PROJECTION_MODELS.FISHEYE) {
    const r3 = Math.max(1e-5, Math.hypot(vx, vy, depth));
    const theta = Math.acos(clampLensScalar(depth / r3, -1, 1, 1));
    const rxy = Math.hypot(vx, vy);
    const rNorm = theta / Math.max(0.05, halfH);
    ndcX = (rxy > 1e-6 ? vx / rxy : 0) * rNorm;
    ndcY = (rxy > 1e-6 ? vy / rxy : 0) * rNorm * aspect;
  } else if (model === FT_LENS_PROJECTION_MODELS.CYLINDRICAL) {
    const phi = Math.atan2(vx, Math.max(1e-5, depth));
    ndcX = phi / Math.max(0.05, halfH);
    ndcY = (vy / Math.max(1e-5, Math.hypot(vx, depth))) / Math.max(0.05, Math.tan(halfV));
  } else {
    const safeZ = Math.max(1e-5, depth);
    ndcX = (vx / safeZ) / Math.max(1e-5, Math.tan(halfH));
    ndcY = (vy / safeZ) / Math.max(1e-5, Math.tan(halfV));
    const cosPhi = safeZ / Math.max(1e-5, Math.hypot(vx, safeZ));
    stretchFactor = 1.0 / Math.max(1e-4, cosPhi * cosPhi);
  }

  return {
    ndcX, ndcY, depth,
    visible: depth > near && Math.abs(ndcX) <= 1.25 && Math.abs(ndcY) <= 1.25,
    stretchFactor: Number(stretchFactor.toFixed(6)),
    model,
  };
}

/** 低差异 Halton 序列（base >= 2），供 4~16 帧光圈圆盘时间累积无噪采样。 */
export function haltonSequence(index, base) {
  let f = 1.0, r = 0.0;
  let i = Math.max(1, Math.trunc(Number(index) || 1));
  const b = Math.max(2, Math.trunc(Number(base) || 2));
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}

/** Shirley-Chiu 同心圆盘映射，按 5~9 边形叶片与变形宽银幕比率调制入瞳采样点。 */
export function mapUnitSquareToApertureDisk(u1, u2, bladeCount = 7, anamorphicRatio = 1.0) {
  const sx = 2.0 * clampLensScalar(u1, 0, 1, 0.5) - 1.0;
  const sy = 2.0 * clampLensScalar(u2, 0, 1, 0.5) - 1.0;
  if (Math.abs(sx) < 1e-6 && Math.abs(sy) < 1e-6) return [0, 0];
  const r = Math.abs(sx) > Math.abs(sy) ? sx : sy;
  const theta = Math.abs(sx) > Math.abs(sy) ? (Math.PI * 0.25) * (sy / sx) : (Math.PI * 0.5) - (Math.PI * 0.25) * (sx / sy);
  const sector = (2 * Math.PI) / Math.round(clampLensScalar(bladeCount, 5, 9, 7));
  const localAng = ((theta % sector) + sector) % sector - sector * 0.5;
  const polyGain = Math.cos(sector * 0.5) / Math.max(0.25, Math.cos(localAng));
  const squeeze = clampLensScalar(anamorphicRatio, 1.0, 2.5, 1.0);
  return [(r * polyGain * Math.cos(theta)) / squeeze, r * polyGain * Math.sin(theta)];
}

function normalize3(v, fb) {
  const x = Number(v?.[0] ?? v?.x ?? fb[0]) || 0;
  const y = Number(v?.[1] ?? v?.y ?? fb[1]) || 0;
  const z = Number(v?.[2] ?? v?.z ?? fb[2]) || 0;
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * 随机薄透镜光圈圆盘抖动位姿（Stochastic Thin-Lens + TAA）：
 * 相机原点在物理入瞳圆盘上按 Halton 序列微偏，同时锁定焦平面交点 P_focus 严格零位移（离轴 frustumShear），供 4~16 帧零光追景深累积。
 */
export function computeApertureJitteredPose(basePose = {}, lensParams = {}, frameIndex = 0) {
  const pos = [Number(basePose.position?.[0] ?? basePose.position?.x) || 0, Number(basePose.position?.[1] ?? basePose.position?.y) || 0, Number(basePose.position?.[2] ?? basePose.position?.z) || 0];
  const fwd = normalize3(basePose.forward || [0, 0, -1], [0, 0, -1]);
  const upRef = normalize3(basePose.up || [0, 1, 0], [0, 1, 0]);
  const rightRaw = cross3(fwd, upRef);
  const right = Math.hypot(rightRaw[0], rightRaw[1], rightRaw[2]) > 1e-4 ? normalize3(rightRaw, [1, 0, 0]) : [1, 0, 0];
  const up = normalize3(cross3(right, fwd), [0, 1, 0]);

  const samples = Math.round(clampLensScalar(lensParams.temporalSamples, 1, 16, 8));
  const slot = ((Math.trunc(Number(frameIndex) || 0) % samples) + samples) % samples;
  const focalM = clampLensScalar(lensParams.focalLengthMm, 14, 200, 50) * 0.001;
  const fStop = clampLensScalar(lensParams.apertureFStop, 1.2, 22.0, 2.0);
  const focusM = Math.max(focalM + 0.05, clampLensScalar(lensParams.focusDistanceMeters, 0.15, 2000, 5.0));
  const jitterOn = lensParams.temporalEnabled !== false && samples > 1;
  const apertureRadiusMeters = jitterOn ? (focalM / (2.0 * fStop)) : 0;

  const [dx, dy] = jitterOn
    ? mapUnitSquareToApertureDisk(haltonSequence(slot + 1, 2), haltonSequence(slot + 1, 3), lensParams.bladeCount ?? 7, lensParams.anamorphicRatio ?? 1.0)
    : [0, 0];
  const ox = dx * apertureRadiusMeters;
  const oy = dy * apertureRadiusMeters;

  const jitteredPos = [pos[0] + right[0] * ox + up[0] * oy, pos[1] + right[1] * ox + up[1] * oy, pos[2] + right[2] * ox + up[2] * oy];
  const focalPointWorld = [pos[0] + fwd[0] * focusM, pos[1] + fwd[1] * focusM, pos[2] + fwd[2] * focusM];
  const aimForward = normalize3([focalPointWorld[0] - jitteredPos[0], focalPointWorld[1] - jitteredPos[1], focalPointWorld[2] - jitteredPos[2]], fwd);

  return {
    frameIndex: Math.trunc(Number(frameIndex) || 0),
    sampleSlot: slot, sampleCount: samples, diskSample: [dx, dy],
    apertureRadiusMeters, position: jitteredPos, forward: fwd, aimForward, right, up,
    focalPointWorld, frustumShear: [ox / focusM, oy / focusM],
  };
}
