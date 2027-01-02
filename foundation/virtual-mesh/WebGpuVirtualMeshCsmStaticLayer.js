// WebGpuVirtualMeshCsmStaticLayer.js — 主太阳 CSM 静态缓存层与动静双层调度规划器（L0 零 ../ 零 DOM · <=200L）。
// 职责：
//   1. 管理 staticCsmTex（仅光栅 STATIC_ONLY 实例）与 Dawn 合规全屏深度复制着色器（规避 depth32float copyTextureToTexture 限制）；
//   2. 提供纯确定性级联调度规划函数 planCsmCascadeActions，精准区分静态重建 / 仅动态叠加 / 全休眠零开销三种路径。

/** Dawn 合规全屏深度拷贝着色器（将 staticCsmTex[c] 精确复制到 csmTex[c]，0 StorageBuffer）。 */
export const WGSL_CSM_STATIC_DEPTH_COPY_SHADER = /* wgsl */ `
@group(0) @binding(0) var srcStaticCsmLayer : texture_depth_2d;

@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vid], 1.0, 1.0);
}

@fragment
fn fs_main(@builtin(position) fc : vec4<f32>) -> @builtin(frag_depth) f32 {
  return textureLoad(srcStaticCsmLayer, vec2<i32>(fc.xy), 0);
}
`;

export const CSM_CASCADE_ACTIONS = Object.freeze({
  SKIP: 'skip',
  REBUILD_STATIC_AND_DYNAMIC: 'rebuild_static_and_dynamic',
  DYNAMIC_ONLY: 'dynamic_only',
  RENDER_ALL: 'render_all',
});

/**
 * 纯函数规划 3 个 CSM 级联在本帧的执行策略：
 *   - 动静分离开启：静态未失效且太阳/对齐未变时严格 0 静态重绘；仅动态变化时走 dynamic_only；全静止时全跳过（0 Shadow DC）！
 *   - 动静分离关闭：回退为兼容单层整帧光栅化（保留原有缓存跳过逻辑）。
 */
export function planCsmCascadeActions({
  cascadeCount = 3,
  staticCacheOn = true,
  staticSplitOn = true,
  timeSlicingOn = true,
  forceAll = false,
  sunChanged = false,
  needAll = false,
  anyDynamic = false,
  dynamicDirty = false,
  csmFrame = 1,
  snappedOrigins,
  cachedSnappedOrigins,
  staticLayerValid,
}) {
  const actions = new Array(cascadeCount);
  for (let c = 0; c < cascadeCount; c += 1) {
    const co = cachedSnappedOrigins[c];
    const no = snappedOrigins[c];
    const sameSnap = co[0] === no[0] && co[1] === no[1] && co[2] === no[2];
    const timeSliceDue = c === 0 || needAll || dynamicDirty || !timeSlicingOn || (csmFrame % (c === 1 ? 2 : 4) === 0);

    if (!staticSplitOn) {
      const canReuse = staticCacheOn && !forceAll && !sunChanged && !anyDynamic && Boolean(staticLayerValid[c]) && sameSnap;
      actions[c] = canReuse ? CSM_CASCADE_ACTIONS.SKIP : ((timeSliceDue || !sameSnap || !staticLayerValid[c]) ? CSM_CASCADE_ACTIONS.RENDER_ALL : CSM_CASCADE_ACTIONS.SKIP);
      continue;
    }

    const staticNeedsRebuild = forceAll || sunChanged || !staticCacheOn || !sameSnap || !staticLayerValid[c];
    if (staticNeedsRebuild) {
      actions[c] = CSM_CASCADE_ACTIONS.REBUILD_STATIC_AND_DYNAMIC;
    } else if (anyDynamic) {
      actions[c] = timeSliceDue ? CSM_CASCADE_ACTIONS.DYNAMIC_ONLY : CSM_CASCADE_ACTIONS.SKIP;
    } else {
      // 静态未变且本帧无任何动态体移动或脏标 -> 拷贝与动态 Pass 全部跳过（休眠零 Shadow DrawCall）
      actions[c] = CSM_CASCADE_ACTIONS.SKIP;
    }
  }
  return actions;
}

/** 创建主太阳 CSM 静态缓存纹理（depth32float × 3 层）与全屏深度复制管线（稳态 0 BindGroup 创建）。 */
export function createCsmStaticLayerResources({ device, safeSize, cascadeCount = 3 }) {
  const texUsage = (globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04);
  const staticCsmTex = device.createTexture({
    size: [safeSize, safeSize, cascadeCount],
    format: 'depth32float',
    usage: texUsage,
  });
  const staticLayerViews = Array.from({ length: cascadeCount }, (_, layer) =>
    staticCsmTex.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1 })
  );

  const copyMod = device.createShaderModule({ code: WGSL_CSM_STATIC_DEPTH_COPY_SHADER });
  const copyDepthPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: copyMod, entryPoint: 'vs_main' },
    fragment: { module: copyMod, entryPoint: 'fs_main', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });

  const copyBindGroups = staticLayerViews.map((view) =>
    device.createBindGroup({
      layout: copyDepthPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: view }],
    })
  );

  let copyPassCount = 0;
  let disposed = false;

  /** 将静态缓存层 staticCsmTex[c] 精确写入对外合成层 csmTex[c]，为后续 DYNAMIC_ONLY loadOp:'load' 叠加做好底图。 */
  function encodeCopyStaticToComposite(encoder, cascadeIdx, compositeLayerView) {
    if (disposed) return;
    const pass = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: compositeLayerView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pass.setPipeline(copyDepthPipeline);
    pass.setBindGroup(0, copyBindGroups[cascadeIdx]);
    pass.draw(3, 1, 0, 0);
    pass.end();
    copyPassCount += 1;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    staticCsmTex?.destroy?.();
  }

  return {
    staticCsmTex,
    staticLayerViews,
    copyDepthPipeline,
    encodeCopyStaticToComposite,
    get copyPassCount() { return copyPassCount; },
    dispose,
  };
}
