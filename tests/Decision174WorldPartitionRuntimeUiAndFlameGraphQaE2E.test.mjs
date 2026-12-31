// Decision174WorldPartitionRuntimeUiAndFlameGraphQaE2E.test.mjs — 决策 #174 Wave 2 红军终验与双支 1440×810 H.264 MP4 录屏（<=360L）。
// 覆盖：1) world/ui/profiler 根导出(0静态引editor/build-deploy) + --release 保 ui/world/profiler 且 0 B 剥离 editor/build-deploy/docs；
//       2) 隔离无锁 Chromium 实录 500 血条零 DOM 抖动+手柄焦点导航 + 64 细胞流式(滞回/预取/IDB二开命中)+Chrome Trace 火焰图与 5 平台预算报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import * as RootApi from '../index.js';
import * as BuildDeployApi from '../build-deploy/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd174-verify');
function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d174-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(tmpDir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

test('D174-QA-01: 三域根导出(0引editor/build-deploy) + 卫生/4轮+0/+0 + --release 保运行期且 0 B 剥离开发期', async () => {
  const idxSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(!/from\s+['"]\.\/editor/i.test(idxSrc), 'FTEngine/index.js 严禁静态导入 editor/');
  assert.ok(!/from\s+['"]\.\/build-deploy/i.test(idxSrc), 'FTEngine/index.js 严禁静态导入 build-deploy/');
  assert.equal('auditAssetCompressionAndBudget' in RootApi, false, 'build-deploy 发包工具严禁泄漏至 FTEngine/index.js');
  assert.equal(typeof BuildDeployApi.auditAcrossAllFivePlatforms, 'function');

  for (const sym of [
    'FT_PARTITION_CELL_STATES', 'createFtWorldPartitionStreamer', 'FT_POOL_OVERFLOW_POLICIES', 'createFtRuntimeObjectPool', 'createFtRuntimeObjectPoolRegistry', 'FtRuntimeObjectPoolRegistry',
    'FT_FOCUS_DIRECTIONS', 'computeSpatialCandidateScore', 'createFtGamepadSpatialFocusNavigator', 'FT_HUD_BADGE_CODES', 'createFtWorldSpaceHudCanvasBatcher',
    'createFtRuntimeMinimapWidget', 'createFtRuntimeInventoryGridWidget', 'createFtRuntimeQuestTrackerWidget', 'FT_FLAME_PROCESS_IDS', 'FT_FLAME_CPU_THREADS', 'FT_FLAME_GPU_THREADS', 'createFtCpuGpuFlameGraphExporter',
  ]) assert.ok(sym in RootApi, `FTEngine/index.js 缺少根导出: ${sym}`);
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  for (const sub of ['./world/partition-streamer', './world/object-pool', './ui/spatial-focus', './ui/hud-batcher', './ui/hud-widgets', './profiler/flame-graph', './build-deploy/budget-advisor']) assert.ok(pkg.exports[sub], `exports 缺少 ${sub}`);
  for (const rel of ['world/FtWorldPartitionStreamer.js', 'world/FtRuntimeObjectPool.js', 'ui/FtGamepadSpatialFocusNavigator.js', 'ui/FtWorldSpaceHudCanvasBatcher.js', 'ui/FtRuntimeGameHudWidgets.js', 'profiler/FtCpuGpuFlameGraphExporter.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 严禁 .innerHTML`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/(?<![a-zA-Z])[A-Za-z]:[\\/]/.test(src), false, `${rel} 严禁盘符`);
    if (!rel.startsWith('build-deploy/')) assert.equal(/from\s+['"][^'"]*(?:editor|build-deploy)\//i.test(src), false, `${rel} 严禁导入 editor/build-deploy`);
  }
  for (let r = 0; r < 4; r += 1) {
    const st = RootApi.createFtWorldPartitionStreamer({ cellSizeM: 128, minCellX: 0, maxCellX: 7, minCellZ: 0, maxCellZ: 7 });
    st.update({ position: [NaN, 0, Infinity], velocity: [NaN, 0, 0] });
    const reg = RootApi.createFtRuntimeObjectPoolRegistry();
    reg.registerPool('fx', { create: (i) => ({ id: i }), initialCapacity: 4, maxCapacity: 8 });
    const item = reg.acquire('fx'); assert.equal(reg.release('fx', item), true); assert.equal(reg.release('fx', item), false);
    const nav = RootApi.createFtGamepadSpatialFocusNavigator(); nav.registerFocusable({ id: 'a', rect: { x: 0, y: 0, width: 40, height: 40 } });
    const fg = RootApi.createFtCpuGpuFlameGraphExporter({ capacity: 64 }); fg.recordCpuSpan({ name: 'Tick', startUs: 0, durationUs: 500 });
    assert.ok(JSON.parse(fg.exportChromeTraceJson()).traceEvents.length >= 3);
    st.dispose(); reg.disposeAll(); nav.dispose(); fg.dispose();
  }

  // 跨仓 ReleaseBundleAuditor：--release 保留 ui/world/profiler 同时 0 B 物理剥离 editor/ + build-deploy/ + docs/
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d174-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    for (const d of ['FTEngine/docs/plan', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/ui', 'FTEngine/world', 'FTEngine/profiler']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtWorldSpaceHudCanvasBatcher } from './FTEngine/ui/FtWorldSpaceHudCanvasBatcher.js'; import { createFtWorldPartitionStreamer } from './FTEngine/world/FtWorldPartitionStreamer.js'; console.log(typeof createFtWorldSpaceHudCanvasBatcher, typeof createFtWorldPartitionStreamer);\n");
    for (const f of ['docs/plan/ROADMAP.md', 'editor/FtAiAndAnimDebugPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js', 'ui/FtWorldSpaceHudCanvasBatcher.js', 'world/FtWorldPartitionStreamer.js', 'profiler/FtCpuGpuFlameGraphExporter.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd174-qa', productName: 'FTEngine D174', appIdentifier: 'com.feitu.d174qa', version: '0.23.0.0', semverVersion: '0.23.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(out, 'FTEngine', rm)), false);
    for (const keep of ['ui/FtWorldSpaceHudCanvasBatcher.js', 'world/FtWorldPartitionStreamer.js', 'profiler/FtCpuGpuFlameGraphExporter.js']) assert.equal(fs.existsSync(path.join(out, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D174-QA-02: 隔离无锁 Chromium 实录 500 血条+手柄焦点与 64 细胞流式+IDB+火焰图/5平台预算双支 MP4 + 3 高清图', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d174-chrome-'));
  let srv = null, chrome = null, cdp = null;
  try {
    srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
    await waitHttpOk(`http://127.0.0.1:${srvPort}/__ft_health`, 15000);
    chrome = spawn(browserExe, [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check', '--headless=new', '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank'], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 20000));
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitRaf = (n = 2) => cdp.eval(`new Promise((r)=>{let k=${n};const t=()=>(--k<=0?r(1):requestAnimationFrame(t));requestAnimationFrame(t);})`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/index.html` });
    await waitMs(400);

    // ═══ 阶段 1：500 血条零 DOM 抖动 Canvas 批绘 + 暴击/治疗飘字 + 安全区三件套 + 手柄/键盘 2D 空间焦点 ═══
    const hudBoot = await cdp.eval(`(async () => {
      const uiMod = await import('/ui/index.js');
      document.body.replaceChildren();
      Object.assign(document.body.style, { margin: '0', padding: '0', overflow: 'hidden', background: '#111214', color: '#DED9CE', fontFamily: 'system-ui,"Microsoft YaHei",sans-serif' });

      const bg = Object.assign(document.createElement('canvas'), { width: 1440, height: 810 });
      Object.assign(bg.style, { position: 'fixed', inset: '0', width: '1440px', height: '810px', zIndex: '1' });
      const banner = document.createElement('div');
      Object.assign(banner.style, { position: 'fixed', left: '50%', top: '12px', transform: 'translateX(-50%)', zIndex: '40', padding: '5px 14px', borderRadius: '99px', background: 'rgba(23,25,28,0.92)', border: '1px solid rgba(196,155,92,0.45)', font: '600 12px ui-monospace,Consolas,monospace', color: '#DED9CE' });
      document.body.append(bg, banner);

      // 4 轮 HUD 套件挂载/卸载 +0/+0 验证
      const baseKids = document.body.children.length;
      for (let r = 0; r < 4; r += 1) {
        const b = uiMod.createFtWorldSpaceHudCanvasBatcher({ container: document.body, doc: document, maxBars: 512 });
        const m = uiMod.createFtRuntimeMinimapWidget({ container: document.body, doc: document });
        const q = uiMod.createFtRuntimeQuestTrackerWidget({ container: document.body, doc: document });
        const inv = uiMod.createFtRuntimeInventoryGridWidget({ container: document.body, doc: document, columns: 5, rows: 3 });
        b.dispose(); m.dispose(); q.dispose(); inv.dispose();
      }
      const hudDomLeak = document.body.children.length - baseKids;

      const safeOpts = { viewportWidth: 1440, viewportHeight: 810, safeInsetTop: 12, safeInsetBottom: 12, safeInsetLeft: 12, safeInsetRight: 12 };
      const batcher = uiMod.createFtWorldSpaceHudCanvasBatcher({ container: document.body, doc: document, maxBars: 512, maxFloatingTexts: 256, fadeStartMeters: 42, fadeEndMeters: 92 });
      const minimap = uiMod.createFtRuntimeMinimapWidget({ container: document.body, doc: document, safeAreaOptions: safeOpts });
      const quests = uiMod.createFtRuntimeQuestTrackerWidget({ container: document.body, doc: document, safeAreaOptions: safeOpts });
      const usedLog = [];
      const inventory = uiMod.createFtRuntimeInventoryGridWidget({ container: document.body, doc: document, columns: 5, rows: 3, safeAreaOptions: safeOpts, onUse: (e) => usedLog.push(e.slotIndex) });
      inventory.navigator.attachKeyboard(window);

      inventory.setItems([
        { id: 'blade', name: '苍穹战刃', qty: 1, rarity: 'legend' }, { id: 'core', name: '聚变核心', qty: 4, rarity: 'epic' },
        { id: 'med', name: '纳米针剂', qty: 12, rarity: 'rare' }, { id: 'cell', name: '高能电池', qty: 28, rarity: 'common' },
        { id: 'shield', name: '脉冲护盾', qty: 2, rarity: 'epic' }, { id: 'ammo', name: '穿甲弹匣', qty: 64, rarity: 'common' },
        { id: 'chip', name: '火控芯片', qty: 3, rarity: 'rare' }, { id: 'relic', name: '敦煌残卷', qty: 1, rarity: 'legend' },
        { id: 'gren', name: '震荡手雷', qty: 6, rarity: 'rare' }, { id: 'kit', name: '工程工具', qty: 2, rarity: 'common' },
      ]);
      quests.setQuests([
        { title: '主线 · 守卫红岩前哨', distanceMeters: 48, objectives: [{ label: '击溃突袭小队', current: 18, target: 24 }, { label: '启动防御信标', current: 1, target: 1, completed: true }] },
        { title: '支线 · 回收星舰黑匣子', distanceMeters: 126, objectives: [{ label: '扫描沙暴残骸', current: 2, target: 3 }] },
      ]);

      // 构造简单透视 ViewProj 矩阵与 500 个 3D 战场实体
      const entities = [];
      for (let i = 0; i < 500; i += 1) {
        const col = i % 25, row = Math.floor(i / 25);
        entities.push({ x: (col - 12) * 1.9, y: 0, z: -8 - row * 2.1, hp: 0.25 + ((i * 37) % 75) / 100, sh: i % 3 === 0 ? 0.65 : 0, isEnemy: i % 5 !== 0, isBoss: i === 12 || i === 37, badge: i % 6 });
      }
      function buildVp(camX, camY, camZ) {
        const f = 1.65, asp = 1440 / 810, n = 0.5, far = 200;
        const a = f / asp, c = -(far + n) / (far - n), d = -(2 * far * n) / (far - n);
        return new Float32Array([a, 0, 0, 0, 0, f, 0, 0, 0, 0, c, -1, -a * camX, -f * camY, -c * camZ + d, camZ]);
      }

      let tick = 0;
      function stepHud({ gpDir = null, confirm = false } = {}) {
        tick += 1;
        const camX = Math.sin(tick * 0.14) * 3.5, camY = 5.4, camZ = 6.5;
        const bctx = bg.getContext('2d');
        const grad = bctx.createLinearGradient(0, 0, 0, 810);
        grad.addColorStop(0, '#161b22'); grad.addColorStop(0.55, '#1b1d20'); grad.addColorStop(1, '#121316');
        bctx.fillStyle = grad; bctx.fillRect(0, 0, 1440, 810);
        bctx.strokeStyle = 'rgba(222,217,206,0.06)'; bctx.lineWidth = 1;
        for (let x = 0; x < 1440; x += 48) { bctx.beginPath(); bctx.moveTo(x, 0); bctx.lineTo(x, 810); bctx.stroke(); }
        for (let y = 0; y < 810; y += 48) { bctx.beginPath(); bctx.moveTo(0, y); bctx.lineTo(1440, y); bctx.stroke(); }

        for (let i = 0; i < 500; i += 1) {
          const e = entities[i];
          const wx = e.x + Math.sin(tick * 0.18 + i * 0.2) * 0.25;
          batcher.setBar(i, { x: wx, y: e.y, z: e.z, headHeight: e.isBoss ? 2.8 : 1.9, hpRatio: Math.max(0.08, e.hp - (tick % 10) * 0.01), shieldRatio: e.sh, isEnemy: e.isEnemy, isBoss: e.isBoss, badgeCode: e.badge });
        }
        for (let k = 0; k < 5; k += 1) {
          const e = entities[(tick * 13 + k * 29) % 200];
          batcher.spawnFloatingText({ x: e.x, y: 2.3, z: e.z, value: k === 0 ? 1840 : (k === 1 ? 320 : 245 + k * 40), isCrit: k === 0, isHeal: k === 1, vx: (k - 2) * 0.5, vy: 3.1 });
        }
        const st = batcher.renderFrame({ viewProjMatrix: buildVp(camX, camY, camZ), cameraPos: [camX, camY, camZ], viewportWidth: 1440, viewportHeight: 810, dpr: 1, dt: 0.045 });
        minimap.update({ playerX: camX * 2, playerZ: -20, playerYawRad: Math.sin(tick * 0.15) * 0.5, markers: [{ x: 14, z: -32, kind: 'quest' }, { x: -12, z: -26, kind: 'enemy' }, { x: 8, z: -15, kind: 'ally' }, { x: 22, z: -28, kind: 'enemy' }] });
        if (gpDir) inventory.navigator.consumeGamepadAxes({ dpadRight: gpDir === 'right', dpadDown: gpDir === 'down', dpadLeft: gpDir === 'left', dpadUp: gpDir === 'up', confirmPressed: confirm, nowMs: tick * 320 });
        else if (confirm) inventory.navigator.confirm();
        const focusId = inventory.navigator.getFocusedId();
        banner.textContent = 'RUNTIME UI 500 BARS · drawn=' + st.drawnBars + '/500 · texts=' + st.drawnTexts + ' · ' + st.frameMs.toFixed(2) + 'ms · domWrites=' + st.domWritesInFrame + ' · focus=' + focusId;
        return { stats: st, focusId, usedCount: usedLog.length };
      }

      window.__D174_HUD__ = {
        step: stepHud,
        getRects: () => ({ mm: minimap.root.getBoundingClientRect().toJSON(), q: quests.root.getBoundingClientRect().toJSON(), inv: inventory.root.getBoundingClientRect().toJSON(), zMin: Math.min(Number(getComputedStyle(minimap.root).zIndex) || 0, Number(getComputedStyle(quests.root).zIndex) || 0, Number(getComputedStyle(inventory.root).zIndex) || 0) }),
        disposeAll: () => { batcher.dispose(); minimap.dispose(); quests.dispose(); inventory.dispose(); },
      };
      for (let w = 0; w < 4; w += 1) stepHud({});
      return { hudDomLeak, ok: true };
    })()`);
    assert.equal(hudBoot.ok, true);
    assert.equal(hudBoot.hudDomLeak, 0, '4 轮 HUD 套件挂载/销毁必须严格 +0/+0 DOM');

    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    const navSeq = [null, 'right', 'right', 'down', 'right', 'down', 'left', 'up', 'right'];
    let lastHud = null, cover1 = null;
    for (let i = 0; i < navSeq.length; i += 1) {
      lastHud = await cdp.eval(`window.__D174_HUD__.step({ gpDir: ${JSON.stringify(navSeq[i])}, confirm: ${i === 4 || i === 7} })`);
      await waitRaf(1); const fr = await p1(2);
      assert.equal(lastHud.stats.domWritesInFrame, 0, 'Canvas 批绘每帧 DOM 写入必须严格为 0');
      assert.ok(lastHud.stats.drawnBars >= 180 && lastHud.stats.drawnTexts >= 3, `血条与飘字必须真绘制: ${JSON.stringify(lastHud.stats)}`);
      if (i === 5) cover1 = fr;
    }
    assert.ok(lastHud.usedCount >= 2, '手柄 A 确认键须触发背包格使用回调');
    const hr = await cdp.eval(`window.__D174_HUD__.getRects()`);
    const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    assert.ok(hr.zMin >= 30, `运行时 HUD 卡片 z-index 必须高于批绘 Canvas(24)，实测 ${hr.zMin}`);
    assert.equal(overlap(hr.mm, hr.q) + overlap(hr.mm, hr.inv) + overlap(hr.q, hr.inv), 0, `安全区 HUD 三件套不得重叠: ${JSON.stringify(hr)}`);
    await cdp.eval(`window.__D174_HUD__.disposeAll()`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_runtime_ui_500_bars_and_gamepad_focus.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_runtime_ui_500_bars_floating_damage_and_gamepad_focus.mp4'), 6);

    // ═══ 阶段 2：64 细胞大世界流式(15.36m滞回/前向预取/真浏览器IndexedDB二开命中) + Chrome Trace 火焰图 + 5 平台资源预算 ═══
    const wpBoot = await cdp.eval(`(async () => {
      const [worldMod, profMod, bdMod] = await Promise.all([import('/world/index.js'), import('/profiler/index.js'), import('/build-deploy/index.js')]);
      document.body.replaceChildren();
      Object.assign(document.body.style, { margin: '0', padding: '0', overflow: 'hidden', background: '#111214', color: '#DED9CE', fontFamily: 'system-ui,"Microsoft YaHei",sans-serif' });
      const canvas = Object.assign(document.createElement('canvas'), { width: 1440, height: 810 });
      Object.assign(canvas.style, { position: 'fixed', inset: '0', width: '1440px', height: '810px' });
      document.body.appendChild(canvas);

      // 真浏览器 IndexedDB 持久化细胞存储（供首访写入与二开折返命中）
      const db = await new Promise((res, rej) => {
        const req = indexedDB.open('ft_d174_partition_cache', 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('cells')) req.result.createObjectStore('cells'); };
        req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
      });
      await new Promise((res) => { const tx = db.transaction('cells', 'readwrite'); tx.objectStore('cells').clear(); tx.oncomplete = () => res(true); });
      const idbGet = (k) => new Promise((res) => { const r = db.transaction('cells', 'readonly').objectStore('cells').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); });
      const idbPut = (k, v) => new Promise((res) => { const tx = db.transaction('cells', 'readwrite'); tx.objectStore('cells').put(v, k); tx.oncomplete = () => res(true); });

      const pools = worldMod.createFtRuntimeObjectPoolRegistry();
      pools.registerPool('props', { create: (i) => ({ id: i }), initialCapacity: 48, maxCapacity: 256 });
      const streamer = worldMod.createFtWorldPartitionStreamer({
        cellSizeM: 128, loadRadiusCells: 1, unloadRadiusCells: 2, hysteresisMeters: 15.36,
        minCellX: 0, maxCellX: 7, minCellZ: 0, maxCellZ: 7, maxActivationsPerFrame: 4, maxUnloadsPerFrame: 4,
        loadCell: async (desc) => {
          const cached = await idbGet(desc.key);
          if (cached) return { ...cached, fromIndexedDb: true };
          const payload = { key: desc.key, propCount: 4, seed: desc.cx * 31 + desc.cz };
          await idbPut(desc.key, payload);
          return { ...payload, fromIndexedDb: false };
        },
        activateCell: (_d, p) => { const list = []; for (let i = 0; i < (p?.propCount || 2); i += 1) list.push(pools.acquire('props')); return list; },
        unloadCell: (_d, _p, h) => { if (Array.isArray(h)) for (const it of h) pools.release('props', it); },
      });

      const flame = profMod.createFtCpuGpuFlameGraphExporter({ capacity: 1024 });
      const sampleAssets = [
        { path: 'textures/hero_albedo.ktx2', bytes: 512 * 1024 }, { path: 'textures/canyon_raw_4k.png', bytes: 3.4 * 1024 * 1024, width: 4096, height: 4096 },
        { path: 'models/boss_mech.glb', bytes: 4.8 * 1024 * 1024, triangles: 62000 }, { path: 'audio/theme_uncompressed.wav', bytes: 2.2 * 1024 * 1024 },
        { path: 'meshes/valley.ftvm', bytes: 1.6 * 1024 * 1024 },
      ];
      const fivePlatforms = bdMod.auditAcrossAllFivePlatforms(sampleAssets);

      let camX = 192, camZ = 192, velX = 18, velZ = 12, fIdx = 0, traceJson = '';
      async function stepWorld({ x, z, vx = 18, vz = 10, mode = 'world' } = {}) {
        fIdx += 1;
        if (x !== undefined) camX = x; if (z !== undefined) camZ = z;
        velX = vx; velZ = vz;
        streamer.update({ position: [camX, 8, camZ], velocity: [velX, 0, velZ] });
        await new Promise((r) => setTimeout(r, 18));
        streamer.update({ position: [camX, 8, camZ], velocity: [velX, 0, velZ] });
        flame.ingestFrameBreakdown({
          frameIndex: fIdx, frameStartUs: fIdx * 16600,
          cpuPhases: [{ name: 'WorldPartition.update', threadId: 101, durationMs: 0.45 }, { name: 'AI.OrcaCrowd', threadId: 103, durationMs: 0.35 }, { name: 'Physics.KCC', threadId: 102, durationMs: 0.55 }, { name: 'HUD.Batch500', threadId: 105, durationMs: 0.42 }],
          gpuPasses: [{ name: 'VM.VisRaster', durationMs: 1.48 }, { name: 'VSM.SparseShadow', durationMs: 0.62 }, { name: 'Clustered.Light', durationMs: 0.44 }, { name: 'Post.BloomTSR', durationMs: 0.58 }],
        });
        traceJson = flame.exportChromeTraceJson();

        const ctx = canvas.getContext('2d'), st = streamer.getPartitionStats(), pSt = pools.getPool('props').getStats();
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1440, 810);
        ctx.fillStyle = '#17191C'; ctx.fillRect(0, 0, 1440, 44);
        ctx.fillStyle = '#DED9CE'; ctx.font = '700 13.5px system-ui,"Microsoft YaHei"'; ctx.textAlign = 'left';
        ctx.fillText('FTEngine v0.23.0.0 · 64 细胞大世界流式 (15.36m 滞回 + IndexedDB) × 火焰图 & 5 平台预算', 18, 27);
        ctx.fillStyle = '#72A6B9'; ctx.font = '600 12px ui-monospace,Consolas,monospace'; ctx.textAlign = 'right';
        ctx.fillText('Active ' + st.activeCount + ' · Loaded ' + st.totalLoaded + ' · Unloaded ' + st.totalUnloaded + ' · IDB Hits ' + st.cacheHits + ' · JitterSaved ' + st.jitterPreventedCount + ' · Pool ' + pSt.reuseRatePct + '%', 1422, 27);
        ctx.textAlign = 'left';

        // 左半屏：8×8 = 64 细胞流式矩阵
        const gx0 = 28, gy0 = 72, cs = 82;
        for (let cz = 0; cz < 8; cz += 1) {
          for (let cx = 0; cx < 8; cx += 1) {
            const cState = streamer.getCellState(cx, cz), bx = gx0 + cx * cs, by = gy0 + cz * cs;
            ctx.fillStyle = cState === 'ACTIVE' ? 'rgba(90,148,120,0.42)' : (cState === 'LOADING' ? 'rgba(196,155,92,0.42)' : (cState === 'UNLOADING' ? 'rgba(200,90,83,0.38)' : '#17191C'));
            ctx.fillRect(bx + 2, by + 2, cs - 4, cs - 4);
            ctx.strokeStyle = cState === 'ACTIVE' ? '#5A9478' : 'rgba(222,217,206,0.14)'; ctx.strokeRect(bx + 2, by + 2, cs - 4, cs - 4);
            ctx.fillStyle = '#DED9CE'; ctx.font = '600 11px ui-monospace,Consolas,monospace'; ctx.fillText(cx + ',' + cz, bx + 8, by + 20);
            ctx.fillStyle = '#9A968D'; ctx.font = '500 10px ui-monospace,Consolas,monospace'; ctx.fillText(cState.slice(0, 6), bx + 8, by + 36);
          }
        }
        const px = gx0 + (camX / 128) * cs, py = gy0 + (camZ / 128) * cs;
        ctx.strokeStyle = '#C49B5C'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + velX * 2.2, py + velZ * 2.2); ctx.stroke();
        ctx.fillStyle = '#72A6B9'; ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.fill();

        // 右上：实时 Chrome Trace CPU+GPU 多轨火焰图
        const rx = 716, ry = 72, rw = 696;
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, ry, rw, 336); ctx.strokeStyle = 'rgba(222,217,206,0.14)'; ctx.strokeRect(rx, ry, rw, 336);
        const traceObj = JSON.parse(traceJson), hotspots = flame.getHotspotSummary({ topN: 6 });
        ctx.fillStyle = '#C49B5C'; ctx.font = '700 13px system-ui,"Microsoft YaHei"';
        ctx.fillText('Chrome Trace CPU+GPU 火焰图 (' + traceObj.traceEvents.length + ' traceEvents · ' + traceJson.length + ' B JSON)', rx + 14, ry + 26);
        hotspots.forEach((h, idx) => {
          const ty = ry + 48 + idx * 42, barW = Math.min(rw - 240, h.avgMs * 240);
          ctx.fillStyle = h.domain === 'gpu' ? '#5A8FA3' : '#5A9478'; ctx.fillRect(rx + 210, ty, Math.max(12, barW), 22);
          ctx.fillStyle = '#DED9CE'; ctx.font = '600 11.5px ui-monospace,Consolas,monospace';
          ctx.fillText('[' + h.domain.toUpperCase() + '] ' + h.name, rx + 14, ty + 15);
          ctx.fillStyle = '#C49B5C'; ctx.fillText(h.avgMs.toFixed(2) + 'ms (' + h.sharePct + '%)', rx + 218 + Math.max(12, barW), ty + 15);
        });

        // 右下：5 平台发包压缩与包体预算体检矩阵
        const by0 = 426;
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, by0, rw, 356); ctx.strokeStyle = 'rgba(222,217,206,0.14)'; ctx.strokeRect(rx, by0, rw, 356);
        ctx.fillStyle = '#C49B5C'; ctx.font = '700 13px system-ui,"Microsoft YaHei"';
        ctx.fillText('5 平台发包压缩与包体预算体检（build-deploy · --release 0 B 剥离）', rx + 14, by0 + 26);
        fivePlatforms.forEach((rep, idx) => {
          const py1 = by0 + 50 + idx * 58;
          ctx.fillStyle = '#111214'; ctx.fillRect(rx + 14, py1, rw - 28, 48);
          ctx.fillStyle = rep.verdict === 'BLOCK' ? '#C85A53' : (rep.verdict === 'WARN' ? '#C49B5C' : '#5A9478');
          ctx.fillRect(rx + 14, py1, 5, 48);
          ctx.font = '700 12px ui-monospace,Consolas,monospace';
          ctx.fillText(rep.verdict + '  ' + rep.profileName + ' (' + rep.totalMb.toFixed(1) + 'MB / 省 ' + rep.estimatedSavingsPct.toFixed(0) + '%)', rx + 28, py1 + 20);
          ctx.fillStyle = '#9A968D'; ctx.font = '500 11px system-ui,"Microsoft YaHei"';
          ctx.fillText('推荐: ' + rep.preferredTextureCodec + ' · 告警 ' + rep.findings.length + ' 项 · 压缩后预算占比 ' + rep.projectedBudgetUsagePct + '%', rx + 28, py1 + 38);
        });
        return { stats: st, poolStats: pSt, traceEvents: traceObj.traceEvents.length, platforms: fivePlatforms.length };
      }

      window.__D174_WORLD__ = { step: stepWorld, closeDb: () => { streamer.dispose(); pools.disposeAll(); flame.dispose(); db.close(); } };
      await stepWorld({ x: 192, z: 192, vx: 18, vz: 10 });
      return { ok: true };
    })()`);
    assert.equal(wpBoot.ok, true);

    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    // 高速巡航 + 边界滞回震荡(±10m < 15.36m 零抖动) + 折返二开命中真浏览器 IndexedDB 缓存
    const pathPts = [[192, 192, 22, 8], [250, 192, 22, 0], [262, 192, -8, 0], [252, 192, 8, 0], [260, 192, -8, 0], [254, 192, 26, 12], [390, 260, 28, 16], [540, 390, 28, 22], [720, 560, 24, 18], [760, 680, -28, -24], [540, 480, -30, -24], [360, 300, -28, -18], [192, 192, -16, -12]];
    let lastWp = null, cover2 = null, cover3 = null;
    for (let i = 0; i < pathPts.length; i += 1) {
      const [x, z, vx, vz] = pathPts[i];
      lastWp = await cdp.eval(`window.__D174_WORLD__.step({ x: ${x}, z: ${z}, vx: ${vx}, vz: ${vz} })`);
      await waitRaf(1); const fr = await p2(2);
      if (i === 7) cover2 = fr;
      if (i === pathPts.length - 1) cover3 = fr;
    }
    assert.ok(lastWp.stats.jitterPreventedCount >= 2, `15.36m 滞回须拦截边界微震: ${JSON.stringify(lastWp.stats)}`);
    assert.ok(lastWp.stats.prefetchRequests >= 4 && lastWp.stats.totalUnloaded >= 4, `须真实前向预取与卸载: ${JSON.stringify(lastWp.stats)}`);
    assert.ok(lastWp.stats.cacheHits >= 4, `折返二开须命中真浏览器 IndexedDB 缓存: ${JSON.stringify(lastWp.stats)}`);
    assert.ok(lastWp.traceEvents >= 60 && lastWp.platforms === 5);
    await cdp.eval(`window.__D174_WORLD__.closeDb()`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_world_partition_64cells_streaming.png'), cover2);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_flamegraph_and_5platform_budget_report.png'), cover3);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_world_partition_64cells_streaming_and_flamegraph_export.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir }); }
});
