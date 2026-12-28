// FtBuiltinSfcPasses.js — SFC 标准内置 Pass 集合（对应 PowerUtilities CreateRenderTarget / SetRenderTarget / BlitToTarget + 现代引擎 DrawObjectsPass + 回调适配器，L0 foundation/render-pipeline · <=235L）。
// 零 Three.js / 零 DOM 依赖、WebGPU & WebGL2 双端通用：
//   - 对业务项目而言，整条渲染管线往往只需按序配置若干 `draw_objects`（选轨 ft_vm / ft_instance / ft_static_batch / ft_single_object）与后效/合成 Pass 即可驱动全场景；
//   - 完整保留 PowerUtilities `BlitToTarget.isBlitOnce`（单次烘焙型 Blit，切场景自动重触发）与 `blitToNextPostTarget`（HDR A/B 自动乒乓）。

import { FT_RT_KEYS } from './FtRenderTargetBlackboard.js';

export const FT_DRAW_TRACKS = Object.freeze({
  AUTO: 'auto',
  FT_VM: 'ft_vm',
  FT_INSTANCE: 'ft_instance',
  FT_STATIC_BATCH: 'ft_static_batch',
  FT_SINGLE_OBJECT: 'ft_single_object',
});

export const FT_BUILTIN_PASS_TYPES = Object.freeze({
  CREATE_RENDER_TARGET: 'create_render_target',
  SET_RENDER_TARGET: 'set_render_target',
  DRAW_OBJECTS: 'draw_objects',
  BLIT_TO_TARGET: 'blit_to_target',
  CUSTOM_CALLBACK: 'custom_callback',
});

function resolveTargetList(params) {
  if (Array.isArray(params?.targets)) return params.targets;
  if (params?.name) return [params];
  return [];
}

function resolveCallback(ctx, services, key) {
  const k = String(key || '');
  return ctx?.callbacks?.[k] || services?.callbacks?.[k] || null;
}

/** 创建 CreateRenderTargetPass：在黑板上声明一组托管命名 RT 并确保按当前画布尺寸就绪。 */
export function createCreateRenderTargetPass(feature) {
  const targets = resolveTargetList(feature.params);
  let declared = false;

  function ensureDeclared(blackboard) {
    if (declared || !blackboard) return;
    for (const t of targets) {
      if (!t || !t.name) continue;
      blackboard.declareTarget(t.name, {
        format: t.format || 'rgba16float',
        scale: t.scale ?? 1.0,
        usage: t.usage || 0,
        dimension: t.dimension || '2d',
        depthOrArrayLayers: t.depthOrArrayLayers ?? 1,
      });
    }
    declared = true;
  }

  return {
    passType: 'resource',
    onEnable(ctx) {
      ensureDeclared(ctx?.blackboard);
    },
    onExecute(ctx) {
      ensureDeclared(ctx?.blackboard);
      if (ctx?.width > 0 && ctx?.height > 0) {
        ctx.blackboard?.ensureTargets(ctx.width, ctx.height);
      }
    },
    onDestroy() {
      declared = false;
    },
  };
}

/** 创建 SetRenderTargetPass：切换黑板当前活跃颜色与深度目标（等价 SFC SetRenderTarget）。 */
export function createSetRenderTargetPass(feature) {
  return {
    passType: 'render',
    onExecute(ctx, cmd) {
      const p = feature.params || {};
      const colors = Array.isArray(p.colorTargetNames) && p.colorTargetNames.length > 0
        ? p.colorTargetNames
        : [p.colorTargetName || FT_RT_KEYS.CAMERA_COLOR_TEXTURE];
      const depth = p.depthTargetName ?? null;
      cmd.setRenderTarget(colors, depth, p.clearOptions || null);
    },
  };
}

/**
 * 创建 DrawObjectsPass：数据驱动多轨几何绘制 Pass（业务只需通过 JSON 参数 `renderTrack` 指定渲染路径：
 *   `'ft_vm' | 'ft_instance' | 'ft_static_batch' | 'ft_single_object' | 'auto'`，以及 `queue` / `layerMask` / `sortMode`）。
 */
export function createDrawObjectsPass(feature, services) {
  let drawCount = 0;

  return {
    passType: 'render',
    onExecute(ctx, cmd) {
      const p = feature.params || {};
      const renderTrack = String(p.renderTrack || FT_DRAW_TRACKS.AUTO);
      const queue = String(p.queue || 'opaque');
      const layerMask = p.layerMask ?? 0xFFFFFFFF;
      const sortMode = String(p.sortMode || (queue === 'transparent' ? 'back_to_front' : 'front_to_back'));
      const depthWrite = p.depthWrite !== undefined ? Boolean(p.depthWrite) : queue !== 'transparent';

      if (p.colorTargetName || p.depthTargetName) {
        cmd.setRenderTarget(p.colorTargetName || FT_RT_KEYS.CAMERA_COLOR_TEXTURE, p.depthTargetName ?? null, p.clearOptions || null);
      }

      const renderers = ctx?.trackRenderers || services?.trackRenderers || null;
      const trackFn = renderers?.[renderTrack] || renderers?.dispatch || null;
      if (typeof trackFn === 'function') {
        trackFn({
          ctx,
          cmd,
          feature,
          renderTrack,
          queue,
          layerMask,
          sortMode,
          depthWrite,
          params: p,
        });
        drawCount += 1;
      }
    },
    onDestroy() {
      drawCount = 0;
    },
    getDrawCount: () => drawCount,
  };
}

/** 创建 BlitToTargetPass：命名 RT 间全屏 Blit，支持 HDR A/B 乒乓（`blitToNextPostTarget`）与单次触发（`isBlitOnce`）。 */
export function createBlitToTargetPass(feature, services) {
  let completedOnce = false;

  return {
    passType: 'blit',
    onEnable() {
      completedOnce = false;
    },
    onSceneChanged() {
      completedOnce = false;
    },
    canExecute() {
      if (feature.params?.isBlitOnce && completedOnce) return false;
      return true;
    },
    onExecute(ctx, cmd) {
      const p = feature.params || {};
      const cb = p.callbackKey ? resolveCallback(ctx, services, p.callbackKey) : null;
      const customBlitFn = typeof cb === 'function' ? cb : (typeof cb?.onExecute === 'function' ? cb.onExecute : null);
      const drew = cmd.blitToTarget({
        sourceName: p.sourceName || FT_RT_KEYS.CAMERA_COLOR_TEXTURE,
        targetName: p.targetName || FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT,
        blitToNextPostTarget: Boolean(p.blitToNextPostTarget),
        params: p,
        customBlitFn,
        label: feature.label || feature.id,
      });
      if (p.isBlitOnce && drew) {
        completedOnce = true;
      }
    },
    onDestroy() {
      completedOnce = false;
    },
  };
}

/** 创建 CallbackAdapterPass：将任意独立 L0 模块（Atmosphere / BoxDecal / SoftParticles / GI / SSR / Bloom / DoF）零耦合接入 SFC 有序管线。 */
export function createCustomCallbackPass(feature, services) {
  function getHandler(ctx) {
    const key = feature.params?.callbackKey || feature.id;
    return resolveCallback(ctx, services, key);
  }

  return {
    passType: feature.params?.passType || 'compute',
    onEnable(ctx) {
      const h = getHandler(ctx);
      if (h && typeof h.onEnable === 'function') h.onEnable(ctx, feature);
    },
    onDisable(ctx) {
      const h = getHandler(ctx);
      if (h && typeof h.onDisable === 'function') h.onDisable(ctx, feature);
    },
    onSceneChanged(ctx) {
      const h = getHandler(ctx);
      if (h && typeof h.onSceneChanged === 'function') h.onSceneChanged(ctx, feature);
    },
    canExecute(ctx) {
      const h = getHandler(ctx);
      if (!h) return false;
      if (typeof h.canExecute === 'function') return Boolean(h.canExecute(ctx, feature));
      return true;
    },
    onExecute(ctx, cmd) {
      const h = getHandler(ctx);
      if (typeof h === 'function') h(ctx, cmd, feature);
      else if (h && typeof h.onExecute === 'function') h.onExecute(ctx, cmd, feature);
    },
    onDestroy() {
      // 防 loadPipelineRecipe 重载误杀外部共享服务：仅显式声明 ownsHandler=true 时才转发销毁外部回调句柄
      if (feature.params?.ownsHandler !== true) return;
      const h = getHandler(null);
      if (h && typeof h.onDestroy === 'function') h.onDestroy(feature);
    },
  };
}

/** 向指定的 FtRenderPassRegistry 一键注册 FTEngine 全部 5 类标准内置 SFC Pass。 */
export function registerBuiltinSfcPasses(passRegistry) {
  if (!passRegistry || typeof passRegistry.registerPassType !== 'function') {
    throw new TypeError('registerBuiltinSfcPasses: missing valid passRegistry');
  }
  passRegistry.registerPassType(FT_BUILTIN_PASS_TYPES.CREATE_RENDER_TARGET, createCreateRenderTargetPass, {
    category: 'resource', description: '在黑板声明并按画布分辨率维护命名 RenderTarget',
  });
  passRegistry.registerPassType(FT_BUILTIN_PASS_TYPES.SET_RENDER_TARGET, createSetRenderTargetPass, {
    category: 'resource', description: '切换当前活跃颜色与深度 RenderTarget',
  });
  passRegistry.registerPassType(FT_BUILTIN_PASS_TYPES.DRAW_OBJECTS, createDrawObjectsPass, {
    category: 'geometry', description: '数据驱动四轨几何绘制（ft_vm / ft_instance / ft_static_batch / ft_single_object）',
  });
  passRegistry.registerPassType(FT_BUILTIN_PASS_TYPES.BLIT_TO_TARGET, createBlitToTargetPass, {
    category: 'post', description: '命名 RT 间全屏 Blit（支持 HDR A/B 乒乓与 isBlitOnce）',
  });
  passRegistry.registerPassType(FT_BUILTIN_PASS_TYPES.CUSTOM_CALLBACK, createCustomCallbackPass, {
    category: 'extension', description: '零耦合回调适配任意独立 L0 图形 Pass',
  });
  return passRegistry;
}
