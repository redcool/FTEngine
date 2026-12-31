// WorldOverheadHudOverlay.js — 零每帧 DOM 分配的池化世界空间头顶标牌覆层（NPC 名牌+?/! 图标 + 战斗 ▼ 箭头与迷你 HP-EN-HT 三槽条）。
// 零外网 CDN，固定节点池复用，transform: translate3d GPU 合成。

import {
  OVERHEAD_MODES,
  OVERHEAD_RENDER_PASS_ORDER,
  OVERHEAD_VIEWPORT_SPACE,
  isNpcOverheadMode,
  resolveOverheadLayouts,
  getLastSuppressedOverheadInFogCount,
} from './WorldOverheadAnchorProjector.js';

const STYLE_ID = 'ft-world-overhead-ui-styles';

const OVERHEAD_CSS = `
  .ft-oh-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
    z-index: 18;
    font-family: "Microsoft YaHei UI", system-ui, sans-serif;
  }
  .ft-oh-slot {
    position: absolute;
    left: 0;
    top: 0;
    will-change: transform, opacity;
    display: none;
    flex-direction: column;
    align-items: center;
    transform-origin: center bottom;
  }
  .ft-oh-slot.active { display: flex; }
  .ft-oh-quest {
    font-weight: 900;
    font-size: 18px;
    line-height: 1;
    margin-bottom: 2px;
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.9);
    animation: ftOhBob 1.3s ease-in-out infinite;
  }
  .ft-oh-name {
    padding: 2px 7px;
    border-radius: 4px;
    background: rgba(15, 20, 28, 0.86);
    border: 1px solid rgba(148, 163, 184, 0.45);
    color: #f1f5f9;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    letter-spacing: 0.02em;
  }
  .ft-oh-turn-arrow {
    font-size: 15px;
    line-height: 1;
    color: #facc15;
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.95);
    margin-bottom: 2px;
    animation: ftOhBob 0.85s ease-in-out infinite;
  }
  .ft-oh-bars {
    width: 66px;
    padding: 3px 4px;
    border-radius: 4px;
    background: rgba(12, 16, 23, 0.88);
    border: 1px solid rgba(100, 116, 139, 0.55);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ft-oh-bar-track {
    width: 100%;
    height: 4px;
    border-radius: 2px;
    background: rgba(30, 41, 59, 0.95);
    overflow: hidden;
  }
  .ft-oh-bar-fill {
    height: 100%;
    width: 100%;
    transition: width 90ms linear;
  }
  .ft-oh-bar-fill.overheat {
    animation: ftOhOverheatPulse 0.45s ease-in-out infinite alternate;
  }
  @keyframes ftOhBob {
    0%, 100% { transform: translateY(0px); }
    50% { transform: translateY(-4px); }
  }
  @keyframes ftOhOverheatPulse {
    from { opacity: 1; filter: brightness(1.0); }
    to { opacity: 0.55; filter: brightness(1.45); }
  }
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = OVERHEAD_CSS;
  document.head.appendChild(style);
}

/**
 * 创建固定 DOM 池化世界空间头顶标牌覆层（0 每帧 DOM 创建/销毁）。
 */
export function createWorldOverheadHudOverlay({
  container = null,
  poolSize = 24,
  fogVisibilityResolver = null,
} = {}) {
  if (typeof document === 'undefined') {
    throw new Error('createWorldOverheadHudOverlay 需要在浏览器 DOM 环境中挂载');
  }
  ensureStyles();

  const capacity = Math.max(4, Math.min(128, Math.floor(Number(poolSize) || 24)));
  const layer = document.createElement('div');
  layer.className = 'ft-oh-layer';
  (container || document.body).appendChild(layer);

  const slots = [];
  for (let i = 0; i < capacity; i += 1) {
    const root = document.createElement('div');
    root.className = 'ft-oh-slot';
    const questEl = document.createElement('div');
    questEl.className = 'ft-oh-quest';
    const arrowEl = document.createElement('div');
    arrowEl.className = 'ft-oh-turn-arrow';
    arrowEl.textContent = '▼';
    const nameEl = document.createElement('div');
    nameEl.className = 'ft-oh-name';
    const barsEl = document.createElement('div');
    barsEl.className = 'ft-oh-bars';
    const makeBarFill = (barKey) => {
      const track = document.createElement('div');
      track.className = 'ft-oh-bar-track';
      const fill = document.createElement('div');
      fill.className = 'ft-oh-bar-fill';
      fill.dataset.bar = barKey;
      track.appendChild(fill);
      barsEl.appendChild(track);
      return fill;
    };
    const hpFill = makeBarFill('hp');
    const enFill = makeBarFill('en');
    const htFill = makeBarFill('ht');
    root.append(questEl, arrowEl, nameEl, barsEl);
    layer.appendChild(root);
    slots.push({ root, questEl, arrowEl, nameEl, barsEl, hpFill, enFill, htFill });
  }

  let activeCount = 0;
  let syncFrames = 0;
  let suppressedOverheadInFogCount = 0;
  let boundFogResolver = typeof fogVisibilityResolver === 'function' ? fogVisibilityResolver : null;

  function setFogVisibilityResolver(resolver) {
    boundFogResolver = typeof resolver === 'function' ? resolver : null;
  }

  function syncFrame(anchors = [], projectionOptions = {}) {
    const effectiveOptions =
      projectionOptions.fogVisibilityResolver || !boundFogResolver
        ? projectionOptions
        : { ...projectionOptions, fogVisibilityResolver: boundFogResolver };
    const layouts = resolveOverheadLayouts(anchors, effectiveOptions);
    suppressedOverheadInFogCount = getLastSuppressedOverheadInFogCount();
    const count = Math.min(layouts.length, capacity);
    activeCount = count;
    syncFrames += 1;

    for (let i = 0; i < count; i += 1) {
      const item = layouts[i];
      const slot = slots[i];
      slot.root.classList.add('active');
      const scale = item.projectedScale ?? 1;
      slot.root.style.transform = `translate3d(${item.screenX}px, ${item.screenY}px, 0) translate(-50%, -100%) scale(${scale})`;
      slot.root.style.opacity = String(item.opacity);
      slot.root.style.zIndex = String(1000 - i);

      if (isNpcOverheadMode(item.mode)) {
        slot.arrowEl.style.display = 'none';
        slot.barsEl.style.display = 'none';
        slot.nameEl.style.display = item.name ? 'block' : 'none';
        slot.nameEl.textContent = item.name;
        if (item.questMarker) {
          slot.questEl.style.display = 'block';
          slot.questEl.textContent = item.questMarker.symbol;
          slot.questEl.style.color = item.questMarker.colorHex;
        } else {
          slot.questEl.style.display = 'none';
        }
      } else {
        slot.questEl.style.display = 'none';
        slot.arrowEl.style.display = item.isActiveTurn ? 'block' : 'none';
        slot.nameEl.style.display = item.name ? 'block' : 'none';
        slot.nameEl.textContent = item.name;
        slot.barsEl.style.display = 'flex';
        if (item.bars) {
          slot.hpFill.style.width = `${item.bars.hpPercent}%`;
          slot.hpFill.style.backgroundColor = item.bars.hpColorHex;
          slot.enFill.style.width = `${item.bars.enPercent}%`;
          slot.enFill.style.backgroundColor = item.bars.enColorHex;
          slot.htFill.style.width = `${item.bars.htPercent}%`;
          slot.htFill.style.backgroundColor = item.bars.htColorHex;
          slot.htFill.classList.toggle('overheat', item.bars.isOverheated);
        }
      }
    }

    for (let i = count; i < capacity; i += 1) {
      slots[i].root.classList.remove('active');
    }

    return layouts;
  }

  return {
    layer,
    syncFrame,
    setFogVisibilityResolver,
    getPoolStats: () => ({
      poolSize: capacity,
      activeCount,
      syncFrames,
      suppressedOverheadInFogCount,
      runtimeDomAllocations: 0,
    }),
    getDiagnostics: () => ({
      poolSize: capacity,
      activeCount,
      syncFrames,
      suppressedOverheadInFogCount,
      runtimeDomAllocations: 0,
      viewportSpace: OVERHEAD_VIEWPORT_SPACE,
      renderPassOrder: OVERHEAD_RENDER_PASS_ORDER,
    }),
    dispose() {
      layer.remove();
    },
  };
}
