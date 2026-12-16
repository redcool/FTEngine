// TouchOverlayTheme.js — FTEngine v0.5.7.0 L2 废土科幻极简触屏 UI 主题与内联 SVG 图标集（<= 180L，0 外部依赖，0 emoji）。
// 美学定位：废土工业军工极简 HUD —— 暗钢半透明蚀刻表圈 + 暖琥珀/氧化铜充能弧 + 冷青激活环 + 纯线性矢量 SVG 图标。

export const TOUCH_OVERLAY_THEME_ID = 'wasteland-scifi-minimal';

export const WASTELAND_TOUCH_PALETTE = Object.freeze({
  chassisDark: '#12161B',
  chassisGlass: 'rgba(18, 22, 27, 0.86)',
  chassisRim: 'rgba(203, 213, 225, 0.28)',
  steelMuted: 'rgba(148, 163, 175, 0.72)',
  amber: '#E5A23C',
  copper: '#C97B3A',
  cyan: '#4FD1C5',
  cyanGlow: 'rgba(79, 209, 197, 0.36)',
  amberGlow: 'rgba(229, 162, 60, 0.34)',
  textPrimary: '#E6ECEF',
  textSubtle: 'rgba(203, 213, 225, 0.78)',
  railBg: 'rgba(18, 22, 27, 0.68)',
});

function svgWrap(paths, size = 26) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${paths}</svg>`;
}

// 纯单色线性 SVG 战术图标（严格零系统 emoji）
export const TACTICAL_SVG_ICONS = Object.freeze({
  attack: svgWrap('<path d="M19 5L10.5 13.5"/><path d="M19 5L14 5L8 11L13 16L19 10Z"/><path d="M5 19L9.5 14.5"/><path d="M7 13L11 17"/>'),
  ranged: svgWrap('<circle cx="12" cy="12" r="7.5" stroke-dasharray="9 3.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M12 2V5.5M12 18.5V22M2 12H5.5M18.5 12H22"/>'),
  guard: svgWrap('<path d="M12 3L19.5 6.5V12.5C19.5 16.8 16.4 19.8 12 21.2C7.6 19.8 4.5 16.8 4.5 12.5V6.5L12 3Z"/><path d="M12 6.5V17.5M8.2 10.5H15.8"/>'),
  interact: svgWrap('<path d="M7 4H4V8M17 4H20V8M7 20H4V16M17 20H20V16"/><polygon points="12,7.5 16.5,12 12,16.5 7.5,12"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>'),
  execute: svgWrap('<polygon points="12,2.5 21.5,12 12,21.5 2.5,12"/><path d="M8.5 8.5L15.5 15.5M15.5 8.5L8.5 15.5"/>'),
  potion: svgWrap('<path d="M9.5 3H14.5M10.5 3V6.5L6.8 11.5V18.5L8.8 20.5H15.2L17.2 18.5V11.5L13.5 6.5V3"/><path d="M12 11.5V17M9.3 14.2H14.7"/>', 20),
});

export const TACTICAL_HINT_LABELS = Object.freeze({
  attack: 'STRIKE · 攻击',
  ranged: 'FIRE · 射击',
  guard: 'GUARD · 防御',
  interact: 'SYNC · 互动',
  execute: 'BREAK · 处决',
  potion: 'STIM',
});

export function getModeAccentColor(mode, holdTargetFire = false) {
  if (holdTargetFire || mode === 'ranged') return WASTELAND_TOUCH_PALETTE.cyan;
  if (mode === 'execute' || mode === 'attack') return WASTELAND_TOUCH_PALETTE.amber;
  if (mode === 'guard') return '#94A3B8';
  return WASTELAND_TOUCH_PALETTE.cyan;
}

export function buildBasePlateBezelSvg(size = 92) {
  const c = size / 2;
  const rOuter = c - 3;
  const rInner = c - 10;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;">`
    + `<circle cx="${c}" cy="${c}" r="${rOuter}" stroke="rgba(203,213,225,0.28)" stroke-width="1"/>`
    + `<circle cx="${c}" cy="${c}" r="${rInner}" stroke="rgba(148,163,175,0.20)" stroke-width="1" stroke-dasharray="6 5"/>`
    + `<path d="M${c} 1V7M${c} ${size - 7}V${size - 1}M1 ${c}H7M${size - 7} ${c}H${size - 1}" stroke="#E5A23C" stroke-width="1.4" opacity="0.82"/>`
    + `<path d="M15 15L19 19M${size - 15} 15L${size - 19} 19M15 ${size - 15}L19 ${size - 19}M${size - 15} ${size - 15}L${size - 19} ${size - 19}" stroke="rgba(79,209,197,0.52)" stroke-width="1"/>`
    + '</svg>';
}

export function buildDodgeRailMarkup() {
  const leftChev = '<svg width="14" height="10" viewBox="0 0 14 10" fill="none" stroke="#4FD1C5" stroke-width="1.4" aria-hidden="true"><path d="M8.5 1.5L4 5L8.5 8.5M12.5 1.5L8 5L12.5 8.5"/></svg>';
  const rightChev = '<svg width="14" height="10" viewBox="0 0 14 10" fill="none" stroke="#4FD1C5" stroke-width="1.4" aria-hidden="true"><path d="M5.5 1.5L10 5L5.5 8.5M1.5 1.5L6 5L1.5 8.5"/></svg>';
  return `<span style="display:inline-flex;align-items:center;gap:8px;letter-spacing:1.4px;font-weight:600;text-transform:uppercase;">${leftChev}<span>EVADE // 划屏翻滚</span>${rightChev}</span>`;
}

export function buildChargeRingBackground(ratio, holdTargetFire = false) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  if (holdTargetFire) {
    return 'conic-gradient(from -90deg, #4FD1C5 0deg, rgba(79,209,197,0.45) 180deg, #4FD1C5 360deg)';
  }
  const deg = Math.round(clamped * 360);
  if (deg <= 0) return 'none';
  return `conic-gradient(from -90deg, ${WASTELAND_TOUCH_PALETTE.amber} 0deg, ${WASTELAND_TOUCH_PALETTE.copper} ${deg}deg, rgba(148,163,175,0.14) ${deg}deg)`;
}

export function buildTouchOverlayStyles(zIndex) {
  const p = WASTELAND_TOUCH_PALETTE;
  const fontMono = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
  return {
    root: {
      position: 'fixed', inset: '0', zIndex: String(zIndex),
      pointerEvents: 'none', touchAction: 'none', userSelect: 'none', display: 'none',
      fontFamily: fontMono,
    },
    cameraZone: {
      position: 'fixed', left: '0', right: '0', top: '48px', bottom: '160px',
      pointerEvents: 'none', touchAction: 'none',
    },
    dodgeStrip: {
      position: 'fixed', bottom: '6px', height: '34px',
      background: p.railBg, border: `1px solid ${p.chassisRim}`,
      clipPath: 'polygon(10px 0, calc(100% - 10px) 0, 100% 50%, calc(100% - 10px) 100%, 10px 100%, 0 50%)',
      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 12px rgba(0,0,0,0.42)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: '10px', color: p.textSubtle, pointerEvents: 'none', touchAction: 'none',
    },
    leftStick: {
      position: 'fixed', width: '112px', height: '112px', borderRadius: '999px',
      background: 'radial-gradient(circle at 50% 50%, rgba(26,32,40,0.72), rgba(14,18,23,0.88))',
      border: `1.5px solid ${p.chassisRim}`,
      boxShadow: 'inset 0 0 0 6px rgba(148,163,175,0.06), 0 8px 22px rgba(0,0,0,0.48)',
      display: 'none', alignItems: 'center', justifyContent: 'center',
      pointerEvents: 'none', touchAction: 'none',
    },
    leftStickThumb: {
      width: '38px', height: '38px', borderRadius: '999px', pointerEvents: 'none',
      background: 'radial-gradient(circle at 35% 30%, #2C3540, #161B22)',
      border: `1.5px solid ${p.cyan}`, boxShadow: `0 0 10px ${p.cyanGlow}`,
    },
    mainBase: {
      position: 'fixed', width: '92px', height: '92px', borderRadius: '999px',
      background: 'radial-gradient(circle at 38% 30%, rgba(36,44,54,0.92), rgba(14,18,23,0.96) 72%)',
      border: `1.5px solid ${p.chassisRim}`,
      boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.08), 0 10px 26px rgba(0,0,0,0.58)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      pointerEvents: 'none', touchAction: 'none',
    },
    hintLayer: {
      position: 'absolute', inset: '0', borderRadius: '999px', pointerEvents: 'none',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    },
    chargeRing: {
      position: 'absolute', inset: '-4px', borderRadius: '999px', pointerEvents: 'none',
      opacity: '0', mask: 'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 0)',
    },
    hintIcon: {
      width: '26px', height: '26px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      color: p.amber, pointerEvents: 'none',
    },
    hintLabel: {
      fontSize: '9px', letterSpacing: '0.6px', marginTop: '3px',
      color: p.textPrimary, fontWeight: '600', pointerEvents: 'none',
    },
    thumbDot: {
      position: 'absolute', width: '20px', height: '20px', borderRadius: '999px', pointerEvents: 'none',
      background: 'rgba(229,162,60,0.22)', border: `1.5px solid ${p.amber}`,
      boxShadow: `0 0 8px ${p.amberGlow}`, opacity: '0',
    },
    potionBtn: {
      position: 'fixed', width: '48px', height: '48px', borderRadius: '8px',
      clipPath: 'polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px)',
      background: p.chassisGlass, border: `1px solid ${p.chassisRim}`,
      color: p.cyan, display: 'none', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      fontSize: '8px', letterSpacing: '0.6px', pointerEvents: 'none', touchAction: 'none',
      boxShadow: '0 6px 16px rgba(0,0,0,0.46)',
    },
  };
}
