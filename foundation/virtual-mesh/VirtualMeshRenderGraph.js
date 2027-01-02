// VirtualMeshRenderGraph.js — 由 SFC FtRenderPipelineControl 统一驱动的 VirtualMesh 渲染图门面（L0 foundation/virtual-mesh · <=350L）。
// 彻底消灭旧版双调度器并存：底层 100% 委托给 FtRenderPipelineControl 执行，整帧所有内/外部 Pass 共享同一份有序 SFC 清单、同一张 Unity 规范 RT 黑板与 F9 单步断点！

import { FT_RT_KEYS, FT_RENDER_STAGES, createFtRenderPassRegistry, registerBuiltinSfcPasses, createFtRenderPipelineControl } from '../render-pipeline/index.js';

export const VM_GRAPH_STAGES = Object.freeze({ L3_CULL: 30, L4_RASTER: 40, L4_SHADOW: 45, L5_RESOLVE: 50, L5_COMPOSITE: 55, L6_POST: 60, L6_PRESENT: 65 });

const PRE_RESOLVE_INTERRUPT_VIEW_MODE = Object.freeze({
  l3_chunk_bvh_dag_cull: 2, l4_hw_sw_hiz_raster: 1, l4_csm_shadow: 4, l4_csm_min_mip: 14,
  l5_tile_depth_lights: 3, l5_vsm_shadow_pass: 4, l5_ss_gtao_contact: 15, l5_ss_shadow_mask: 14,
});

export function resolveInterruptedPassViewMode(interruptedAtId, currentViewMode) {
  if (!Object.prototype.hasOwnProperty.call(PRE_RESOLVE_INTERRUPT_VIEW_MODE, interruptedAtId)) return null;
  return currentViewMode !== 0 ? currentViewMode : PRE_RESOLVE_INTERRUPT_VIEW_MODE[interruptedAtId];
}

/** 校验任意 Pass 零件是否符合 IVirtualMeshPass 最小契约。 */
export function assertValidVirtualMeshPass(pass) {
  if (!pass || typeof pass !== 'object') throw new TypeError('IVirtualMeshPass: must be an object');
  if (!pass.name || typeof pass.name !== 'string') throw new TypeError('IVirtualMeshPass: missing string "name"');
  if (typeof pass.encode !== 'function') throw new TypeError(`IVirtualMeshPass(${pass.name}): missing encode(encoder, frameCtx)`);
  return pass;
}

/**
 * 创建由 SFC FtRenderPipelineControl 统一接管的渲染图（100% 兼容原有 addPass/setPassEnabled/execute/getPassSummary，同时暴露 getSfcPipelineControl 供整帧编排与 F9 断点调试）。
 */
export function createVirtualMeshRenderGraph({ backend = 'webgpu', device = null } = {}) {
  const registry = registerBuiltinSfcPasses(createFtRenderPassRegistry());
  const sfcPipeline = createFtRenderPipelineControl({ passRegistry: registry, backend, device });
  const metaByName = new Map(); // name -> { stage, order, runCount, dispose, isActive }
  let insertOrder = 0;
  let disposed = false;

  function addPass(passSpec) {
    assertValidVirtualMeshPass(passSpec);
    if (metaByName.has(passSpec.name)) throw new Error(`VirtualMeshRenderGraph: duplicate pass name "${passSpec.name}"`);
    const stage = Number.isFinite(passSpec.stage) ? passSpec.stage : VM_GRAPH_STAGES.L5_RESOLVE;
    const meta = {
      name: passSpec.name, stage, order: insertOrder++, runCount: 0,
      dispose: typeof passSpec.dispose === 'function' ? passSpec.dispose : null,
      isActive: typeof passSpec.isActive === 'function' ? passSpec.isActive : null,
    };
    metaByName.set(passSpec.name, meta);
    sfcPipeline.registerCallback(passSpec.name, {
      canExecute: (ctx) => (!meta.isActive || Boolean(meta.isActive(ctx.vmFrame))),
      onExecute: (ctx) => { passSpec.encode(ctx.encoder, ctx.vmFrame); meta.runCount += 1; },
      onDestroy: () => { meta.dispose?.(); },
    });
    const curList = sfcPipeline.listFeatures();
    let insertIdx = curList.length;
    for (let i = 0; i < curList.length; i += 1) {
      const existingMeta = metaByName.get(curList[i].id);
      if (existingMeta && existingMeta.stage > stage) { insertIdx = i; break; }
    }
    const sfcStage = stage === VM_GRAPH_STAGES.L3_CULL ? FT_RENDER_STAGES.BEFORE_OPAQUES
      : stage === VM_GRAPH_STAGES.L4_SHADOW ? FT_RENDER_STAGES.SHADOWS
      : stage === VM_GRAPH_STAGES.L5_COMPOSITE ? FT_RENDER_STAGES.AFTER_OPAQUES
      : stage >= VM_GRAPH_STAGES.L6_POST ? FT_RENDER_STAGES.FINAL_PRESENT : FT_RENDER_STAGES.OPAQUES;
    const queueRange = (stage === VM_GRAPH_STAGES.L4_RASTER || stage === VM_GRAPH_STAGES.L5_RESOLVE) ? [2000, 2449] : undefined;
    sfcPipeline.addFeature({
      id: passSpec.name, type: 'custom_callback', label: passSpec.label || passSpec.name,
      stage: sfcStage, enabled: passSpec.enabled !== false, backends: ['webgpu', 'webgl2'],
      params: { callbackKey: passSpec.name, stage, queueRange, ownsHandler: true, isBuiltinVmPass: Boolean(passSpec.isBuiltinVmPass) },
    }, insertIdx);
    return meta;
  }

  const setPassEnabled = (name, flag) => sfcPipeline.setFeatureEnabled(String(name), Boolean(flag));
  const isPassEnabled = (name) => Boolean(sfcPipeline.getFeature(String(name))?.enabled);

  function execute(encoder, frameCtx) {
    if (disposed) return 0;
    const res = sfcPipeline.executeFrame({
      encoder, backend, width: frameCtx?.rtW || 0, height: frameCtx?.rtH || 0,
      frameData: { vmFrame: frameCtx }, gpuTimingsByPassId: frameCtx?.gpuTimingsByPassId || null,
    });
    if (res.interruptedAtId && res.interruptedAtId !== 'l6_tsr_framegen_blit' && frameCtx?.onInterruptedPresent) frameCtx.onInterruptedPresent(encoder, res.interruptedAtId);
    return res.executedCount;
  }

  const getPassSummary = () => sfcPipeline.listFeatures().map((f) => {
    const m = metaByName.get(f.id);
    return { name: f.id, stage: m?.stage ?? f.params?.stage ?? VM_GRAPH_STAGES.L5_COMPOSITE, enabled: f.enabled, runCount: m?.runCount ?? 0 };
  });

  function dispose() { if (disposed) return; disposed = true; sfcPipeline.dispose(); metaByName.clear(); }

  return {
    addPass, setPassEnabled, isPassEnabled, execute, getPassSummary,
    getSfcPipelineControl: () => sfcPipeline, get frameExecutions() { return sfcPipeline.frameCount; },
    get passCount() { return sfcPipeline.listFeatures().length; }, dispose,
  };
}

/** 串联工具：按 L3→L4→L5→L6 标准顺序将 VirtualMesh 全套独立零件注册进统一 SFC 管线，并挂载 Unity 规范 RT 黑板。 */
export function registerDefaultVirtualMeshPasses(renderGraph, d) {
  const bb = renderGraph.getSfcPipelineControl().blackboard;
  renderGraph.addPass({
    name: 'l3_chunk_bvh_dag_cull', label: 'L3 · Chunk/BVH/DAG 视锥与 Hi-Z 剔除', stage: VM_GRAPH_STAGES.L3_CULL, isBuiltinVmPass: true,
    encode(enc, f) {
      bb.bindExternalHdrPingPong(d.hdrGammaBlit);
      bb.setExternalTarget(FT_RT_KEYS.CAMERA_VISIBILITY_BUFFER_TEXTURE, f.visView);
      bb.setExternalTarget(FT_RT_KEYS.CAMERA_DEPTH_ATTACHMENT, f.depthView);
      bb.setExternalTarget(FT_RT_KEYS.CAMERA_DEPTH_TEXTURE, f.mergedDepthView);
      if (d.dynSlotCount > 0) enc.clearBuffer(d.instanceGpu, d.explicitInstCount * 64, 65536 * 64);
      d.clusterBvh.encodeResetRootQueue(enc);
      d.chunkCull.encodePasses(enc, f.boundHiZView, f.tsFrame);
      d.clusterBvh.encodeTraverse(enc, f.tsFrame);
      const cp = enc.beginComputePass(f.tsFrame ? { timestampWrites: f.tsFrame.passWrites('cull') } : undefined);
      cp.setPipeline(d.cullPipeline); cp.setBindGroup(0, f.cullBindGroup); cp.dispatchWorkgroupsIndirect(d.tileDispatchGpu, 0); cp.end();
    },
  });
  renderGraph.addPass({
    name: 'l4_hw_sw_hiz_raster', label: 'L4 · HW+SW 混合光栅与 Hi-Z 遮挡回补', stage: VM_GRAPH_STAGES.L4_RASTER, isBuiltinVmPass: true,
    encode(enc, f) {
      const vp1 = enc.beginRenderPass({
        ...(f.tsFrame ? { timestampWrites: f.tsFrame.passWrites('vis') } : {}),
        colorAttachments: [{ view: f.visView, clearValue: { r: 0xffffffff, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: f.depthView, depthClearValue: 0.0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      vp1.setPipeline(d.visPipeline); vp1.setBindGroup(0, d.visBindGroupA); vp1.drawIndirect(d.pagePool.cullFeedbackGpu, d.offsets.PHASE1_DRAW); vp1.end();
      d.swRaster.encodeDepth(enc, f.effVp, d.pagePool.cullFeedbackGpu, d.offsets.SW_DISPATCH, f.tsFrame, f.timeSec || 0);
      if (f.hiZEnabled && d.hiZ) {
        d.hiZ.buildFromDepth(enc, f.depthView, f.rtW, f.rtH, d.swRaster.getSwDepthBuffer());
        if (f.useHiZThisFrame) {
          const cp2 = enc.beginComputePass(); cp2.setPipeline(d.phase2Pipeline); cp2.setBindGroup(0, f.phase2BindGroup); cp2.dispatchWorkgroupsIndirect(d.pagePool.cullFeedbackGpu, d.offsets.PHASE2_DISPATCH); cp2.end();
          const vp2 = enc.beginRenderPass({ colorAttachments: [{ view: f.visView, loadOp: 'load', storeOp: 'store' }], depthStencilAttachment: { view: f.depthView, depthLoadOp: 'load', depthStoreOp: 'store' } });
          vp2.setPipeline(d.visPipeline); vp2.setBindGroup(0, d.visBindGroupB); vp2.drawIndirect(d.indirectArgsBGpu, 0); vp2.end();
          if (f.camMovedFast) d.hiZ.buildFromDepth(enc, f.depthView, f.rtW, f.rtH, d.swRaster.getSwDepthBuffer());
        }
      }
      d.swRaster.encodeVis(enc, d.pagePool.cullFeedbackGpu, d.offsets.SW_DISPATCH, f.tsFrame);
      if (typeof f.onHybridDepthPrepass === 'function') {
        f.onHybridDepthPrepass(enc, {
          depthView: f.depthView, vp16: f.effVp, prevVp16: f.prevVp16 || f.effVp, camPos3: f.camPos3,
          planes24: f.frustumPlanes24, hiZView: f.boundHiZView, hiZDims: f.hiZDims, useHiZ: f.useHiZThisFrame,
          width: f.rtW, height: f.rtH, timeSec: f.timeSec || 0, sunDir3: f.curSunDir, sunColor3: f.sunColor3,
          sunIntensity: f.curSunInt, fogDensity: f.curFog, viewMode: f.curViewMode || 0,
        });
      }
    },
  });
  renderGraph.addPass({
    name: 'l4_csm_shadow', label: 'L4 · 3-Cascade 太阳 CSM 阴影', stage: VM_GRAPH_STAGES.L4_SHADOW, isBuiltinVmPass: true, isActive: (f) => Boolean(f?.csmEnabled && !f?.vsmEnabled),
    encode(enc, f) {
      f.csmMats = d.csm.renderCascades(enc, { camPos3: f.csmFocusPos3 || f.camPos3, camForward3: f.camFwdScratch, sunDir3: f.curSunDir, projScale: f.effProjScale, nearPlane: f.nearPlane, instanceCount: d.explicitInstCount + (d.dynSlotCount > 0 ? 65536 : 0), timeSec: f.timeSec || 0 });
      f.csmActiveMask = d.csm.lastActiveMask;
      f.csmHalfExtents = d.csm.lastHalfExtents;
      if (d.shadowTransmittancePass) {
        f.shadowTransView = d.shadowTransmittancePass.encodeTransmittancePass(enc, { lightVP: f.csmMats?.[0], depthView: d.csm.csmLayerViews?.[0], casters: f.transmittanceCasters, onDrawCaster: f.onTransmittanceRaster }).view;
      }
    },
  });
  renderGraph.addPass({
    name: 'l4_additional_light_shadows', label: 'L4 · 4096² 自适应 Shadow Atlas (3辅助平行+64局部影)', stage: VM_GRAPH_STAGES.L4_SHADOW + 0.25, isBuiltinVmPass: true,
    isActive: (f) => Boolean(d.additionalShadowPass && (d.tileLightCuller?.activeLightCount > 0 || f?.additionalDirLights?.length > 0 || f?.forceAdditionalShadowUpdate)),
    encode(enc, f) {
      d.additionalShadowPass.encode(enc, {
        tileLightCuller: d.tileLightCuller, additionalDirLights: f.additionalDirLights, camPos3: f.camPos3, camForward3: f.camFwdScratch,
        instanceCount: d.explicitInstCount + (d.dynSlotCount > 0 ? 65536 : 0),
        cullingMask: f.cullingMask ?? 0xffffffff, timeSec: f.timeSec || 0,
        hasDynamicMoving: Boolean(f.hasDynamicMoving), onAdditionalShadowRaster: f.onAdditionalShadowRaster, onDynamicShadowRaster: f.onDynamicShadowRaster,
      });
    },
  });
  renderGraph.addPass({
    name: 'l4_csm_min_mip', label: 'L4 · PCSS Min-Mip 阻挡物金字塔', stage: VM_GRAPH_STAGES.L4_SHADOW + 0.5, isBuiltinVmPass: true, isActive: (f) => Boolean(f?.csmEnabled && !f?.vsmEnabled && f?.needPcssMinMip),
    encode(enc, f) {
      f.csmMinMipView = d.csmMinMipPass ? d.csmMinMipPass.encode(enc, f.csmActiveMask ?? 7, f.tsFrame) : null;
      bb.setExternalTarget(FT_RT_KEYS.MAIN_LIGHT_SHADOW_MIN_MIP_TEXTURE, f.csmMinMipView);
    },
  });
  renderGraph.addPass({
    name: 'l5_tile_depth_lights', label: 'L5 · 合流深度与 32×18×24 3D Clustered 动态光剔除', stage: VM_GRAPH_STAGES.L4_SHADOW + 1, isBuiltinVmPass: true,
    encode(enc, f) {
      d.hdrGammaBlit.resetPingPong();
      d.tileLightCuller?.encode(enc, { width: f.rtW, height: f.rtH, invVp16: f.invEffVp, hwDepthView: f.depthView, swDepthBuf: d.swRaster.getSwDepthBuffer(), mergedDepthView: f.mergedDepthView, camPos3: f.camPos3, camForward3: f.camFwdScratch, nearPlane: f.nearPlane }, f.tsFrame);
    },
  });
  renderGraph.addPass({
    name: 'l5_vsm_shadow_pass', label: 'L5 · UE5 VSM 16K² 虚拟阴影图（反馈+稀疏脏页光栅化）', stage: VM_GRAPH_STAGES.L4_SHADOW + 1.5, isBuiltinVmPass: true,
    isActive: (f) => Boolean(f?.vsmEnabled && d.vsmPass),
    encode(enc, f) {
      const r = d.vsmPass.encode(enc, {
        width: f.rtW, height: f.rtH, invVp16: f.invEffVp, mergedDepthView: f.mergedDepthView,
        camPos3: f.csmFocusPos3 || f.camPos3, camForward3: f.camFwdScratch, sunDir3: f.curSunDir,
        instanceCount: d.explicitInstCount + (d.dynSlotCount > 0 ? 65536 : 0),
        cullingMask: f.cullingMask ?? 0xffffffff, timeSec: f.timeSec || 0,
        hasDynamicMoving: Boolean(f.hasDynamicMoving), onDynamicShadowRaster: f.onDynamicShadowRaster,
      });
      f.didVsmFeedbackCopy = Boolean(r?.didFeedbackCopy);
    },
  });
  renderGraph.addPass({
    name: 'l5_ss_gtao_contact', label: 'L5 · GTAO 与 4-Step 屏幕接触阴影', stage: VM_GRAPH_STAGES.L4_SHADOW + 2, isBuiltinVmPass: true,
    isActive: () => Boolean(d.gtaoPass?.isEnabled),
    encode(enc, f) {
      f.ssAoContactView = d.gtaoPass
        ? d.gtaoPass.encode(enc, { fullW: f.rtW, fullH: f.rtH, vp16: f.effVp, invVp16: f.invEffVp, camPos3: f.camPos3, sunDir3: f.curSunDir, hwDepthView: f.depthView, swDepthBuf: d.swRaster.getSwDepthBuffer() }, f.tsFrame)
        : null;
      bb.setExternalTarget(FT_RT_KEYS.SCREEN_SPACE_OCCLUSION_TEXTURE, f.ssAoContactView || d.gtaoPass?.getWhiteView());
    },
  });
  renderGraph.addPass({
    name: 'l5_ss_shadow_mask', label: 'L5 · 屏幕空间阴影图合成（PCSS+接触影）', stage: VM_GRAPH_STAGES.L4_SHADOW + 3, isBuiltinVmPass: true,
    isActive: (f) => Boolean(d.ssShadowPass?.isEnabled && !f?.vsmEnabled),
    encode(enc, f) {
      const minMipV = f.csmMinMipView || d.csmMinMipPass?.getOutputView();
      const aoV = f.ssAoContactView || d.gtaoPass?.getWhiteView();
      f.ssShadowView = d.ssShadowPass
        ? d.ssShadowPass.encode(enc, {
          fullW: f.rtW, fullH: f.rtH, invVp16: f.invEffVp, csmMats: f.csmMats,
          camPos3: f.camPos3, sunDir3: f.curSunDir, splits3: d.csm.splits, shadowMapSize: d.csm.shadowMapSize,
          pcfRadiusTexels: f.curPcfRad, penumbraScales3: f.penumbraScales3,
          normalBias3: f.csmBiases?.normalBias, zBias3: f.csmBiases?.zBias,
          csmEnabled: f.csmEnabled, filterMode: f.curShadowFilter, fuseContact: true,
          transmittanceEnabled: Boolean(d.shadowTransmittancePass?.isTransmittanceEnabled?.() && f.shadowTransView && f.shadowTransView !== d.shadowTransmittancePass.getWhiteView?.()),
          mergedDepthView: f.mergedDepthView, csmMinMipView: minMipV, ssAoContactView: aoV, shadowTransView: f.shadowTransView || null,
        }, f.tsFrame)
        : null;
      bb.setExternalTarget(FT_RT_KEYS.SCREEN_SPACE_SHADOWMAP_TEXTURE, f.ssShadowView || d.ssShadowPass?.getWhiteView());
    },
  });
  renderGraph.addPass({
    name: 'l5_tile_pbr_resolve', label: 'L5 · 8×8 Tile FT_PBR 材质着色 Resolve', stage: VM_GRAPH_STAGES.L5_RESOLVE, isBuiltinVmPass: true,
    encode(enc, f) {
      f.uploadResolveUniforms(f.csmMats);
      f.didFeedbackCopy = d.pagePool.recordFeedbackCopy(enc, f.frameCounter);
      if (f.doReadback) {
        enc.copyBufferToBuffer(d.pagePool.cullFeedbackGpu, 0, d.readbackGpu, 0, d.offsets.HEADER_BYTES);
        enc.copyBufferToBuffer(d.indirectArgsBGpu, 0, d.readbackGpu, d.offsets.HEADER_BYTES, 16);
        enc.copyBufferToBuffer(d.tileDispatchGpu, 0, d.readbackGpu, d.offsets.HEADER_BYTES + 16, 16);
      }
      const aoView = f.ssAoContactView || d.gtaoPass?.getWhiteView();
      const minMipView = f.csmMinMipView || d.csmMinMipPass?.getOutputView();
      const ssShadowView = f.ssShadowView || d.ssShadowPass?.getWhiteView();
      d.tileResolve.encode(enc, f.rtW, f.rtH, {
        hwVisView: f.visView, swVisBuf: d.swRaster.getSwVisBuffer(), hdrStorageView: d.hdrGammaBlit.getHdrView(),
        ssAoContactView: aoView, lightsTexView: d.tileLightCuller?.lightsTexView, tileLightView: d.tileLightCuller?.tileLightView,
        csmMinMipView: minMipView, ssShadowView,
      }, f.tsFrame);
    },
  });
  renderGraph.addPass({
    name: 'l5_far_impostor', label: 'L5 · 混合四轨着色与远景八面体广告牌', stage: VM_GRAPH_STAGES.L5_COMPOSITE, isBuiltinVmPass: true,
    isActive: (f) => Boolean(typeof f?.onHybridOpaqueShade === 'function' || d.dynSlotCount > 0 || f?.impostorPassActive),
    encode(enc, f) {
      if (typeof f.onHybridOpaqueShade === 'function') {
        f.onHybridOpaqueShade(enc, {
          hdrView: d.hdrGammaBlit.getHdrView(), depthView: f.depthView, mergedDepthView: f.mergedDepthView,
          ssShadowView: f.ssShadowView || d.ssShadowPass?.getWhiteView(),
          ssAoContactView: f.ssAoContactView || d.gtaoPass?.getWhiteView(),
          lightsTexView: d.tileLightCuller?.lightsTexView, tileLightView: d.tileLightCuller?.tileLightView,
          csmArrayView: d.csm?.csmArrayView, shadowCmpSampler: d.csm?.shadowCmpSampler,
          shadowAtlasView: d.additionalShadowPass?.atlasView, shadowMetaView: d.additionalShadowPass?.metaView,
          addShadowVPs: d.additionalShadowPass?.vpFloat32, addShadowParams: d.additionalShadowPass?.paramsFloat32,
          vp16: f.effVp, camPos3: f.camPos3, width: f.rtW, height: f.rtH, timeSec: f.timeSec || 0,
          sunDir3: f.curSunDir, sunColor3: f.sunColor3, sunIntensity: f.curSunInt, fogDensity: f.curFog, viewMode: f.curViewMode || 0,
        });
      }
      d.impostorPass.encode(enc, d.hdrGammaBlit.getHdrView(), f.depthView, d.pagePool.cullFeedbackGpu, d.offsets.IMPOSTOR_DRAW, f.impostorParams);
      d.impostorPass.syncMergedDepth?.(enc, f.rtW, f.rtH, f.depthView, d.swRaster.getSwDepthBuffer(), f.mergedDepthView);
    },
  });
  renderGraph.addPass({
    name: 'l5_water_transparent', label: 'L5 · 软岸边折射水体与透明叠层', stage: VM_GRAPH_STAGES.L5_COMPOSITE + 2, isBuiltinVmPass: true,
    isActive: (f) => Boolean(d.waterPass?.isEnabled || typeof f?.onTransparentOverlay === 'function'),
    encode(enc, f) {
      if (d.waterPass?.isEnabled) {
        const drew = d.waterPass.encode(enc, {
          width: f.rtW, height: f.rtH, vp16: f.effVp, invVp16: f.invEffVp, camPos3: f.camPos3,
          sunDir3: f.curSunDir, sunColor3: f.sunColor3, sunIntensity: f.curSunInt, fogDensity: f.curFog,
          timeSec: f.timeSec || 0, hdrSrcView: d.hdrGammaBlit.getHdrView(),
          hdrDstView: d.hdrGammaBlit.getScratchHdrView(), mergedDepthView: f.mergedDepthView,
          ssShadowView: f.ssShadowView || d.ssShadowPass?.getWhiteView(),
        }, f.tsFrame);
        if (drew) d.hdrGammaBlit.swapHdrPingPong();
      }
      if (typeof f.onTransparentOverlay === 'function') {
        f.onTransparentOverlay(enc, {
          hdrGammaBlit: d.hdrGammaBlit, mergedDepthView: f.mergedDepthView, depthView: f.depthView,
          ssShadowView: f.ssShadowView || d.ssShadowPass?.getWhiteView(),
          ssAoContactView: f.ssAoContactView || d.gtaoPass?.getWhiteView(),
          vp16: f.effVp, prevVp16: f.prevVp16 || f.effVp, frameCounter: f.frameCounter,
          invVp16: f.invEffVp, camPos3: f.camPos3, sunDir3: f.curSunDir, width: f.rtW, height: f.rtH,
        });
      }
    },
  });
  renderGraph.addPass({
    name: 'l6_tsr_framegen_blit', label: 'L6 · FT-TSR / FrameGen / HDR→Gamma Blit', stage: VM_GRAPH_STAGES.L6_POST, isBuiltinVmPass: true,
    encode(enc, f) {
      let finalHdrView = d.hdrGammaBlit.getHdrView(), finalHdrTex = d.hdrGammaBlit.getHdrTexture();
      if (f.tsrOn) {
        const tsrOut = d.tsrPass.encode(enc, { renderW: f.rtW, renderH: f.rtH, currHdrView: finalHdrView, hwDepthView: f.depthView, swDepthBuf: d.swRaster.getSwDepthBuffer(), currToPrevMat: f.currToPrevScratch, jitterPx: f.jitterPx, tsFrame: f.tsFrame });
        if (tsrOut) { finalHdrView = tsrOut.outputView; finalHdrTex = tsrOut.outputTexture; }
      }
      f.onFinalHdr(finalHdrView, finalHdrTex, enc);
      d.hdrGammaBlit.encodeHdrToGamma(enc, f.onGammaOverlay, undefined, finalHdrView, f.tsrOn ? 0 : undefined);
      if (f.presentToBackbuffer) d.hdrGammaBlit.encodeBlitToBackbuffer(enc, d.ctx.getCurrentTexture().createView());
    },
  });
}
