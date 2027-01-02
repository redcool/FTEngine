// Decision190V0920LensPassStaticUiAndDocs.test.mjs — 决策 #190 Wave 1C 单测（<=200L · 0 空 catch · 0 盘符）。
// 覆盖：1) 大纲标题栏计数徽章真实非 0 且随增删/搜索实时更新 + 4 轮 +0/+0；2) v0920 Static 动静阴影联动与 WebGpuPhysicalLensPass 接线；
//       3) Power包的引用说明.md 登记与 v0.39.0.0 文档同步；4) 全 editor/ 静态红线归零 + --release 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtSceneOutlinerPanel } from '../editor/FtSceneOutlinerPanel.js';
import { FT_HIERARCHY_IDS, createV0920HierarchyTreeAdapter } from '../examples/v0920-helper/V0920HierarchyTreeAdapter.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const SELF_PATH = fileURLToPath(import.meta.url);

function makeMiniDom() {
  const winMap = new Map();
  let docRef = null;
  const mkEl = (tag) => {
    const cls = new Set(), attrs = {}, ls = new Map();
    const el = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false, title: '', textContent: '',
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef, style: { cssText: '', display: '' },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...a) => a.forEach((c) => c && cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(fn); },
      removeEventListener(t, fn) { ls.get(t)?.delete(fn); },
      dispatchEvent(ev) { for (const fn of (ls.get(ev.type) || [])) fn(ev); return true; },
      querySelector(sel) {
        const hits = [];
        const walk = (n) => {
          for (const ch of (n.children || [])) {
            if (sel.startsWith('.') && ch.classList?.contains?.(sel.slice(1))) hits.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return hits[0] || null;
      },
    };
    return el;
  };
  const head = mkEl('head'), body = mkEl('body'), html = mkEl('html');
  docRef = {
    documentElement: html, head, body,
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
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

test('TC-D190-TA-01: FtSceneOutlinerPanel 标题栏计数徽章真实非 0、随增删与过滤更新且 4 轮 +0/+0', () => {
  const env = makeMiniDom();
  const adapter = createV0920HierarchyTreeAdapter({ sceneName: 'Canyon_Valley_Main' });
  const meshes = [
    { id: 0, label: 'Terrain', assetId: 'canyon_gorge_terrain', materialId: 5 },
    { id: 1, label: 'Lucy_Statue', assetId: 'stanford_lucy', materialId: 0 },
  ];
  const makeSnap = () => {
    const t = adapter.buildHierarchyTree({
      lights: [{ id: 'dir_1', type: 'directional', label: 'Directional Light', enabled: true, isPrimarySun: true }],
      meshes, cameras: [{ id: 'main_game_camera', label: 'MainCamera', fovDeg: 54 }],
    });
    return { hierarchyTree: t.roots, nodes: t.flatNodes };
  };

  for (let r = 0; r < 4; r += 1) {
    const outl = createFtSceneOutlinerPanel({ container: env.body, windowObj: env.win, initiallyOpen: true, getSceneSnapshot: makeSnap });
    const badge = outl.rootElement.querySelector('.ft-pframe-badge');
    const c0 = outl.getNodeCounts();
    assert.ok(c0.total >= 10, `初始节点总数应真实非 0，实际=${c0.total}`);
    assert.equal(badge.textContent, String(c0.total), '标题栏徽章必须显示真实场景节点总数');
    assert.notEqual(badge.textContent, '0');

    // 新增动态原语后刷新，计数同步 +1
    meshes.push({ id: 50 + r, label: `Cube_${r}`, assetId: 'primitive_cube', materialId: 0, isDynamic: true });
    outl.refresh();
    const c1 = outl.getNodeCounts();
    assert.equal(c1.total, c0.total + 1);
    assert.equal(badge.textContent, String(c1.total));

    // 过滤搜索显示 命中/总数；清空后还原总数
    outl.setFilter(`Cube_${r}`);
    assert.ok(badge.textContent.includes(`/${c1.total}`), `过滤态应显 命中/总数，实际=${badge.textContent}`);
    outl.setFilter('__no_such_node__');
    assert.equal(badge.textContent, `0/${c1.total}`);
    outl.setFilter('');
    assert.equal(badge.textContent, String(c1.total));

    meshes.pop();
    outl.dispose();
  }
  assert.equal(env.body.children.length, 0, '4 轮销毁后 DOM 净增须为 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮销毁后 window 监听须为 +0');
});

test('TC-D190-TA-02: V0920 Static 默认/切换 + v0920 setInstanceStaticFlag 与 WebGpuPhysicalLensPass 主后效链接线', () => {
  const adapter = createV0920HierarchyTreeAdapter({ sceneName: 'Canyon_Valley_Main' });
  adapter.buildHierarchyTree({
    meshes: [
      { id: 0, label: 'Terrain', assetId: 'canyon_gorge_terrain', materialId: 5 },
      { id: 50, label: 'Cube_01', assetId: 'primitive_cube', materialId: 0, isDynamic: true },
    ],
  });
  assert.equal(adapter.getNodeById('mesh_0').isStatic, true, '静态地形默认 Static 勾选');
  assert.equal(adapter.getNodeById('mesh_50').isStatic, false, '新建动态原语默认 Static 未勾选');
  assert.equal(adapter.getNodeById('mesh_50').parentId, FT_HIERARCHY_IDS.ENVIRONMENT);
  adapter.updateNodeMetadata('mesh_50', { isStatic: true });
  assert.equal(adapter.getNodeById('mesh_50').isStatic, true, '切换 Static 勾选框须即时写回元数据');

  const v0920 = fs.readFileSync(V0920_PATH, 'utf8');
  assert.ok(v0920.includes("from '../rendering/post-process/WebGpuPhysicalLensPass.js'"), 'v0920 必须导入 WebGpuPhysicalLensPass');
  assert.ok(v0920.includes('createWebGpuPhysicalLensPass('), 'v0920 必须初始化 WebGpuPhysicalLensPass');
  assert.ok(v0920.includes("id: 'physical_lens'") && v0920.includes('physicalLensPass.execute('), 'v0920 必须在主后效链执行 physical_lens Pass');
  assert.ok(v0920.includes('vmRenderer?.setInstanceStaticFlag') && v0920.includes('invalidateStaticShadows?.()'), 'v0920 必须联动 setInstanceStaticFlag 并保留 invalidateStaticShadows 兜底');
  assert.ok(v0920.includes('getPhysicalLensPassDiagnostics') && v0920.includes('setPhysicalLensState'), 'v0920 须暴露物理透镜实机观测接口');
});

test('TC-D190-TA-03: Power包的引用说明.md 登记至 docs/README.md 与 docs-manifest.json + docs/plan 同步至 v0.39.0.0', () => {
  const readme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:39|[4-9]\d)\.\d+\.\d+$/, 'docs-manifest.json 须同步至 >= 0.39.0.0');
  assert.ok(readme.includes('Power包的引用说明.md'), 'docs/README.md 必须登记 Power包的引用说明.md');
  assert.ok(manifest.documents.some((d) => d.path === 'Power包的引用说明.md'), 'docs-manifest.json 必须登记 Power包的引用说明.md');
  for (const rel of ['docs/plan/README.md', 'docs/plan/ROADMAP.md', 'docs/plan/NEXT_PLANS.md', 'docs/plan/COMPLETED_MILESTONES.md', 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md']) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').includes('v0.39.0.0'), `${rel} 必须同步至 v0.39.0.0`);
  }
  if (fs.existsSync(path.join(ENGINE_ROOT, 'docs/Power包的引用说明.md'))) {
    const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
    assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));
  }
});

test('TC-D190-TA-04: 全 editor/ 双零与静态红线归零 + 行预算 + --release 0 B 剥离', async () => {
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p); } return out; };
  const badInner = new RegExp('\\.' + 'inner' + 'HTML\\b'), blueRe = /#(?:090f1c|090e1a|111829|38bdf8|4b77f5|a78bfa|0f172a)\b/i;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const tmRe = new RegExp('nia' + 'gara', 'i');
  for (const [rel, maxL] of [['editor/FtSceneOutlinerPanel.js', 340], ['examples/v0920-helper/V0920HierarchyTreeAdapter.js', 240]]) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length <= maxL, `${rel} 超出行预算 ${maxL}`);
  }
  assert.ok(fs.readFileSync(SELF_PATH, 'utf8').split(/\r?\n/).length <= 200, '本单测不得超 200L');
  for (const f of walk(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(badInner.test(clean), false, `${f} 禁动态 HTML`);
    if (!f.endsWith('FtUiTokens.js')) assert.equal(blueRe.test(clean), false, `${f} 禁旧深蓝`);
    assert.equal(emptyCatchRe.test(clean), false, `${f} 禁空 catch`);
    assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${f} 禁裸 THREE.*`);
    assert.equal(driveRe.test(clean) || tmRe.test(clean), false, `${f} 禁盘符或外部商标词`);
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell/WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit/ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d190-ta-rel-'));
  try {
    const src = path.join(tmpRoot, 'g'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine/editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/docs'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), 'console.log("ok");\n');
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtSceneOutlinerPanel.js'), path.join(src, 'FTEngine/editor/FtSceneOutlinerPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), path.join(src, 'FTEngine/docs/README.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd190-ta', productName: 'FTEngine D190', appIdentifier: 'com.feitu.d190ta', version: '0.39.0.0', semverVersion: '0.39.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
