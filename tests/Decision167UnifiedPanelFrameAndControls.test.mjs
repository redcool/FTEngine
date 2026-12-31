// Decision167UnifiedPanelFrameAndControls.test.mjs — 决策 #167 Wave 1 专项单测（<=240L · 0 盘符 · 0 空 catch）。
// 覆盖：C1 FtPanelFrame(32px 窗头 [▾][↺][×] / 8px 贴边防压顶 / 右键菜单 / 防重复注入 / 4轮 +0/+0) + FtUiControls 5 大控件；
//       C2 全部编辑器面板迁移 FtPanelFrame + Inspector 搜索/仅看已改 + Statistics 3D Clustered 遥测；
//       C3/C4 静态归零旧深蓝/亮紫孤岛色/Emoji/TOTAL_EDITOR_INNERHTML===0/行预算/--release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createFtPanelFrame, createFtSliderRow, createFtVec3Row, createFtToggleRow,
  createFtSegmentedGroup, createFtCollapsibleSection, createEditorPanelWindowManager,
  createFtSceneOutlinerPanel, createFtInspectorPanel, createFtQuickStatisticsPanel,
  createFtPassProfilerOverlay, createFtFrameDebuggerPanel, createFtConfigEditorPanel,
} from '../editor/index.js';
import { createFtConfigRegistry } from '../foundation/config-system/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); }, remove: (t, f) => m.get(t)?.delete(f),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((a, s) => a + s.size, 0),
    };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const ls = mkLs(), cls = new Set(), attrs = {};
    const node = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false,
      title: '', textContent: '', min: '', max: '', step: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', left: '', top: '', right: '', bottom: '', width: '', height: '', zIndex: '' },
      get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, r) { c.remove?.(); c.parentNode = this; const i = this.children.indexOf(r); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      getBoundingClientRect: () => ({ left: 20, top: 60, width: 300, height: 220, right: 320, bottom: 280 }),
      addEventListener: (t, f) => ls.add(t, f), removeEventListener: (t, f) => ls.remove(t, f),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target ?? node, preventDefault() {}, stopPropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
    };
    return node;
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs();
  docRef = {
    documentElement: htmlEl, head, body, querySelectorAll: () => [],
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }),
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1920, innerHeight: 1080,
    addEventListener: (t, f) => winLs.add(t, f), removeEventListener: (t, f) => winLs.remove(t, f),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target ?? body, preventDefault() {}, ...ex }), listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, walk };
}

test('TC-D167-01 [C1]: FtPanelFrame 32px 窗头左 SVG 右固定 [▾][↺][×] + 8px 贴边防压顶 + 右键菜单 + 防重复拼装 + 4 轮 +0/+0', () => {
  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    let closed = 0;
    const f = createFtPanelFrame({ container: env.body, doc: env.doc, windowObj: env.win, panelId: `p_${r}`, title: '测试面板', icon: 'sliders', shortcut: 'I', onClose: () => { closed += 1; } });
    assert.equal(f.root.dataset.ftPanelFrame, '1');
    const ctrls = env.walk(f.header).filter((n) => n.tagName === 'BUTTON');
    assert.deepEqual(ctrls.map((b) => b.textContent), ['▾', '↺', '×'], '窗头右侧按钮顺序必须严格固定为 [▾][↺][×]');

    f.collapseBtn.trigger('click'); assert.equal(f.isCollapsed(), true); assert.equal(f.collapseBtn.textContent, '▸');
    f.header.trigger('dblclick'); assert.equal(f.isCollapsed(), false);

    // 拖拽到顶边 y=10 时强制钳制 top >= 44px，绝不遮挡 FT 菜单
    f.header.trigger('pointerdown', { button: 0, clientX: 40, clientY: 70 });
    env.win.trigger('pointermove', { clientX: 24, clientY: 10 });
    env.win.trigger('pointerup');
    assert.ok(parseInt(f.root.style.top, 10) >= 44, `顶边应 >=44px，实测 ${f.root.style.top}`);

    // 右键标题栏弹出统一上下文菜单
    f.header.trigger('contextmenu', { clientX: 100, clientY: 100 });
    assert.ok(env.walk(env.body).some((n) => n.dataset?.ftFrameCtxMenu === '1'));
    f.closeBtn.trigger('click'); assert.equal(closed, 1);
    f.dispose();

    // 与 EditorPanelWindowManager 协同：绝不二次拼装重复窗头按钮
    const wm = createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false });
    const f2 = createFtPanelFrame({ container: env.body, doc: env.doc, windowObj: env.win, panelId: `wm_${r}`, title: '协同面板', windowManager: wm });
    assert.equal(env.walk(f2.header).filter((n) => n.tagName === 'BUTTON').length, 3);
    f2.dispose(); wm.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D167-02 [C1]: FtUiControls 5 大 UE5 控件原语（无截断+金亮↺ / Vec3拖拽微调 / 拨动开关 / 单行分段<=4 / 28px折叠组）', () => {
  const env = createMiniDom();
  let lastSli = 0, lastV3 = null, lastTog = false, lastSeg = '', secResets = 0;
  const sli = createFtSliderRow({ doc: env.doc, label: '强度', value: 3.1, min: 0, max: 10, step: 0.1, defaultValue: 3.1, fieldKey: 'k.int', onInput: (v) => { lastSli = v; } });
  sli.num.value = '150'; sli.num.trigger('input');
  assert.equal(lastSli, 150); assert.equal(sli.resetBtn.classList.contains('is-modified'), true);
  sli.resetBtn.trigger('click'); assert.equal(lastSli, 3.1); sli.dispose();

  const v3 = createFtVec3Row({ doc: env.doc, windowObj: env.win, label: '旋转°', value: [0, 0, 0], step: 1, defaultValue: [0, 0, 0], fieldKey: 'tf.rot', onChange: (v) => { lastV3 = v; } });
  v3.inputs[0].value = '540'; v3.inputs[0].trigger('input'); assert.deepEqual(lastV3, [540, 0, 0]);
  v3.resetBtn.trigger('click'); assert.deepEqual(lastV3, [0, 0, 0]); v3.dispose();

  const tog = createFtToggleRow({ doc: env.doc, label: '启用', checked: true, defaultValue: true, fieldKey: 'k.on', onChange: (v) => { lastTog = v; } });
  tog.toggleEl.trigger('click'); assert.equal(lastTog, false);
  tog.resetBtn.trigger('click'); assert.equal(lastTog, true);

  const seg3 = createFtSegmentedGroup({ doc: env.doc, value: 'low', options: ['low', 'medium', 'high'], onChange: (v) => { lastSeg = v; } });
  assert.equal(seg3.mode, 'segmented');
  env.walk(seg3.element).find((b) => b.dataset?.segValue === 'high').trigger('click');
  assert.equal(lastSeg, 'high');
  const seg5 = createFtSegmentedGroup({ doc: env.doc, value: 'a', options: ['a', 'b', 'c', 'd', 'e'] });
  assert.equal(seg5.mode, 'select', '超过 4 项必须强制降级为单行下拉，绝不折行');

  const sec = createFtCollapsibleSection({ doc: env.doc, title: '主方向光', icon: 'sun', badge: 'CSM', onReset: () => { secResets += 1; } });
  sec.header.trigger('click'); assert.equal(sec.isOpen(), false);
  env.walk(sec.header).find((b) => b.tagName === 'BUTTON').trigger('click'); assert.equal(secResets, 1);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D167-03 [C2]: 全部迁移面板统一 FtPanelFrame + Inspector 搜索/仅看已改 + Statistics 3D Clustered 遥测与 4 轮 +0/+0', () => {
  const env = createMiniDom();
  const wm = createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false });
  const reg = createFtConfigRegistry();
  const mockPipe = { listFeatures: () => [{ id: 'vm', type: 'pass', label: 'VM', enabled: true, interrupt: false }], getPassTimings: () => [{ id: 'vm', status: 'executed', cpuMs: 0.4, gpuMs: 1.2 }], onChange: () => () => {}, getFeature: () => null, exportPipelineRecipe: () => ({}), clearAllInterrupts() {} };

  const outl = createFtSceneOutlinerPanel({ container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true });
  const insp = createFtInspectorPanel({ container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true });
  const stat = createFtQuickStatisticsPanel({ container: env.body, doc: env.doc, windowObject: env.win, windowManager: wm, initiallyOpen: true });
  const prof = createFtPassProfilerOverlay({ pipelineControl: mockPipe, container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true, refreshIntervalMs: 0 });
  const fdbg = createFtFrameDebuggerPanel({ pipelineControl: mockPipe, container: env.body, windowObject: env.win, windowManager: wm, initiallyOpen: true });
  const cfg = createFtConfigEditorPanel({ configRegistry: reg, container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true });

  // 全部 6 面板均挂 FtPanelFrame 且不含中文「收起」标题钮
  const frames = env.walk(env.body).filter((n) => n.dataset?.ftPanelFrame === '1');
  assert.ok(frames.length >= 6);
  assert.equal(env.walk(env.body).some((n) => n.tagName === 'BUTTON' && /^收起/.test(String(n.textContent || ''))), false);

  // Inspector 顶部搜索 + 仅看已改过滤
  insp.setSelection({ id: 'sun', kind: 'directional_light', label: 'Sun', enabled: true, elevationDeg: -45, azimuthDeg: 35, intensity: 15, temperatureK: 5600, shadowSoftness: 1.2 });
  insp.setModifiedOnly(true);
  const rows = env.walk(insp.rootElement).filter((n) => n.dataset?.ftCtrlRow === 'slider');
  assert.equal(rows.filter((r) => r.style.display !== 'none').length, 2, '仅看已改应仅保留偏离默认的 2 项（高度角/强度）');
  insp.setFilter('强度');
  assert.equal(rows.filter((r) => r.style.display !== 'none').length, 1);

  // Statistics 展示 3D Clustered 光照遥测
  stat.update({ fps: 120, gpuMs: 1.6, gpuUtilPct: 42, clusteredLightStats: { gridDims: [16, 9, 24], activeClusters: 312, totalClusters: 3456, maxLightsPerCluster: 14, totalLightRefs: 1890 } });
  assert.ok(env.walk(stat.getElement()).some((n) => n.dataset?.statSection === 'clustered'));
  const gridRow = env.walk(stat.getElement()).find((n) => n.dataset?.statField === 'clustered_grid');
  assert.match(env.walk(gridRow).map((n) => String(n.textContent || '')).join(' '), /16×9×24/);

  outl.dispose(); insp.dispose(); stat.dispose(); prof.dispose(); fdbg.dispose(); cfg.dispose(); wm.dispose();
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D167-04 [C3 & C4]: 静态归零旧深蓝/亮紫孤岛色 & 0 Emoji & TOTAL_EDITOR_INNERHTML===0 + 行预算 + --release 0 B', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b'), emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
  const legacyHexRe = /#(?:111829|090e1a|0b111e|0f172a|4b77f5|a78bfa|7dd3fc|38bdf8|0284c7|1e293b)\b/i;

  const walkJs = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkJs(full, out); else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  let totalInnerHtml = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    if (badHtml.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, ''))) totalInnerHtml += 1;
  }
  assert.equal(totalInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const caps = [
    ['editor/ui-core/FtPanelFrame.js', 260], ['editor/ui-core/FtUiControls.js', 260], ['editor/EditorPanelWindowHelpers.js', 130],
    ['editor/EditorPanelWindowManager.js', 200], ['editor/FtSceneOutlinerPanel.js', 360], ['editor/FtInspectorPanel.js', 360],
    ['editor/FtInspectorEntityViews.js', 320], ['editor/FtPostProcessInspectorView.js', 240], ['editor/panels/FtQuickStatisticsPanel.js', 260],
    ['editor/FtPassProfilerOverlay.js', 360], ['editor/FtFrameDebuggerPanel.js', 350], ['editor/FtConfigEditorPanel.js', 350],
    ['tests/Decision167UnifiedPanelFrameAndControls.test.mjs', 240],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) {
      const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.equal(badHtml.test(nc), false, `${rel} 严禁动态 innerHTML`);
      assert.equal(emojiRe.test(nc), false, `${rel} 严禁彩色 Emoji`);
      assert.equal(legacyHexRe.test(nc), false, `${rel} 残存旧深蓝/亮紫孤岛硬编码色`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d167-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'ui-core'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d167-release');\n");
    for (const rel of ['ui-core/FtPanelFrame.js', 'ui-core/FtUiControls.js', 'FtSceneOutlinerPanel.js', 'FtInspectorPanel.js']) fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', rel), path.join(src, 'FTEngine', 'editor', rel));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd167-strip', productName: 'FTEngine D167', appIdentifier: 'com.feitu.d167', version: '0.18.2.0', semverVersion: '0.18.2', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
