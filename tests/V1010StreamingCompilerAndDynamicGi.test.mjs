// V1010StreamingCompilerAndDynamicGi.test.mjs — 独立零耦合 VM 流加载调度优化 + FT Shader Compiler (Schema->WGSL->Naga/GLSL) + Clipmap DDGI/SSGI + 渲染流程手册单测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  VM_STREAMING_PROFILES,
  coalescePageRangeRequests,
  predictPrefetchPages,
  createVmStreamingScheduler,
  assertValidVirtualMeshPass,
} from '../foundation/virtual-mesh/index.js';

import {
  FT_SHADER_STAGES,
  FT_SHADER_TARGETS,
  defineFtShaderSchema,
  validateFtShaderSchema,
  compileSchemaToWgsl,
  createFtShaderCompiler,
} from '../foundation/ft-shader-compiler/index.js';

import {
  DDGI_BLEND_MODES,
  DEFAULT_DDGI_CASCADES,
  updateClipmapCascadeScroll,
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
  createClipmapDdgiRenderGraphPass,
  WGSL_WEBGPU_SSGI_POST_COMPUTE,
  createSsgiRenderGraphPass,
  DEFAULT_SSRC_CASCADES,
  computeSsrcCascadeLayout,
  WGSL_SSRC_TRACE_AND_MERGE_COMPUTE,
  WGSL_SSRC_COMPOSITE_COMPUTE,
  createRadianceCascadesRenderGraphPass,
  COLOR_MIPMAP_GI_DEFAULTS,
  WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  createColorMipmapGiTemporalSolver,
  DYNAMIC_GI_MODES,
  DYNAMIC_GI_MODE_OPTIONS,
  WGSL_DDGI_POST_COMPOSITE_COMPUTE,
  createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';

import {
  resolveNagaBinaryPath,
  createRustNagaInvoker,
} from '../../FTCommonTools/ft-shader-compiler/ft-shader-compile.mjs';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');

test('TC-V1010-01: VmStreamingScheduler 相邻 Range 206 合并 + 相机速度预测预取 + 移动端热控节流', async () => {
  // 1. 6 个相邻 32KB 页（间隙 2KB <= 8KB）必须合并为严格 1 个 Range 206 批次
  const reqs = Array.from({ length: 6 }, (_, i) => ({
    globalPageId: 10 + i,
    url: '/assets/canyon.ftvm',
    byteOffset: 1024 + i * (32768 + 2048),
    byteLength: 32768,
    priority: 100 - i * 5,
  }));
  const batches = coalescePageRangeRequests(reqs, { maxGapBytes: 8192, maxSpanBytes: 512 * 1024 });
  assert.equal(batches.length, 1, '6 个相邻页应合并为 1 次 HTTP Range 206 请求');
  assert.equal(batches[0].pages.length, 6);

  // 2. 相机速度预测预取：沿 +Z 高速飞行时，前方资产优先级必高于身后资产
  const pref = predictPrefetchPages({
    camPos3: [0, 5, 0],
    camVel3: [0, 0, 40],
    lookAheadSec: 0.5,
    assetBounds: [
      { assetIndex: 0, center3: [0, 5, -25], radius: 4, pendingPageIds: [1] }, // 身后
      { assetIndex: 1, center3: [0, 5, 25], radius: 4, pendingPageIds: [2] },  // 前方 (0.5s后距仅5m)
    ],
  });
  assert.equal(pref[0].globalPageId, 2, '前瞻预测必须优先预取相机飞行方向前方资产细页');

  // 3. 热控降档：切到 mobile_thermal 后每帧页数与字节上限自动收紧
  const sched = createVmStreamingScheduler({ profile: 'desktop' });
  assert.equal(sched.config.maxBytesPerFrame, VM_STREAMING_PROFILES.desktop.maxBytesPerFrame);
  sched.setThermalThrottle(true);
  assert.equal(sched.isThermalThrottled, true);
  assert.equal(sched.config.maxPagesPerFrame, VM_STREAMING_PROFILES.mobile_thermal.maxPagesPerFrame);

  const plan = sched.planFrameStreamingBatch({ gpuFeedbackReqs: reqs, inflightCount: 0, nowMs: 1000 });
  assert.equal(plan.selectedPages.length, 2, '移动端热控模式下单帧最多放行 2 页防解压发热');
  assert.equal(plan.batches.length, 1, '选中的 2 个相邻页合并为 1 个 Range 请求');

  // 4. 执行合并 Range 206 拉取并精准切片分发给每页回调
  const fullFile = new Uint8Array(256 * 1024);
  for (const p of plan.batches[0].pages) fullFile[p.byteOffset] = p.globalPageId;
  const delivered = [];
  const cnt = await sched.executeCoalescedRangeBatch(plan.batches[0], {
    fetchImpl: async (_url, opts) => {
      const m = /bytes=(\d+)-(\d+)/.exec(opts.headers.Range);
      const slice = fullFile.slice(Number(m[1]), Number(m[2]) + 1);
      return { ok: true, status: 206, arrayBuffer: async () => slice.buffer };
    },
    onPageSlice: (pid, bytes) => delivered.push({ pid, firstByte: bytes[0], len: bytes.byteLength }),
  });
  assert.equal(cnt, 2);
  assert.equal(delivered[0].firstByte, delivered[0].pid);
  assert.equal(delivered[1].firstByte, delivered[1].pid);
});

test('TC-V1010-02: FT Shader Compiler (Schema 校验 -> 规范 WGSL -> 内置回退 & 真 Rust Naga 输出 GLSL 300 es / HLSL / MSL)', () => {
  // 1. 静态红线拦截：不透明着色器含 discard; 必须报错
  const badSchema = defineFtShaderSchema({
    name: 'bad_opaque',
    stage: FT_SHADER_STAGES.FRAGMENT,
    opaque: true,
    bodyWgsl: 'discard; return vec4<f32>(1.0);',
  });
  assert.equal(validateFtShaderSchema(badSchema).valid, false);

  // 2. 规范跨平台 Schema 编译（集成 ft_pbr_core）
  const pbrSchema = defineFtShaderSchema({
    name: 'ft_cross_pbr_lit',
    stage: FT_SHADER_STAGES.FRAGMENT,
    entryPoint: 'fsMain',
    opaque: true,
    includes: ['ft_pbr_core'],
    uniforms: [{
      name: 'uMat',
      structName: 'FtDemoMat',
      group: 0,
      binding: 0,
      fields: [
        { name: 'albedoAndRough', type: 'vec4<f32>' },
        { name: 'sunDirAndMetal', type: 'vec4<f32>' },
      ],
    }],
    inputs: [
      { name: 'worldNorm', type: 'vec3<f32>', location: 0 },
      { name: 'viewDir', type: 'vec3<f32>', location: 1 },
    ],
    outputs: [{ name: 'color', type: 'vec4<f32>', location: 0 }],
    bodyWgsl: `
  let n : vec3<f32> = normalize(worldNorm);
  let v : vec3<f32> = normalize(viewDir);
  let l : vec3<f32> = normalize(uMat.sunDirAndMetal.xyz);
  let lit : vec3<f32> = ftPbrEvalDirect(n, v, l, uMat.albedoAndRough.rgb, uMat.albedoAndRough.w, uMat.sunDirAndMetal.w, 0u, 0.0);
  return vec4<f32>(ftPbrAcesToneMap(lit + uMat.albedoAndRough.rgb * 0.12), 1.0);
`,
  });

  const wgslRes = compileSchemaToWgsl(pbrSchema);
  assert.equal(wgslRes.validation.valid, true);
  assert.ok(wgslRes.wgsl.includes('fn ftPbrEvalDirect'));
  assert.ok(wgslRes.wgsl.includes('fn fsMain'));

  // 3. 零依赖内置回退模式（浏览器/无 Rust 环境）
  const builtinCompiler = createFtShaderCompiler();
  const built = builtinCompiler.compile(pbrSchema, { targets: [FT_SHADER_TARGETS.WGSL, FT_SHADER_TARGETS.GLSL300], preferNaga: false });
  assert.equal(built.backends.wgsl, 'ft_schema_wgsl');
  assert.equal(built.backends.glsl300, 'builtin_js');
  assert.ok(built.outputs.glsl300.includes('#version 300 es'));

  // 4. 若本机已编译真 Rust ft-naga-cli，实测真实 Naga 交叉编译产出 GLSL 300 es + HLSL + MSL！
  const nagaBin = resolveNagaBinaryPath();
  if (nagaBin) {
    const nagaCompiler = createFtShaderCompiler({ nagaInvoker: createRustNagaInvoker({ nagaBinPath: nagaBin }) });
    const cross = nagaCompiler.compile(pbrSchema, {
      targets: [FT_SHADER_TARGETS.WGSL, FT_SHADER_TARGETS.GLSL300, FT_SHADER_TARGETS.HLSL, FT_SHADER_TARGETS.MSL],
      preferNaga: true,
    });
    assert.equal(cross.backends.glsl300, 'rust_naga', `Rust Naga GLSL 失败: ${cross.diagnostics.join('; ')}`);
    assert.equal(cross.backends.hlsl, 'rust_naga', `Rust Naga HLSL 失败: ${cross.diagnostics.join('; ')}`);
    assert.equal(cross.backends.msl, 'rust_naga', `Rust Naga MSL 失败: ${cross.diagnostics.join('; ')}`);
    assert.ok(cross.outputs.glsl300.includes('#version 300 es'));
    assert.ok(cross.outputs.hlsl.includes('fsMain'));
    assert.ok(cross.outputs.msl.includes('metal::'));
  }
});

test('TC-V1010-03: 独立 Clipmap DDGI（3 级嵌套 + SH 叠加/回退双模）与可开关 SSGI 后处理节点', () => {
  assert.equal(DEFAULT_DDGI_CASCADES.length, 3);
  const sc0 = updateClipmapCascadeScroll([1.2, 2.0, -3.5], 2.0, [8, 4, 8]);
  const sc1 = updateClipmapCascadeScroll([1.8, 2.0, -3.1], 2.0, [8, 4, 8], sc0.origin);
  assert.equal(sc1.dirty, false, '同 2m 格内微位移不应触发 Clipmap 探针滚动脏标记');
  const sc2 = updateClipmapCascadeScroll([5.2, 2.0, -3.1], 2.0, [8, 4, 8], sc0.origin);
  assert.equal(sc2.dirty, true, '跨越 2m 格应精准触发整格滚动更新');

  // 严守 0 Storage Buffer + 双模融合函数完备
  for (const wgsl of [WGSL_CLIPMAP_DDGI_SAMPLE_HELPER, WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE, WGSL_WEBGPU_SSGI_POST_COMPUTE]) {
    const sbCount = (wgsl.match(/var<\s*storage\s*,/g) || []).length;
    assert.equal(sbCount, 0, '独立 DDGI/SSGI 模块严守 0 Storage Buffer 占用');
  }
  assert.ok(WGSL_CLIPMAP_DDGI_SAMPLE_HELPER.includes('ftCombineShAndDdgi'));
  assert.ok(WGSL_CLIPMAP_DDGI_SAMPLE_HELPER.includes('ftDdgiChebyshevWeight'));
  assert.equal(DDGI_BLEND_MODES.ADDITIVE_BOUNCE, 0);
  assert.equal(DDGI_BLEND_MODES.REPLACE_WITH_SH_FALLBACK, 1);

  // 验证独立 RenderGraph 节点契约与动态开关（无耦合、默认可关）
  let ddgiCalls = 0, ssgiCalls = 0, swapped = 0;
  const mockDdgi = { isEnabled: true, encodeUpdate: () => { ddgiCalls += 1; return true; }, dispose: () => {} };
  const ddgiNode = assertValidVirtualMeshPass(createClipmapDdgiRenderGraphPass(mockDdgi));
  assert.equal(ddgiNode.isActive(), true);
  ddgiNode.encode({}, { camPos3: [0, 2, 0] });
  assert.equal(ddgiCalls, 1);

  const mockSsgi = { isEnabled: false, encode: () => { ssgiCalls += 1; return true; }, dispose: () => {} };
  const mockBlit = { getHdrView: () => 'A', getScratchHdrView: () => 'B', swapHdrPingPong: () => { swapped += 1; } };
  const ssgiNode = assertValidVirtualMeshPass(createSsgiRenderGraphPass(mockSsgi, mockBlit));
  assert.equal(ssgiNode.isActive(), false, 'SSGI 后处理默认关闭，不影响基线帧率');
  mockSsgi.isEnabled = true;
  assert.equal(ssgiNode.isActive(), true);
  ssgiNode.encode({}, { rtW: 1920, rtH: 1080, invEffVp: new Float32Array(16), mergedDepthView: 'D' });
  assert.equal(ssgiCalls, 1);
  assert.equal(swapped, 1, 'SSGI 执行后必须自动 swapHdrPingPong 防读写冲突闪烁');
});

test('TC-V1010-04: 整体渲染流程与排障定位手册完备 + 全新文件规模/0空catch/0盘符卫生', () => {
  const docPath = path.join(ENGINE_ROOT, 'docs', 'FTEngine_整体渲染流程与排障定位手册.md');
  assert.equal(fs.existsSync(docPath), true);
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.ok(doc.includes('```mermaid'), '手册应含可视化 Mermaid 渲染流程图');
  assert.ok(doc.includes('排障定位速查表'), '手册应含 10 秒故障定位速查表');
  assert.ok(!/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(doc), '渲染流程手册严禁含本机绝对盘符');

  const newFiles = [
    'foundation/virtual-mesh/VmStreamingScheduler.js',
    'foundation/ft-shader-compiler/FtShaderSchema.js',
    'foundation/ft-shader-compiler/FtShaderCompiler.js',
    'foundation/dynamic-gi/ClipmapDdgiSystem.js',
    'foundation/dynamic-gi/WebGpuSsgiPostPass.js',
    'foundation/dynamic-gi/WebGpuRadianceCascadesPass.js',
    'foundation/dynamic-gi/ColorMipmapDynamicGi.js',
    'foundation/dynamic-gi/DynamicGiPipelineSwitcher.js',
  ];
  for (const rel of newFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trim().split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 超出 450L 上限: ${lines}L`);
    assert.equal((src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length, 0, `${rel} 不得含空 catch`);
  }
});

test('TC-V1010-05: 独立 4 级屏幕空间辐射级联 SSRC（恒定显存特征 + 0 Storage Buffer + RenderGraph 乒乓与 Box 遮罩）', () => {
  assert.equal(DEFAULT_SSRC_CASCADES.length, 4);
  // 恒定显存特征：1920×1080 下 4 级联每一级 atlasW × atlasH 均严格 <= 1920×1080
  for (let i = 0; i < 4; i += 1) {
    const l = computeSsrcCascadeLayout(1920, 1080, i);
    assert.equal(l.angSide * l.angSide, l.dirCount);
    assert.ok(l.atlasW <= 1920 && l.atlasH <= 1080, `C${i} 图集尺寸应受屏幕分辨率上界约束`);
  }
  const c0 = computeSsrcCascadeLayout(1920, 1080, 0);
  const c3 = computeSsrcCascadeLayout(1920, 1080, 3);
  assert.equal(c0.dirCount, 4);
  assert.equal(c3.dirCount, 256);
  assert.ok(c3.probeSpacingPx > c0.probeSpacingPx);

  for (const wgsl of [WGSL_SSRC_TRACE_AND_MERGE_COMPUTE, WGSL_SSRC_COMPOSITE_COMPUTE]) {
    const sbCount = (wgsl.match(/var<\s*storage\s*,/g) || []).length;
    assert.equal(sbCount, 0, 'SSRC 严守 0 Storage Buffer 占用');
  }
  assert.ok(WGSL_SSRC_COMPOSITE_COMPUTE.includes('boxUvMinMax'), '支持局部 Box-Volume 屏幕区域遮罩');

  let calls = 0, swapped = 0;
  const mockSsrc = { isEnabled: false, encode: () => { calls += 1; return true; }, dispose: () => {} };
  const mockBlit = { getHdrView: () => 'A', getScratchHdrView: () => 'B', swapHdrPingPong: () => { swapped += 1; } };
  const node = assertValidVirtualMeshPass(createRadianceCascadesRenderGraphPass(mockSsrc, mockBlit));
  assert.equal(node.isActive(), false, 'SSRC 默认关闭不拖累基线帧率');
  mockSsrc.isEnabled = true;
  node.encode({}, { rtW: 1920, rtH: 1080, mergedDepthView: 'D' });
  assert.equal(calls, 1);
  assert.equal(swapped, 1, 'SSRC 执行后必须自动 swapHdrPingPong');
});

test('TC-V1010-06: 上一帧 ColorMipmap 低频动态漫射 GI（正反馈有界证明 + EMA 抗转头突变 + WGSL/GLSL 双栈同源）', () => {
  // 0 Storage Buffer + WGSL/GLSL 双栈同源函数名一致
  assert.equal((WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE.match(/var<\s*storage\s*,/g) || []).length, 0);
  assert.ok(WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER.includes('fn ftEvalColorMipmapDiffuseGi'));
  assert.ok(GLSL300_COLOR_MIPMAP_GI_HELPER.includes('vec3 ftEvalColorMipmapDiffuseGi'));

  const solver = createColorMipmapGiTemporalSolver({ emaAlpha: 0.1, gain: 0.99, maxBounceLum: 1.8 });
  // 即使误传 gain=0.99，也必须被强制锁死在安全上限 0.35 内，防止帧间递归无限发白
  assert.equal(solver.getState().gain, COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain);
  assert.ok(solver.getMaxFeedbackAmplification() <= 1.55, '理论级数放大上界必 <= 1/(1-0.35)');

  // 第 1 帧进入纯红房间（高曝光值 99.0 必须被 maxBounceLum=1.8 钳制）
  const f1 = solver.stepFrame({
    topRgb: [99, 0.2, 0.1],
    bottomRgb: [1.0, 0.1, 0.05],
    leftRgb: [1.5, 0.1, 0.1],
    rightRgb: [1.5, 0.1, 0.1],
  });
  assert.ok(f1.top[0] <= 1.8001, '极端亮斑必须被 maxBounceLum 钳制防萤火虫');

  // 第 2 帧镜头猛转到全黑区域：EMA 平滑应只下降约 10%，绝不骤降闪屏
  const f2 = solver.stepFrame({
    topRgb: [0, 0, 0],
    bottomRgb: [0, 0, 0],
    leftRgb: [0, 0, 0],
    rightRgb: [0, 0, 0],
  });
  assert.ok(f2.top[0] > 1.5 && f2.top[0] < 1.7, `EMA 抗转头跳变失效: ${f2.top[0]}`);

  // GTAO 遮蔽调制：死角 gtao=0 亮度必显著低于开阔区 gtao=1
  const openGi = solver.evalDiffuse([0, 1, 0], 1.0);
  const creviceGi = solver.evalDiffuse([0, 1, 0], 0.0);
  assert.ok(openGi[0] > creviceGi[0] * 2.5, 'GTAO 调制应显著压低死角漏光');
});

test('TC-V1010-07: 动态 GI 下拉切换器（默认 sh16 零分配/零开销 + 双演示页 GI 栏目接线校验）', () => {
  assert.equal(DYNAMIC_GI_MODE_OPTIONS[0].value, DYNAMIC_GI_MODES.SH16);
  for (const wgsl of [WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE, WGSL_DDGI_POST_COMPOSITE_COMPUTE]) {
    assert.equal((wgsl.match(/var<\s*storage\s*,/g) || []).length, 0, 'GI 合成着色器严守 0 Storage Buffer');
  }
  // 默认 sh16 模式下即使传入空 device 也不得触发任何 GPU 管线/纹理分配，encodeOverlay 直接返回 false
  const sw = createWebGpuDynamicGiSwitcher({ device: null, initialMode: DYNAMIC_GI_MODES.SH16 });
  assert.equal(sw.getMode(), 'sh16');
  assert.equal(sw.encodeOverlay({}, { hdrGammaBlit: { getHdrView: () => 'A', getScratchHdrView: () => 'B' } }), false);

  for (const rel of ['examples/v1000-unified-4track-webgpu-hybrid-demo.html', 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html']) {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(html.includes('id="sel-gi"'), `${rel} 应包含 GI 模式下拉选择框`);
    assert.ok(html.includes('value="sh16" selected'), `${rel} 默认 GI 模式必须为 SH16/9`);
  }
});
