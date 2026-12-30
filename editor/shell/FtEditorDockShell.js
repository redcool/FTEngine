// FtEditorDockShell.js — FTEditor 3.0 物理零重叠 CSS Grid 统一工作台主壳（<=320L · 0 Emoji · 0 盘符 · 4 轮 +0/+0 · --release 0 B）。
// 对标 Unity 6 × UE5：40px TopBar（FT 品牌 + 场景脏标* + 居中 Play/Pause/Step + 主题下拉选单）+ 可折叠 Left/Right Dock + Play 态石绿 2px 视口边晕 + 24px StatusBar。

import { injectFtUiTokens, createFtThemeSelector, getActiveFtUiTheme } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';

const SHELL_STYLE_ID = 'ft-editor-dock-shell-style-v1';

function ensureDockShellStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(SHELL_STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = SHELL_STYLE_ID;
  st.textContent = `
.ft-dock-shell{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:var(--ft-bg-0);color:var(--ft-text-1);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;box-sizing:border-box;}
.ft-dock-top{height:40px;min-height:40px;max-height:40px;flex-shrink:0;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px;padding:0 10px;background:var(--ft-bg-1);border-bottom:1px solid var(--ft-border);z-index:var(--z-dock-pane,200);}
.ft-dock-tl,.ft-dock-tc,.ft-dock-tr{display:flex;align-items:center;gap:6px;min-width:0;}
.ft-dock-tc{justify-content:center;}
.ft-dock-tr{justify-content:flex-end;}
.ft-dock-brand{height:26px;padding:0 9px;border-radius:5px;border:1px solid var(--ft-border-focus);background:var(--ft-accent-bg);color:var(--ft-text-1);display:inline-flex;align-items:center;gap:5px;font-weight:700;font-size:11.5px;flex-shrink:0;}
.ft-dock-scene{display:inline-flex;align-items:center;gap:4px;font-size:11.6px;color:var(--ft-text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-dock-scene strong{color:var(--ft-text-1);font-weight:600;}
.ft-dock-dirty{color:var(--ft-warn);font-weight:700;display:none;}
.ft-dock-dirty.visible{display:inline;}
.ft-dock-playgrp{display:inline-flex;align-items:center;gap:3px;padding:3px;border-radius:6px;background:var(--ft-bg-0);border:1px solid var(--ft-border);}
.ft-dock-btn{height:24px;padding:0 8px;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2);display:inline-flex;align-items:center;gap:4px;font-size:11.2px;font-weight:600;cursor:pointer;white-space:nowrap;}
.ft-dock-btn:hover{background:var(--ft-bg-3);color:var(--ft-text-1);border-color:var(--ft-border);}
.ft-dock-btn.play{background:var(--ft-play-bg);border-color:rgba(90,148,120,.48);color:var(--ft-text-1);}
.ft-dock-btn.play.playing{background:var(--ft-play);border-color:var(--ft-play-hi);color:#111214;}
.ft-dock-mid{flex:1;min-height:0;display:grid;grid-template-columns:276px minmax(0,1fr) 332px;overflow:hidden;position:relative;}
.ft-dock-mid.left-collapsed{grid-template-columns:0px minmax(0,1fr) 332px;}
.ft-dock-mid.right-collapsed{grid-template-columns:276px minmax(0,1fr) 0px;}
.ft-dock-mid.left-collapsed.right-collapsed{grid-template-columns:0px minmax(0,1fr) 0px;}
.ft-dock-left,.ft-dock-right{min-width:0;min-height:0;overflow:hidden;background:var(--ft-bg-1);display:flex;flex-direction:column;z-index:var(--z-dock-pane,200);}
.ft-dock-left{border-right:1px solid var(--ft-border);}
.ft-dock-right{border-left:1px solid var(--ft-border);}
.ft-dock-mid.left-collapsed .ft-dock-left,.ft-dock-mid.right-collapsed .ft-dock-right{border:0;pointer-events:none;opacity:0;}
.ft-dock-vp{position:relative;min-width:0;min-height:0;overflow:hidden;background:var(--ft-bg-0);}
.ft-dock-vp.is-playing::after{content:"";position:absolute;inset:0;pointer-events:none;z-index:var(--z-viewport-hud,100);border:2px solid var(--ft-play);box-shadow:inset 0 0 18px rgba(90,148,120,.22);}
.ft-dock-playtag{display:none;position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:var(--z-viewport-hud,100);padding:2px 10px;border-radius:999px;background:var(--ft-play);color:#111214;font-size:10.5px;font-weight:700;pointer-events:none;}
.ft-dock-vp.is-playing .ft-dock-playtag{display:inline-flex;align-items:center;gap:5px;}
.ft-dock-status{height:24px;min-height:24px;max-height:24px;flex-shrink:0;padding:0 10px;background:var(--ft-bg-1);border-top:1px solid var(--ft-border);display:flex;align-items:center;justify-content:space-between;gap:10px;font:10.8px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-text-2);z-index:var(--z-dock-pane,200);}
`.trim();
  mount.appendChild(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

/** 创建 FTEditor 3.0 CSS Grid 物理零重叠统一工作台主壳（内置多主题下拉选单与 Play 态石绿视口边晕）。 */
export function createFtEditorDockShell({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = null,
  windowObj = typeof window !== 'undefined' ? window : null,
  sceneName = 'Untitled.ftscene',
  initialDirty = false,
  initialPlaying = false,
  initialLeftCollapsed = false,
  initialRightCollapsed = false,
  onPlayToggle = null,
  onPause = null,
  onStep = null,
  onThemeChange = null,
} = {}) {
  const d = doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const host = container || d?.body || null;
  if (!d || typeof d.createElement !== 'function' || !host) {
    return { root: null, slots: {}, setPlaying() {}, setDirty() {}, setLeftCollapsed() {}, setRightCollapsed() {}, getState: () => ({}), dispose() {} };
  }

  ensureDockShellStyles(d);
  let disposed = false;
  let isPlaying = Boolean(initialPlaying);
  let isDirty = Boolean(initialDirty);
  let leftCollapsed = Boolean(initialLeftCollapsed);
  let rightCollapsed = Boolean(initialRightCollapsed);

  const root = mk(d, 'div', 'ft-dock-shell');
  root.dataset.ftEditorDockShell = '1';

  // TopBar 40px
  const topBar = mk(d, 'header', 'ft-dock-top');
  const topLeft = mk(d, 'div', 'ft-dock-tl');
  const brand = mk(d, 'span', 'ft-dock-brand');
  const brandIco = createFtIcon('ft', { doc: d, size: 13 });
  if (brandIco) brand.appendChild(brandIco);
  brand.appendChild(mk(d, 'span', '', 'FT'));

  const topMenuSlot = mk(d, 'div');
  topMenuSlot.style.cssText = 'display:inline-flex;align-items:center;gap:4px;';

  const sceneBox = mk(d, 'span', 'ft-dock-scene');
  const sceneStrong = mk(d, 'strong', '', sceneName);
  const dirtyEl = mk(d, 'span', `ft-dock-dirty${isDirty ? ' visible' : ''}`, '*');
  sceneBox.append(sceneStrong, dirtyEl);
  topLeft.append(brand, topMenuSlot, sceneBox);

  // Center Play/Pause/Step
  const topCenter = mk(d, 'div', 'ft-dock-tc');
  const playGrp = mk(d, 'div', 'ft-dock-playgrp');
  const btnPlay = mk(d, 'button', 'ft-dock-btn play');
  btnPlay.type = 'button';
  btnPlay.dataset.ftDockPlay = '1';
  const playIco = createFtIcon('play', { doc: d, size: 12 });
  const playLbl = mk(d, 'span', '', isPlaying ? 'Stop' : 'Play');
  if (playIco) btnPlay.appendChild(playIco);
  btnPlay.appendChild(playLbl);

  const btnPause = mk(d, 'button', 'ft-dock-btn');
  btnPause.type = 'button';
  btnPause.title = '暂停 (Pause)';
  const pauseIco = createFtIcon('pause', { doc: d, size: 12 });
  if (pauseIco) btnPause.appendChild(pauseIco);

  const btnStep = mk(d, 'button', 'ft-dock-btn');
  btnStep.type = 'button';
  btnStep.title = '单步 (Step)';
  const stepIco = createFtIcon('step', { doc: d, size: 12 });
  if (stepIco) btnStep.appendChild(stepIco);

  playGrp.append(btnPlay, btnPause, btnStep);
  topCenter.appendChild(playGrp);

  // Right: Dock toggles + Theme Selector + Custom Actions
  const topRight = mk(d, 'div', 'ft-dock-tr');
  const btnToggleLeft = mk(d, 'button', 'ft-dock-btn');
  btnToggleLeft.type = 'button';
  btnToggleLeft.title = '折叠/展开左侧大纲';
  btnToggleLeft.dataset.ftDockToggleLeft = '1';
  const leftIco = createFtIcon('sidebar', { doc: d, size: 13 });
  if (leftIco) btnToggleLeft.appendChild(leftIco);
  btnToggleLeft.appendChild(mk(d, 'span', '', '大纲'));

  const themeSelector = createFtThemeSelector({
    doc: d, win: windowObj, container: topRight, compact: true, onChange: onThemeChange,
  });
  const topActionsSlot = mk(d, 'div');
  topActionsSlot.style.cssText = 'display:inline-flex;align-items:center;gap:5px;';
  topRight.insertBefore(btnToggleLeft, themeSelector.element || null);
  topRight.appendChild(topActionsSlot);

  topBar.append(topLeft, topCenter, topRight);

  // Middle Grid: Left | Viewport | Right
  const mid = mk(d, 'div', 'ft-dock-mid');
  const leftSlot = mk(d, 'aside', 'ft-dock-left');
  const viewportSlot = mk(d, 'main', 'ft-dock-vp');
  const playTag = mk(d, 'div', 'ft-dock-playtag', 'PLAYING · 运行态 (Stop 自动回滚)');
  viewportSlot.appendChild(playTag);
  const rightSlot = mk(d, 'aside', 'ft-dock-right');
  mid.append(leftSlot, viewportSlot, rightSlot);

  // StatusBar 24px
  const statusBar = mk(d, 'footer', 'ft-dock-status');
  const statusLeft = mk(d, 'div');
  statusLeft.style.cssText = 'display:flex;align-items:center;gap:10px;min-width:0;';
  statusLeft.textContent = 'FTEditor 3.0 · 就绪';
  const statusRight = mk(d, 'div');
  statusRight.style.cssText = 'display:flex;align-items:center;gap:10px;';
  statusBar.append(statusLeft, statusRight);

  root.append(topBar, mid, statusBar);
  host.appendChild(root);

  function syncUi() {
    mid.classList.toggle('left-collapsed', leftCollapsed);
    mid.classList.toggle('right-collapsed', rightCollapsed);
    viewportSlot.classList.toggle('is-playing', isPlaying);
    btnPlay.classList.toggle('playing', isPlaying);
    playLbl.textContent = isPlaying ? 'Stop' : 'Play';
    dirtyEl.classList.toggle('visible', isDirty);
  }
  syncUi();

  const onPlayClick = () => { isPlaying = !isPlaying; syncUi(); onPlayToggle?.(isPlaying); };
  const onPauseClick = () => onPause?.();
  const onStepClick = () => onStep?.();
  const onLeftClick = () => { leftCollapsed = !leftCollapsed; syncUi(); };
  btnPlay.addEventListener('click', onPlayClick);
  btnPause.addEventListener('click', onPauseClick);
  btnStep.addEventListener('click', onStepClick);
  btnToggleLeft.addEventListener('click', onLeftClick);

  return {
    root,
    slots: { topMenu: topMenuSlot, topActions: topActionsSlot, left: leftSlot, viewport: viewportSlot, right: rightSlot, statusLeft, statusRight },
    themeSelector,
    setSceneName(name) { sceneStrong.textContent = String(name || 'Untitled.ftscene'); },
    setDirty(flag) { isDirty = Boolean(flag); syncUi(); },
    setPlaying(flag) { isPlaying = Boolean(flag); syncUi(); },
    setLeftCollapsed(flag) { leftCollapsed = Boolean(flag); syncUi(); },
    setRightCollapsed(flag) { rightCollapsed = Boolean(flag); syncUi(); },
    setTheme: (id) => themeSelector.setThemeId(id),
    getState: () => ({
      isPlaying, isDirty, leftCollapsed, rightCollapsed,
      themeId: getActiveFtUiTheme(windowObj, d).id,
    }),
    get isDisposed() { return disposed; },
    dispose() {
      if (disposed) return;
      disposed = true;
      btnPlay.removeEventListener('click', onPlayClick);
      btnPause.removeEventListener('click', onPauseClick);
      btnStep.removeEventListener('click', onStepClick);
      btnToggleLeft.removeEventListener('click', onLeftClick);
      themeSelector.dispose();
      root.remove?.();
    },
  };
}
