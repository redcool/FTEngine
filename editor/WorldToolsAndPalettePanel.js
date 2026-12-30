// WorldToolsAndPalettePanel.js — FTEditor v2.0 Stage 3 收官四合一拼图面板（开发态）：
//   1. World / Spline / Fog 画笔工具：RoadSpline / RiverSpline 4 联动控制点、noDeformZones 安全禁炸区、BoxSceneFog / WarFog / SphereFog 区域盒；
//   2. Asset Palette 资产与 Prefab 浏览器：解析 SharedAssets/catalog.json（含离线兜底样本）+ 商资 / --no-commercial 切换预览 + 一键实例化入 Scene；
//   3. FT_PBR 材质与废土做旧小编辑器：6 套 Uber-Shader 族、废土做旧四参、ORM 双档、湿润滑块与预览球体参数导出；
//   4. 统一收编 Story 标签页动作至 InspectorContextRegistry。

import { FT_PBR_UBER_FAMILIES, FT_PBR_UBER_FAMILY_LIST } from '../rendering/pbr/index.js';
import { SH_MODES, createEnvironmentProbeSystem } from '../rendering/sky/index.js';
import { BOX_SCENE_FOG_ALGORITHMS } from '../rendering/box-render/BoxSceneFog.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const OFFLINE_FALLBACK_ASSET_CATALOG = Object.freeze({
  schemaVersion: '1.0.0',
  generatedBy: 'FTEditor-Stage3-OfflineFallback',
  entries: [
    {
      id: 'mech_strider_mk2',
      name: '钢骨双足机甲 MK-II',
      category: 'mech',
      commercial: true,
      glbPath: '/shared-assets/mechs/mech_strider_mk2.glb',
      fallbackProcedural: { shape: 'mech_proxy', color: '#6b7d8c', height: 3.35 },
    },
    {
      id: 'prop_rust_watchtower',
      name: '锈铁瞭望哨塔',
      category: 'building',
      commercial: true,
      glbPath: '/shared-assets/buildings/prop_rust_watchtower.glb',
      fallbackProcedural: { shape: 'tower_proxy', color: '#8f5d38', height: 6.5 },
    },
    {
      id: 'prop_wasteland_barricade',
      name: '钢板沙袋掩体',
      category: 'prop',
      commercial: false,
      glbPath: null,
      fallbackProcedural: { shape: 'barricade_proxy', color: '#5c6670', height: 1.3 },
    },
    {
      id: 'prop_acid_barrel_cluster',
      name: '强酸废液桶组',
      category: 'prop',
      commercial: false,
      glbPath: null,
      fallbackProcedural: { shape: 'barrel_proxy', color: '#6ca965', height: 1.1 },
    },
  ],
});

const DEFAULT_FT_PBR_MATERIAL = Object.freeze({
  materialId: 'mat_wasteland_armor_01',
  shaderFamily: FT_PBR_UBER_FAMILIES.SKINNED_PBR_WEATHERING,
  ormTier: 'full_orm',
  baseColor: '#7a6855',
  metallic: 0.62,
  roughness: 0.48,
  wetness: 0.25,
  weathering: {
    rustAmount: 0.42,
    dustAmount: 0.35,
    edgeWear: 0.55,
    damageBurn: 0.18,
  },
});

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

/**
 * 创建 Stage 3 四合一世界工具、资产浏览器与材质检查器状态。
 */
export function createWorldToolsAndPaletteState({
  catalog = OFFLINE_FALLBACK_ASSET_CATALOG,
  worldManager = null,
  outlinerState = null,
  environmentProbeSystem = null,
  boxSceneFog = null,
} = {}) {
  const probeSystem = environmentProbeSystem || createEnvironmentProbeSystem();
  let fogAlgorithm = boxSceneFog?.getAlgorithm?.() || BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING;
  let lastBakeReport = null;
  const roadSplines = [
    {
      id: 'road_steelbone_main',
      kind: 'road',
      widthMeters: 4.5,
      points: [
        { x: -12, y: 0, z: -6 },
        { x: -2, y: 0, z: -2 },
        { x: 10, y: 0, z: 5 },
      ],
      linkage: { heightSmooth: true, splatPaint: 'asphalt', foliageMask: true, navLowCost: true },
    },
  ];

  const riverSplines = [
    {
      id: 'river_alkali_creek',
      kind: 'river',
      widthMeters: 3.8,
      depthMeters: 0.75,
      points: [
        { x: -10, y: -0.35, z: 8 },
        { x: 0, y: -0.42, z: 4 },
        { x: 12, y: -0.38, z: -5 },
      ],
      linkage: { carveBed: true, splatPaint: 'wet_mud', waterMesh: true, navShallowWaterCost: 6 },
    },
  ];

  const noDeformZones = [
    {
      id: 'safe_zone_village_gate',
      center: { x: 0, z: -2 },
      radiusMeters: 4.2,
      reason: 'steelbone_settlement_foundation',
    },
  ];

  const fogVolumes = [
    {
      id: 'fog_valley_mist',
      kind: 'BoxSceneFog',
      center: { x: 4, y: 1.8, z: 3 },
      extents: { x: 7.5, y: 2.2, z: 6.0 },
      density: 0.65,
      color: '#9db4a4',
      interactiveAdvect: true,
    },
    {
      id: 'warfog_east_sector',
      kind: 'WarFog',
      center: { x: -7, y: 1.5, z: 6 },
      extents: { x: 6.0, y: 2.0, z: 5.5 },
      density: 0.85,
      color: '#34404d',
      revealRadiusMeters: 14,
    },
  ];

  let catalogEntries = Array.isArray(catalog?.entries)
    ? catalog.entries.map((e) => ({ ...e }))
    : OFFLINE_FALLBACK_ASSET_CATALOG.entries.map((e) => ({ ...e }));
  let noCommercialMode = false;
  let activeCategory = 'all';
  let searchQuery = '';
  let selectedAssetId = catalogEntries[0]?.id || null;
  const instantiatedAssets = [];

  let materialConfig = JSON.parse(JSON.stringify(DEFAULT_FT_PBR_MATERIAL));

  function updateSplineControlPoint(kind, splineId, pointIndex, nextPos) {
    const list = kind === 'river' ? riverSplines : roadSplines;
    const sp = list.find((s) => s.id === splineId);
    if (!sp || pointIndex < 0 || pointIndex >= sp.points.length) return null;
    sp.points[pointIndex] = {
      x: Number(nextPos.x) || 0,
      y: Number(nextPos.y) || 0,
      z: Number(nextPos.z) || 0,
    };
    return sp;
  }

  function addNoDeformZone({ id, center = { x: 0, z: 0 }, radiusMeters = 3.5, reason = 'protected_structure' }) {
    const z = {
      id: String(id || `no_deform_${noDeformZones.length + 1}`),
      center: { x: Number(center.x) || 0, z: Number(center.z) || 0 },
      radiusMeters: Math.max(0.5, Number(radiusMeters) || 3.5),
      reason: String(reason),
    };
    noDeformZones.push(z);
    return z;
  }

  function upsertFogVolume(vol) {
    const rec = {
      id: String(vol.id || `fog_${fogVolumes.length + 1}`),
      kind: vol.kind === 'WarFog' || vol.kind === 'SphereFog' ? vol.kind : 'BoxSceneFog',
      center: {
        x: Number(vol.center?.x) || 0,
        y: Number(vol.center?.y) || 1.5,
        z: Number(vol.center?.z) || 0,
      },
      extents: {
        x: Math.max(1, Number(vol.extents?.x) || 5),
        y: Math.max(0.5, Number(vol.extents?.y) || 2),
        z: Math.max(1, Number(vol.extents?.z) || 5),
      },
      density: clamp(vol.density ?? 0.65, 0, 1),
      color: String(vol.color || '#8fa8a0'),
      interactiveAdvect: vol.interactiveAdvect !== false,
    };
    const idx = fogVolumes.findIndex((f) => f.id === rec.id);
    if (idx >= 0) fogVolumes[idx] = rec;
    else fogVolumes.push(rec);
    return rec;
  }

  function setNoCommercialMode(flag) {
    noCommercialMode = Boolean(flag);
    return getFilteredAssets();
  }

  function setAssetFilter({ category = activeCategory, query = searchQuery } = {}) {
    activeCategory = String(category || 'all');
    searchQuery = String(query || '').trim().toLowerCase();
    return getFilteredAssets();
  }

  function getFilteredAssets() {
    return catalogEntries
      .filter((entry) => {
        if (activeCategory !== 'all' && entry.category !== activeCategory) return false;
        if (searchQuery && !`${entry.id} ${entry.name} ${entry.category}`.toLowerCase().includes(searchQuery)) {
          return false;
        }
        return true;
      })
      .map((entry) => ({
        ...entry,
        effectiveSource: noCommercialMode || !entry.glbPath ? 'procedural_fallback' : 'commercial_glb',
      }));
  }

  function selectAsset(assetId) {
    const found = catalogEntries.find((e) => e.id === String(assetId));
    if (!found) return null;
    selectedAssetId = found.id;
    return {
      ...found,
      effectiveSource: noCommercialMode || !found.glbPath ? 'procedural_fallback' : 'commercial_glb',
    };
  }

  function instantiateSelectedAsset({ position = { x: 0, y: 0, z: 0 }, assetId = selectedAssetId } = {}) {
    const entry = catalogEntries.find((e) => e.id === String(assetId)) || catalogEntries[0];
    if (!entry) return null;
    const entity = {
      id: `${entry.id}_inst_${instantiatedAssets.length + 1}`,
      name: entry.name,
      prefabId: entry.id,
      type: entry.category,
      folderPath: `Palette/${entry.category}`,
      position: [Number(position.x) || 0, Number(position.y) || 0, Number(position.z) || 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      components: {
        prefab: { prefabId: entry.id, source: noCommercialMode || !entry.glbPath ? 'procedural_fallback' : 'commercial_glb' },
        material: { materialId: materialConfig.materialId },
      },
    };
    instantiatedAssets.push(entity);
    if (outlinerState && typeof outlinerState.registerEntity === 'function') {
      outlinerState.registerEntity(entity);
    }
    if (worldManager && worldManager.activeSceneId && worldManager.loadedScenes?.has(worldManager.activeSceneId)) {
      const sc = worldManager.loadedScenes.get(worldManager.activeSceneId);
      if (sc.entities instanceof Map) {
        sc.entities.set(entity.id, entity);
        sc.dirty = true;
      } else if (Array.isArray(sc.entities)) {
        sc.entities.push(entity);
      }
    }
    return entity;
  }

  function inspectMaterial(patch = {}) {
    const families = FT_PBR_UBER_FAMILY_LIST;
    if (patch.shaderFamily && families.includes(patch.shaderFamily)) {
      materialConfig.shaderFamily = patch.shaderFamily;
    }
    if (patch.materialId) materialConfig.materialId = String(patch.materialId);
    if (patch.ormTier === 'full_orm' || patch.ormTier === 'mobile_albedo_only') {
      materialConfig.ormTier = patch.ormTier;
    }
    if (patch.baseColor) materialConfig.baseColor = String(patch.baseColor);
    if (patch.metallic !== undefined) materialConfig.metallic = clamp(patch.metallic, 0, 1);
    if (patch.roughness !== undefined) materialConfig.roughness = clamp(patch.roughness, 0.04, 1);
    if (patch.wetness !== undefined) materialConfig.wetness = clamp(patch.wetness, 0, 1);
    if (patch.weathering && typeof patch.weathering === 'object') {
      materialConfig.weathering = {
        rustAmount: clamp(patch.weathering.rustAmount ?? materialConfig.weathering.rustAmount, 0, 1),
        dustAmount: clamp(patch.weathering.dustAmount ?? materialConfig.weathering.dustAmount, 0, 1),
        edgeWear: clamp(patch.weathering.edgeWear ?? materialConfig.weathering.edgeWear, 0, 1),
        damageBurn: clamp(patch.weathering.damageBurn ?? materialConfig.weathering.damageBurn, 0, 1),
      };
    }

    // 湿润压暗降糙预览球体计算参数
    const effectiveRoughness = clamp(materialConfig.roughness * (1 - materialConfig.wetness * 0.65), 0.06, 1);
    const albedoDarken = Number((1 - materialConfig.wetness * 0.35).toFixed(3));
    return {
      material: JSON.parse(JSON.stringify(materialConfig)),
      previewSphere: {
        shaderFamily: materialConfig.shaderFamily,
        effectiveRoughness: Number(effectiveRoughness.toFixed(3)),
        albedoDarken,
        ormTier: materialConfig.ormTier,
      },
    };
  }

  function placeEnvironmentProbe(spec = {}) {
    const vol = probeSystem.registerProbeVolume(spec);
    return buildProbeGizmoDescriptor(vol);
  }

  function buildProbeGizmoDescriptor(vol) {
    if (!vol) return null;
    const bd = vol.blendDistance;
    const innerMin = [
      Math.min(vol.probePos[0], vol.boxMin[0] + bd),
      Math.min(vol.probePos[1], vol.boxMin[1] + bd),
      Math.min(vol.probePos[2], vol.boxMin[2] + bd),
    ];
    const innerMax = [
      Math.max(vol.probePos[0], vol.boxMax[0] - bd),
      Math.max(vol.probePos[1], vol.boxMax[1] - bd),
      Math.max(vol.probePos[2], vol.boxMax[2] - bd),
    ];
    return {
      id: vol.id,
      isInterior: vol.isInterior,
      probePos: [...vol.probePos],
      outerBoxMin: [...vol.boxMin],
      outerBoxMax: [...vol.boxMax],
      innerBoxMin: innerMin,
      innerBoxMax: innerMax,
      blendDistance: vol.blendDistance,
      importance: vol.importance,
      boxProjection: vol.boxProjection,
      interiorMinAmbientFloor: vol.interiorMinAmbientFloor,
    };
  }

  function bakeEnvironmentProbe(probeId = null) {
    lastBakeReport = probeSystem.bakeProbeSh(probeId);
    return lastBakeReport;
  }

  function setShMode(mode) {
    return probeSystem.setShMode(mode === SH_MODES.SH16_RADIANCE ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE);
  }

  function setFogAlgorithm(alg) {
    const next = Object.values(BOX_SCENE_FOG_ALGORITHMS).includes(alg) ? alg : BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING;
    fogAlgorithm = next;
    if (boxSceneFog && typeof boxSceneFog.setAlgorithm === 'function') {
      boxSceneFog.setAlgorithm(next);
    }
    return fogAlgorithm;
  }

  return {
    probeSystem,
    getWorldToolsSnapshot: () => ({
      roadSplines: JSON.parse(JSON.stringify(roadSplines)),
      riverSplines: JSON.parse(JSON.stringify(riverSplines)),
      noDeformZones: JSON.parse(JSON.stringify(noDeformZones)),
      fogVolumes: JSON.parse(JSON.stringify(fogVolumes)),
      environmentProbes: probeSystem.listProbeVolumes().map(buildProbeGizmoDescriptor),
      shMode: probeSystem.getShMode(),
      fogAlgorithm,
      lastBakeReport,
      noCommercialMode,
      selectedAssetId,
      instantiatedCount: instantiatedAssets.length,
      material: JSON.parse(JSON.stringify(materialConfig)),
      availableShaderFamilies: [...FT_PBR_UBER_FAMILY_LIST],
    }),
    updateSplineControlPoint,
    addNoDeformZone,
    upsertFogVolume,
    placeEnvironmentProbe,
    bakeEnvironmentProbe,
    setShMode,
    setFogAlgorithm,
    exportSceneEnvironmentJson: () => probeSystem.exportSceneProbesJson(),
    setNoCommercialMode,
    setAssetFilter,
    getFilteredAssets,
    selectAsset,
    instantiateSelectedAsset,
    inspectMaterial,
    exportMaterialJson: () => JSON.stringify(materialConfig, null, 2),
  };
}

/**
 * 挂载底部 Asset Palette 与右侧 FT_PBR 材质球体 Inspector DOM。
 */
export function mountWorldToolsAndPalettePanels({
  paletteContainer = null,
  materialContainer = null,
  worldToolsState,
  onChanged = null,
} = {}) {
  const mkH = (el) => {
    const doc = el?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    return (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  };
  const notify = () => {
    render();
    if (typeof onChanged === 'function') onChanged();
  };

  function render() {
    const snap = worldToolsState.getWorldToolsSnapshot();
    const assets = worldToolsState.getFilteredAssets();
    const matInfo = worldToolsState.inspectMaterial({});

    if (paletteContainer) {
      const h = mkH(paletteContainer);
      clearDomChildren(paletteContainer);
      const palRoot = h('div', { style: 'display:flex;flex-direction:column;gap:5px;font-size:11px;color:#e5eef8;' },
        h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:6px;' },
          h('strong', { style: 'color:#93c5fd;' }, '📦 Asset Palette (catalog.json)'),
          h('div', { style: 'display:flex;gap:4px;align-items:center;' },
            h('button', {
              'data-pal-nocomm': '',
              style: `background:${snap.noCommercialMode ? '#d97706' : '#2a9d8f'};color:#fff;border:0;border-radius:4px;padding:2px 7px;cursor:pointer;`,
              onClick: () => { worldToolsState.setNoCommercialMode(!snap.noCommercialMode); notify(); },
            }, snap.noCommercialMode ? '--no-commercial 兜底预览' : '商业资产模式'),
            h('button', {
              'data-pal-spawn': '',
              style: 'background:#2563eb;color:#fff;border:0;border-radius:4px;padding:2px 7px;cursor:pointer;',
              onClick: () => { worldToolsState.instantiateSelectedAsset({ position: { x: 2, y: 0, z: -2 } }); notify(); },
            }, '+ 放入 Scene')
          )
        ),
        h('div', { style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:5px;' },
          assets.map((a) => h('div', {
            'data-pal-card': a.id,
            dataset: { palCard: a.id },
            style: `background:${a.id === snap.selectedAssetId ? '#1e3a5f' : '#0f1722'};border:1px solid ${a.id === snap.selectedAssetId ? '#60a5fa' : '#243447'};border-radius:5px;padding:5px;cursor:pointer;`,
            onClick: () => { worldToolsState.selectAsset(a.id); notify(); },
          },
          h('div', { style: 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, a.name),
          h('div', { style: 'font-size:10px;color:#94a3b8;' },
            `${a.category} · `,
            h('span', { style: `color:${a.effectiveSource === 'procedural_fallback' ? '#fbbf24' : '#6ee7b7'};` },
              a.effectiveSource === 'procedural_fallback' ? 'Procedural' : 'GLB')
          )))
        )
      );
      if (palRoot) paletteContainer.appendChild(palRoot);
    }

    if (materialContainer) {
      const h = mkH(materialContainer);
      const m = matInfo.material;
      const ps = matInfo.previewSphere;
      const specGlow = Math.round((1 - ps.effectiveRoughness) * 75 + 15);
      clearDomChildren(materialContainer);
      const matRoot = h('div', { style: 'display:flex;flex-direction:column;gap:5px;font-size:11px;color:#e5eef8;' },
        h('strong', { style: 'color:#f472b6;' }, '🎨 FT_PBR 材质与废土做旧'),
        h('div', { style: 'display:flex;gap:8px;align-items:center;' },
          h('div', { style: `width:54px;height:54px;border-radius:50%;flex:none;border:1px solid #334155;background:radial-gradient(circle at 32% 28%, rgba(255,255,255,${(specGlow / 100).toFixed(2)}), ${m.baseColor} 48%, #1a1714 100%);box-shadow:inset -6px -8px 14px rgba(0,0,0,0.65);` }),
          h('div', { style: 'font-size:10px;line-height:1.45;font-family:monospace;' },
            h('div', null, '族: ', h('b', null, m.shaderFamily)),
            h('div', null, 'ORM: ', h('b', null, m.ormTier), ' · effRough: ', h('b', null, ps.effectiveRoughness)),
            h('div', null, `四参: 锈${m.weathering.rustAmount} 尘${m.weathering.dustAmount} 磨${m.weathering.edgeWear} 灼${m.weathering.damageBurn}`)
          )
        ),
        h('label', { style: 'font-size:10px;' }, `湿润 Wetness (${m.wetness.toFixed(2)})`,
          h('input', {
            'data-mat-wet': '', type: 'range', min: 0, max: 1, step: 0.05, value: m.wetness, style: 'width:100%;',
            onInput: (e) => { worldToolsState.inspectMaterial({ wetness: Number(e.target.value) }); notify(); },
          })
        ),
        h('label', { style: 'font-size:10px;' }, `锈蚀 Rust (${m.weathering.rustAmount.toFixed(2)})`,
          h('input', {
            'data-mat-rust': '', type: 'range', min: 0, max: 1, step: 0.05, value: m.weathering.rustAmount, style: 'width:100%;',
            onInput: (e) => { worldToolsState.inspectMaterial({ weathering: { rustAmount: Number(e.target.value) } }); notify(); },
          })
        )
      );
      if (matRoot) materialContainer.appendChild(matRoot);
    }
  }

  render();
  return {
    render,
    dispose: () => {
      if (paletteContainer) clearDomChildren(paletteContainer);
      if (materialContainer) clearDomChildren(materialContainer);
    },
  };
}
