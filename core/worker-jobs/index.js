// index.js — FTEngine L1 core/worker-jobs/ 零拷贝作业通道与内置计算核纯向下导出入口（FTEngine v0.4.0.0 · 严格 0 向上重导出）。

export {
  DEFAULT_MAX_SINGLE_POOL_BYTES,
  DEFAULT_MAX_TOTAL_POOL_BYTES,
  assertOwnedZeroCopyView,
  createZeroCopyJobChannel,
} from './ZeroCopyJobChannel.js';
export {
  BUILTIN_COMPUTE_KERNELS,
  runKtx2WholeDecodeKernel,
  runFlowFieldSectorKernel,
} from './BuiltinComputeKernels.js';
export {
  SPATIAL_AND_CULLING_KERNELS,
  runSahBvhBuildKernel,
  runTerrainChunkKernel,
  runCloudNoise64Kernel,
  runSoftwareOcclusionCullKernel,
} from './SpatialAndCullingKernels.js';
export {
  XPBD_SOA_STRIDE_FLOATS,
  XPBD_SOA_STRIDE_BYTES,
  XPBD_FORCE_MODES,
  XPBD_PARTICLE_MODE_FLAGS,
  WGSL_XPBD_ZERO_COPY_STEP_COMPUTE,
  XPBD_PARTICLE_KERNELS,
  runXpbdParticleStepKernel,
} from './XpbdParticleKernels.js';
export {
  XPBD_EXECUTION_TRACKS,
  writeXpbdPositionsToInstancedMatrices,
  createXpbdZeroCopyChannel,
} from './XpbdZeroCopyChannel.js';
export {
  KTX2_MAGIC_BYTES,
  KTX2_HEADER_BYTES,
  KTX2_VK_FORMATS,
  resolveAstcBlockFromVkFormat,
  inflateRawSync,
  inflateZlibSync,
  unpackKtx2LevelPayload,
  parseKtx2HeaderAndMetadata,
  evaluateKtx2SourceFormatGuard,
} from './Ktx2BinaryCodec.js';
