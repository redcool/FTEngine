// Decision184NetInspectorUeReplicationAndDocs.test.mjs — 决策 #184 Wave 1C 网络面板 UE 复制监控与 docs/plan v0.33.0.0 守门单测（<=200L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import {
  FT_NET_DEBUG_SNAPSHOT_SCHEMA, FT_NET_ROLE_META, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA,
  createFtNetworkInspectorPanel, normalizeFtRoomServerSnapshot,
} from '../editor/FtNetworkInspectorPanel.js';
import { createFtAuthoritativeRoomServer, FT_NET_RPC_TYPES } from '../network/index.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');

function createMiniDomEnv() {
  const byId = new Map(), winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), type: '', value: '', title: '', textContent: '', disabled: false,
      width: 292, height: 68, style: {}, dataset: {}, children: [], parentNode: null,
      set id(v) { this._id = v; if (v) byId.set(v, this); }, get id() { return this._id || ''; },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { if (k === 'id') this.id = v; attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); if (c._id) byId.set(c._id, c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
      getContext: () => ({ clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, fillStyle: '', strokeStyle: '', lineWidth: 1 }),
    };
  };
  const head = makeNode('head'), body = makeNode('body'), html = makeNode('html');
  html.append(head, body);
  const doc = {
    head, body, documentElement: html,
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), children: [], parentNode: null, remove() {} }),
    getElementById: (id) => byId.get(id) || null,
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  const textOf = (root) => walk(root).map((n) => n.textContent || '').join(' ');
  return { doc, body, head, win, walk, textOf };
}

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
}

test('TC-D184-TA-01: FtNetworkInspectorPanel 兼容旧 debug-snapshot/v1 + 直连真 FtAuthoritativeRoomServer room-server-snapshot/v1 + 3 主题 + 4 轮 +0/+0', async () => {
  assert.equal(FT_NET_DEBUG_SNAPSHOT_SCHEMA, 'ft.net.debug-snapshot/v1');
  assert.equal(FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, 'ft.net.room-server-snapshot/v1');
  assert.deepEqual(Object.keys(FT_NET_ROLE_META), ['AUTHORITY', 'AUTONOMOUS_PROXY', 'SIMULATED_PROXY', 'NONE']);
  const env = createMiniDomEnv();

  for (let round = 0; round < 4; round += 1) {
    const roomServer = createFtAuthoritativeRoomServer({ roomId: `ROOM_D184_${round}`, tickRateHz: 30, defaultNetCullDistance: 40 });
    roomServer.rpcRouter.registerRpc('ServerFire', { type: FT_NET_RPC_TYPES.SERVER, reliable: true });
    roomServer.rpcRouter.registerRpc('ClientReward', { type: FT_NET_RPC_TYPES.CLIENT, reliable: true });
    roomServer.rpcRouter.registerRpc('MulticastExplosion', { type: FT_NET_RPC_TYPES.NET_MULTICAST, reliable: false });
    const p1 = roomServer.joinClient({ clientId: 'P1', spawnPos: [0, 0, 0] });
    const p2 = roomServer.joinClient({ clientId: 'P2', spawnPos: [8, 0, 0] });
    roomServer.spawnActor({ props: { pos: [120, 0, 0], hp: 900 } });
    for (let t = 0; t < 4; t += 1) {
      roomServer.submitInputCommand('P1', { seq: t + 1, tick: t + 1, moveX: 0.6, moveZ: 0 });
      roomServer.stepTick(null, { autoAck: true });
    }
    roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: p1.actorNetId, senderClientId: 'P1', nowMs: 1000 });
    roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: p1.actorNetId, senderClientId: 'P2', nowMs: 1010 });
    roomServer.rpcRouter.invokeClientRpc({ rpcName: 'ClientReward', actorNetId: p1.actorNetId, nowMs: 1020 });
    roomServer.rpcRouter.invokeMulticastRpc({ rpcName: 'MulticastExplosion', actorNetId: p1.actorNetId, nowMs: 1030 });

    const panel = createFtNetworkInspectorPanel({ container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true });
    assert.equal(panel.root.dataset.ftPanelFrame, '1');
    panel.updateNetSnapshot({ schema: FT_NET_DEBUG_SNAPSHOT_SCHEMA, transport: 'WebSocket', connectionState: 'connected', lobbyState: 'InMatch', peerCount: 2, rttMs: 42.5, txKbps: 11.2, rxKbps: 24.8, reconcileCount: 2 });
    const liveRoomSnap = roomServer.getRoomServerSnapshot();
    const norm = panel.updateRoomServerSnapshot(liveRoomSnap);
    assert.equal(norm.schema, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA);
    assert.equal(norm.tick, 4);
    assert.equal(norm.onlineClients, 2);
    assert.ok(norm.culledActors >= 1, '远处 Boss 须触发 NetCull 空间剔除');
    assert.ok(norm.rpcRejected >= 1, 'P2 越权调用 P1 ServerRpc 须被拦截');

    const fullText = env.textOf(panel.root);
    assert.ok(fullText.includes('42.5 ms') && fullText.includes(`ROOM_D184_${round}`) && fullText.includes('Tick #4'));
    assert.ok(fullText.includes('AUTH') && fullText.includes('AUTO') && fullText.includes('SIM'));
    assert.ok(fullText.includes('ServerFire') && fullText.includes('DENIED') && fullText.includes('MulticastExplosion'));

    panel.setRoleFilter('AUTONOMOUS_PROXY');
    assert.ok(env.walk(panel.root).filter((n) => n.dataset?.netActorId).every((n) => n.dataset.netRemoteRole === 'AUTONOMOUS_PROXY'));
    panel.setViewMode('replication');
    assert.equal(panel.getViewMode(), 'replication');
    panel.frame.resetBtn.click();
    assert.equal(panel.getViewMode(), 'all');

    for (const themeId of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(themeId, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, themeId);
    }
    panel.dispose();
    await roomServer.dispose();
  }
  assert.equal(normalizeFtRoomServerSnapshot({ fullBytes: 1000, deltaBytes: 220 }).deltaSavingsPct, 78);
  assert.equal(env.body.children.length, 0, '4 轮后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮后 window 监听须严格 +0');
});

test('TC-D184-TA-02: docs/plan 与 docs-manifest.json 同步至 v0.33.0.0 + docs:check 0 断链/0 孤儿/0 盘符 + 0 商标词残留', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[3-9]|[4-9]\d)\.\d+\.\d+$/, 'docs-manifest.json 须同步至 >= v0.33.0.0');
  const roadmap = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), 'utf8');
  const nextPlans = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/NEXT_PLANS.md'), 'utf8');
  const completed = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/COMPLETED_MILESTONES.md'), 'utf8');
  const planReadme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/README.md'), 'utf8');
  assert.ok(planReadme.includes('v0.33.0.0') && roadmap.includes('v0.33.0.0') && roadmap.includes('FtAuthoritativeRoomServer') && roadmap.includes('FtNetReplicationGraph'));
  assert.ok(nextPlans.includes('#184') && nextPlans.includes('v0.33.0.0') && nextPlans.includes('FtNetRpcRouter'));
  assert.ok(completed.includes('v0.31.0.0') && completed.includes('v0.32.0.0') && completed.includes('v0.33.0.0') && completed.includes('FTWater 2.2') && completed.includes('FtAgentPlaytestInputProvider'));

  const trademarkHits = walkFiles(path.join(ENGINE_ROOT, 'docs')).filter((fp) => /\.(?:md|json|txt)$/i.test(fp) && LEGACY_TRADEMARK_RE.test(fs.readFileSync(fp, 'utf8')));
  assert.deepEqual(trademarkHits, [], `docs/ 严禁商标词残留: ${trademarkHits.join(', ')}`);
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D184-TA-03: 行预算 / 全库 editor 0 innerHTML / 0 旧深蓝 / 0 Emoji / 0 裸 THREE / 0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [
    ['editor/FtNetworkInspectorPanel.js', 260],
    ['editor/FtNetRoomReplicationView.js', 290],
    ['tests/Decision184NetInspectorUeReplicationAndDocs.test.mjs', 200],
  ];
  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8'), clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(clean.includes(innerTok), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 严禁空 catch`);
    assert.equal(drive.test(raw), false, `${rel} 严禁盘符`);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlue.test(raw), false, `${rel} 严禁旧深蓝`);
      assert.equal(emoji.test(raw), false, `${rel} 严禁 Emoji`);
      assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  const editorInnerHits = walkFiles(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fp.endsWith('.js') && stripJsComments(fs.readFileSync(fp, 'utf8')).includes(innerTok)).length;
  assert.equal(editorInnerHits, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d184-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d184-v033');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtNetworkInspectorPanel.js'), path.join(src, 'FTEngine/editor/FtNetworkInspectorPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtNetRoomReplicationView.js'), path.join(src, 'FTEngine/editor/FtNetRoomReplicationView.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), path.join(src, 'FTEngine/docs/docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd184-ta', productName: 'FTEngine D184', appIdentifier: 'com.feitu.d184', version: '0.33.0.0', semverVersion: '0.33.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
