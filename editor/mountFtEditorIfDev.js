// mountFtEditorIfDev.js — FTEditor 极简开发态按需动态加载入口（正式发包可物理排除 ft-editor/ 实现 0 KB 残留）。
// 职责：
//   1. 非开发态（isDev === false）立即短路返回，绝不触发动态 import，运行开销严格为 0。
//   2. 开发态检测 URL `?editor=1` 时立即加载工作台；否则仅注册极轻 `F1` 快捷键监听，首次按键时才动态 import('./FtEditorWorkbench.js')。

function detectDefaultDevEnvironment(locationObj) {
  if (!locationObj) return false;
  const host = String(locationObj.hostname || '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function hasEditorQueryFlag(locationObj) {
  if (!locationObj || typeof locationObj.search !== 'string') return false;
  try {
    const params = new URLSearchParams(locationObj.search);
    return params.get('editor') === '1' || params.get('ftEditor') === '1';
  } catch {
    return false;
  }
}

function getLayoutQueryPreset(locationObj) {
  if (!locationObj || typeof locationObj.search !== 'string') return null;
  try {
    const params = new URLSearchParams(locationObj.search);
    const val = (params.get('layout') || params.get('ftLayout') || '').trim().toLowerCase();
    return val === 'agent' || val === 'human' ? val : null;
  } catch {
    return null;
  }
}

/**
 * 在开发态按需挂载 FTEditor 工作台；生产态静默短路零加载。
 */
export function mountFtEditorIfDev(options = {}) {
  const locationObj = options.locationObj ?? (typeof globalThis.location !== 'undefined' ? globalThis.location : null);
  const windowObj = options.windowObj ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : null);
  const isDev =
    typeof options.isDev === 'boolean' ? options.isDev : detectDefaultDevEnvironment(locationObj);
  const initialLayoutPreset = options.initialLayoutPreset || getLayoutQueryPreset(locationObj) || 'human';

  if (!isDev) {
    return {
      isDev: false,
      mounted: false,
      reason: 'production_disabled',
      mountNow: async () => null,
      toggle: async () => false,
      dispose: () => {},
    };
  }

  const workbenchLoader =
    typeof options.workbenchLoader === 'function'
      ? options.workbenchLoader
      : () => import('./FtEditorWorkbench.js');
  const getContext = typeof options.getContext === 'function' ? options.getContext : () => ({});
  const toggleKey = String(options.toggleKey || 'F1');

  let workbenchInstance = null;
  let loadingPromise = null;
  let disposed = false;

  async function mountNow() {
    if (disposed) return null;
    if (workbenchInstance) {
      workbenchInstance.setVisible?.(true);
      return workbenchInstance;
    }
    if (!loadingPromise) {
      loadingPromise = Promise.resolve()
        .then(() => workbenchLoader())
        .then((mod) => {
          if (disposed) return null;
          const createFn = mod?.createFtEditorWorkbench;
          if (typeof createFn !== 'function') {
            throw new Error('FtEditorWorkbench 模块缺少 createFtEditorWorkbench 导出');
          }
          workbenchInstance = createFn({
            initialLayoutPreset,
            renderDebugBridge: options.renderDebugBridge || null,
            pipeline: options.pipeline || null,
            ...getContext(),
            ...(options.workbenchOptions || {}),
          });
          return workbenchInstance;
        })
        .catch((err) => {
          loadingPromise = null;
          if (options.silentOnMissingModule) {
            return null;
          }
          throw err;
        });
    }
    return loadingPromise;
  }

  async function toggle() {
    if (disposed) return false;
    if (!workbenchInstance) {
      await mountNow();
      return Boolean(workbenchInstance);
    }
    const nextVisible = !workbenchInstance.isVisible?.();
    workbenchInstance.setVisible?.(nextVisible);
    return nextVisible;
  }

  function onKeyDown(event) {
    if (event && event.key === toggleKey) {
      event.preventDefault?.();
      toggle();
    }
  }

  if (windowObj && typeof windowObj.addEventListener === 'function') {
    windowObj.addEventListener('keydown', onKeyDown);
  }

  const autoOpen = Boolean(options.autoOpen) || hasEditorQueryFlag(locationObj);
  if (autoOpen) {
    // 异步触发不阻塞游戏首屏初始化
    mountNow();
  }

  return {
    isDev: true,
    autoOpen,
    isMounted: () => Boolean(workbenchInstance),
    getWorkbench: () => workbenchInstance,
    mountNow,
    toggle,
    dispose() {
      disposed = true;
      if (windowObj && typeof windowObj.removeEventListener === 'function') {
        windowObj.removeEventListener('keydown', onKeyDown);
      }
      workbenchInstance?.dispose?.();
      workbenchInstance = null;
    },
  };
}
