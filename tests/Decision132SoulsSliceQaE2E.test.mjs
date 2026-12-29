// Decision132SoulsSliceQaE2E.test.mjs — 决策 #132 Wave 3 (T-20261229-003) FTEngineQA 红军白盒审计 + --no-commercial 零 404 + --release 剥离 + 4 张高清实机连拍 E2E（<=380L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createFtComponentRegistry,
  createFtSceneGraphWorld,
} from '../foundation/scene-graph/index.js';
import { createFtSceneGraphRenderBridge } from '../rendering/pipeline/FtSceneGraphRenderBridge.js';
import { createSoulsHeightfieldSampler } from '../examples/souls-dark-slice/SoulsHeightfieldCollision.js';
import { SOULS_THEME_IDS, createSoulsThemeController } from '../examples/souls-dark-slice/SoulsThemeConfigs.js';
import { registerSoulsGameplaySchemas } from '../examples/souls-dark-slice/SoulsCombatAndBossScripts.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const SLICE_DIR = path.join(ENGINE_ROOT, 'examples', 'souls-dark-slice');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'v1110-souls-verify');

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  for (const p of [
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

class QaCdpClient {
  constructor(wsUrl) {
    this.id = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
    this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error)));
        else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      } else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') {
        this.consoleErrors.push(m.params.message.text || 'console.error');
      } else if (m.method === 'Network.responseReceived') {
        const st = Number(m.params?.response?.status || 0);
        if (st >= 400) this.httpErrors.push(`${st} ${m.params?.response?.url || ''}`);
      }
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result?.value;
  }
  close() {
    try { this.ws.close(); } catch (err) { console.debug?.('[d132-qa-cdp] close:', err?.message || err); }
  }
}

async function withIsolatedSoulsPage({ noCommercial = false, width = 1440, height = 810 }, fn) {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行隔离无头实机验收');
  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d132-qa-'));
  const devArgs = [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)];
  if (noCommercial) devArgs.push('--no-commercial');
  const devProc = spawn(process.execPath, devArgs, { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null;
  let cdp = null;
  try {
    const url = `http://127.0.0.1:${devPort}/examples/v1110-souls-dark-fantasy-slice-demo.html`;
    await waitHttpOk(url);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`, '--enable-webgl', '--ignore-gpu-blocklist',
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 45; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d132-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new QaCdpClient(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Console.enable');
    await cdp.send('Network.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url });

    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      try {
        ready = Boolean(await cdp.eval(`Boolean(window.__FT_SOULS_SLICE_API__ && window.__FT_SOULS_SLICE_API__.ready)`));
        if (ready) break;
      } catch (err) { console.debug?.('[d132-qa] wait api:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'v1110 页面未在超时前完成 __FT_SOULS_SLICE_API__ 初始化');
    await new Promise((r) => setTimeout(r, 350));
    return await fn(cdp);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]); }
    catch (err) { console.debug?.('[d132-qa] Browser.close:', err?.message || err); }
    cdp?.close();
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d132-qa] browser kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d132-qa] dev kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); }
    catch (err) { console.debug?.('[d132-qa] rm profile:', err?.message || err); }
  }
}

test('D132QA-01: 红军白盒源码卫生 + 头部行数预算对齐 + 边界对抗 + 4 轮 +0/+0', () => {
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/;
  const reverseImpRe = /from\s+['"][^'"]*(?:editor|mcp)\//;

  // 1) FtSceneGraphRenderBridge 卫生与缓存契约
  const bridgeSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'), 'utf8');
  assert.ok(bridgeSrc.split(/\r?\n/).length <= 320, 'FtSceneGraphRenderBridge.js 超出 320L');
  assert.match(bridgeSrc, /_hexR/, 'FtSceneGraphRenderBridge 必须缓存 RGB 避免每帧 rgb01ToHex 临时字符串分配');
  assert.match(bridgeSrc, /slot\.metallic/, 'FNV-1a 哈希必须包含 metallic');
  assert.match(bridgeSrc, /slot\.castShadow/, 'FNV-1a 哈希必须包含 castShadow');
  assert.match(bridgeSrc, /slot\.assetUrl/, 'FNV-1a 哈希必须包含 assetUrl');

  // 2) 全量 souls-dark-slice/*.js 红军白盒扫描
  const jsFiles = fs.readdirSync(SLICE_DIR).filter((f) => f.endsWith('.js'));
  assert.equal(jsFiles.length, 10);
  for (const file of jsFiles) {
    const src = fs.readFileSync(path.join(SLICE_DIR, file), 'utf8');
    const lines = src.split(/\r?\n/);
    assert.ok(lines.length <= 420, `${file} 超出 420L (${lines.length}L)`);
    assert.equal(emptyCatchRe.test(src), false, `${file} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${file} 存在盘符硬编码`);
    assert.doesNotMatch(src, /\.innerHTML\b/, `${file} 严禁 .innerHTML`);
    assert.equal(reverseImpRe.test(src), false, `${file} 严禁反向导入 editor/ 或 mcp/`);
    const budgetMatch = lines[0].match(/<=(\d+)L/);
    assert.ok(budgetMatch, `${file} 首行缺少行数预算注记`);
    assert.ok(lines.length <= Number(budgetMatch[1]), `${file} 实际行数 ${lines.length}L 超出首行预算 <=${budgetMatch[1]}L`);
  }

  // 3) 对抗性边界输入验证：极端坐标/畸形高度场/异常主题监听/4 轮零泄漏
  const hf = createSoulsHeightfieldSampler({ heights: [] });
  assert.ok(Number.isFinite(hf.sampleHeight(9999, -9999)));
  assert.ok(Number.isFinite(hf.sampleHeight(-9999, 9999)));
  const clamped = hf.resolveCharacterMovement({ x: 0, z: 0, nextX: 9999, nextZ: -9999 });
  assert.ok(clamped.x <= 75 && clamped.z >= -75);

  const ctrl = createSoulsThemeController({ initialTheme: 'nonexistent_theme' });
  assert.equal(ctrl.getThemeId(), SOULS_THEME_IDS.DARK_FANTASY);
  ctrl.subscribe(() => { throw new Error('adversarial_throw'); });
  const unsubNoop = ctrl.subscribe(null);
  assert.equal(typeof unsubNoop, 'function');
  assert.equal(ctrl.toggleTheme().id, SOULS_THEME_IDS.WASTELAND_SCIFI);
  ctrl.dispose();

  for (let r = 0; r < 4; r += 1) {
    const reg = createFtComponentRegistry({ registerBuiltins: true });
    registerSoulsGameplaySchemas(reg);
    const world = createFtSceneGraphWorld({ worldName: `QaRound_${r}` });
    const bridge = createFtSceneGraphRenderBridge({ world });
    const go = world.createGameObject({ name: 'QaHero' });
    go.addComponent(reg.instantiate('FtMeshRenderer', { color: '#ff0000', metallic: 0.2 }).component);
    go.addComponent(reg.instantiate('SoulsHeroControllerScript', {}).component);
    bridge.sync();
    bridge.dispose();
    world.dispose();
    assert.equal(world.objectCount, 0);
    assert.equal(world.transformStore.count, 0);
  }
});

test('D132QA-02: ReleaseBundleAuditor 验证 --release 0 B 物理剥离零破坏', async () => {
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d132-qa-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'rendering', 'pipeline'), { recursive: true });
    fs.mkdirSync(path.join(src, 'souls-dark-slice'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), 'export const slice = "v1110";\n');
    fs.copyFileSync(path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'), path.join(src, 'FTEngine', 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtSchemaInspectorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtSchemaInspectorPanel.js'));
    fs.copyFileSync(path.join(SLICE_DIR, 'SoulsMinimalHud.js'), path.join(src, 'souls-dark-slice', 'SoulsMinimalHud.js'));

    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'd132-qa-release',
        productName: 'FTEngine Souls Slice',
        appIdentifier: 'com.feitu.d132qa',
        version: '0.9.9.0',
        semverVersion: '0.9.9',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'souls-dark-slice', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'souls-dark-slice', 'SoulsMinimalHud.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, 'L4 editor/ 必须 0 B 物理剥离');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'mcp')), false, 'L4 mcp/ 不得进入发行包');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D132QA-03: --no-commercial 降级模式实机验收（0 console error / 0 pageerror / 0 HTTP>=400 / DC<=95）', async () => {
  await withIsolatedSoulsPage({ noCommercial: true, width: 1280, height: 720 }, async (cdp) => {
    const snap = await cdp.eval(`window.__FT_SOULS_SLICE_API__.stepFrames(10, 1/60)`);
    assert.equal(snap.commercialLoaded, false, '--no-commercial 模式必须走程序化降级');
    assert.ok(snap.drawCalls > 0 && snap.drawCalls <= 95, `drawCalls=${snap.drawCalls} 超出 <=95 预算`);
    assert.ok(snap.camera.groundClearance >= 0.58, `camera clearance=${snap.camera.groundClearance}`);
    assert.deepEqual(cdp.httpErrors, [], `--no-commercial 严禁任何 HTTP>=400: ${cdp.httpErrors.join('; ')}`);
    assert.deepEqual(cdp.consoleErrors, [], `console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `pageerror: ${cdp.pageErrors.join('; ')}`);
  });
});

test('D132QA-04: 隔离无头 Chromium 商业全开实机试玩 + 4 张高清实拍图落盘 FTEngine/tmp/v1110-souls-verify/', async () => {
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  await withIsolatedSoulsPage({ noCommercial: false, width: 1440, height: 810 }, async (cdp) => {
    const saveShot = async (filename) => {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const outPath = path.join(VERIFY_DIR, filename);
      fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
      const size = fs.statSync(outPath).size;
      assert.ok(size > 30000, `${filename} 截图异常过小 (${size} B)`);
      return { outPath, size };
    };

    // 图 1：开场高台黄金俯瞰构图（默认 dark_fantasy 主题，零瞬移，首帧实景）
    const s1 = await cdp.eval(`window.__FT_SOULS_SLICE_API__.stepFrames(8, 1/60)`);
    assert.equal(s1.commercialLoaded, true);
    assert.equal(s1.themeId, SOULS_THEME_IDS.DARK_FANTASY);
    assert.ok(s1.drawCalls > 0 && s1.drawCalls <= 95, `Vista DC=${s1.drawCalls}`);
    assert.equal(s1.hud.bossBarVisible, false, '开场俯瞰态不应显示 Boss 血条');
    assert.ok(Math.abs(s1.boss.scale[0] - 2.3) < 1e-3, 'Boss 必须为 2.3x 重甲体型');
    await saveShot('01_overlook_vista.png');

    // 图 4（先在原开场同机位按 T 键切 wasteland_scifi 抓同机位对比图！）
    await cdp.eval(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
      return window.__FT_SOULS_SLICE_API__.stepFrames(6, 1/60);
    })()`);
    const s4 = await cdp.eval(`window.__FT_SOULS_SLICE_API__.getSnapshot()`);
    assert.equal(s4.themeId, SOULS_THEME_IDS.WASTELAND_SCIFI, '按 T 键必须切换至 wasteland_scifi');
    assert.ok(s4.drawCalls <= 95, `Wasteland DC=${s4.drawCalls}`);
    await saveShot('04_wasteland_theme_compare.png');

    // 切回 dark_fantasy 主题拍图 2：赐福篝火与主角骑士近景（站在篝火东侧回望山谷与巨塔，零遮挡展现主角铠甲、火光反射与地面植被）
    const s2 = await cdp.eval(`(() => {
      const api = window.__FT_SOULS_SLICE_API__;
      api.setTheme('dark_fantasy');
      api.teleportHero(5.55, 28.45, -1.95);
      api.setCameraOrbit({ yaw: 0.56, pitch: 0.14, distance: 3.35 });
      return api.stepFrames(12, 1/60);
    })()`);
    assert.equal(s2.themeId, SOULS_THEME_IDS.DARK_FANTASY);
    assert.ok(s2.drawCalls <= 95, `Closeup DC=${s2.drawCalls}`);
    assert.ok(s2.hud.promptText.includes('赐福'), `靠近赐福篝火应浮现休整提示，实测=${s2.hud.promptText}`);
    await new Promise((r) => setTimeout(r, 320));
    await saveShot('02_grace_campfire_closeup.png');

    // 图 3：2.3× 重甲 Boss 二阶段交锋瞬间（先等底部 Boss 血条满不透明度淡入，再定格挥砍刀光+受击火花+暗铁铠甲层次）
    await cdp.eval(`(() => {
      const api = window.__FT_SOULS_SLICE_API__;
      api.teleportHero(0.4, -10.5, Math.PI);
      api.triggerBossAggro();
      api.performHeroAction('lock_toggle');
      api.forceBossPhase2();
      api.stepFrames(42, 1/60);
      api.setCameraOrbit({ yaw: 0.24, pitch: 0.14, distance: 5.55 });
    })()`);
    await new Promise((r) => setTimeout(r, 380));
    const s3 = await cdp.eval(`(() => {
      const api = window.__FT_SOULS_SLICE_API__;
      api.performHeroAction('attack_light');
      api.stepFrames(12, 1/60);
      return api.getSnapshot();
    })()`);
    assert.equal(s3.boss.aggro, true);
    assert.equal(s3.boss.phase, 2);
    assert.equal(s3.hud.bossBarVisible, true, 'Boss 战必须显示底部暗金血条');
    assert.ok(s3.drawCalls <= 95, `Combat DC=${s3.drawCalls}`);
    await saveShot('03_boss_combat_clash.png');

    assert.deepEqual(cdp.httpErrors, [], `商业模式存在 HTTP>=400: ${cdp.httpErrors.join('; ')}`);
    assert.deepEqual(cdp.consoleErrors, [], `商业模式存在 console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `商业模式存在 pageerror: ${cdp.pageErrors.join('; ')}`);
  });
});
