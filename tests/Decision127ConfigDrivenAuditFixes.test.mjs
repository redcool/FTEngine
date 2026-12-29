// Decision127ConfigDrivenAuditFixes.test.mjs — 决策 #127 (T-20261226-001) 配置驱动系统审核 4 组根治回归单测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_ENGINE_CONFIG_BASE_PATH,
  MAX_CONFIG_AUDIT_LOGS,
  createFtConfigRegistry,
} from '../foundation/config-system/index.js';
import { createVmStreamingScheduler } from '../foundation/virtual-mesh/VmStreamingScheduler.js';
import { createWebGpuAtmosphericSkyLutSystem } from '../foundation/atmosphere/AtmosphericSkyLutSystem.js';
import {
  COLOR_MIPMAP_GI_DEFAULTS,
  createColorMipmapGiTemporalSolver,
  createWebGpuColorMipmapGiPass,
} from '../foundation/dynamic-gi/ColorMipmapDynamicGi.js';
import { createUnifiedBoxDecalSystem, evaluateTerrainSeamBlendCpu } from '../foundation/decals/index.js';
import { createFtConfigEditorPanel } from '../editor/FtConfigEditorPanel.js';
import { createEditorSaveBridge, validateEditorSavePath } from '../editor/EditorSaveBridge.js';
import { validateEditorSaveRelativePath, DEFAULT_RUNTIME_JSON_SAVE_PREFIXES } from '../../FTCommonTools/static-dev-server/EditorSaveEndpoint.js';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');

test('D127-01 [P1]: 配置读写默认路径统一 + EditorSaveBridge 与服务端 EditorSaveEndpoint 白名单 100% 联调对齐', async () => {
  assert.equal(DEFAULT_ENGINE_CONFIG_BASE_PATH, 'content/data/worlds/engine-config');
  assert.ok(DEFAULT_RUNTIME_JSON_SAVE_PREFIXES.includes('content/data/engine-config/'), '服务端必须放行 content/data/engine-config/');
  assert.ok(DEFAULT_RUNTIME_JSON_SAVE_PREFIXES.includes('content/data/worlds/'));

  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const panel = createFtConfigEditorPanel({ configRegistry: reg, container: null, windowObj: null });
  assert.equal(panel.getSaveBasePath(), DEFAULT_ENGINE_CONFIG_BASE_PATH);

  // loadProjectConfigsFromHttp 默认路径必须与 panel.getSaveBasePath() 严格一致
  const requestedUrls = [];
  await reg.loadProjectConfigsFromHttp(undefined, {
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return { ok: false, status: 404 };
    },
  });
  assert.ok(requestedUrls.every((u) => u.startsWith(`${DEFAULT_ENGINE_CONFIG_BASE_PATH}/`)), `默认读取路径不对齐: ${requestedUrls[0]}`);
  panel.dispose();

  // 前后端路径校验真实联调：双合法目录均放行，穿越与盘符均拦截
  for (const goodPath of ['content/data/worlds/engine-config/quality.json', 'content/data/engine-config/quality.json']) {
    assert.equal(validateEditorSavePath(goodPath, 'engineConfig').valid, true, `前端应放行 ${goodPath}`);
    assert.equal(validateEditorSaveRelativePath(goodPath, ENGINE_ROOT).valid, true, `服务端应放行 ${goodPath}`);
  }
  for (const badPath of ['../secret.json', 'content/data/engine-config/../../evil.json', 'C:/Windows/evil.json', '/etc/passwd.json']) {
    assert.equal(validateEditorSavePath(badPath, 'engineConfig').valid, false, `前端应拦截 ${badPath}`);
    assert.equal(validateEditorSaveRelativePath(badPath, ENGINE_ROOT).valid, false, `服务端应拦截 ${badPath}`);
  }
});

test('D127-02 [P1]: 4 大核心子系统（VM流控 / 大气LUT / ColorMipmap / BoxDecal）运行期真热更新 + 4 轮创建销毁 0 监听泄漏', () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  assert.equal(reg.listenerCount, 0);

  for (let round = 0; round < 4; round += 1) {
    const sched = createVmStreamingScheduler({ profile: 'desktop', configRegistry: reg });
    const atmo = createWebGpuAtmosphericSkyLutSystem({ device: null, configRegistry: reg });
    const cmSolver = createColorMipmapGiTemporalSolver({ configRegistry: reg });
    const cmPass = createWebGpuColorMipmapGiPass({ device: null, configRegistry: reg });
    const decals = createUnifiedBoxDecalSystem({ backend: 'webgl2', configRegistry: reg });
    decals.spawnDecal({ position: [1, 0, -2], size: [2, 1, 2] });

    // 1. VM 流控热更新
    reg.setParam('virtual-mesh', 'streaming.desktop.maxPagesPerFrame', 14);
    assert.equal(sched.config.maxPagesPerFrame, 14, 'VmStreamingScheduler 必须热响应 virtual-mesh.json');

    // 2. 大气天空 + Froxel 7 参热更新
    reg.setParam('atmosphere-post', 'atmosphere.sunElevationDeg', 12.5);
    reg.setParam('atmosphere-post', 'atmosphere.sunAzimuthDeg', 110);
    reg.setParam('atmosphere-post', 'atmosphere.turbidity', 2.4);
    reg.setParam('atmosphere-post', 'atmosphere.mieG', 0.86);
    reg.setParam('atmosphere-post', 'atmosphere.enableFroxelFog', true);
    reg.setParam('atmosphere-post', 'atmosphere.maxFogDistMeters', 420);
    reg.setParam('atmosphere-post', 'atmosphere.baseFogDensity', 0.008);
    const aSt = atmo.getStats();
    assert.equal(aSt.sunElevationDeg, 12.5);
    assert.equal(aSt.sunAzimuthDeg, 110);
    assert.equal(aSt.turbidity, 2.4);
    assert.equal(aSt.mieG, 0.86);
    assert.equal(aSt.froxelEnabled, true);
    assert.equal(aSt.maxFogDistMeters, 420);
    assert.equal(aSt.baseFogDensity, 0.008);

    // 3. ColorMipmap 4 参热更新（CPU 求解器 + WebGPU Pass 均同步）
    reg.setParam('lighting-gi', 'colorMipmap.emaAlpha', 0.15);
    reg.setParam('lighting-gi', 'colorMipmap.gain', 0.31);
    reg.setParam('lighting-gi', 'colorMipmap.maxBounceLum', 2.5);
    reg.setParam('lighting-gi', 'colorMipmap.aoModulation', 0.5);
    assert.equal(cmSolver.getState().emaAlpha, 0.15);
    assert.equal(cmSolver.getState().gain, 0.31);
    assert.equal(cmSolver.getState().maxBounceLum, 2.5);
    assert.equal(cmSolver.getState().aoModulation, 0.5);
    assert.equal(cmPass.getStats().emaAlpha, 0.15);
    assert.equal(cmPass.getStats().gain, 0.31);
    assert.equal(cmPass.getStats().maxBounceLum, 2.5);
    assert.equal(cmPass.getStats().aoModulation, 0.5);

    // 4. UnifiedBoxDecal + TerrainSeamBlend 热更新
    reg.setParam('decals', 'boxDecal.defaultOpacity', 0.65);
    reg.setParam('decals', 'boxDecal.upClipThreshold', 0.55);
    reg.setParam('decals', 'boxDecal.verticalFadeStart', 0.24);
    reg.setParam('decals', 'terrainSeamBlend.blendHeightMeters', 1.5);
    const dDiag = decals.getDiagnostics();
    assert.equal(dDiag.decalConfig.defaultOpacity, 0.65);
    assert.equal(dDiag.decalConfig.upClipThreshold, 0.55);
    assert.equal(dDiag.decalConfig.verticalFadeStart, 0.24);
    assert.equal(dDiag.decalConfig.terrainSeamBlendHeight, 1.5);
    assert.equal(decals.getActiveDecals()[0].upClipThreshold, 0.55);
    assert.ok(evaluateTerrainSeamBlendCpu({ worldY: 1.0, terrainHeightY: 0, configRegistry: reg }) > 0.1);

    sched.dispose(); atmo.dispose(); cmSolver.dispose(); cmPass.dispose(); decals.dispose();
    reg.resetDomain('virtual-mesh');
    reg.resetDomain('atmosphere-post');
    reg.resetDomain('lighting-gi');
    reg.resetDomain('decals');
  }
  assert.equal(reg.listenerCount, 0, '4 轮创建/销毁后所有子系统监听必须严格归 0 无泄漏');
});

test('D127-03 [P1]: FtConfigRegistry 根治空串/null/bool 误判为 0、防原型污染、原子 resetDomain 与 auditLogs 500 上限', () => {
  const warns = [];
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: (_m, e) => warns.push(e) } });

  // 1. 空串 / 空白串 / null / boolean 绝不可经 Number() 静默变为 0 或 1
  for (const badVal of ['', '   ', null, false, true]) {
    const res = reg.setParam('lighting-gi', 'colorMipmap.gain', badVal);
    assert.equal(res.value, COLOR_MIPMAP_GI_DEFAULTS.defaultGain, `非法数值 ${JSON.stringify(badVal)} 必须回退默认值 ${COLOR_MIPMAP_GI_DEFAULTS.defaultGain} 而非 ${res.value}`);
    assert.equal(res.clamped, true);
  }

  // 2. 防原型污染：拒绝 __proto__ / constructor / prototype 路径段
  for (const evilPath of ['__proto__.polluted', 'colorMipmap.__proto__.x', 'constructor.prototype.y', 'prototype.z']) {
    assert.throws(() => reg.setParam('lighting-gi', evilPath, 1), /unknown or forbidden/);
    assert.equal(reg.getParam('lighting-gi', evilPath), undefined);
  }
  assert.equal(({}).polluted, undefined, '全局 Object.prototype 绝不可被污染');

  // 3. 原子 resetDomain('quality') 严格只触发 1 次 onChange
  reg.setParam('quality', 'presets.high.lodErrorPx', 0.5);
  let changeCalls = 0;
  const off = reg.onChange(() => { changeCalls += 1; });
  reg.resetDomain('quality');
  off();
  assert.equal(changeCalls, 1, 'resetDomain 必须原子化单次广播，绝非 110× 逐键风暴');
  assert.equal(reg.getParam('quality', 'presets.high.lodErrorPx'), 0.85);

  // 4. auditLogs 500 条 FIFO 上限保护
  reg.clearAuditLogs();
  for (let i = 0; i < MAX_CONFIG_AUDIT_LOGS + 150; i += 1) {
    reg.setParam('lighting-gi', 'colorMipmap.gain', 9.9);
  }
  assert.equal(reg.getAuditLogs().length, MAX_CONFIG_AUDIT_LOGS, `auditLogs 必须严格限幅 <= ${MAX_CONFIG_AUDIT_LOGS}`);
});

test('D127-04 [P1]: FtConfigEditorPanel 双向同步外部变更 + 原子重置 + 离线单包合并导出', async () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const downloads = [];
  const offlineBridge = createEditorSaveBridge({
    fetchImpl: async () => ({ ok: false, status: 503 }),
    downloadImpl: (filename, text) => downloads.push({ filename, text }),
  });

  const panel = createFtConfigEditorPanel({
    configRegistry: reg,
    saveBridge: offlineBridge,
    container: null,
    windowObj: null,
    initialDomain: 'quality',
  });

  // 1. 外部修改配置触发面板双向同步计数递增
  reg.setParam('quality', 'presets.high.lodErrorPx', 0.6);
  assert.equal(panel.getExternalSyncCount(), 1, '外部 setParam 应触发面板双向同步');

  // 2. 重置默认走原子 resetDomain，仅 1 次广播
  let resetEvents = 0;
  const off = reg.onChange(() => { resetEvents += 1; });
  panel.resetDomainToDefaults('quality');
  off();
  assert.equal(resetEvents, 1, '面板重置 quality 域必须仅触发 1 次原子广播');
  assert.equal(reg.getParam('quality', 'presets.high.lodErrorPx'), 0.85);

  // 3. 离线 saveAllDomains 仅触发 1 次合并 bundle 下载（防 6 次弹窗拦截）
  const saveAllRes = await panel.saveAllDomains();
  assert.equal(saveAllRes.mode, 'offline_bundle');
  assert.equal(downloads.length, 1, '离线保存全部必须合并为单次下载');
  assert.equal(downloads[0].filename, 'ft-engine-config-bundle.json');
  const bundle = JSON.parse(downloads[0].text);
  assert.equal(Object.keys(bundle.domains).length, 6);

  panel.dispose();
  assert.equal(reg.listenerCount, 0, '面板 dispose 后必须退订 configRegistry');
});

test('D127-05 [P2]: 全部本轮改动文件 0 空 catch / 0 盘符 / 0 错误 config/defaults 注释 / 严格 <= 450L', () => {
  const checked = [
    'foundation/config-system/FtConfigRegistry.js',
    'foundation/quality-settings/FtQualitySettings.js',
    'foundation/virtual-mesh/VmStreamingScheduler.js',
    'foundation/atmosphere/AtmosphericSkyLutSystem.js',
    'foundation/dynamic-gi/ColorMipmapDynamicGi.js',
    'foundation/dynamic-gi/DynamicGiPipelineSwitcher.js',
    'foundation/decals/UnifiedBoxDecalSystem.js',
    'foundation/decals/WebGpuBoxDecalAndSeamSystem.js',
    'editor/EditorSaveBridge.js',
    'editor/FtConfigEditorPanel.js',
  ];
  for (const rel of checked) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trim().split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 超出 450L: ${lines}L`);
    assert.equal((src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length, 0, `${rel} 不得含空 catch`);
    assert.equal(/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(src), false, `${rel} 不得含绝对盘符`);
    assert.equal(/FTEngine\/config\/defaults\//.test(src), false, `${rel} 不得残留过期 FTEngine/config/defaults/ 路径注释`);
  }
});
