// Decision177PieSandboxAndTimelinePanel.test.mjs — 决策 #177 Wave 1C 真 PIE 沙箱无损回滚与底部 Timeline 多轨面板守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtSceneGraphWorld, createFtSceneTransactionBus, FT_TRANSACTION_OPS, FtDataComponent, serializeWorld } from '../foundation/scene-graph/index.js';
import { createFtSequencerPlayer, FT_SEQUENCER_TRACK_TYPES } from '../world/sequencer/index.js';
import { FT_PIE_MODES, createFtPlayInEditorSandbox } from '../editor/FtPlayInEditorSandbox.js';
import { FT_TIMELINE_PLAYBACK_RATES, FT_TIMELINE_STANDARD_TRACKS, formatTimelineTimecode, createFtTimelineSequencerPanel } from '../editor/FtTimelineSequencerPanel.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 24, right: 600, bottom: 24 }),
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
    };
  };
  const head = makeNode('head'), body = makeNode('body');
  const doc = {
    head, body, documentElement: makeNode('html'), createElement: (tag) => makeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { for (const fn of [...(winListeners.get(t) || [])]) fn({ stopPropagation() {}, preventDefault() {}, ...ev }); },
    listenerCount: () => [...winListeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

function buildPieWorldFixture() {
  const world = createFtSceneGraphWorld({ worldName: 'PieSandboxScene', isEditMode: true });
  const sun = world.createGameObject({ id: 'go_sun', name: 'SunLight', tags: ['light'] });
  sun.transform.setLocalPosition(0, 12, 8);
  sun.addComponent(new FtDataComponent({ componentType: 'LightComponent', enabled: true, props: { kind: 'directional', intensity: 3.2, color: '#ffe6b8', isPrimarySun: true } }));
  const hero = world.createGameObject({ id: 'go_hero', name: 'HeroKnight', tags: ['player'] });
  hero.transform.setLocalPosition(1.5, 0, -2.5); hero.transform.setLocalScale(1.1, 1.1, 1.1);
  hero.addComponent(new FtDataComponent({ componentType: 'MeshRenderer', enabled: true, props: { meshId: 'knight_lod0', castShadow: true } }));
  const shield = world.createGameObject({ id: 'go_shield', name: 'IronShield', parent: hero, activeSelf: false });
  shield.transform.setLocalPosition(0.6, 1.1, 0.2);
  shield.addComponent(new FtDataComponent({ componentType: 'PropData', enabled: true, props: { durability: 85 } }));
  return { world };
}

test('TC-D177-TA-01: FtPlayInEditorSandbox 严格状态机 + 4 轮破坏性修改后 100% 逐字段无损回滚与 +0/+0', () => {
  const { world } = buildPieWorldFixture();
  const txBus = createFtSceneTransactionBus({ world });
  assert.equal(txBus.execute({ op: FT_TRANSACTION_OPS.SET_TAGS, id: 'go_hero', tags: ['player', 'hero'] }).ok, true);
  let envLights = { ambientIntensity: 0.45, fogDensity: 0.012 };
  let selection = ['go_hero'];
  const transitions = [], tickCalls = [];
  const sandbox = createFtPlayInEditorSandbox({
    world, transactionBus: txBus,
    captureExtraState: () => envLights, restoreExtraState: (s) => { envLights = s; },
    getSelection: () => selection, setSelection: (ids) => { selection = ids; },
    onTick: (dt, meta) => tickCalls.push({ dt, ...meta }),
    onModeChange: (e) => transitions.push(`${e.previousMode}->${e.mode}:${e.reason}`),
  });

  const baselineDoc = serializeWorld(world);
  assert.equal(sandbox.getMode(), FT_PIE_MODES.EDITING);
  assert.equal(sandbox.pause().ok, false); assert.equal(sandbox.stepFrame().ok, false); assert.equal(sandbox.stop().ok, false);

  for (let round = 1; round <= 4; round += 1) {
    assert.equal(sandbox.play().ok, true);
    assert.equal(sandbox.getMode(), FT_PIE_MODES.PLAYING); assert.equal(sandbox.isInPie(), true); assert.equal(world.isEditMode, false);
    const hero = world.findById('go_hero'), sun = world.findById('go_sun'), shield = world.findById('go_shield');
    hero.transform.setLocalPosition(99 * round, 42, -88); hero.setActive(false);
    sun.getComponent('LightComponent').props.intensity = 9.9; sun.getComponent('LightComponent').props.color = '#ff0000';
    world.removeGameObject(shield);
    assert.equal(txBus.execute({ op: FT_TRANSACTION_OPS.SPAWN, id: `rt_bullet_${round}`, name: 'RuntimeBullet' }).ok, true);
    const vfx = world.createGameObject({ id: `rt_vfx_${round}`, name: 'RuntimeVfx' });
    assert.equal(txBus.getHistoryStats().undoDepth, 2);
    envLights.fogDensity = 0.99; selection = [vfx.id];

    assert.equal(sandbox.tick(1 / 60).ok, true);
    assert.equal(sandbox.pause().ok, true); assert.equal(sandbox.getMode(), FT_PIE_MODES.PAUSED);
    assert.equal(sandbox.stepFrame(1 / 30).ok, true); assert.equal(sandbox.getMode(), FT_PIE_MODES.PAUSED);
    assert.equal(sandbox.resume().ok, true); assert.equal(sandbox.stepFrame(1 / 60).ok, true);
    assert.equal(sandbox.getMode(), FT_PIE_MODES.PAUSED);

    const stopRes = sandbox.stop();
    assert.equal(stopRes.ok, true); assert.equal(sandbox.getMode(), FT_PIE_MODES.EDITING); assert.equal(world.isEditMode, true);
    assert.equal(stopRes.rollbackReport.removedRuntimeEntities.length, 2);
    assert.deepEqual(stopRes.rollbackReport.restoredDeletedEntities, ['go_shield']);
    assert.deepEqual(serializeWorld(world), baselineDoc, `第 ${round} 轮 Stop 后场景须 100% 逐字段无损复原`);
    assert.deepEqual(envLights, { ambientIntensity: 0.45, fogDensity: 0.012 }); assert.deepEqual(selection, ['go_hero']);
    assert.equal(txBus.getHistoryStats().undoDepth, 1, '运行期临时事务历史须截断复原'); assert.equal(sandbox.getState().hasActiveSnapshot, false);
  }
  assert.ok(tickCalls.length === 12 && transitions.length >= 16);
  sandbox.dispose();
  assert.equal(sandbox.getState().listenerCount, 0); assert.equal(sandbox.play().ok, false);
});

test('TC-D177-TA-02: FtTimelineSequencerPanel 5 轨/传输栏/Playhead Scrubbing/FtSequencerPlayer 直连 + 4 轮 +0/+0', () => {
  assert.equal(formatTimelineTimecode(4.25), '00:04.25');
  assert.deepEqual(FT_TIMELINE_PLAYBACK_RATES, [0.5, 1, 2]);
  assert.equal(FT_TIMELINE_STANDARD_TRACKS.length, 5);

  const player = createFtSequencerPlayer({
    id: 'seq_boss_intro', name: 'Boss 登场过场', durationSec: 12, frameRate: 30,
    tracks: [
      { id: 'tr_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: 'Camera', clips: [{ id: 'c1', name: '广角推镜', startSec: 0, endSec: 5.5 }, { id: 'c2', name: '特写定格', startSec: 5.5, endSec: 12 }] },
      { id: 'tr_anim', type: FT_SEQUENCER_TRACK_TYPES.ANIMATION, name: 'Animation', clips: [{ id: 'a1', name: '拔剑蓄力', startSec: 1.0, endSec: 8.5 }] },
      { id: 'tr_aud', type: FT_SEQUENCER_TRACK_TYPES.AUDIO, name: 'Audio', clips: [{ id: 's1', name: '敦煌古磬', startSec: 0.5, endSec: 10.5 }] },
      { id: 'tr_prop', type: FT_SEQUENCER_TRACK_TYPES.PROPERTY, name: 'Property', clips: [{ id: 'p1', name: '太阳曝光曲线', startSec: 0, endSec: 12 }] },
      { id: 'tr_evt', type: FT_SEQUENCER_TRACK_TYPES.EVENT, name: 'Event', events: [{ id: 'e1', kind: 'vfx', name: '落雷特效', timeSec: 4.25 }, { id: 'e2', kind: 'skip_point', name: '跳过点', timeSec: 9.0 }] },
    ],
  });
  const env = createMiniDomEnv();
  const seekLog = [];

  for (let round = 0; round < 4; round += 1) {
    const panel = createFtTimelineSequencerPanel({
      container: env.body, doc: env.doc, windowObject: env.win, sequencerPlayer: player,
      initiallyOpen: true, onSeek: (t, meta) => seekLog.push({ t, scrubbing: meta.scrubbing }),
    });
    const nodes = env.walk(panel.root);
    assert.equal(nodes.filter((n) => n.dataset?.ftTlTrackHeader).length, 5);
    assert.equal(nodes.filter((n) => n.dataset?.ftTlClip).length, 5);
    assert.equal(nodes.filter((n) => n.dataset?.ftTlKeyframe).length, 2);

    const ruler = nodes.find((n) => n.dataset?.ftTlRuler);
    ruler.dispatch('pointerdown', { clientX: 212.5 });
    assert.equal(Number(player.getCurrentTimeSec().toFixed(2)), 4.25);
    assert.equal(env.walk(panel.root).find((n) => n.dataset?.ftTlTimecode).textContent, '00:04.25 / 00:12.00');
    env.win.dispatch('pointermove', { clientX: 300 });
    env.win.dispatch('pointerup', {});
    assert.equal(Number(player.getCurrentTimeSec().toFixed(2)), 6.0);

    if (round === 0) {
      env.walk(panel.root).find((n) => n.dataset?.ftTlPlayToggle).click(); assert.equal(player.getPlayState(), 'playing');
      env.walk(panel.root).find((n) => n.dataset?.ftTlRate === '2').click(); assert.equal(player.getSequencerDebugSnapshot().playbackRate, 2);
      env.walk(panel.root).find((n) => n.dataset?.ftTlStep).click(); assert.equal(player.getPlayState(), 'paused');
      env.walk(panel.root).find((n) => n.dataset?.ftTlMute === 'audio').click();
      env.walk(panel.root).find((n) => n.dataset?.ftTlLock === 'camera').click();
      const snap = player.getSequencerDebugSnapshot();
      assert.equal(snap.tracks.find((t) => t.id === 'tr_aud').muted, true);
      assert.equal(snap.tracks.find((t) => t.id === 'tr_cam').locked, true);
      env.walk(panel.root).find((n) => n.dataset?.ftTlStop).click(); assert.equal(player.getCurrentTimeSec(), 0);
    }
    panel.dispose();
  }
  assert.ok(seekLog.some((s) => Math.abs(s.t - 4.25) < 1e-3 && s.scrubbing));
  assert.equal(env.body.children.length, 0, '4 轮挂载/销毁后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮挂载/销毁后 window 监听须严格 +0');
  player.dispose();
});

test('TC-D177-TA-03: docs/plan 同步更新 + docs:check 0 断链/0 孤儿/0 盘符', () => {
  const roadmap = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'ROADMAP.md'), 'utf8');
  const nextPlans = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'NEXT_PLANS.md'), 'utf8');
  assert.ok(roadmap.includes('FtPlayInEditorSandbox') && roadmap.includes('FtTimelineSequencerPanel'));
  assert.ok(nextPlans.includes('FtPlayInEditorSandbox') && nextPlans.includes('FtTimelineSequencerPanel'));
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D177-TA-04: 行预算/0 innerHTML/0 旧深蓝/0 Emoji/0 裸 THREE/0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [['editor/FtPlayInEditorSandbox.js', 240], ['editor/FtTimelineSequencerPanel.js', 300], ['tests/Decision177PieSandboxAndTimelinePanel.test.mjs', 220]];
  const legacyBlueRe = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i, emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerHtmlToken = ['.', 'inner', 'HTML'].join('');
  for (const [rel, maxLines] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= maxLines, `${rel} 超出行预算 ${maxLines}L`);
    assert.equal(clean.includes(innerHtmlToken), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(emojiRe.test(raw), false); assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(driveRe.test(raw), false);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlueRe.test(raw), false, `${rel} 严禁旧深蓝色值`);
      assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d177-pie-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d177-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtPlayInEditorSandbox.js'), path.join(src, 'FTEngine', 'editor', 'FtPlayInEditorSandbox.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtTimelineSequencerPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtTimelineSequencerPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd177-ta', productName: 'FTEngine D177 TA', appIdentifier: 'com.feitu.d177ta', version: '0.26.0.0', semverVersion: '0.26.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
