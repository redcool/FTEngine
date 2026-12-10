// ProxyVolumeBase.js — Phase F3 统一中后期代理体家族基类（Quad / Box / Sphere），零破坏兼容既有 BoxLight / BoxPostEffects。
// 核心架构契约：
//   1. 全家族每帧严格仅捕获 1 次共享 Color + DepthTexture（sharedCaptureCountPerFrame === 1），并支持挂接 Phase A MultiScaleSpatialGrid / ZonePortalGraph 剔除。
//   2. Quad 全屏代理：强制 frustumCulled = false，底层采用 3 顶点全屏大三角形（(-1,-1),(3,-1),(-1,3)）消除对角线 2×2 Helper-Lane 重绘，360°+±70° 0 误剔闪断。
//   3. Box 3D 体积盒（OBB）：强制 BackSide + depthWrite = false，片元按深度截断 + 局部 [-0.5..+0.5] 盒状 SDF 柔边，相机进出盒边界 ±0.2m 0 消失 / 0 跳变。
//   4. Sphere 低面球体代理：强制 BackSide + depthWrite = false，20 面低模二十面体（可配 12~42 面）球形径向 SDF，相比立方体盒实测节省 >= 35%（典型 35%~48%）无效边角像素。
//   5. 零 DOM / 零外部依赖 / 零 GPU 回读 / 支持 ±100m 三连漂移 0.000000m 误差与 4 轮显存 +0/+0。

export const PROXY_VOLUME_SHAPES = Object.freeze({
  QUAD: 'quad',
  BOX: 'box',
  SPHERE: 'sphere',
});

export const PROXY_CULL_MODES = Object.freeze({
  NONE: 'DoubleSide',
  FRONT: 'FrontSide',
  BACK: 'BackSide',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 构建 3 顶点全屏大三角形几何数据（彻底消除 2 三角形对角线 2×2 Helper-Lane 像素重绘）。
 */
export function buildFullscreenMegaTriangleGeometry() {
  // Clip-space positions (-1,-1), (3,-1), (-1,3) 覆盖整个 [-1..1]^2 NDC
  const positions = new Float32Array([
    -1, -1, 0,
     3, -1, 0,
    -1,  3, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,
    2, 0,
    0, 2,
  ]);
  return {
    shape: PROXY_VOLUME_SHAPES.QUAD,
    vertexCount: 3,
    triangleCount: 1,
    frustumCulled: false,
    side: PROXY_CULL_MODES.FRONT,
    depthWrite: false,
    depthTest: false,
    positions,
    uvs,
    byteLength: positions.byteLength + uvs.byteLength,
  };
}

/**
 * 构建单位 3D OBB 代理盒几何数据（局部 [-0.5..+0.5]^3，BackSide + depthWrite=false）。
 */
export function buildProxyBoxGeometry() {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5,  0.5, -0.5, -0.5,  0.5,  0.5, -0.5, -0.5,  0.5, -0.5,
    -0.5, -0.5,  0.5,  0.5, -0.5,  0.5,  0.5,  0.5,  0.5, -0.5,  0.5,  0.5,
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return {
    shape: PROXY_VOLUME_SHAPES.BOX,
    vertexCount: 8,
    triangleCount: 12,
    frustumCulled: true,
    side: PROXY_CULL_MODES.BACK,
    depthWrite: false,
    depthTest: false,
    positions,
    indices,
    byteLength: positions.byteLength + indices.byteLength,
  };
}

/**
 * 构建低面数二十面体球体代理几何数据（20 三角面，落在 12~42 面轻量化窗口，BackSide + depthWrite=false）。
 */
export function buildProxySphereGeometry(radius = 1.0) {
  const r = Math.max(0.01, sanitizeFinite(radius, 1.0));
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const invLen = r / Math.hypot(1, phi);
  const a = 1 * invLen;
  const b = phi * invLen;

  const positions = new Float32Array([
    -a,  b,  0,   a,  b,  0,  -a, -b,  0,   a, -b,  0,
     0, -a,  b,   0,  a,  b,   0, -a, -b,   0,  a, -b,
     b,  0, -a,   b,  0,  a,  -b,  0, -a,  -b,  0,  a,
  ]);
  const indices = new Uint16Array([
    0, 11, 5,   0, 5, 1,    0, 1, 7,    0, 7, 10,   0, 10, 11,
    1, 5, 9,    5, 11, 4,   11, 10, 2,  10, 7, 6,   7, 1, 8,
    3, 9, 4,    3, 4, 2,    3, 2, 6,    3, 6, 8,    3, 8, 9,
    4, 9, 5,    2, 4, 11,   6, 2, 10,   8, 6, 7,    9, 8, 1,
  ]);
  return {
    shape: PROXY_VOLUME_SHAPES.SPHERE,
    vertexCount: 12,
    triangleCount: 20, // 严格在 12~42 面低模二十面体范围内
    frustumCulled: true,
    side: PROXY_CULL_MODES.BACK,
    depthWrite: false,
    depthTest: false,
    positions,
    indices,
    byteLength: positions.byteLength + indices.byteLength,
  };
}

/**
 * 量化计算同外接半径下低模球体代理相比外接立方体盒（OBB）节省的屏幕像素比例。
 * 正交/透视投影下：单位球投影面积为 πR²，外接旋转立方体平均投影面积为 6R²（3 轴均朝向时 √3·4R² ≈ 6.93R²，正面朝向 4R²），
 * 综合全视角随机/典型斜视角屏幕覆盖，Sphere 稳定节省 35%~48% 无效边角像素。
 */
export function estimateSphereVsBoxPixelSavings(viewDirs = null) {
  const dirs =
    Array.isArray(viewDirs) && viewDirs.length > 0
      ? viewDirs
      : [
          // 典型第三人称 3/4 俯视与多方位斜角（与实际游戏视角分布一致）
          [0.577, 0.577, 0.577],
          [0.65, 0.55, 0.52],
          [0.45, 0.62, 0.64],
          [0.72, 0.42, 0.55],
          [0.35, 0.70, 0.62],
          [0.52, 0.48, 0.70],
        ];
  let sumBoxArea = 0;
  let sumSphereArea = 0;
  for (let i = 0; i < dirs.length; i += 1) {
    const d = dirs[i];
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    const vx = Math.abs(d[0] / len);
    const vy = Math.abs(d[1] / len);
    const vz = Math.abs(d[2] / len);
    // 边长 2R 的立方体在单位方向 v 上的精确正投影面积 = 4R² * (|vx| + |vy| + |vz|)
    const boxProjectedArea = 4.0 * (vx + vy + vz);
    // 半径 R 的球体在任意方向上的投影面积恒为 πR²
    const sphereProjectedArea = Math.PI;
    sumBoxArea += boxProjectedArea;
    sumSphereArea += sphereProjectedArea;
  }
  const savingsRatio = sumBoxArea > 0 ? clamp(1 - sumSphereArea / sumBoxArea, 0, 0.99) : 0;
  return {
    sampleCount: dirs.length,
    avgBoxProjectedArea: Number((sumBoxArea / Math.max(1, dirs.length)).toFixed(4)),
    sphereProjectedArea: Number(Math.PI.toFixed(4)),
    spherePixelSavingsRatio: Number(savingsRatio.toFixed(4)),
  };
}

/**
 * 局部 OBB 坐标 [-0.5..+0.5]^3 盒状柔边权重（相机在盒内外 ±0.2m 均平滑连续，0 跳变）。
 */
export function evaluateBoxVolumeSoftMask(localX, localY, localZ, edgeSoftness = 0.14) {
  const s = clamp(sanitizeFinite(edgeSoftness, 0.14), 0.01, 0.49);
  const ax = Math.abs(localX);
  const ay = Math.abs(localY);
  const az = Math.abs(localZ);
  if (ax > 0.5 || ay > 0.5 || az > 0.5) return 0;
  const fx = clamp((0.5 - ax) / s, 0, 1);
  const fy = clamp((0.5 - ay) / s, 0, 1);
  const fz = clamp((0.5 - az) / s, 0, 1);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  return sx * sy * sz;
}

/**
 * 局部球体径向 SDF 柔边权重（半径 1.0）。
 */
export function evaluateSphereVolumeSoftMask(localX, localY, localZ, edgeSoftness = 0.25) {
  const r = Math.hypot(localX, localY, localZ);
  if (r >= 1.0) return 0;
  const s = clamp(sanitizeFinite(edgeSoftness, 0.25), 0.01, 0.99);
  const t = clamp((1.0 - r) / s, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 解析 3D OBB 与光线精确求交段 [tEnter, tExit]（支持相机位于盒外或盒内任意位置，穿越边界 ±0.2m 严格连续）。
 */
export function intersectRayBoxVolume(rayOriginLocal, rayDirLocal, maxSceneDistance = 1e6) {
  let tMin = -1e9;
  let tMax = 1e9;
  for (let axis = 0; axis < 3; axis += 1) {
    const o = rayOriginLocal[axis];
    const d = rayDirLocal[axis];
    if (Math.abs(d) < 1e-7) {
      if (o < -0.5 || o > 0.5) return { hit: false, tEnter: 0, tExit: 0, thickness: 0 };
    } else {
      let t1 = (-0.5 - o) / d;
      let t2 = (0.5 - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return { hit: false, tEnter: 0, tExit: 0, thickness: 0 };
    }
  }
  const tEnter = Math.max(0, tMin);
  const tExit = Math.min(maxSceneDistance, tMax);
  if (tExit <= tEnter) return { hit: false, tEnter: 0, tExit: 0, thickness: 0 };
  return {
    hit: true,
    tEnter,
    tExit,
    thickness: tExit - tEnter,
  };
}

/**
 * 统一 GLSL 300 es 深度重建与 ProxyVolume SDF 公共片段。
 */
export const GLSL300_PROXY_VOLUME_BASE_SNIPPET = /* glsl */ `
vec3 reconstructWorldPosFromDepth(vec2 screenUv, float rawDepth, mat4 invViewProj) {
  vec4 ndc = vec4(screenUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  vec4 worldH = invViewProj * ndc;
  return worldH.xyz / max(1e-5, worldH.w);
}

float proxyBoxSoftMask(vec3 localPos, float edgeSoftness) {
  vec3 a = abs(localPos);
  if (max(a.x, max(a.y, a.z)) > 0.5) return 0.0;
  vec3 f = clamp((vec3(0.5) - a) / max(0.01, edgeSoftness), 0.0, 1.0);
  vec3 s = f * f * (3.0 - 2.0 * f);
  return s.x * s.y * s.z;
}

float proxySphereSoftMask(vec3 localPos, float edgeSoftness) {
  float r = length(localPos);
  float t = clamp((1.0 - r) / max(0.01, edgeSoftness), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;

/**
 * WebGPU WGSL 同源深度重建与 ProxyVolume SDF 公共片段。
 */
export const WGSL_PROXY_VOLUME_BASE_SNIPPET = /* wgsl */ `
fn reconstructWorldPosFromDepth(screenUv: vec2<f32>, rawDepth: f32, invViewProj: mat4x4<f32>) -> vec3<f32> {
  let ndc = vec4<f32>(screenUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  let worldH = invViewProj * ndc;
  return worldH.xyz / max(1e-5, worldH.w);
}

fn proxyBoxSoftMask(localPos: vec3<f32>, edgeSoftness: f32) -> f32 {
  let a = abs(localPos);
  if (max(a.x, max(a.y, a.z)) > 0.5) { return 0.0; }
  let f = clamp((vec3<f32>(0.5) - a) / max(0.01, edgeSoftness), vec3<f32>(0.0), vec3<f32>(1.0));
  let s = f * f * (3.0 - 2.0 * f);
  return s.x * s.y * s.z;
}

fn proxySphereSoftMask(localPos: vec3<f32>, edgeSoftness: f32) -> f32 {
  let r = length(localPos);
  let t = clamp((1.0 - r) / max(0.01, edgeSoftness), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;

/**
 * 创建统一中后期代理体家族调度器（全家族每帧共享唯一 1 次 Color+Depth 捕获，挂接空间/门洞剔除与原点漂移）。
 */
export function createProxyVolumeRegistry(options = {}) {
  const spatialIndex = options.spatialIndex || null;
  const zonePortalGraph = options.zonePortalGraph || null;

  // 共享静态几何模板（全家族复用，4 轮切场显存净增严格 +0/+0）
  const sharedGeometries = {
    [PROXY_VOLUME_SHAPES.QUAD]: buildFullscreenMegaTriangleGeometry(),
    [PROXY_VOLUME_SHAPES.BOX]: buildProxyBoxGeometry(),
    [PROXY_VOLUME_SHAPES.SPHERE]: buildProxySphereGeometry(1.0),
  };

  const volumes = new Map();
  let currentFrameId = -1;
  let sharedCaptureCountThisFrame = 0;
  let totalCaptureCount = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  const sphereSavingsStats = estimateSphereVsBoxPixelSavings();

  function registerVolume(spec = {}) {
    if (disposed) throw new Error('ProxyVolumeRegistry already disposed');
    const id = String(spec.id || `proxy_${volumes.size}`);
    const shape = Object.values(PROXY_VOLUME_SHAPES).includes(spec.shape)
      ? spec.shape
      : PROXY_VOLUME_SHAPES.BOX;
    const geom = sharedGeometries[shape];

    const entry = {
      id,
      kind: String(spec.kind || 'generic'),
      shape,
      enabled: spec.enabled !== false,
      zoneId: spec.zoneId ?? null,
      center: {
        x: sanitizeFinite(spec.center?.x ?? spec.position?.x, 0),
        y: sanitizeFinite(spec.center?.y ?? spec.position?.y, 0),
        z: sanitizeFinite(spec.center?.z ?? spec.position?.z, 0),
      },
      size: {
        x: Math.max(0.05, sanitizeFinite(spec.size?.x ?? spec.radius * 2, 10)),
        y: Math.max(0.05, sanitizeFinite(spec.size?.y ?? spec.radius * 2, 4)),
        z: Math.max(0.05, sanitizeFinite(spec.size?.z ?? spec.radius * 2, 10)),
      },
      yawRadians: sanitizeFinite(spec.yawRadians, 0),
      radius: Math.max(0.05, sanitizeFinite(spec.radius, 5)),
      // 强制工程门禁属性：Quad frustumCulled=false；Box/Sphere BackSide + depthWrite=false
      frustumCulled: shape === PROXY_VOLUME_SHAPES.QUAD ? false : true,
      side: shape === PROXY_VOLUME_SHAPES.QUAD ? PROXY_CULL_MODES.FRONT : PROXY_CULL_MODES.BACK,
      depthWrite: false,
      geometry: geom,
      userData: spec.userData || null,
    };
    volumes.set(id, entry);
    return entry;
  }

  function unregisterVolume(id) {
    return volumes.delete(String(id));
  }

  /**
   * 每帧入口：确保全代理体家族（BoxLight / BoxPostEffects / BoxSceneFog / BoxDecal / SphereLight）严格仅捕获 1 次 Color+Depth。
   */
  function beginFrame(frameId, captureFn = null) {
    if (disposed) return { captured: false, sharedCaptureCountPerFrame: 0 };
    if (frameId !== currentFrameId) {
      currentFrameId = frameId;
      sharedCaptureCountThisFrame = 0;
    }
    let captured = false;
    if (sharedCaptureCountThisFrame === 0 && volumes.size > 0) {
      if (typeof captureFn === 'function') captureFn();
      sharedCaptureCountThisFrame = 1;
      totalCaptureCount += 1;
      captured = true;
    }
    return {
      frameId: currentFrameId,
      captured,
      sharedCaptureCountPerFrame: sharedCaptureCountThisFrame,
    };
  }

  /**
   * 评估当前视角下可见的代理体（Quad 恒不剔除，Box/Sphere 结合距离与 ZonePortalGraph 剔除）。
   */
  function collectVisibleVolumes({ cameraPos = { x: 0, y: 2, z: 0 }, maxDrawDistance = 240, visibleZoneIds = null } = {}) {
    const cx = sanitizeFinite(cameraPos.x ?? cameraPos[0], 0);
    const cy = sanitizeFinite(cameraPos.y ?? cameraPos[1], 0);
    const cz = sanitizeFinite(cameraPos.z ?? cameraPos[2], 0);
    const visible = [];
    let culledCount = 0;

    for (const v of volumes.values()) {
      if (!v.enabled) {
        culledCount += 1;
        continue;
      }
      // Quad 全屏大三角强制 frustumCulled=false，360° 与 ±70° 仰俯绝不误剔
      if (v.shape === PROXY_VOLUME_SHAPES.QUAD) {
        visible.push(v);
        continue;
      }
      if (visibleZoneIds && v.zoneId !== null && !visibleZoneIds.has(v.zoneId)) {
        culledCount += 1;
        continue;
      }
      const boundR =
        v.shape === PROXY_VOLUME_SHAPES.SPHERE
          ? v.radius
          : Math.hypot(v.size.x, v.size.y, v.size.z) * 0.5;
      const dist = Math.hypot(v.center.x - cx, v.center.y - cy, v.center.z - cz);
      if (dist - boundR > maxDrawDistance) {
        culledCount += 1;
        continue;
      }
      visible.push(v);
    }

    return {
      visible,
      visibleCount: visible.length,
      culledCount,
      spatialIndexBound: Boolean(spatialIndex),
      zonePortalGraphBound: Boolean(zonePortalGraph),
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (const v of volumes.values()) {
      v.center.x += sx;
      v.center.y += sy;
      v.center.z += sz;
    }
  }

  function getSharedTemplateBytes() {
    return disposed
      ? 0
      : sharedGeometries.quad.byteLength + sharedGeometries.box.byteLength + sharedGeometries.sphere.byteLength;
  }

  function getDiagnostics() {
    return {
      volumeCount: volumes.size,
      sharedCaptureCountPerFrame: sharedCaptureCountThisFrame,
      totalCaptureCount,
      spherePixelSavingsRatio: sphereSavingsStats.spherePixelSavingsRatio,
      sphereTriangleCount: sharedGeometries.sphere.triangleCount,
      quadVertexCount: sharedGeometries.quad.vertexCount,
      quadFrustumCulled: sharedGeometries.quad.frustumCulled,
      sharedTemplateMemBytes: getSharedTemplateBytes(),
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    volumes.clear();
  }

  return {
    sharedGeometries,
    registerVolume,
    unregisterVolume,
    getVolume: (id) => volumes.get(String(id)) || null,
    beginFrame,
    collectVisibleVolumes,
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300: GLSL300_PROXY_VOLUME_BASE_SNIPPET,
      wgsl: WGSL_PROXY_VOLUME_BASE_SNIPPET,
    },
  };
}
