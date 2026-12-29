// FtEcsSoaMemorySnapshot.js — L4 GO 薄门面 ↔ 底层连续 DenseSoAStore 内存快照提取与样式表辅助子模块（<=175L）。
// 严格零 innerHTML、0 空 catch、0 盘符，随 FTEngine/editor/ 在 --release 构建中 0 B 物理剥离。

const STYLE_ID = 'ft-ecs-soa-mem-inspector-style-v1';

export const SOA_MEMORY_POOL_TABS = Object.freeze([
  Object.freeze({ type: 'Transform', label: 'TransformSoA', short: 'TF', cols: ['localPosition', 'localRotation', 'worldPosition', 'parentDenseIndex', 'depth', 'dirtyFlags'] }),
  Object.freeze({ type: 'FtMeshRenderer', label: 'MeshRenderer', short: 'Mesh', cols: ['color', 'roughness', 'metallic', 'castShadow', 'visible'] }),
  Object.freeze({ type: 'FtRenderTrackBridgeComponent', label: 'RenderTrack', short: 'Track', cols: ['track', 'instanceCount', 'chunkSize', 'lodBias'] }),
  Object.freeze({ type: 'FtLightComponent', label: 'Light', short: 'Light', cols: ['lightType', 'color', 'intensity', 'radius', 'castShadows'] }),
  Object.freeze({ type: 'FtCameraComponent', label: 'Camera', short: 'Cam', cols: ['projection', 'fovDeg', 'near', 'far', 'depth'] }),
  Object.freeze({ type: 'FtAudioSource', label: 'AudioSource', short: 'Audio', cols: ['volume', 'pitch', 'spatialRange', 'loop', 'playing'] }),
  Object.freeze({ type: 'FtCollider', label: 'Collider', short: 'Col', cols: ['shape', 'center', 'size', 'radius', 'height', 'isTrigger'] }),
  Object.freeze({ type: 'FtAnimator', label: 'Animator', short: 'Anim', cols: ['speed', 'normalizedTime', 'blendDuration', 'loop', 'useGpuVat', 'playing'] }),
  Object.freeze({ type: 'FtParticleEmitter', label: 'Particle', short: 'Ptc', cols: ['emitRate', 'maxParticles', 'lifetime', 'startSize', 'startColor', 'autoPlay'] }),
  Object.freeze({ type: 'FtGiVolume', label: 'GiVolume', short: 'GiVol', cols: ['priority', 'boundsSize', 'blendDistance', 'skyVisibility', 'sh16Intensity', 'iblIntensity'] }),
]);

const SHORT_BADGE_MAP = new Map(SOA_MEMORY_POOL_TABS.map((t) => [t.type, t.short]));

/** 格式化 64-bit 实体组件位掩码（十六进制 + 低 16 位分组二进制位段）。 */
export function formatEntityMask64(lo = 0, hi = 0) {
  const uLo = (Number(lo) || 0) >>> 0, uHi = (Number(hi) || 0) >>> 0;
  const hex = `0x${uHi.toString(16).padStart(8, '0')}_${uLo.toString(16).padStart(8, '0')}`;
  const raw16 = (uLo & 0xffff).toString(2).padStart(16, '0');
  const binLow16 = `${raw16.slice(0, 4)}_${raw16.slice(4, 8)}_${raw16.slice(8, 12)}_${raw16.slice(12, 16)}`;
  return { lo: uLo, hi: uHi, hex, binLow16 };
}

export function resolveSoaDenseStore(world, poolType, registry = null) {
  if (!world) return { store: null, pool: null };
  if (poolType === 'Transform') return { store: world.transformStore?.denseStore || null, pool: null };
  let pool = world.ecs?.getPool?.(poolType) || null;
  if (!pool && registry && typeof registry.getSchema === 'function') {
    const schema = registry.getSchema(poolType);
    if (schema && schema.storage === 'soa') pool = world.ecs.getOrCreatePool(schema);
  }
  return { store: pool?.denseStore || null, pool };
}

function fmtCellValue(arr, denseIndex, comps) {
  const base = denseIndex * comps;
  const isFloat = arr instanceof Float32Array || arr instanceof Float64Array;
  const fmtN = (v) => (isFloat ? Number(v).toFixed(2) : String(Math.trunc(Number(v) || 0)));
  if (comps === 1) return fmtN(arr[base]);
  const parts = [];
  for (let c = 0; c < Math.min(comps, 4); c += 1) parts.push(fmtN(arr[base + c]));
  return `[${parts.join(', ')}]`;
}

/** 提取左栏顶层 FtGameObject 薄门面快照列表（按 entityId 升序）。 */
export function inspectWorldGoFacadeList(world, activePoolType = 'Transform', registry = null) {
  if (!world) return [];
  const { store } = resolveSoaDenseStore(world, activePoolType, registry);
  const list = world.listAllGameObjects().filter((g) => g && !g.isDestroyed);
  list.sort((a, b) => a.entityId - b.entityId);
  return list.map((go) => {
    const m = world.ecs.getEntityMask(go.entityId);
    const fmt = formatEntityMask64(m.lo, m.hi);
    const compTypes = ['Transform', ...go.components.map((c) => c.componentType)];
    return {
      id: go.id, name: go.name, entityId: go.entityId,
      maskLo: fmt.lo, maskHi: fmt.hi, maskHex: fmt.hex, maskBin: fmt.binLow16,
      componentTypes: compTypes,
      badges: compTypes.map((t) => SHORT_BADGE_MAP.get(t) || t.replace(/^Ft/, '').slice(0, 7)),
      denseIndex: store ? store.getDenseIndex(go.entityId) : -1,
    };
  });
}

/** 提取右栏底层连续 DenseSoAStore 物理内存指标与 [0..count-1] 紧凑槽位快照。 */
export function inspectSoaPoolSnapshot(world, poolType = 'Transform', { registry = null } = {}) {
  const { store } = resolveSoaDenseStore(world, poolType, registry);
  if (!store) {
    return {
      poolType, exists: false, count: 0, capacity: 0, sparseCapacity: 0,
      totalAlignedBytes: 0, all16ByteAligned: true, viewTypes: [], sparsePairs: [], sparseSummary: '(未分配)', columns: [], rows: [],
    };
  }
  const denseToEnt = store.getDenseToEntityArray();
  let totalAlignedBytes = denseToEnt.buffer.byteLength;
  let all16ByteAligned = (denseToEnt.buffer.byteLength % 16) === 0;
  const viewTypeSet = new Set([denseToEnt.constructor.name]);
  const allCols = store.fieldNames.map((fname) => {
    const arr = store.getFieldArray(fname);
    const bufBytes = store.getBackingBuffer(fname).byteLength;
    totalAlignedBytes += bufBytes;
    if ((bufBytes % 16) !== 0) all16ByteAligned = false;
    viewTypeSet.add(arr.constructor.name);
    const metaComps = store.getFieldSpec?.(fname)?.components ?? store._fieldsByName?.get?.(fname)?.components;
    const comps = Number.isInteger(metaComps) && metaComps > 0 ? metaComps : Math.max(1, Math.round(arr.length / Math.max(1, store.capacity)));
    return { name: fname, viewType: arr.constructor.name, components: comps, byteLength: bufBytes, arr };
  });

  const tabSpec = SOA_MEMORY_POOL_TABS.find((t) => t.type === poolType);
  const preferred = tabSpec ? tabSpec.cols : allCols.slice(0, 6).map((c) => c.name);
  const dispCols = preferred.map((n) => allCols.find((c) => c.name === n)).filter(Boolean);
  const activeCols = dispCols.length > 0 ? dispCols : allCols.slice(0, 6);

  const sparsePairs = [], rows = [];
  for (let d = 0; d < store.count; d += 1) {
    const eid = denseToEnt[d];
    const go = world.findByEntityId?.(eid) || null;
    sparsePairs.push({ entityId: eid, denseIndex: d });
    const cells = {};
    for (let c = 0; c < activeCols.length; c += 1) cells[activeCols[c].name] = fmtCellValue(activeCols[c].arr, d, activeCols[c].components);
    rows.push({ denseIndex: d, entityId: eid, goId: go?.id || '', goName: go?.name || `Entity_${eid}`, cells });
  }
  const sparsePreview = sparsePairs.slice(0, 10).map((p) => `eid#${p.entityId}→d[${p.denseIndex}]`).join(' · ');
  const sparseSummary = sparsePairs.length === 0 ? '(空池 0 项)' : (sparsePairs.length > 10 ? `${sparsePreview} …(+${sparsePairs.length - 10})` : sparsePreview);

  return {
    poolType, exists: true, count: store.count, capacity: store.capacity, sparseCapacity: store.sparseCapacity,
    totalAlignedBytes, all16ByteAligned, viewTypes: [...viewTypeSet], sparsePairs, sparseSummary,
    columns: activeCols.map(({ name, viewType, components, byteLength }) => ({ name, viewType, components, byteLength })),
    rows,
  };
}

export function injectSoaInspectorStyles(doc) {
  if (!doc?.head || doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-soa-win{position:fixed;left:300px;top:404px;width:790px;height:394px;display:flex;flex-direction:column;background:rgba(8,14,26,.97);color:#e2e8f0;border:1px solid rgba(56,189,248,.52);border-radius:9px;box-shadow:0 16px 42px rgba(0,0,0,.62);font:11.5px/1.38 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;z-index:9985;}
.ft-soa-docked{position:relative;left:auto;top:auto;width:100%;height:100%;border-radius:0;box-shadow:none;}
.ft-soa-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:linear-gradient(90deg,rgba(15,23,42,.98),rgba(12,30,54,.96));border-bottom:1px solid rgba(56,189,248,.32);cursor:move;user-select:none;}
.ft-soa-title{font-weight:700;font-size:12px;color:#38bdf8;display:flex;align-items:center;gap:6px;}
.ft-soa-acts{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}
.ft-soa-btn{padding:2px 8px;border-radius:5px;border:1px solid rgba(56,189,248,.48);background:rgba(14,165,233,.18);color:#e0f2fe;font-size:10.5px;font-weight:600;cursor:pointer;}
.ft-soa-btn:hover{background:rgba(14,165,233,.34);}
.ft-soa-btn.warn{border-color:rgba(251,191,36,.58);background:rgba(245,158,11,.22);color:#fef08a;}
.ft-soa-btn.active{border-color:#34d399;background:rgba(16,185,129,.24);color:#d1fae5;}
.ft-soa-body{flex:1;display:grid;grid-template-columns:278px minmax(0,1fr);min-height:0;overflow:hidden;}
.ft-soa-left{display:flex;flex-direction:column;border-right:1px solid rgba(56,189,248,.24);min-height:0;background:rgba(11,18,32,.9);}
.ft-soa-subhdr{padding:5px 8px;font-size:10.5px;font-weight:700;color:#93c5fd;background:rgba(15,23,42,.92);border-bottom:1px solid rgba(148,163,184,.16);display:flex;justify-content:space-between;align-items:center;}
.ft-soa-golist{flex:1;overflow-y:auto;padding:5px;display:flex;flex-direction:column;gap:4px;}
.ft-soa-gocard{padding:5px 7px;border-radius:6px;border:1px solid rgba(148,163,184,.2);background:rgba(15,23,42,.78);cursor:pointer;}
.ft-soa-gocard:hover{border-color:rgba(56,189,248,.55);}
.ft-soa-gocard.sel{border-color:#38bdf8;background:rgba(14,165,233,.22);box-shadow:inset 0 0 0 1px rgba(56,189,248,.45);}
.ft-soa-gorow1{display:flex;justify-content:space-between;align-items:center;gap:4px;font-weight:700;color:#f8fafc;}
.ft-soa-gometa{font:10px/1.35 ui-monospace,Consolas,monospace;color:#94a3b8;margin-top:2px;word-break:break-all;}
.ft-soa-badges{display:flex;flex-wrap:wrap;gap:3px;margin-top:3px;}
.ft-soa-chip{padding:0 5px;border-radius:4px;font:9.5px/1.4 ui-monospace,Consolas,monospace;background:rgba(56,189,248,.14);border:1px solid rgba(56,189,248,.34);color:#7dd3fc;}
.ft-soa-chip.eid{background:rgba(16,185,129,.18);border-color:rgba(52,211,153,.45);color:#6ee7b7;}
.ft-soa-chip.dense{background:rgba(245,158,11,.2);border-color:rgba(251,191,36,.48);color:#fde68a;}
.ft-soa-right{display:flex;flex-direction:column;min-width:0;min-height:0;}
.ft-soa-tabs{display:flex;gap:3px;flex-wrap:wrap;padding:5px 7px;background:rgba(15,23,42,.92);border-bottom:1px solid rgba(148,163,184,.16);}
.ft-soa-tab{padding:2px 6px;border-radius:4px;border:1px solid rgba(148,163,184,.26);background:#0f172a;color:#cbd5e1;font-size:10px;cursor:pointer;}
.ft-soa-tab.active{background:rgba(14,165,233,.32);border-color:#38bdf8;color:#fff;font-weight:700;}
.ft-soa-membar{padding:5px 8px;background:rgba(7,12,22,.94);border-bottom:1px solid rgba(56,189,248,.2);font:10.5px/1.4 ui-monospace,Consolas,monospace;color:#a5f3fc;display:flex;flex-direction:column;gap:2px;}
.ft-soa-banner{padding:4px 8px;background:rgba(245,158,11,.16);border-bottom:1px solid rgba(251,191,36,.38);color:#fde68a;font:10.5px/1.35 ui-monospace,Consolas,monospace;}
.ft-soa-tblwrap{flex:1;overflow:auto;padding:0;}
.ft-soa-tbl{width:100%;border-collapse:collapse;font:10.5px/1.35 ui-monospace,Consolas,monospace;}
.ft-soa-tbl th{position:sticky;top:0;background:#0f172a;color:#7dd3fc;text-align:left;padding:4px 6px;border-bottom:1px solid rgba(56,189,248,.3);white-space:nowrap;}
.ft-soa-tbl td{padding:3px 6px;border-bottom:1px solid rgba(148,163,184,.12);color:#e2e8f0;white-space:nowrap;}
.ft-soa-tbl tr{cursor:pointer;}
.ft-soa-tbl tr:hover td{background:rgba(56,189,248,.09);}
.ft-soa-tbl tr.sel td{background:rgba(14,165,233,.24);color:#fff;box-shadow:inset 0 1px 0 #38bdf8,inset 0 -1px 0 #38bdf8;}`;
  doc.head.appendChild(st);
}
