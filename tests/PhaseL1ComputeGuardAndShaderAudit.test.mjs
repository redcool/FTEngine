// PhaseL1ComputeGuardAndShaderAudit.test.mjs — 决策 #62 Phase L1 验收单测（FTEngine v0.2.3.0）。
// 覆盖：
//   1. ComputeShaderTools 无 gpuDevice / 无 commandEncoder 严禁假成功，诚实回退 cpuFallback 并回报 fallbackReason；
//   2. 多 @group(0/1/2) bindGroups 数组绑定与缓存；
//   3. 单 GPUComputePassEncoder 合批（beginComputeBatch/endComputeBatch + external computePass + SSPR 2平面6阶段=1 Pass）与 1,000 次零 GC 复用；
//   4. audit-shaders.mjs 全仓着色器收集 + WGSL 严格静态结构审计正向/负向校验；
//   5. FTEngine v0.2.3.0 版本号、scripts.audit:shaders 与 THREE_SDF_TEXT_* GLSL3 修复对齐。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COMPUTE_FALLBACK_REASONS,
  createComputeKernelRegistry,
  dispatchComputeOrFallback,
} from '../rendering/common/index.js';
import { createSsprPlanarReflectionPass } from '../rendering/reflections/SsprPlanarReflectionPass.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { THREE_SDF_TEXT_VERT, THREE_SDF_TEXT_FRAG } from '../ui/SdfTextRenderer.js';
import { auditWgslStatic, collectAllEngineShaders } from '../tools/audit-shaders.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockWebGpuDeviceAndEncoder() {
  const createdShaders = [];
  const createdPipelines = [];
  const createdBindGroups = [];
  const passes = [];

  const gpuDevice = {
    createShaderModule(desc) {
      createdShaders.push(desc);
      return { __shader: desc.label || 'unnamed' };
    },
    createComputePipeline(desc) {
      createdPipelines.push(desc);
      return {
        __pipeline: desc.label || 'unnamed',
        getBindGroupLayout(idx) {
          return { __layoutGroupIndex: idx };
        },
      };
    },
    createBindGroup(desc) {
      createdBindGroups.push(desc);
      return { __bindGroup: desc.label || `bg_${createdBindGroups.length}`, layout: desc.layout, entries: desc.entries };
    },
  };

  const commandEncoder = {
    beginComputePass(desc = {}) {
      const record = {
        label: desc.label || '',
        setPipelineCalls: [],
        setBindGroupCalls: [],
        dispatchCalls: [],
        endedCount: 0,
      };
      passes.push(record);
      return {
        setPipeline(p) {
          record.setPipelineCalls.push(p);
        },
        setBindGroup(idx, bg) {
          record.setBindGroupCalls.push({ idx, bg });
        },
        dispatchWorkgroups(x, y, z) {
          record.dispatchCalls.push([x, y, z]);
        },
        end() {
          record.endedCount += 1;
        },
      };
    },
  };

  return { gpuDevice, commandEncoder, createdShaders, createdPipelines, createdBindGroups, passes };
}

test('PhaseL1-1: backend=webgpu 无 gpuDevice 时绝不假成功，诚实执行 cpuFallback 并回报 missing_gpu_device', () => {
  const registry = createComputeKernelRegistry(null, { backend: 'webgpu' });
  assert.equal(registry.isWebGpuActive, false);
  assert.equal(registry.getStats().isWebGpuActive, false);
  assert.equal(registry.getStats().hasNativeGpuDevice, false);

  let cpuExecuted = 0;
  const out = {};
  const res = dispatchComputeOrFallback(
    registry,
    {
      kernelId: 'test_missing_device',
      wgsl: '@compute @workgroup_size(64) fn csMain() {}',
      entryPoint: 'csMain',
      dispatchCount: [128, 1, 1],
      workgroupSize: [64, 1, 1],
      cpuFallback: (dims) => {
        cpuExecuted += 1;
        return { groupsX: dims.x };
      },
    },
    out
  );

  assert.equal(res, out);
  assert.equal(res.mode, 'cpu_fallback');
  assert.equal(res.fallbackReason, COMPUTE_FALLBACK_REASONS.MISSING_GPU_DEVICE);
  assert.equal(res.skipped, false);
  assert.equal(res.workgroupsX, 2);
  assert.equal(cpuExecuted, 1);
  assert.deepEqual(res.fallbackResult, { groupsX: 2 });
  assert.equal(registry.getStats().fallbackCount, 1);
  assert.equal(registry.getStats().dispatchCount, 0);
});

test('PhaseL1-2: 有 gpuDevice 但缺 commandEncoder/computePass 时诚实回退 missing_command_encoder，且区分 non_webgpu/forced_cpu', () => {
  const { gpuDevice, passes } = createMockWebGpuDeviceAndEncoder();
  const webgpuReg = createComputeKernelRegistry(gpuDevice, { backend: 'webgpu' });
  assert.equal(webgpuReg.isWebGpuActive, true);

  let cpuRuns = 0;
  const resNoEnc = dispatchComputeOrFallback(webgpuReg, {
    kernelId: 'no_encoder_kernel',
    wgsl: '@compute @workgroup_size(64) fn csMain() {}',
    dispatchCount: [64, 1, 1],
    workgroupSize: [64, 1, 1],
    cpuFallback: () => {
      cpuRuns += 1;
      return 'ran_cpu';
    },
  });
  assert.equal(resNoEnc.mode, 'cpu_fallback');
  assert.equal(resNoEnc.fallbackReason, COMPUTE_FALLBACK_REASONS.MISSING_COMMAND_ENCODER);
  assert.equal(resNoEnc.fallbackResult, 'ran_cpu');
  assert.equal(cpuRuns, 1);
  assert.equal(passes.length, 0);

  // forced_cpu_fallback 路径
  const resForced = dispatchComputeOrFallback(webgpuReg, {
    kernelId: 'forced_cpu_kernel',
    wgsl: '@compute @workgroup_size(64) fn csMain() {}',
    dispatchCount: [64, 1, 1],
    workgroupSize: [64, 1, 1],
    forceCpuFallback: true,
    cpuFallback: () => 'forced_ok',
  });
  assert.equal(resForced.mode, 'cpu_fallback');
  assert.equal(resForced.fallbackReason, COMPUTE_FALLBACK_REASONS.FORCED_CPU_FALLBACK);
  assert.equal(resForced.fallbackResult, 'forced_ok');

  // non_webgpu_backend 路径
  const gl2Reg = createComputeKernelRegistry(gpuDevice, { backend: 'webgl2' });
  assert.equal(gl2Reg.isWebGpuActive, false);
  const resGl2 = dispatchComputeOrFallback(gl2Reg, {
    kernelId: 'gl2_kernel',
    wgsl: '@compute @workgroup_size(64) fn csMain() {}',
    dispatchCount: [64, 1, 1],
    workgroupSize: [64, 1, 1],
    cpuFallback: () => 'gl2_cpu',
  });
  assert.equal(resGl2.mode, 'cpu_fallback');
  assert.equal(resGl2.fallbackReason, COMPUTE_FALLBACK_REASONS.NON_WEBGPU_BACKEND);
  assert.equal(resGl2.fallbackResult, 'gl2_cpu');
});

test('PhaseL1-3: 多 @group(0/1/2) bindGroups 数组精确索引绑定与 BindGroup 缓存复用', () => {
  const { gpuDevice, commandEncoder, createdBindGroups, passes } = createMockWebGpuDeviceAndEncoder();
  const registry = createComputeKernelRegistry(gpuDevice, { backend: 'webgpu' });

  const rawGroup0 = { __rawGroup: 'g0' };
  const rawGroup1 = { __rawGroup: 'g1' };
  const entries2 = [{ binding: 0, resource: { buffer: { __buf: 'b2' } } }];

  for (let frame = 0; frame < 2; frame += 1) {
    const res = dispatchComputeOrFallback(registry, {
      kernelId: 'multi_group_kernel',
      wgsl: '@compute @workgroup_size(8, 8, 1) fn csMulti() {}',
      entryPoint: 'csMulti',
      dispatchCount: [16, 16, 1],
      workgroupSize: [8, 8, 1],
      commandEncoder,
      bindGroups: [
        rawGroup0,
        { index: 1, group: rawGroup1 },
        { index: 2, bindGroupKey: 'dynamic_g2', entries: entries2 },
      ],
    });
    assert.equal(res.mode, 'webgpu');
    assert.equal(res.fallbackReason, COMPUTE_FALLBACK_REASONS.NONE);
  }

  // 两帧内 dynamic_g2 只应创建 1 次（缓存命中）
  assert.equal(createdBindGroups.length, 1);
  assert.equal(registry.getStats().cachedBindGroupCount, 1);
  assert.equal(passes.length, 2);
  assert.deepEqual(
    passes[0].setBindGroupCalls.map((c) => c.idx),
    [0, 1, 2]
  );
  assert.equal(passes[0].setBindGroupCalls[0].bg, rawGroup0);
  assert.equal(passes[0].setBindGroupCalls[1].bg, rawGroup1);
  assert.equal(passes[0].setBindGroupCalls[2].bg.layout.__layoutGroupIndex, 2);
});

test('PhaseL1-4: 单 GPUComputePassEncoder 合批（beginComputeBatch + external pass + SSPR 6阶段=1 Pass）与 1,000 次零 GC', () => {
  const { gpuDevice, commandEncoder, passes } = createMockWebGpuDeviceAndEncoder();
  const registry = createComputeKernelRegistry(gpuDevice, { backend: 'webgpu' });

  // 1) beginComputeBatch / endComputeBatch 合并 3 次 dispatch 为 1 次 Pass
  registry.beginComputeBatch(commandEncoder, 'batch_3_stages');
  for (let i = 0; i < 3; i += 1) {
    const r = dispatchComputeOrFallback(registry, {
      kernelId: `stage_${i}`,
      wgsl: '@compute @workgroup_size(8, 8, 1) fn csMain() {}',
      dispatchCount: [32, 32, 1],
      workgroupSize: [8, 8, 1],
    });
    assert.equal(r.mode, 'webgpu');
    assert.equal(r.batched, true);
  }
  const batchEnd = registry.endComputeBatch();
  assert.equal(batchEnd, true);
  assert.equal(passes.length, 1);
  assert.equal(passes[0].dispatchCalls.length, 3);
  assert.equal(passes[0].endedCount, 1);

  // 2) 外部 descriptor.computePass 复用（绝不擅自调用 end()）
  const externalPass = commandEncoder.beginComputePass({ label: 'external_caller_pass' });
  const extRes = dispatchComputeOrFallback(registry, {
    kernelId: 'stage_ext',
    wgsl: '@compute @workgroup_size(64) fn csMain() {}',
    dispatchCount: [64, 1, 1],
    workgroupSize: [64, 1, 1],
    computePass: externalPass,
  });
  assert.equal(extRes.mode, 'webgpu');
  assert.equal(extRes.batched, true);
  assert.equal(passes[1].endedCount, 0);
  externalPass.end();
  assert.equal(passes[1].endedCount, 1);

  // 3) SSPR 2 平面（default_water + wall）× 3 阶段 = 6 dispatches 合批为 1 次 GPUComputePassEncoder
  const sspr = createSsprPlanarReflectionPass({
    enabled: true,
    backend: 'webgpu',
    gpuDevice,
    maxWidth: 640,
    maxHeight: 360,
  });
  sspr.registerPlane('wall', [0, 0, 1, 5]);
  const ssprExec = sspr.execute({ commandEncoder });
  assert.equal(ssprExec.ssprMode, 'webgpu_arbitrary_plane');
  assert.equal(ssprExec.computeDispatches, 6);
  assert.equal(ssprExec.actualGpuDispatches, 6);
  assert.equal(ssprExec.batchedSinglePass, true);
  assert.equal(ssprExec.fallbackReason, null);
  assert.equal(passes.length, 3);
  assert.equal(passes[2].label, 'sspr_3stage_batch');
  assert.equal(passes[2].dispatchCalls.length, 6);
  assert.equal(passes[2].endedCount, 1);
  sspr.dispose();

  // 4) 1,000 次连续合批分发零新对象（严格复用 outResult）
  const reusableOut = {
    mode: 'init',
    skipped: false,
    fallbackReason: null,
    batched: false,
    workgroupsX: 0,
    workgroupsY: 0,
    workgroupsZ: 0,
    durationMs: 0,
    fallbackResult: null,
  };
  registry.beginComputeBatch(commandEncoder, 'zero_gc_1000');
  for (let i = 0; i < 1000; i += 1) {
    const r = dispatchComputeOrFallback(
      registry,
      {
        kernelId: 'stage_0',
        wgsl: '@compute @workgroup_size(8, 8, 1) fn csMain() {}',
        dispatchCount: [16, 16, 1],
        workgroupSize: [8, 8, 1],
      },
      reusableOut
    );
    assert.equal(r, reusableOut);
    assert.equal(r.workgroupsX, 2);
    assert.equal(r.workgroupsY, 2);
  }
  registry.endComputeBatch();
  assert.equal(passes[3].dispatchCalls.length, 1000);
});

test('PhaseL1-5: audit-shaders.mjs 全仓着色器收集覆盖率与 WGSL 静态结构审计正/负向拦截', async () => {
  const { glslShaders, wgslShaders } = await collectAllEngineShaders(ENGINE_ROOT);
  assert.ok(glslShaders.length >= 70, `预期收集 >= 70 份 GLSL 着色器，实际 ${glslShaders.length}`);
  assert.ok(wgslShaders.length >= 65, `预期收集 >= 65 份 WGSL 着色器，实际 ${wgslShaders.length}`);

  // 正向：全仓 WGSL 严格静态结构审计 0 失败
  const staticResults = wgslShaders.map((s) => auditWgslStatic(s.id, s.source, s.wgslKind));
  const failed = staticResults.filter((r) => !r.ok);
  assert.equal(failed.length, 0, `WGSL 静态审计存在失败项: ${JSON.stringify(failed)}`);

  // 负向 1：GLSL 关键字混入 WGSL 必须拦截
  const negGlslLeak = auditWgslStatic('neg_glsl_leak', 'fn bad() { let c = vec3(1.0); }', 'snippet');
  assert.equal(negGlslLeak.ok, false);

  // 负向 2：重复 @group/@binding 必须拦截
  const negDupBind = auditWgslStatic(
    'neg_dup_bind',
    '@group(0) @binding(0) var<uniform> a: vec4<f32>;\n@group(0) @binding(0) var<uniform> b: vec4<f32>;\n@compute @workgroup_size(64) fn main() {}',
    'compute_module'
  );
  assert.equal(negDupBind.ok, false);

  // 负向 3：@workgroup_size 超过 256 上限必须拦截
  const negOverLimit = auditWgslStatic(
    'neg_over_limit',
    '@compute @workgroup_size(32, 32, 1) fn main() {}',
    'compute_module'
  );
  assert.equal(negOverLimit.ok, false);
});

test('PhaseL1-6: FTEngine v0.2.x 版本对齐、scripts.audit:shaders 登记与 THREE_SDF_TEXT_* GLSL3 修复核验', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(pkg.scripts?.['audit:shaders'], 'node ./tools/audit-shaders.mjs');

  const pipeline = createFtWorldRenderPipeline({ enableShadows: false });
  assert.equal(pipeline.getDiagnostics().pipelineVersion, pkg.version);
  pipeline.dispose();

  // THREE_SDF_TEXT_VERT / FRAG 已根治 GLSL 100 fwidth 编译报错，升级为原生 GLSL 300 es 语法
  assert.ok(!/\battribute\b/.test(THREE_SDF_TEXT_VERT));
  assert.ok(!/\bvarying\b/.test(THREE_SDF_TEXT_FRAG));
  assert.ok(/\btexture\s*\(/.test(THREE_SDF_TEXT_FRAG));
  assert.ok(/\bout\s+vec4\s+fragColor\s*;/.test(THREE_SDF_TEXT_FRAG));
});
