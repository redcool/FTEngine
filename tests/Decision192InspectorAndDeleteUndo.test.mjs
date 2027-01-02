// Decision192InspectorAndDeleteUndo.test.mjs — 决策 #192 Wave 1C 单测（<=200L · 0 空 catch · 0 盘符）。
// 覆盖：1) Inspector 去 focus/delete + 全光源 Shadow Color (#000000+↺) + 材质双模阴影；
//       2) UnifiedLightsStore shadowColor + SceneEditorController + DeleteUndoBridge 全 7 类撤销闭环；
//       3) v0920 渲染联动 + AUDIT_2027_UNDO_REDO_SYSTEM.md 登记与 v0.41.0.0 同步；4) 行预算/红线/--release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtInspectorPanel } from '../editor/FtInspectorPanel.js';
import { createFtSceneEditorController } from '../editor/FtSceneEditorController.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';
import { FT_LIGHT_TYPES, createV0920UnifiedLightsStore } from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import { V0920_UNDO_SUPPORTED_KINDS, createV0920DeleteUndoBridge } from '../examples/v0920-helper/V0920DeleteUndoBridge.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const SELF_PATH = fileURLToPath(import.meta.url);

function makeMiniDom() {
  const winMap = new Map();
  let docRef = null;
  const mkEl = (tag) => {
    const cls = new Set(), attrs = {}, ls = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false, title: '', textContent: '',
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef, style: { cssText: '', display: '' },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...a) => a.forEach((c) => c && cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)), toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(fn); },
      removeEventListener(t, fn) { ls.get(t)?.delete(fn); },
      trigger(type) { for (const fn of (ls.get(type) || [])) fn({ target: this, stopPropagation() {}, preventDefault() {} }); },
      findAll(pred, out = []) { for (const ch of this.children) { if (pred(ch)) out.push(ch); ch.findAll?.(pred, out); } return out; },
    };
  };
  const head = mkEl('head'), body = mkEl('body'), html = mkEl('html');
  docRef = {
    documentElement: html, head, body,
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t), remove() {} }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  html.ownerDocument = head.ownerDocument = body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1440, innerHeight: 810,
    addEventListener: (t, f) => { if (!winMap.has(t)) winMap.set(t, new Set()); winMap.get(t).add(f); },
    removeEventListener: (t, f) => winMap.get(t)?.delete(f),
    listenerCount: () => [...winMap.values()].reduce((s, set) => s + set.size, 0),
  };
  return { doc: docRef, win, body };
}

test('TC-D192-TA-01: Inspector 无冗余 focus/delete 钮 + 全 3 类光源 Shadow Color (#000000+↺) + 材质双模阴影控件', () => {
  const env = makeMiniDom(), dirPatches = [], lightPatches = [];
  const mat0 = { id: 0, name: 'Foliage', roughness: 0.6, metallic: 0, ao: 0.9, dust: 0, emissiveStr: 0, albedo: [0.5, 0.7, 0.4] };
  const insp = createFtInspectorPanel({
    container: env.body, doc: env.doc, windowObj: env.win, initiallyOpen: true, getMaterial: () => mat0,
    onMaterialChange: (_id, p) => Object.assign(mat0, p),
    onDirectionalLightChange: (_id, p) => dirPatches.push(p), onLightChange: (_id, p) => lightPatches.push(p),
    onFocusEntity: () => {}, onDeleteEntity: () => {},
  });
  const entities = [
    { kind: 'directional_light', id: 'dir_1', label: 'Directional Light', enabled: true, shadowColor: [0, 0, 0] },
    { kind: 'light', id: 0, lightType: 'point', label: 'PointLight_01', enabled: true, shadowColor: [0, 0, 0] },
    { kind: 'light', id: 1, lightType: 'spot', label: 'SpotLight_01', enabled: true, shadowColor: [0, 0, 0] },
    { kind: 'camera', id: 'main_cam', label: 'MainCamera', fovDeg: 54 },
    { kind: 'audio', id: 'aud_1', label: 'Audio_01' },
    { kind: 'gi_volume', id: 'gi_1', label: 'Gi_01' },
    { kind: 'mesh', id: 5, label: 'Fence_01', materialId: 0 },
  ];
  for (const ent of entities) {
    insp.setSelection(ent);
    const all = insp.rootElement.findAll(() => true);
    assert.equal(all.find((n) => n.dataset?.ftInspAction === 'focus'), undefined, `${ent.kind} 禁渲染 focus`);
    assert.equal(all.find((n) => n.dataset?.ftInspAction === 'delete'), undefined, `${ent.kind} 禁渲染 delete`);
  }
  for (const [ent, fk, list] of [[entities[0], 'dirLight.shadowColor', dirPatches], [entities[1], 'light.shadowColor', lightPatches], [entities[2], 'light.shadowColor', lightPatches]]) {
    insp.setSelection(ent);
    const inp = insp.rootElement.findAll((n) => n.dataset?.ftInspField === fk)[0];
    const rst = insp.rootElement.findAll((n) => n.dataset?.ftInspReset === fk)[0];
    assert.equal(inp?.value, '#000000');
    inp.value = '#336699'; inp.trigger('input');
    assert.ok(list.at(-1).shadowColor[2] > 0.5);
    rst.trigger('click');
    assert.equal(inp.value, '#000000'); assert.deepEqual(list.at(-1).shadowColor, [0, 0, 0]);
  }
  insp.setSelection(entities[6]);
  const r8Chk = insp.rootElement.findAll((n) => n.dataset?.ftInspField === 'mesh.shadowTransmittanceEnabled')[0];
  const cutChk = insp.rootElement.findAll((n) => n.dataset?.ftInspField === 'mesh.shadowCasterCutoffEnabled')[0];
  assert.equal(r8Chk?.checked, true); assert.equal(cutChk?.checked, false);
  cutChk.checked = true; cutChk.trigger('change');
  assert.equal(mat0.shadowCasterCutoff, 0.5);
  insp.dispose(); assert.equal(env.body.children.length, 0);
});

test('TC-D192-TA-02: V0920UnifiedLightsStore shadowColor + V0920DeleteUndoBridge 全 7 类删除撤销重做闭环', () => {
  const store = createV0920UnifiedLightsStore(); store.resetForScene('ue5_canyon_original');
  const sun = store.resolveActiveSunLight();
  assert.deepEqual(sun.shadowColor, [0, 0, 0]);
  store.updateLight(sun.id, { shadowColor: [0.15, 0.25, 0.45] });
  assert.deepEqual(store.resolveActiveSunLight().shadowColor, [0.15, 0.25, 0.45]);
  const pt = store.addLight({ type: FT_LIGHT_TYPES.POINT, label: 'Point_A', shadowColor: [0.2, 0.2, 0.2] });
  const sp = store.addLight({ type: FT_LIGHT_TYPES.SPOT, label: 'Spot_A', shadowStrength: 0.6 });
  assert.deepEqual(store.getById(pt.id).shadowColor, [0.2, 0.2, 0.2]);
  assert.ok(Math.abs(store.getById(sp.id).shadowColor[0] - 0.4) < 1e-6);

  const stack = createEditorCommandStack(), visibleMeshes = new Map([[7, true]]), txCalls = [];
  let emptyNodes = [{ id: 'empty_01', label: 'Empty_01', position: [1, 2, 3], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }];
  const audioSources = [{ id: 'aud_1', label: 'Audio_01', position: [2, 3, 4], volume: 0.8 }];
  const giVolumes = [{ id: 'gi_1', label: 'Gi_01', position: [0, 4, 0], boundsSize: [20, 10, 20] }];
  const ctrl = createFtSceneEditorController({
    commandStack: stack, windowObject: null, container: null,
    sceneAdapter: { getLights: () => store.getLocalLights(), applyLights: (arr) => store.replaceLocalLights(arr), setInstanceVisible: (slot, vis) => visibleMeshes.set(slot, vis) },
  });
  const bridge = createV0920DeleteUndoBridge({
    commandStack: stack, sceneEditorController: ctrl, lightStore: store, getAudioSources: () => audioSources, getGiVolumes: () => giVolumes,
    getPrimitiveSpawner: () => ({ deleteEmptyNode(id) { const s = emptyNodes.find((n) => n.id === id); if (!s) return false; stack.execute({ label: `删除 ${s.label}`, do() { emptyNodes = emptyNodes.filter((n) => n.id !== id); }, undo() { emptyNodes.push(s); } }); return true; } }),
  });
  bridge.attachTransactionService({ runTransaction(lbl, fn) { txCalls.push(lbl); return fn(); } });
  assert.deepEqual(bridge.getSupportedEntityTypes(), [...V0920_UNDO_SUPPORTED_KINDS]);
  for (const [ent, isGone, isBack] of [
    [{ kind: 'mesh', id: 7, label: 'Cube_01' }, () => visibleMeshes.get(7) === false, () => visibleMeshes.get(7) === true],
    [{ kind: 'empty', id: 'empty_01', label: 'Empty_01' }, () => emptyNodes.length === 0, () => emptyNodes.length === 1],
    [{ kind: 'directional_light', id: sun.id }, () => !store.getById(sun.id), () => store.getById(sun.id)?.shadowColor?.[2] === 0.45],
    [{ kind: 'point_light', id: 0, lightId: pt.id }, () => !store.getById(pt.id), () => Boolean(store.getById(pt.id))],
    [{ kind: 'spot_light', id: 0, lightId: sp.id }, () => !store.getById(sp.id), () => Boolean(store.getById(sp.id))],
    [{ kind: 'audio', id: 'aud_1' }, () => audioSources.length === 0, () => audioSources.length === 1 && audioSources[0].id === 'aud_1'],
    [{ kind: 'gi_volume', id: 'gi_1' }, () => giVolumes.length === 0, () => giVolumes.length === 1 && giVolumes[0].id === 'gi_1'],
  ]) {
    assert.equal(bridge.deleteSceneEntityWithUndo(ent), true); assert.equal(isGone(), true);
    assert.ok(stack.undo()); assert.equal(isBack(), true);
    assert.ok(stack.redo()); assert.equal(isGone(), true);
  }
  assert.ok(txCalls.length >= 3); ctrl.dispose();
});

test('TC-D192-TA-03: v0920 渲染联动 + AUDIT_2027_UNDO_REDO_SYSTEM.md 登记与 docs 同步至 v0.41.0.0', () => {
  const v0920 = fs.readFileSync(V0920_PATH, 'utf8');
  for (const tok of ['createV0920DeleteUndoBridge', 'setSunShadowColor', 'setShadowTransmittanceEnabled', 'setInstanceShadowCasterCutoff', 'deleteSceneEntityWithUndo']) assert.ok(v0920.includes(tok));
  const readme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:4[1-9]|[5-9]\d)\.\d+\.\d+$/);
  assert.ok(readme.includes('AUDIT_2027_UNDO_REDO_SYSTEM.md'));
  assert.ok(manifest.documents.some((d) => d.path === 'plan/AUDIT_2027_UNDO_REDO_SYSTEM.md'));
  for (const rel of ['docs/plan/README.md', 'docs/plan/ROADMAP.md', 'docs/plan/NEXT_PLANS.md', 'docs/plan/COMPLETED_MILESTONES.md', 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md']) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').includes('v0.41.0.0'), `${rel} 须含 v0.41.0.0`);
  }
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));
});

test('TC-D192-TA-04: 行预算 + 全 editor/ 红线双零 + --release 0 B 物理剥离', async () => {
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p); } return out; };
  const badInner = new RegExp('\\.' + 'inner' + 'HTML\\b'), blueRe = /#(?:090f1c|090e1a|111829|38bdf8|4b77f5|a78bfa|0f172a)\b/i;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, tmRe = new RegExp('nia' + 'gara', 'i');
  for (const [rel, maxL] of [['editor/FtInspectorEntityViews.js', 320], ['editor/FtSceneEditorController.js', 350], ['examples/v0920-helper/V0920UnifiedLightsStore.js', 220], ['examples/v0920-helper/V0920DeleteUndoBridge.js', 260]]) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length <= maxL, `${rel} 超预算 ${maxL}`);
  }
  assert.ok(fs.readFileSync(SELF_PATH, 'utf8').split(/\r?\n/).length <= 200, '本单测不得超 200L');
  for (const f of walk(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(badInner.test(clean), false); if (!f.endsWith('FtUiTokens.js')) assert.equal(blueRe.test(clean), false);
    assert.equal(emptyCatchRe.test(clean) || /\bTHREE\.[A-Za-z_]\w*/.test(clean) || driveRe.test(clean) || tmRe.test(clean), false, `${f} 红线违规`);
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell/WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit/ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d192-ta-rel-'));
  try {
    const src = path.join(tmpRoot, 'g'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine/editor'), { recursive: true }); fs.mkdirSync(path.join(src, 'FTEngine/docs'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), 'console.log("ok");\n');
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtInspectorEntityViews.js'), path.join(src, 'FTEngine/editor/FtInspectorEntityViews.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), path.join(src, 'FTEngine/docs/README.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd192-ta', productName: 'FTEngine D192', appIdentifier: 'com.feitu.d192ta', version: '0.41.0.0', semverVersion: '0.41.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false); assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
