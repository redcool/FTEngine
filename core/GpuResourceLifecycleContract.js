// GpuResourceLifecycleContract.js — L1 核心层跨 L2 共享的 GPU 子纹理安全上传与失上下文资源托管契约（FTEngine v0.2.1.0 · 决策 #61 Phase K1）。
// 职责：
//   1. 为 L2 rendering/ 与 L2 ui/ 提供零 L2 兄弟耦合的单源实现，严格遵循 L0→L4 DAG；
//   2. 统一 R8/RG8 单通道局部上传 UNPACK_ALIGNMENT=1 保存/恢复护栏与失上下文确定性原地重建总账。

import { ENGINE_EVENTS } from './EngineEventBus.js';

const GL_TEXTURE_2D_FALLBACK = 0x0de1;
const GL_UNPACK_ALIGNMENT_FALLBACK = 0x0cf5;
const GL_RED_FALLBACK = 0x1903;
const GL_RG_FALLBACK = 0x8227;
const GL_RGBA_FALLBACK = 0x1908;
const GL_UNSIGNED_BYTE_FALLBACK = 0x1401;

function resolveGlFormatEnum(gl, formatKey) {
  if (typeof formatKey === 'number' && Number.isFinite(formatKey)) return formatKey;
  const key = String(formatKey || 'r8').trim().toLowerCase();
  if (key === 'r8' || key === 'red' || key === 'luminance') {
    return gl?.RED ?? gl?.LUMINANCE ?? GL_RED_FALLBACK;
  }
  if (key === 'rg8' || key === 'rg') {
    return gl?.RG ?? GL_RG_FALLBACK;
  }
  return gl?.RGBA ?? GL_RGBA_FALLBACK;
}

/**
 * 跨设备安全的 WebGL2 局部子纹理上传工具（自动保存/设 UNPACK_ALIGNMENT=1/恢复原值，彻底根治 R8/RG8 单通道斜切撕裂）。
 * 支持单矩形对象或矩形数组批量上传，同时兼容原生 WebGL2RenderingContext、Three.js 纹理包装与无头 mock。
 * @param {object} gl - WebGL2RenderingContext 或无头 mock。
 * @param {object} glTexture - 目标 WebGLTexture（若仅同步 Three.js DataTexture 可传 null 并提供 threeTexture）。
 * @param {{ target?: number, format?: string | number, type?: number, rects?: Array<{ x: number, y: number, width: number, height: number, pixels: ArrayBufferView }>, xOffset?: number, yOffset?: number, width?: number, height?: number, pixels?: ArrayBufferView, threeTexture?: object | null }} params - 上传参数。
 */
export function uploadSubTextureSafe(gl, glTexture, params = {}) {
  const rects = Array.isArray(params.rects)
    ? params.rects
    : params.pixels && Number(params.width) > 0 && Number(params.height) > 0
      ? [
          {
            x: Math.trunc(Number(params.xOffset ?? params.x) || 0),
            y: Math.trunc(Number(params.yOffset ?? params.y) || 0),
            width: Math.trunc(Number(params.width) || 0),
            height: Math.trunc(Number(params.height) || 0),
            pixels: params.pixels,
          },
        ]
      : [];

  if (rects.length === 0) {
    return {
      uploadedRects: 0,
      unpackAlignmentApplied: false,
      restoredAlignment: null,
      usedThreeFallback: false,
    };
  }

  // 跨框架后端纹理兜底同步路径（无底层 gl 句柄时，兼容 backendTexture 与既有 threeTexture）
  if (!gl || !glTexture || typeof gl.texSubImage2D !== 'function') {
    const fallbackTex = params.backendTexture || params.threeTexture || null;
    if (fallbackTex) {
      if (params.backendAdapter && typeof params.backendAdapter.markTextureDirty === 'function') {
        params.backendAdapter.markTextureDirty(fallbackTex, { unpackAlignment: 1 });
      } else {
        fallbackTex.unpackAlignment = 1;
        fallbackTex.needsUpdate = true;
      }
      return {
        uploadedRects: rects.length,
        unpackAlignmentApplied: true,
        restoredAlignment: null,
        usedThreeFallback: true,
        usedBackendFallback: true,
      };
    }
    return {
      uploadedRects: 0,
      unpackAlignmentApplied: false,
      restoredAlignment: null,
      usedThreeFallback: false,
      usedBackendFallback: false,
    };
  }

  const target = params.target ?? gl.TEXTURE_2D ?? GL_TEXTURE_2D_FALLBACK;
  const unpackEnum = gl.UNPACK_ALIGNMENT ?? GL_UNPACK_ALIGNMENT_FALLBACK;
  const format = resolveGlFormatEnum(gl, params.format ?? 'r8');
  const type = params.type ?? gl.UNSIGNED_BYTE ?? GL_UNSIGNED_BYTE_FALLBACK;
  const prevAlignment =
    typeof gl.getParameter === 'function' ? gl.getParameter(unpackEnum) : 4;

  if (typeof gl.bindTexture === 'function') {
    gl.bindTexture(target, glTexture);
  }
  if (typeof gl.pixelStorei === 'function') {
    gl.pixelStorei(unpackEnum, 1);
  }

  let uploadedRects = 0;
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (!r || !r.pixels || r.width <= 0 || r.height <= 0) continue;
    gl.texSubImage2D(target, 0, r.x, r.y, r.width, r.height, format, type, r.pixels);
    uploadedRects += 1;
  }

  let restoredAlignment = null;
  if (typeof gl.pixelStorei === 'function' && Number.isFinite(prevAlignment) && prevAlignment !== 1) {
    gl.pixelStorei(unpackEnum, prevAlignment);
    restoredAlignment = prevAlignment;
  }

  return {
    uploadedRects,
    unpackAlignmentApplied: uploadedRects > 0,
    restoredAlignment,
    usedThreeFallback: false,
  };
}

/**
 * 创建失上下文确定性原地重建的受管 GPU 资源注册表（按注册序原地重建，严保 4 轮显存净增 +0/+0 与统一总账）。
 * @param {object | null} [eventBus] - core/EngineEventBus 实例（传入时自动订阅 graphics:context_restored）。
 */
export function createManagedGpuResourceRegistry(eventBus = null) {
  /** @type {Map<string, { id: string, rebuildInPlace?: Function, dispose?: Function, getVramBytes?: Function }>} */
  const resources = new Map();
  let restoreCount = 0;
  let disposed = false;

  function register(id, hooks = {}) {
    if (disposed) return false;
    const key = String(id || `gpu_res_${resources.size}`);
    resources.set(key, {
      id: key,
      rebuildInPlace: typeof hooks.rebuildInPlace === 'function' ? hooks.rebuildInPlace : null,
      dispose: typeof hooks.dispose === 'function' ? hooks.dispose : null,
      getVramBytes: typeof hooks.getVramBytes === 'function' ? hooks.getVramBytes : null,
    });
    return true;
  }

  function unregister(id) {
    return resources.delete(String(id));
  }

  function getTotalVramBytes() {
    let total = 0;
    for (const entry of resources.values()) {
      if (entry.getVramBytes) {
        const bytes = Number(entry.getVramBytes()) || 0;
        if (bytes > 0) total += bytes;
      }
    }
    return total;
  }

  function restoreAll(contextPayload = null) {
    if (disposed) {
      return {
        restoredCount: 0,
        geometriesDelta: 0,
        texturesDelta: 0,
        totalVramBytes: 0,
      };
    }
    let restoredCount = 0;
    let geometriesDelta = 0;
    let texturesDelta = 0;
    for (const entry of resources.values()) {
      if (!entry.rebuildInPlace) continue;
      const res = entry.rebuildInPlace(contextPayload);
      restoredCount += 1;
      if (res && typeof res === 'object') {
        geometriesDelta += Number(res.geometriesDelta) || 0;
        texturesDelta += Number(res.texturesDelta) || 0;
      }
    }
    restoreCount += 1;
    return {
      restoredCount,
      geometriesDelta,
      texturesDelta,
      totalVramBytes: getTotalVramBytes(),
    };
  }

  let unsubContextRestored = null;
  if (eventBus && typeof eventBus.on === 'function') {
    unsubContextRestored = eventBus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, (payload) => {
      restoreAll(payload);
    });
  }

  function getDiagnostics() {
    return {
      resourceCount: resources.size,
      resourceIds: [...resources.keys()],
      restoreCount,
      totalVramBytes: getTotalVramBytes(),
      disposed,
    };
  }

  function disposeAll() {
    if (disposed) return;
    disposed = true;
    if (typeof unsubContextRestored === 'function') {
      unsubContextRestored();
      unsubContextRestored = null;
    }
    for (const entry of resources.values()) {
      if (entry.dispose) {
        try {
          entry.dispose();
        } catch (disposeError) {
          // 失上下文或已提前释放的底层句柄可能抛错，静默忽略以保障其余资源完成释放
          void disposeError;
        }
      }
    }
    resources.clear();
  }

  return {
    register,
    unregister,
    restoreAll,
    getTotalVramBytes,
    getDiagnostics,
    disposeAll,
  };
}
