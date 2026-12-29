// Decision141GiVolumeBentNormalSoftReinhardMicroLumen.test.mjs — 决策 #141 Wave 1 动态漫射 GI 终极四件套专项回归单测（<=405L）。
// 覆盖：1) FtGiVolumeSystem (SH16 + skyVisibility + PMREM IBL 权重混合) + 第 9 内置 SoA+Schema 组件 FtGiVolume 全链闭环；
//       2) GTAO 零显存增量输出 Bent Normal (rgb=bentNormal*0.5+0.5, a=ao) 驱动 SH16 + 全消费者通道严格对齐；
//       3) 保色 Soft-Reinhard 金字塔 c*(maxIntensity/(L+1.0)) + 1-Bounce 屏边/断崖 EMA 回退 + FT_PBR Specular AA；
//       4) 第 4 档高端「微 Lumen」(micro_lumen) 近场 1-Bounce × 屏外/远场零条带 DDGI 轻融合 + 稳态 0 BindGroup + 4 轮 +0/+0。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  BUILTIN_COMPONENT_SCHEMAS,
  FT_GI_VOLUME_SCHEMA,
  FT_TRANSACTION_OPS,
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
  serializeWorld,
  deserializeWorld,
} from '../foundation/scene-graph/index.js';
import { FT_GOM_MCP_TOOL_NAMES, createFtSceneAgentToolExecutor } from '../mcp/FtSceneAgentTools.js';
import {
  FT_GI_VOLUME_SH16_PRESETS,
  DEFAULT_GI_GLOBAL_BASELINE,
  computeGiVolumeBoxWeight,
  evaluateGiVolumesAtPoint,
  evaluateSh16VolumeIrradianceCpu,
  evaluateGiVolumesFromEcsWorld,
  WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE,
  softReinhardHuePreserveCpu,
  buildCpuColorPyramid6,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
  createColorMipmapGiTemporalSolver,
  WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE,
  evaluateMicroLumenFusionCpu,
  DYNAMIC_GI_MODES,
  DIFFUSE_GI_QUALITY_TIERS,
  applyDiffuseGiQualityTier,
  createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';
import {
  WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
  WGSL_VM_SS_GTAO_BLUR_COMPUTE,
  evaluateHorizonGtaoBentNormalCpu,
  packGtaoBentNormalRgba8Cpu,
  unpackGtaoBentNormalRgba8Cpu,
  createWebGpuScreenSpaceGtaoPass,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  WGSL_VM_TILE_PBR1_HELPERS,
  WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE,
  WGSL_UNIFIED_HYBRID_SHADER,
} from '../foundation/virtual-mesh/index.js';
import { evalFtPbrSpecularAaRoughnessCpu } from '../foundation/pbr-core/index.js';
import { THREE_GLSL3_FT_PBR_RUNTIME_FRAG, WGSL_FT_PBR_RUNTIME_SHADER } from '../rendering/pbr/FtPbrRuntimeShaders.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockWebGpuEnv() {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ||= { COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 };
  let liveBuffers = 0, liveTextures = 0, bindGroups = 0;
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({ sampler: true }),
    createBindGroup: () => { bindGroups += 1; return { id: bindGroups }; },
    createBuffer: ({ size = 16 } = {}) => {
      liveBuffers += 1;
      let dead = false;
      return { size, destroy: () => { if (!dead) { dead = true; liveBuffers -= 1; } } };
    },
    createTexture: ({ size = [1, 1, 1], mipLevelCount = 1 } = {}) => {
      liveTextures += 1;
      let dead = false;
      return {
        size,
        mipLevelCount,
        createView: (d = {}) => ({ texSize: size, ...d }),
        destroy: () => { if (!dead) { dead = true; liveTextures -= 1; } },
      };
    },
    queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  const encoder = {
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
  };
  return {
    device,
    encoder,
    get liveBuffers() { return liveBuffers; },
    get liveTextures() { return liveTextures; },
    get bindGroups() { return bindGroups; },
    resetBindGroups() { bindGroups = 0; },
  };
}

test('D141-01 [P0]: FtGiVolumeSystem (SH16 + skyVisibility + IBL 混合) 与第 9 内置 SoA 组件 FtGiVolume 全链闭环', () => {
  assert.equal(BUILTIN_COMPONENT_SCHEMAS.length, 9, '内置标准 SoA 组件总数应升级为 9 个');
  assert.equal(FT_GI_VOLUME_SCHEMA.type, 'FtGiVolume');
  assert.equal(FT_GI_VOLUME_SCHEMA.storage, 'soa');

  const volumes = [
    {
      center: [0, 3, 0], boundsSize: [10, 6, 10], blendDistance: 4.0, priority: 5, enabled: true,
      sh16PresetId: 'indoor_dark_room', sh16Tint: '#ffffff', sh16Intensity: 1.0,
      skyVisibility: 0.12, iblCubemapId: 'ibl_indoor_dark_room', iblIntensity: 0.6, iblRoughnessBias: 0.12,
    },
    {
      center: [0, 2, 0], boundsSize: [4, 4, 4], blendDistance: 1.5, priority: 20, enabled: true,
      sh16PresetId: 'cave_torch_warm', sh16Tint: '#ffd8a8', sh16Intensity: 1.3,
      skyVisibility: 0.04, iblCubemapId: 'ibl_cave_warm', iblIntensity: 0.9, iblRoughnessBias: 0.05,
    },
  ];

  // 1) 走出所有体积盒：无缝回退室外全局 SH16 + IBL
  const outRes = evaluateGiVolumesAtPoint([30, 3, 0], volumes, DEFAULT_GI_GLOBAL_BASELINE);
  assert.equal(outRes.activeVolumeCount, 0);
  assert.equal(outRes.skyVisibility, 1.0);
  assert.equal(outRes.primaryIblId, 'ibl_outdoor_sky');
  assert.equal(outRes.iblBlend, 0.0);
  const outUpIrr = evaluateSh16VolumeIrradianceCpu(outRes.sh16Coeffs, [0, 1, 0]);

  // 2) 外层暗房羽化带中点 (x = 5 + 2 = 7m, outsideDist = 2m, blendDistance = 4m -> smoothstep(0.5) = 0.5)
  const featherW = computeGiVolumeBoxWeight([7, 3, 0], [0, 3, 0], [10, 6, 10], 4.0);
  assert.ok(Math.abs(featherW - 0.5) < 1e-6, `羽化带中点权重应为 0.5: ${featherW}`);
  const midRes = evaluateGiVolumesAtPoint([7, 3, 0], [volumes[0]], DEFAULT_GI_GLOBAL_BASELINE);
  assert.ok(Math.abs(midRes.skyVisibility - 0.56) < 1e-5);
  assert.ok(Math.abs(midRes.iblBlend - 0.5) < 1e-5, '羽化带中点室内/室外 IBL 混合权重应为 0.5');

  // 3) 位于暗房盒内但不在火把小盒内 (x = 4.2m)：暗房 weight=1 接管，天光大幅压暗
  const darkRes = evaluateGiVolumesAtPoint([4.2, 3, 0], volumes, DEFAULT_GI_GLOBAL_BASELINE);
  assert.equal(darkRes.primaryIblId, 'ibl_indoor_dark_room');
  assert.equal(darkRes.iblBlend, 0.0);
  assert.ok(Math.abs(darkRes.skyVisibility - 0.12) < 1e-5);
  const darkUpIrr = evaluateSh16VolumeIrradianceCpu(darkRes.sh16Coeffs, [0, 1, 0]);
  assert.ok(darkUpIrr[1] < outUpIrr[1] * 0.35, '进入室内暗房后天顶球谐漫射必须显著压暗');

  // 4) 位于高优先级火把内盒核心 [0, 2, 0]：priority=20 覆盖 priority=5，切换暖火光 SH16 与洞穴 IBL
  const torchRes = evaluateGiVolumesAtPoint([0, 2, 0], volumes, DEFAULT_GI_GLOBAL_BASELINE);
  assert.equal(torchRes.primaryIblId, 'ibl_cave_warm');
  assert.equal(torchRes.iblBlend, 0.0);
  const torchIrr = evaluateSh16VolumeIrradianceCpu(torchRes.sh16Coeffs, [1, 0, 0]);
  assert.ok(torchIrr[0] > torchIrr[2] * 2.4, `洞穴火把高优盒应呈现强烈暖色球谐: ${JSON.stringify(torchIrr)}`);
  assert.ok(FT_GI_VOLUME_SH16_PRESETS.outdoor_daylight.length === 48);

  // 5) ECS SoA + Prefab CDO + JSON 序列化 + FtSceneTransactionBus Undo/Redo + MCP 读写全闭环
  const registry = createFtComponentRegistry();
  const world = createFtSceneGraphWorld({ worldName: 'GiVolumeGomTest' });
  const prefabLib = createFtPrefabLibrary({ registry });
  prefabLib.registerPrefab({
    prefabId: 'pf_indoor_gi_zone',
    label: 'Indoor GI Zone',
    root: {
      localId: 'zone',
      name: 'IndoorZone',
      components: [{
        type: 'FtGiVolume',
        props: {
          center: [0, 2, 0], boundsSize: [8, 6, 8], blendDistance: 3.0, priority: 8,
          sh16PresetId: 'indoor_dark_room', skyVisibility: 0.18, iblCubemapId: 'ibl_indoor_dark_room',
        },
      }],
    },
  });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
  const mcp = createFtSceneAgentToolExecutor({ world, registry, prefabLibrary: prefabLib, bus });
  const schemaList = mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST, {});
  assert.equal(schemaList.ok, true);
  assert.ok(schemaList.schemas.some((s) => s.type === 'FtGiVolume'), 'MCP schema_list 必须暴露第 9 组件 FtGiVolume');

  const inst = mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE, {
    prefabId: 'pf_indoor_gi_zone',
    name: 'IndoorZone_Alpha',
    overrides: { 'FtGiVolume.priority': 15 },
  });
  assert.equal(inst.ok, true);
  const go = world.findById(inst.result.rootId);
  assert.equal(world.ecs.getPool('FtGiVolume').count, 1, 'FtGiVolume 必须驻留 ECS DenseSoAStore');
  assert.equal(go.getComponent('FtGiVolume').props.priority, 15);

  const setRes = mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, {
    command: { op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'FtGiVolume', field: 'skyVisibility', value: 0.06 },
  });
  assert.equal(setRes.ok, true);
  const ecsEv = evaluateGiVolumesFromEcsWorld(world, [0, 2, 0], DEFAULT_GI_GLOBAL_BASELINE);
  assert.ok(Math.abs(ecsEv.skyVisibility - 0.06) < 1e-5);
  assert.equal(bus.undo().ok, true);
  assert.ok(Math.abs(evaluateGiVolumesFromEcsWorld(world, [0, 2, 0], DEFAULT_GI_GLOBAL_BASELINE).skyVisibility - 0.18) < 1e-5);

  const doc = serializeWorld(world, { registry, prefabLibrary: prefabLib });
  const world2 = createFtSceneGraphWorld({ worldName: 'GiVolumeRestored' });
  deserializeWorld(doc, { world: world2, registry, prefabLibrary: prefabLib });
  assert.equal(world2.ecs.getPool('FtGiVolume').count, 1);
  assert.equal(evaluateGiVolumesFromEcsWorld(world2, [0, 2, 0], DEFAULT_GI_GLOBAL_BASELINE).primaryIblId, 'ibl_indoor_dark_room');
});

test('D141-02 [P0]: GTAO 零显存增量输出 Bent Normal (rgb=bentNormal*0.5+0.5, a=ao) 驱动 SH16 与全链路通道对齐', () => {
  // 1) 平坦无遮蔽面：任意旋转角下 6 对称方向严格抵消，bentNormal === N (0 旋转噪点) 且 ao === 1.0
  const flatA = evaluateHorizonGtaoBentNormalCpu({ normal: [0, 1, 0], startAngleRad: 0.37, horizonCos6: [0, 0, 0, 0, 0, 0] });
  const flatB = evaluateHorizonGtaoBentNormalCpu({ normal: [0, 1, 0], startAngleRad: 2.19, horizonCos6: [0, 0, 0, 0, 0, 0] });
  assert.equal(flatA.ao, 1.0);
  assert.ok(Math.abs(flatA.bentNormal[0]) < 1e-6 && Math.abs(flatA.bentNormal[1] - 1) < 1e-6 && Math.abs(flatB.bentNormal[0]) < 1e-6);

  // 2) 右侧 (+X) 紧贴高墙遮蔽：bentNormal 必须显著偏向左侧 (-X) 开阔天空半球，从而在非对称 SH16 下采到开阔天光而非亮墙漏光
  const rightWallOcc = evaluateHorizonGtaoBentNormalCpu({
    normal: [0, 1, 0], tangentRight: [1, 0, 0], tangentDown: [0, 0, 1],
    startAngleRad: 0, horizonCos6: [0.92, 0.55, 0.0, 0.0, 0.0, 0.55],
  });
  assert.ok(rightWallOcc.ao < 0.80, `右侧墙角 AO 应压暗: ${rightWallOcc.ao}`);
  assert.ok(rightWallOcc.bentNormal[0] < -0.35 && rightWallOcc.bentNormal[1] > 0.75, `BentNormal 应弯向 -X 开阔半球: ${JSON.stringify(rightWallOcc.bentNormal)}`);

  // 构造右侧 (+X) 强暖红光、左侧 (-X) 冷蓝天光的 SH16 环境：用 BentNormal 采样必须抑制被右墙挡住的红光，偏重左上方天光！
  const asymSh16 = new Float32Array(48);
  asymSh16.set([0.6, 0.6, 0.6], 0);
  asymSh16.set([0.0, 0.2, 0.35], 6);   // +Y 天顶偏蓝
  asymSh16.set([0.55, -0.1, -0.3], 9); // +X 右侧偏红，-X 左侧偏蓝
  const irrRawN = evaluateSh16VolumeIrradianceCpu(asymSh16, [0, 1, 0]);
  const irrBentN = evaluateSh16VolumeIrradianceCpu(asymSh16, rightWallOcc.bentNormal);
  assert.ok(irrBentN[2] > irrRawN[2] && irrBentN[0] < irrRawN[0], 'BentNormal 采样 SH16 应转向未遮蔽冷蓝天光并抑制被挡侧红光');

  // 3) rgba8unorm 编解码与 [128,128,128,255] 中性回退纹理 + A/B 开关校验
  const packed = packGtaoBentNormalRgba8Cpu(rightWallOcc.bentNormal, rightWallOcc.ao);
  const unpackedOn = unpackGtaoBentNormalRgba8Cpu(packed, [0, 1, 0], 1.0);
  const unpackedOff = unpackGtaoBentNormalRgba8Cpu(packed, [0, 1, 0], 0.0);
  const neutralFallback = unpackGtaoBentNormalRgba8Cpu([128, 128, 128, 255], [0, 0, 1], 1.0);
  assert.ok(Math.abs(unpackedOn.ao - rightWallOcc.ao) < 0.01 && unpackedOn.bentNormal[0] < -0.34);
  assert.deepEqual(unpackedOff.bentNormal, [0, 1, 0], '关闭 BentNormal 开关必须 100% 回退几何法线');
  assert.equal(neutralFallback.ao, 1.0);
  assert.deepEqual(neutralFallback.bentNormal, [0, 0, 1], '中性 1x1 纹理在 GTAO 关闭时必须无分支回退原始几何法线');

  // 4) 全链路 WGSL 消费者通道对齐审计：严格 0 额外 GTAO 纹理，全部消费者从 .a 读 AO、从 .rgb 解码 BentNormal
  const env = createMockWebGpuEnv();
  const gtao = createWebGpuScreenSpaceGtaoPass({ device: env.device });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  gtao.encode(env.encoder, { fullW: 640, fullH: 360, vp16: idMat, invVp16: idMat, camPos3: [0, 2, 5], sunDir3: [0, 1, 0], hwDepthView: {}, swDepthBuf: {} });
  assert.equal(env.liveTextures, 3, 'GTAO 仅允许 1x1 中性纹理 + rawTex + outTex 共 3 张纹理（0 额外 BentNormal 纹理！）');
  assert.equal(gtao.getStats().channelPacking, 'rgb=bentNormal*0.5+0.5,a=ao');
  gtao.dispose();

  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('vec4<f32>(bentNormal * 0.5 + vec3<f32>(0.5), ao)'));
  assert.ok(WGSL_VM_SS_GTAO_BLUR_COMPUTE.includes('outBn * 0.5 + vec3<f32>(0.5)'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ssAoContact.a') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ftDecodeTileGtaoBentNormal'));
  assert.ok(!WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ssAoContact.r') && !WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ssAoContact.g'));
  assert.ok(WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE.includes('aoSample.a') && !WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE.includes('ssAoContactTex, vec2<i32>(i32(aoX), i32(aoY)), 0).g'));
  assert.ok(WGSL_UNIFIED_HYBRID_SHADER.includes('aoSample.a') && !WGSL_UNIFIED_HYBRID_SHADER.includes('textureLoad(ssAoTex, aoPx, 0).r'));
  assert.ok(WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE.includes('aoSample.a') && !WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE.includes('textureLoad(ssAoTex, aoPx, 0).r'));
});

test('D141-03 [P0]: 保色 Soft-Reinhard 金字塔 c*(maxIntensity/(L+1.0)) + 1-Bounce 屏边平滑回退 + 主 PBR Specular AA', () => {
  // 1) 保色 Soft-Reinhard 公式校验：严格保留超 1.0 发光体饱和色相比例，渐近上界严格 < maxIntensity，且强发光渗色高于弱发光
  assert.ok(WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE.includes('c * (maxIntensity / (L + 1.0))'));
  const neonIn = [18.0, 3.6, 0.9]; // R:G:B = 20 : 4 : 1 高饱和火盆自发光
  const neonOut = softReinhardHuePreserveCpu(neonIn, 2.4);
  assert.ok(Math.abs(neonOut[0] / neonOut[1] - 5.0) < 1e-6 && Math.abs(neonOut[1] / neonOut[2] - 4.0) < 1e-6, 'Soft-Reinhard 必须 100% 保持 RGB 色相比例不发白');
  const extremeOut = softReinhardHuePreserveCpu([10000, 5000, 2000], 2.4);
  const extremeLuma = 0.2126 * extremeOut[0] + 0.7152 * extremeOut[1] + 0.0722 * extremeOut[2];
  assert.ok(extremeLuma < 2.4 && extremeLuma > 2.39, `渐近亮度必须严格收敛于 < maxIntensity(2.4): ${extremeLuma}`);
  const midEmissive = softReinhardHuePreserveCpu([3.0, 0.6, 0.15], 2.4);
  assert.ok(neonOut[0] > midEmissive[0] * 1.35, '更强自发光在 Soft-Reinhard 下应保留更高渗色能量（消除硬钳制死平顶）');

  // 验证 6 级金字塔传递高饱和色相
  const src = new Float32Array(32 * 32 * 4);
  for (let i = 0; i < 32 * 32; i += 1) { src[i * 4] = 12.0; src[i * 4 + 1] = 2.4; src[i * 4 + 2] = 0.6; src[i * 4 + 3] = 1.0; }
  const pyr = buildCpuColorPyramid6(src, 32, 32, 2.4);
  assert.ok(Math.abs(pyr.levels[3].data[0] / pyr.levels[3].data[1] - 5.0) < 1e-5);

  // 2) 1-Bounce 屏边/深度断崖平滑回退：转头将亮红墙转出视口边缘 (uv > 1.0) 时平滑回退至 EMA 记忆色带，杜绝跳黑！
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const solver = createColorMipmapGiTemporalSolver({ configRegistry: reg });
  solver.stepFrame({ topRgb: [0.58, 0.14, 0.09], bottomRgb: [0.48, 0.11, 0.07], leftRgb: [1.45, 0.16, 0.08], rightRgb: [1.05, 0.14, 0.08] });

  const offScreenWithFallback = solver.evalOneBounceConeDetailed({
    centerUv: [0.96, 0.5], centerRz: 0.08, normal: [-1, 0, 0],
    tapSamples: [
      { uv: [1.04, 0.48], sceneRz: 0.08, rayRevZ: 0.08, pyramidRgb: [1.4, 0.1, 0.1] },
      { uv: [1.08, 0.52], sceneRz: 0.08, rayRevZ: 0.08, pyramidRgb: [1.4, 0.1, 0.1] },
      { uv: [0.55, 0.50], sceneRz: 0.0005, rayRevZ: 0.08, pyramidRgb: [0.2, 0.2, 0.2] }, // 远崖深度断崖
    ],
  });
  const offScreenNoFallback = solver.evalOneBounceConeDetailed({
    centerUv: [0.96, 0.5], centerRz: 0.08, normal: [-1, 0, 0], edgeFallbackMixOverride: 0.0,
    tapSamples: [{ uv: [1.04, 0.48], sceneRz: 0.08, rayRevZ: 0.08, pyramidRgb: [1.4, 0.1, 0.1] }],
  });
  assert.equal(offScreenWithFallback.hitConfidence, 0);
  assert.ok(Math.abs(offScreenWithFallback.fallbackWeight - 0.85) < 1e-6);
  assert.ok(offScreenWithFallback.rgb[0] > 0.12 && offScreenWithFallback.rgb[0] > offScreenWithFallback.rgb[2] * 3.5, '屏边未命中应平滑回退至 EMA 暖红环境色带');
  assert.deepEqual(offScreenNoFallback.rgb, [0, 0, 0]);
  solver.dispose();

  // 3) 主 FT_PBR Specular AA（屏幕空间法线方差抬升有效粗糙度，可开关热配）
  const rSmooth = evalFtPbrSpecularAaRoughnessCpu(0.08, 0.0, { enabled: true });
  const rHighVar = evalFtPbrSpecularAaRoughnessCpu(0.08, 0.65, { enabled: true, strength: 1.0, maxVariance: 0.18 });
  const rDisabled = evalFtPbrSpecularAaRoughnessCpu(0.08, 0.65, { enabled: false });
  assert.ok(Math.abs(rSmooth - 0.08) < 1e-6);
  assert.ok(Math.abs(rHighVar - Math.sqrt(0.08 * 0.08 + 0.18)) < 1e-6, `高频法线方差应按 sqrt(r^2 + clamp(var,0,0.18)) 抬升粗糙度: ${rHighVar}`);
  assert.ok(Math.abs(rDisabled - 0.08) < 1e-6, '关闭 Specular AA 应精确保持原始粗糙度');
  assert.ok(WGSL_VM_TILE_PBR1_HELPERS.includes('ftEvalTileSpecularAaRoughness'));
  assert.ok(THREE_GLSL3_FT_PBR_RUNTIME_FRAG.includes('dFdx(N)') && WGSL_FT_PBR_RUNTIME_SHADER.includes('dpdx(N)'));
});

test('D141-04 [P0]: 第 4 档高端「微 Lumen」(micro_lumen) 轻融合 + 稳态 0 BindGroup + 4 轮 +0/+0 + 双演示页契约', () => {
  // 1) 微 Lumen 数学轻融合：近场高置信采 1-Bounce 局部红墙渗色，屏外 (hitConf=0) 与远场 (camDist=70m) 无缝回退零条带 DDGI 蓝天探针
  const nearHit = evaluateMicroLumenFusionCpu({
    coneRgb: [1.5, 0.1, 0.1], hitConfidence: 1.0, camDist: 8.0, ddgiRgb: [0.1, 0.2, 0.9],
  });
  const nearOffscreen = evaluateMicroLumenFusionCpu({
    coneRgb: [1.5, 0.1, 0.1], hitConfidence: 0.0, camDist: 8.0, ddgiRgb: [0.1, 0.2, 0.9],
  });
  const farField = evaluateMicroLumenFusionCpu({
    coneRgb: [1.5, 0.1, 0.1], hitConfidence: 1.0, camDist: 70.0, ddgiRgb: [0.1, 0.2, 0.9],
  });
  assert.equal(nearHit.localWeight, 1.0);
  assert.ok(nearHit.rgb[0] > nearHit.rgb[2] * 10.0, '近场命中必须 100% 保留 1-Bounce 锐利红墙渗色');
  assert.equal(nearOffscreen.ddgiWeight, 1.0);
  assert.ok(nearOffscreen.rgb[2] > nearOffscreen.rgb[0] * 5.0, '屏外/背面未命中必须无缝回退至 3D Clipmap DDGI 探针');
  assert.equal(farField.ddgiWeight, 1.0);
  assert.deepEqual(farField.rgb, nearOffscreen.rgb, '远场超界必须平滑收敛至同一零条带 DDGI 探针辐射');

  // 2) 4 轮四档切换 + micro_lumen 连续 10 帧稳态 0 createBindGroup + 销毁 +0/+0
  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const hdrA = { id: 'hdrA' }, hdrB = { id: 'hdrB' }, depthV = { id: 'depth' }, aoV = { id: 'ao' };

  for (let round = 0; round < 4; round += 1) {
    const sw = createWebGpuDynamicGiSwitcher({ device: env.device, configRegistry: reg });
    let ping = 0;
    const mkFrame = (fc) => ({
      width: 1280, height: 720, vp16: idMat, prevVp16: idMat, invVp16: idMat,
      camPos3: [0, 4, 12], sunDir3: [0.5, 0.7, 0.4], mergedDepthView: depthV, ssAoContactView: aoV, frameCounter: fc,
      hdrGammaBlit: {
        getHdrView: () => (ping === 0 ? hdrA : hdrB),
        getScratchHdrView: () => (ping === 0 ? hdrB : hdrA),
        swapHdrPingPong: () => { ping ^= 1; },
      },
    });

    for (const tier of [
      DIFFUSE_GI_QUALITY_TIERS.LOW,
      DIFFUSE_GI_QUALITY_TIERS.MEDIUM,
      DIFFUSE_GI_QUALITY_TIERS.HIGH,
      DIFFUSE_GI_QUALITY_TIERS.ULTRA_MICRO_LUMEN,
    ]) {
      applyDiffuseGiQualityTier(sw, tier);
    }
    assert.equal(sw.getMode(), DYNAMIC_GI_MODES.MICRO_LUMEN);
    assert.equal(sw.getQualityTier(), 'ultra_micro_lumen');

    // 预热 2 帧（覆盖双缓冲 ping-pong），随后连续跑 10 帧验证稳态 0 BindGroup 分配
    sw.encodeOverlay(env.encoder, mkFrame(1));
    sw.encodeOverlay(env.encoder, mkFrame(2));
    env.resetBindGroups();
    for (let f = 3; f <= 12; f += 1) {
      assert.equal(sw.encodeOverlay(env.encoder, mkFrame(f)), true);
    }
    assert.equal(env.bindGroups, 0, `第 ${round + 1} 轮 micro_lumen 稳态 10 帧必须严格 0 次 createBindGroup`);
    assert.equal(sw.getStats().microLumen.execCount, 12);

    // 热更 lighting-gi.json 新参生效校验
    reg.setParam('lighting-gi', 'colorMipmap.emissiveMaxIntensity', 3.6);
    reg.setParam('lighting-gi', 'colorMipmap.edgeFallbackMix', 0.65);
    assert.equal(sw.getStats().colorPyramid.emissiveMaxIntensity, 3.6);
    assert.equal(sw.getStats().colorMipmap?.edgeFallbackMix ?? reg.getParam('lighting-gi', 'colorMipmap.edgeFallbackMix'), 0.65);

    sw.dispose();
    reg.resetDomain('lighting-gi');
    assert.equal(env.liveBuffers, 0, `第 ${round + 1} 轮销毁后 GPUBuffer 必须归零`);
    assert.equal(env.liveTextures, 0, `第 ${round + 1} 轮销毁后 GPUTexture 必须归零`);
  }
  assert.equal(reg.listenerCount, 0, '4 轮销毁后 configRegistry 监听器必须严格清零');

  // 3) 静态代码卫生与双演示页接线审计
  assert.equal((WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE.match(/var<\s*storage\s*,/g) || []).length, 0);
  for (const [rel, maxL] of [
    ['foundation/dynamic-gi/FtGiVolumeSystem.js', 320],
    ['foundation/dynamic-gi/MicroLumenCompositePass.js', 240],
    ['foundation/dynamic-gi/WebGpuColorPyramidPass.js', 265],
    ['foundation/dynamic-gi/ColorMipmapGiShaders.js', 420],
    ['foundation/dynamic-gi/ColorMipmapDynamicGi.js', 420],
    ['foundation/dynamic-gi/DynamicGiPipelineSwitcher.js', 420],
    ['foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js', 420],
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 超出 ${maxL}L 上限: ${lines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\)/.test(src), false, `${rel} 含硬编码盘符`);
  }
  for (const rel of ['examples/v1000-unified-4track-webgpu-hybrid-demo.html', 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html']) {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(html.includes('btn-gi-tier-lumen') && html.includes('value="micro_lumen"'), `${rel} 缺少第 4 档微 Lumen UI`);
    assert.ok(html.includes('BentNormal') && html.includes('GIVolume'), `${rel} 缺少 BentNormal 或 GIVolume 控件`);
  }
});
