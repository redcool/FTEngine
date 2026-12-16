// TouchSingleButtonOverlay.js — FTEngine v0.5.7.0 L2 废土科幻极简单主钮触屏 UI（<= 340L，零跨 L2 world/animation 依赖，0 空 catch）。
// 落实决策 #76/#77 铁律：废土科幻极简美学(0 emoji/纯内联 SVG) + 固定底板 0 重排 + 提示层 0 稳态 DOM + holdTargetFire/非战斗穿透/药钮 + 4 轮 +0/+0。

import {
  TOUCH_LAYOUT_MODE, createTouchSingleButtonGestureEngine, resolveTouchLayoutMode,
} from '@ft/common/input-actions/index.js';
import { computeSafeAreaLayout } from './SafeAreaLayoutAdapter.js';
import {
  TOUCH_OVERLAY_THEME_ID, TACTICAL_SVG_ICONS, TACTICAL_HINT_LABELS, WASTELAND_TOUCH_PALETTE,
  getModeAccentColor, buildBasePlateBezelSvg, buildDodgeRailMarkup, buildChargeRingBackground, buildTouchOverlayStyles,
} from './TouchOverlayTheme.js';

export const TOUCH_OVERLAY_MAX_Z_INDEX = 25;
export const AUTO_HIDE_CONTEXT_IDS = Object.freeze(['UI_MODAL', 'RPG_TACTICAL_BATTLE', 'OPTICS_SCOPE']);
export const CONTEXT_HINT_ICONS = TACTICAL_SVG_ICONS;
export { TOUCH_OVERLAY_THEME_ID };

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
  const onHoldTargetFire = typeof options.onHoldTargetFire === 'function' ? options.onHoldTargetFire : null;
  const onWorldPassThroughPick = typeof options.onWorldPassThroughPick === 'function' ? options.onWorldPassThroughPick : null;
  const showPotionSlot = Boolean(options.showPotionSlot);

  let viewportW = Math.max(240, Math.round(Number(options.viewportWidth || winObj?.innerWidth || 1280)));
  let viewportH = Math.max(320, Math.round(Number(options.viewportHeight || winObj?.innerHeight || 800)));
  let touchSimulated = Boolean(options.touchSimulated);
  let combatPassThroughLocked = Boolean(options.combatPassThroughLocked);
  let mounted = false, visible = false, domNodeCount = 0, prevHoldFireActive = false;
  let lastIconMode = '', lastLabel = '', lastAccent = '', lastChargeKey = '';
  const listenerBindings = [];

  const gestureEngine = createTouchSingleButtonGestureEngine({
    viewportWidth: viewportW, viewportHeight: viewportH, ...(options.gestureOptions || {}),
  });

  const hintState = { mode: 'attack', label: TACTICAL_HINT_LABELS.attack, chargeRatio: 0 };
  const basePlateRect = { left: 0, top: 0, width: 92, height: 92, bottom: 52 };
  const stateScratch = {
    mounted: false, visible: false, touchSimulated, themeId: TOUCH_OVERLAY_THEME_ID,
    layoutMode: resolveTouchLayoutMode(viewportW, viewportH),
    zIndex: Math.min(TOUCH_OVERLAY_MAX_Z_INDEX, Math.max(1, Math.trunc(Number(options.zIndex ?? TOUCH_OVERLAY_MAX_Z_INDEX)))),
    hiddenByContext: false, hintMode: 'attack', chargeRatio: 0, holdTargetFire: false,
    combatPassThroughLocked, basePlateWidth: 92, basePlateHeight: 92, gesture: gestureEngine.output,
  };

  let rootEl = null, cameraZoneEl = null, dodgeStripEl = null, leftStickEl = null, leftStickThumbEl = null;
  let mainBaseEl = null, bezelEl = null, hintLayerEl = null, chargeRingEl = null, hintIconEl = null, hintLabelEl = null, thumbDotEl = null, potionBtnEl = null;

  function addTrackedListener(target, type, fn) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn);
    listenerBindings.push([target, type, fn]);
  }

  function clearVirtualInputs() {
    gestureEngine.resetAll();
    if (prevHoldFireActive) {
      prevHoldFireActive = false;
      stateScratch.holdTargetFire = false;
      onHoldTargetFire?.(0, 0, false);
    }
    if (!inputComponent) return;
    inputComponent.injectVirtualAxis?.('Move', 0, 0);
    inputComponent.injectVirtualAxis?.('Look', 0, 0);
    inputComponent.injectVirtualButton?.('PrimaryAttack', false);
    inputComponent.injectVirtualButton?.('DodgeRoll', false);
    inputComponent.injectVirtualButton?.('DodgeOrSprint', false);
    inputComponent.injectVirtualButton?.('UseItemOrCycle', false);
  }

  function applyLayoutGeometry() {
    const mode = gestureEngine.setViewportSize(viewportW, viewportH);
    stateScratch.layoutMode = mode;
    inputComponent?.setViewportSize?.(viewportW, viewportH);
    if (!rootEl) return;

    const safe = computeSafeAreaLayout({ viewportWidth: viewportW, viewportHeight: viewportH, safeInsets, requestedBottomDeckHeightPx: 156 });
    const { bottom: insetB, left: insetL, right: insetR, top: insetT } = safe.safeInsets;
    const isPortrait = mode === TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN;
    const btnSize = 92, baseBottom = insetB + 52;

    basePlateRect.width = btnSize; basePlateRect.height = btnSize; basePlateRect.bottom = baseBottom;
    basePlateRect.left = isPortrait ? Math.round((viewportW - btnSize) * 0.5) : viewportW - insetR - 30 - btnSize;
    basePlateRect.top = viewportH - baseBottom - btnSize;
    stateScratch.basePlateWidth = btnSize; stateScratch.basePlateHeight = btnSize;

    // 固定底板层仅在视口尺寸/布局切换时定位，运行期推杆/蓄力/切图标 0 变动（0 重排）
    setStyles(mainBaseEl, { left: `${basePlateRect.left}px`, top: `${basePlateRect.top}px`, width: `${btnSize}px`, height: `${btnSize}px` });
    setStyles(dodgeStripEl, {
      bottom: `${insetB + 8}px`, height: '34px',
      left: isPortrait ? `${Math.max(18, insetL + 18)}px` : `${Math.round(viewportW * 0.34)}px`,
      right: isPortrait ? `${Math.max(18, insetR + 18)}px` : `${Math.round(viewportW * 0.34)}px`,
    });
    setStyles(leftStickEl, { display: isPortrait ? 'none' : 'flex', left: `${insetL + 28}px`, bottom: `${insetB + 46}px` });
    setStyles(cameraZoneEl, { top: `${insetT + 48}px`, bottom: `${baseBottom + btnSize + 10}px` });
    if (potionBtnEl) {
      const potLeft = isPortrait ? Math.min(viewportW - 60, basePlateRect.left + btnSize + 18) : Math.max(18, basePlateRect.left - 66);
      setStyles(potionBtnEl, { display: showPotionSlot ? 'flex' : 'none', left: `${potLeft}px`, top: `${basePlateRect.top + 22}px` });
    }
  }

  function refreshHintLayer() {
    if (!hintLayerEl) return;
    const g = gestureEngine.output;
    const holdFire = Boolean(g.holdTargetFire);
    const ratio = Math.max(hintState.chargeRatio, g.mainChargeRatio || 0);
    const effectiveMode = holdFire ? 'ranged' : hintState.mode;
    const label = holdFire ? TACTICAL_HINT_LABELS.ranged : (hintState.label || TACTICAL_HINT_LABELS[effectiveMode] || TACTICAL_HINT_LABELS.attack);
    const accent = getModeAccentColor(effectiveMode, holdFire);

    stateScratch.hintMode = effectiveMode; stateScratch.chargeRatio = ratio; stateScratch.holdTargetFire = holdFire;

    if (hintIconEl && lastIconMode !== effectiveMode) {
      lastIconMode = effectiveMode;
      hintIconEl.innerHTML = TACTICAL_SVG_ICONS[effectiveMode] || TACTICAL_SVG_ICONS.attack;
    }
    if (hintIconEl && lastAccent !== accent) {
      lastAccent = accent;
      hintIconEl.style.color = accent;
      if (mainBaseEl) mainBaseEl.style.borderColor = holdFire ? WASTELAND_TOUCH_PALETTE.cyan : WASTELAND_TOUCH_PALETTE.chassisRim;
    }
    if (hintLabelEl && lastLabel !== label) { lastLabel = label; hintLabelEl.textContent = label; }
    if (chargeRingEl) {
      const chargeKey = holdFire ? 'fire' : String(Math.round(Math.max(0, Math.min(1, ratio)) * 360));
      if (chargeKey !== lastChargeKey) {
        lastChargeKey = chargeKey;
        chargeRingEl.style.background = buildChargeRingBackground(ratio, holdFire);
        chargeRingEl.style.opacity = (holdFire || ratio > 0.005) ? '1' : '0';
      }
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
    if (dev === 'gamepad' && touchSimulated) { touchSimulated = false; stateScratch.touchSimulated = false; }
    const blocked = hasBlockingContext(snap?.activeContextIds);
    const nextVisible = !blocked && (dev === 'touch' || touchSimulated);
    stateScratch.hiddenByContext = blocked;

    if (nextVisible !== visible) {
      visible = nextVisible;
      stateScratch.visible = visible;
      if (!visible) clearVirtualInputs();
    }
    if (rootEl) { rootEl.style.display = visible ? 'block' : 'none'; rootEl.style.pointerEvents = 'none'; }
    const zonePe = visible ? 'auto' : 'none';
    if (cameraZoneEl) cameraZoneEl.style.pointerEvents = zonePe;
    if (dodgeStripEl) dodgeStripEl.style.pointerEvents = zonePe;
    if (mainBaseEl) mainBaseEl.style.pointerEvents = zonePe;
    if (potionBtnEl) potionBtnEl.style.pointerEvents = visible && showPotionSlot ? 'auto' : 'none';
    if (leftStickEl) leftStickEl.style.pointerEvents = visible && stateScratch.layoutMode !== TOUCH_LAYOUT_MODE.PORTRAIT_SINGLE_BTN ? 'auto' : 'none';
    return visible;
  }

  function bindZonePointer(el, zoneName) {
    const getPid = (ev) => (Number.isFinite(Number(ev?.pointerId)) ? Number(ev.pointerId) : 1);
    addTrackedListener(el, 'pointerdown', (ev) => {
      if (!visible) return;
      ev.preventDefault?.();
      gestureEngine.handlePointerDown(getPid(ev), zoneName, ev.clientX ?? 0, ev.clientY ?? 0);
    });
    addTrackedListener(el, 'pointermove', (ev) => { if (visible) gestureEngine.handlePointerMove(getPid(ev), ev.clientX ?? 0, ev.clientY ?? 0); });
    addTrackedListener(el, 'pointerup', (ev) => gestureEngine.handlePointerUp(getPid(ev), ev.clientX ?? 0, ev.clientY ?? 0));
    addTrackedListener(el, 'pointercancel', (ev) => gestureEngine.handlePointerCancel(getPid(ev)));
  }

  function mount() {
    if (mounted) return true;
    if (!docObj || !container) { mounted = true; stateScratch.mounted = true; syncVisibility(); return true; }
    const styles = buildTouchOverlayStyles(stateScratch.zIndex);
    const mk = (tag, styleMap, id) => {
      const node = docObj.createElement(tag);
      if (id) node.id = id;
      setStyles(node, styleMap);
      domNodeCount += 1;
      return node;
    };

    rootEl = mk('div', styles.root, 'ft-touch-single-btn-overlay');
    cameraZoneEl = mk('div', styles.cameraZone, 'ft-touch-camera-zone');
    dodgeStripEl = mk('div', styles.dodgeStrip, 'ft-touch-dodge-strip');
    dodgeStripEl.innerHTML = buildDodgeRailMarkup();
    leftStickEl = mk('div', styles.leftStick, 'ft-touch-left-stick');
    leftStickThumbEl = mk('div', styles.leftStickThumb);
    leftStickEl.appendChild(leftStickThumbEl);

    mainBaseEl = mk('div', styles.mainBase, 'ft-touch-main-base');
    bezelEl = mk('div', { position: 'absolute', inset: '0', pointerEvents: 'none' }, 'ft-touch-base-bezel');
    bezelEl.innerHTML = buildBasePlateBezelSvg(92);
    hintLayerEl = mk('div', styles.hintLayer, 'ft-touch-hint-layer');
    chargeRingEl = mk('div', styles.chargeRing);
    hintIconEl = mk('span', styles.hintIcon, 'ft-touch-hint-icon');
    hintLabelEl = mk('span', styles.hintLabel, 'ft-touch-hint-label');
    thumbDotEl = mk('div', styles.thumbDot);
    hintLayerEl.appendChild(chargeRingEl); hintLayerEl.appendChild(hintIconEl);
    hintLayerEl.appendChild(hintLabelEl); hintLayerEl.appendChild(thumbDotEl);
    mainBaseEl.appendChild(bezelEl); mainBaseEl.appendChild(hintLayerEl);

    potionBtnEl = mk('div', styles.potionBtn, 'ft-touch-potion-slot');
    potionBtnEl.innerHTML = `${TACTICAL_SVG_ICONS.potion}<span style="margin-top:2px;color:#E6ECEF;">${TACTICAL_HINT_LABELS.potion}</span>`;

    rootEl.appendChild(cameraZoneEl); rootEl.appendChild(dodgeStripEl);
    rootEl.appendChild(leftStickEl); rootEl.appendChild(mainBaseEl); rootEl.appendChild(potionBtnEl);
    container.appendChild(rootEl);

    bindZonePointer(cameraZoneEl, 'camera_zone'); bindZonePointer(dodgeStripEl, 'dodge_strip');
    bindZonePointer(leftStickEl, 'left_stick'); bindZonePointer(mainBaseEl, 'main_button');
    addTrackedListener(potionBtnEl, 'pointerdown', (ev) => {
      if (!visible || !showPotionSlot) return;
      ev.preventDefault?.();
      inputComponent?.injectVirtualButton?.('UseItemOrCycle', true);
    });
    addTrackedListener(potionBtnEl, 'pointerup', () => inputComponent?.injectVirtualButton?.('UseItemOrCycle', false));
    addTrackedListener(potionBtnEl, 'pointercancel', () => inputComponent?.injectVirtualButton?.('UseItemOrCycle', false));
    if (winObj) addTrackedListener(winObj, 'resize', () => setViewportSize(winObj.innerWidth, winObj.innerHeight));

    mounted = true; stateScratch.mounted = true;
    lastIconMode = lastLabel = lastAccent = lastChargeKey = '';
    applyLayoutGeometry(); refreshHintLayer(); syncVisibility();
    return true;
  }

  function setViewportSize(width, height) {
    viewportW = Math.max(240, Math.round(Number(width) || viewportW));
    viewportH = Math.max(320, Math.round(Number(height) || viewportH));
    applyLayoutGeometry(); syncVisibility();
    return stateScratch.layoutMode;
  }

  function setTouchSimulated(enabled) {
    touchSimulated = Boolean(enabled);
    stateScratch.touchSimulated = touchSimulated;
    inputComponent?.setTouchSimulated?.(touchSimulated);
    syncVisibility();
    return visible;
  }

  function setCombatPassThroughLocked(locked) {
    combatPassThroughLocked = Boolean(locked);
    stateScratch.combatPassThroughLocked = combatPassThroughLocked;
    return combatPassThroughLocked;
  }

  function setContextHint(nextHint) {
    if (!nextHint || typeof nextHint !== 'object') return;
    if (nextHint.mode) hintState.mode = String(nextHint.mode);
    hintState.label = nextHint.label !== undefined ? String(nextHint.label) : (TACTICAL_HINT_LABELS[hintState.mode] || TACTICAL_HINT_LABELS.attack);
    hintState.chargeRatio = Number.isFinite(Number(nextHint.chargeRatio)) ? Math.max(0, Math.min(1, Number(nextHint.chargeRatio))) : 0;
    if (nextHint.allowPassThroughInteract !== undefined) setCombatPassThroughLocked(!nextHint.allowPassThroughInteract);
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
    if (g.holdTargetFire) {
      prevHoldFireActive = true;
      onHoldTargetFire?.(g.holdTargetFireX, g.holdTargetFireY, true);
    } else if (prevHoldFireActive) {
      prevHoldFireActive = false;
      onHoldTargetFire?.(g.holdTargetFireX, g.holdTargetFireY, false);
    }
    if (g.mainButtonTapPosValid && !combatPassThroughLocked && onWorldPassThroughPick) {
      onWorldPassThroughPick(g.mainButtonTapScreenPos.x, g.mainButtonTapScreenPos.y);
    }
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
    rootEl = cameraZoneEl = dodgeStripEl = leftStickEl = leftStickThumbEl = potionBtnEl = null;
    mainBaseEl = bezelEl = hintLayerEl = chargeRingEl = hintIconEl = hintLabelEl = thumbDotEl = null;
    mounted = false; visible = false; domNodeCount = 0;
    stateScratch.mounted = false; stateScratch.visible = false;
  }

  return {
    mount, dispose, update, setViewportSize, setTouchSimulated, setCombatPassThroughLocked, setContextHint, gestureEngine,
    getState: () => stateScratch,
    getBasePlateRect: () => basePlateRect,
    getElements: () => ({ rootEl, mainBaseEl, bezelEl, hintLayerEl, leftStickEl, dodgeStripEl, cameraZoneEl, potionBtnEl }),
    getDebugCounts: () => ({ domNodeCount, listenerCount: listenerBindings.length }),
  };
}
