import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHADOW_FILTER_MODE_IDS,
  computeCsmPenumbraScales,
  computeAdaptiveCsmBiases,
  createWebGpuCsmMinMipPass,
  createWebGpuScreenSpaceShadowPass,
  WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE,
  WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE,
  WGSL_VM_PCSS_SHADOW_HELPER,
  WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER,
  WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE,
  WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  WGSL_VM_WATER_PINGPONG_COMPUTE,
  createVirtualMeshRenderGraph,
  registerDefaultVirtualMeshPasses,
  encodeFtvmAnimClipBuffer,
  parseFtvmAnimClipBuffer,
  bakeGlbSkinAnimationToFtan,
} from './index.js';

function createMockWebGpuDevice() {
  let texCreated = 0, texDestroyed = 0, bufCreated = 0, bufDestroyed = 0, dispatches = [];
  const device = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createTexture(desc) {
      texCreated += 1;
      const id = texCreated;
      return {
        desc,
        createView: () => ({ texId: id, size: desc.size }),
        destroy: () => { texDestroyed += 1; },
      };
    },
    createBuffer(desc) {
      bufCreated += 1;
      return { desc, destroy: () => { bufDestroyed += 1; } };
    },
    createBindGroup: (desc) => ({ desc }),
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  const makeEncoder = () => ({
    beginComputePass() {
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups(x, y, z) { dispatches.push([x, y, z]); },
        end() {},
      };
    },
  });
  return {
    device,
    makeEncoder,
    getStats: () => ({ texCreated, texDestroyed, bufCreated, bufDestroyed, dispatchCount: dispatches.length, dispatches }),
    resetDispatches: () => { dispatches = []; },
  };
}

test('TC-SHD-PCSS-01: computeCsmPenumbraScales 保证 C0/C1/C2 跨级联物理半影世界宽度严格一致', () => {
  const halfExtents = [32.24, 102.3, 272.8];
  const shadowSize = 1024;
  const scales = computeCsmPenumbraScales(halfExtents, shadowSize, 1.0);
  assert.equal(scales.length, 3);
  assert.ok(scales[0] > scales[1] && scales[1] > scales[2], '近景高密级联每 Δz 对应纹素数应高于远景级联');

  // 给定真实遮挡高度 d = 4.0m，验证 3 级联换算回世界米制半影宽度 100% 相等（0 级联接缝跳变！）
  const dWorld = 4.0;
  const worldPenWidths = halfExtents.map((he, c) => {
    const hd = c === 0 ? Math.max(60, Math.min(300, he * 4.5)) : Math.max(260, he * 2.4);
    const zSpan = hd * 2.1 - 1.0;
    const dz = dWorld / zSpan;
    const radiusTex = dz * scales[c];
    const texelWorld = (he * 2) / shadowSize;
    return radiusTex * texelWorld;
  });
  assert.ok(Math.abs(worldPenWidths[0] - worldPenWidths[1]) < 1e-6);
  assert.ok(Math.abs(worldPenWidths[1] - worldPenWidths[2]) < 1e-6);

  const soft2 = computeCsmPenumbraScales(halfExtents, shadowSize, 2.0);
  assert.ok(Math.abs(soft2[0] / scales[0] - 2.0) < 1e-6);

  // 验证近景角色级联 (halfExt=6.2m, 2048px) 自适应阴影偏移紧致到 <2cm，彻底杜绝角色脱影！
  const charBias = computeAdaptiveCsmBiases([6.24, 30, 124], 2048);
  assert.ok(charBias.normalBias[0] <= 0.015, `近景角色法线偏移应<=1.5cm，实测 ${charBias.normalBias[0]}m`);
  assert.ok(charBias.zBias[0] <= 0.0003, `近景角色 Z 偏移应<=0.0003，实测 ${charBias.zBias[0]}`);
});

test('TC-SHD-PCSS-02: WebGpuCsmMinMipPass 独立开关 + 分帧掩码跳过 + 4 轮零泄漏释放', () => {
  globalThis.GPUTextureUsage ??= { COPY_DST: 8, TEXTURE_BINDING: 4, STORAGE_BINDING: 8 };
  globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
  for (let round = 0; round < 4; round += 1) {
    const mock = createMockWebGpuDevice();
    const pass = createWebGpuCsmMinMipPass({ device: mock.device, csmArrayView: { mock: 'csm' }, shadowMapSize: 1024, enabled: true });
    assert.equal(pass.mip1Size, 512);
    assert.equal(pass.mip2Size, 256);

    // 首帧必建 2 级金字塔 (512 + 256)
    const v1 = pass.encode(mock.makeEncoder(), 1);
    assert.equal(mock.getStats().dispatchCount, 2);
    assert.notEqual(v1, pass.getFallbackView());

    // 无级联刷新(mask=0)直接跳过 0 Dispatch！
    mock.resetDispatches();
    pass.encode(mock.makeEncoder(), 0);
    assert.equal(mock.getStats().dispatchCount, 0);

    // 独立关闭返回 1×1 白回退纹理，0 Dispatch
    pass.setEnabled(false);
    const vOff = pass.encode(mock.makeEncoder(), 7);
    assert.equal(vOff, pass.getFallbackView());
    assert.equal(mock.getStats().dispatchCount, 0);

    pass.dispose();
    const st = mock.getStats();
    assert.equal(st.texDestroyed, st.texCreated);
    assert.equal(st.bufDestroyed, st.bufCreated);
  }
});

test('TC-SHD-PCSS-03: WebGpuScreenSpaceShadowPass 独立开关 + 全/半分辨率切换 + 条件双边滤波 + 4 轮零泄漏', () => {
  globalThis.GPUTextureUsage ??= { COPY_DST: 8, TEXTURE_BINDING: 4, STORAGE_BINDING: 8 };
  globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
  const identity16 = new Float32Array(16);
  identity16[0] = identity16[5] = identity16[10] = identity16[15] = 1;
  const baseArgs = {
    fullW: 1920, fullH: 1080, invVp16: identity16, csmMats: [identity16, identity16, identity16],
    camPos3: [0, 5, 0], sunDir3: [0.5, 0.7, 0.5], splits3: [52, 165, 440], shadowMapSize: 1024,
    mergedDepthView: { id: 'depth' }, csmMinMipView: { id: 'minmip' }, ssAoContactView: { id: 'ao' },
  };

  for (let round = 0; round < 4; round += 1) {
    const mock = createMockWebGpuDevice();
    const ssPass = createWebGpuScreenSpaceShadowPass({
      device: mock.device, csmArrayView: { id: 'csm' }, shadowCmpSampler: {}, enabled: true, halfRes: false, bilateralBlur: true,
    });

    // 全分辨率 Power3：不需双边滤波，仅 1 次 Compute Dispatch（零冗余！）
    ssPass.encode(mock.makeEncoder(), { ...baseArgs, filterMode: SHADOW_FILTER_MODE_IDS.power3 });
    assert.equal(mock.getStats().dispatchCount, 1);

    // 全分辨率方案A (pcss_fast3)：1 次原始 3-Tap 旋转左L + 2 次 H/V 分离式深度保边双边滤波 = 3 Dispatch！
    mock.resetDispatches();
    ssPass.encode(mock.makeEncoder(), { ...baseArgs, filterMode: SHADOW_FILTER_MODE_IDS.pcss_fast3 });
    assert.equal(mock.getStats().dispatchCount, 3);
    assert.deepEqual(mock.getStats().dispatches[0], [240, 135, 1]); // 1920/8 x 1080/8

    // 切换半分辨率：自动按 960x540 (120x68 workgroups) 省 75% 算力！
    mock.resetDispatches();
    ssPass.setHalfRes(true);
    ssPass.encode(mock.makeEncoder(), { ...baseArgs, filterMode: SHADOW_FILTER_MODE_IDS.pcss_fast3 });
    assert.equal(mock.getStats().dispatchCount, 3);
    assert.deepEqual(mock.getStats().dispatches[0], [120, 68, 1]);

    // 关闭屏幕阴影图快捷方式：返回 1×1 白回退纹理，0 Dispatch
    mock.resetDispatches();
    ssPass.setEnabled(false);
    const vOff = ssPass.encode(mock.makeEncoder(), { ...baseArgs, filterMode: SHADOW_FILTER_MODE_IDS.pcss });
    assert.equal(vOff, ssPass.getWhiteView());
    assert.equal(mock.getStats().dispatchCount, 0);

    ssPass.dispose();
    const st = mock.getStats();
    assert.equal(st.texDestroyed, st.texCreated);
    assert.equal(st.bufDestroyed, st.bufCreated);
  }
});

test('TC-SHD-PCSS-04: WGSL 契约完整性 + 8/8 Storage Buffer 铁律 + RenderGraph 顺序串联 + GlbSkinAnimBaker 往返校验', () => {
  assert.equal(SHADOW_FILTER_MODE_IDS.pcss, 5);
  assert.equal(SHADOW_FILTER_MODE_IDS.pcss_fast3, 6);
  assert.ok(WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE.includes('min(min(d00, d10), min(d01, d11))'));
  assert.ok(WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE.includes('min(min(d00, d10), min(d01, d11))'));
  assert.ok(WGSL_VM_PCSS_SHADOW_HELPER.includes('fn vmEvalOptimizedPcss'));
  assert.ok(WGSL_VM_PCSS_SHADOW_HELPER.includes('fn vmEvalPcssFast3'));
  assert.ok(WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER.includes('fn vmSampleScreenSpaceShadow'));
  assert.ok(WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE.includes('vmEvalPcssFast3'));
  assert.ok(WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE.includes('exp(-abs(sP.a - center.a) * 260.0)'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('vmSampleScreenSpaceShadow'));
  assert.ok(WGSL_VM_WATER_PINGPONG_COMPUTE.includes('vmSampleScreenSpaceShadow'));

  // 严格校验 Tile Resolve Storage Buffer 绑定数依然 <= 8（不破 WebGPU 核心硬件底线！）
  const storageBindings = WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || [];
  assert.equal(storageBindings.length, 8, `Tile Resolve Storage Buffer 必须严格维持 8/8，实测 ${storageBindings.length}`);

  // 校验 RenderGraph 注册顺序：l4_csm_shadow → l4_csm_min_mip → l5_tile_depth_lights → l5_ss_gtao_contact → l5_ss_shadow_mask → l5_tile_pbr_resolve
  const g = createVirtualMeshRenderGraph();
  registerDefaultVirtualMeshPasses(g, {});
  const names = g.getPassSummary().map((p) => p.name);
  const idx = (n) => names.indexOf(n);
  assert.ok(idx('l4_csm_shadow') < idx('l4_csm_min_mip'));
  assert.ok(idx('l4_csm_min_mip') < idx('l5_ss_shadow_mask'));
  assert.ok(idx('l5_ss_gtao_contact') < idx('l5_ss_shadow_mask'));
  assert.ok(idx('l5_ss_shadow_mask') < idx('l5_tile_pbr_resolve'));
  assert.ok(idx('l5_tile_pbr_resolve') < idx('l5_water_transparent'));

  // 合成最小带骨骼动画 GLB 验证 GlbSkinAnimBaker -> .ftan 编解码往返零 NaN
  const times = new Float32Array([0, 0.5]);
  const trans = new Float32Array([0, 1, 0, 0, 2, 0]);
  const ibm = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,-1,0,1]);
  const bin = new Uint8Array(times.byteLength + trans.byteLength + ibm.byteLength);
  bin.set(new Uint8Array(times.buffer), 0);
  bin.set(new Uint8Array(trans.buffer), 8);
  bin.set(new Uint8Array(ibm.buffer), 32);
  const gltf = {
    asset: { version: '2.0' },
    nodes: [{ name: 'Root', translation: [0, 1, 0] }, { name: 'Mesh', mesh: 0, skin: 0 }],
    skins: [{ joints: [0], inverseBindMatrices: 2 }],
    animations: [{ name: 'hop', samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 8 },
      { buffer: 0, byteOffset: 8, byteLength: 24 },
      { buffer: 0, byteOffset: 32, byteLength: 64 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR' },
      { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 1, type: 'MAT4' },
    ],
  };
  const jBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jPad = (jBytes.length + 3) & ~3;
  const bPad = (bin.length + 3) & ~3;
  const glb = new Uint8Array(12 + 8 + jPad + 8 + bPad);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, glb.length, true);
  dv.setUint32(12, jPad, true); dv.setUint32(16, 0x4e4f534a, true); glb.set(jBytes, 20);
  for (let i = jBytes.length; i < jPad; i += 1) glb[20 + i] = 0x20;
  const bOff = 20 + jPad;
  dv.setUint32(bOff, bPad, true); dv.setUint32(bOff + 4, 0x004e4942, true); glb.set(bin, bOff + 8);
  const baked = bakeGlbSkinAnimationToFtan(glb, { fps: 10, rootInPlace: false });
  assert.equal(baked.boneCount, 1);
  assert.equal(baked.frameCount, 6);
  const parsed = parseFtvmAnimClipBuffer(baked.ftanBytes);
  assert.equal(parsed.boneCount, 1);
  assert.equal(parsed.frameCount, 6);
  // 首帧 ty=1 + IBM(-1) => 0；末帧 ty=2 + IBM(-1) => +1.0
  assert.ok(Math.abs(parsed.mat4Data[13] - 0.0) < 1e-5);
  assert.ok(Math.abs(parsed.mat4Data[5 * 16 + 13] - 1.0) < 1e-5);
});
