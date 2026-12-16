// TouchSingleButtonOverlay.js — FTEngine v0.5.6.0 L2 单主钮触屏 UI 呈现层（<= 350L，零跨 L2 world/animation 依赖，0 空 catch）。
// 落实圆桌 M-20261216-TOUCH-SINGLE-BTN 条款 #1/#3/#5/#6：
//   1. 固定底板层（位置/宽高稳态 0 变更、0 重排）+ 上层提示层（纯数据 contextHint 驱动图标/充能环/推杆点，0 新建 DOM）；
//   2. 仅在 activeDevice === 'touch' 或 ?touchSim=1 / input.TouchOverlay on 显示，严禁 PC 桌面 1280x800 误弹，插手柄自动隐让；
//   3. z-index <= 25；UI_MODAL(300) / RPG_TACTICAL_BATTLE(250) / OPTICS_SCOPE(220) 激活自动隐藏 + pointer-events:none + 清轴清锁存；
//   4. 全区 touch-action:none、pointercancel 等同抬起清零、叠加 SafeAreaLayoutAdapter 底部护边距、4 轮 mount/dispose +0/+0。

import {
  TOUCH_LAYOUT_MODE,
  createTouchSingleButtonGestureEngine,
  resolveTouchLayoutMode,
} from '@ft/common/input-actions/index.js';
import { computeSafeAreaLayout } from './SafeAreaLayoutAdapter.js';

export const TOUCH_OVERLAY_MAX_Z_INDEX = 25;
export const AUTO_HIDE_CONTEXT_IDS = Object.freeze(['UI_MODAL', 'RPG_TACTICAL_BATTLE', 'OPTICS_SCOPE']);
export const CONTEXT_HINT_ICONS = Object.freeze({ attack: '⚔️', ranged: '🎯', interact: '✋', execute: '💥', guard: '🛡️' });
const CONTEXT_HINT_LABELS = Object.freeze({ attack: '攻击', ranged: '射击', interact: '互动', execute: '处决', guard: '防御' });

function hasBlockingContext(activeIds) {
  if (!Array.isArray(activeIds)) return false;
  for (let i = 0; i < activeIds.length; i += 1) {
    if (AUTO_HIDE_CONTEXT_IDS.includes(activeIds[i])) return true;
  }
  return false;
}

function setStyles(el, map) {
  if (!el || !el.style) return;
  for (const k in map) el.style[k] = map[k];
}

export function createTouchSingleButtonOverlay(options = {}) {
  const inputComponent = options.inputComponent || null;
  const docObj = options.documentObj ?? (typeof document !== 'undefined' ? document : null);
  const winObj = options.windowObj ?? (typeof window !== 'undefined' ? window : null);
  const container = options.container || docObj?.body || null;
  const safeInsets = options.safeInsets || { top: 0, right: 0, bottom: 0, left: 0 };
  const onWorldTap = typeof options.onWorldTap === 'function' ? options.onWorldTap : null;
  const onCameraTakeover = typeof options.onCameraTakeover === 'function' ? options.onCameraTakeover : null;

  let viewportW = Math.max(240, Math.round(Number(options.viewportWidth || winObj?.innerWidth || 1280)));
  let viewportH = Math.max(320, Math.round(Number(options.viewportHeight || winObj?.innerHeight || 800)));
  let touchSimulated = Boolean(options.touchSimulated);
  let mounted = false;
  let visible = false;
  let domNodeCount = 0;
  const listenerBindings = [];

  const gestureEngine = createTouchSingleButtonGestureEngine({
    viewportWidth: viewportW, viewportHeight: viewportH, ...(options.gestureOptions || {}),
  });

  const hintState = { mode: 'attack', label: '攻击', chargeRatio: 0 };
  const basePlateRect = { left: 0, top: 0, width: 92, height: 92, bottom: 52 };
  const stateScratch = {
    mounted: false, visible: false, touchSimulated,
    layoutMode: resolveTouchLayoutMode(viewportW, viewportH),
    zIndex: Math.min(TOUCH_OVERLAY_MAX_Z_INDEX, Math.max(1, Math.trunc(Number(options.zIndex ?? TOUCH_OVERLAY_MAX_Z_INDEX)))),
    hiddenByContext: false, hintMode: 'attack', chargeRatio: 0,
    basePlateWidth: 92, basePlateHeight: 92, gesture: gestureEngine.output,
  };

  let rootEl = null, cameraZoneEl = null, dodgeStripEl = null, leftStickEl = null, leftStickThumbEl = null;
  let mainBaseEl = null, hintLayerEl = null, chargeRingEl = null, hintIconEl = null, hintLabelEl = null, thumbDotEl = null;

  function addTrackedListener(target, type, fn) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn);
    listenerBindings.push([target, type, fn]);
  }

  function clearVirtualInputs() {
    gestureEngine.resetAll();
    if (!inputComponent) return;
    inputComponent.injectVirtualAxis?.('Move', 0, 0);
    inputComponent.injectVirtualAxis?.('Look', 0, 0);
    inputComponent.injectVirtualButton?.('PrimaryAttack', false);
    inputComponent.injectVirtualButton?.('DodgeRoll', false);
    inputComponent.injectVirtualButton?.('DodgeOrSprint', false);
  }

  function applyLayoutGeometry() {
    const mode = gestureEngine.setViewportSize(viewportW, viewportH);
    stateScratch.layoutMode = mode;
    inputComponent?.setViewportSize?.(viewportW, viewportH);
    if (!rootEl) return;

    const safe = computeSafeAreaLayout({ viewportWidth: viewportW, viewportHeight: viewportH, safeInsets, requestedBottomDeckHeightPx: 156 });
    const insetB = safe.safeInsets.bottom;
    const insetL = safe.safeInsets.left;
    const insetR = safe.safeInsets.right;
    const isPortrait = mode === TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN;
    const btnSize = 92;
    const baseBottom = insetB + 52;

    basePlateRect.width = btnSize;
    basePlateRect.height = btnSize;
    basePlateRect.bottom = baseBottom;
    basePlateRect.left = isPortrait ? Math.round((viewportW - btnSize) * 0.5) : viewportW - insetR - 30 - btnSize;
    basePlateRect.top = viewportH - baseBottom - btnSize;
    stateScratch.basePlateWidth = btnSize;
    stateScratch.basePlateHeight = btnSize;

    // 固定底板层仅在视口尺寸/布局模式切换时定位，运行期推杆/蓄力/切图标零变动（0 重排）
    setStyles(mainBaseEl, { left: `${basePlateRect.left}px`, top: `${basePlateRect.top}px`, width: `${btnSize}px`, height: `${btnSize}px` });
    setStyles(dodgeStripEl, {
      bottom: `${insetB + 6}px`, height: '38px',
      left: isPortrait ? `${Math.max(16, insetL + 16)}px` : `${Math.round(viewportW * 0.34)}px`,
      right: isPortrait ? `${Math.max(16, insetR + 16)}px` : `${Math.round(viewportW * 0.34)}px`,
    });
    setStyles(leftStickEl, { display: isPortrait ? 'none' : 'flex', left: `${insetL + 28}px`, bottom: `${insetB + 46}px` });
    setStyles(cameraZoneEl, { top: `${safe.safeInsets.top + 48}px`, bottom: `${baseBottom + btnSize + 10}px` });
  }

  function refreshHintLayer() {
    if (!hintLayerEl) return;
    const g = gestureEngine.output;
    const ratio = Math.max(hintState.chargeRatio, g.mainChargeRatio || 0);
    stateScratch.hintMode = hintState.mode;
    stateScratch.chargeRatio = ratio;

    const icon = CONTEXT_HINT_ICONS[hintState.mode] || CONTEXT_HINT_ICONS.attack;
    const label = hintState.label || CONTEXT_HINT_LABELS[hintState.mode] || '攻击';
    if (hintIconEl && hintIconEl.textContent !== icon) hintIconEl.textContent = icon;
    if (hintLabelEl && hintLabelEl.textContent !== label) hintLabelEl.textContent = label;
    if (chargeRingEl) {
      const deg = Math.round(Math.max(0, Math.min(1, ratio)) * 360);
      chargeRingEl.style.background = deg > 0 ? `conic-gradient(#fbbf24 ${deg}deg, rgba(56,189,248,0.18) ${deg}deg)` : 'none';
      chargeRingEl.style.opacity = deg > 0 ? '1' : '0';
    }
    if (thumbDotEl) {
      const showThumb = g.mainState === 'move_drag' && (g.mainThumbOffsetX !== 0 || g.mainThumbOffsetY !== 0);
      thumbDotEl.style.opacity = showThumb ? '1' : '0';
      thumbDotEl.style.transform = `translate3d(${Math.round(g.mainThumbOffsetX * 0.55)}px, ${Math.round(g.mainThumbOffsetY * 0.55)}px, 0)`;
    }
    if (leftStickThumbEl && stateScratch.layoutMode !== TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN) {
      leftStickThumbEl.style.transform = `translate3d(${Math.round(g.moveX * 34)}px, ${Math.round(-g.moveY * 34)}px, 0)`;
    }
  }

  function syncVisibility() {
    const snap = inputComponent?.snapshot || null;
    const dev = snap?.activeDevice || 'keyboard_mouse';
    if (dev === 'gamepad' && touchSimulated) {
      touchSimulated = false;
      stateScratch.touchSimulated = false;
    }
    const blocked = hasBlockingContext(snap?.activeContextIds);
    const nextVisible = !blocked && (dev === 'touch' || touchSimulated);
    stateScratch.hiddenByContext = blocked;

    if (nextVisible !== visible) {
      visible = nextVisible;
      stateScratch.visible = visible;
      if (!visible) clearVirtualInputs();
    }
    if (rootEl) {
      rootEl.style.display = visible ? 'block' : 'none';
      rootEl.style.pointerEvents = 'none';
    }
    const zonePe = visible ? 'auto' : 'none';
    if (cameraZoneEl) cameraZoneEl.style.pointerEvents = zonePe;
    if (dodgeStripEl) dodgeStripEl.style.pointerEvents = zonePe;
    if (mainBaseEl) mainBaseEl.style.pointerEvents = zonePe;
    if (leftStickEl) leftStickEl.style.pointerEvents = visible && stateScratch.layoutMode !== TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN ? 'auto' : 'none';
    return visible;
  }

  function bindZonePointer(el, zoneName) {
    const getPid = (ev) => (Number.isFinite(Number(ev?.pointerId)) ? Number(ev.pointerId) : 1);
    addTrackedListener(el, 'pointerdown', (ev) => {
      if (!visible) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      gestureEngine.handlePointerDown(getPid(ev), zoneName, ev.clientX ?? 0, ev.clientY ?? 0);
    });
    addTrackedListener(el, 'pointermove', (ev) => {
      if (visible) gestureEngine.handlePointerMove(getPid(ev), ev.clientX ?? 0, ev.clientY ?? 0);
    });
    addTrackedListener(el, 'pointerup', (ev) => gestureEngine.handlePointerUp(getPid(ev), ev.clientX ?? 0, ev.clientY ?? 0));
    addTrackedListener(el, 'pointercancel', (ev) => gestureEngine.handlePointerCancel(getPid(ev)));
  }

  function mount() {
    if (mounted) return true;
    if (!docObj || !container) {
      mounted = true;
      stateScratch.mounted = true;
      syncVisibility();
      return true;
    }
    const mk = (tag, styles, id) => {
      const node = docObj.createElement(tag);
      if (id) node.id = id;
      setStyles(node, styles);
      domNodeCount += 1;
      return node;
    };

    rootEl = mk('div', {
      position: 'fixed', inset: '0', zIndex: String(stateScratch.zIndex),
      pointerEvents: 'none', touchAction: 'none', userSelect: 'none', display: 'none',
    }, 'ft-touch-single-btn-overlay');

    cameraZoneEl = mk('div', { position: 'fixed', left: '0', right: '0', top: '48px', bottom: '160px', pointerEvents: 'none', touchAction: 'none' }, 'ft-touch-camera-zone');
    dodgeStripEl = mk('div', {
      position: 'fixed', bottom: '6px', height: '38px', borderRadius: '999px',
      background: 'rgba(15,23,42,0.48)', border: '1px dashed rgba(56,189,248,0.52)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: '11px', color: 'rgba(186,230,253,0.95)', pointerEvents: 'none', touchAction: 'none',
    }, 'ft-touch-dodge-strip');
    dodgeStripEl.textContent = '⇄ 快速划屏翻滚';

    leftStickEl = mk('div', {
      position: 'fixed', width: '112px', height: '112px', borderRadius: '999px',
      background: 'rgba(15,23,42,0.56)', border: '2px solid rgba(56,189,248,0.62)',
      display: 'none', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', touchAction: 'none',
    }, 'ft-touch-left-stick');
    leftStickThumbEl = mk('div', {
      width: '40px', height: '40px', borderRadius: '999px', pointerEvents: 'none',
      background: 'rgba(56,189,248,0.75)', border: '2px solid #e0f2fe',
    });
    leftStickEl.appendChild(leftStickThumbEl);

    mainBaseEl = mk('div', {
      position: 'fixed', width: '92px', height: '92px', borderRadius: '999px',
      background: 'radial-gradient(circle at 35% 30%, rgba(30,58,95,0.92), rgba(9,17,31,0.95))',
      border: '2.5px solid rgba(56,189,248,0.86)', boxShadow: '0 8px 24px rgba(0,0,0,0.48)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', touchAction: 'none',
    }, 'ft-touch-main-base');

    hintLayerEl = mk('div', {
      position: 'absolute', inset: '0', borderRadius: '999px', pointerEvents: 'none',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    }, 'ft-touch-hint-layer');
    chargeRingEl = mk('div', {
      position: 'absolute', inset: '-4px', borderRadius: '999px', pointerEvents: 'none',
      opacity: '0', mask: 'radial-gradient(farthest-side, transparent calc(100% - 5px), #000 0)',
    });
    hintIconEl = mk('span', { fontSize: '26px', lineHeight: '1', pointerEvents: 'none' });
    hintLabelEl = mk('span', { fontSize: '11px', marginTop: '3px', color: '#e0f2fe', fontWeight: '600', pointerEvents: 'none' });
    thumbDotEl = mk('div', {
      position: 'absolute', width: '24px', height: '24px', borderRadius: '999px', pointerEvents: 'none',
      background: 'rgba(251,191,36,0.75)', border: '2px solid #fef3c7', opacity: '0',
    });

    hintLayerEl.appendChild(chargeRingEl);
    hintLayerEl.appendChild(hintIconEl);
    hintLayerEl.appendChild(hintLabelEl);
    hintLayerEl.appendChild(thumbDotEl);
    mainBaseEl.appendChild(hintLayerEl);

    rootEl.appendChild(cameraZoneEl);
    rootEl.appendChild(dodgeStripEl);
    rootEl.appendChild(leftStickEl);
    rootEl.appendChild(mainBaseEl);
    container.appendChild(rootEl);

    bindZonePointer(cameraZoneEl, 'camera_zone');
    bindZonePointer(dodgeStripEl, 'dodge_strip');
    bindZonePointer(leftStickEl, 'left_stick');
    bindZonePointer(mainBaseEl, 'main_button');
    if (winObj) addTrackedListener(winObj, 'resize', () => setViewportSize(winObj.innerWidth, winObj.innerHeight));

    mounted = true;
    stateScratch.mounted = true;
    applyLayoutGeometry();
    refreshHintLayer();
    syncVisibility();
    return true;
  }

  function setViewportSize(width, height) {
    viewportW = Math.max(240, Math.round(Number(width) || viewportW));
    viewportH = Math.max(320, Math.round(Number(height) || viewportH));
    applyLayoutGeometry();
    syncVisibility();
    return stateScratch.layoutMode;
  }

  function setTouchSimulated(enabled) {
    touchSimulated = Boolean(enabled);
    stateScratch.touchSimulated = touchSimulated;
    inputComponent?.setTouchSimulated?.(touchSimulated);
    syncVisibility();
    return visible;
  }

  function setContextHint(nextHint) {
    if (!nextHint || typeof nextHint !== 'object') return;
    if (nextHint.mode) hintState.mode = String(nextHint.mode);
    hintState.label = nextHint.label !== undefined ? String(nextHint.label) : (CONTEXT_HINT_LABELS[hintState.mode] || '攻击');
    hintState.chargeRatio = Number.isFinite(Number(nextHint.chargeRatio)) ? Math.max(0, Math.min(1, Number(nextHint.chargeRatio))) : 0;
    refreshHintLayer();
  }

  function update(dtSeconds = 1 / 60, nowSec) {
    if (!syncVisibility()) return stateScratch;
    const g = gestureEngine.step(dtSeconds, nowSec);
    if (inputComponent) {
      inputComponent.injectVirtualAxis?.('Move', g.moveX, g.moveY);
      inputComponent.injectVirtualAxis?.('Look', g.lookDeltaX, g.lookDeltaY);
      const isPortrait = stateScratch.layoutMode === TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN;
      inputComponent.injectVirtualButton?.('PrimaryAttack', isPortrait ? (g.mainTapTriggered || g.mainCharging) : g.mainPrimaryDown);
      inputComponent.injectVirtualButton?.('DodgeRoll', Boolean(g.dodgeRollTriggered));
      inputComponent.injectVirtualButton?.('DodgeOrSprint', Boolean(g.sprintActive));
    }
    if (g.cameraTakeover && onCameraTakeover) onCameraTakeover(g.lookDeltaX, g.lookDeltaY);
    if (g.worldTapTriggered && onWorldTap) onWorldTap(g.worldTapX, g.worldTapY);
    refreshHintLayer();
    return stateScratch;
  }

  function dispose() {
    clearVirtualInputs();
    for (let i = 0; i < listenerBindings.length; i += 1) {
      const [target, type, fn] = listenerBindings[i];
      if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, fn);
    }
    listenerBindings.length = 0;
    if (rootEl && rootEl.parentNode && typeof rootEl.parentNode.removeChild === 'function') rootEl.parentNode.removeChild(rootEl);
    rootEl = cameraZoneEl = dodgeStripEl = leftStickEl = leftStickThumbEl = null;
    mainBaseEl = hintLayerEl = chargeRingEl = hintIconEl = hintLabelEl = thumbDotEl = null;
    mounted = false;
    visible = false;
    domNodeCount = 0;
    stateScratch.mounted = false;
    stateScratch.visible = false;
  }

  return {
    mount, dispose, update, setViewportSize, setTouchSimulated, setContextHint, gestureEngine,
    getState: () => stateScratch,
    getBasePlateRect: () => basePlateRect,
    getElements: () => ({ rootEl, mainBaseEl, hintLayerEl, leftStickEl, dodgeStripEl, cameraZoneEl }),
    getDebugCounts: () => ({ domNodeCount, listenerCount: listenerBindings.length }),
  };
}
