// FtCommandBuffer.js — 轻量双后端 CommandBuffer / RenderGraph 编码工具封装（对应 PowerUtilities CommandBufferEx + Unity 6000 Builder，L0 foundation/render-pipeline · <=185L）。
// 零 Three.js / 零 DOM 依赖：
//   - 对上层 SFC Pass 屏蔽底层 WebGPU GPUCommandEncoder 与 WebGL2 录制细节，提供统一的 setRenderTarget / dispatchCompute / drawInstanced / blitToTarget 原语；
//   - 自动对接 FtRenderTargetBlackboard 命名目标解析、HDR A/B 自动乒乓及每帧 DrawCall/Dispatch 统计。

import { FT_RT_KEYS } from './FtRenderTargetBlackboard.js';

/** 创建单帧轻量命令缓冲封装（每帧 reset 复用，零热路径 GC）。 */
export function createFtCommandBuffer({
  backend = 'webgpu',
  blackboard,
  encoder = null,
  glContext = null,
  blitHandler = null,
} = {}) {
  let activeEncoder = encoder;
  let activeGl = glContext;
  let activeBackend = backend;
  let drawCalls = 0, computeDispatches = 0, blits = 0;
  const recordedCommands = [];
  let recordTrace = false;

  /** 每帧开始时绑定本帧原生编码器并清零统计计数（零 GC 复用）。 */
  function beginFrame({ encoder: enc = null, glContext: gl = null, backend: b = activeBackend, trace = false } = {}) {
    activeEncoder = enc;
    activeGl = gl;
    activeBackend = b;
    recordTrace = Boolean(trace);
    drawCalls = 0;
    computeDispatches = 0;
    blits = 0;
    recordedCommands.length = 0;
  }

  /** 设置当前活跃颜色与深度目标并登记到黑板（供后续 Pass 恢复或连续合写）。 */
  function setRenderTarget(colorNames, depthName = null, clearOptions = null) {
    const colors = Array.isArray(colorNames) ? colorNames : (colorNames ? [colorNames] : [FT_RT_KEYS.CAMERA_COLOR_TEXTURE]);
    blackboard?.recordBoundTargets(colors, depthName);
    if (recordTrace) recordedCommands.push({ op: 'setRenderTarget', colors, depthName, clearOptions });
    return {
      colorViews: colors.map((n) => blackboard?.getTargetView(n) || null),
      depthView: depthName ? (blackboard?.getTargetView(depthName) || null) : null,
    };
  }

  /** 执行单次 WebGPU Compute Dispatch（带可选 Timestamp 埋点与计数统计）。 */
  function dispatchCompute({ pipeline, bindGroup, wgX = 1, wgY = 1, wgZ = 1, timestampWrites = null, label = '' } = {}) {
    computeDispatches += 1;
    if (recordTrace) recordedCommands.push({ op: 'dispatchCompute', label, wg: [wgX, wgY, wgZ] });
    if (!activeEncoder || typeof activeEncoder.beginComputePass !== 'function' || !pipeline || !bindGroup) return false;
    const pass = activeEncoder.beginComputePass(timestampWrites ? { timestampWrites } : undefined);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.max(1, wgX | 0), Math.max(1, wgY | 0), Math.max(1, wgZ | 0));
    pass.end();
    return true;
  }

  /** 执行单次 Instanced Render Pass（自动从黑板解析当前颜色/深度靶）。 */
  function drawInstanced({
    pipeline,
    bindGroup,
    vertexCount = 3,
    instanceCount = 1,
    colorTargetName = FT_RT_KEYS.CAMERA_COLOR_TEXTURE,
    depthTargetName = null,
    loadOp = 'load',
    storeOp = 'store',
    clearValue = { r: 0, g: 0, b: 0, a: 1 },
    label = '',
  } = {}) {
    if (instanceCount <= 0) return false;
    drawCalls += 1;
    if (recordTrace) recordedCommands.push({ op: 'drawInstanced', label, vertexCount, instanceCount, colorTargetName });
    if (!activeEncoder || typeof activeEncoder.beginRenderPass !== 'function' || !pipeline || !bindGroup) return false;
    const colorView = blackboard?.getTargetView(colorTargetName);
    if (!colorView) return false;
    const desc = {
      colorAttachments: [{ view: colorView, loadOp, storeOp, clearValue }],
    };
    if (depthTargetName) {
      const depthView = blackboard?.getTargetView(depthTargetName);
      if (depthView) desc.depthStencilAttachment = { view: depthView, depthLoadOp: 'load', depthStoreOp: 'store' };
    }
    const pass = activeEncoder.beginRenderPass(desc);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(vertexCount, instanceCount, 0, 0);
    pass.end();
    return true;
  }

  /** 执行命名 RT 间 Blit（支持 blitToNextPostTarget:true 自动读 _ActiveHdr → 写 _NextHdr → swapHdr 零闪烁）。 */
  function blitToTarget({
    sourceName = FT_RT_KEYS.CAMERA_COLOR_TEXTURE,
    targetName = FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT,
    blitToNextPostTarget = false,
    params = null,
    customBlitFn = null,
    label = '',
  } = {}) {
    const srcKey = blitToNextPostTarget ? FT_RT_KEYS.CAMERA_COLOR_TEXTURE : sourceName;
    const dstKey = blitToNextPostTarget ? FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT : targetName;
    const srcView = blackboard?.getTargetView(srcKey);
    const dstView = blackboard?.getTargetView(dstKey);
    blits += 1;
    if (recordTrace) recordedCommands.push({ op: 'blitToTarget', label, srcKey, dstKey, blitToNextPostTarget });
    const fn = customBlitFn || blitHandler;
    let drew = false;
    if (typeof fn === 'function') {
      drew = Boolean(fn({ encoder: activeEncoder, gl: activeGl, srcKey, dstKey, srcView, dstView, blackboard, params }));
    }
    if (blitToNextPostTarget && drew) {
      blackboard?.swapHdr();
    }
    return drew;
  }

  return {
    beginFrame,
    setRenderTarget,
    dispatchCompute,
    drawInstanced,
    blitToTarget,
    swapHdr: () => blackboard?.swapHdr(),
    get encoder() { return activeEncoder; },
    get gl() { return activeGl; },
    get backend() { return activeBackend; },
    get blackboard() { return blackboard; },
    getTrace: () => [...recordedCommands],
    getStats: () => ({ backend: activeBackend, drawCalls, computeDispatches, blits }),
  };
}
