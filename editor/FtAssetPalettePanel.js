// FtAssetPalettePanel.js — L4 零硬编码轻量级关卡资产/Prefab 组装调色板（内置8组件构件 + AssetVault零拷贝挂载 + 拖拽/点击原子入景，<=280L）。
// 工程铁律：1) 严格零 innerHTML（全 createElement + textContent）；2) --no-commercial 严格 0 次 /shared-assets/* 请求、0 条 404；
//           3) 所有拖入/点击装配 100% 走 FtSceneTransactionBus（一步 Ctrl+Z 撤销），随 editor/ 在 --release 中 0 B 物理剥离。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

const STYLE_ID = 'ft-gom-asset-palette-style-v1';
export const FT_ASSET_PALETTE_MIME = 'application/x-ftengine-palette-item';

const CATEGORY_COLORS = Object.freeze({
  character: '#f59e0b', architecture: '#94a3b8', prop: '#d97706', foliage: '#22c55e', vfx: '#fb7185',
});

export const DEFAULT_BUILTIN_PALETTE_ITEMS = Object.freeze([
  Object.freeze({
    id: 'builtin_hero_sentinel', kind: 'builtin', category: 'character', icon: 'cube', label: '重甲哨卫骑士', subtitle: 'Mesh + CapsuleCollider + GPU Animator',
    folder: 'Actors/Sentinels', tags: ['Unit.Character.Sentinel', 'Combat.Animated'], baseY: 0.95, scale: [0.95, 1.85, 0.95],
    components: [
      { type: 'FtMeshRenderer', props: { color: '#eab308', roughness: 0.36, metallic: 0.72 } },
      { type: 'FtCollider', props: { shape: 'capsule', center: [0, 0, 0], radius: 0.48, height: 1.85, isTrigger: false } },
      { type: 'FtAnimator', props: { clipName: 'CombatPatrol', speed: 1.15, loop: true, useGpuVat: true, playing: true } },
    ],
  }),
  Object.freeze({
    id: 'builtin_ember_brazier', kind: 'builtin', category: 'vfx', icon: 'spark', label: '赐福余烬火盆', subtitle: 'Mesh + Trigger + Light + ParticleEmitter',
    folder: 'Level/Bonfires', tags: ['Interactable.GraceBonfire', 'VFX.Ember'], baseY: 0.55, scale: [0.9, 1.1, 0.9],
    components: [
      { type: 'FtMeshRenderer', props: { color: '#ea580c', roughness: 0.48, metallic: 0.35 } },
      { type: 'FtCollider', props: { shape: 'sphere', center: [0, 0.2, 0], radius: 1.15, isTrigger: true } },
      { type: 'FtLightComponent', props: { lightType: 'point', color: '#ff922b', intensity: 15, radius: 16 } },
      { type: 'FtParticleEmitter', props: { presetId: 'vfx_bonfire_embers', emitRate: 34, maxParticles: 220, lifetime: 1.5, startSize: 0.22, startColor: '#ff922b', autoPlay: true } },
    ],
  }),
  Object.freeze({
    id: 'builtin_fortress_wall', kind: 'builtin', category: 'architecture', icon: 'box', label: '战术掩体防爆墙', subtitle: 'Mesh + BoxCollider (实心阻挡)',
    folder: 'Outpost/Defenses', tags: ['Prop.Cover.Wall'], baseY: 0.7, scale: [2.4, 1.4, 0.6],
    components: [
      { type: 'FtMeshRenderer', props: { color: '#64748b', roughness: 0.82, metallic: 0.18 } },
      { type: 'FtCollider', props: { shape: 'box', center: [0, 0, 0], size: [1, 1, 1], isTrigger: false } },
    ],
  }),
  Object.freeze({
    id: 'builtin_pulse_trigger', kind: 'builtin', category: 'prop', icon: 'radio', label: '声波脉冲触发器', subtitle: 'TriggerCollider + Particle + AudioSource',
    folder: 'Level/Triggers', tags: ['Volume.Trigger.Pulse'], baseY: 0.35, scale: [1.5, 0.7, 1.5],
    components: [
      { type: 'FtMeshRenderer', props: { color: '#06b6d4', roughness: 0.28, metallic: 0.62 } },
      { type: 'FtCollider', props: { shape: 'box', center: [0, 0.3, 0], size: [1.2, 1.6, 1.2], isTrigger: true } },
      { type: 'FtParticleEmitter', props: { presetId: 'vfx_cyan_sparks', emitRate: 22, maxParticles: 160, lifetime: 1.3, startSize: 0.18, startColor: '#72a6b9', autoPlay: true } },
      { type: 'FtAudioSource', props: { clipRef: 'sfx_pulse_field.ftaud', volume: 0.7, loop: true, spatialRange: 24 } },
    ],
  }),
]);

function injectPaletteStyles() {
  if (typeof document === 'undefined') return;
  injectFtUiTokens(document);
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pal-root{display:flex;flex-direction:column;height:100%;background:var(--ft-surface,rgba(23,25,28,.96));color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;border-right:1px solid var(--ft-border,rgba(222,217,206,.14));border-top:1px solid var(--ft-border,rgba(222,217,206,.14));}
.ft-pal-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));font-weight:700;color:var(--ft-text-1,#DED9CE);}
.ft-pal-bar{display:flex;gap:4px;flex-wrap:wrap;padding:6px 8px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}
.ft-pal-inp{flex:1 1 100px;min-width:0;padding:3px 6px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11px;}
.ft-pal-tab{padding:2px 7px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font-size:10.5px;cursor:pointer;}
.ft-pal-tab.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}
.ft-pal-list{flex:1;overflow-y:auto;padding:6px 8px;display:flex;flex-direction:column;gap:5px;}
.ft-pal-card{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:6px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);cursor:grab;user-select:none;}
.ft-pal-card:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.6));background:var(--ft-bg-3,#24282D);}
.ft-pal-info{min-width:0;flex:1;}
.ft-pal-title{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-pal-sub{font-size:10px;color:var(--ft-text-2,#9A968D);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-pal-add{padding:3px 7px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-text-1,#DED9CE);font-size:10.5px;font-weight:600;cursor:pointer;flex-shrink:0;}
.ft-pal-chip{padding:1px 6px;border-radius:999px;font-size:10px;background:var(--ft-play-bg,rgba(90,148,120,.18));border:1px solid rgba(90,148,120,.48);color:var(--ft-play-hi,#70AE90);}`;
  document.head.appendChild(st);
}

function mkEl(tag, cls = '', text = null) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}
/** 将 AssetVault manifest.json 零拷贝转换为关卡组装台条目（自动按包围盒推导 FtCollider 与 FtAnimator）。 */
export function parseAssetVaultManifestToPaletteItems(manifest = {}, { maxItems = 16 } = {}) {
  const rawItems = Array.isArray(manifest?.items) ? manifest.items : [];
  const out = [];
  for (let i = 0; i < rawItems.length && out.length < maxItems; i += 1) {
    const it = rawItems[i];
    if (!it || it.category === 'terrain') continue;
    const dims = Array.isArray(it.lod0?.dimensionsMeters) ? it.lod0.dimensionsMeters : [1.4, 1.8, 1.4];
    const clampDim = (v, hi) => Math.max(0.4, Math.min(hi, Number(v) || 1.2));
    const sx = clampDim(dims[0] * 0.35, 3.2), sy = clampDim(dims[1] * 0.35, 3.8), sz = clampDim(dims[2] * 0.35, 3.2);
    const isChar = it.category === 'character';
    const comps = [
      { type: 'FtMeshRenderer', props: { assetUrl: it.lod0?.url || it.lod0?.path || null, color: CATEGORY_COLORS[it.category] || '#cbd5e1', roughness: 0.62, metallic: isChar ? 0.45 : 0.12 } },
      isChar
        ? { type: 'FtCollider', props: { shape: 'capsule', radius: Math.max(0.35, sx * 0.45), height: sy, isTrigger: false } }
        : { type: 'FtCollider', props: { shape: 'box', size: [1, 1, 1], isTrigger: false } },
    ];
    if (isChar) comps.push({ type: 'FtAnimator', props: { clipName: 'Idle', speed: 1.0, useGpuVat: true, playing: true } });
    out.push({
      id: `vault_${it.name || i}`, kind: 'vault', category: it.category || 'prop',
      icon: isChar ? 'cube' : (it.category === 'foliage' ? 'spark' : 'mesh'),
      label: String(it.title || it.name || `VaultAsset_${i}`),
      subtitle: `AssetVault · ${it.category || 'mesh'} (${it.lod0?.triangles || 0} tris)`,
      folder: `AssetVault/${it.category || 'Props'}`,
      tags: [`AssetVault.${it.category || 'Prop'}`],
      baseY: sy * 0.5, scale: [Number(sx.toFixed(2)), Number(sy.toFixed(2)), Number(sz.toFixed(2))],
      components: comps,
    });
  }
  return out;
}

/** 创建轻量级关卡组装调色板（点击或拖入 3D 视口经 FtSceneTransactionBus 一键原子装配）。 */
export function createFtAssetPalettePanel({
  container = null, world, bus, prefabLibrary = null, dropTarget = null,
  resolveDropPosition = null, onSpawned = null,
} = {}) {
  if (!world || !bus) throw new Error('createFtAssetPalettePanel: 需要 world 与 bus');
  let filterKind = 'all', searchText = '', vaultSource = 'builtin_only', activeDragId = '', spawnSeq = 0, disposed = false;
  const vaultItems = [];
  let root = null, listEl = null, badgeEl = null;

  function getAllItems() {
    const pfItems = (prefabLibrary?.listPrefabs?.() || []).map((pf) => ({
      id: `prefab:${pf.prefabId}`, prefabId: pf.prefabId, kind: 'prefab', icon: 'prefab',
      label: pf.label || pf.prefabId, subtitle: `Prefab CDO · ${pf.prefabId}`, baseY: 0.65,
    }));
    return [...pfItems, ...DEFAULT_BUILTIN_PALETTE_ITEMS, ...vaultItems];
  }

  function nextGridPosition(baseY = 0.6) {
    const idx = spawnSeq++;
    const ring = 2.6 + Math.floor(idx / 6) * 2.0, ang = (idx % 6) * (Math.PI / 3) + 0.35;
    return [Number((Math.cos(ang) * ring).toFixed(2)), Number(baseY.toFixed(2)), Number((Math.sin(ang) * ring).toFixed(2))];
  }

  function spawnItem(itemId, { position = null, source = 'human' } = {}) {
    const item = getAllItems().find((it) => it.id === itemId || it.prefabId === itemId);
    if (!item) return { ok: false, code: 'PALETTE_ITEM_NOT_FOUND', message: `未找到调色板资产 "${itemId}"` };
    const pos = Array.isArray(position) && position.length >= 3
      ? [Number(position[0]) || 0, Number(position[1] ?? item.baseY) || 0, Number(position[2]) || 0]
      : nextGridPosition(item.baseY ?? 0.6);
    const suffix = world.objectCount + 1;
    const res = item.kind === 'prefab'
      ? bus.execute({ op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: item.prefabId, name: `${item.prefabId}_${suffix}`, transform: { position: pos } }, { source })
      : bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, name: `${item.id.replace(/^(?:builtin|vault)_/, '')}_${suffix}`, editorFolderPath: item.folder || 'Level/Assembled', tags: item.tags || ['Prop.Assembled'], transform: { position: pos, scale: item.scale || [1, 1, 1] }, components: item.components }, { source });
    if (res.ok) onSpawned?.(world.findById(res.result.rootId || res.result.id), item);
    return res;
  }

  async function loadAssetVaultManifest({
    capabilitiesUrl = '/__demo-capabilities.json', manifestUrl = '', noCommercial = false, fetchImpl = globalThis.fetch,
  } = {}) {
    vaultItems.length = 0;
    const finish = (src, count = 0) => { vaultSource = src; refresh(); return { ok: true, source: src, addedCount: count }; };
    if (noCommercial || typeof fetchImpl !== 'function') return finish('no_commercial_fallback', 0);
    try {
      let targetUrl = String(manifestUrl || '').trim();
      if (!targetUrl) {
        const capRes = await fetchImpl(capabilitiesUrl);
        if (!capRes?.ok) return finish('builtin_only');
        const caps = await capRes.json();
        if (caps?.noCommercialMode || !caps?.soulsDarkSliceAvailable || !caps?.soulsDarkSliceManifestPath) return finish('builtin_only');
        targetUrl = caps.soulsDarkSliceManifestPath;
      }
      const mRes = await fetchImpl(targetUrl);
      if (!mRes?.ok) return finish('builtin_only');
      const parsed = parseAssetVaultManifestToPaletteItems(await mRes.json());
      vaultItems.push(...parsed);
      return finish(parsed.length > 0 ? 'asset_vault_mounted' : 'builtin_only', parsed.length);
    } catch (err) {
      console.debug?.('[FtAssetPalettePanel] vault fallback:', err?.message || err);
      return finish('builtin_only');
    }
  }

  function refresh() {
    if (disposed || !listEl) return;
    const all = getAllItems().filter((it) => {
      if (filterKind !== 'all' && it.kind !== filterKind) return false;
      if (!searchText) return true;
      const q = searchText.toLowerCase();
      return it.label.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q) || it.id.toLowerCase().includes(q);
    });
    if (badgeEl) badgeEl.textContent = vaultItems.length > 0 ? `Vault +${vaultItems.length}` : '本地库 (0 404)';
    listEl.replaceChildren();
    for (const item of all) {
      const card = mkEl('div', 'ft-pal-card');
      card.draggable = true;
      card.dataset.paletteId = item.id;
      card.addEventListener('dragstart', (ev) => {
        activeDragId = item.id;
        ev.dataTransfer?.setData?.(FT_ASSET_PALETTE_MIME, item.id);
        ev.dataTransfer?.setData?.('text/plain', item.id);
      });
      const info = mkEl('div', 'ft-pal-info');
      const titleRow = mkEl('div', 'ft-pal-title');
      const ic = createFtIcon(item.icon || 'mesh', { size: 13 });
      if (ic) titleRow.appendChild(ic);
      titleRow.appendChild(mkEl('span', '', item.label));
      info.append(titleRow, mkEl('div', 'ft-pal-sub', item.subtitle));
      const addBtn = mkEl('button', 'ft-pal-add', '+ 装配');
      addBtn.type = 'button';
      addBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); spawnItem(item.id); });
      card.addEventListener('dblclick', () => spawnItem(item.id));
      card.append(info, addBtn);
      listEl.appendChild(card);
    }
  }

  const onDragOver = (ev) => { if (!disposed) { ev.preventDefault?.(); } };
  const onDrop = (ev) => {
    if (disposed) return;
    ev.preventDefault?.();
    const id = ev?.dataTransfer?.getData?.(FT_ASSET_PALETTE_MIME) || ev?.dataTransfer?.getData?.('text/plain') || activeDragId;
    activeDragId = '';
    if (!id) return;
    const item = getAllItems().find((it) => it.id === id);
    const pos = typeof resolveDropPosition === 'function' ? resolveDropPosition(ev.clientX ?? 0, ev.clientY ?? 0, item) : null;
    spawnItem(id, { position: pos });
  };

  if (container && typeof document !== 'undefined') {
    injectPaletteStyles();
    root = mkEl('div', 'ft-pal-root');
    const hdr = mkEl('div', 'ft-pal-hdr');
    badgeEl = mkEl('span', 'ft-pal-chip', '本地库 (0 404)');
    hdr.append(mkEl('span', '', 'Asset Palette 组装台'), badgeEl);

    const bar = mkEl('div', 'ft-pal-bar');
    const inp = Object.assign(mkEl('input', 'ft-pal-inp'), { type: 'text', placeholder: '检索构件 / Prefab / AssetVault...' });
    inp.addEventListener('input', () => { searchText = inp.value.trim(); refresh(); });
    bar.appendChild(inp);
    const tabs = [];
    for (const [k, lbl] of [['all', '全部'], ['prefab', 'Prefab'], ['builtin', '8组件构件'], ['vault', 'Vault']]) {
      const tb = mkEl('button', `ft-pal-tab${k === filterKind ? ' active' : ''}`, lbl);
      tb.type = 'button';
      tb.dataset.palTab = k;
      tb.addEventListener('click', () => {
        filterKind = k;
        for (const b of tabs) b.className = `ft-pal-tab${b.dataset.palTab === filterKind ? ' active' : ''}`;
        refresh();
      });
      tabs.push(tb);
      bar.appendChild(tb);
    }
    listEl = mkEl('div', 'ft-pal-list');
    root.append(hdr, bar, listEl);
    container.appendChild(root);
  }

  dropTarget?.addEventListener?.('dragover', onDragOver);
  dropTarget?.addEventListener?.('drop', onDrop);
  const unsubTx = bus.onTransaction((ev) => { if (ev.op === FT_TRANSACTION_OPS.INSTANTIATE_PREFAB) refresh(); });
  refresh();

  return {
    refresh,
    getItems: getAllItems,
    getVaultSource: () => vaultSource,
    spawnItem,
    loadAssetVaultManifest,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubTx?.();
      dropTarget?.removeEventListener?.('dragover', onDragOver);
      dropTarget?.removeEventListener?.('drop', onDrop);
      root?.remove?.();
      root = null; listEl = null; badgeEl = null;
    },
  };
}
