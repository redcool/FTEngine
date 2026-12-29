// Decision141GiUltimateQaE2E.test.mjs — 决策 #141 Wave 2 (T-20261229-026) FTEngineQA 红军白盒审计 + 靶点A/B/C回归 + 实机 WebGPU 零BindGroup与高清图留档终验（<=380L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  BUILTIN_COMPONENT_SCHEMAS, FT_GI_VOLUME_SCHEMA, FT_TRANSACTION_OPS,
  createFtSceneGraphWorld, createFtComponentRegistry, createFtPrefabLibrary,
  createFtSceneTransactionBus, serializeWorld, deserializeWorld,
} from '../foundation/scene-graph/index.js';
import { FT_GOM_MCP_TOOL_NAMES, createFtSceneAgentToolExecutor } from '../mcp/FtSceneAgentTools.js';
import {
  FT_GI_VOLUME_SH16_PRESETS, DEFAULT_GI_GLOBAL_BASELINE,
  computeGiVolumeBoxWeight, evaluateGiVolumesAtPoint, evaluateSh16VolumeIrradianceCpu,
  evaluateGiVolumesFromEcsWorld, softReinhardHuePreserveCpu, createWebGpuMicroLumenPass,
  DYNAMIC_GI_MODES, createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';
import { evalFtPbrSpecularAaRoughnessCpu } from '../foundation/pbr-core/index.js';
import { WGSL_VM_SS_GTAO_CONTACT_COMPUTE, WGSL_VM_SS_GTAO_BLUR_COMPUTE } from '../foundation/virtual-mesh/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd141-gi-ultimate-verify');

const findFreePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
      const p = path.join(r, ...sub);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}
function walkJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'node_modules' && ent.name !== 'tmp' && !ent.name.startsWith('.')) walkJsFiles(full, out); }
    else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
  }
  return out;
}
/** 1:1 复刻 VirtualMeshTileResolveHelpersWgsl.js ftEvalTileSh16Irradiance WGSL 求值公式（校验 CPU/GPU 轴向严格等价）。 */
function evalGpuTileSh16IrradianceExact(sh9Vec4, b3Vec4, dir3) {
  const len = Math.hypot(dir3[0], dir3[1], dir3[2]) || 1;
  const x = dir3[0] / len, y = dir3[1] / len, z = dir3[2] / len;
  const xx = x * x, yy = y * y, zz = z * z;
  const b9 = [0.282095, 0.488603 * y, 0.488603 * z, 0.488603 * x, 1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * zz - 1), 1.092548 * x * z, 0.546274 * (xx - yy)];
  const b3 = [0.590044 * (3 * xx - zz) * z, 2.890611 * x * z * y, 0.457046 * z * (4 * yy - xx - zz), 0.373176 * y * (2 * yy - 3 * xx - 3 * zz), 0.457046 * x * (4 * yy - xx - zz), 1.445306 * (xx - zz) * y, 0.590044 * (xx - 3 * zz) * x];
  const out = [0, 0, 0];
  for (let k = 0; k < 9; k += 1) for (let c = 0; c < 3; c += 1) out[c] += sh9Vec4[k * 4 + c] * b9[k];
  for (let k = 0; k < 7; k += 1) for (let c = 0; c < 3; c += 1) out[c] += b3Vec4[k * 4 + c] * b3[k];
  return [Math.max(out[0], 0.015), Math.max(out[1], 0.018), Math.max(out[2], 0.024)];
}

function createMockWebGpuEnv() {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ||= { COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 };
  let liveBuffers = 0, liveTextures = 0, bindGroups = 0;
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({ sampler: true }),
    createBindGroup: () => { bindGroups += 1; return { id: bindGroups }; },
    createBuffer: ({ size = 16 } = {}) => { liveBuffers += 1; let d = false; return { size, destroy: () => { if (!d) { d = true; liveBuffers -= 1; } } }; },
    createTexture: ({ size = [1, 1, 1], mipLevelCount = 1 } = {}) => {
      liveTextures += 1; let d = false;
      return { size, mipLevelCount, createView: (opt = {}) => ({ texSize: size, ...opt }), destroy: () => { if (!d) { d = true; liveTextures -= 1; } } };
    },
    queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  const encoder = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  return { device, encoder, get liveBuffers() { return liveBuffers; }, get liveTextures() { return liveTextures; }, get bindGroups() { return bindGroups; }, resetBindGroups() { bindGroups = 0; } };
}

class QaCdpClient {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d141-qa] ws close:', err?.message || err); } }
}

test('D141-QA-01 [P0]: 靶点A/C 静态红军审计 — GTAO 正交防NaN + 全仓0处.r误读 + MicroLumen depV键 + 3张1440×810高清图留档', () => {
  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('let orthoDown = cross(N, tRight);'));
  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('latVec / max(length(latVec), 1e-6)'));
  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('bRaw / max(length(bRaw), 1e-6)'));
  assert.ok(WGSL_VM_SS_GTAO_BLUR_COMPUTE.includes('vec4<f32>(0.5, 0.5, 0.5, center.a)'));
  assert.ok(WGSL_VM_SS_GTAO_BLUR_COMPUTE.includes('normalize(sumBn)'));

  const badAoReads = [];
  for (const dir of ['foundation', 'rendering', 'editor']) {
    for (const f of walkJsFiles(path.join(ENGINE_ROOT, dir))) {
      const src = fs.readFileSync(f, 'utf8');
      if (/(?:ssAoContact|ssAoTex|gtaoTex)\s*(?:,\s*[^)]+\))?\s*\.\s*[rg]\b/.test(src)) badAoReads.push(path.relative(ENGINE_ROOT, f));
    }
  }
  assert.deepEqual(badAoReads, [], `发现残留对 GTAO 纹理误读 .r/.g: ${badAoReads.join(', ')}`);

  const mlSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'dynamic-gi', 'MicroLumenCompositePass.js'), 'utf8');
  assert.ok(mlSrc.includes('c.dp === depV') && mlSrc.includes('dp: depV'), 'MicroLumenCompositePass 缓存键必须包含 depV');
  assert.ok(mlSrc.includes('-2.0 * invVp16[8 + r]'), 'MicroLumenCompositePass 必须包含 Reversed-Z 矩阵对齐');

  for (const [rel, maxL] of [
    ['foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js', 420],
    ['foundation/dynamic-gi/FtGiVolumeSystem.js', 320],
    ['foundation/dynamic-gi/MicroLumenCompositePass.js', 240],
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出 ${maxL}L 上限`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\)/.test(src), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含 .innerHTML`);
  }
  assert.ok(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).length <= 380, 'QA 测试文件超出 380L');

  for (const shot of ['01_gi_volume_indoor_sh16_ibl.png', '02_soft_reinhard_emissive_1bounce.png', '03_micro_lumen_hybrid_ddgi_colormip.png']) {
    const p = path.join(VERIFY_DIR, shot);
    assert.ok(fs.existsSync(p), `缺少高清留档图: ${shot}`);
    const buf = fs.readFileSync(p);
    assert.ok(buf.length > 100000 && buf.readUInt32BE(16) >= 1440 && buf.readUInt32BE(20) >= 810, `${shot} 尺寸或体积不达标`);
  }
});

test('D141-QA-02 [P0]: 靶点B — SH16 L0~L3 全方向 CPU/GPU 1:1 严格一致 + 多优先级/blendDistance=0 压测 + FtGiVolume --release 0 B', async () => {
  const dirs26 = [];
  for (const sx of [-1, 0, 1]) for (const sy of [-1, 0, 1]) for (const sz of [-1, 0, 1]) if (sx || sy || sz) dirs26.push([sx, sy, sz]);
  for (const presetId of Object.keys(FT_GI_VOLUME_SH16_PRESETS)) {
    const ev = evaluateGiVolumesAtPoint([0, 0, 0], [{
      center: [0, 0, 0], boundsSize: [10, 10, 10], blendDistance: 0, priority: 10, enabled: true,
      sh16PresetId: presetId, sh16Tint: '#ffd9b3', sh16Intensity: 1.25,
    }], DEFAULT_GI_GLOBAL_BASELINE);
    for (const d of dirs26) {
      const cpu = evaluateSh16VolumeIrradianceCpu(ev.sh16Coeffs, d);
      const gpu = evalGpuTileSh16IrradianceExact(ev.sh9Vec4, ev.sh16Band3Vec4, d);
      const floorRgb = [0.015, 0.018, 0.024];
      for (let c = 0; c < 3; c += 1) {
        const cpuFloored = Math.max(cpu[c], floorRgb[c]);
        assert.ok(Math.abs(cpuFloored - gpu[c]) < 1e-4, `SH16 CPU/GPU 不一致 preset=${presetId} dir=${d} ch=${c}: cpu=${cpuFloored} gpu=${gpu[c]}`);
      }
    }
  }

  assert.equal(computeGiVolumeBoxWeight([0, 0, 0], [0, 0, 0], [4, 4, 4], 0), 1);
  assert.equal(computeGiVolumeBoxWeight([2.001, 0, 0], [0, 0, 0], [4, 4, 4], 0), 0);
  const multiVols = [
    { center: [0, 0, 0], boundsSize: [20, 20, 20], blendDistance: 0, priority: 1, enabled: true, sh16PresetId: 'outdoor_daylight', skyVisibility: 0.8, iblCubemapId: 'ibl_outdoor_sky' },
    { center: [0, 0, 0], boundsSize: [10, 10, 10], blendDistance: 0, priority: 50, enabled: false, sh16PresetId: 'cave_torch_warm', skyVisibility: 0.01, iblCubemapId: 'ibl_cave_warm' },
    { center: [0, 0, 0], boundsSize: [8, 8, 8], blendDistance: 0, priority: 12, enabled: true, sh16PresetId: 'indoor_dark_room', skyVisibility: 0.15, iblCubemapId: 'ibl_indoor_dark_room' },
    { center: [0, 0, 0], boundsSize: [3, 3, 3], blendDistance: 2.0, priority: 30, enabled: true, sh16PresetId: 'cave_torch_warm', skyVisibility: 0.05, iblCubemapId: 'ibl_cave_warm' },
  ];
  assert.equal(evaluateGiVolumesAtPoint([0, 0, 0], multiVols, DEFAULT_GI_GLOBAL_BASELINE).primaryIblId, 'ibl_cave_warm');
  const rMid = evaluateGiVolumesAtPoint([3.6, 0, 0], multiVols, DEFAULT_GI_GLOBAL_BASELINE);
  assert.equal(rMid.primaryIblId, 'ibl_indoor_dark_room', '禁用 priority=50 不得生效');
  assert.ok(Math.abs(rMid.skyVisibility - 0.15) < 1e-5);

  assert.equal(BUILTIN_COMPONENT_SCHEMAS.length, 9);
  assert.equal(FT_GI_VOLUME_SCHEMA.type, 'FtGiVolume');
  const registry = createFtComponentRegistry();
  const world = createFtSceneGraphWorld({ worldName: 'D141QaWorld' });
  const prefabLib = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
  const mcp = createFtSceneAgentToolExecutor({ world, registry, prefabLibrary: prefabLib, bus });
  const go = world.createGameObject('GiZone_Qa');
  go.addComponent(registry.instantiate('FtGiVolume', { center: [0, 0, 0], boundsSize: [6, 6, 6], blendDistance: 0, priority: 9, skyVisibility: 0.12 }).component);
  assert.equal(mcp.executeGomTool(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, {
    command: { op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'FtGiVolume', field: 'skyVisibility', value: 0.07 },
  }).ok, true);
  assert.ok(Math.abs(evaluateGiVolumesFromEcsWorld(world, [0, 0, 0]).skyVisibility - 0.07) < 1e-5);
  const w2 = createFtSceneGraphWorld({ worldName: 'D141QaWorldCopy' });
  deserializeWorld(serializeWorld(world, { registry, prefabLibrary: prefabLib }), { world: w2, registry, prefabLibrary: prefabLib });
  assert.ok(Math.abs(evaluateGiVolumesFromEcsWorld(w2, [0, 0, 0]).skyVisibility - 0.07) < 1e-5);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRel = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d141-rel-'));
  try {
    const src = path.join(tmpRel, 'game'), out = path.join(tmpRel, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d141-gi-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtFrameDebuggerPreview.js'), path.join(src, 'FTEngine', 'editor', 'FtFrameDebuggerPreview.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd141-gi-strip', productName: 'FTEngine D141 Audit', appIdentifier: 'com.feitu.d141audit',
        version: '0.11.1.0', semverVersion: '0.11.1', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor', 'FtFrameDebuggerPreview.js')), false, '编辑期文件必须 --release 0 B 物理剥离');
  } finally {
    fs.rmSync(tmpRel, { recursive: true, force: true });
  }
});

test('D141-QA-03 [P0]: 靶点C — Soft-Reinhard 保色数学 + SpecularAA 上界 + depV 切换精准重建 BindGroup + 4轮5模式 +0/+0', () => {
  const out = softReinhardHuePreserveCpu([10, 1, 0], 2.4);
  const luma = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
  assert.ok(luma < 2.4 && luma > 1.7 && Math.abs(out[0] / out[1] - 10.0) < 1e-5 && out[2] === 0);
  const extreme = softReinhardHuePreserveCpu([1e6, 5e5, 1e5], 2.4);
  assert.ok(extreme.every((v) => Number.isFinite(v) && v >= 0) && (0.2126 * extreme[0] + 0.7152 * extreme[1] + 0.0722 * extreme[2]) < 2.4);

  const r0 = evalFtPbrSpecularAaRoughnessCpu(0.1, 0.0, { enabled: true, strength: 1.0, maxVariance: 0.18 });
  const r1 = evalFtPbrSpecularAaRoughnessCpu(0.1, 0.05, { enabled: true, strength: 1.0, maxVariance: 0.18 });
  const r2 = evalFtPbrSpecularAaRoughnessCpu(0.1, 10.0, { enabled: true, strength: 1.0, maxVariance: 0.18 });
  assert.ok(r0 < r1 && r1 < r2 && Math.abs(r2 - Math.sqrt(0.01 + 0.18)) < 1e-6);

  const env = createMockWebGpuEnv();
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const pyrShared = { id: 'pyr' }, irrShared = { id: 'irr' }, hdrS = { id: 'hs' }, hdrD = { id: 'hd' }, depthS = { id: 'ds' }, aoS = { id: 'as' };
  let curDepV = { id: 'ddgi_dep_v1' };
  const mockPyr = { encodeBuild: () => pyrShared, getSampler: () => ({ id: 'samp' }) };
  const mockDdgi = {
    encodeUpdate: () => {}, getIrradianceView: () => irrShared, getDepthView: () => curDepV,
    atlasSampler: { id: 'ddgiSamp' },
    getStats: () => ({ giIntensity: 0.5, origins: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], spacings: [4, 12, 36] }),
  };
  const mlPass = createWebGpuMicroLumenPass({ device: env.device, colorPyramidPass: mockPyr, ddgiSystem: mockDdgi });
  const frameArgs = { width: 1280, height: 720, hdrSrcView: hdrS, hdrDstView: hdrD, mergedDepthView: depthS, ssAoContactView: aoS, vp16: idMat, invVp16: idMat, camPos3: [0, 2, 5], sunDir3: [0.5, 0.7, 0.4] };
  assert.equal(mlPass.encode(env.encoder, frameArgs), true);
  assert.equal(mlPass.getStats().bindGroupCreateCount, 1);
  for (let i = 0; i < 15; i += 1) mlPass.encode(env.encoder, frameArgs);
  assert.equal(mlPass.getStats().bindGroupCreateCount, 1, '视图不变连续 15 帧不得重建 BindGroup');
  curDepV = { id: 'ddgi_dep_v2' };
  mlPass.encode(env.encoder, frameArgs);
  assert.equal(mlPass.getStats().bindGroupCreateCount, 2, 'ddgiSystem.getDepthView() 切换必须触发 BindGroup 重建');
  mlPass.dispose();
  assert.equal(env.liveBuffers, 0);
  assert.equal(env.liveTextures, 0);

  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const all5 = [DYNAMIC_GI_MODES.SH16, DYNAMIC_GI_MODES.COLOR_MIPMAP_GLOBAL, DYNAMIC_GI_MODES.COLOR_MIPMAP, DYNAMIC_GI_MODES.MICRO_LUMEN, DYNAMIC_GI_MODES.CLIPMAP_DDGI];
  for (let r = 0; r < 4; r += 1) {
    const sw = createWebGpuDynamicGiSwitcher({ device: env.device, configRegistry: reg });
    let ping = 0;
    for (let mIdx = 0; mIdx < all5.length; mIdx += 1) {
      sw.setMode(all5[mIdx]);
      sw.encodeOverlay(env.encoder, {
        width: 1280, height: 720, vp16: idMat, prevVp16: idMat, invVp16: idMat,
        camPos3: [0, 4, 12], sunDir3: [0.5, 0.7, 0.4], mergedDepthView: depthS, ssAoContactView: aoS, frameCounter: r * 10 + mIdx + 1,
        hdrGammaBlit: { getHdrView: () => (ping === 0 ? hdrS : hdrD), getScratchHdrView: () => (ping === 0 ? hdrD : hdrS), swapHdrPingPong: () => { ping ^= 1; } },
      });
    }
    sw.dispose();
    assert.equal(env.liveBuffers, 0, `第 ${r + 1} 轮 5 模式销毁后 GPUBuffer 须归零`);
    assert.equal(env.liveTextures, 0, `第 ${r + 1} 轮 5 模式销毁后 GPUTexture 须归零`);
  }
  assert.equal(reg.listenerCount, 0);
});

test('D141-QA-04 [P0]: 隔离无头 Chromium 实机 WebGPU — micro_lumen 稳态 0 BindGroup + hwGpuMs<=1.2ms + 4轮5模式 0报错/0 404', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实 WebGPU 实机验收');
  const devPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d141-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort), '--no-commercial'], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;
  try {
    const url = `http://127.0.0.1:${devPort}/examples/v1000-unified-4track-webgpu-hybrid-demo.html`;
    await waitHttpOk(url);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d141-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new QaCdpClient(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__BG_COUNT__ = 0; window.__GPU_ERRORS__ = [];
        if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) {
          const orig = GPUDevice.prototype.createBindGroup;
          GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return orig.apply(this, a); };
        }
        if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype?.requestDevice) {
          const origReq = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function(...a) {
            const dev = await origReq.apply(this, a);
            dev.addEventListener?.('uncapturederror', (ev) => window.__GPU_ERRORS__.push(ev?.error?.message || String(ev)));
            return dev;
          };
        }
      })();`,
    });
    await cdp.send('Page.navigate', { url });

    let ready = false;
    for (let i = 0; i < 150; i += 1) {
      const st = await cdp.eval(`(() => ({ ok: Boolean(window.__FT_HYBRID_BENCH__ && window.__FT_GI_DEBUG__), err: document.getElementById('err')?.textContent || '' }))()`);
      if (st?.err) throw new Error(`v1000 页面报错: ${st.err}`);
      if (st?.ok) { ready = true; break; }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(ready, true, 'v1000 未在超时前就绪');
    const waitFrames = (n) => cdp.eval(`new Promise((r) => { let i = 0; const f = () => { if (++i >= ${n}) r(true); else requestAnimationFrame(f); }; requestAnimationFrame(f); })`);
    await cdp.eval(`window.__FT_HYBRID_BENCH__.enterGiVolumeDarkRoom(); window.__FT_HYBRID_BENCH__.setGiQualityTier('ultra_micro_lumen');`);
    await waitFrames(18);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitFrames(25);
    const metrics = await cdp.eval(`(() => { const b = window.__FT_HYBRID_BENCH__, ev = b.evaluateGiVolumeAt([3.8, 3.6, -17.5]); return { bg25: window.__BG_COUNT__, mode: b.getGiMode(), skyVis: ev.skyVisibility, gpuTiming: b.getStats().vm?.gpuTiming }; })()`);
    assert.equal(metrics.mode, 'micro_lumen');
    assert.equal(metrics.bg25, 0, `micro_lumen 稳态 25 帧 createBindGroup 须为 0，实测 ${metrics.bg25}`);
    assert.ok(Math.abs(metrics.skyVis - 0.14) < 1e-4, `暗房天光可见度应为 0.14，实测 ${metrics.skyVis}`);
    if (metrics.gpuTiming?.supported && metrics.gpuTiming.totalGpuMs > 0) assert.ok(metrics.gpuTiming.totalGpuMs <= 1.2, `微 Lumen 硬件总 GPU 耗时应 <= 1.2ms，实测 ${metrics.gpuTiming.totalGpuMs}ms`);
    for (let r = 0; r < 4; r += 1) for (const m of ['sh16', 'color_mipmap_global', 'color_mipmap', 'micro_lumen', 'clipmap_ddgi']) { await cdp.eval(`window.__FT_HYBRID_BENCH__.setGiMode('${m}')`); await waitFrames(3); }
    const gpuErrors = await cdp.eval(`window.__GPU_ERRORS__ || []`);
    assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []); assert.deepEqual(gpuErrors, []); assert.deepEqual(cdp.httpErrors, []);
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (err) { console.debug?.('[d141-qa] Browser.close:', err?.message || err); } cdp.close(); }
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d141-qa] browserProc.kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d141-qa] devProc.kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { console.debug?.('[d141-qa] rmSync:', err?.message || err); }
  }
});
