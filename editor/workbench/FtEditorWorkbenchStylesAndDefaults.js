// FtEditorWorkbenchStylesAndDefaults.js — FTEditor 工作台样式注入、DOM 三栏骨架与内置默认演示数据（L4 开发期专用，正式包 0 KB 剥离）。

import { COLLIDER_TYPES, PREFAB_CATEGORIES } from '../../world/prefab-assembly/PrefabValidator.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';

export const STYLE_ELEMENT_ID = 'ft-editor-workbench-styles';

export const WORKBENCH_CSS = `
  .ft-ed-root {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: grid;
    grid-template-rows: 42px 1fr 28px;
    grid-template-columns: 236px 1fr 308px;
    background: #11151b;
    color: #e6e9ef;
    font-family: "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
    font-size: 12px;
    user-select: none;
  }
  .ft-ed-root.ft-ed-hidden { display: none; }
  .ft-ed-root.ft-ed-layout-agent {
    grid-template-rows: 34px 1fr 0px;
    grid-template-columns: 1fr;
  }
  .ft-ed-root.ft-ed-layout-agent .ft-ed-left,
  .ft-ed-root.ft-ed-layout-agent .ft-ed-right,
  .ft-ed-root.ft-ed-layout-agent .ft-ed-footer {
    display: none;
  }
  .ft-ed-root.ft-ed-layout-agent .ft-ed-center-col {
    grid-column: 1 / -1;
  }
  .ft-ed-topbar {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    overflow: hidden;
  }
  .ft-ed-brand {
    font-weight: 700;
    color: #72A6B9;
    margin-right: 4px;
    white-space: nowrap;
    font-size: 12px;
  }
  .ft-ed-sep {
    width: 1px;
    height: 18px;
    background: #2e3745;
    margin: 0 2px;
    flex-shrink: 0;
  }
  .ft-ed-btn {
    cursor: pointer;
    padding: 3px 6px;
    border-radius: 4px;
    border: 1px solid #354152;
    background: #232b37;
    color: #dfe4ec;
    font-size: 11px;
    white-space: nowrap;
  }
  .ft-ed-btn:hover { border-color: #72A6B9; }
  .ft-ed-btn.active {
    background: #0f3a52;
    border-color: #72A6B9;
    color: #ffffff;
  }
  .ft-ed-btn.green.active {
    background: #0f3f2f;
    border-color: #34d399;
    color: #d1fae5;
  }
  .ft-ed-btn.amber {
    border-color: #b45309;
    color: #fde68a;
  }
  .ft-ed-panel {
    background: #151a22;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
  }
  .ft-ed-left { border-right: 1px solid #2e3745; }
  .ft-ed-right { border-left: 1px solid #2e3745; }
  .ft-ed-panel-header {
    padding: 8px 10px;
    font-weight: 700;
    font-size: 12px;
    color: #93c5fd;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .ft-ed-search {
    margin: 8px;
    padding: 5px 8px;
    border-radius: 4px;
    border: 1px solid #354152;
    background: #0f1319;
    color: #e6e9ef;
    font-size: 11px;
    outline: none;
  }
  .ft-ed-search:focus { border-color: #72A6B9; }
  .ft-ed-group-title {
    padding: 5px 10px 3px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #7c899b;
  }
  .ft-ed-tree-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    cursor: pointer;
    border-left: 2px solid transparent;
  }
  .ft-ed-tree-row:hover { background: #1e2632; }
  .ft-ed-tree-row.selected {
    background: #153247;
    border-left-color: #72A6B9;
    color: #ffffff;
  }
  .ft-ed-tree-actions { display: flex; gap: 4px; }
  .ft-ed-icon-btn {
    cursor: pointer;
    background: transparent;
    border: 1px solid #354152;
    color: #94a3b8;
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 10px;
  }
  .ft-ed-icon-btn.on { color: #72A6B9; border-color: #72A6B9; }
  .ft-ed-center-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #0d1117;
  }
  .ft-ed-viewport-wrap {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    background: #0d1117;
    overflow: hidden;
  }
  .ft-ed-subtitle-banner {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    max-width: 84%;
    padding: 7px 14px;
    border-radius: 6px;
    background: rgba(12, 18, 28, 0.92);
    border: 1px solid #72A6B9;
    color: #f8fafc;
    font-size: 13px;
    line-height: 1.4;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
    display: none;
  }
  .ft-ed-subtitle-banner.show { display: block; }
  .ft-ed-story-stream {
    display: none;
    flex: 0 0 46%;
    min-height: 0;
    flex-direction: column;
    border-top: 1px solid #2e3745;
    background: #121720;
    overflow: hidden;
  }
  .ft-ed-story-stream.show { display: flex; }
  .ft-ed-story-stream-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 10px;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    font-size: 11px;
  }
  .ft-ed-story-cards {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ft-ed-story-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 5px;
    background: #18202c;
    border: 1px solid #2c3849;
    cursor: pointer;
  }
  .ft-ed-story-card:hover { border-color: #4b617e; }
  .ft-ed-story-card.selected {
    background: #163046;
    border-color: #72A6B9;
  }
  .ft-ed-story-card.running {
    border-color: #34d399;
    box-shadow: inset 3px 0 0 #34d399;
  }
  .ft-ed-canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .ft-ed-vp-badge {
    position: absolute;
    top: 10px;
    right: 10px;
    padding: 5px 9px;
    border-radius: 5px;
    background: rgba(15, 20, 28, 0.88);
    border: 1px solid #334155;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    color: #cbd5e1;
    pointer-events: none;
  }
  .ft-ed-section {
    padding: 9px 10px;
    border-bottom: 1px solid #26303d;
  }
  .ft-ed-section-title {
    font-size: 11px;
    font-weight: 700;
    color: #f2ae4b;
    margin-bottom: 7px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .ft-ed-vec3 {
    display: grid;
    grid-template-columns: 52px repeat(3, minmax(0, 1fr));
    gap: 4px;
    align-items: center;
    margin-bottom: 5px;
  }
  .ft-ed-vec3 label { color: #94a3b8; font-size: 11px; }
  .ft-ed-num {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 3px 4px;
    border-radius: 3px;
    border: 1px solid #354152;
    background: #0e131a;
    color: #f1f5f9;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .ft-ed-num:focus { border-color: #72A6B9; outline: none; }
  .ft-ed-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 11px;
  }
  .ft-ed-badge-ok {
    padding: 2px 6px;
    border-radius: 3px;
    background: #064e3b;
    color: #6ee7b7;
    font-size: 10px;
    font-weight: 700;
  }
  .ft-ed-badge-err {
    padding: 2px 6px;
    border-radius: 3px;
    background: #7f1d1d;
    color: #fca5a5;
    font-size: 10px;
    font-weight: 700;
  }
  .ft-ed-collider-card {
    padding: 6px;
    margin-bottom: 6px;
    border-radius: 4px;
    background: #10151d;
    border: 1px solid #2b3a4a;
  }
  .ft-ed-footer {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    background: #181e27;
    border-top: 1px solid #2e3745;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    color: #94a3b8;
  }
  .ft-ed-toast { color: #34d399; }
`;

export function ensureStylesInjected() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = WORKBENCH_CSS;
  document.head.appendChild(style);
}

/**
 * 构建三栏 DOM 骨架（中栏支持 Story 模式上 3D 视口 + 下竖向卡片流）。
 */
export function createWorkbenchDomSkeleton(container) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const h = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const topbarEl = h('header', { className: 'ft-ed-topbar', id: 'ftEdTopbar' });
  const leftEl = h('aside', { className: 'ft-ed-panel ft-ed-left', id: 'ftEdLeft' });
  const canvasEl = h('canvas', { className: 'ft-ed-canvas', id: 'ftEdCanvas' });
  const vpBadgeEl = h('div', { className: 'ft-ed-vp-badge', id: 'ftEdVpBadge' }, 'Three.js Y-Up · +X红 / +Y绿 / -Z蓝前');
  const subtitleEl = h('div', { className: 'ft-ed-subtitle-banner', id: 'ftEdSubtitle' });
  const storyStreamEl = h('section', { className: 'ft-ed-story-stream', id: 'ftEdStoryStream' });
  const rightEl = h('aside', { className: 'ft-ed-panel ft-ed-right', id: 'ftEdRight' });
  const toastEl = h('span', { className: 'ft-ed-toast', id: 'ftEdToast' });
  const root = h('div', { className: 'ft-ed-root' },
    topbarEl,
    leftEl,
    h('div', { className: 'ft-ed-center-col' },
      h('main', { className: 'ft-ed-viewport-wrap' }, canvasEl, vpBadgeEl, subtitleEl),
      storyStreamEl
    ),
    rightEl,
    h('footer', { className: 'ft-ed-footer' },
      h('span', null, '快捷键：左键循环选 | F 聚焦 | 右键+WASD/QE 漫游 | Alt+左键 轨道 | 中键平移 | Q/W/E/R Gizmo | Ctrl+Z/Y | Ctrl+S'),
      toastEl
    )
  );
  const host = container || doc?.body;
  if (root && host) host.appendChild(root);

  return {
    root,
    topbarEl,
    leftEl,
    rightEl,
    canvasEl,
    vpBadgeEl,
    subtitleEl,
    storyStreamEl,
    toastEl,
  };
}

/**
 * 创建内置默认演示场景物体与 Prefab（当调用方未传入外部场景对象时开箱可用）。
 */
export function createDefaultDemoDataset() {
  const sceneObjects = [
    {
      id: 'bldg_outpost_01',
      name: '钢骨村哨塔底座',
      category: PREFAB_CATEGORIES.BUILDING,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [3.2, 2.8, 3.2],
      transform: { position: [-3.5, 0, -2.5], rotationDeg: [0, 15, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#596575', roughness: 0.78, metalness: 0.25, doubleSided: false },
      colliders: [
        { type: COLLIDER_TYPES.BOX, offset: [0, 1.4, 0], size: [3.2, 2.8, 3.2] },
        { type: COLLIDER_TYPES.WALKABLE_PLATFORM, offset: [0, 2.82, 0], size: [3.4, 0.08, 3.4] },
      ],
    },
    {
      id: 'furn_workbench_01',
      name: '废土武器工作台',
      category: PREFAB_CATEGORIES.FURNITURE,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [1.8, 0.92, 0.9],
      transform: { position: [1.5, 0, 0.8], rotationDeg: [0, -22, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#8d6543', roughness: 0.68, metalness: 0.32, doubleSided: false },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.46, 0], size: [1.82, 0.94, 0.92] }],
    },
    {
      id: 'prop_fuel_drum_01',
      name: '旧钢油桶',
      category: PREFAB_CATEGORIES.PROP,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [0.75, 1.15, 0.75],
      transform: { position: [3.2, 0, -1.6], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#9e3b33', roughness: 0.55, metalness: 0.62, doubleSided: false },
      colliders: [{ type: COLLIDER_TYPES.CYLINDER, offset: [0, 0.58, 0], radius: 0.42, height: 1.16 }],
    },
    {
      id: 'prop_ramp_access_01',
      name: '钢板斜坡踏板',
      category: PREFAB_CATEGORIES.BUILDING,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [2.2, 0.25, 3.6],
      transform: { position: [-0.8, 0.65, 2.6], rotationDeg: [-18, 0, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#636d7a', roughness: 0.72, metalness: 0.45, doubleSided: true },
      colliders: [
        { type: COLLIDER_TYPES.WALKABLE_PLATFORM, offset: [0, 0.28, 0], size: [2.2, 0.08, 3.6] },
      ],
    },
    {
      id: 'light_sun_01',
      name: '废土正午主光源',
      category: 'light',
      visible: true,
      locked: false,
      pivotBottom: false,
      size: [0.45, 0.45, 0.45],
      transform: { position: [4.0, 4.2, 3.0], rotationDeg: [-42, 35, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#facc15', roughness: 0.2, metalness: 0.0, doubleSided: false },
      light: { intensity: 1.65, range: 45, colorHex: '#fff3d6' },
      colliders: [],
    },
  ];

  const prefabs = [
    {
      id: 'weapon_scrap_machete',
      name: '废土钢板砍刀（右手试握）',
      category: PREFAB_CATEGORIES.PROP,
      isPassThrough: true,
      visual: {
        glbUrl: '/shared-assets/weapons/SM_Wep_Machete_01.glb',
        proceduralFallback: { shape: 'scrap_machete', lengthMeters: 0.72 },
        offset: [0.01, -0.02, 0.0],
        rotationDeg: [-72, 8, 4],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.52,
        metalness: 0.82,
        baseColorHex: '#8d99a8',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.36, 0], size: [0.12, 0.72, 0.05] }],
      sockets: {
        grip_origin: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        blade_tip: { position: [0, 0.7, 0], rotationDeg: [0, 0, 0] },
      },
    },
    {
      id: 'weapon_pipe_wrench',
      name: '重型红漆管钳',
      category: PREFAB_CATEGORIES.PROP,
      isPassThrough: true,
      visual: {
        glbUrl: '/shared-assets/weapons/SM_Wep_PipeWrench_01.glb',
        proceduralFallback: { shape: 'pipe_wrench', lengthMeters: 0.56 },
        offset: [0.0, 0.0, 0.0],
        rotationDeg: [-65, 18, 0],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.6,
        metalness: 0.75,
        baseColorHex: '#b94435',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.28, 0], size: [0.18, 0.56, 0.07] }],
      sockets: {
        grip_origin: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      },
    },
    {
      id: 'furn_scrap_table',
      name: '加固木铁工作台',
      category: PREFAB_CATEGORIES.FURNITURE,
      isPassThrough: false,
      visual: {
        glbUrl: '/shared-assets/furniture/SM_Prop_Table_01.glb',
        proceduralFallback: { shape: 'box', size: [1.5, 0.86, 0.82] },
        offset: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.74,
        metalness: 0.2,
        baseColorHex: '#8d6543',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.43, 0], size: [1.52, 0.86, 0.84] }],
      sockets: {},
    },
  ];

  return { sceneObjects, prefabs };
}
