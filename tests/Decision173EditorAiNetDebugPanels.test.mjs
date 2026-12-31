// Decision173EditorAiNetDebugPanels.test.mjs — 决策 #173 Wave 1C AI/动画与网络诊断面板单测（<=220L · 4 轮 +0/+0 · --release 0 B）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import { FT_AI_DEBUG_SNAPSHOT_SCHEMA, FT_ANIM_DEBUG_SNAPSHOT_SCHEMA, createFtAiAndAnimDebugPanel } from '../editor/FtAiAndAnimDebugPanel.js';
import { FT_NET_DEBUG_SNAPSHOT_SCHEMA, FT_NET_SIM_PROFILES, createFtNetworkInspectorPanel } from '../editor/FtNetworkInspectorPanel.js';
import { CANONICAL_FT_MENU_SPEC, CANONICAL_LAYOUT_SUBMENU, createFtEditorMenuRegistry, populateCanonicalFtEditorMenu } from '../editor/FtEditorMenuRegistry.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const byId = new Map();
  const winListeners = new Map();
  const makeNode = (tag) => {
    const listeners = new Map(), classes = new Set();
    return {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], parentNode: null,
      textContent: '', value: '', type: '', title: '', width: 300, height: 116,
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const token of String(v || '').split(/\s+/).filter(Boolean)) classes.add(token); },
      classList: {
        add(...items) { for (const item of items) classes.add(item); },
        remove(...items) { for (const item of items) classes.delete(item); },
        toggle(item, force) { const on = force === undefined ? !classes.has(item) : Boolean(force); if (on) classes.add(item); else classes.delete(item); return on; },
        contains(item) { return classes.has(item); },
      },
      set id(v) { this._id = v; if (v) byId.set(v, this); }, get id() { return this._id || ''; },
      setAttribute(name, val) { if (name === 'id') this.id = val; this[`attr_${name}`] = String(val); },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this; this.children.push(child);
        if (child._id) byId.set(child._id, child);
        return child;
      },
      append(...nodes) { for (const item of nodes) this.appendChild(item); },
      removeChild(child) { const idx = this.children.indexOf(child); if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; } },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
      click() { this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} }); },
      getContext: () => ({ clearRect() {}, fillRect() {}, beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, fillStyle: '', strokeStyle: '', lineWidth: 1 }),
    };
  };
  const head = makeNode('head'), body = makeNode('body'), documentElement = makeNode('html');
  documentElement.append(head, body);
  const doc = {
    head, body, documentElement,
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode: (text) => ({ tagName: '#TEXT', textContent: String(text), children: [], parentNode: null, remove() { this.parentNode?.removeChild(this); } }),
    getElementById: (id) => byId.get(id) || null,
  };
  body.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type).add(fn); },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    listenerCount() { let total = 0; for (const set of winListeners.values()) total += set.size; return total; },
  };
  const walk = (root, out = []) => { out.push(root); for (const child of root.children || []) walk(child, out); return out; };
  return { doc, body, win, walk };
}

test('TC-D173-ED-01: FtAiAndAnimDebugPanel FtPanelFrame + 双标签快照消费 + 3 主题同步 + 4 轮 +0/+0', () => {
  const env = createMiniDom();
  const baseBodyCount = env.body.children.length;
  for (let round = 0; round < 4; round += 1) {
    const panel = createFtAiAndAnimDebugPanel({ container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true });
    assert.equal(panel.root.dataset.ftPanelFrame, '1');
    assert.ok(panel.frame.collapseBtn && panel.frame.resetBtn && panel.frame.closeBtn);
    panel.updateAiSnapshot({
      schema: FT_AI_DEBUG_SNAPSHOT_SCHEMA,
      crowd: { agentCount: 1024, frameMs: 1.85, workerDispatches: 12 },
      alertDistribution: { unaware: 820, suspicious: 140, alerted: 64 },
      activeAudioPulses: [{ source: '枪声', loudnessDb: 92, occlusionFactor: 0.35, radius: 28, ageSec: 0.4, x: 8, z: -6 }],
      radarAgents: [{ x: 3, z: 4, vx: 1.2, vz: -0.5, state: 'alerted' }, { x: -5, z: 2, vx: 0.2, vz: 0.6, state: 'calm' }],
    });
    const aiText = env.walk(panel.root).map((n) => n.textContent).join(' ');
    assert.ok(aiText.includes('1024') && aiText.includes('1.85 ms') && aiText.includes('枪声') && aiText.includes('警戒 64'));

    panel.setTab('anim');
    panel.updateAnimSnapshot({
      $schema: FT_ANIM_DEBUG_SNAPSHOT_SCHEMA, stateName: 'Locomotion', nextState: 'SlashCombo', transitionProgress: 0.62, syncPhase: 0.45,
      blendClips: [{ name: 'Run_Fwd', weight: 0.72 }, { name: 'Strafe_R', weight: 0.28 }],
      layerMasks: [{ name: 'UpperBody', mode: 'Override', weight: 0.85 }],
      recentNotifies: [{ name: 'HitWindowBegin', kind: 'Begin', timeSec: 0.34 }],
    });
    const animText = env.walk(panel.root).map((n) => n.textContent).join(' ');
    assert.ok(animText.includes('Locomotion → SlashCombo') && animText.includes('Run_Fwd') && animText.includes('UpperBody') && animText.includes('HitWindowBegin'));

    for (const themeId of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(themeId, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, themeId);
    }
    panel.dispose();
  }
  assert.equal(env.body.children.length, baseBodyCount);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D173-ED-02: FtNetworkInspectorPanel RTT 曲线 + CSP 回滚统计 + 3 档弱网仿真 + 4 轮 +0/+0', () => {
  const env = createMiniDom();
  const baseBodyCount = env.body.children.length;
  for (let round = 0; round < 4; round += 1) {
    const appliedProfiles = [];
    const panel = createFtNetworkInspectorPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true,
      netChannel: { setSimulationProfile: (p) => appliedProfiles.push(`ch:${p.id}`) },
      onSimProfileChange: (p) => appliedProfiles.push(`cb:${p.id}`),
    });
    assert.equal(panel.root.dataset.ftPanelFrame, '1');
    panel.updateNetSnapshot({
      $schema: FT_NET_DEBUG_SNAPSHOT_SCHEMA, transport: 'WebRTC', connectionState: 'connected',
      lobbyState: 'InMatch', peerCount: 4, rttMs: 68.5, packetLossPct: 1.2,
      txKbps: 24.4, rxKbps: 58.9, reconcileCount: 7, pendingInputCount: 3, lastAckSeq: 412,
    });
    panel.updateNetSnapshot({ rttMs: 142.0, packetLossPct: 5.0, reconcileCount: 11, transport: 'Loopback', connectionState: 'connected' });
    assert.deepEqual(panel.getRttHistory(), [68.5, 142]);
    const text = env.walk(panel.root).map((n) => n.textContent).join(' ');
    assert.ok(text.includes('142.0 ms') && text.includes('11 次') && text.includes('Loopback'));
    assert.equal(FT_NET_SIM_PROFILES.length, 3);
    panel.setSimProfile('wan_60');
    panel.setSimProfile('poor_150_5');
    assert.equal(panel.getSimProfile().latencyMs, 150);
    assert.equal(panel.getSimProfile().packetLossPct, 5);
    assert.deepEqual(appliedProfiles, ['ch:wan_60', 'cb:wan_60', 'ch:poor_150_5', 'cb:poor_150_5']);
    panel.dispose();
  }
  assert.equal(env.body.children.length, baseBodyCount);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D173-ED-03: FT → 工具菜单挂接 AI/动画与网络诊断入口且严守 37 项契约与历史布局子菜单兼容', () => {
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  assert.equal(CANONICAL_LAYOUT_SUBMENU.length, 3);
  const reg = createFtEditorMenuRegistry();
  let aiHits = 0, netHits = 0, layoutHits = 0;
  populateCanonicalFtEditorMenu(reg, {
    tools_ai_anim_debugger: () => { aiHits += 1; },
    tools_network_inspector: () => { netHits += 1; },
    view_layout_wide: () => { layoutHits += 1; },
  });
  const toolsGroup = reg.listMenus().find((g) => g.id === 'tools');
  assert.ok(toolsGroup.items.some((i) => i.id === 'tools_ai_anim_debugger' && i.enabled));
  assert.ok(toolsGroup.items.some((i) => i.id === 'tools_network_inspector' && i.enabled));
  assert.equal(reg.triggerItem('tools_ai_anim_debugger'), true);
  assert.equal(reg.triggerItem('tools_network_inspector'), true);
  assert.equal(reg.triggerItem('view_layout_wide'), true);
  assert.equal(aiHits, 1); assert.equal(netHits, 1); assert.equal(layoutHits, 1);
});

test('TC-D173-ED-04: 全 editor 0 innerHTML / 0 旧深蓝 / 0 Emoji / 行预算 + --release 0 B 剥离', async () => {
  const checkedBudgets = [
    ['editor/FtAiAndAnimDebugPanel.js', 280],
    ['editor/FtNetworkInspectorPanel.js', 260],
    ['editor/FtCanonicalEditorMenu.js', 160],
    ['editor/FtEditorMenuRegistry.js', 180],
    ['tests/Decision173EditorAiNetDebugPanels.test.mjs', 220],
  ];
  const legacyBlue = /#(?:111829|090e1a|0b111e|0f172a|4b77f5|a78bfa|38bdf8)\b/i;
  const emoji = /\p{Extended_Pictographic}/u;
  const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  for (const [relativePath, maxLines] of checkedBudgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, relativePath), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxLines, `${relativePath} 超出行预算`);
    assert.equal(emptyCatch.test(src), false, `${relativePath} 严禁空 catch`);
    assert.equal(drive.test(src), false, `${relativePath} 严禁盘符`);
    if (relativePath.startsWith('editor/')) {
      assert.equal(legacyBlue.test(src), false, `${relativePath} 严禁旧深蓝硬编码`);
      assert.equal(emoji.test(src), false, `${relativePath} 严禁 Emoji`);
      assert.equal(src.includes('.innerHTML'), false, `${relativePath} 严禁 .innerHTML`);
    }
  }
  const walkJs = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkJs(full, out); else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
    }
    return out;
  };
  const innerHtmlHits = walkJs(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fs.readFileSync(fp, 'utf8').includes('.innerHTML')).length;
  assert.equal(innerHtmlHits, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d173-editor-strip-'));
  try {
    const srcProj = path.join(stagingRoot, 'game'), outDir = path.join(stagingRoot, 'dist');
    fs.mkdirSync(path.join(srcProj, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(srcProj, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcProj, 'main.js'), "console.log('d173-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtAiAndAnimDebugPanel.js'), path.join(srcProj, 'FTEngine', 'editor', 'FtAiAndAnimDebugPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtNetworkInspectorPanel.js'), path.join(srcProj, 'FTEngine', 'editor', 'FtNetworkInspectorPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: srcProj, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd173-ed', productName: 'FTEngine D173', appIdentifier: 'com.feitu.d173', version: '0.22.0.0', semverVersion: '0.22.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'editor')), false, '--release 必须 0 B 剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
});
