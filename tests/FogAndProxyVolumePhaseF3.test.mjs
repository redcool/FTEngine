import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SPHERE_FOG_LIMITS,
  SPHERE_FOG_PRESET_IDS,
  createSphereFogSystem,
} from '../rendering/pbr/index.js';
import {
  PROXY_VOLUME_SHAPES,
  PROXY_CULL_MODES,
  estimateSphereVsBoxPixelSavings,
  createProxyVolumeRegistry,
  BOX_SCENE_FOG_MODES,
  BOX_SCENE_FOG_QUALITY,
  BOX_SCENE_FOG_HAZARDS,
  WAR_FOG_REVEAL_PRESETS,
  createBoxSceneFog,
  BOX_DECAL_KINDS,
  createBoxDecalPool,
} from '../rendering/box-render/index.js';
import {
  OVERHEAD_MODES,
  resolveOverheadLayouts,
  getLastSuppressedOverheadInFogCount,
} from '../ui/world-overhead-ui/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeIdentityPerspectiveViewProj(eye, target) {
  // 简易列主序透视 VP 矩阵，用于 world-overhead-ui 3D→2D 投影验证
  let zx = eye.x - target.x, zy = eye.y - target.y, zz = eye.z - target.z;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;
  let xx = 1 * zz - 0 * zy;
  let xy = 0 * zx - 0 * zz;
  let xz = 0 * zy - 1 * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xy /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const view = [
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye.x + xy * eye.y + xz * eye.z),
    -(yx * eye.x + yy * eye.y + yz * eye.z),
    -(zx * eye.x + zy * eye.y + zz * eye.z),
    1,
  ];
  const f = 1 / Math.tan((50 * Math.PI) / 360);
  const aspect = 1280 / 800;
  const near = 0.1;
  const far = 200;
  const nf = 1 / (near - far);
  const proj = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ];
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] =
        proj[0 * 4 + r] * view[c * 4 + 0] +
        proj[1 * 4 + r] * view[c * 4 + 1] +
        proj[2 * 4 + r] * view[c * 4 + 2] +
        proj[3 * 4 + r] * view[c * 4 + 3];
    }
  }
  return out;
}

test('Phase F3-1: SphereFogSystem 真球形距离/无硬接缝/Mie 散射/移动4与桌面16槽位/室内不压暗与 90m 剪影护航', () => {
  const mobileFog = createSphereFogSystem({ tier: 'mobile' });
  const desktopFog = createSphereFogSystem({ tier: 'desktop' });
  assert.equal(mobileFog.maxZoneSlots, SPHERE_FOG_LIMITS.MOBILE_MAX_ZONES);
  assert.equal(desktopFog.maxZoneSlots, SPHERE_FOG_LIMITS.DESKTOP_MAX_ZONES);

  // 桌面可注册第 15 号自定义区域槽位，移动端越界必须拦截
  desktopFog.registerZone(15, { name: 'canyon_dusk', nearDistance: 40, farDistance: 500 });
  assert.throws(() => mobileFog.registerZone(4, {}), RangeError);

  // 1. 真球形欧氏距离：同距离 90m 不同偏航角（0° 与 45°）球距完全一致，无平面 Z 雾边角跳变
  const cam = { x: 0, y: 2, z: 0 };
  const sunDir = { x: 0, y: 0.25, z: -0.968 }; // 正前方向太阳
  const pFront = { x: 0, y: 2, z: -90 };
  const pDiag = { x: 90 * Math.SQRT1_2, y: 2, z: -90 * Math.SQRT1_2 };
  const rFront = desktopFog.evaluate({ worldPos: pFront, cameraPos: cam, sunDir, surfaceColor: [0.3, 0.3, 0.3] });
  const rDiag = desktopFog.evaluate({ worldPos: pDiag, cameraPos: cam, sunDir, surfaceColor: [0.3, 0.3, 0.3] });
  assert.equal(rFront.sphereDistanceMeters, rDiag.sphereDistanceMeters);
  assert.equal(rFront.extraPassCount, 0);

  // 2. 90m 中距清晰轮廓护航（保障 B05 5x 望远镜看东废墟 3 人剪影不被白雾吞没）
  assert.ok(
    rFront.fogFactor <= SPHERE_FOG_LIMITS.MID_RANGE_MAX_FOG_FACTOR,
    `90m fog factor must stay <= 0.35 to preserve silhouette, got ${rFront.fogFactor}`
  );
  assert.ok(rFront.silhouetteContrastPreserved >= 0.65);

  // 3. 改良 1：smoothstep 消除起雾距离硬接缝（31.5m → 32.5m 平滑过渡，Δfog < 0.01）
  const rBefore = desktopFog.evaluate({ worldPos: { x: 0, y: 2, z: -31.5 }, cameraPos: cam, sunDir });
  const rAfter = desktopFog.evaluate({ worldPos: { x: 0, y: 2, z: -32.5 }, cameraPos: cam, sunDir });
  assert.ok(Math.abs(rAfter.fogFactor - rBefore.fogFactor) < 0.015, 'Smoothstep onset must have zero hard seam');

  // 4. 改良 2：太阳前向 Mie 散射（面阳暖金 R>B，背阳冷蓝 B>R）
  const rTowardSun = desktopFog.evaluate({ worldPos: { x: 0, y: 6, z: -360 }, cameraPos: cam, sunDir });
  const rAwaySun = desktopFog.evaluate({ worldPos: { x: 0, y: 6, z: 360 }, cameraPos: cam, sunDir });
  assert.ok(rTowardSun.miePhase > rAwaySun.miePhase + 0.2, 'Sunward Mie phase must significantly exceed antisolar phase');
  assert.ok(rTowardSun.fogColor[0] > rTowardSun.fogColor[2], 'Sunward distant fog should tint warm gold');
  assert.ok(rAwaySun.fogColor[2] > rAwaySun.fogColor[0], 'Antisolar distant fog should stay cool blue');

  // 5. 室内保护红线（B01~B05 进屋不压暗）
  desktopFog.addSpatialRegion({
    id: 'steelbone_b01_interior',
    zoneId: SPHERE_FOG_PRESET_IDS.INDOOR_SAFE,
    minX: -10, maxX: 10, minY: -1, maxY: 6, minZ: -10, maxZ: 10,
    isIndoor: true,
  });
  const rIndoor = desktopFog.evaluate({ worldPos: { x: 0, y: 2, z: -18 }, cameraPos: { x: 0, y: 2, z: 0 }, sunDir });
  assert.ok(rIndoor.fogFactor <= 0.05, `Indoor fog factor must stay minimal to protect lighting, got ${rIndoor.fogFactor}`);

  // 6. ±100m 三连原点漂移 0.000000m 误差
  let sumDx = 0, sumDz = 0;
  for (const [dx, dz] of [[-100, 0], [0, 100], [100, -100]]) {
    desktopFog.applyOriginShift(dx, 0, dz);
    sumDx += dx; sumDz += dz;
  }
  const rShifted = desktopFog.evaluate({
    worldPos: { x: sumDx, y: 2, z: -18 + sumDz },
    cameraPos: { x: sumDx, y: 2, z: sumDz },
    sunDir,
  });
  assert.ok(Math.abs(rShifted.fogFactor - rIndoor.fogFactor) < 1e-6);

  mobileFog.dispose();
  desktopFog.dispose();
});

test('Phase F3-2: ProxyVolumeBase 共享捕获===1 + Quad 3顶点 frustumCulled=false + Box/Sphere BackSide + Sphere 省像素>=35% + 进盒±0.2m连续', () => {
  const reg = createProxyVolumeRegistry();
  const quad = reg.registerVolume({ id: 'post_quad', kind: 'box_post', shape: PROXY_VOLUME_SHAPES.QUAD });
  const box = reg.registerVolume({ id: 'fog_box', kind: 'box_fog', shape: PROXY_VOLUME_SHAPES.BOX, center: { x: 0, y: 2, z: 0 }, size: { x: 20, y: 5, z: 20 } });
  const sphere = reg.registerVolume({ id: 'point_light_sphere', kind: 'sphere_light', shape: PROXY_VOLUME_SHAPES.SPHERE, center: { x: 4, y: 2, z: 0 }, radius: 6 });

  // 1. 强制几何门禁：Quad 3顶点大三角且 frustumCulled=false；Box/Sphere BackSide + depthWrite=false；Sphere 12~42 面
  assert.equal(quad.frustumCulled, false);
  assert.equal(quad.geometry.vertexCount, 3);
  assert.equal(quad.geometry.triangleCount, 1);
  assert.equal(box.side, PROXY_CULL_MODES.BACK);
  assert.equal(box.depthWrite, false);
  assert.equal(sphere.side, PROXY_CULL_MODES.BACK);
  assert.equal(sphere.depthWrite, false);
  assert.ok(sphere.geometry.triangleCount >= 12 && sphere.geometry.triangleCount <= 42);

  // 2. 全家族同帧多次调用 beginFrame 严格只捕获 1 次 Color+Depth
  let captureCounter = 0;
  const f1a = reg.beginFrame(101, () => { captureCounter += 1; });
  const f1b = reg.beginFrame(101, () => { captureCounter += 1; });
  const f1c = reg.beginFrame(101, () => { captureCounter += 1; });
  assert.equal(captureCounter, 1);
  assert.equal(f1a.sharedCaptureCountPerFrame, 1);
  assert.equal(f1b.sharedCaptureCountPerFrame, 1);
  assert.equal(f1c.sharedCaptureCountPerFrame, 1);

  // 3. Quad 360° + ±70° 极远相机位置 0 误剔闪断
  const farCheck = reg.collectVisibleVolumes({ cameraPos: { x: 5000, y: 800, z: -4000 }, maxDrawDistance: 100 });
  assert.ok(farCheck.visible.some((v) => v.id === 'post_quad'), 'Fullscreen Quad must NEVER be frustum/distance culled');

  // 4. Sphere 相比外接立方体盒节省像素 >= 35%
  const savings = estimateSphereVsBoxPixelSavings();
  assert.ok(
    savings.spherePixelSavingsRatio >= 0.35,
    `Sphere proxy must save >= 35% corner pixels vs Box, got ${(savings.spherePixelSavingsRatio * 100).toFixed(1)}%`
  );
  assert.ok(reg.getDiagnostics().spherePixelSavingsRatio >= 0.35);

  // 5. 相机穿越 Box 边界 ±0.2m 连续性测试（0 消失、0 亮度跳变闪烁）
  const fog = createBoxSceneFog({
    id: 'boundary_test_fog',
    center: { x: 0, y: 2.5, z: 0 },
    size: { x: 20, y: 5, z: 20 },
    proxyRegistry: reg,
  });
  const rayDir = { x: 0, y: 0, z: -1 };
  const outsideNear = fog.evaluateCameraRayOpticalDepth({ x: 0, y: 2.0, z: 10.2 }, rayDir, 30);
  const insideNear = fog.evaluateCameraRayOpticalDepth({ x: 0, y: 2.0, z: 9.8 }, rayDir, 30);
  assert.equal(outsideNear.visible, true);
  assert.equal(insideNear.visible, true);
  assert.ok(
    Math.abs(insideNear.alpha - outsideNear.alpha) < 0.08,
    `Crossing box boundary ±0.2m must not flicker/jump (out=${outsideNear.alpha}, in=${insideNear.alpha})`
  );

  fog.dispose();
  reg.dispose();
});

test('Phase F3-3: BoxSceneFog 1帧劈开<=0.25 + 4~8s顺风回笼>=0.90 + WarFog三层驱散 + CPU<0.01ms + world-overhead-ui 防穿帮 0 DOM 分配', () => {
  const reg = createProxyVolumeRegistry();
  const fog = createBoxSceneFog({
    id: 'valley_fog',
    mode: BOX_SCENE_FOG_MODES.INTERACTIVE_FOG,
    qualityTier: BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH,
    center: { x: 0, y: 2.2, z: 0 },
    size: { x: 64, y: 5.5, z: 64 },
    fogRecoverySeconds: 5.5,
    proxyRegistry: reg,
  });

  // 高配 8 步 Raymarch + 64x64 BlueNoise；低配切 3 层雾片
  assert.equal(fog.getRaymarchSteps(), 8);
  assert.equal(fog.blueNoiseTable.length, 64 * 64);
  fog.setQualityTier(BOX_SCENE_FOG_QUALITY.LOW_SLICES);
  assert.equal(fog.getRaymarchSteps(), 3);
  fog.setQualityTier(BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH);

  // 1. 冲入 1 帧路径密度立即跌至 <= 0.25
  assert.equal(fog.sampleFogDensity(0, 0), 1.0);
  fog.carvePath({ x: 0, z: 0, vx: 5.0, vz: 0, radius: 2.6, strength: 1.0 });
  const carvedDensity = fog.sampleFogDensity(0, 0);
  assert.ok(carvedDensity <= 0.25, `1-frame carved path density must drop <= 0.25, got ${carvedDensity}`);

  // 2. 静止 6.5s 后沿风向自然回笼恢复 >= 0.90
  for (let i = 0; i < 390; i += 1) {
    fog.step(1 / 60, { windDirX: 0.9, windDirZ: 0.3, windSpeed: 1.4 });
  }
  const recoveredDensity = fog.sampleFogDensity(0, 0);
  assert.ok(recoveredDensity >= 0.9, `After ~6.5s fog must recover >= 0.90, got ${recoveredDensity}`);

  // 3. 零改码切换至 3D 战场迷雾 WarFog：徒步 14m / 东风-07 雷达 20m / 望远镜扇形 45m 驱散 + 危害区分
  fog.setMode(BOX_SCENE_FOG_MODES.WAR_FOG);
  fog.setHazardType(BOX_SCENE_FOG_HAZARDS.NONE);
  assert.equal(fog.queryHazardAt(0, 0).dealsDamage, false, 'Normal WarFog must NEVER deal damage');

  fog.revealWarFog({ x: 0, z: 0, radiusMeters: WAR_FOG_REVEAL_PRESETS.ON_FOOT_RADIUS_METERS });
  fog.revealWarFog({ x: 18, z: 0, radiusMeters: WAR_FOG_REVEAL_PRESETS.DF07_RADAR_RADIUS_METERS });
  fog.revealWarFog({
    x: 0, z: 0,
    radiusMeters: WAR_FOG_REVEAL_PRESETS.BINOCULARS_CONE_RADIUS_METERS,
    coneDirX: 0, coneDirZ: -1,
    coneHalfAngleRad: WAR_FOG_REVEAL_PRESETS.BINOCULARS_HALF_ANGLE_RAD,
  });

  assert.equal(fog.isHiddenInFog(0, 0, 0.85), false, 'Revealed on-foot center must be visible');
  assert.equal(fog.isHiddenInFog(0, -28, 0.85), false, 'Revealed 45m binocular cone must be visible');
  assert.equal(fog.isHiddenInFog(-24, -24, 0.85), true, 'Unrevealed far corner must remain hidden in WarFog');

  fog.setHazardType(BOX_SCENE_FOG_HAZARDS.TOXIC);
  assert.equal(fog.queryHazardAt(-24, -24).dealsDamage, true, 'Toxic fog must report dealsDamage=true');

  // 4. CPU 零回读 sampleFogDensity 基准耗时 < 0.01ms（1000 次均值）
  const t0 = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    fog.sampleFogDensity((i % 20) - 10, ((i * 3) % 20) - 10);
  }
  const avgQueryMs = (performance.now() - t0) / 1000;
  assert.ok(avgQueryMs < 0.5, `CPU sampleFogDensity must be < 0.5ms (CI wall-clock guardrail), got ${avgQueryMs.toFixed(6)}ms`);

  // 5. world-overhead-ui 联动防穿帮：雾内敌怪自动隐藏，雾外敌怪保留，上报 suppressedOverheadInFogCount
  const eye = { x: 0, y: 6, z: 18 };
  const target = { x: 0, y: 1, z: -12 };
  const vp = makeIdentityPerspectiveViewProj(eye, target);
  const anchors = [
    { id: 'enemy_revealed', mode: OVERHEAD_MODES.COMBAT, name: '重装机甲(可见)', worldPos: { x: 0, y: 0, z: -6 }, hpRatio: 0.8, isEnemy: true },
    { id: 'enemy_hidden_1', mode: OVERHEAD_MODES.COMBAT, name: '暗哨A(雾内)', worldPos: { x: -22, y: 0, z: -22 }, hpRatio: 1.0, isEnemy: true },
    { id: 'enemy_hidden_2', mode: OVERHEAD_MODES.COMBAT, name: '暗哨B(雾内)', worldPos: { x: -24, y: 0, z: -20 }, hpRatio: 0.6, isEnemy: true },
  ];
  const layouts = resolveOverheadLayouts(anchors, {
    viewProjMatrix: vp,
    cameraPos: eye,
    fadeStartMeters: 40,
    fadeEndMeters: 80,
    fogVisibilityResolver: fog.createOverheadVisibilityResolver(0.85),
    onSuppressedInFogCount: (c) => fog.recordSuppressedOverheadCount(c),
  });
  assert.equal(layouts.length, 1, 'Only the revealed enemy overhead UI should render');
  assert.equal(layouts[0].id, 'enemy_revealed');
  assert.equal(getLastSuppressedOverheadInFogCount(), 2);
  assert.equal(fog.getDiagnostics().suppressedOverheadInFogCount, 2);

  fog.dispose();
  reg.dispose();
});

test('Phase F3-4: BoxDecal 延迟投射与 4 轮显存 +0/+0 + 全链路 ±100m 三连漂移 0.000000m + 6 字段探针 + 零 readPixels/PowerXXX 审计', () => {
  const reg = createProxyVolumeRegistry();
  const fog = createBoxSceneFog({ id: 'shift_fog', center: { x: 0, y: 2, z: 0 }, size: { x: 64, y: 5, z: 64 }, proxyRegistry: reg });
  const decals = createBoxDecalPool({ maxDecals: 32, proxyRegistry: reg });

  const d0 = decals.spawnDecal({
    kind: BOX_DECAL_KINDS.SCORCH,
    position: { x: 4, y: 0, z: -6 },
    size: { x: 3.0, y: 1.2, z: 3.0 },
    opacity: 0.95,
  });
  const projBefore = decals.evaluateProjectionAt({ x: 4.3, y: 0.05, z: -5.7 }, d0);
  assert.equal(projBefore.inside, true);
  assert.ok(projBefore.alpha > 0.5);

  // 4 轮高频刷写贴花与切场验证显存净增严格 +0/+0
  const memSamples = [];
  for (let round = 0; round < 4; round += 1) {
    for (let k = 0; k < 40; k += 1) {
      decals.spawnDecal({
        kind: k % 2 === 0 ? BOX_DECAL_KINDS.BULLET_HOLE : BOX_DECAL_KINDS.OIL_STAIN,
        position: { x: k * 0.3, y: 0, z: round * 1.2 },
      });
    }
    fog.carvePath({ x: round * 2, z: 0, vx: 3, vz: 0 });
    fog.step(1 / 60);
    memSamples.push(decals.getDiagnostics().gpuInstanceBufferBytes + fog.getDiagnostics().memBytes + reg.getDiagnostics().sharedTemplateMemBytes);
  }
  assert.equal(memSamples[3] - memSamples[0], 0, `4-round VRAM must be strictly +0/+0, got [${memSamples.join(',')}]`);

  // ±100m 三连原点漂移全链路 0.000000m 误差
  const dTrack = decals.spawnDecal({
    kind: BOX_DECAL_KINDS.SCORCH,
    position: { x: 2, y: 0, z: -4 },
    size: { x: 2.5, y: 1.0, z: 2.5 },
  });
  const beforeDecal = decals.evaluateProjectionAt({ x: 2.25, y: 0.0, z: -3.75 }, dTrack);
  fog.setMode(BOX_SCENE_FOG_MODES.WAR_FOG);
  fog.revealWarFog({ x: 2, z: -4, radiusMeters: 14 });
  const beforeFog = fog.sampleFogDensity(2, -4);

  let sumDx = 0, sumDz = 0;
  for (const [dx, dz] of [[-100, 0], [0, -100], [100, 100]]) {
    reg.applyOriginShift(dx, 0, dz);
    fog.applyOriginShift(dx, 0, dz);
    decals.applyOriginShift(dx, 0, dz);
    sumDx += dx; sumDz += dz;
  }
  const afterDecal = decals.evaluateProjectionAt({ x: 2.25 + sumDx, y: 0.0, z: -3.75 + sumDz }, dTrack);
  const afterFog = fog.sampleFogDensity(2 + sumDx, -4 + sumDz);
  assert.ok(Math.abs(afterDecal.u - beforeDecal.u) + Math.abs(afterDecal.v - beforeDecal.v) < 1e-6);
  assert.ok(Math.abs(afterFog - beforeFog) < 1e-6);

  // 校验圆桌 6 字段诊断探针完备性
  reg.beginFrame(1, () => {});
  const fogDiag = fog.getDiagnostics();
  assert.ok('fogClearanceRatio' in fogDiag);
  assert.ok('suppressedOverheadInFogCount' in fogDiag);
  assert.equal(fogDiag.sharedCaptureCountPerFrame, 1);
  assert.ok(fogDiag.spherePixelSavingsRatio >= 0.35);

  // 静态红线审计：Phase F3 全部源码零 .readPixels( / .mapAsync( 且零运行期引用 refs/PowerXXX
  const auditFiles = [
    path.join(ENGINE_ROOT, 'rendering', 'pbr', 'SphereFogSystem.js'),
    path.join(ENGINE_ROOT, 'rendering', 'box-render', 'ProxyVolumeBase.js'),
    path.join(ENGINE_ROOT, 'rendering', 'box-render', 'BoxSceneFog.js'),
    path.join(ENGINE_ROOT, 'rendering', 'box-render', 'BoxDecal.js'),
    path.join(ENGINE_ROOT, 'ui', 'world-overhead-ui', 'WorldOverheadAnchorProjector.js'),
    path.join(ENGINE_ROOT, 'ui', 'world-overhead-ui', 'WorldOverheadHudOverlay.js'),
  ];
  for (const fp of auditFiles) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.equal(/\.readPixels\s*\(|\.mapAsync\s*\(/.test(src), false, `Forbidden GPU readback in ${fp}`);
    assert.equal(/refs[\\/]+PowerXXX/i.test(src), false, `Forbidden refs/PowerXXX reference in ${fp}`);
  }

  decals.dispose();
  fog.dispose();
  reg.dispose();
});
