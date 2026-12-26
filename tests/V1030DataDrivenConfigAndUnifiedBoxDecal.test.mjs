// V1030DataDrivenConfigAndUnifiedBoxDecal.test.mjs — 全 JSON 数据驱动配置中枢（6 份自描述小 JSON + 钳制告警 + FTEditor 热改保存 + init/sync）与跨平台统一 BoxDecal 样板单测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ENGINE_CONFIG_DOMAINS,
  ENGINE_DEFAULT_CONFIG_SCHEMAS,
  createFtConfigRegistry,
  getDefaultFtConfigRegistry,
} from '../foundation/config-system/index.js';

import { createFtQualitySettings } from '../foundation/quality-settings/index.js';
import { createWebGpuSimpleBloomPass, createWebGpuSimpleDofPass } from '../foundation/post-process/index.js';
import { createWebGpuHiZSsrPass } from '../foundation/reflections/index.js';
import { createWebGpuDynamicGiSwitcher } from '../foundation/dynamic-gi/index.js';
import { createSimpleBloomPass } from '../rendering/post-process/SimpleBloomPass.js';
import { createSimpleDofPass } from '../rendering/post-process/SimpleDofPass.js';
import { createFtConfigEditorPanel } from '../editor/FtConfigEditorPanel.js';
import { createEditorSaveBridge, validateEditorSavePath } from '../editor/EditorSaveBridge.js';

import {
  BOX_DECAL_KINDS,
  FT_BOX_DECAL_SHADER_SCHEMA,
  WGSL_UNIFIED_BOX_DECAL_FRAG,
  GLSL300_UNIFIED_BOX_DECAL_FRAG,
  compileUnifiedBoxDecalShaders,
  createUnifiedBoxDecalSystem,
  computeBoxUpClipFactor,
} from '../foundation/decals/index.js';

import * as LegacyBoxDecal from '../rendering/box-render/BoxDecal.js';
import { initProjectConfigDirectory, syncProjectConfigDirectory } from '../tools/ft-config-sync.mjs';
import { resolveNagaBinaryPath, createRustNagaInvoker } from '../../FTCommonTools/ft-shader-compiler/ft-shader-compile.mjs';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');

test('TC-V1030-01: 6 份自描述引擎默认小 JSON 完备（含 min/max/options/desc）且全局单例冻结只读', () => {
  assert.equal(ENGINE_CONFIG_DOMAINS.length, 6);
  const reg = getDefaultFtConfigRegistry();
  for (const domain of ENGINE_CONFIG_DOMAINS) {
    const filePath = path.join(ENGINE_ROOT, 'foundation', 'config-system', 'defaults', `${domain}.json`);
    assert.equal(fs.existsSync(filePath), true, `缺少默认 JSON: ${domain}.json`);
    const entries = reg.getSchemaEntries(domain);
    assert.ok(entries.length >= 4, `${domain}.json 应包含完整自描述参数条目`);
    for (const e of entries) {
      assert.ok(e.desc && e.desc.length > 0, `${domain}.${e.path} 必须包含中文说明 desc`);
      if (e.type === 'number') {
        assert.ok(Number.isFinite(e.min) && Number.isFinite(e.max) && e.min <= e.value && e.value <= e.max, `${domain}.${e.path} 默认值必须在 [min, max] 范围内`);
      }
      if (e.type === 'enum') {
        assert.ok(Array.isArray(e.options) && e.options.includes(e.value), `${domain}.${e.path} 默认值必须在 options 内`);
      }
    }
    assert.equal(Object.isFrozen(reg.getDomain(domain)), true, `${domain} 纯值快照必须冻结防误改`);
  }
});

test('TC-V1030-02: 项目整套覆盖 + 越界数值自动钳回并输出告警日志 + 引擎新增字段自动缺省兜底', () => {
  const captured = [];
  const reg = createFtConfigRegistry({
    logger: { info: (_m, e) => captured.push(e), warn: (_m, e) => captured.push(e) },
    projectConfigs: {
      'lighting-gi': {
        // 故意省略 defaultMode / ssgi / gtao，模拟旧项目缺少引擎新增字段
        colorMipmap: {
          gain: { value: 0.99 },      // 超出 [0, 0.35] 安全红线 -> 必须钳回 0.35 并 WARN
          emaAlpha: { value: 0.001 }, // 低于 min=0.01 -> 必须钳回 0.01 并 WARN
        },
        ssrc: {
          stepCount: { value: 6 },    // 合法项目覆盖值 -> 严格保留
        },
      },
      quality: {
        defaultLevel: { value: 'invalid_tier' }, // 非法枚举 -> 回退默认 'high' 并 WARN
      },
    },
  });

  const gi = reg.getDomain('lighting-gi');
  assert.equal(gi.colorMipmap.gain, 0.35, '超标 gain 必须钳回安全上限 0.35');
  assert.equal(gi.colorMipmap.emaAlpha, 0.01, '过小 emaAlpha 必须钳回安全下限 0.01');
  assert.equal(gi.ssrc.stepCount, 6, '合法项目参数必须原样保留');
  assert.equal(gi.defaultMode, 'sh16', '项目缺失字段必须自动回落引擎默认值');
  assert.equal(reg.getDomain('quality').defaultLevel, 'high', '非法枚举必须回退安全默认档位');

  const warns = captured.filter((l) => l.level === 'warn');
  const infos = captured.filter((l) => l.level === 'info');
  assert.ok(warns.some((w) => w.key === 'lighting-gi.colorMipmap.gain' && w.clamped === 0.35), '必须输出超标钳回 WARN 日志');
  assert.ok(warns.some((w) => w.key === 'quality.defaultLevel'), '必须输出非法枚举回退 WARN 日志');
  assert.ok(infos.some((i) => i.key === 'lighting-gi.defaultMode'), '必须输出缺失键自动兜底 INFO 日志');
});

test('TC-V1030-03: FTEditor 界面热修改立即生效 + 导出保留元数据 + ft-config-sync init/sync 磁盘闭环', () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const qs = createFtQualitySettings({ initialLevel: 'high', configRegistry: reg });

  let notified = 0;
  qs.onQualityChanged(() => { notified += 1; });

  // 模拟 FTEditor 拖动滑块修改 quality.presets.high.lodErrorPx -> 立即生效！
  const editRes = reg.setParam('quality', 'presets.high.lodErrorPx', 0.55);
  assert.equal(editRes.value, 0.55);
  assert.equal(qs.getSettings().lodErrorPx, 0.55, 'FTEditor 修改 JSON 配置后 FtQualitySettings 应立即生效');
  assert.equal(notified, 1);

  // 导出 JSON 必须保留 min/max/desc 元数据与最新 value
  const exported = JSON.parse(reg.exportDomainJson('quality'));
  assert.equal(exported.presets.high.lodErrorPx.value, 0.55);
  assert.equal(exported.presets.high.lodErrorPx.min, 0.4);
  assert.ok(exported.presets.high.lodErrorPx.desc.length > 0);
  qs.dispose();

  // 磁盘闭环：init 拷出全套 -> 模拟项目改动 1 项并删掉 1 个新键 -> sync 无损保留项目修改并补回新键
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-cfg-sync-'));
  try {
    const initRes = initProjectConfigDirectory(tmpDir);
    assert.equal(initRes.written.length, 6);

    const decalsPath = path.join(tmpDir, 'decals.json');
    const projDecals = JSON.parse(fs.readFileSync(decalsPath, 'utf8'));
    projDecals.boxDecal.capacity.value = 1024;
    delete projDecals.terrainSeamBlend; // 模拟老项目缺少引擎新增段
    fs.writeFileSync(decalsPath, JSON.stringify(projDecals, null, 2), 'utf8');

    const syncRes = syncProjectConfigDirectory(tmpDir);
    assert.equal(syncRes.syncedFiles.length, 6);
    const syncedDecals = JSON.parse(fs.readFileSync(decalsPath, 'utf8'));
    assert.equal(syncedDecals.boxDecal.capacity.value, 1024, 'sync 绝不能覆盖项目已修改值');
    assert.equal(syncedDecals.terrainSeamBlend.blendHeightMeters.value, 0.65, 'sync 必须无损补回引擎新增字段与元数据');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V1030-04: 统一 BoxDecal 跨平台调度入口（WebGPU/WebGL2 同源）+ FT Shader Compiler (WGSL->Rust Naga GLSL 300 es)', () => {
  // 1. L2 BoxDecal.js 已瘦身为薄转发壳，与 L0 严格共享同一契约 (===)
  assert.equal(LegacyBoxDecal.BOX_DECAL_KINDS, BOX_DECAL_KINDS);
  assert.equal(LegacyBoxDecal.computeBoxUpClipFactor, computeBoxUpClipFactor);
  const legacySrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering', 'box-render', 'BoxDecal.js'), 'utf8');
  assert.ok(legacySrc.trim().split(/\r?\n/).length <= 50, 'L2 BoxDecal.js 应瘦身为 <=50L 薄门面，零重复逻辑');

  // 2. FT Shader Compiler 单真源：WGSL -> GLSL 300 es（若本机有真 Rust Naga 则实测真 Naga 编译！）
  assert.ok(WGSL_UNIFIED_BOX_DECAL_FRAG.includes('fn fsBoxDecal'));
  assert.ok(GLSL300_UNIFIED_BOX_DECAL_FRAG.includes('#version 300 es'));
  assert.equal(/\bdiscard\s*;/.test(WGSL_UNIFIED_BOX_DECAL_FRAG), false);

  const nagaBin = resolveNagaBinaryPath();
  if (nagaBin) {
    const nagaRes = compileUnifiedBoxDecalShaders({ nagaInvoker: createRustNagaInvoker({ nagaBinPath: nagaBin }), preferNaga: true });
    assert.equal(nagaRes.backends.glsl300, 'rust_naga', `Rust Naga BoxDecal 编译失败: ${nagaRes.diagnostics.join('; ')}`);
    assert.ok(nagaRes.outputs.glsl300.includes('#version 300 es'));
  }

  // 3. 同一 L0 入口调度 WebGL2 发射器与 WebGPU 数据布局完全一致
  let emitted = null;
  const sys = createUnifiedBoxDecalSystem({
    backend: 'webgl2',
    webgl2Emitter: (_ctx, payload) => { emitted = payload; return true; },
  });
  sys.spawnDecal({ kind: BOX_DECAL_KINDS.BULLET_HOLE, position: [3, 0.2, -5], size: [2, 1, 2] });
  assert.equal(sys.encode({}, { width: 1280, height: 720 }), true);
  assert.equal(emitted.activeCount, 1);
  assert.ok(emitted.glsl300Fragment.includes('#version 300 es'));
  sys.dispose();
});

test('TC-V1030-05: 全新增配置与统一 BoxDecal 文件严守规模/0空catch/0盘符/0Three 红线', () => {
  const files = [
    'foundation/config-system/FtConfigRegistry.js',
    'foundation/decals/UnifiedBoxDecalSystem.js',
    'editor/FtConfigEditorPanel.js',
    'tools/ft-config-sync.mjs',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trim().split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 超出 450L: ${lines}L`);
    assert.equal((src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length, 0, `${rel} 含空 catch`);
    assert.equal(/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(src), false, `${rel} 含绝对盘符`);
    if (rel.startsWith('foundation/')) {
      assert.equal(/from\s+['"]three['"]/.test(src), false, `L0 ${rel} 禁静态导入 three`);
    }
  }
});

test('TC-V1030-06: 后效（WebGPU + WebGL2 SimpleBloom/SimpleDoF）与反射/GI 全面接入 JSON 数据驱动热更新', () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });

  // 1. WebGPU L0 SimpleBloom / SimpleDoF / Hi-Z SSR / GI Switcher 均响应 JSON 热修改立即生效
  const gpuBloom = createWebGpuSimpleBloomPass({ device: null, configRegistry: reg });
  const gpuDof = createWebGpuSimpleDofPass({ device: null, configRegistry: reg });
  const gpuSsr = createWebGpuHiZSsrPass({ device: null, configRegistry: reg });
  const giSw = createWebGpuDynamicGiSwitcher({ device: null, configRegistry: reg });

  assert.equal(gpuBloom.isEnabled, false);
  reg.setParam('atmosphere-post', 'simpleBloom.enabled', true);
  reg.setParam('atmosphere-post', 'simpleBloom.intensity', 0.66);
  assert.equal(gpuBloom.isEnabled, true, 'WebGPU SimpleBloom 应实时热响应 JSON 开关');
  assert.equal(gpuBloom.getStats().intensity, 0.66, 'WebGPU SimpleBloom 强度应实时热更新');

  reg.setParam('atmosphere-post', 'simpleDof.enabled', true);
  reg.setParam('atmosphere-post', 'simpleDof.tapCount', 8);
  assert.equal(gpuDof.isEnabled, true);
  assert.equal(gpuDof.getStats().tapCount, 8);

  reg.setParam('reflections', 'hizSsr.enabled', true);
  reg.setParam('reflections', 'hizSsr.maxSteps', 20);
  assert.equal(gpuSsr.isEnabled, true);
  assert.equal(gpuSsr.getStats().maxSteps, 20);

  reg.setParam('lighting-gi', 'defaultMode', 'color_mipmap');
  assert.equal(giSw.getMode(), 'color_mipmap', 'GI 切换器应热响应 lighting-gi.json');

  // 2. WebGL2 L2 SimpleBloomPass / SimpleDofPass 接入 configRegistry 后同样实时热更新
  const glBloom = createSimpleBloomPass({ enabled: false, configRegistry: reg });
  const glDof = createSimpleDofPass({ enabled: false, configRegistry: reg });
  assert.equal(glBloom.getEffectiveIntensity(), 0.66);
  reg.setParam('atmosphere-post', 'simpleBloom.intensity', 0.42);
  assert.equal(glBloom.getEffectiveIntensity(), 0.42, 'WebGL2 SimpleBloomPass 应实时同步 JSON 强度');
  reg.setParam('atmosphere-post', 'simpleDof.maxBlurPx', 7.5);
  assert.equal(glDof.getDiagnostics().maxBlurPixels, 7.5, 'WebGL2 SimpleDofPass 应实时同步 JSON 模糊半径');

  gpuBloom.dispose(); gpuDof.dispose(); gpuSsr.dispose(); giSw.dispose(); glBloom.dispose(); glDof.dispose();
});

test('TC-V1030-07: FTEditor FtConfigEditorPanel 自动枚举元数据 + 热改钳制告警 + EditorSaveBridge 原子保存 JSON', async () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const savedPayloads = [];
  const bridge = createEditorSaveBridge({
    fetchImpl: async (url, opts) => {
      savedPayloads.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ saved: true }) };
    },
  });

  // 路径白名单安全校验：放行 engineConfig 白名单路径、严拒穿越与盘符
  assert.equal(validateEditorSavePath('content/data/worlds/engine-config/atmosphere-post.json', 'engineConfig').valid, true);
  assert.equal(validateEditorSavePath('../secret.json', 'engineConfig').valid, false);

  const panel = createFtConfigEditorPanel({
    configRegistry: reg,
    saveBridge: bridge,
    container: null,
    windowObj: null,
    initialDomain: 'atmosphere-post',
  });
  assert.ok(panel.getSchemaEntries().length >= 10, '面板应自动读取 atmosphere-post 全部元数据条目');

  // 界面输入越界值 -> 自动钳回并在状态栏给出 WARN 提示
  const clampRes = panel.updateParam('lighting-gi', 'colorMipmap.gain', 0.88);
  assert.equal(clampRes.value, 0.35);
  assert.equal(clampRes.clamped, true);
  assert.equal(panel.getStatus().warn, true);

  // 界面修改后效参数并一键保存 JSON -> 通过 POST /__ft-editor/save 写回含元数据的完整 JSON
  panel.updateParam('atmosphere-post', 'simpleBloom.intensity', 0.52);
  const saveRes = await panel.saveDomain('atmosphere-post');
  assert.equal(saveRes.saved, true);
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].body.path, 'content/data/worlds/engine-config/atmosphere-post.json');
  const parsed = JSON.parse(savedPayloads[0].body.content);
  assert.equal(parsed.simpleBloom.intensity.value, 0.52);
  assert.equal(parsed.simpleBloom.intensity.max, 1.5, '保存的 JSON 必须完整保留安全上下限元数据');

  // 重置默认立即恢复
  panel.resetDomainToDefaults('atmosphere-post');
  assert.equal(reg.getParam('atmosphere-post', 'simpleBloom.intensity'), 0.28);
  panel.dispose();
});
