// BoxRender.test.mjs — FTEngine/box-render 纯数学、5-tap 深度法线抗伪影与编排器契约 Node 单元测试。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOX_LIGHT_TYPES,
  BOX_POST_PRESETS,
  BOX_RENDER_BACKENDS,
  NORMAL_RECONSTRUCTION_MODES,
  buildBoxLightingFragmentShaderGlsl300,
  buildBoxLightingVertexShaderGlsl300,
  buildBoxPostEffectsFragmentShaderGlsl300,
  buildBoxPostEffectsVertexShaderGlsl300,
  buildBoxRenderWebGpuWgslSnippets,
  computeBoxWorldBoundsFromMatrix4,
  createBoxLightConfig,
  createBoxPostEffectsConfig,
  createBoxRenderConfig,
  createBoxRenderPassOrchestrator,
  detectBoxRenderBackend,
  evaluateBoxLightDistanceAttenuation,
  evaluateBoxLightSpotAttenuation,
  evaluateRayBoxDistance,
  evaluateVignetteWeight,
  reconstructNormalFromRawDepth5Tap,
  reconstructWorldPositionFromRawDepth,
  remapNdcToScreenRange,
} from '../rendering/box-render/index.js';

/**
 * 构造标准 OpenGL 右手系透视投影矩阵（相机位于原点朝 -Z 观察）及其逆矩阵，用于深度重建解析验证。
 */
function createPerspectivePair(fovDegrees, aspect, nearPlane, farPlane) {
  const f = 1 / Math.tan((fovDegrees * Math.PI) / 360);
  const nf = 1 / (nearPlane - farPlane);
  const projection = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (farPlane + nearPlane) * nf, -1,
    0, 0, 2 * farPlane * nearPlane * nf, 0,
  ]);
  // 相机位于世界原点且无旋转时，viewMatrix = I，可直接解析写出 inverse(projection)
  const a = projection[0];
  const b = projection[5];
  const c = projection[10];
  const d = projection[14];
  const inverseProjection = new Float32Array([
    1 / a, 0, 0, 0,
    0, 1 / b, 0, 0,
    0, 0, 0, 1 / d,
    0, 0, -1, c / d,
  ]);
  return { projection, inverseProjection };
}

/**
 * 计算平面上对应屏幕 UV 射线交点的 OpenGL 原始硬件深度 rawDepth ∈ [0, 1]。
 */
function samplePlaneRawDepth(screenU, screenV, planePoint, planeNormal, projection, inverseProjection) {
  const nearWorld = reconstructWorldPositionFromRawDepth(screenU, screenV, 0, inverseProjection);
  const farWorld = reconstructWorldPositionFromRawDepth(screenU, screenV, 1, inverseProjection);
  const rayDirX = farWorld.x - nearWorld.x;
  const rayDirY = farWorld.y - nearWorld.y;
  const rayDirZ = farWorld.z - nearWorld.z;

  const numerator =
    (planePoint.x - nearWorld.x) * planeNormal.x +
    (planePoint.y - nearWorld.y) * planeNormal.y +
    (planePoint.z - nearWorld.z) * planeNormal.z;
  const denominator =
    rayDirX * planeNormal.x + rayDirY * planeNormal.y + rayDirZ * planeNormal.z;
  const t = numerator / denominator;
  const hitX = nearWorld.x + rayDirX * t;
  const hitY = nearWorld.y + rayDirY * t;
  const hitZ = nearWorld.z + rayDirZ * t;

  const clipZ = projection[2] * hitX + projection[6] * hitY + projection[10] * hitZ + projection[14];
  const clipW = projection[3] * hitX + projection[7] * hitY + projection[11] * hitZ + projection[15];
  const ndcZ = clipZ / clipW;
  return ndcZ * 0.5 + 0.5;
}

test('公共底座 NDC 屏幕区间重映射与旋转 3D 盒紧致 AABB 计算精确无误', () => {
  const centerFull = remapNdcToScreenRange(0, 0, [0, 0, 1, 1]);
  assert.deepEqual(centerFull, { x: 0, y: 0 });

  // 映射到右上四分之一屏 [0.5, 0.5, 1.0, 1.0]：NDC (-1,-1) -> (0,0)，NDC (1,1) -> (1,1)
  assert.deepEqual(remapNdcToScreenRange(-1, -1, [0.5, 0.5, 1.0, 1.0]), { x: 0, y: 0 });
  assert.deepEqual(remapNdcToScreenRange(1, 1, [0.5, 0.5, 1.0, 1.0]), { x: 1, y: 1 });

  // 绕 Z 轴旋转 45° 的 2x2x2 盒体（中心在 (10, 4, -2)），半扩展在 X/Y 应为 sqrt(2)
  const cos45 = Math.SQRT1_2;
  const rotatedMatrix = new Float32Array([
    2 * cos45, 2 * cos45, 0, 0,
    -2 * cos45, 2 * cos45, 0, 0,
    0, 0, 2, 0,
    10, 4, -2, 1,
  ]);
  const { boundsMin, boundsMax } = computeBoxWorldBoundsFromMatrix4(rotatedMatrix);
  assert.ok(Math.abs(boundsMax.x - (10 + Math.SQRT2)) < 1e-5);
  assert.ok(Math.abs(boundsMin.y - (4 - Math.SQRT2)) < 1e-5);
  assert.equal(boundsMax.z, -1);
  assert.equal(boundsMin.z, -3);
});

test('BoxLight Lisyarus 距离衰减、聚光灯圆锥衰减与 Ray-Box 体积相交满足物理边界', () => {
  // 距离为 0 时达到 maxIntensity，在 radius 处平滑归 0
  assert.equal(evaluateBoxLightDistanceAttenuation(0, 10, 5, 4), 5);
  assert.equal(evaluateBoxLightDistanceAttenuation(100, 10, 5, 4), 0);
  assert.equal(evaluateBoxLightDistanceAttenuation(144, 10, 5, 4), 0);
  const midAtten = evaluateBoxLightDistanceAttenuation(25, 10, 5, 4);
  assert.ok(midAtten > 0 && midAtten < 5);

  // 聚光灯中心轴满强，超过外锥角归零
  const centerSpot = evaluateBoxLightSpotAttenuation({ x: 0, y: -1, z: 0 }, { x: 0, y: -1, z: 0 }, 60, 30);
  assert.ok(Math.abs(centerSpot - 1) < 1e-6);
  const outsideSpot = evaluateBoxLightSpotAttenuation({ x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }, 60, 30);
  assert.equal(outsideSpot, 0);

  // Ray-Box：相机位于盒外与相机步入盒内均正确返回穿行厚度
  const boxMin = { x: -2, y: -2, z: -2 };
  const boxMax = { x: 2, y: 2, z: 2 };
  const fromOutside = evaluateRayBoxDistance(boxMin, boxMax, { x: 0, y: 0, z: 6 }, { x: 0, y: 0, z: -1 });
  assert.ok(Math.abs(fromOutside.distanceToBox - 4) < 1e-6);
  assert.ok(Math.abs(fromOutside.distanceInsideBox - 4) < 1e-6);

  const fromInside = evaluateRayBoxDistance(boxMin, boxMax, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  assert.equal(fromInside.distanceToBox, 0);
  assert.ok(Math.abs(fromInside.distanceInsideBox - 2) < 1e-6);
});

test('改良 5-tap 原始深度法线重建在斜面剪影断崖边界上保持高精度、零翻面并消除伪影', () => {
  const { projection, inverseProjection } = createPerspectivePair(60, 16 / 9, 0.2, 120);
  const texelX = 1 / 1280;
  const texelY = 1 / 720;
  const centerU = 0.5;
  const centerV = 0.5;

  // 面向相机的倾斜掩体面：真实单位法线 = normalize(0.25, 0.45, 0.86)
  const expectedLen = Math.hypot(0.25, 0.45, 0.86);
  const expectedNormal = {
    x: 0.25 / expectedLen,
    y: 0.45 / expectedLen,
    z: 0.86 / expectedLen,
  };
  const planeAnchor = { x: 0, y: 0, z: -6 };

  const dCenter = samplePlaneRawDepth(centerU, centerV, planeAnchor, expectedNormal, projection, inverseProjection);
  const dLeft1 = samplePlaneRawDepth(centerU - texelX, centerV, planeAnchor, expectedNormal, projection, inverseProjection);
  const dLeft2 = samplePlaneRawDepth(centerU - texelX * 2, centerV, planeAnchor, expectedNormal, projection, inverseProjection);
  const dDown1 = samplePlaneRawDepth(centerU, centerV - texelY, planeAnchor, expectedNormal, projection, inverseProjection);
  const dDown2 = samplePlaneRawDepth(centerU, centerV - texelY * 2, planeAnchor, expectedNormal, projection, inverseProjection);
  const dUp1 = samplePlaneRawDepth(centerU, centerV + texelY, planeAnchor, expectedNormal, projection, inverseProjection);
  const dUp2 = samplePlaneRawDepth(centerU, centerV + texelY * 2, planeAnchor, expectedNormal, projection, inverseProjection);

  // 在右侧 1px 处制造严重深度断崖（远景墙位于 z = -45），模拟物体轮廓边缘
  const farBackgroundAnchor = { x: 0, y: 0, z: -45 };
  const farNormal = { x: 0, y: 0, z: 1 };
  const dRight1Cliff = samplePlaneRawDepth(centerU + texelX, centerV, farBackgroundAnchor, farNormal, projection, inverseProjection);
  const dRight2Cliff = samplePlaneRawDepth(centerU + texelX * 2, centerV, farBackgroundAnchor, farNormal, projection, inverseProjection);

  const improvedNormal = reconstructNormalFromRawDepth5Tap(
    dCenter,
    { left1: dLeft1, right1: dRight1Cliff, left2: dLeft2, right2: dRight2Cliff },
    { down1: dDown1, up1: dUp1, down2: dDown2, up2: dUp2 },
    centerU,
    centerV,
    texelX,
    texelY,
    inverseProjection
  );

  // 改良 5-tap 法线应自动避开右侧断崖并精确还原斜面法线（点积 > 0.999，且朝向相机 z > 0）
  const improvedDot =
    improvedNormal.x * expectedNormal.x +
    improvedNormal.y * expectedNormal.y +
    improvedNormal.z * expectedNormal.z;
  assert.ok(improvedNormal.z > 0.8, `法线必须朝向相机正面，实测 z=${improvedNormal.z}`);
  assert.ok(improvedDot > 0.999, `5-tap 改良法线应抵抗剪影深度断崖，实测点积 ${improvedDot}`);

  // 对照：如果强制像 2x2 dFdx 一样跨断崖向右差分，法线会产生严重偏差（点积 < 0.3）
  const centerWorld = reconstructWorldPositionFromRawDepth(centerU, centerV, dCenter, inverseProjection);
  const rightCliffWorld = reconstructWorldPositionFromRawDepth(centerU + texelX, centerV, dRight1Cliff, inverseProjection);
  const upWorld = reconstructWorldPositionFromRawDepth(centerU, centerV + texelY, dUp1, inverseProjection);
  const badH = { x: rightCliffWorld.x - centerWorld.x, y: rightCliffWorld.y - centerWorld.y, z: rightCliffWorld.z - centerWorld.z };
  const goodV = { x: upWorld.x - centerWorld.x, y: upWorld.y - centerWorld.y, z: upWorld.z - centerWorld.z };
  const badCx = badH.y * goodV.z - badH.z * goodV.y;
  const badCy = badH.z * goodV.x - badH.x * goodV.z;
  const badCz = badH.x * goodV.y - badH.y * goodV.x;
  const badLen = Math.hypot(badCx, badCy, badCz);
  const badDot = (badCx * expectedNormal.x + badCy * expectedNormal.y + badCz * expectedNormal.z) / badLen;
  assert.ok(badDot < 0.3, `朴素跨断崖差分应明显失真，实测点积 ${badDot}`);
});

test('配置契约校验、暗角权重、双轨 GLSL 300 es + WGSL 着色器源码与编排器生命周期完备', () => {
  const postConfig = createBoxPostEffectsConfig({ preset: 'RADIATION_ZONE', fullScreenOn: true });
  assert.equal(postConfig.noiseEnabled, true);
  assert.equal(postConfig.blurStepCount, 4);
  assert.equal(evaluateVignetteWeight(0.5, 0.5, postConfig, 16 / 9), 0);
  assert.ok(evaluateVignetteWeight(0.98, 0.98, postConfig, 16 / 9) > 0.9);

  assert.throws(() => createBoxLightConfig({ lightType: 9 }), /lightType 必须为/);
  assert.throws(() => createBoxRenderConfig({ normalReconstructionMode: 7 }), /非法 normalReconstructionMode/);

  const lightVs = buildBoxLightingVertexShaderGlsl300();
  const lightFs = buildBoxLightingFragmentShaderGlsl300();
  const postVs = buildBoxPostEffectsVertexShaderGlsl300();
  const postFs = buildBoxPostEffectsFragmentShaderGlsl300();
  const wgsl = buildBoxRenderWebGpuWgslSnippets();

  assert.match(lightVs, /^#version 300 es/);
  assert.match(lightVs, /transformObjectToNdcOrClip/);
  assert.match(lightFs, /reconstructWorldNormalImproved5Tap/);
  assert.match(lightFs, /reconstructWorldNormalDerivative/);
  assert.match(lightFs, /uSceneNormalTexture/);
  assert.match(lightFs, /evaluateBoxVolumeScattering/);
  assert.match(postVs, /transformObjectToNdcOrClip/);
  assert.match(postFs, /sampleDualAxisBoxBlur/);
  assert.match(wgsl.normalReconstructionWgsl, /reconstructWorldNormalImproved5TapWgsl/);
  assert.match(wgsl.boxLightingUniformStructWgsl, /struct BoxLightingUniforms/);
  assert.match(wgsl.boxPostUniformStructWgsl, /struct BoxPostEffectsUniforms/);

  // 后端自动探测：无 navigator.gpu 必回退 WebGL2，支持时可切 WebGPU
  assert.equal(
    detectBoxRenderBackend({ preferredBackend: BOX_RENDER_BACKENDS.WEBGPU, navigatorLike: {} }).activeBackend,
    BOX_RENDER_BACKENDS.WEBGL2
  );
  assert.equal(
    detectBoxRenderBackend({ preferredBackend: BOX_RENDER_BACKENDS.WEBGPU, navigatorLike: { gpu: {} } }).activeBackend,
    BOX_RENDER_BACKENDS.WEBGPU
  );

  // 轻量 Mock Three.js 验证 BoxRenderPassOrchestrator 编排与显存 dispose 回收
  let disposedCount = 0;
  class MockVec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class MockVec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } copy(v) { return this.set(v.x, v.y, v.z); } normalize() { return this; } setFromMatrixPosition(m) { return this.set(m.elements[12], m.elements[13], m.elements[14]); } }
  class MockVec4 { constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class MockMat4 { constructor() { this.elements = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); } multiplyMatrices() { return this; } copy() { return this; } invert() { return this; } }
  const mockThree = {
    GLSL3: '300 es',
    LinearFilter: 1,
    NearestFilter: 2,
    DepthFormat: 3,
    UnsignedIntType: 4,
    FrontSide: 0,
    BackSide: 1,
    AdditiveBlending: 2,
    Vector2: MockVec2,
    Vector3: MockVec3,
    Vector4: MockVec4,
    Matrix4: MockMat4,
    DepthTexture: class { dispose() { disposedCount += 1; } },
    WebGLRenderTarget: class {
      constructor(w, h) { this.width = w; this.height = h; this.texture = {}; }
      setSize(w, h) { this.width = w; this.height = h; }
      dispose() { disposedCount += 1; }
    },
    BoxGeometry: class { dispose() { disposedCount += 1; } },
    RawShaderMaterial: class {
      constructor(opts) { Object.assign(this, opts); }
      dispose() { disposedCount += 1; }
    },
    Mesh: class {
      constructor(geo, mat) { this.geometry = geo; this.material = mat; this.matrixWorld = new MockMat4(); }
      updateMatrixWorld() {}
    },
    Scene: class {
      constructor() { this.children = []; }
      add(item) { this.children.push(item); }
    },
  };

  const orchestrator = createBoxRenderPassOrchestrator(mockThree, { width: 1280, height: 720 });
  const pointLight = orchestrator.addBoxLight({ lightType: BOX_LIGHT_TYPES.POINT, volumeEnabled: true });
  assert.equal(pointLight.material.side, mockThree.BackSide);
  assert.equal(pointLight.material.depthWrite, false);

  const postBox = orchestrator.addBoxPostEffect({ preset: 'RADIATION_ZONE', fullScreenOn: false });
  assert.equal(postBox.material.side, mockThree.BackSide);

  orchestrator.setNormalReconstructionMode(NORMAL_RECONSTRUCTION_MODES.DERIVATIVE_DFDX);
  assert.equal(pointLight.material.uniforms.uNormalReconstructionMode.value, 0);

  const renderedScenes = [];
  const mockRenderer = {
    autoClear: true,
    setRenderTarget() {},
    clear() {},
    render(scene) { renderedScenes.push(scene); },
  };
  const mockCamera = {
    projectionMatrix: new MockMat4(),
    matrixWorldInverse: new MockMat4(),
    matrixWorld: new MockMat4(),
  };

  orchestrator.renderFrame(mockRenderer, { name: 'main' }, mockCamera, 1.25);
  assert.equal(renderedScenes.length, 3);

  orchestrator.resize(800, 600);
  assert.equal(orchestrator.getStatistics().viewportWidth, 800);

  orchestrator.dispose();
  assert.equal(orchestrator.getStatistics().isDisposed, true);
  assert.equal(disposedCount, 5); // 1 lightMat + 1 postMat + 1 boxGeo + 1 depthTex + 1 rt
});
