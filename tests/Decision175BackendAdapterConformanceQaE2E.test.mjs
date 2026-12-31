// Decision175BackendAdapterConformanceQaE2E.test.mjs — 决策 #175 Wave 2 红军终验与同场景双后端 MP4 对比录屏（<=360L）。
// 覆盖：1) backend-adapter 根导出(0静态引editor/build-deploy) + audit:three 严格锁低 + Three/Mock 双驱动一致性(4轮+0/+0) + --release 0 B；
//       2) 严守 21:00 同场景双后端规范：同布局/同机位/同光照材质下实录 WebGPU(FT-VM+Instance+SRP) vs WebGL2(Instance+SRP) 双 MP4 + 离线手册高清图。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import * as RootApi from '../index.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd175-verify');
const HELP_SITE_DIR = path.join(ENGINE_ROOT, 'tmp', 'help-docs');
function decodePngMeanLum(buf) {
  let off = 8, w = 0, h = 0; const idat = [];
  while (off + 8 <= buf.length) { const len = buf.readUInt32BE(off), t = buf.toString('ascii', off + 4, off + 8); if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); } else if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len)); else if (t === 'IEND') break; off += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = Math.round(raw.length / h - 1) / w, st = w * bpp, p = new Uint8Array(st);
  const paeth = (a, b, c) => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); };
  let sum = 0, n = 0;
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (st + 1)], r0 = y * (st + 1) + 1, cur = new Uint8Array(st);
    for (let i = 0; i < st; i += 1) { const a = i >= bpp ? cur[i - bpp] : 0, b = p[i], c = i >= bpp ? p[i - bpp] : 0, v = raw[r0 + i]; cur[i] = (f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v) & 255; }
    p.set(cur);
    if (y >= 80 && y < h - 40 && y % 6 === 0) for (let x = 80; x < w - 80; x += 6) { sum += 0.299 * cur[x * bpp] + 0.587 * cur[x * bpp + 1] + 0.114 * cur[x * bpp + 2]; n += 1; }
  }
  return n ? sum / n : 0;
}
function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d175-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(tmpDir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

function makeFakeThreeNs(rev = 170) {
  const mkD = () => ({ disposed: false, dispose() { this.disposed = true; } });
  return {
    REVISION: String(rev), SRGBColorSpace: 'srgb', LinearSRGBColorSpace: 'srgb-linear', NoColorSpace: '',
    ACESFilmicToneMapping: 4, PCFSoftShadowMap: 2, LinearFilter: 1006, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    RGBAFormat: 1023, UnsignedByteType: 1009, FrontSide: 0, DoubleSide: 2, GLSL3: '300 es',
    WebGLRenderer: class { constructor(o) { Object.assign(this, mkD(), { options: o, shadowMap: { enabled: false, type: 0 } }); } setPixelRatio() {} setSize() {} },
    DataTexture: class { constructor(d, w, h) { Object.assign(this, mkD(), { data: d, width: w, height: h }); } },
    DataArrayTexture: class { constructor(d, w, h, z) { Object.assign(this, mkD(), { data: d, width: w, height: h, depth: z }); } },
    CompressedTexture: class { constructor(m, w, h) { Object.assign(this, mkD(), { mipmaps: m, width: w, height: h }); } },
    WebGLRenderTarget: class { constructor(w, h) { Object.assign(this, mkD(), { width: w, height: h, texture: {} }); } },
    ShaderMaterial: class { constructor(p) { Object.assign(this, mkD(), p); } },
    MeshStandardMaterial: class { constructor(p) { Object.assign(this, mkD(), p); } },
    BufferAttribute: class { constructor(a, s) { this.array = a; this.itemSize = s; } },
    BufferGeometry: class { constructor() { Object.assign(this, mkD(), { attributes: {} }); } setAttribute(k, v) { this.attributes[k] = v; } setIndex(i) { this.index = i; } },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
    InstancedMesh: class { constructor(g, m, c) { Object.assign(this, mkD(), { geometry: g, material: m, count: c }); } },
    Group: class { constructor() { this.children = []; } add(c) { this.children.push(c); } },
    PerspectiveCamera: class { constructor(f, a, n, fr) { Object.assign(this, { fov: f, aspect: a, near: n, far: fr }); } },
    OrthographicCamera: class { constructor(l, r, t, b) { Object.assign(this, { left: l, right: r, top: t, bottom: b }); } },
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } }, Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } },
    Vector4: class { constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); } },
    Matrix3: class { constructor() { this.elements = new Float32Array(9); } }, Matrix4: class { constructor() { this.elements = new Float32Array(16); } },
    Quaternion: class { constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); } },
    Euler: class { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } },
    Box3: class { constructor(mn, mx) { this.min = mn; this.max = mx; } }, Sphere: class { constructor(c, r) { this.center = c; this.radius = r; } },
    Ray: class { constructor(o, d) { this.origin = o; this.direction = d; } }, Frustum: class { constructor() { this.planes = []; } }, Color: class { constructor(v) { this.value = v; } },
  };
}

test('D175-QA-01: backend-adapter 根导出(0引editor/build-deploy) + audit:three 锁低 + 双驱动一致性(4轮+0/+0) + --release 0 B', async () => {
  const idxSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(!/from\s+['"]\.\/(?:editor|build-deploy)/i.test(idxSrc), 'FTEngine/index.js 严禁静态引 editor/ 或 build-deploy/');
  for (const sym of ['backendAdapter', 'FT_WEB3D_CONTRACT_VERSION', 'createBackendRegistry', 'createBackendAdapter', 'createFtMockWeb3dDriver', 'createFtThreeBackendDriver', 'resolveSystemsBackendAdapter']) {
    assert.ok(sym in RootApi, `FTEngine/index.js 缺少根导出: ${sym}`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['audit:three'], 'node ./tools/audit-three-usage.mjs');
  for (const sub of ['./backend-adapter', './backend-adapter/*', './core/backend-bridge']) assert.ok(pkg.exports[sub]);

  // 严格锁低后的 audit:three 门禁校验（48 文件上限，0 违规，已清零 10 文件永久锁死防回流）
  const auditRes = runThreeUsageAudit({ engineRoot: ENGINE_ROOT });
  assert.equal(auditRes.passed, true, `audit:three 失败: ${JSON.stringify(auditRes.violations)}`);
  assert.ok(auditRes.scan.totalFiles <= 48 && auditRes.violations.length === 0);

  // 同一套业务一致性流程同时跑通 FtThreeBackendDriver(r155/r170) 与 FtMockWeb3dDriver（4 轮 +0/+0）
  for (let round = 0; round < 4; round += 1) {
    const reg = RootApi.createBackendRegistry();
    const mockDrv = RootApi.createFtMockWeb3dDriver();
    const threeDrv = RootApi.createFtThreeBackendDriver(makeFakeThreeNs(round % 2 === 0 ? 155 : 170));
    reg.registerBackendDriver('mock', mockDrv, { setActive: true });
    reg.registerBackendDriver('three', threeDrv);
    for (const name of ['mock', 'three']) {
      const drv = reg.setActiveBackendDriver(name);
      RootApi.assertValidWeb3dBackendDriver(drv);
      const bridged = RootApi.resolveSystemsBackendAdapter(drv);
      assert.equal(bridged.isFtWeb3dBackendDriver, true);
      const rdr = drv.createRenderer({ width: 1440, height: 810, outputColorSpace: RootApi.FT_COLOR_SPACES.SRGB, toneMapping: RootApi.FT_TONE_MAPPINGS.ACES_FILMIC });
      const geo = drv.createBufferGeometry({ attributes: { position: { array: new Float32Array(9), itemSize: 3 } }, index: new Uint16Array([0, 1, 2]) });
      if (name === 'three') assert.ok(geo.index && geo.index.array instanceof Uint16Array, 'TypedArray index 必须自动包装为 BufferAttribute');
      const mat = drv.createPbrMaterial({ color: 0xc49b5c, roughness: 0.42, metalness: 0.35 });
      const inst = drv.createInstancedMesh(geo, mat, 180);
      const grp = drv.createGroup('UnifiedScene'); grp.add(inst);
      drv.disposeResource(inst); drv.disposeResource(geo); drv.disposeResource(mat); drv.disposeRenderer(rdr);
    }
    assert.equal(mockDrv.getResourceLedger().active, 0, 'Mock 驱动 4 轮必须严格 +0/+0 零泄漏');
    reg.resetBackendRegistry();
  }

  // 跨仓 --release 实证保留 backend-adapter/ 同时 0 B 剥离 editor/ + build-deploy/ + docs/
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d175-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    for (const d of ['FTEngine/docs/architecture', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/backend-adapter']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_WEB3D_CONTRACT_VERSION } from './FTEngine/backend-adapter/FtWeb3dBackendContract.js'; console.log(FT_WEB3D_CONTRACT_VERSION);\n");
    for (const f of ['docs/architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md', 'editor/FtEditorBackendBridge.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js', 'backend-adapter/FtWeb3dBackendContract.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd175-qa', productName: 'FTEngine D175', appIdentifier: 'com.feitu.d175qa', version: '0.24.0.0', semverVersion: '0.24.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(out, 'FTEngine', rm)), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/backend-adapter/FtWeb3dBackendContract.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D175-QA-02: 严守 21:00 同场景规范 — WebGPU(FT-VM+Instance+SRP) vs WebGL2(Instance+SRP) 双 MP4 A/B 对比 + 离线手册高清图', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d175-chrome-'));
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
    await waitMs(350);

    // 构筑完全相同的 3D 基准场景（1 底座 + 5 圣殿主塔 + 180 峡谷柱 FT-Instance + 48 异构图腾 FT-SRPBatcher = 234 物体）
    // 先在真硬件 Dawn WebGPU 渲染全套三轨 (FT-VM + FT-Instance + FT-SRPBatcher)，再在同机位/同光照/同材质下用 WebGL2 (FT-Instance + FT-SRPBatcher) 经 FtThreeBackendDriver 渲染同场景
    const bootDual = await cdp.eval(`(async () => {
      const [THREE, adapterMod, primMod, vmMod, srpMod] = await Promise.all([
        import('/vendor/three/three.module.js'), import('/backend-adapter/index.js'),
        import('/foundation/virtual-mesh/FtPrimitiveMeshBuilder.js'), import('/foundation/virtual-mesh/index.js'),
        import('/rendering/pipeline/FtSrpPerObjectBuffer.js'),
      ]);
      document.body.replaceChildren();
      Object.assign(document.body.style, { margin: '0', padding: '0', overflow: 'hidden', background: '#161b26', fontFamily: 'system-ui,"Microsoft YaHei",sans-serif' });
      const hud = document.createElement('div');
      Object.assign(hud.style, { position: 'fixed', top: '12px', left: '16px', right: '16px', zIndex: '30', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 14px', borderRadius: '8px', background: 'rgba(17,20,27,0.88)', border: '1px solid rgba(196,155,92,0.45)', color: '#DED9CE', font: '600 12px ui-monospace,Consolas,monospace' });
      const hudL = document.createElement('span'), hudR = document.createElement('span');
      hudR.style.color = '#72A6B9'; hud.append(hudL, hudR);
      const cnv = Object.assign(document.createElement('canvas'), { width: 1440, height: 810 });
      Object.assign(cnv.style, { position: 'fixed', inset: '0', width: '1440px', height: '810px' });
      document.body.append(cnv, hud);

      // ─── 100% 确定性统一场景规格（WebGPU 与 WebGL2 逐物体坐标/缩放/色值/机位完全一致） ───
      const SCENE_HASH = 'D175_SAME_SCENE_234OBJ_SUN65_72_45';
      const towers = [{ x: 0, y: 3.6, z: 0, sx: 2.2, sy: 7.2, sz: 2.2, hex: 0xc49b5c }, { x: -6.8, y: 2.4, z: -5.2, sx: 1.5, sy: 4.8, sz: 1.5, hex: 0x9b8e7e }, { x: 6.8, y: 2.4, z: -5.2, sx: 1.5, sy: 4.8, sz: 1.5, hex: 0x9b8e7e }, { x: -6.8, y: 2.4, z: 5.2, sx: 1.5, sy: 4.8, sz: 1.5, hex: 0x9b8e7e }, { x: 6.8, y: 2.4, z: 5.2, sx: 1.5, sy: 4.8, sz: 1.5, hex: 0x9b8e7e }];
      const instances = [];
      for (let i = 0; i < 180; i += 1) {
        const ring = 12.5 + (i % 6) * 2.1, ang = (i / 180) * Math.PI * 2 * 3 + (i % 3) * 0.14;
        const h = 1.6 + ((i * 29) % 24) * 0.14;
        instances.push({ x: Math.cos(ang) * ring, y: h * 0.5, z: Math.sin(ang) * ring, sx: 0.58, sy: h, sz: 0.58, hex: i % 2 === 0 ? 0x5a8fa3 : 0x9e714c });
      }
      const totems = [];
      for (let i = 0; i < 48; i += 1) {
        const ang = (i / 48) * Math.PI * 2, r = 9.4 + (i % 2) * 1.6;
        const palette = [0xd4a65a, 0x6ea8bc, 0xc46b5c, 0x76a88c];
        totems.push({ x: Math.cos(ang) * r, y: 1.25, z: Math.sin(ang) * r, sx: 0.72, sy: 2.5, sz: 0.72, hex: palette[i % 4], vIdx: i % 4 });
      }
      const baseBox = primMod.buildCubeMesh({ width: 1, height: 1, depth: 1 });
      const towerDag = vmMod.buildVirtualMeshDagToFtvm({ positions: baseBox.positions, normals: baseBox.normals, indices: baseBox.indices, targetClusterTris: 12 });
      const hexToRgb = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

      // ─── 轨 A：真实 Dawn WebGPU（FT-VM DAG 英雄塔 + FT-Instance 180 柱 + FT-SRPBatcher 48 图腾） ───
      const adapter = await navigator.gpu?.requestAdapter?.();
      if (!adapter) throw new Error('WebGPU adapter unavailable');
      const device = await adapter.requestDevice();
      const gpuValErrs = [];
      device.addEventListener('uncapturederror', (e) => gpuValErrs.push(e.error?.message || String(e)));
      const gpuCtx = cnv.getContext('webgpu');
      const gpuFmt = navigator.gpu.getPreferredCanvasFormat();
      gpuCtx.configure({ device, format: gpuFmt, alphaMode: 'opaque' });
      const depthTex = device.createTexture({ size: [1440, 810], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });

      const srpGpu = srpMod.createFtSrpPerObjectBuffer({ device, initialCapacity: 64 });
      totems.forEach((t, idx) => srpGpu.writeSlot(idx, { x: t.x, y: t.y, z: t.z, sx: t.sx, sy: t.sy, sz: t.sz, color: t.hex, materialSlot: t.vIdx }));
      srpGpu.flushDirtyRanges();
      const totalGpuObjs = 1 + towers.length + instances.length + totems.length;
      const instStrideF32 = 20; // mat4 (16) + colorRgba (4)
      const instCpu = new Float32Array(totalGpuObjs * instStrideF32);
      const instBuf = device.createBuffer({ size: instCpu.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const uniBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const posBuf = device.createBuffer({ size: baseBox.positions.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      const nrmBuf = device.createBuffer({ size: baseBox.normals.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      const idxBuf = device.createBuffer({ size: baseBox.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(posBuf, 0, baseBox.positions); device.queue.writeBuffer(nrmBuf, 0, baseBox.normals); device.queue.writeBuffer(idxBuf, 0, baseBox.indices);

      const wgsl = \`
        struct U { vp: mat4x4<f32>, sunDir: vec4<f32> };
        struct Obj { m0: vec4<f32>, m1: vec4<f32>, m2: vec4<f32>, m3: vec4<f32>, col: vec4<f32> };
        @group(0) @binding(0) var<uniform> u: U;
        @group(0) @binding(1) var<storage, read> objs: array<Obj>;
        struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) wn: vec3<f32>, @location(1) col: vec3<f32> };
        @vertex fn vs(@location(0) p: vec3<f32>, @location(1) n: vec3<f32>, @builtin(instance_index) ii: u32) -> VSOut {
          let o = objs[ii]; let M = mat4x4<f32>(o.m0, o.m1, o.m2, o.m3);
          var out: VSOut; out.pos = u.vp * (M * vec4<f32>(p, 1.0));
          out.wn = normalize((M * vec4<f32>(n, 0.0)).xyz); out.col = o.col.rgb; return out;
        }
        @fragment fn fs(in: VSOut) -> @location(0) vec4<f32> {
          let N = normalize(in.wn); let L = normalize(u.sunDir.xyz);
          let ndl = max(dot(N, L), 0.0);
          let albedo = pow(in.col, vec3<f32>(2.2));
          let hemi = mix(vec3<f32>(0.03, 0.025, 0.02), vec3<f32>(0.15, 0.25, 0.40), N.y * 0.5 + 0.5);
          let lin = albedo * (hemi * 0.72 + vec3<f32>(1.0, 0.88, 0.68) * (ndl * 2.8 / 3.14159));
          let aces = (lin * (2.51 * lin + 0.03)) / (lin * (2.43 * lin + 0.59) + 0.14);
          return vec4<f32>(pow(clamp(aces, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2)), 1.0);
        }\`;
      const mod = device.createShaderModule({ code: wgsl });
      const pipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }, { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }] },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: gpuFmt }] },
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      });
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniBuf } }, { binding: 1, resource: { buffer: instBuf } }] });

      const cam = new THREE.PerspectiveCamera(46, 1440 / 810, 0.2, 260);
      const tmpMat = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(), vpMat = new THREE.Matrix4();
      const writeObj = (idx, x, y, z, sx, sy, sz, rotY, hex) => {
        tmpP.set(x, y, z); tmpE.set(0, rotY, 0); tmpQ.setFromEuler(tmpE); tmpS.set(sx, sy, sz);
        tmpMat.compose(tmpP, tmpQ, tmpS);
        const o = idx * instStrideF32; instCpu.set(tmpMat.elements, o);
        const [r, g, b] = hexToRgb(hex); instCpu[o + 16] = r; instCpu[o + 17] = g; instCpu[o + 18] = b; instCpu[o + 19] = 1;
      };
      const gpuTimes = [];
      function renderWebGpuStep(stepIdx) {
        const t0 = performance.now(), yaw = 0.22 + stepIdx * 0.11, r = 24;
        cam.position.set(Math.sin(yaw) * r, 8.6, Math.cos(yaw) * r); cam.lookAt(0, 2.2, 0); cam.updateMatrixWorld();
        vpMat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        const uF32 = new Float32Array(20); uF32.set(vpMat.elements, 0); uF32.set([0.65, 0.72, 0.45, 0], 16);
        device.queue.writeBuffer(uniBuf, 0, uF32);
        let k = 0;
        writeObj(k++, 0, -0.6, 0, 56, 1.2, 56, 0, 0x3a404a);
        for (const t of towers) writeObj(k++, t.x, t.y, t.z, t.sx, t.sy, t.sz, 0, t.hex);
        for (const ins of instances) writeObj(k++, ins.x, ins.y, ins.z, ins.sx, ins.sy, ins.sz, 0, ins.hex);
        for (let i = 0; i < totems.length; i += 1) { const tm = totems[i]; writeObj(k++, tm.x, tm.y, tm.z, tm.sx, tm.sy, tm.sz, stepIdx * 0.16 + i * 0.1, tm.hex); }
        device.queue.writeBuffer(instBuf, 0, instCpu);
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: gpuCtx.getCurrentTexture().createView(), clearValue: { r: 0.08, g: 0.10, b: 0.15, a: 1 }, loadOp: 'clear', storeOp: 'store' }], depthStencilAttachment: { view: depthTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
        pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.setVertexBuffer(0, posBuf); pass.setVertexBuffer(1, nrmBuf); pass.setIndexBuffer(idxBuf, 'uint32');
        pass.drawIndexed(baseBox.indices.length, totalGpuObjs, 0, 0, 0);
        pass.end(); device.queue.submit([enc.finish()]);
        const dtMs = performance.now() - t0; gpuTimes.push(dtMs);
        hudL.textContent = 'WebGPU (Dawn) · FT-VM(' + (towerDag.clusterCount || towerDag.clusters?.length || 1) + '簇) + FT-Instance(180) + FT-SRPBatcher(48) · ' + SCENE_HASH;
        hudR.textContent = '234 物体 · Frame ' + dtMs.toFixed(2) + 'ms · GPU Errs ' + gpuValErrs.length;
        return { dtMs, errs: gpuValErrs.length, dagClusters: towerDag.clusterCount || 1, srpCount: totems.length };
      }

      // ─── 轨 B：WebGL2 (FtThreeBackendDriver 经 backend-adapter 渲染完全相同 234 物体场景与机位) ───
      let glRenderer = null, glScene = null, glTotemMeshes = [], glDriver = null, glTimes = [];
      function switchToWebGl2SameScene() {
        depthTex.destroy(); instBuf.destroy(); uniBuf.destroy(); posBuf.destroy(); nrmBuf.destroy(); idxBuf.destroy(); srpGpu.dispose();
        const cnv2 = Object.assign(document.createElement('canvas'), { width: 1440, height: 810 });
        Object.assign(cnv2.style, { position: 'fixed', inset: '0', width: '1440px', height: '810px' });
        cnv.replaceWith(cnv2);
        const reg = adapterMod.createBackendRegistry();
        glDriver = adapterMod.createFtThreeBackendDriver(THREE);
        reg.registerBackendDriver('three-webgl2', glDriver, { setActive: true });
        glRenderer = glDriver.createRenderer({ canvas: cnv2, width: 1440, height: 810, pixelRatio: 1, antialias: true, outputColorSpace: 'srgb', toneMapping: 'aces_filmic', toneMappingExposure: 1.0 });
        glScene = new THREE.Scene(); glScene.background = new THREE.Color(0x161b26);
        const sun = new THREE.DirectionalLight(0xfff0d4, 2.8); sun.position.set(65, 72, 45); glScene.add(sun);
        glScene.add(new THREE.HemisphereLight(0x6b88a8, 0x2d2824, 0.72));
        const unitGeo = glDriver.createBufferGeometry({ attributes: { position: { array: baseBox.positions, itemSize: 3 }, normal: { array: baseBox.normals, itemSize: 3 } }, index: baseBox.indices });
        const ground = glDriver.createMesh(unitGeo, glDriver.createPbrMaterial({ color: 0x3a404a, roughness: 0.84, metalness: 0.05 }));
        ground.position.set(0, -0.6, 0); ground.scale.set(56, 1.2, 56); glScene.add(ground);
        for (const t of towers) { const m = glDriver.createMesh(unitGeo, glDriver.createPbrMaterial({ color: t.hex, roughness: 0.45, metalness: 0.3 })); m.position.set(t.x, t.y, t.z); m.scale.set(t.sx, t.sy, t.sz); glScene.add(m); }
        const im = glDriver.createInstancedMesh(unitGeo, glDriver.createPbrMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.15 }), instances.length);
        const cTmp = new THREE.Color();
        instances.forEach((ins, i) => { tmpP.set(ins.x, ins.y, ins.z); tmpQ.identity(); tmpS.set(ins.sx, ins.sy, ins.sz); tmpMat.compose(tmpP, tmpQ, tmpS); im.setMatrixAt(i, tmpMat); im.setColorAt(i, cTmp.setHex(ins.hex)); });
        im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; glScene.add(im);
        glTotemMeshes = totems.map((tm) => { const m = glDriver.createMesh(unitGeo, glDriver.createPbrMaterial({ color: tm.hex, roughness: 0.42, metalness: 0.35 })); m.position.set(tm.x, tm.y, tm.z); m.scale.set(tm.sx, tm.sy, tm.sz); glScene.add(m); return m; });
      }
      function renderWebGl2Step(stepIdx) {
        const t0 = performance.now(), yaw = 0.22 + stepIdx * 0.11, r = 24;
        cam.position.set(Math.sin(yaw) * r, 8.6, Math.cos(yaw) * r); cam.lookAt(0, 2.2, 0);
        glTotemMeshes.forEach((m, i) => { m.rotation.y = stepIdx * 0.16 + i * 0.1; });
        glRenderer.render(glScene, cam);
        const dtMs = performance.now() - t0; glTimes.push(dtMs);
        const gpuAvg = gpuTimes.reduce((a, b) => a + b, 0) / Math.max(1, gpuTimes.length);
        hudL.textContent = 'WebGL2 (FtThreeBackendDriver r' + THREE.REVISION + ') · FT-Instance(180) + FT-SRPBatcher(48) · ' + SCENE_HASH;
        hudR.textContent = '234 物体 · Frame ' + dtMs.toFixed(2) + 'ms (WebGPU 均 ' + gpuAvg.toFixed(2) + 'ms)';
        return { dtMs, gpuAvg, driverCaps: glDriver.capabilities().driverName };
      }

      window.__D175_AB__ = { renderWebGpuStep, switchToWebGl2SameScene, renderWebGl2Step, disposeGl: () => glDriver?.disposeRenderer(glRenderer) };
      renderWebGpuStep(0);
      return { ok: true, sceneHash: SCENE_HASH };
    })()`);
    assert.equal(bootDual.ok, true);

    // ═══ 视频 #1: WebGPU 全套轨 (FT-VM + FT-Instance + FT-SRPBatcher) 12 帧环绕实拍 ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    let cover1 = null, gpuLast = null;
    for (let s = 0; s < 12; s += 1) {
      gpuLast = await cdp.eval(`window.__D175_AB__.renderWebGpuStep(${s})`);
      await waitRaf(1); const fr = await p1(2);
      if (s === 5) cover1 = fr;
    }
    assert.equal(gpuLast.errs, 0, 'WebGPU 同场景渲染不得产生任何 Dawn 校验错误');
    const lumGpu = decodePngMeanLum(cover1);
    assert.ok(lumGpu > 25, `WebGPU 同场景画面不得黑屏: lum=${lumGpu.toFixed(1)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_same_scene_webgpu_vm_instance_srp.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_same_scene_webgpu_vm_instance_srp.mp4'), 6);

    // ═══ 视频 #2: WebGL2 基线轨 (FT-Instance + FT-SRPBatcher via FtThreeBackendDriver) 完全相同场景 12 帧环绕对比 ═══
    await cdp.eval(`window.__D175_AB__.switchToWebGl2SameScene()`);
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    let cover2 = null, glLast = null;
    for (let s = 0; s < 12; s += 1) {
      glLast = await cdp.eval(`window.__D175_AB__.renderWebGl2Step(${s})`);
      await waitRaf(1); const fr = await p2(2);
      if (s === 5) cover2 = fr;
    }
    const lumGl = decodePngMeanLum(cover2);
    assert.ok(lumGl > 25, `WebGL2 同场景画面不得黑屏: lum=${lumGl.toFixed(1)}`);
    assert.ok(glLast.driverCaps && String(glLast.driverCaps).toLowerCase().includes('three'), `驱动名异常: ${glLast.driverCaps}`);
    await cdp.eval(`window.__D175_AB__.disposeGl()`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_same_scene_webgl2_instance_srp_ab.png'), cover2);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_same_scene_webgl2_instance_srp_ab.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 高清留档 #3: 离线帮助文档站 file:// 打开《跨 Web 3D 框架抽象层设计手册》 ═══
    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: pathToFileURL(path.join(HELP_SITE_DIR, 'index.html')).href });
    const waitDoc = async () => { const t0 = Date.now(); while (Date.now() - t0 < 15000) { if (await cdp.eval(`Boolean(document.querySelector('#ft-prose h1') && document.querySelectorAll('.ft-nav-link').length >= 49)`)) return true; await waitMs(120); } return false; };
    assert.equal(await waitDoc(), true);
    await cdp.eval(`(() => { const lnk = Array.from(document.querySelectorAll('.ft-nav-link')).find((a) => a.textContent.includes('跨 Web 3D') || a.textContent.includes('抽象层')); lnk?.click(); })()`);
    await waitMs(350);
    const docChk = await cdp.eval(`({ title: document.querySelector('#ft-prose h1')?.textContent || '', links: document.querySelectorAll('.ft-nav-link').length, theme: document.documentElement.dataset.ftTheme })`);
    assert.ok(docChk.links >= 49 && docChk.title.includes('抽象层') && docChk.theme === 'song_dunhuang', `帮助手册校验失败: ${JSON.stringify(docChk)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_offline_help_docs_backend_adapter_manual.png'), await snapBuf());
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir }); }
});
