// Decision145BoxLightAndAdditionalShadows.test.mjs — 决策 #145 Wave 1 专项回归单测（BoxLight 统一衰减 + 聚光/双聚光点光实时 GPU 阴影 · <=380L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_LOCAL_SHADOW_MODES,
  DEFAULT_BOX_LIGHT_FALLOFF,
  POINT_LIGHT_OUTER_COS_SENTINEL,
  spotConeAnglesDegToCos,
  boxLinearSpotAnglesDegToCos,
  evalLisyarusFalloffCpu,
  evalLisyarusDistanceAttenCpu,
  evalBoxSpotAngleAttenCpu,
  evalUnifiedLocalLightAttenCpu,
  evalUnifiedLightSampleCpu,
  WGSL_FT_UNIFIED_LIGHT_SNIPPET,
  GLSL300_FT_UNIFIED_LIGHT_SNIPPET,
} from '../foundation/pbr-core/index.js';
import {
  createFtSceneGraphWorld,
  createFtComponentRegistry,
} from '../foundation/scene-graph/index.js';
import {
  CSM_CASCADE_COUNT,
  ADDITIONAL_SHADOW_LAYER_COUNT,
  TOTAL_SHADOW_ARRAY_LAYERS,
  DYNAMIC_LIGHT_STRIDE_F32,
  CSM_BASE_SHADOW_LAYERS,
  MAX_ADDITIONAL_SHADOW_SLICES,
  packDynamicLightsToFloat32,
  createWebGpuTileLightCuller,
  buildPerspectiveLightViewProj,
  computeDualSpotAxes,
  allocateAdditionalLightShadowSlices,
  createWebGpuAdditionalLightShadowPass,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  WGSL_UNIFIED_HYBRID_SHADER,
  WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER,
} from '../foundation/virtual-mesh/index.js';
import {
  FT_PBR_VARIANT_CATALOG,
  FT_PBR_MAX_VARIANT_BUDGET,
  auditOpaqueVariantEarlyZ,
  createStandaloneFtPbrMaterial,
  disposeSharedFallbackPbrTextures,
  GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET,
} from '../rendering/pbr/index.js';
import { createThreeAdditionalLightShadowAtlas } from '../rendering/shadows/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, INDIRECT: 256, COPY_DST: 8, COPY_SRC: 4 };
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, COPY_DST: 2 };

/** JS 精确仿真 WGSL/GLSL 着色器里的逐指令公式（验证三端误差 < 1e-5）。 */
function evalShaderEquivalentLocalAtten(toL, r, intensity, falloff, spotDir, outerCos, innerCos) {
  const distSq = Math.fround(toL[0] * toL[0] + toL[1] * toL[1] + toL[2] * toL[2]);
  const r2 = Math.max(Math.fround(r * r), 1e-6);
  const s2 = Math.fround(distSq / r2);
  if (s2 >= 1.0) return 0.0;
  const om = Math.fround(1.0 - s2);
  const distAtten = Math.fround(Math.max(intensity, 0) * Math.fround((om * om) / (1.0 + Math.max(falloff, 0) * s2)));
  if (distAtten <= 0.0 || outerCos <= -1.0) return distAtten;
  const invD = 1.0 / Math.sqrt(Math.max(distSq, 1e-8));
  const sl = Math.hypot(spotDir[0], spotDir[1], spotDir[2]) || 1.0;
  const cosV = -((spotDir[0] / sl) * toL[0] * invD + (spotDir[1] / sl) * toL[1] * invD + (spotDir[2] / sl) * toL[2] * invD);
  if (cosV <= outerCos) return 0.0;
  const effInner = Math.max(outerCos + 1e-4, innerCos);
  const t = Math.max(0, Math.min(1, (cosV - outerCos) / (effInner - outerCos)));
  return Math.fround(distAtten * Math.max(0, cosV) * (t * t * (3.0 - 2.0 * t)));
}

test('D145-01: L0 FtUnifiedLightMath — Lisyarus 各 falloff 档位 + 双锥 Spot 锐/柔边界三端同源一致性 + FtLight SoA 对齐', () => {
  assert.equal(DEFAULT_BOX_LIGHT_FALLOFF, 4.0);
  // 1. Lisyarus falloff = 0, 1, 4, 10, 24 单调性与 r 边界 C1 平滑归零
  for (const f of [0, 1, 4, 10, 24]) {
    assert.ok(Math.abs(evalLisyarusFalloffCpu(0, 20, f) - 1.0) < 1e-6);
    assert.equal(evalLisyarusFalloffCpu(400, 20, f), 0.0, 'dist === radius 必须严格归零');
    assert.equal(evalLisyarusFalloffCpu(450, 20, f), 0.0, 'dist > radius 必须严格归零');
    const nearEdge = evalLisyarusFalloffCpu(19.98 * 19.98, 20, f);
    assert.ok(nearEdge > 0 && nearEdge < 1e-4, `边界处 C1 平滑趋零: ${nearEdge}`);
  }
  assert.ok(evalLisyarusDistanceAttenCpu(25, 20, 15, 0) > evalLisyarusDistanceAttenCpu(25, 20, 15, 4));
  assert.ok(evalLisyarusDistanceAttenCpu(25, 20, 15, 4) > evalLisyarusDistanceAttenCpu(25, 20, 15, 10));

  // 2. 双锥聚光：柔和内外锥 + inner == outer 锐利边缘除零保护
  const softCone = spotConeAnglesDegToCos(60, 30);
  assert.ok(softCone.innerCos > softCone.outerCos);
  assert.ok(Math.abs(evalBoxSpotAngleAttenCpu([0, -1, 0], [0, 1, 0], softCone.outerCos, softCone.innerCos) - 1.0) < 1e-6);
  assert.equal(evalBoxSpotAngleAttenCpu([0, -1, 0], [1, 0, 0], softCone.outerCos, softCone.innerCos), 0.0);

  const sharpCone = spotConeAnglesDegToCos(45, 45);
  assert.equal(sharpCone.innerCos, sharpCone.outerCos);
  const sharpAxis = evalBoxSpotAngleAttenCpu([0, -1, 0], [0, 1, 0], sharpCone.outerCos, sharpCone.innerCos);
  assert.equal(Number.isFinite(sharpAxis) && Math.abs(sharpAxis - 1.0) < 1e-6, true, 'inner==outer 绝不能产生 NaN');
  const boxLin = boxLinearSpotAnglesDegToCos(45, 30);
  assert.ok(boxLin.innerCos > boxLin.outerCos);

  // 3. CPU vs WGSL/GLSL f32 同源误差 < 1e-4
  for (const f of [0, 1, 4, 10]) {
    for (const d of [0.5, 4.2, 9.8, 16.5, 19.9]) {
      const toL = [d * 0.36, 6.0, d * 0.48];
      const cpu = evalUnifiedLocalLightAttenCpu({
        toLight3: toL, radius: 24, intensity: 14.5, falloff: f,
        spotDir3: [-0.2, -0.92, -0.34], outerCos: softCone.outerCos, innerCos: softCone.innerCos,
      });
      const gpuSim = evalShaderEquivalentLocalAtten(toL, 24, 14.5, f, [-0.2, -0.92, -0.34], softCone.outerCos, softCone.innerCos);
      assert.ok(Math.abs(cpu - gpuSim) < 1e-4, `falloff=${f}, d=${d} CPU=${cpu} vs GPU=${gpuSim}`);
    }
  }

  // 4. 统一 FtLightSample 三种光源方程 + FtLightComponent SoA 驻留
  const dirSample = evalUnifiedLightSampleCpu({ type: 'directional', direction: [0, 1, 0], color: [1, 0.9, 0.8], intensity: 3.0 }, [5, 2, 1]);
  assert.equal(dirSample.attenuation, 3.0);
  const spotSample = evalUnifiedLightSampleCpu({ type: 'spot', x: 0, y: 10, z: 0, radius: 25, intensity: 12, falloff: 6, direction: [0, -1, 0], outerAngleDeg: 60, innerAngleDeg: 36, color: [1, 0.5, 0.2] }, [0, 5, 0]);
  assert.ok(spotSample.attenuation > 0 && spotSample.radiance[0] > spotSample.radiance[2]);

  assert.ok(WGSL_FT_UNIFIED_LIGHT_SNIPPET.includes('fn ftLisyarusFalloff') && WGSL_FT_UNIFIED_LIGHT_SNIPPET.includes('fn ftBoxSpotAngleAtten'));
  assert.ok(GLSL300_FT_UNIFIED_LIGHT_SNIPPET.includes('float ftLisyarusFalloff') && GLSL300_FT_UNIFIED_LIGHT_SNIPPET.includes('float ftBoxSpotAngleAtten'));

  const reg = createFtComponentRegistry();
  const world = createFtSceneGraphWorld();
  const go = world.createGameObject('BoxSpotLight');
  const compRes = reg.instantiate('FtLightComponent', { lightType: 'spot', intensity: 18, radius: 32, falloff: 8.5, outerAngleDeg: 54, innerAngleDeg: 30, castShadow: true, shadowStrength: 0.9 });
  assert.equal(compRes.ok, true);
  go.addComponent(compRes.component);
  const pool = world.ecs.getPool('FtLightComponent');
  assert.ok(Math.abs(pool.getFieldArray('falloff')[0] - 8.5) < 1e-5);
  assert.equal(pool.getFieldArray('outerAngleDeg')[0], 54);
});

test('D145-02: WebGPU [4×256] rgba32float lightsTex 打包与阴影切片无损原位同步（稳态 0 冗余重传）', () => {
  assert.equal(DYNAMIC_LIGHT_STRIDE_F32, 16);
  const { data, count } = packDynamicLightsToFloat32([
    { type: 'point', x: 2, y: 5, z: -3, radius: 18, color: [0.2, 0.8, 1], intensity: 12, falloff: 7.5 },
    { type: 'spot', x: -5, y: 11, z: 4, radius: 30, color: [1, 0.7, 0.3], intensity: 20, falloff: 10.0, direction: [0, -1, 0], outerAngleDeg: 60, innerAngleDeg: 30 },
  ], null, [
    { layerIndex: 3, packedModeStrength: 2.95 },
    { layerIndex: 5, packedModeStrength: 0.85 },
  ]);
  assert.equal(count, 2);
  assert.equal(data[11], POINT_LIGHT_OUTER_COS_SENTINEL);
  assert.equal(data[12], 7.5);
  assert.equal(data[14], 3);
  assert.ok(Math.abs(data[15] - 2.95) < 1e-5);
  assert.equal(data[16 + 12], 10.0);
  assert.ok(Math.abs(data[16 + 11] - Math.cos(Math.PI / 6)) < 1e-5);
  assert.ok(Math.abs(data[16 + 13] - Math.cos(Math.PI / 12)) < 1e-5);
  assert.equal(data[16 + 14], 5);

  let writeTexCalls = 0;
  let texDesc = null;
  const mockDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy() {} }),
    createTexture: (desc) => { texDesc = desc; return { createView: () => ({}), destroy() {} }; },
    queue: { writeBuffer() {}, writeTexture() { writeTexCalls += 1; } },
  };
  const culler = createWebGpuTileLightCuller({ device: mockDevice });
  assert.deepEqual(texDesc.size, [4, 256, 1]);
  assert.equal(texDesc.format, 'rgba32float');
  culler.setLights([{ type: 'spot', x: 0, y: 8, z: 0, radius: 24, intensity: 10, outerAngleDeg: 50, castShadow: true }]);
  assert.equal(writeTexCalls, 1);
  assert.equal(culler.applyShadowSliceAssignments([{ layerIndex: 3, packedModeStrength: 1.0 }]), true);
  assert.equal(writeTexCalls, 2);
  assert.equal(culler.applyShadowSliceAssignments([{ layerIndex: 3, packedModeStrength: 1.0 }]), false, '相同阴影分配稳态绝不重复 writeTexture');
  assert.equal(writeTexCalls, 2);
  culler.dispose();
});

test('D145-03: csmTex 11 层 (3+8) 复借 + 聚光(1层)/双聚光点光(2层)切片分配 + 静态灯 0 DrawCall 缓存 + 四轨着色契约', () => {
  assert.equal(CSM_CASCADE_COUNT, 3);
  assert.equal(ADDITIONAL_SHADOW_LAYER_COUNT, 8);
  assert.equal(TOTAL_SHADOW_ARRAY_LAYERS, 11);
  assert.equal(CSM_BASE_SHADOW_LAYERS, 3);
  assert.equal(MAX_ADDITIONAL_SHADOW_SLICES, 8);

  const lights = [
    { type: 'spot', x: 0, y: 10, z: 2, radius: 30, intensity: 16, direction: [0, -1, 0], outerAngleDeg: 60, innerAngleDeg: 35, castShadow: true },
    { type: 'point', x: 4, y: 6, z: 3, radius: 25, intensity: 14, dualSpotFovDeg: 148, castShadow: true },
    { type: 'point', x: 50, y: 6, z: 50, radius: 20, intensity: 10, castShadow: false },
  ];
  const plan = allocateAdditionalLightShadowSlices(lights, [0, 3, 0], { shadowMapSize: 1024 });
  assert.equal(plan.usedSliceCount, 3, '1 盏聚光灯(1层) + 1 盏双聚光点光(2层) 必须精确占用 3 层');
  // 点光 (distSq=34) 比聚光灯 (distSq=53) 更近，优先分得 Layer 3..4；聚光灯分得 Layer 5
  assert.equal(plan.assignments[1].layerIndex, 3);
  assert.equal(plan.assignments[1].mode, FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER);
  assert.ok(plan.assignments[1].packedModeStrength > 2.5);
  assert.equal(plan.assignments[0].layerIndex, 5);
  assert.equal(plan.assignments[0].mode, FT_LOCAL_SHADOW_MODES.SPOT_1LAYER);
  assert.equal(plan.assignments[2].layerIndex, -1);

  // 双聚光背靠背锥轴与透视矩阵前后向投影校验（灯后点 clip.w < 0 严禁误投影）
  const axes = computeDualSpotAxes([0, -1, 0]);
  assert.deepEqual(axes.dir0, [0, -1, 0]);
  assert.deepEqual(axes.dir1, [0, 1, 0]);
  const vpDown = buildPerspectiveLightViewProj([0, 10, 0], [0, -1, 0], (148 * Math.PI) / 180, 0.2, 30);
  const clipBelowW = vpDown[3] * 0 + vpDown[7] * 3 + vpDown[11] * 0 + vpDown[15];
  const clipAboveW = vpDown[3] * 0 + vpDown[7] * 14 + vpDown[11] * 0 + vpDown[15];
  assert.ok(clipBelowW > 6.9 && clipAboveW < 0, `灯下 clip.w=${clipBelowW} 必须 >0，灯后 clip.w=${clipAboveW} 必须 <0`);

  // 静态灯 dirty=false → 0 DrawCall / 0 RenderPass 缓存验证 + 稳态 0 createBindGroup
  let createBgCount = 0;
  let renderPassCount = 0;
  const mockDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy() {} }),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createBindGroup: () => { createBgCount += 1; return {}; },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  const mockEnc = {
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
    beginRenderPass: () => { renderPassCount += 1; return { setPipeline() {}, setBindGroup() {}, drawIndirect() {}, end() {} }; },
  };
  const culler = createWebGpuTileLightCuller({ device: mockDevice });
  culler.setLights(lights);
  const fakeCsm = {
    shadowMapSize: 1024,
    additionalLayerViews: Array.from({ length: 8 }, () => ({})),
    shadowCullPipeline: { getBindGroupLayout: () => ({}) },
    shadowRenderPipeline: { getBindGroupLayout: () => ({}) },
  };
  const addPass = createWebGpuAdditionalLightShadowPass({
    device: mockDevice, csm: fakeCsm,
    instanceCullPipeline: { getBindGroupLayout: () => ({}) },
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  const bgAtInit = createBgCount;

  const r1 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 3, 0], instanceCount: 64 });
  assert.equal(r1.activeSlices, 3);
  assert.equal(r1.renderedSlices, 3);
  assert.equal(renderPassCount, 3);

  // 第 2 帧光源静止且无动态物体：0 重绘！
  const r2 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [1, 3, 2], instanceCount: 64 });
  assert.equal(r2.activeSlices, 3);
  assert.equal(r2.renderedSlices, 0, '静态局部光未移动时必须 0 DrawCall 命中阴影缓存');
  assert.equal(renderPassCount, 3);
  assert.equal(createBgCount, bgAtInit, '运行期稳态 createBindGroup 必须严格为 0');

  // 仅移动聚光灯 (1 层)：双聚光点光 (2 层) 仍命中缓存，仅重绘 1 层！
  lights[0] = { ...lights[0], x: 3.5 };
  culler.setLights(lights);
  const r3 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [1, 3, 2], instanceCount: 64 });
  assert.equal(r3.renderedSlices, 1, '仅被拖动的 1 盏聚光灯重绘 1 层，其余静态双聚光点光继续 0 重绘');
  addPass.dispose();
  culler.dispose();

  // FT-VM Tile Resolve 与 v1000 四轨 UnifiedHybrid 均统一消费同源衰减与 4-Tap 局部阴影，且严守 8/8 Storage Buffer
  for (const wgsl of [WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE, WGSL_UNIFIED_HYBRID_SHADER]) {
    assert.ok(wgsl.includes('ftEvalUnifiedLocalLightAtten('));
    assert.ok(wgsl.includes('ftSamplePerspectiveSlice4Tap('));
    assert.ok(wgsl.includes('ftResolveLocalShadowFactor('));
  }
  assert.ok(WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER.includes('vsInstLocalShadow') && WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER.includes('vsBatchLocalShadow'));
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || []).length, 8);
});

test('D145-04: WebGL2 FT_PBR AdditionalLightsShadowmap (1 槽 2048×2048 2D Atlas) + 6 变体零宏 Early-Z + 4 轮 +0/+0', () => {
  assert.equal(FT_PBR_VARIANT_CATALOG.length, 6);
  assert.ok(FT_PBR_VARIANT_CATALOG.length <= FT_PBR_MAX_VARIANT_BUDGET);
  for (const v of FT_PBR_VARIANT_CATALOG) {
    assert.equal(v.threeMacroCount, 0);
    assert.ok(v.fragmentShader.includes('ftEvalUnifiedLocalLightAtten'));
    assert.ok(v.fragmentShader.includes('uFtAddLightsShadowAtlas'));
    if (v.alphaMode === 'opaque') {
      assert.equal(auditOpaqueVariantEarlyZ(v.fragmentShader).passed, true, `${v.id} Opaque 变体严禁含 discard/clip`);
    }
  }
  assert.equal(auditOpaqueVariantEarlyZ(GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET).passed, true);

  let rtAlive = 0, depthTexAlive = 0, matAlive = 0;
  const mockThree = {
    GLSL3: '300 es', FrontSide: 0, DoubleSide: 2, NearestFilter: 1003, NoColorSpace: '',
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    Vector4: class { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } },
    Matrix4: class { constructor() { this.elements = new Float32Array(16); } fromArray(a, o = 0) { this.elements.set(a.subarray(o, o + 16)); return this; } multiplyMatrices() { return this; } },
    DataTexture: class { constructor() { this.needsUpdate = false; } dispose() {} },
    DepthTexture: class { constructor(w, h) { depthTexAlive += 1; this.width = w; this.height = h; } dispose() { depthTexAlive -= 1; } },
    WebGLRenderTarget: class { constructor(w, h, o) { rtAlive += 1; this.width = w; this.height = h; this.depthTexture = o?.depthTexture || null; } dispose() { rtAlive -= 1; } },
    MeshDepthMaterial: class { constructor() { matAlive += 1; } dispose() { matAlive -= 1; } },
    PerspectiveCamera: class { constructor() { this.position = { set() {} }; this.up = { set() {} }; } lookAt() {} updateProjectionMatrix() {} updateMatrixWorld() {} },
    ShaderMaterial: class { constructor(o) { matAlive += 1; Object.assign(this, o); this.userData = {}; } dispose() { matAlive -= 1; } },
  };

  for (let round = 0; round < 4; round += 1) {
    const atlas = createThreeAdditionalLightShadowAtlas({ THREE: mockThree, maxAtlasResolution: 2048 });
    const pbr = createStandaloneFtPbrMaterial({ THREE: mockThree });
    atlas.upsertLight({ id: 'spot_a', type: 'spot', position: [0, 8, 2], direction: [0, -1, 0], radius: 28, intensity: 16, falloff: 6, outerAngleDeg: 58, innerAngleDeg: 32, castShadow: true, isStatic: true });
    atlas.upsertLight({ id: 'point_b', type: 'point', position: [5, 5, -2], radius: 22, intensity: 14, falloff: 8, castShadow: true, isStatic: true });

    let glRenderCalls = 0;
    const mockRenderer = {
      autoClear: true,
      getRenderTarget: () => null,
      setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {}, clearDepth() {},
      render() { glRenderCalls += 1; },
    };
    const f1 = atlas.renderShadowAtlas({ renderer: mockRenderer, scene: {} });
    assert.equal(f1.renderedTiles, 3);
    assert.equal(glRenderCalls, 3);
    const f2 = atlas.renderShadowAtlas({ renderer: mockRenderer, scene: {} });
    assert.equal(f2.renderedTiles, 0, 'WebGL2 静态局部光阴影图集第 2 帧必须 0 重绘');
    assert.equal(f2.skippedStaticTiles, 3);
    assert.equal(atlas.getDiagnostics().atlasTextureUnits, 1);
    assert.equal(atlas.getDiagnostics().rtRebuildCount, 0);

    assert.equal(atlas.syncToFtPbrMaterials([pbr]), 1);
    assert.equal(pbr.uniforms.uFtLocalLightsExtShadow.value[0].x, 6);
    assert.equal(pbr.uniforms.uFtLocalLightsExtShadow.value[0].z, 0);
    assert.equal(pbr.uniforms.uFtLocalLightsExtShadow.value[1].z, 1);
    assert.ok(pbr.uniforms.uFtLocalLightsExtShadow.value[1].w > 2.5);

    pbr.dispose();
    atlas.dispose();
  }
  disposeSharedFallbackPbrTextures(mockThree);
  assert.equal(rtAlive, 0);
  assert.equal(depthTexAlive, 0);
  assert.equal(matAlive, 0);
});

test('D145-05: v0920 & v1000 交互控件接入 + 全新增/改动核心模块行数、0 空 catch、0 盘符与 0 动态 innerHTML 卫生门禁', () => {
  const v0920 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  const v1000 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1000-unified-4track-webgpu-hybrid-demo.html'), 'utf8');
  for (const id of ['btn-preset-local-shadows', 'btn-spot-shadow', 'btn-point-dual-shadow', 'rng-light-falloff', 'rng-spot-outer', 'rng-spot-inner']) {
    assert.ok(v0920.includes(id), `v0920 缺少控件 #${id}`);
  }
  for (const id of ['btn-local-shadow-preset', 'chk-spot-shadow', 'chk-dual-point-shadow', 'rng-light-falloff', 'rng-spot-outer', 'rng-spot-inner', 'encodeAdditionalShadowCasters']) {
    assert.ok(v1000.includes(id), `v1000 缺少控件或钩子 ${id}`);
  }

  const budgets = [
    ['foundation/pbr-core/FtUnifiedLightMath.js', 260],
    ['foundation/virtual-mesh/WebGpuTileLightCuller.js', 320],
    ['foundation/virtual-mesh/WebGpuVirtualMeshCsm.js', 350],
    ['foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js', 360],
    ['foundation/virtual-mesh/WebGpuUnifiedHybridShaders.js', 240],
    ['foundation/virtual-mesh/WebGpuUnifiedHybridPass.js', 380],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420],
    ['rendering/pbr/FtPbrLocalLightsSnippet.js', 220],
    ['rendering/pbr/FtPbrRuntimeShaders.js', 420],
    ['rendering/pbr/FtPbrStandaloneMaterial.js', 240],
    ['rendering/shadows/ThreeAdditionalLightShadowAtlas.js', 340],
    ['editor/FtInspectorPanel.js', 360],
  ];
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/(?:file:\/\/\/)?[A-Za-z]:[\\/]/.test(src), false, `${rel} 含硬编码盘符路径`);
    const codeNoComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(/\.innerHTML\b/.test(codeNoComments), false, `${rel} 严禁动态 innerHTML`);
  }
});
