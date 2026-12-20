// createFtEngineLite.js — FTEngine Lite 3 行轻量化接入入口（FTEngine v0.7.0.0 · <=230L）。
// 职责：
//   1. 为中小型/非开放世界项目（如组队战、载具、塔防、原型 Demo）提供 3 行即插即用的核心底座组合：
//      FtTime(时间与多源暂停栈) + AssetManager(VRAM LRU 预算) + PlayerInputComponent(统一输入)
//      + FT_PBR 默认材质接管 + ShaderWarmupManager(首帧无卡顿预编译) + 可选 CSM 阴影与空间音频；
//   2. 严守 13+1 Domain DAG 与 --release 0 B 物理剥离红线：本运行期模块绝不静态或动态 import editor/，
//      开发态编辑器通过可选注入 options.mountDevTools（例如 mountFtDevToolsDefault）按需挂载。

import { createTimeManager } from '../../core/TimeManager.js';
import { createAssetManager } from '../../core/AssetManager.js';
import { createPlayerInputComponent } from '../../input/PlayerInputComponent.js';
import { convertSceneToFtPbr } from '../pbr/FtPbrMaterialAdapter.js';
import { mountCsmShadowsToThree } from '../shadows/ThreeCsmShadowMounter.js';
import { createSpatialAudioEngine } from '../../audio/SpatialAudioEngine.js';
import { createShaderWarmupManager } from './ShaderWarmupManager.js';
import { PIPELINE_VERSION } from './PipelineSubsystemFactory.js';

/**
 * 3 行接入 FTEngine 轻量化核心底座（零大世界流式/地形/水体负担）。
 * @param {object} [options]
 */
export function createFtEngineLite(options = {}) {
  const {
    THREE = null,
    scene = null,
    camera = null,
    renderer = null,
    canvas = null,
    windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
    documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
    enableInput = true,
    enablePbr = true,
    enableCsmShadows = false,
    enableAudio = false,
    isRelease = false,
    maxVramBytes = Infinity,
    warmupBudgetMs = 4.0,
    inputOptions = {},
    pbrOptions = {},
    csmOptions = {},
    audioOptions = {},
    mountDevTools = null,
    devToolsOptions = {},
  } = options;

  let disposed = false;
  let frameCount = 0;

  // 1. 统一时间与多源暂停栈（FtTime）
  const time = createTimeManager({
    maxDeltaSeconds: options.maxDeltaSeconds ?? 0.1,
    initialTimeScale: options.initialTimeScale ?? 1.0,
  });

  // 2. 运行期资产管理器（带可选 VRAM 水位线 LRU 淘汰）
  const assets = createAssetManager({
    maxVramBytes,
    noCommercial: Boolean(options.noCommercial),
    fallbackFactory: options.fallbackFactory || null,
  });

  // 3. 统一单向输入组件（键盘/鼠标/手柄/触屏）
  const input = enableInput
    ? createPlayerInputComponent({
        windowObj,
        targetElement: canvas || windowObj,
        ...inputOptions,
      })
    : null;

  // 4. FT_PBR 默认主力材质接管
  let pbrResult = null;
  function convertSceneMaterials(targetScene = scene, overrideOpts = {}) {
    if (disposed || !THREE || !targetScene) return null;
    pbrResult = convertSceneToFtPbr(targetScene, { THREE, ...pbrOptions, ...overrideOpts });
    return pbrResult;
  }
  if (enablePbr && THREE && scene) {
    convertSceneMaterials(scene);
  }

  // 5. 可选真实 2~3 级 CSM 级联阴影
  const csmShadows = enableCsmShadows && THREE && scene
    ? mountCsmShadowsToThree({ THREE, scene, ...csmOptions })
    : null;

  // 6. 可选空间音频（手势自动解锁 + 分类限流 + 平滑淡变）
  const audio = enableAudio
    ? createSpatialAudioEngine({
        targetWindow: windowObj,
        autoUnlockOnGesture: Boolean(windowObj),
        ...audioOptions,
      })
    : null;

  // 7. 着色器异步/时间切片预热器
  const warmupManager = createShaderWarmupManager({
    renderer,
    scene,
    camera,
    maxFrameBudgetMs: warmupBudgetMs,
    onProgress: options.onWarmupProgress || null,
  });

  // 8. 可选开发期 FTEditor 2.0 注入挂载（运行期 0 耦合，发布态 0 B）
  let devTools = null;
  if (!isRelease && typeof mountDevTools === 'function') {
    devTools = mountDevTools({
      THREE,
      threeScene: scene,
      threeCamera: camera,
      renderer,
      canvas,
      timeManager: time,
      pbrAdapter: pbrResult?.adapter || null,
      windowObj,
      documentObj,
      isRelease: false,
      ...devToolsOptions,
    });
  }

  async function warmup(explicitTargets = null) {
    if (disposed) {
      return { mode: warmupManager.mode, totalTargets: 0, compiledCount: 0, slicesExecuted: 0, elapsedMs: 0, cancelled: true };
    }
    return warmupManager.warmupAll(explicitTargets);
  }

  /**
   * 推进单帧轻量化主循环（自动处理 FTEditor 暂停/单帧步进、输入更新、CSM 纹素对齐与音频步进）。
   */
  function step(rawDeltaSeconds = 1 / 60) {
    if (disposed) {
      return { simDt: 0, rawDt: 0, paused: true, frameCount };
    }
    const rawDt = Math.max(0, Math.min(0.25, Number.isFinite(Number(rawDeltaSeconds)) ? Number(rawDeltaSeconds) : 1 / 60));
    const editorDt = devTools && typeof devTools.consumeSimulationDelta === 'function'
      ? devTools.consumeSimulationDelta(rawDt)
      : rawDt;

    const timeSnapshot = time.beginFrame(editorDt);
    const simDt = timeSnapshot?.deltaTime ?? editorDt;
    const paused = Boolean(timeSnapshot?.isPaused || (devTools?.isPaused?.() ?? false));

    if (input && typeof input.update === 'function') {
      input.update(rawDt);
    }
    if (csmShadows && camera) {
      csmShadows.update(camera);
    }
    if (audio && simDt > 0) {
      if (camera?.position) {
        audio.setListenerPose({ x: camera.position.x, y: camera.position.y, z: camera.position.z });
      }
      audio.update(simDt);
    }
    if (devTools) {
      if (typeof devTools.updateEditorVisuals === 'function') devTools.updateEditorVisuals(rawDt);
      if (typeof devTools.sampleStatistics === 'function') devTools.sampleStatistics(rawDt * 1000);
    }

    frameCount += 1;
    return { simDt, rawDt, paused, frameCount };
  }

  function getDiagnostics() {
    return {
      version: PIPELINE_VERSION,
      mode: 'ft_engine_lite',
      frameCount,
      disposed,
      hasInput: Boolean(input),
      hasPbr: Boolean(pbrResult),
      hasCsmShadows: Boolean(csmShadows),
      hasAudio: Boolean(audio),
      hasDevTools: Boolean(devTools && devTools.mounted !== false),
      warmup: warmupManager.getStats(),
      vramBudget: assets.getVramBudgetStats(),
      csm: csmShadows ? csmShadows.getStats() : null,
      audio: audio ? audio.getDiagnostics() : null,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (devTools && typeof devTools.dispose === 'function') {
      devTools.dispose();
      devTools = null;
    }
    warmupManager.dispose();
    if (audio && typeof audio.dispose === 'function') audio.dispose();
    if (csmShadows && typeof csmShadows.dispose === 'function') csmShadows.dispose();
    if (input && typeof input.dispose === 'function') input.dispose();
    assets.disposeAll();
  }

  return {
    version: PIPELINE_VERSION,
    time,
    assets,
    input,
    pbrResult,
    csmShadows,
    audio,
    warmupManager,
    devTools,
    convertSceneMaterials,
    warmup,
    step,
    getDiagnostics,
    dispose,
  };
}
