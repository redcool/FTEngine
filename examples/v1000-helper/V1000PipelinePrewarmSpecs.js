// V1000PipelinePrewarmSpecs.js — v1000 四轨统一 WebGPU 异步管线预热清单（零 DOM / 零 Three / <=160L）。
// 将全部重型 Compute 与 Render WGSL 管线规格集中声明，供 V1000AsyncBootToolkit 分波次调用 createComputePipelineAsync / createRenderPipelineAsync 预热，彻底消除冷启主线程 2~3s 冻结。

import {
  WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
  WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_SHADOW_VERT,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE,
  WGSL_SW_RASTER_CLEAR_COMPUTE,
  WGSL_SW_RASTER_DEPTH_COMPUTE,
  WGSL_SW_RASTER_VIS_COMPUTE,
  WGSL_VIRTUAL_MESH_IMPOSTOR_PASS,
  WGSL_HDR_TO_GAMMA_PASS,
  WGSL_GAMMA_TO_BACKBUFFER_BLIT,
  WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE,
  WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE,
  WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE,
  WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE,
  WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
  WGSL_VM_SS_GTAO_BLUR_COMPUTE,
  WGSL_VM_TILE_LIGHT_CULL_COMPUTE,
  WGSL_VM_WATER_PINGPONG_COMPUTE,
  WGSL_VM_VIS_PICK_COMPUTE,
  WGSL_FT_TSR_RECONSTRUCT_COMPUTE,
  WGSL_FT_FRAMEGEN_COMPUTE,
  WGSL_UNIFIED_HYBRID_SHADER,
  WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER,
} from '../../foundation/virtual-mesh/index.js';
import { WGSL_WEBGPU_INSTANCE_CULL_COMPUTE } from '../../foundation/ft-instance/index.js';
import { WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE } from '../../foundation/atmosphere/index.js';
import { WGSL_HIZ_DEPTH_TO_R32_COMPUTE, WGSL_HIZ_DOWNSAMPLE_COMPUTE, WGSL_HIZ_CLEAR_COMPUTE } from '../../foundation/gpu-hiz/index.js';

/** 构建 v1000 冷启所需的全部 Compute + Render 异步管线预热规格。 */
export function buildV1000PipelinePrewarmSpecs({ canvasFormat = 'bgra8unorm', hdrFormat = 'rgba16float' } = {}) {
  const S = globalThis.GPUShaderStage || { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  const hybridBglEntries = [
    { binding: 0, visibility: S.VERTEX | S.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: 1, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 2, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 3, visibility: S.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    { binding: 4, visibility: S.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    { binding: 5, visibility: S.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    { binding: 6, visibility: S.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    { binding: 7, visibility: S.FRAGMENT, texture: { sampleType: 'uint' } },
    { binding: 8, visibility: S.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
    { binding: 9, visibility: S.FRAGMENT, sampler: { type: 'comparison' } },
  ];
  const localShadowBglEntries = [
    { binding: 0, visibility: S.VERTEX, buffer: { type: 'uniform' } },
    { binding: 1, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 2, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } },
  ];
  const instVbl = [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] }];
  const staticVbl = [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }];

  const computeAuto = [
    ['vm_tile_resolve', WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE],
    ['vm_inst_cull', WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE],
    ['vm_dag_cull', WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE],
    ['vm_hiz_phase2', WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE],
    ['vm_chunk_cull', WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE],
    ['vm_chunk_inst', WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE],
    ['vm_bvh8', WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE],
    ['vm_sw_clear', WGSL_SW_RASTER_CLEAR_COMPUTE],
    ['vm_sw_depth', WGSL_SW_RASTER_DEPTH_COMPUTE],
    ['vm_sw_vis', WGSL_SW_RASTER_VIS_COMPUTE],
    ['vm_shadow_cull', WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE],
    ['vm_csm_min0', WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE],
    ['vm_csm_min1', WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE],
    ['vm_ss_shadow', WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE],
    ['vm_ss_shadow_blur', WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE],
    ['vm_gtao', WGSL_VM_SS_GTAO_CONTACT_COMPUTE],
    ['vm_gtao_blur', WGSL_VM_SS_GTAO_BLUR_COMPUTE],
    ['vm_tile_lights', WGSL_VM_TILE_LIGHT_CULL_COMPUTE],
    ['vm_water', WGSL_VM_WATER_PINGPONG_COMPUTE],
    ['vm_pick', WGSL_VM_VIS_PICK_COMPUTE],
    ['vm_tsr', WGSL_FT_TSR_RECONSTRUCT_COMPUTE],
    ['vm_framegen', WGSL_FT_FRAMEGEN_COMPUTE],
    ['ft_inst_cull', WGSL_WEBGPU_INSTANCE_CULL_COMPUTE],
    ['atmo_comp', WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE],
    ['hiz_depth', WGSL_HIZ_DEPTH_TO_R32_COMPUTE],
    ['hiz_down', WGSL_HIZ_DOWNSAMPLE_COMPUTE],
    ['hiz_clear', WGSL_HIZ_CLEAR_COMPUTE],
  ].map(([label, code]) => ({ kind: 'compute', label, code, entryPoint: 'main' }));

  const renderSpecs = [
    {
      kind: 'render', label: 'vm_visbuffer',
      vertCode: WGSL_VIRTUAL_MESH_VISBUFFER_VERT, vertEntry: 'main',
      fragCode: WGSL_VIRTUAL_MESH_VISBUFFER_FRAG, fragEntry: 'main',
      targets: [{ format: 'r32uint' }],
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    },
    {
      kind: 'render', label: 'vm_csm_depth',
      vertCode: WGSL_VIRTUAL_MESH_SHADOW_VERT, vertEntry: 'main',
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.85 },
    },
    {
      kind: 'render', label: 'vm_impostor',
      vertCode: WGSL_VIRTUAL_MESH_IMPOSTOR_PASS, vertEntry: 'vsMain',
      fragCode: WGSL_VIRTUAL_MESH_IMPOSTOR_PASS, fragEntry: 'fsMain',
      targets: [{ format: hdrFormat }],
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    },
    {
      kind: 'render', label: 'hdr_to_gamma',
      vertCode: WGSL_HDR_TO_GAMMA_PASS, vertEntry: 'vsMain',
      fragCode: WGSL_HDR_TO_GAMMA_PASS, fragEntry: 'fsMain',
      targets: [{ format: 'rgba8unorm' }],
      primitive: { topology: 'triangle-list' },
    },
    {
      kind: 'render', label: 'gamma_blit',
      vertCode: WGSL_GAMMA_TO_BACKBUFFER_BLIT, vertEntry: 'vsMain',
      fragCode: WGSL_GAMMA_TO_BACKBUFFER_BLIT, fragEntry: 'fsMain',
      targets: [{ format: canvasFormat }],
      primitive: { topology: 'triangle-list' },
    },
    ...([['vsInstanced', instVbl, 'hybrid_inst'], ['vsStaticOrSingle', staticVbl, 'hybrid_static']].flatMap(([entry, buffers, tag]) => [
      {
        kind: 'render', label: `${tag}_depth`, bglEntries: hybridBglEntries,
        vertCode: WGSL_UNIFIED_HYBRID_SHADER, vertEntry: entry, buffers,
        fragCode: WGSL_UNIFIED_HYBRID_SHADER, fragEntry: 'fsDepthOnly', targets: [],
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      },
      {
        kind: 'render', label: `${tag}_shade`, bglEntries: hybridBglEntries,
        vertCode: WGSL_UNIFIED_HYBRID_SHADER, vertEntry: entry, buffers,
        fragCode: WGSL_UNIFIED_HYBRID_SHADER, fragEntry: 'fsShade', targets: [{ format: hdrFormat }],
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
      },
    ])),
    ...([['vsInstLocalShadow', instVbl, 'hybrid_ls_inst'], ['vsBatchLocalShadow', staticVbl, 'hybrid_ls_batch']].map(([entry, buffers, label]) => ({
      kind: 'render', label, bglEntries: localShadowBglEntries,
      vertCode: WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER, vertEntry: entry, buffers,
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
    }))),
  ];

  return [...computeAuto, ...renderSpecs];
}
