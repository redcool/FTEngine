// Decision148EditorContextMenuAndAllInspector.test.mjs — 决策 #148 Wave 1 (T-20261230-006) 专项验收单测（<=360L）。
// 覆盖：全局右键禁默认(豁免输入框)、短按(<=5px) vs 飞行(>5px)、全 7 类实体大纲双击定位与 Inspector 全字段联动、删主光诚实零平行光、WebAG 滚动条、40px 顶栏/侧栏折叠/帮助弹窗与 --release 0 B 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_EDITOR_THEME_STYLE_ID, FT_WEBAG_SCROLLBAR_TOKENS, buildFtEditorThemeCss, injectFtEditorTheme,
  isTextEditableTarget, installGlobalContextMenuBlocker, buildStandardEntityMenuItems, createFtContextMenu,
  kelvinToRgb01, createFtInspectorPanel, createFtSceneOutlinerPanel,
} from '../editor/index.js';
import { deriveSky1EnvironmentFromMainLight } from '../foundation/atmosphere/index.js';
import { createFtShowcaseHelpModal } from '../examples/common/FtShowcaseHelpModal.js';
import { createFtShowcaseStageChrome } from '../examples/common/FtShowcaseStageChrome.js';
import { createFtShowcaseHost } from '../examples/common/FtShowcaseHost.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..'), TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
function createMiniDom({ pathname = '/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html', width = 1440, height = 860 } = {}) {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); },
      remove: (t, f) => m.get(t)?.delete(f),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((acc, s) => acc + s.size, 0),
    };
  };
  let docRef = null;
  function mkEl(tag) {
    const ls = mkLs(), classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false,
      isContentEditable: false, title: '', textContent: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { set cssText(v) { this._raw = v; }, get cssText() { return this._raw || ''; } },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => c && classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: (c) => classes.has(c),
      },
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, r) { c.remove?.(); c.parentNode = this; const i = this.children.indexOf(r); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      contains(t) { let cur = t; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 180, right: 240, bottom: 180 }),
      addEventListener: (t, fn) => ls.add(t, fn),
      removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, {
        type: t, target: ex.target || el, currentTarget: el,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.immediateStopped = true; },
        ...ex,
      }),
      listenerCount: () => ls.count(),
    };
    return el;
  }
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const head = mkEl('head'), body = mkEl('body'), docLs = mkLs(), winLs = mkLs(), storage = new Map();
  docRef = {
    head, body, documentElement: body, hidden: false, title: 'FTEngine D148 Test', activeElement: body,
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
    querySelector: (sel) => (sel === 'canvas' ? walk(body).find((n) => n.tagName === 'CANVAS') || null : null),
    addEventListener: (t, fn) => docLs.add(t, fn), removeEventListener: (t, fn) => docLs.remove(t, fn),
  };
  head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: width, innerHeight: height, devicePixelRatio: 1,
    location: { pathname, search: '' }, navigator: { gpu: {} },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn),
    trigger: (t, ex = {}) => winLs.emit(t, {
      type: t, target: ex.target || body,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.immediateStopped = true; },
      ...ex,
    }),
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, head, body, mkEl, walk };
}

test('TC-D148-01 [P0]: FtContextMenu 全局禁用浏览器右键(豁免输入框) + 短按(<=5px) vs 飞行(>5px) + 四边防溢 + 4 轮 +0/+0', async () => {
  const env = createMiniDom();
  const canvas = env.doc.createElement('canvas');
  const txtInp = Object.assign(env.doc.createElement('input'), { type: 'text' });
  const rngInp = Object.assign(env.doc.createElement('input'), { type: 'range' });
  const txtArea = env.doc.createElement('textarea');
  const richDiv = Object.assign(env.doc.createElement('div'), { isContentEditable: true });
  env.body.append(canvas, txtInp, rngInp, txtArea, richDiv);

  assert.equal(isTextEditableTarget(txtInp), true);
  assert.equal(isTextEditableTarget(txtArea), true);
  assert.equal(isTextEditableTarget(richDiv), true);
  assert.equal(isTextEditableTarget(rngInp), false);
  assert.equal(isTextEditableTarget(canvas), false);

  const blocker = installGlobalContextMenuBlocker({ windowObj: env.win, docObj: env.doc });
  assert.equal(Boolean(env.win.trigger('contextmenu', { target: canvas }).defaultPrevented), true);
  assert.equal(Boolean(env.win.trigger('contextmenu', { target: txtInp }).defaultPrevented), false);
  assert.equal(blocker.getBlockedCount(), 1);
  blocker.dispose();

  let clickedId = null;
  const ctx = createFtContextMenu({
    doc: env.doc, windowObj: env.win, parent: env.body, targetElement: canvas, dragThresholdPx: 5,
    resolveContextItems: async () => ({
      title: 'Lucy_Statue',
      items: buildStandardEntityMenuItems(
        { kind: 'mesh', id: 1, label: 'Lucy_Statue', position: [1, 2, 3], materialId: 0 },
        { onFocus: () => { clickedId = 'focus'; }, onSetGizmoMode: (m) => { clickedId = `gz:${m}`; }, onDelete: () => { clickedId = 'del'; } },
      ),
    }),
  });
  assert.equal(ctx.classifyGesture(3, 4), 'context_menu');
  assert.equal(ctx.classifyGesture(5.1, 0), 'camera_fly');

  // 右键拖拽 (>5px) 留给相机飞行，绝不弹窗
  canvas.trigger('pointerdown', { button: 2, clientX: 400, clientY: 300, target: canvas });
  env.win.trigger('pointermove', { button: 2, clientX: 418, clientY: 312, target: canvas });
  env.win.trigger('pointerup', { button: 2, clientX: 418, clientY: 312, target: canvas });
  await Promise.resolve();
  assert.equal(ctx.isOpen, false);

  // 右键短按 (<=5px) 在右下边缘弹窗并自动钳回四边安全区
  canvas.trigger('pointerdown', { button: 2, clientX: 1435, clientY: 852, target: canvas });
  env.win.trigger('pointermove', { button: 2, clientX: 1438, clientY: 854, target: canvas });
  env.win.trigger('pointerup', { button: 2, clientX: 1438, clientY: 854, target: canvas });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(ctx.isOpen, true);
  const leftPx = parseInt(ctx.menuElement.style.left, 10), topPx = parseInt(ctx.menuElement.style.top, 10);
  assert.ok(leftPx <= 1440 - 240 - 8 && topPx <= 860 - 180 - 8, `防四边溢出异常: ${leftPx},${topPx}`);

  env.walk(ctx.menuElement).find((n) => n.dataset?.ctxAction === 'focus').trigger('click');
  assert.equal(clickedId, 'focus'); assert.equal(ctx.isOpen, false);
  await ctx.openAt(200, 200);
  env.win.trigger('keydown', { code: 'Escape' });
  assert.equal(ctx.isOpen, false);
  ctx.dispose();

  const baseChildren = env.body.children.length;
  for (let i = 0; i < 4; i += 1) {
    const m = createFtContextMenu({ doc: env.doc, windowObj: env.win, parent: env.body, targetElement: canvas, resolveContextItems: () => [{ id: 'a', label: 'A' }] });
    await m.openAt(100, 100);
    m.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(canvas.listenerCount(), 0);
  assert.equal(env.body.children.length, baseChildren);
});

test('TC-D148-02 [P0]: 大纲全对象双击精确定位 + Inspector 全 7 类实体完整字段联动 + 删除主光诚实零默认平行光', () => {
  const env = createMiniDom();
  const state = {
    directionalLight: {
      id: 'main_sun', label: 'DirectionalLight (Main Sun)', enabled: true, position: [0, 26, -70], rotationDeg: [-24, 35, 0],
      elevationDeg: 24, azimuthDeg: 35, color: [1, 0.9, 0.8], temperatureK: 5500, intensity: 3.4, castShadow: true, shadowSoftness: 1.2,
    },
    lights: [
      { id: 0, type: 'point', label: 'PointLight_01', position: [2, 4, -8], intensity: 10, radius: 22, falloff: 5, castShadow: true },
      { id: 1, type: 'spot', label: 'SpotLight_02', position: [-3, 6, -10], rotationDeg: [-45, 0, 0], intensity: 16, radius: 36, falloff: 6, outerAngleDeg: 58, innerAngleDeg: 32, castShadow: true },
    ],
    audioSources: [{ id: 'aud_1', label: 'Wind_Loop', clipName: 'wind.ftaud', position: [-6, 10, -50], volume: 0.8, minDistance: 3, maxDistance: 48, loop: true, muted: false }],
    giVolumes: [{ id: 'gv_1', label: 'Alcove_GiVol', position: [0, 6, -60], boundsSize: [24, 14, 24], blendDistance: 6, priority: 10, enabled: true, skyVisibility: 0.2, sh16Intensity: 1.0, iblIntensity: 0.6 }],
    cameras: [{ id: 'main_cam', label: 'MainCamera', role: 'Game', position: [0, 5, 12], rotationDeg: [0, 0, 0], projection: 'perspective', fovDeg: 54, near: 0.25, far: 6000, previewActive: true }],
    objects: [{ id: 7, label: 'Lucy_Statue', category: 'Statue', materialId: 0, materialName: '大理石', position: [0, 1, -34], rotationDeg: [0, 0, 0], scale: [3, 3, 3] }],
    postEffects: {},
  };
  const mat0 = { id: 0, name: '大理石', albedo: [0.95, 0.93, 0.89], roughness: 0.28, metallic: 0.0, ao: 0.88, dust: 0.02, emissiveStr: 0 };
  const focused = [], audPatches = [];

  const inspector = createFtInspectorPanel({
    container: env.body, initiallyOpen: true, getMaterial: () => mat0,
    onMaterialChange: (_id, p) => Object.assign(mat0, p),
    onDirectionalLightChange: (_id, p) => Object.assign(state.directionalLight, p),
    onLightChange: (id, p) => Object.assign(state.lights[id], p),
    onCameraChange: (_id, p) => Object.assign(state.cameras[0], p),
    onAudioChange: (id, p) => audPatches.push([id, p]),
    onGiVolumeChange: (_id, p) => Object.assign(state.giVolumes[0], p),
    onFocusEntity: (e) => focused.push(`${e.kind}:${e.id}`),
    onDeleteEntity: (e) => { if (e.kind === 'directional_light') state.directionalLight = null; },
  });
  const outliner = createFtSceneOutlinerPanel({
    container: env.body, windowObj: env.win, initiallyOpen: true,
    getSceneSnapshot: () => state,
    onSelectNode: (node) => inspector.setSelection(node),
    onFocusNode: (node) => focused.push(`dbl:${node.kind}:${node.id}`),
    onAddEntity: (t) => { if (t === 'directional_light') state.directionalLight = { id: 'main_sun', label: 'DirectionalLight', enabled: true, elevationDeg: 30, intensity: 3.1 }; },
  });
  const findField = (k) => env.walk(inspector.rootElement).find((n) => n.dataset?.ftInspField === k);
  const findRow = (k) => env.walk(outliner.rootElement).find((n) => n.dataset?.outlinerKey === k);

  for (const [key, expectedFields] of [
    ['directional_light:main_sun', ['dirLight.enabled', 'dirLight.elevationDeg', 'dirLight.azimuthDeg', 'dirLight.temperatureK', 'dirLight.intensity', 'dirLight.castShadow', 'dirLight.shadowSoftness']],
    ['light:0', ['light.enabled', 'light.intensity', 'light.radius', 'light.falloff', 'light.castShadow']],
    ['light:1', ['light.intensity', 'light.falloff', 'light.outerAngleDeg', 'light.innerAngleDeg', 'light.castShadow']],
    ['audio:aud_1', ['audio.clipName', 'audio.volume', 'audio.minDistance', 'audio.maxDistance', 'audio.loop', 'audio.muted']],
    ['gi_volume:gv_1', ['giVolume.enabled', 'giVolume.blendDistance', 'giVolume.priority', 'giVolume.skyVisibility', 'giVolume.sh16Intensity', 'giVolume.iblIntensity']],
    ['camera:main_cam', ['camera.projection', 'camera.fovDeg', 'camera.near', 'camera.far', 'camera.previewActive']],
    ['mesh:7', ['mesh.roughness', 'mesh.metallic', 'mesh.ao', 'mesh.dust', 'mesh.emissiveStr', 'mesh.albedo']],
  ]) {
    const row = findRow(key);
    assert.ok(row, `大纲必须渲染节点 ${key}`);
    row.trigger('click');
    for (const fk of expectedFields) assert.ok(findField(fk), `选中 ${key} 后 Inspector 必须包含字段 ${fk}`);
    row.trigger('dblclick');
  }
  assert.deepEqual(focused, ['dbl:directional_light:main_sun', 'dbl:light:0', 'dbl:light:1', 'dbl:audio:aud_1', 'dbl:gi_volume:gv_1', 'dbl:camera:main_cam', 'dbl:mesh:7']);
  assert.ok(kelvinToRgb01(3200)[0] > kelvinToRgb01(3200)[2] && kelvinToRgb01(8500)[2] >= kelvinToRgb01(8500)[0]);

  findRow('audio:aud_1').trigger('click');
  findField('audio.volume').value = '0.45'; findField('audio.volume').trigger('input');
  env.walk(inspector.rootElement).find((n) => n.dataset?.ftInspAction === 'preview_audio').trigger('click');
  assert.equal(audPatches.some(([, p]) => p.volume === 0.45), true);
  assert.equal(audPatches.some(([, p]) => p.triggerPreview === true), true);

  findRow('gi_volume:gv_1').trigger('click');
  findField('giVolume.skyVisibility').value = '0.08'; findField('giVolume.skyVisibility').trigger('input');
  assert.equal(state.giVolumes[0].skyVisibility, 0.08);
  findRow('mesh:7').trigger('click');
  findField('mesh.roughness').value = '0.12'; findField('mesh.roughness').trigger('input');
  assert.equal(mat0.roughness, 0.12);

  // 决策 #192：Inspector 已移除冗余聚焦/删除钮（保留快捷键与大纲右键删除）；删除 DirectionalLight -> 零默认主平行光，大纲出现 +主光 按钮可一键恢复
  findRow('directional_light:main_sun').trigger('click');
  assert.equal(env.walk(inspector.rootElement).find((n) => n.dataset?.ftInspAction === 'delete'), undefined);
  assert.equal(env.walk(inspector.rootElement).find((n) => n.dataset?.ftInspAction === 'focus'), undefined);
  state.directionalLight = null;
  inspector.setSelection({ kind: 'directional_light_missing', id: 'no_main_light', label: '无主方向光' });
  outliner.refresh();
  assert.equal(state.directionalLight, null);
  const darkEnv = deriveSky1EnvironmentFromMainLight({ enabled: false, intensity: 0 });
  assert.equal(darkEnv.mainLightEnabled, false);
  assert.deepEqual(darkEnv.sunColor, [0, 0, 0]);
  const addSunBtn = env.walk(outliner.rootElement).find((n) => n.dataset?.outlinerAdd === 'directional_light');
  assert.ok(addSunBtn);
  addSunBtn.trigger('click');
  assert.equal(Boolean(state.directionalLight?.enabled), true);
  outliner.dispose(); inspector.dispose();
});

test('TC-D148-03 [P0]: FtEditorTheme WebAG 滚动条 + 40px 纤细顶栏/一键侧栏折叠 + FtShowcaseHelpModal 与 Host 4 轮 +0/+0', () => {
  const env = createMiniDom();
  const css = buildFtEditorThemeCss();
  assert.match(css, /scrollbar-width:\s*thin/);
  assert.ok(css.includes(`scrollbar-color: ${FT_WEBAG_SCROLLBAR_TOKENS.thumbBg} ${FT_WEBAG_SCROLLBAR_TOKENS.trackBg}`));
  assert.ok(css.includes('width: 10px') && css.includes(FT_WEBAG_SCROLLBAR_TOKENS.thumbHoverBg) && css.includes(FT_WEBAG_SCROLLBAR_TOKENS.thumbActiveBg));
  assert.equal(injectFtEditorTheme(env.doc), injectFtEditorTheme(env.doc));
  assert.equal(injectFtEditorTheme(env.doc).id, FT_EDITOR_THEME_STYLE_ID);

  const appRoot = env.doc.createElement('div'), mainArea = env.doc.createElement('main');
  appRoot.appendChild(mainArea); env.body.appendChild(appRoot);
  let reloaded = 0;
  const chrome = createFtShowcaseStageChrome({ doc: env.doc, windowObj: env.win, appRoot, mountTarget: mainArea, onReload: () => { reloaded += 1; } });
  const toggleBtn = env.walk(chrome.getElement()).find((n) => n.dataset?.ftSidebarToggle === '1');
  assert.match(toggleBtn.textContent, /收起列表/);
  toggleBtn.trigger('click');
  assert.equal(chrome.isSidebarCollapsed(), true);
  assert.equal(appRoot.classList.contains('sidebar-collapsed'), true);
  assert.match(toggleBtn.textContent, /展开列表/);
  chrome.setActiveFeature({ id: 'vm', domainIndex: '01', badge: 'FT-VM', title: 'FT-VM 扫描台', summary: '测试' });
  chrome.updateDemoFps({ fps: 60, gpuMs: 1.42, thermalPacing: 'vsync_60' });
  assert.match(env.walk(chrome.getElement()).find((n) => n.dataset?.ftHwCapsule === '1').textContent, /60 FPS · 1\.42ms \(60Hz护温\)/);
  env.walk(chrome.getElement()).find((n) => n.id === 'btn-reload').trigger('click');
  assert.equal(reloaded, 1);
  chrome.dispose();

  const help = createFtShowcaseHelpModal({ doc: env.doc, windowObj: env.win, parent: env.body });
  help.getButtonElement().trigger('click');
  assert.equal(help.isOpen(), true);
  env.win.trigger('keydown', { code: 'Escape' });
  assert.equal(help.isOpen(), false);
  help.dispose();

  const canvas = env.doc.createElement('canvas');
  while (env.body.firstChild) env.body.removeChild(env.body.firstChild);
  env.body.appendChild(canvas);
  for (let r = 0; r < 4; r += 1) {
    let shortPress = 0;
    const host = createFtShowcaseHost({
      canvas, windowObj: env.win, docObj: env.doc, container: env.body,
      cameraMode: 'native', pickingMode: 'disabled', autoStart: false,
      onContextShortPress: () => { shortPress += 1; },
    });
    assert.equal(Boolean(env.win.trigger('contextmenu', { target: canvas }).defaultPrevented), true);
    env.win.trigger('pointerdown', { button: 2, clientX: 80, clientY: 80, target: canvas });
    env.win.trigger('pointerup', { button: 2, clientX: 82, clientY: 81, target: canvas });
    assert.equal(shortPress, 1);
    host.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(canvas.listenerCount(), 0);
  assert.equal(env.body.children.length, 1);
});

test('TC-D148-04 [P0]: editor/* 新模块 --release 0 B 物理剥离 + 展示台零遮挡结构与代码卫生红线门禁', async () => {
  const showcaseSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'showcase.html'), 'utf8');
  assert.equal(showcaseSrc.includes('btn-popout'), false);
  assert.equal(showcaseSrc.includes('top-restore-tab'), false);
  assert.equal(showcaseSrc.includes('FtShowcaseStageChrome') && showcaseSrc.includes('FtShowcaseHelpModal'), true);

  const budgets = [
    ['editor/FtEditorTheme.js', 200], ['editor/FtContextMenu.js', 280], ['editor/FtInspectorEntityViews.js', 320],
    ['editor/FtInspectorPanel.js', 360], ['editor/FtSceneOutlinerPanel.js', 360], ['editor/FtHierarchyTreePanel.js', 270],
    ['examples/common/FtShowcaseHelpModal.js', 220], ['examples/common/FtShowcaseStageChrome.js', 220],
    ['examples/common/FtShowcaseControlBar.js', 240], ['examples/common/FtShowcaseHost.js', 320],
    ['examples/showcase.html', 360], ['tests/Decision148EditorContextMenuAndAllInspector.test.mjs', 360],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:file:\/\/\/[A-Za-z]:|(?:^|[\s"'`(,=])[A-Za-z]:[/\\])/;
  const badHtmlProp = new RegExp('\\.' + 'inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/);
    assert.ok(lines.length <= cap, `${rel} 行数 ${lines.length}L 超出预算 ${cap}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) assert.doesNotMatch(src, badHtmlProp, `${rel} 严禁使用 inner-HTML`);
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d148-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d148-release');\n");
    for (const f of ['FtEditorTheme.js', 'FtContextMenu.js', 'FtInspectorEntityViews.js', 'FtInspectorPanel.js', 'FtSceneOutlinerPanel.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd148-editor-strip-check', productName: 'FTEngine D148 Audit', appIdentifier: 'com.feitu.d148audit',
        version: '0.12.2.0', semverVersion: '0.12.2', commercialMode: 'no-commercial', entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/* 全部新模块');
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
