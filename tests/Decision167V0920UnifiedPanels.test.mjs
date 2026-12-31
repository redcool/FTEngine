// Decision167V0920UnifiedPanels.test.mjs — 决策 #167 Wave 1：v0920 #hud 与 Statistics 统一 32px UE5 窗头 [▾][↺][×]、0 Emoji、0 折行、3D Clustered 遥测单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountV0920HudControlFrame } from '../examples/v0920-helper/V0920HudControlFrame.js';
import {
  createV0920StatisticsPanel,
  formatClusteredLightTelemetry,
  syncSteadyThermalStatusBar,
} from '../examples/v0920-helper/V0920StatisticsPanel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const HUD_FRAME_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920HudControlFrame.js');
const STATS_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920StatisticsPanel.js');
const SELF_PATH = fileURLToPath(import.meta.url);

function createMockDom() {
  const byId = new Map();
  const makeEl = (tag) => {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      _id: '',
      get id() { return this._id; },
      set id(v) { if (this._id) byId.delete(this._id); this._id = String(v || ''); if (this._id) byId.set(this._id, this); },
      className: '', textContent: '', title: '', type: '',
      style: {}, dataset: {}, children: [], parentNode: null,
      get firstChild() { return this.children[0] || null; },
      classList: {
        add(c) { classes.add(c); }, remove(c) { classes.delete(c); },
        toggle(c, f) { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = el; el.children.push(c); return c; },
      insertBefore(c, ref) {
        if (c.parentNode) c.parentNode.removeChild(c);
        c.parentNode = el;
        const i = el.children.indexOf(ref);
        if (i >= 0) el.children.splice(i, 0, c); else el.children.push(c);
        return c;
      },
      removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c; },
      append(...nodes) { for (const n of nodes) el.appendChild(n); },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatchEvent(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
      listenerCount() { let n = 0; for (const s of listeners.values()) n += s.size; return n; },
      querySelector(sel) {
        const stack = [...el.children];
        while (stack.length > 0) {
          const cur = stack.shift();
          if (sel.startsWith('#') && cur.id === sel.slice(1)) return cur;
          if (sel.startsWith('.') && (cur.className.split(/\s+/).includes(sel.slice(1)) || cur.classList.contains(sel.slice(1)))) return cur;
          if (cur.tagName.toLowerCase() === sel.toLowerCase()) return cur;
          stack.push(...cur.children);
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = []; const stack = [...el.children];
        while (stack.length > 0) {
          const cur = stack.shift();
          const m = sel.match(/^\[data-([a-z0-9-]+)="([^"]+)"\]$/i);
          if (m) {
            const camel = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (cur.dataset?.[camel] === m[2] || cur.getAttribute(`data-${m[1]}`) === m[2]) out.push(cur);
          } else if (cur.tagName.toLowerCase() === sel.toLowerCase()) out.push(cur);
          stack.push(...cur.children);
        }
        return out;
      },
    };
    return el;
  };
  const winListeners = new Map();
  const win = {
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatchKey(code) { for (const fn of [...(winListeners.get('keydown') || [])]) fn({ code, target: { tagName: 'DIV' }, preventDefault() {} }); },
    listenerCount() { let n = 0; for (const s of winListeners.values()) n += s.size; return n; },
  };
  const head = makeEl('head'); const body = makeEl('body');
  const doc = { head, body, createElement: makeEl, getElementById: (id) => byId.get(id) || null };
  return { doc, win };
}

test('D167-C1: V0920HudControlFrame 标准 32px 窗头 [▾][↺][×]、热键 H、折叠/重置/隐藏与 4 轮 +0/+0', () => {
  const { doc, win } = createMockDom();
  for (let r = 0; r < 4; r += 1) {
    const hud = doc.createElement('div'); hud.id = 'hud';
    const h1 = doc.createElement('h1'); const badge = doc.createElement('span'); badge.id = 'st-badge'; badge.textContent = 'WebGPU';
    h1.appendChild(badge);
    const body = doc.createElement('div'); body.className = 'hud-body';
    hud.append(h1, body); doc.body.appendChild(hud);

    const frame = mountV0920HudControlFrame({ hudEl: hud, doc, windowObj: win });
    assert.equal(hud.dataset.ftPanelFrame, '1');
    assert.ok(frame.headerEl);
    const btns = frame.headerEl.querySelectorAll('button');
    assert.deepEqual(btns.map((b) => b.textContent), ['▾', '↺', '×'], '窗头右侧按钮顺序必须固定为 [▾][↺][×]');
    assert.equal(btns[0].id, 'btn-collapse');

    // 折叠 -> 展开 -> 重置 -> 隐藏 -> 热键 H 重新呼出
    btns[0].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(frame.isCollapsed, true); assert.equal(btns[0].textContent, '▸');
    btns[1].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(frame.isCollapsed, false); assert.equal(hud.style.left, '12px'); assert.equal(hud.style.top, '46px');
    btns[2].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(frame.isVisible, false); assert.equal(hud.classList.contains('hidden'), true);
    win.dispatchKey('KeyH');
    assert.equal(frame.isVisible, true); assert.equal(hud.classList.contains('hidden'), false);

    frame.dispose();
    hud.remove();
    assert.equal(win.listenerCount(), 0, `第 ${r + 1} 轮 dispose 后 window 监听须严格 +0`);
    assert.equal(doc.body.children.length, 0, `第 ${r + 1} 轮 dispose 后 body DOM 须严格 +0`);
  }
});

test('D167-C2: V0920StatisticsPanel 废除中文「收起」改 32px [▾][↺][×]、3D Clustered 遥测与 4 轮 +0/+0', () => {
  const { doc } = createMockDom();
  assert.equal(formatClusteredLightTelemetry({ mode: '3d_clustered', gridDims: [32, 18, 24], vramBytes: 884736 }), '3D Clustered 32×18×24 (864 KB)');
  assert.equal(formatClusteredLightTelemetry(null), '2D Tile (兼容)');

  for (let r = 0; r < 4; r += 1) {
    const panel = createV0920StatisticsPanel({ doc, parent: doc.body, initiallyOpen: true });
    assert.equal(panel.rootElement.dataset.ftPanelFrame, '1');
    const btns = panel.rootElement.querySelectorAll('button');
    assert.deepEqual(btns.map((b) => b.textContent), ['▾', '↺', '×'], 'Statistics 窗头必须固定 [▾][↺][×] 且无中文收起钮');
    assert.ok(!btns.some((b) => b.textContent.includes('收起')));

    panel.updateMetrics({ clusteredLightStats: { mode: '3d_clustered', gridDims: [32, 18, 24], clusterCount: 13824, vramBytes: 884736 } });
    assert.equal(doc.getElementById('st-clustered').textContent, '3D Clustered 32×18×24 (864 KB)');

    btns[0].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(panel.isCollapsed, true);
    btns[1].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(panel.isCollapsed, false);
    btns[2].dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(panel.isOpen, false);

    panel.dispose();
    assert.equal(doc.body.children.length, 0);
  }

  const bar = { style: {}, dataset: {}, textContent: '' };
  syncSteadyThermalStatusBar(bar, { pacingMode: 'vsync_60', hwGpuMs: 2.0, frameMs: 16.67 });
  assert.ok(bar.style.color.includes('var(--ft-'), '护温状态条必须消费 FtUiTokens 变量实现三主题同步');
});

test('D167-C1/C3/C4: v0920 #hud 零彩色 Emoji、单行分段布局、零旧孤岛色值与代码卫生红线', () => {
  const html = fs.readFileSync(V0920_PATH, 'utf8');
  const hudStart = html.indexOf('<div id="hud">');
  const scriptStart = html.indexOf('<script type="module">');
  assert.ok(hudStart > 0 && scriptStart > hudStart);
  const hudHtml = html.slice(hudStart, scriptStart);

  // 严禁任何彩色 Emoji 或 ⚙ 齿轮符号残留于 #hud
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRe.test(hudHtml), false, `#hud 不得残留彩色 Emoji: ${hudHtml.match(emojiRe)?.[0] || ''}`);
  assert.ok(hudHtml.includes('class="seg-group"'), '#hud 必须采用单行等分分段 .seg-group 根治折行怪按钮');
  assert.ok(hudHtml.includes('class="ctrl-row-inline"'), '#hud SkyLUT 行必须使用单行 .ctrl-row-inline');
  assert.ok(!hudHtml.includes('rgba(15,23,42'), '#hud 图例不得残留旧深蓝硬编码 rgba(15,23,42)');
  assert.ok(html.includes('mountV0920HudControlFrame'), 'v0920 必须接入 mountV0920HudControlFrame');
  assert.ok(html.includes('clusteredLightStats: st.clusteredLightStats'), 'v0920 必须透传 clusteredLightStats 给 Statistics');

  const budgets = [[HUD_FRAME_PATH, 200], [STATS_PATH, 240], [SELF_PATH, 220]];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  const forbiddenBlueRe = /#(?:111829|090e1a|0b111e|0f172a|4b77f5|a78bfa)\b/i;
  for (const [fp, maxL] of budgets) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${path.basename(fp)} 行数超出 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${path.basename(fp)} 含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${path.basename(fp)} 严禁动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${path.basename(fp)} 不得含盘符`);
    if (fp !== SELF_PATH) assert.equal(forbiddenBlueRe.test(src), false, `${path.basename(fp)} 不得含旧孤岛深蓝/紫`);
  }
});
