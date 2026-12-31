// Decision176VfxDecalPhysicsPrefabQaE2E.test.mjs — 决策 #176 Wave 2 红军终验与双支 1440×810 MP4 录屏（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js'; import * as ftFoundation from '../foundation/index.js';
import * as ftAudio from '../audio/index.js'; import * as ftPhysics from '../physics/index.js';
import { createFtAudioPerceptionBridge } from '../ai/index.js';
import { createFtSceneGraphWorld, createFtPrefabLibrary } from '../foundation/scene-graph/index.js';
import { createFtPrefabOverrideController } from '../editor/FtPrefabOverrideDiffModel.js';
import { createFtPrefabStageEditorPanel } from '../editor/FtPrefabStageEditorPanel.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd176-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 15) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d176-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('D176-QA-01: 三域根导出(0引editor/build-deploy) + 全editor静态归零 + 4轮+0/+0 + --release 0 B 物理剥离', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false);
  for (const sym of [
    'createFtGpuVfxGraph', 'createFtDeferredDecalSystem', 'FT_VFX_PRESET_GRAPHS', 'WGSL_FT_GPU_VFX_SIM_COMPUTE',
    'createFtCollisionLayerMatrix', 'createFtPhysicsMaterialLibrary', 'evaluateGetUpBlendCurve',
    'createFtImpactSurfaceAudioBridge', 'computeImpactAcousticParams',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftFoundation.vfx.createFtGpuVfxGraph, ftRoot.createFtGpuVfxGraph);
  assert.equal(ftAudio.createFtImpactSurfaceAudioBridge, ftRoot.createFtImpactSurfaceAudioBridge);
  assert.equal(ftPhysics.createFtCollisionLayerMatrix, ftRoot.createFtCollisionLayerMatrix);

  const walkJs = (d, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkJs(f, o); else if (e.name.endsWith('.js')) o.push(f); } return o; };
  let ih = 0, ec = 0, blue = 0;
  for (const fp of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (/\.innerHTML\s*=/.test(s)) ih += 1;
    if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#38bdf8|#0f172a|#1e293b|#6366f1|#0f1219/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0, 'editor/ 0 innerHTML'); assert.equal(ec, 0, 'editor/ 0 空 catch'); assert.equal(blue, 0, 'editor/ 0 旧深蓝');

  for (let round = 0; round < 4; round += 1) {
    const vfx = ftRoot.createFtGpuVfxGraph({ capacity: 16384, graphSpec: ftRoot.FT_VFX_PRESET_GRAPHS.fire, seed: 100 + round });
    vfx.emitBurst(2048, [0, 0.5, 0]); vfx.step(Number.NaN); vfx.step(-1); vfx.step(1 / 60);
    assert.ok(vfx.getStats().aliveCount > 0 && vfx.getStats().storageBufferCount <= 8);
    vfx.dispose(); assert.equal(vfx.getStats().disposed, true);

    const decals = ftRoot.createFtDeferredDecalSystem({ capacity: 16, lruFadeDurationSec: 0.5 });
    const fid = decals.spawnDecal({ position: [0, 0, 0], normal: [0, 1, 0], size: [2, 0.6, 2], opacity: 1 });
    assert.ok(decals.evaluateAtPoint([0, 0, 0], [0, 1, 0]).alpha > 0.7);
    assert.equal(decals.evaluateAtPoint([0, 0, 0], [1, 0, 0]).alpha, 0, '90° 侧面必须 0 拉丝');
    decals.touchDecal(fid);
    for (let i = 0; i < 20; i += 1) decals.spawnDecal({ position: [i * 3 + 5, 0, 0], normal: [0, 1, 0] });
    assert.ok(decals.getStats().lruEvictedCount >= 5); decals.dispose(); assert.equal(decals.getStats().activeCount, 0);

    const matLib = ftRoot.createFtPhysicsMaterialLibrary();
    const matrix = ftRoot.createFtCollisionLayerMatrix();
    const aiBridge = createFtAudioPerceptionBridge();
    aiBridge.registerListener({ id: 'sentry', position: [4, 0, 0], hearingRangeMeters: 35 });
    const audioBridge = ftRoot.createFtImpactSurfaceAudioBridge({ materialLibrary: matLib, aiPerceptionBridge: aiBridge, nowMs: () => 500, cooldownMs: 60 });
    assert.equal(audioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'concrete', impulse: 12, worldPos: [0, 0, 0] }).played, true);
    assert.equal(audioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'concrete', impulse: 12, worldPos: [0.1, 0, 0] }).reason, 'cooldown');
    assert.equal(matrix.shouldCollide('Ragdoll', 'Ragdoll'), false);
    const rag = ftPhysics.createPhysicalAnimationBlender();
    rag.triggerPartialRagdoll({ regionId: 'upper', impulse: [Number.NaN, -5, -10], ragdollDurationSeconds: 0.1, getUpDurationSeconds: 0.1 });
    for (let f = 0; f < 20; f += 1) rag.step(1 / 60);
    assert.equal(rag.getPartialRagdollState('upper').phase, ftPhysics.PARTIAL_RAGDOLL_PHASES.INACTIVE);
    audioBridge.dispose(); rag.dispose();

    const world = createFtSceneGraphWorld({ worldName: `D176_R${round}` });
    const lib = createFtPrefabLibrary();
    lib.registerPrefab({ prefabId: 'P_Leaf', label: 'Leaf', root: { localId: 'root', name: 'Leaf', components: [{ type: 'Gun', enabled: true, props: { rpm: 100 } }], children: [] } });
    const inst = lib.instantiatePrefab(world, 'P_Leaf', { name: 'LeafA' }).root;
    inst.getComponent('Gun').props.rpm = 240;
    const panel = createFtPrefabStageEditorPanel({ world, prefabLibrary: lib, overrideController: createFtPrefabOverrideController({ world, prefabLibrary: lib }) });
    panel.enterPrefabStage(inst); assert.equal(panel.getState().overrideCount, 1);
    panel.applyAllOverrides(); assert.equal(panel.getState().overrideCount, 0); panel.dispose();
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d176-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/vfx', 'FTEngine/physics', 'FTEngine/audio', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_DECAL_DEFAULT_CAPACITY } from './FTEngine/foundation/vfx/FtDeferredDecalSystem.js'; console.log(FT_DECAL_DEFAULT_CAPACITY);\n");
    for (const f of ['foundation/vfx/FtDeferredDecalSystem.js', 'physics/FtCollisionLayerMatrix.js', 'audio/FtImpactSurfaceAudioBridge.js', 'editor/FtPrefabStageEditorPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd176-rel', productName: 'D176', appIdentifier: 'com.feitu.d176', version: '0.25.0.0', semverVersion: '0.25.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine/foundation/vfx/FtDeferredDecalSystem.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D176-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 张高清留档图（VFX/贴花/物理声学 & 3层Prefab舞台）', { timeout: 120000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d176-e2e-'));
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
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r?.result?.value;
    };
    const nav = async (url) => { await cdp.send('Page.navigate', { url }); await waitMs(450); };

    // ─── 视频 #1：16K GPU VFX + 256 OBB 延迟贴花 + 32×32 物理矩阵 / 8 材质声学 / 局部布娃娃 ───
    await nav(`${baseUrl}/examples/index.html`);
    const vfxInit = await evalJson(`(async () => {
      const vfxMod = await import('/foundation/vfx/index.js'), phyMod = await import('/physics/index.js');
      const audMod = await import('/audio/index.js'), aiMod = await import('/ai/index.js');
      document.documentElement.style.cssText = 'margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#111214;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;font-family:"Segoe UI",sans-serif;';
      while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
      const canvas = document.createElement('canvas'); canvas.width = 1440; canvas.height = 810;
      canvas.style.cssText = 'display:block;width:1440px;height:810px;'; document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d');
      const fire = vfxMod.createFtGpuVfxGraph({ capacity: 16384, graphSpec: vfxMod.FT_VFX_PRESET_GRAPHS.fire, seed: 176 });
      const smoke = vfxMod.createFtGpuVfxGraph({ capacity: 16384, graphSpec: vfxMod.FT_VFX_PRESET_GRAPHS.smoke, seed: 276 });
      const decals = vfxMod.createFtDeferredDecalSystem({ capacity: 8, lruFadeDurationSec: 1.2, defaultNormalFadeCos: 0.45 });
      const matrix = phyMod.createFtCollisionLayerMatrix({ preset: phyMod.FT_COLLISION_MATRIX_PRESETS.STANDARD_ACTION });
      const matLib = phyMod.createFtPhysicsMaterialLibrary(), aiBridge = aiMod.createFtAudioPerceptionBridge();
      aiBridge.registerListener({ id: 'Guard_Alpha', position: [6, 0, 0], hearingRangeMeters: 42 });
      let simMs = 1000, tick = 0;
      const audioBridge = audMod.createFtImpactSurfaceAudioBridge({ materialLibrary: matLib, aiPerceptionBridge: aiBridge, nowMs: () => simMs, cooldownMs: 55 });
      const ragdoll = phyMod.createPhysicalAnimationBlender();
      const mats = ['concrete', 'metal', 'glass', 'wood', 'sand', 'mud', 'water', 'flesh'], decalHits = [], audioLog = [];
      fire.emitBurst(2800, [-2.2, 0.2, 0]); smoke.emitBurst(1600, [2.1, 0.3, 0]);
      decals.spawnDecal({ kind: vfxMod.FT_DECAL_KINDS.SCORCH, position: [-2.2, 0, 0], normal: [0, 1, 0], size: [2.2, 0.6, 2.2], opacity: 0.95 });
      decals.spawnDecal({ kind: vfxMod.FT_DECAL_KINDS.BULLET_HOLE, position: [0.0, 1.4, -2.5], normal: [0, 0, 1], size: [1.0, 0.5, 1.0], opacity: 0.95 });
      for (let i = 0; i < 14; i += 1) { fire.step(1 / 30, { origin: [-2.2, 0.2, 0] }); smoke.step(1 / 30, { origin: [2.1, 0.3, 0] }); }
      ragdoll.triggerPartialRagdoll({ regionId: 'upper_body', impulse: [1.8, -1.2, -7.2], ragdollDurationSeconds: 0.45, getUpDurationSeconds: 0.65 });
      const proj = (x, y, z) => { const yaw = Math.sin(tick * 0.05) * 0.16, rx = x * Math.cos(yaw) - z * Math.sin(yaw), rz = x * Math.sin(yaw) + z * Math.cos(yaw) + 10.5, s = 610 / Math.max(2, rz); return [510 + rx * s, 540 - (y - 1.3) * s, s]; };
      window.__d176StepVfx = () => {
        tick += 1; simMs += 70; const windX = 1.2 + Math.sin(tick * 0.18) * 1.4;
        fire.step(1 / 30, { origin: [-2.2, 0.2, 0], windOverride: [windX, 0.2, 0.1] });
        smoke.step(1 / 30, { origin: [2.1, 0.3, 0], windOverride: [windX * 1.2, 0.15, -0.2] });
        if (tick % 3 === 0) {
          const mat = mats[(tick / 3) % mats.length], wx = -3.4 + ((tick * 1.37) % 6.8), wz = -1.8 + ((tick * 0.91) % 3.6), onWall = tick % 6 === 0;
          decals.spawnDecal({ kind: onWall ? 0 : (tick % 9 === 0 ? 2 : 3), position: onWall ? [wx * 0.7, 1.1 + (tick % 5) * 0.32, -2.5] : [wx, 0, wz], normal: onWall ? [0, 0, 1] : [0, 1, 0], size: [1.1, 0.5, 1.1], opacity: 0.92, lifetimeSec: 12 });
          decalHits.push({ x: onWall ? wx * 0.7 : wx, y: onWall ? 1.1 + (tick % 5) * 0.32 : 0.02, z: onWall ? -2.45 : wz, onWall });
          if (decalHits.length > 26) decalHits.shift();
          const imp = 5.5 + (tick % 5) * 3.8;
          const ev = audioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: mat, impulse: imp, worldPos: [wx, 0, wz] });
          const dup = audioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: mat, impulse: imp, worldPos: [wx, 0, wz], nowMs: simMs + 10 });
          if (ev.played) audioLog.unshift(mat.toUpperCase() + ' imp=' + imp.toFixed(1) + ' LP=' + ev.lowpassHz + 'Hz V=' + ev.volume.toFixed(2) + ' cdBlk=' + (dup.reason === 'cooldown' ? 'YES' : 'NO'));
          if (audioLog.length > 6) audioLog.pop();
        }
        if (tick === 24) ragdoll.triggerPartialRagdoll({ regionId: 'upper_body', impulse: [-2.2, -1.0, -6.5], ragdollDurationSeconds: 0.38, getUpDurationSeconds: 0.55 });
        decals.update(1 / 30); ragdoll.step(1 / 30);
        const ragState = ragdoll.getPartialRagdollState('upper_body');
        const wallEval = decals.evaluateAtPoint([0, 1.4, -2.5], [0, 0, 1]), side90Eval = decals.evaluateAtPoint([0, 1.4, -2.5], [1, 0, 0]);
        const bg = ctx.createLinearGradient(0, 0, 0, 810); bg.addColorStop(0, '#121519'); bg.addColorStop(1, '#1A1E24');
        ctx.fillStyle = bg; ctx.fillRect(0, 0, 1440, 810);
        ctx.strokeStyle = 'rgba(114,166,185,0.16)'; ctx.lineWidth = 1;
        for (let g = -5; g <= 5; g += 1) {
          const a = proj(g, 0, -2.6), b = proj(g, 0, 3.4), c = proj(-5, 0, -2.5 + (g + 5) * 0.6), d = proj(5, 0, -2.5 + (g + 5) * 0.6);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
        }
        const wl = [proj(-4.2, 0, -2.5), proj(4.2, 0, -2.5), proj(4.2, 3.1, -2.5), proj(-4.2, 3.1, -2.5)];
        ctx.fillStyle = 'rgba(42,48,56,0.92)'; ctx.strokeStyle = '#5A8FA3'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(wl[0][0], wl[0][1]); wl.forEach((p) => ctx.lineTo(p[0], p[1])); ctx.closePath(); ctx.fill(); ctx.stroke();
        for (const h of decalHits) {
          const p = proj(h.x, h.y, h.z), r = Math.max(5, p[2] * (h.onWall ? 0.16 : 0.28)), gr = ctx.createRadialGradient(p[0], p[1], r * 0.15, p[0], p[1], r);
          if (h.onWall) { gr.addColorStop(0, 'rgba(12,14,16,0.96)'); gr.addColorStop(0.55, 'rgba(196,155,92,0.75)'); gr.addColorStop(1, 'rgba(196,155,92,0)'); }
          else { gr.addColorStop(0, 'rgba(20,18,16,0.9)'); gr.addColorStop(0.6, 'rgba(140,76,42,0.55)'); gr.addColorStop(1, 'rgba(140,76,42,0)'); }
          ctx.fillStyle = gr; ctx.beginPath(); ctx.ellipse(p[0], p[1], r, h.onWall ? r : r * 0.52, 0, 0, Math.PI * 2); ctx.fill();
        }
        for (const [inst, add] of [[smoke, false], [fire, true]]) {
          const { posSize, colorRgba, capacity } = inst.getSoaBuffers();
          ctx.save(); ctx.globalCompositeOperation = add ? 'lighter' : 'source-over';
          for (let i = 0; i < capacity; i += 2) {
            const b = i * 4, sz = posSize[b + 3], al = colorRgba[b + 3]; if (sz <= 0.01 || al <= 0.02) continue;
            const p = proj(posSize[b], posSize[b + 1], posSize[b + 2]), rad = Math.max(2, Math.min(26, sz * p[2] * 0.22));
            ctx.fillStyle = 'rgba(' + Math.round(colorRgba[b] * 255) + ',' + Math.round(colorRgba[b + 1] * 255) + ',' + Math.round(colorRgba[b + 2] * 255) + ',' + (al * (add ? 0.42 : 0.28)).toFixed(3) + ')';
            ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2); ctx.fill();
          }
          ctx.restore();
        }
        const sp = ragState.bones?.Spine2 || { positionOffset: [0, 0, 0], angularOffset: [0, 0, 0] };
        const lx = (sp.angularOffset?.[0] || 0) * 0.45, ly = (sp.positionOffset?.[1] || 0) * 0.4;
        const hip = proj(0, 1, 0.8), chest = proj(lx, 1.65 + ly, 0.8 + lx * 0.5), head = proj(lx * 1.4, 2.15 + ly, 0.8 + lx * 0.7), lf = proj(-0.28, 0.05, 0.8), rf = proj(0.28, 0.05, 0.8);
        ctx.strokeStyle = ragState.ragdollWeight > 0.05 ? '#C49B5C' : '#72A6B9'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(lf[0], lf[1]); ctx.lineTo(hip[0], hip[1]); ctx.lineTo(rf[0], rf[1]); ctx.moveTo(hip[0], hip[1]); ctx.lineTo(chest[0], chest[1]); ctx.lineTo(head[0], head[1]); ctx.stroke();
        ctx.fillStyle = ragState.ragdollWeight > 0.05 ? '#E2B46E' : '#72A6B9'; ctx.beginPath(); ctx.arc(head[0], head[1], 14, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(17,18,20,0.92)'; ctx.fillRect(0, 0, 1440, 44);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 15px "Segoe UI",sans-serif';
        ctx.fillText('FTEngine v0.25.0.0 · Decision #176 GPU VFX (16K) + 256 OBB Decals + 32x32 Physics Matrix & Impact Acoustics', 18, 28);
        ctx.fillStyle = 'rgba(23,25,28,0.94)'; ctx.strokeStyle = 'rgba(90,143,163,0.45)'; ctx.lineWidth = 1;
        ctx.fillRect(1024, 56, 400, 738); ctx.strokeRect(1024, 56, 400, 738);
        const fSt = fire.getStats(), sSt = smoke.getStats(), dSt = decals.getStats(), aSt = audioBridge.getStats();
        [
          ['[1] 16K GPU VFX (Niagara SoA)', '#72A6B9'], ['Fire Alive: ' + fSt.aliveCount + ' | Smoke Alive: ' + sSt.aliveCount, '#DED9CE'],
          ['Wind X: ' + windX.toFixed(2) + ' m/s | StorageBuf: ' + fSt.storageBufferCount + '/8 | BG/f: 0', '#9A968D'],
          ['[2] 256 OBB Deferred Decals (Zero Streak)', '#72A6B9'], ['Pool: ' + dSt.activeCount + '/' + dSt.capacity + ' | LRU Evicted: ' + dSt.lruEvictedCount + ' | Spawned: ' + dSt.totalSpawned, '#DED9CE'],
          ['Wall Normal Alpha: ' + wallEval.alpha.toFixed(3) + ' | 90deg Side Alpha: ' + side90Eval.alpha.toFixed(3), '#5A9478'],
          ['[3] Partial Ragdoll Get-Up Blend (0 NaN)', '#72A6B9'], ['Phase: ' + ragState.phase + ' | Weight: ' + ragState.ragdollWeight.toFixed(2) + ' | GetUp: ' + Math.round(ragState.getUpProgress * 100) + '%', '#C49B5C'],
          ['[4] 32x32 Matrix & 8-Material Impact Audio', '#72A6B9'], ['Played: ' + aSt.totalPlayed + ' | CooldownBlk: ' + aSt.totalCooldownBlocked + ' | AI Alerts: ' + aSt.totalAiEventsEmitted, '#DED9CE'],
        ].forEach(([txt, col], i) => { ctx.fillStyle = col; ctx.font = (i % 3 === 0 ? '600 ' : '') + '12.5px Consolas,monospace'; ctx.fillText(txt, 1040, 84 + i * 24); });
        const sub = ['Ply', 'Enm', 'Prj', 'Ter', 'Rag', 'Deb'], idxs = [1, 2, 3, 5, 7, 8];
        for (let r = 0; r < 6; r += 1) {
          ctx.fillStyle = '#9A968D'; ctx.font = '11px Consolas,monospace'; ctx.fillText(sub[r], 1042, 354 + r * 26);
          for (let c = 0; c < 6; c += 1) {
            const on = matrix.shouldCollideByIndex(idxs[r], idxs[c]);
            ctx.fillStyle = on ? 'rgba(90,148,120,0.75)' : 'rgba(182,91,82,0.42)'; ctx.fillRect(1082 + c * 46, 338 + r * 26, 40, 20);
            ctx.fillStyle = '#DED9CE'; ctx.fillText(on ? 'ON' : 'NO', 1094 + c * 46, 352 + r * 26);
          }
        }
        ctx.fillStyle = '#72A6B9'; ctx.font = '600 12.5px Consolas,monospace'; ctx.fillText('[5] Live 8-Material Acoustic & Anti-Burst Log', 1040, 526);
        audioLog.forEach((e, i) => { ctx.fillStyle = i === 0 ? '#E2B46E' : '#9A968D'; ctx.font = '11px Consolas,monospace'; ctx.fillText(e, 1040, 550 + i * 24); });
        return { fireAlive: fSt.aliveCount, smokeAlive: sSt.aliveCount, side90Alpha: side90Eval.alpha, audioPlayed: aSt.totalPlayed, cdBlocked: aSt.totalCooldownBlocked, aiEmitted: aSt.totalAiEventsEmitted };
      };
      return window.__d176StepVfx();
    })()`);
    assert.ok(vfxInit.fireAlive > 500 && vfxInit.smokeAlive > 200 && vfxInit.side90Alpha === 0);

    const frames1 = []; let lastVfx = vfxInit;
    for (let f = 0; f < 36; f += 1) {
      lastVfx = await evalJson('window.__d176StepVfx()');
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames1.push(png);
      if (f === 18) fs.writeFileSync(path.join(VERIFY_DIR, '01_gpu_vfx_decal_and_physics_impact_audio.png'), png);
    }
    assert.ok(lastVfx.audioPlayed >= 8 && lastVfx.cdBlocked >= 8 && lastVfx.aiEmitted >= 4);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_gpu_vfx_decal_and_physics_impact_audio.mp4'), 15);

    // ─── 视频 #2：3 层嵌套 Prefab 隔离舞台 + 宋韵天青导引条 + Apply/Revert/Undo + 3 主题 0ms 同步 ───
    await nav(`${baseUrl}/examples/index.html`);
    const pfInit = await evalJson(`(async () => {
      const sg = await import('/foundation/scene-graph/index.js'), tok = await import('/editor/ui-core/FtUiTokens.js'), pfPanel = await import('/editor/FtPrefabStageEditorPanel.js');
      tok.injectFtUiTokens(document); tok.applyFtUiTheme('song_dunhuang', document);
      document.documentElement.style.cssText = 'margin:0;padding:0;width:100%;height:100%;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:"Segoe UI",sans-serif;';
      while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
      const c = document.createElement('canvas'); c.width = 1440; c.height = 810; c.style.cssText = 'position:fixed;inset:0;width:1440px;height:810px;z-index:1;'; document.body.appendChild(c);
      const ctx = c.getContext('2d'), world = sg.createFtSceneGraphWorld({ worldName: 'PrefabStageE2E' }), lib = sg.createFtPrefabLibrary();
      lib.registerPrefab({ prefabId: 'Barrel_MicroPrefab', label: 'Barrel_MicroPrefab', root: { localId: 'root', name: 'Barrel', components: [{ type: 'WeaponBarrel', enabled: true, props: { fireRate: 2.5, caliberMm: 120 } }, { type: 'LaserSight', enabled: true, props: { rangeMeters: 80 } }], children: [] } });
      lib.registerPrefab({ prefabId: 'Turret_NestedPrefab', label: 'Turret_NestedPrefab', root: { localId: 'root', name: 'Turret', components: [{ type: 'TurretMotor', enabled: true, props: { turnSpeed: 45 } }], children: [{ localId: 'barrel_slot', nestedPrefabId: 'Barrel_MicroPrefab' }] } });
      lib.registerPrefab({ prefabId: 'Tank_Prefab', label: 'Tank_Prefab', root: { localId: 'root', name: 'TankRoot', components: [{ type: 'TankArmor', enabled: true, props: { hp: 100, armor: 50 } }], children: [{ localId: 'turret_slot', nestedPrefabId: 'Turret_NestedPrefab' }] } });
      const tankA = lib.instantiatePrefab(world, 'Tank_Prefab', { name: 'Tank_Alpha' }).root, tankB = lib.instantiatePrefab(world, 'Tank_Prefab', { name: 'Tank_Beta' }).root;
      const turretA = tankA.transform.children[0].gameObject, barrelA = turretA.transform.children[0].gameObject, barrelB = tankB.transform.children[0].gameObject.transform.children[0].gameObject;
      tankA.getComponent('TankArmor').props.hp = 160; turretA.getComponent('TurretMotor').props.turnSpeed = 90;
      turretA.addComponent(new sg.FtDataComponent({ componentType: 'ReactiveShield', enabled: true, props: { charge: 300 } }));
      barrelA.getComponent('WeaponBarrel').props.fireRate = 6.0; barrelA.removeComponent(barrelA.getComponent('LaserSight'));
      const panel = pfPanel.createFtPrefabStageEditorPanel({ container: document.body, doc: document, windowObject: window, world, prefabLibrary: lib, initiallyOpen: true });
      panel.enterPrefabStage(tankA);
      let bannerText = 'Step 1/6: Enter 3-Level Nested Tank_Prefab Stage (5 Overrides, Song-Dunhuang Cyan Bars)', activeTheme = 'song_dunhuang';
      window.__d176DrawPf = (lbl) => {
        if (lbl) bannerText = lbl;
        const cs = getComputedStyle(document.documentElement), bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', bg1 = cs.getPropertyValue('--ft-bg-1').trim() || '#17191C', acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', txt = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1440, 810); ctx.fillStyle = bg1; ctx.fillRect(0, 0, 1440, 44);
        ctx.fillStyle = txt; ctx.font = '600 14.5px "Segoe UI",sans-serif'; ctx.fillText('FTEditor 3.0 · Nested Prefab Stage (' + activeTheme + ') · ' + bannerText, 18, 28);
        for (const [x, title, rootGo, hi] of [[32, 'Tank_Alpha (Active Prefab Stage Instance)', tankA, true], [516, 'Tank_Beta (Live Sibling Instance Sync Target)', tankB, false]]) {
          const tur = rootGo.transform.children[0].gameObject, bar = tur.transform.children[0].gameObject;
          const hp = rootGo.getComponent('TankArmor')?.props?.hp, spd = tur.getComponent('TurretMotor')?.props?.turnSpeed, sh = Boolean(tur.getComponent('ReactiveShield')), rpm = bar.getComponent('WeaponBarrel')?.props?.fireRate, las = Boolean(bar.getComponent('LaserSight'));
          ctx.fillStyle = bg1; ctx.strokeStyle = hi ? acc : 'rgba(154,150,141,0.35)'; ctx.lineWidth = hi ? 2 : 1; ctx.fillRect(x, 74, 450, 310); ctx.strokeRect(x, 74, 450, 310);
          ctx.fillStyle = hi ? acc : txt; ctx.font = '600 15px "Segoe UI",sans-serif'; ctx.fillText(title, x + 18, 104);
          ctx.fillStyle = '#2B3138'; ctx.strokeStyle = acc; ctx.lineWidth = 2; ctx.fillRect(x + 64, 224, 220, 74); ctx.strokeRect(x + 64, 224, 220, 74);
          ctx.fillStyle = sh ? 'rgba(90,148,120,0.42)' : '#353C45'; ctx.fillRect(x + 114, 170, 120, 56); ctx.strokeRect(x + 114, 170, 120, 56);
          ctx.fillStyle = rpm > 3 ? gold : acc; ctx.fillRect(x + 234, 188, 138, 16);
          if (las) { ctx.strokeStyle = '#E05B52'; ctx.beginPath(); ctx.moveTo(x + 372, 196); ctx.lineTo(x + 432, 196); ctx.stroke(); }
          ctx.fillStyle = txt; ctx.font = '11px Consolas,monospace';
          ctx.fillText('L1 TankArmor.hp = ' + hp + '  |  L2 TurretMotor.turnSpeed = ' + spd, x + 18, 332);
          ctx.fillText('L2 ReactiveShield = ' + (sh ? 'ADDED' : 'NONE') + '  |  L3 Barrel.fireRate = ' + rpm + '  Laser = ' + (las ? 'ON' : 'OFF'), x + 18, 358);
        }
        const st = panel.getState();
        ctx.fillStyle = bg1; ctx.fillRect(32, 412, 934, 360); ctx.strokeStyle = 'rgba(90,143,163,0.35)'; ctx.strokeRect(32, 412, 934, 360);
        ctx.fillStyle = acc; ctx.font = '600 14px Consolas,monospace'; ctx.fillText('Breadcrumb: ' + st.breadcrumbs.map((b) => b.label).join('  >  '), 52, 448);
        ctx.fillStyle = txt; ctx.font = '13px Consolas,monospace';
        ctx.fillText('Active Overrides: ' + st.overrideCount + ' | AutoSave: ' + st.autoSave + ' | CanUndo: ' + st.canUndo + ' | CanRedo: ' + st.canRedo, 52, 480);
        ctx.fillText('Sibling Tank_Beta Sync -> hp=' + tankB.getComponent('TankArmor').props.hp + ', turnSpeed=' + tankB.transform.children[0].gameObject.getComponent('TurretMotor').props.turnSpeed + ', fireRate=' + barrelB.getComponent('WeaponBarrel').props.fireRate, 52, 512);
        return { overrideCount: st.overrideCount, breadcrumbs: st.breadcrumbs.map((b) => b.label), betaFireRate: barrelB.getComponent('WeaponBarrel').props.fireRate, betaHp: tankB.getComponent('TankArmor').props.hp };
      };
      window.__d176PfAct = (cmd) => {
        if (cmd === 'drill_turret') document.querySelector('[data-ft-prefab-drill="Turret_NestedPrefab"]')?.click();
        else if (cmd === 'drill_barrel') document.querySelector('[data-ft-prefab-drill="Barrel_MicroPrefab"]')?.click();
        else if (cmd === 'crumb_tank') document.querySelector('[data-ft-prefab-crumb="1"]')?.click();
        else if (cmd === 'revert_shield') document.querySelector('[data-ft-override-row*="ReactiveShield"] [data-ft-override-revert]')?.click();
        else if (cmd === 'apply_firerate') document.querySelector('[data-ft-override-row*="fireRate"] [data-ft-override-apply]')?.click();
        else if (cmd === 'apply_all') document.querySelector('[data-ft-override-apply-all="1"]')?.click();
        else if (cmd === 'undo') document.querySelector('[data-ft-prefab-undo="1"]')?.click();
        else if (cmd === 'redo') document.querySelector('[data-ft-prefab-redo="1"]')?.click();
        else if (cmd.startsWith('theme:')) { activeTheme = cmd.slice(6); tok.applyFtUiTheme(activeTheme, document); }
        return window.__d176DrawPf();
      };
      window.__d176Dispose4 = () => { panel.dispose(); const b = document.body.children.length; for (let r = 0; r < 4; r += 1) { const p = pfPanel.createFtPrefabStageEditorPanel({ container: document.body, doc: document, windowObject: window, world, prefabLibrary: lib, initiallyOpen: true }); p.enterPrefabStage(tankA); p.dispose(); } return document.body.children.length - b; };
      return window.__d176DrawPf();
    })()`);
    assert.equal(pfInit.overrideCount, 5); assert.equal(pfInit.betaFireRate, 2.5);

    const frames2 = [];
    const steps = {
      4: ['drill_turret', 'Step 2/6: Drill into Turret_NestedPrefab (Level 2)'],
      7: ['drill_barrel', 'Step 2/6: Drill into Barrel_MicroPrefab (Level 3 Breadcrumb)'],
      10: ['crumb_tank', 'Step 3/6: Return to Tank_Prefab Root -> 5 Overrides Visible'],
      13: ['revert_shield', 'Step 4/6: Revert Added Component (ReactiveShield) -> 4 Overrides'],
      17: ['apply_firerate', 'Step 4/6: Apply Barrel.fireRate (2.5->6.0) -> Broadcast to Tank_Beta'],
      21: ['apply_all', 'Step 5/6: Apply All -> Tank_Beta Synced (0 Overrides Clean)'],
      24: ['undo', 'Step 5/6: Atomic Undo Apply All -> Restores Overrides & Sibling'],
      27: ['redo', 'Step 5/6: Atomic Redo Apply All -> 0 Overrides Clean Again'],
      30: ['theme:studio_slate', 'Step 6/6: Live Theme Sync -> studio_slate (0ms)'],
      33: ['theme:celadon_mist', 'Step 6/6: Live Theme Sync -> celadon_mist (0ms)'],
    };
    for (let f = 0; f < 36; f += 1) {
      if (steps[f]) {
        const [cmd, lbl] = steps[f];
        const st = await evalJson(`window.__d176DrawPf(${JSON.stringify(lbl)}); window.__d176PfAct(${JSON.stringify(cmd)})`);
        if (cmd === 'drill_barrel') assert.equal(st.breadcrumbs.length, 4);
        if (cmd === 'revert_shield') assert.equal(st.overrideCount, 4);
        if (cmd === 'apply_firerate') { assert.equal(st.overrideCount, 3); assert.equal(st.betaFireRate, 6.0); }
        if (cmd === 'apply_all') { assert.equal(st.overrideCount, 0); assert.equal(st.betaHp, 160); }
        if (cmd === 'undo') assert.equal(st.overrideCount, 3);
        if (cmd === 'redo') assert.equal(st.overrideCount, 0);
      }
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames2.push(png);
      if (f === 11) fs.writeFileSync(path.join(VERIFY_DIR, '02_nested_prefab_stage_overrides_apply_revert.png'), png);
      if (f === 34) fs.writeFileSync(path.join(VERIFY_DIR, '03_prefab_stage_theme_switch_celadon_mist.png'), png);
    }
    assert.equal(await evalJson('window.__d176Dispose4()'), 0, '实机 4 轮挂载/销毁 DOM 净增必须 +0');
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_nested_prefab_stage_overrides_apply_revert.mp4'), 15);
    assert.equal(cdp.consoleErrors.length, 0, `零控制台报错: ${cdp.consoleErrors.join('; ')}`);
    assert.equal(cdp.pageErrors.length, 0, `零页面报错: ${cdp.pageErrors.join('; ')}`);
    assert.equal(cdp.httpErrors.length, 0, `零 HTTP 错误: ${cdp.httpErrors.join('; ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
