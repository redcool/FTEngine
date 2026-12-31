// Decision181V030FullConvergenceQaE2E.test.mjs — 决策 #181 Wave 2 v0.30.0.0 全域大收敛收口、audit:three<=25 与双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftParity from '../rendering/parity/index.js';
import * as ftBackend from '../backend-adapter/index.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC } from '../editor/FtEditorMenuRegistry.js';
import { mountFtEditorV030WorkbenchKit } from '../editor/panels/FtEditorV030WorkbenchKit.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd181-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d181-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('D181-QA-01: 根导出(<=260L/0开发期引) + audit:three锁<=25 + editor静态归零 + v030Kit扣蓝/条件锁回归 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 260, 'FTEngine/index.js 必须 <= 260L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false, 'index.js 严禁静态导入开发期模块');
  for (const sub of ['./rendering/parity/env-fx-bridge', './backend-adapter/geometry-probe-helpers']) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of [
    'FT_ENV_FX_BRIDGE_SCHEMA', 'FT_ENV_FX_MAX_STORAGE_BUFFERS', 'createFtEnvironmentAndFxRenderBridge',
    'makeBackendBufferGeometry', 'makeBackendBufferAttribute', 'makeBackendManagedTexture', 'canBackendBakePmrem', 'makeBackendPmremGenerator',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftParity.createFtEnvironmentAndFxRenderBridge, ftRoot.createFtEnvironmentAndFxRenderBridge);
  assert.equal(ftBackend.makeBackendManagedTexture, ftRoot.makeBackendManagedTexture);

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${JSON.stringify(audit.regressions)}`);
  assert.ok(Object.keys(audit.scan.files).length <= 25, `audit:three 文件基线须锁定 <=25，实得 ${Object.keys(audit.scan.files).length}`);
  assert.ok(audit.scan.totalGlobalRefs <= 725, `audit:three globalRefs 须锁定 <=725，实得 ${audit.scan.totalGlobalRefs}`);

  assert.equal(CANONICAL_FT_MENU_GROUPS.length, 6);
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);

  const walkJs = (d, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkJs(f, o); else if (e.name.endsWith('.js')) o.push(f); } return o; };
  let ih = 0, ec = 0, blue = 0;
  const innerHtmlTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(innerHtmlTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0, 'editor/ 0 innerHTML'); assert.equal(ec, 0, 'editor/ 0 空 catch'); assert.equal(blue, 0, 'editor/ 0 旧深蓝');

  // 红军回归断言：FtEditorV030WorkbenchKit 默认 GAS 技能必须真实扣 MP 且对话超载分支受 State.Buff.Overdrive 条件锁控制
  const kit = mountFtEditorV030WorkbenchKit({ doc: null, windowObject: null, parent: null, topbarContainer: null });
  const beforeDlg = kit.questGraph.getActiveDialogue();
  assert.equal(beforeDlg.lockedChoices.some((c) => c.id === 'c_overdrive' && c.condition === 'State.Buff.Overdrive'), true, '超载对话分支施法前必须被 State.Buff.Overdrive 锁定');
  const mpBefore = kit.gasSystem.getAttributeValue('MP');
  assert.equal(kit.gasSystem.tryActivateAbility('ability_overdrive').activated, true);
  assert.equal(kit.gasSystem.getAttributeValue('MP'), mpBefore - 12, '炮塔超载齐射必须真实扣除 12 点 MP');
  const afterDlg = kit.questGraph.getActiveDialogue();
  assert.equal(afterDlg.choices.some((c) => c.id === 'c_overdrive'), true, '施放超载后对话隐藏分支必须即时解锁');
  kit.dispose();

  // 跨仓 ReleaseBundleAuditor 实证：--release 保运行期合流桥与后端助手，0 B 物理剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d181-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/rendering/parity', 'FTEngine/backend-adapter/three-driver', 'FTEngine/editor/panels', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_ENV_FX_BRIDGE_SCHEMA } from './FTEngine/rendering/parity/FtEnvironmentAndFxRenderBridge.js'; console.log(FT_ENV_FX_BRIDGE_SCHEMA);\n");
    for (const f of ['rendering/parity/FtEnvironmentAndFxRenderBridge.js', 'backend-adapter/three-driver/FtThreeGeometryAndProbeHelpers.js', 'editor/panels/FtEditorV030WorkbenchKit.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd181-rel', productName: 'D181', appIdentifier: 'com.feitu.d181', version: '0.30.0.0', semverVersion: '0.30.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['rendering/parity/FtEnvironmentAndFxRenderBridge.js', 'backend-adapter/three-driver/FtThreeGeometryAndProbeHelpers.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D181-QA-02: 隔离无锁 Chromium 实录 2027 v0.30.0.0 双支 1440×810 H.264 MP4 + 3 高清留档图（v1100工作台 & v1170大合流）', { timeout: 150000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d181-e2e-'));
  const devServerProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let chromeProc = null, cdp = null;
  try {
    const baseUrl = `http://127.0.0.1:${srvPort}`;
    await waitHttpOk(`${baseUrl}/__ft_health`, 15000);
    chromeProc = spawn(exe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank',
    ], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 15000));
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`Page eval error: ${r.exceptionDetails.text}`);
      return r.result?.value;
    };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitReady = async (checkExpr, label) => {
      for (let i = 0; i < 60; i += 1) { if (await evalJson(checkExpr)) return; await waitMs(150); }
      throw new Error(`页面就绪超时: ${label}`);
    };

    // ─── 视频 1：真实 v1100 旗舰工作台 PIE 无损回滚 + Timeline 边缘修剪 + Prefab 舞台 + GAS/存档 + 任务/i18n + 6组37项FT菜单 + 3主题 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    await waitReady('Boolean(window.__FT_V1100_API__ && window.__FT_V1100_V030_KIT__)', 'v1100');
    await waitMs(500);
    const v1100Menu = await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      const groups = api.ftEditorMenu.menuRegistry.listMenus();
      return { groupIds: groups.map((g) => g.id), itemCount: groups.reduce((s, g) => s + g.items.length, 0), baseObjects: api.world.objectCount };
    })()`);
    assert.deepEqual(v1100Menu.groupIds, ['file', 'edit', 'scene', 'rendering', 'tools', 'view']);
    assert.equal(v1100Menu.itemCount, 37, 'v1100 FT 菜单必须严格 6 组 37 项');

    const frames1 = [];
    const cap1 = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(65); frames1.push(await grabPng()); } };
    await cap1(4);
    // PIE Play -> 破坏新增 2 实体 -> Step -> Stop 100% 无损回滚
    const pieRes = await evalJson(`(() => {
      const api = window.__FT_V1100_API__, base = api.world.objectCount;
      document.querySelector('[data-ft-pie-play]').click();
      api.bus.execute({ op: 'spawn', name: 'PIE_Debris_A', transform: { position: [2, 1, 2] }, components: [{ type: 'FtMeshRenderer', props: { color: '#b65b52' } }] });
      api.bus.execute({ op: 'spawn', name: 'PIE_Debris_B', transform: { position: [-2, 1, -2] }, components: [{ type: 'FtMeshRenderer', props: { color: '#c49b5c' } }] });
      const during = api.world.objectCount;
      document.querySelector('[data-ft-pie-step]').click();
      return { base, during, mode: api.pieSandbox.getMode() };
    })()`);
    assert.equal(pieRes.during, pieRes.base + 2); assert.equal(pieRes.mode, 'paused');
    await cap1(4);
    const afterStop = await evalJson(`(() => { document.querySelector('[data-ft-pie-stop]').click(); return { after: window.__FT_V1100_API__.world.objectCount, mode: window.__FT_V1100_API__.pieSandbox.getMode() }; })()`);
    assert.equal(afterStop.after, pieRes.base, 'PIE Stop 必须 100% 无损回滚实体数');
    assert.equal(afterStop.mode, 'editing');
    await cap1(3);
    // 打开 Timeline 并修剪 Clip 边缘（验证 >=0.2s 护栏）
    const trimRes = await evalJson(`(() => {
      document.querySelector('[data-ft-v030-btn="timeline"]').click();
      const tl = window.__FT_V1100_API__.timelinePanel;
      const t1 = tl.trimClip('tr_cam', 'cam_wide', { startSec: 1.0, endSec: 4.8 });
      const minGuard = tl.trimClip('tr_anim', 'anim_patrol', { startSec: 0.8, endSec: 0.85 });
      return { t1, minGuard };
    })()`);
    assert.equal(trimRes.t1.startSec, 1.0); assert.equal(trimRes.minGuard.durationSec, 0.2);
    await cap1(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_v1100_v030_flagship_workbench_pie_timeline_trim_prefab_3themes.png'), frames1[frames1.length - 1]);
    // 切换 Prefab 隔离舞台 -> GAS/存档 -> 任务/i18n -> 3 主题同步换肤
    const prefabState = await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      api.v030Kit.closePanel('timeline');
      document.querySelector('[data-ft-v030-btn="prefab"]').click();
      return api.prefabStagePanel.getState();
    })()`);
    assert.equal(prefabState.open, true);
    await cap1(4);
    await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      api.v030Kit.closePanel('prefab');
      document.querySelector('[data-ft-v030-btn="gas_save"]').click();
      document.querySelector('[data-ft-gas-trigger="ability_overdrive"]')?.click();
    })()`);
    await cap1(4);
    const l10nRes = await evalJson(`(async () => {
      const api = window.__FT_V1100_API__;
      api.v030Kit.closePanel('gas_save');
      document.querySelector('[data-ft-v030-btn="quest_l10n"]').click();
      document.querySelector('[data-ft-ql-tab="l10n"]')?.click();
      document.querySelector('[data-ft-l10n-locale="ja-JP"]')?.click();
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false });
      return api.questL10nPanel.getState();
    })()`);
    assert.equal(l10nRes.locale, 'ja-JP'); assert.ok(l10nRes.missingKeyCount >= 1);
    await cap1(4);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); })()`);
    await cap1(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d181_v1100_celadon_mist_workbench_convergence.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_v1100_v030_flagship_workbench_pie_timeline_trim_prefab_3themes.mp4'), 10);

    // ─── 视频 2：真实 v1170 升维 14 域全栈大合流 + 21:00 同场景 WebGPU vs WebGL2 对照 + 五域环境 FX 桥 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1170-full-engine-showcase.html` });
    await waitReady('Boolean(window.__FT_V1170_SHOWCASE__)', 'v1170');
    await waitMs(450);
    const v1170Init = await evalJson(`(async () => {
      const { createFtEnvironmentAndFxRenderBridge } = await import('/rendering/parity/index.js');
      const sc = window.__FT_V1170_SHOWCASE__;
      const mockDev = { createBuffer: () => ({ destroy() {} }), createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}), queue: { writeBuffer() {} } };
      const enc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
      const bridge = createFtEnvironmentAndFxRenderBridge({ backend: 'webgpu', deviceTier: 'high', seed: 17801, gpuDevice: mockDev, foliageOptions: { initialCount: 1024 }, vfxOptions: { capacity: 512 } });
      bridge.setWind({ speed: 7.5, dirX: 0.8, dirZ: 0.6, gustStrength: 0.9 });
      bridge.spawnImpactEffect({ x: 3, z: -2, burstCount: 48, kind: 2 });
      const card = document.createElement('section');
      card.dataset.ftV1170ConvCard = '1';
      card.style.cssText = 'position:fixed;left:14px;bottom:52px;width:476px;padding:10px 12px;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.94));border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));font:600 10.8px/1.55 Consolas,monospace;color:var(--ft-text-1,#DED9CE);z-index:420;white-space:pre-line;backdrop-filter:blur(8px);';
      document.body.appendChild(card);
      let steadyBg = 0, stepNo = 0;
      const tickBridge = (backend, label, extraLine = '') => {
        if (bridge.getBridgeSnapshot().backend !== backend) bridge.switchBackend(backend);
        const snap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: backend === 'webgpu' ? 11.4 : 16.2, cameraPos: [0, 8, 14], foliageBindGroupLayout: {}, commandEncoder: enc });
        if (stepNo > 0) steadyBg += snap.bindGroupCreatesThisFrame;
        stepNo += 1;
        const ks = sc.kernel.getSnapshot();
        card.textContent = '[v0.30.0.0 全域大合流 · ' + label + ']\\nBackend=' + backend.toUpperCase() + ' (' + snap.renderStack.requiredTracks.join('+') + ') | Parity=' + sc.parityCheck.equivalent + '\\nEnvFX 5域: Terrain=' + snap.domains.terrain.patchCount + 'p | Foliage=' + snap.domains.foliage.visibleInstances + ' | VFX=' + snap.domains.vfx.aliveCount + ' | Decals=' + snap.domains.decals.activeCount + ' | SB=' + snap.storageBuffers.total + '/8 | SteadyBG=' + steadyBg + '\\nGAS: MP=' + ks.gas.attributes.MP.current + ' Stamina=' + ks.gas.attributes.Stamina.current + ' Tags=' + ks.gas.activeTags.length + ' | Locale=' + ks.localization.locale + '\\nQuest: ' + ks.questDialogue.quests.map((q) => q.id + ':' + q.state).join(' | ') + (extraLine ? '\\n' + extraLine : '');
        return { sb: snap.storageBuffers.total, steadyBg, parity: sc.parityCheck.equivalent, backend };
      };
      window.__d181Conv = { bridge, tickBridge, card };
      return tickBridge('webgpu', 'WebGPU 旗舰同场景预热');
    })()`);
    assert.equal(v1170Init.sb, 6); assert.equal(v1170Init.parity, true);

    const frames2 = [];
    const cap2 = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(65); frames2.push(await grabPng()); } };
    await cap2(4);
    // 1) WebGPU 下执行对话领任务 + GAS 眩晕阻断与冲刺/灼烧 + 切固定机位
    const gpFlow = await evalJson(`(() => {
      const k = window.__FT_V1170_SHOWCASE__.kernel;
      k.startDialogue('dlg_outpost_elder'); k.selectDialogueChoice('c_accept_mission');
      k.applyStun(0.5); const blocked = k.activateAbility('dash_surge');
      for (let s = 0; s < 16; s += 1) k.step(0.05);
      const dash = k.activateAbility('dash_surge'); const scorch = k.activateAbility('scorch_burst');
      window.__FT_V1170_SHOWCASE__.setCameraPreset('statue_closeup');
      window.__d181Conv.tickBridge('webgpu', 'GAS 冲刺/灼烧 + DAG 推进', 'StunBlocked=' + blocked.reason + ' | Dash=' + dash.activated + ' | Scorch=' + scorch.activated);
      return { blocked: blocked.reason, dash: dash.activated, scorch: scorch.activated };
    })()`);
    assert.equal(gpFlow.blocked, 'blocked_by_tag'); assert.equal(gpFlow.dash, true); assert.equal(gpFlow.scorch, true);
    await cap2(5);
    // 2) 同场景一键切至 WebGL2 (FT-Instance + FT-SRPBatcher) + 多槽 .bak 影子恢复 + 三语热切
    const glRecover = await evalJson(`(async () => {
      const sc = window.__FT_V1170_SHOWCASE__, k = sc.kernel;
      sc.setBackend('webgl2'); sc.setCameraPreset('hero_wide');
      await k.saveGameSlot('slot_1', { chapter: '备份点 A' });
      await k.saveGameSlot('slot_1', { chapter: '备份点 B' });
      await k.corruptGameSlotForTest('slot_1', 'truncate');
      const rec = await k.loadGameSlot('slot_1');
      k.setLocale('en-US');
      const r = window.__d181Conv.tickBridge('webgl2', 'WebGL2 同场景 + .bak 恢复 + en-US', 'ShadowRecovered=' + rec.recoveredFromBackup + ' | Title=' + k.translate('quest.patrol.title'));
      return { ...r, recovered: rec.recoveredFromBackup };
    })()`);
    assert.equal(glRecover.recovered, true); assert.equal(glRecover.parity, true);
    await cap2(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_v1170_v030_14domains_convergence_and_dual_backend_parity.png'), frames2[frames2.length - 1]);
    // 3) 切回 WebGPU + ja-JP + PIE Play -> 破坏 -> Stop 无损回滚
    const pieV1170 = await evalJson(`(() => {
      const sc = window.__FT_V1170_SHOWCASE__, k = sc.kernel;
      sc.setBackend('webgpu'); k.setLocale('ja-JP');
      document.querySelector('[data-ft-pie-toggle]').click();
      k.step(0.5); document.querySelector('[data-ft-pie-stop]').click();
      return window.__d181Conv.tickBridge('webgpu', 'WebGPU 回归 + ja-JP + PIE 100% 无损回滚', 'JA Title=' + k.translate('quest.patrol.title'));
    })()`);
    assert.equal(pieV1170.steadyBg, 0, 'EnvFX 合流桥稳态必须严格 0 createBindGroup/帧');
    await cap2(5);
    await evalJson('window.__d181Conv.bridge.dispose()');
    assert.equal(cdp.pageErrors.length, 0, `零运行期报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v1170_v030_14domains_convergence_and_dual_backend_parity.mp4'), 10);
    for (const f of ['01_v1100_v030_flagship_workbench_pie_timeline_trim_prefab_3themes.mp4', '01_v1100_v030_flagship_workbench_pie_timeline_trim_prefab_3themes.png', '02_v1170_v030_14domains_convergence_and_dual_backend_parity.mp4', '02_v1170_v030_14domains_convergence_and_dual_backend_parity.png', '03_d181_v1100_celadon_mist_workbench_convergence.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
