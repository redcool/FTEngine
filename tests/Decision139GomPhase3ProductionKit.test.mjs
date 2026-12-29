// Decision139GomPhase3ProductionKit.test.mjs — 决策 #139 Wave 1 (T-20261229-017) FtGameObject Phase 3 生产级齐套专项单测（<=420L）。
// 覆盖：1) 8 大内置 SoA+UProperty Schema 组件（新增 FtCollider/FtAnimator/FtParticleEmitter）序列化/Prefab CDO/事务总线/MCP 闭环；
//       2) 10,000 实体 8 组件 SoA 16B 对齐线性扫描压测 + 4 轮 +0/+0 归零；
//       3) FtAssetPalettePanel 点击/拖拽装配 + AssetVault 零拷贝挂载 & --no-commercial 零 404 + Edit/Play/Stop 无损还原 + JSON 存读；
//       4) WebBundlePackager --release 0 B 物理剥离 + DESIGN-ENG-GOM-001 v1.2 + 代码卫生红线审计。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BUILTIN_COMPONENT_SCHEMAS,
  FT_COLLIDER_SHAPES,
  FT_FIELD_TYPES,
  FT_TRANSACTION_OPS,
  FtScriptBehavior,
  createFtSceneGraphWorld,
  defineComponentSchema,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
  serializeWorld,
  deserializeWorld,
  stepFtAnimatorsSoa,
  raycastFtCollidersSoa,
} from '../foundation/scene-graph/index.js';
import { createFtSchemaInspectorPanel } from '../editor/FtSchemaInspectorPanel.js';
import {
  FT_ASSET_PALETTE_MIME,
  createFtAssetPalettePanel,
  parseAssetVaultManifestToPaletteItems,
} from '../editor/FtAssetPalettePanel.js';
import { FT_GOM_MCP_TOOL_NAMES, createFtSceneAgentToolExecutor } from '../mcp/FtSceneAgentTools.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockDomEnv() {
  const mkNode = (tag) => ({
    tagName: String(tag || 'DIV').toUpperCase(), className: '', id: '', value: '', title: '', type: '',
    draggable: false, disabled: false, checked: false, selected: false, dataset: {}, style: { cssText: '' },
    children: [], listeners: new Map(), _text: '',
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v ?? ''); },
    appendChild(c) { this.children.push(c); return c; },
    append(...ns) { for (const n of ns) this.children.push(n); },
    replaceChildren(...ns) { this.children = [...ns]; },
    remove() {},
    addEventListener(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, new Set()); this.listeners.get(ev).add(fn); },
    removeEventListener(ev, fn) { this.listeners.get(ev)?.delete(fn); },
    listenerCount() { let n = 0; for (const s of this.listeners.values()) n += s.size; return n; },
    trigger(ev, payload = {}) { for (const fn of (this.listeners.get(ev) || [])) fn(payload); },
  });
  return {
    mkNode,
    doc: { head: mkNode('head'), body: mkNode('body'), getElementById: () => null, createElement: (t) => mkNode(t) },
  };
}

function walkDom(node, out = []) {
  if (!node) return out;
  out.push(node);
  for (const c of (node.children || [])) walkDom(c, out);
  return out;
}

test('TC-D139-01: 8 大内置 SoA+Schema 组件齐套（FtCollider/FtAnimator/FtParticleEmitter）+ 序列化/CDO/事务/MCP 全链零幻觉', () => {
  assert.ok(BUILTIN_COMPONENT_SCHEMAS.length >= 8, '内置标准组件总数须不少于 8 个');
  const registry = createFtComponentRegistry();
  const expected8 = [
    'FtMeshRenderer', 'FtRenderTrackBridgeComponent', 'FtLightComponent', 'FtCameraComponent',
    'FtAudioSource', 'FtCollider', 'FtAnimator', 'FtParticleEmitter',
  ];
  for (const type of expected8) {
    const sc = registry.getSchema(type);
    assert.ok(sc, `缺少内置组件 Schema: ${type}`);
    assert.equal(sc.storage, 'soa', `${type} 必须默认启用 storage: 'soa'`);
  }

  assert.deepEqual(FT_COLLIDER_SHAPES, ['box', 'sphere', 'capsule', 'mesh']);
  assert.equal(registry.getSchema('FtAnimator').fields.useGpuVat.default, true, 'FtAnimator.useGpuVat 默认必须为 true');

  const world = createFtSceneGraphWorld({ worldName: 'Phase3GomWorld' });
  const prefabLib = createFtPrefabLibrary({ registry });
  prefabLib.registerPrefab({
    prefabId: 'pf_animated_guard',
    label: 'Animated Guard',
    root: {
      localId: 'guard',
      name: 'Guard_Root',
      components: [
        { type: 'FtMeshRenderer', props: { color: '#eab308', roughness: 0.38 } },
        { type: 'FtCollider', props: { shape: 'capsule', center: [0, 0.9, 0], radius: 0.45, height: 1.8, layerMask: 4294967295, enabled: true } },
        { type: 'FtAnimator', props: { clipName: 'PatrolWalk', speed: 1.5, normalizedTime: 0.25, loop: true, useGpuVat: true, playing: true } },
        { type: 'FtParticleEmitter', props: { presetId: 'vfx_torch_sparks', emitRate: 30, maxParticles: 200, lifetime: 1.4, startSize: 0.2, startColor: '#ff922b', worldSpace: true, autoPlay: true } },
      ],
    },
  });

  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
  const mcp = createFtSceneAgentToolExecutor({ world, registry, prefabLibrary: prefabLib, bus });

  // 1) MCP schema_list 零幻觉暴露全部 8 大内置组件
  const schemaRes = mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST, {});
  assert.equal(schemaRes.ok, true);
  for (const t of expected8) assert.ok(schemaRes.schemas.some((s) => s.type === t), `MCP schema_list 漏暴露 ${t}`);

  // 2) MCP prefab_instantiate + CDO overrides + SoA 物理射线查询 & Animator 推进
  const inst = mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE, {
    prefabId: 'pf_animated_guard',
    name: 'Guard_Alpha',
    transform: { position: [0, 0, -5] },
    overrides: { 'FtParticleEmitter.emitRate': 64, 'FtAnimator.clipName': 'BossCharge' },
  });
  assert.equal(inst.ok, true);
  const guardId = inst.result.rootId;
  const guardGo = world.findById(guardId);
  assert.equal(guardGo.getComponent('FtCollider').props.layerMask, 4294967295, 'u32 layerMask 须无损保持 32 位满掩码');

  // 射线命中胶囊碰撞体；通过事务总线将 FtCollider.enabled 设为 false 后射线自动穿透（双向同步 Component.enabled）
  const hit1 = raycastFtCollidersSoa(world, [0, 0.9, 2], [0, 0, -1]);
  assert.ok(hit1 && hit1.entityId === guardGo.entityId, 'SoA 射线应精确命中启用的 FtCollider');
  assert.equal(mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, {
    command: { op: FT_TRANSACTION_OPS.SET_PROPERTY, id: guardId, componentType: 'FtCollider', field: 'enabled', value: false },
  }).ok, true);
  assert.equal(guardGo.getComponent('FtCollider').enabled, false, 'FtCollider.props.enabled 须同步更新 Component.enabled');
  assert.equal(raycastFtCollidersSoa(world, [0, 0.9, 2], [0, 0, -1]), null, '禁用 FtCollider 后 SoA 射线须立即跳过');
  bus.undo();
  assert.equal(guardGo.getComponent('FtCollider').enabled, true);
  assert.ok(raycastFtCollidersSoa(world, [0, 0.9, 2], [0, 0, -1]));

  // FtAnimator SoA 批量步进（循环回绕 + 非循环到尾停播）
  stepFtAnimatorsSoa(world, 0.6); // 0.25 + 1.5 * 0.6 = 1.15 -> wrap 0.15
  assert.ok(Math.abs(guardGo.getComponent('FtAnimator').props.normalizedTime - 0.15) < 1e-4);

  // 3) 双向无损 JSON 序列化往返 + CDO 覆写保留
  const doc = serializeWorld(world, { registry, prefabLibrary: prefabLib });
  const world2 = createFtSceneGraphWorld({ worldName: 'RestoredPhase3' });
  deserializeWorld(doc, { world: world2, registry, prefabLibrary: prefabLib });
  const restored = world2.findById(guardId);
  assert.equal(restored.getComponent('FtAnimator').props.clipName, 'BossCharge');
  assert.equal(restored.getComponent('FtParticleEmitter').props.emitRate, 64);
  assert.equal(restored.getComponent('FtParticleEmitter').props.startColor, '#ff922b');
  assert.equal(restored.getComponent('FtCollider').props.shape, 'capsule');
  assert.equal(restored.prefabLink.overrides['FtParticleEmitter.emitRate'], 64);

  // CDO Revert 回退至原型默认 emitRate=30
  const bus2 = createFtSceneTransactionBus({ world: world2, registry, prefabLibrary: prefabLib });
  assert.equal(bus2.execute({ op: FT_TRANSACTION_OPS.REVERT_OVERRIDE, id: guardId, componentType: 'FtParticleEmitter', field: 'emitRate' }).ok, true);
  assert.equal(restored.getComponent('FtParticleEmitter').props.emitRate, 30);

  world.dispose();
  world2.dispose();
});

test('TC-D139-02: 10,000 实体 × 8 大标准组件扁平 SoA 16B 对齐线性压测 + 4 轮重建/销毁严格 +0/+0', () => {
  const registry = createFtComponentRegistry();
  const all8Schemas = BUILTIN_COMPONENT_SCHEMAS;

  for (let round = 0; round < 4; round += 1) {
    const world = createFtSceneGraphWorld({ initialTransformCapacity: round === 0 ? 2048 : 128 });
    const N = round === 0 ? 10000 : 256;
    const eids = new Uint32Array(N);

    for (const sc of all8Schemas) {
      world.ecs.getOrCreatePool(sc, { initialCapacity: round === 0 ? 2048 : 128 });
    }
    for (let i = 0; i < N; i += 1) {
      const eid = world.transformStore.allocateEntity();
      world.transformStore.setLocalPosition(eid, (i % 100) * 1.5, 0, Math.floor(i / 100) * 1.5);
      world.ecs.markTransform(eid, true);
      for (let s = 0; s < all8Schemas.length; s += 1) {
        world.ecs.allocate(all8Schemas[s].type, eid, null, all8Schemas[s]);
      }
      eids[i] = eid;
    }
    world.flushTransforms();

    if (round === 0) {
      // 验证新增 3 大组件全部数值列 16B 对齐
      for (const [comp, fields] of [
        ['FtCollider', ['shape', 'center', 'size', 'radius', 'height', 'isTrigger', 'layerMask', 'enabled']],
        ['FtAnimator', ['speed', 'normalizedTime', 'loop', 'useGpuVat', 'blendDuration', 'rootMotionEnabled', 'playing']],
        ['FtParticleEmitter', ['emitRate', 'maxParticles', 'lifetime', 'startSize', 'startColor', 'worldSpace', 'autoPlay']],
      ]) {
        for (const f of fields) {
          assert.equal(world.ecs.getBackingBuffer(comp, f).byteLength % 16, 0, `${comp}.${f} 底层缓冲必须 16B 对齐`);
        }
      }

      const colRad = world.ecs.getFieldArray('FtCollider', 'radius');
      const ptcRate = world.ecs.getFieldArray('FtParticleEmitter', 'emitRate');
      let sum = 0, firstIdxRef = null;
      const t0 = performance.now();
      const hits = world.ecs.query(
        ['Transform', 'FtMeshRenderer', 'FtCollider', 'FtAnimator', 'FtParticleEmitter', 'FtLightComponent', 'FtCameraComponent', 'FtAudioSource'],
        (_eid, dIdx) => {
          if (!firstIdxRef) firstIdxRef = dIdx;
          else assert.equal(dIdx, firstIdxRef, '联合查询必须零分配复用同一 Int32Array 帧槽');
          sum += colRad[dIdx[2]] + ptcRate[dIdx[4]];
        }
      );
      const scanMs = performance.now() - t0;
      assert.equal(hits, 10000, '10,000 实体 9 路（Transform + 8 组件）联合查询必须 100% 命中');
      assert.ok(sum > 200000);
      assert.ok(scanMs < 350, `10,000 实体 8 组件 SoA 线性扫描耗时过高: ${scanMs.toFixed(2)}ms`);

      assert.equal(stepFtAnimatorsSoa(world, 0.016), 10000);
    }

    for (let i = 0; i < N; i += 1) {
      world.ecs.freeEntity(eids[i]);
      world.transformStore.free(eids[i]);
    }
    for (const sc of all8Schemas) {
      assert.equal(world.ecs.getPool(sc.type).count, 0, `第 ${round + 1} 轮释放后 ${sc.type} 池计数须归零`);
    }
    assert.equal(world.transformStore.count, 0);
    world.dispose();
  }
});

test('TC-D139-03: FtAssetPalettePanel 拖拽/点击装配 + --no-commercial 零404 + Edit/Play/Stop 无损还原 + JSON 存读', async () => {
  const prevDoc = globalThis.document;
  const dom = createMockDomEnv();
  globalThis.document = dom.doc;
  try {
    const world = createFtSceneGraphWorld({ worldName: 'WorkbenchLevel', isEditMode: true });
    const registry = createFtComponentRegistry();
    class PlayMover extends FtScriptBehavior {
      static componentType = 'PlayMover';
      static runInEditMode = false;
      static schema = defineComponentSchema({ type: 'PlayMover', fields: { vx: { type: FT_FIELD_TYPES.NUMBER, default: 5 } } });
      update(dt) { const p = this.transform.localPosition; this.transform.setLocalPosition(p[0] + this.props.vx * dt, p[1], p[2]); }
    }
    registry.register(PlayMover);
    const prefabLib = createFtPrefabLibrary({ registry });
    prefabLib.registerPrefab({
      prefabId: 'pf_crate', label: 'Crate',
      root: { localId: 'c', name: 'Crate', components: [{ type: 'FtMeshRenderer', props: { color: '#b45309' } }, { type: 'FtCollider', props: { shape: 'box' } }] },
    });
    const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
    const dropCanvas = dom.mkNode('canvas');

    // 4 轮创建/销毁 FtAssetPalettePanel 验证 dropTarget 监听严格 +0/+0
    for (let r = 0; r < 3; r += 1) {
      const tmpPal = createFtAssetPalettePanel({ container: dom.mkNode('div'), world, bus, prefabLibrary: prefabLib, dropTarget: dropCanvas });
      tmpPal.dispose();
    }
    assert.equal(dropCanvas.listenerCount(), 0, 'dispose 后 dropTarget 监听器必须严格归零');

    let savedJson = '';
    const inspector = createFtSchemaInspectorPanel({
      container: dom.mkNode('div'), world, registry, prefabLibrary: prefabLib, bus,
      onExportJson: (json) => { savedJson = json; },
    });
    const paletteHost = dom.mkNode('div');
    const palette = createFtAssetPalettePanel({
      container: paletteHost, world, bus, prefabLibrary: prefabLib, dropTarget: dropCanvas,
      resolveDropPosition: (cx, cy, item) => [cx * 0.1, item?.baseY ?? 0.5, cy * 0.1],
      onSpawned: (go) => inspector.setSelection(go),
    });

    // 1) --no-commercial 模式：0 次 fetch、0 次 /shared-assets/ 请求
    let fetchCount = 0;
    const resNc = await palette.loadAssetVaultManifest({ noCommercial: true, fetchImpl: async () => { fetchCount += 1; return { ok: true }; } });
    assert.equal(fetchCount, 0, 'noCommercial=true 严禁发起任何网络请求');
    assert.equal(resNc.source, 'no_commercial_fallback');

    let sharedCount = 0;
    await palette.loadAssetVaultManifest({
      noCommercial: false,
      fetchImpl: async (u) => {
        if (String(u).includes('/shared-assets/')) sharedCount += 1;
        return { ok: true, async json() { return { noCommercialMode: true, soulsDarkSliceAvailable: false }; } };
      },
    });
    assert.equal(sharedCount, 0, '服务端无商业资产时严禁请求 /shared-assets/*（零 404）');

    // 2) 零拷贝挂载 AssetVault manifest JSON（自动推导角色 CapsuleCollider + Animator 与建筑 BoxCollider）
    const sampleManifest = {
      items: [
        { name: 'souls_overlook_terrain', category: 'terrain', lod0: { url: '/shared-assets/terrain.glb', dimensionsMeters: [160, 20, 160] } },
        { name: 'souls_hero_knight', title: '灰烬重甲骑士', category: 'character', lod0: { url: '/shared-assets/knight.glb', triangles: 4820, dimensionsMeters: [1.1, 1.9, 0.9] } },
        { name: 'gothic_ruin_arch', title: '哥特残拱', category: 'architecture', lod0: { url: '/shared-assets/arch.glb', triangles: 2400, dimensionsMeters: [4.2, 6.0, 1.8] } },
      ],
    };
    assert.equal(parseAssetVaultManifestToPaletteItems(sampleManifest).length, 2, '自动过滤超大底板 terrain 并挂载角色+建筑');
    const vaultRes = await palette.loadAssetVaultManifest({
      manifestUrl: '/mock-vault/manifest.json',
      fetchImpl: async () => ({ ok: true, async json() { return sampleManifest; } }),
    });
    assert.equal(vaultRes.addedCount, 2);

    // 3) 点击装配重甲哨卫 + HTML5 拖拽放置哥特残拱至 3D 视口落点 (4.0, baseY, -2.0)
    const clickSpawn = palette.spawnItem('builtin_hero_sentinel');
    assert.equal(clickSpawn.ok, true);
    const heroGo = world.findById(clickSpawn.result.id);
    heroGo.addComponent(registry.instantiate('PlayMover', { vx: 10 }).component);

    const archCard = walkDom(paletteHost).find((n) => n.dataset?.paletteId === 'vault_gothic_ruin_arch');
    assert.ok(archCard, '调色板 DOM 必须渲染 AssetVault 卡片');
    const dtStore = new Map();
    const fakeDataTransfer = { setData: (k, v) => dtStore.set(k, v), getData: (k) => dtStore.get(k) || '' };
    archCard.trigger('dragstart', { dataTransfer: fakeDataTransfer });
    assert.equal(dtStore.get(FT_ASSET_PALETTE_MIME), 'vault_gothic_ruin_arch');
    dropCanvas.trigger('drop', { clientX: 40, clientY: -20, dataTransfer: fakeDataTransfer, preventDefault() {} });
    assert.equal(world.objectCount, 2, '点击 + 拖拽入景后世界须含 2 个组装实体');
    const editUndoBeforePlay = bus.getHistoryStats().undoDepth;
    const editHeroX = heroGo.transform.localPosition[0];

    // 4) Edit → Play（运行脚本位移/Animator推进/动态生成临时弹体）→ Stop 无损还原 Edit 快照！
    inspector.setPlayMode(true);
    world.stepUpdate(0.5);
    stepFtAnimatorsSoa(world, 0.5);
    bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, name: 'TempProjectile_PlayOnly', components: [{ type: 'FtParticleEmitter' }] });
    assert.equal(world.objectCount, 3);
    assert.ok(world.findById(heroGo.id).transform.localPosition[0] > editHeroX + 2.0, 'Play 态脚本须真实驱动位移');
    assert.ok(world.findById(heroGo.id).getComponent('FtAnimator').props.normalizedTime > 0.1, 'Play 态 Animator 须推进时间');

    inspector.setPlayMode(false);
    assert.equal(world.objectCount, 2, 'Stop 后 Play 态临时生成物必须 100% 清除');
    assert.equal(bus.getHistoryStats().undoDepth, editUndoBeforePlay, 'Stop 后必须无损保留原 Edit 撤销栈深度并清退 Play 临时事务');
    const restoredHero = world.findById(heroGo.id);
    assert.ok(Math.abs(restoredHero.transform.localPosition[0] - editHeroX) < 1e-5, 'Stop 后实体坐标须精确回滚');
    assert.equal(restoredHero.getComponent('FtAnimator').props.normalizedTime, 0, 'Stop 后 Animator 时间须精确回滚');

    // 5) JSON 保存与重载无损闭环
    const jsonText = await inspector.exportSceneJson();
    assert.equal(jsonText, savedJson);
    for (const rootGo of [...world.rootObjects]) rootGo.destroy();
    assert.equal(world.objectCount, 0);
    assert.equal(inspector.importSceneJson(savedJson).ok, true);
    assert.equal(world.objectCount, 2);
    assert.ok(world.findById(heroGo.id).getComponent('FtCollider'));

    palette.dispose();
    inspector.dispose();
    world.dispose();
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }
});

test('TC-D139-04: FtAssetPalettePanel --release 0 B 物理剥离 + DESIGN-ENG-GOM-001 v1.2 + 代码卫生审计', async () => {
  const budgets = [
    ['foundation/scene-graph/FtBuiltinComponentSchemas.js', 275],
    ['foundation/scene-graph/FtComponentRegistry.js', 240],
    ['foundation/scene-graph/FtScriptBehavior.js', 350],
    ['foundation/scene-graph/FtSceneTransactionBus.js', 160],
    ['foundation/scene-graph/FtSceneTransactionOps.js', 350],
    ['editor/FtAssetPalettePanel.js', 280],
    ['editor/FtSchemaInspectorPanel.js', 420],
    ['examples/gom-workbench/V1100WorkbenchRuntime.js', 380],
    ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:file:\/\/\/[A-Za-z]:|(?:^|[\s"'`(,=])[A-Za-z]:[/\\])/;

  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出预算 ${cap}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    assert.doesNotMatch(src, /\.innerHTML\b/, `${rel} 严禁使用 .innerHTML`);
    if (rel.startsWith('foundation/')) {
      assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|from\s+['"]three['"]/, `${rel} L0 严禁依赖 DOM 或 Three.js`);
    }
  }

  const docSrc = fs.readFileSync(
    path.join(ENGINE_ROOT, 'docs', 'architecture', 'FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md'),
    'utf8'
  );
  assert.match(docSrc, /DESIGN-ENG-GOM-001 v1\.2/, '架构设计文档须升级至 DESIGN-ENG-GOM-001 v1.2');
  assert.match(docSrc, /FtCollider[\s\S]*FtAnimator[\s\S]*FtParticleEmitter[\s\S]*FtAssetPalettePanel/);
  assert.equal(driveRe.test(docSrc), false, 'DESIGN-ENG-GOM-001 v1.2 严禁包含任何硬编码盘符');

  // 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 editor/FtAssetPalettePanel.js --release 0 B 剥离
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d139-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d139-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtAssetPalettePanel.js'), path.join(src, 'FTEngine', 'editor', 'FtAssetPalettePanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd139-palette-strip-check',
        productName: 'FTEngine D139 Audit',
        appIdentifier: 'com.feitu.d139audit',
        version: '0.11.0.0',
        semverVersion: '0.11.0',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/FtAssetPalettePanel.js');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
