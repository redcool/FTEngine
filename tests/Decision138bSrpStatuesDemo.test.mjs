// Decision138bSrpStatuesDemo.test.mjs — 决策 #138B Wave 1：FT-SRPBatcher 雕像逐物渲染演示台专项回归单测（<=320L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditOpaqueVariantEarlyZ, FT_PBR_VARIANT_CATALOG } from '../rendering/pbr/FtPbrVariantMatrix.js';
import { createFtSrpSingleObjectBatcher } from '../rendering/pipeline/FtSrpSingleObjectBatcher.js';
import { SHOWCASE_DOMAINS } from '../examples/showcase-catalog.js';
import {
  SRP_STATUE_ARCHETYPES,
  SRP_VARIANT_BUCKET_META,
  extractStatueMeshFromFtvmBuffer,
  buildProceduralFallbackStatueMeshes,
  loadSrpStatueArchetypeMeshes,
  buildSrpStatuePlazaDescriptors,
  countNaiveScatteredPipelineSwitches,
} from '../examples/srp-statues/SrpStatuesSceneBuilder.js';
import {
  SRP_UBO_BLOCK_NAME,
  buildSrpStatueVariantVertexGlsl,
  buildSrpStatueVariantFragmentGlsl,
} from '../examples/srp-statues/SrpStatuesShaderMaterials.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D138B-01: SrpStatuesSceneBuilder 支持真扫描 .ftvm 最佳 LOD 提取/底面归零及 --no-commercial 零 404 程序化降级', async () => {
  let networkCalls = 0;
  const fallbackRes = await loadSrpStatueArchetypeMeshes({
    noCommercial: true,
    fetchFn: async () => { networkCalls += 1; throw new Error('Should not fetch in noCommercial mode'); },
  });
  assert.equal(networkCalls, 0, 'noCommercial 模式严禁发起任何网络请求');
  assert.equal(fallbackRes.ftvmRequests, 0);
  assert.equal(fallbackRes.source, 'procedural_fallback');
  assert.equal(fallbackRes.archetypes.length, 5);

  const procMeshes = buildProceduralFallbackStatueMeshes();
  assert.equal(procMeshes.length, 5);
  for (let i = 0; i < procMeshes.length; i += 1) {
    const m = procMeshes[i];
    assert.ok(m.triCount >= 200, `程序化雕像 #${i} 面数应充足`);
    assert.ok(Math.abs(m.minY) < 1e-5, `程序化雕像 #${i} 底面必须严格贴地 minY=0 (实际 ${m.minY})`);
    assert.ok(m.height > 1.2 && m.boundingRadius > 0.5);
  }

  // 验证服务端返回 noCommercialMode=true 或 srpStatuesAvailable=false 时同样 0 次 .ftvm 请求、0 404
  let ftvmRequested = 0;
  const capFallbackRes = await loadSrpStatueArchetypeMeshes({
    noCommercial: false,
    fetchFn: async (url) => {
      if (String(url).includes('__demo-capabilities.json')) {
        return { ok: true, json: async () => ({ noCommercialMode: true, srpStatuesAvailable: false, srpStatueUrls: null }) };
      }
      ftvmRequested += 1;
      return { ok: false, status: 404 };
    },
  });
  assert.equal(ftvmRequested, 0, '能力探测指示不可用时严禁拉取 .ftvm 触发 404');
  assert.equal(capFallbackRes.source, 'procedural_fallback');

  // 若本机存在 5 套真实扫描 .ftvm，逐一验证最佳 LOD 提取与底面归零 minY=0
  const ftvmDir = path.join(ROOT_DIR, 'tmp/external-nanite-benchmarks/ftvm');
  for (const arch of SRP_STATUE_ARCHETYPES) {
    const fp = path.join(ftvmDir, `${arch.id}.ftvm`);
    if (!fs.existsSync(fp)) continue;
    const bytes = new Uint8Array(await readFile(fp));
    const mesh = extractStatueMeshFromFtvmBuffer(bytes, { targetMaxTris: 5250, targetMaxSpan: arch.targetMaxSpan });
    assert.equal(mesh.source, 'ftvm_real_scans');
    assert.ok(mesh.triCount >= 800 && mesh.triCount <= 5250, `${arch.id} LOD 面数(${mesh.triCount})应受控在逐物甜点区间`);
    assert.ok(Math.abs(mesh.minY) < 1e-5, `${arch.id} 提取后底面必须严格 minY=0 (实际 ${mesh.minY})`);
    assert.ok(mesh.height > 1.0 && Number.isFinite(mesh.boundingRadius));
  }
});

test('D138B-02: 1,000 / 2,000 尊异构雕像经 FtSrpSingleObjectBatcher 真逐物渲染 pipelineSwitches <= 6 且静止 0 B 上传', () => {
  for (const scale of [240, 1000, 2000]) {
    const descs = buildSrpStatuePlazaDescriptors(scale);
    assert.equal(descs.length, scale);
    // 前景皇家新月内庭 0..4 必须完整覆盖 5 类扫描雕像
    const heroTypes = new Set(descs.slice(0, 5).map((d) => d.statueTypeIndex));
    assert.equal(heroTypes.size, 5, '前景 5 圣像必须覆盖全部 5 种雕像原型');

    const variantSet = new Set(descs.map((d) => d.shaderVariantKey));
    assert.equal(variantSet.size, 6, '广场雕像必须覆盖全部 6 种 FT_PBR 变体');
    assert.equal(FT_PBR_VARIANT_CATALOG.length, 6);

    const naiveSwitches = countNaiveScatteredPipelineSwitches(descs);
    assert.ok(naiveSwitches >= Math.floor(scale * 0.9), `散乱空间创建序应产生高频状态切换 (${naiveSwitches})`);

    const batcher = createFtSrpSingleObjectBatcher({ initialCapacity: scale, cullDistance: 1000 });
    batcher.setInstances(descs);

    // 首帧灌入上传后，第 2 帧静止帧必须严格 0 B 上传，且 pipelineSwitches === 6 <= 6、drawCalls === scale
    const st1 = batcher.update(null, { enableFrustum: false });
    assert.equal(st1.drawCalls, scale, '每尊雕像必须发出真实独立 DrawCall');
    assert.ok(st1.pipelineSwitches <= 6 && st1.pipelineSwitches === 6, `SRP 分桶后管线切换必须锁死 <=6 (实际 ${st1.pipelineSwitches})`);
    assert.ok(st1.dirtyUploadBytes > 0, '首帧初始化应完成一次持久化缓冲灌入');

    const st2 = batcher.update(null, { enableFrustum: false });
    assert.equal(st2.drawCalls, scale);
    assert.equal(st2.pipelineSwitches, 6);
    assert.equal(st2.dirtyUploadBytes, 0, '静止帧持久化缓冲上传必须严格为 0 B');
    assert.equal(st2.dirtyRangeCount, 0);

    // 开启 10% 动态旋转：双连续块应被位图自动合并为 <= 2 个连续脏区间上传
    const movers = descs.filter((d) => d.isDynamicMover);
    assert.equal(movers.length, Math.round(scale * 0.10));
    for (let i = 0; i < movers.length; i += 1) {
      batcher.updateObject(movers[i].itemId, { rotY: movers[i].baseRotY + 0.35 });
    }
    const stDyn = batcher.update(null, { enableFrustum: false });
    assert.equal(stDyn.pipelineSwitches, 6);
    assert.equal(stDyn.dirtyUploadBytes, movers.length * batcher.slotStrideBytes);
    assert.ok(stDyn.dirtyRangeCount >= 1 && stDyn.dirtyRangeCount <= 2, `10% 连续动态块应合并为 <=2 段上传 (实际 ${stDyn.dirtyRangeCount})`);

    // 紧接着切回静止帧：再次恢复 0 B 上传
    const stIdleAgain = batcher.update(null, { enableFrustum: false });
    assert.equal(stIdleAgain.dirtyUploadBytes, 0);
    batcher.dispose();
  }
});

test('D138B-03: 6 变体硬件 UBO 着色器契约与 Early-Z 0-discard 防火墙 + 4 轮规模重建零泄漏', () => {
  assert.equal(SRP_VARIANT_BUCKET_META.length, 6);
  for (let b = 0; b < 6; b += 1) {
    const vert = buildSrpStatueVariantVertexGlsl(b);
    const isCutout = (b % 2) === 1;
    const frag = buildSrpStatueVariantFragmentGlsl(b, isCutout);
    assert.ok(vert.includes(`uniform ${SRP_UBO_BLOCK_NAME}`), `变体 #${b} 顶点着色器须声明硬件 UBO`);
    if (!isCutout) {
      const ez = auditOpaqueVariantEarlyZ(frag);
      assert.equal(ez.passed, true, `Opaque 变体 #${b} 严禁包含 discard/clip`);
    } else {
      assert.ok(frag.includes('discard'), `Cutout/Dither 变体 #${b} 应隔离承载 discard`);
    }
  }

  const batcher = createFtSrpSingleObjectBatcher({ initialCapacity: 256 });
  for (const cnt of [240, 1000, 2000, 240]) {
    batcher.setInstances(buildSrpStatuePlazaDescriptors(cnt));
    const st = batcher.update(null, { enableFrustum: false });
    assert.equal(st.totalActive, cnt);
  }
  batcher.dispose();
  assert.equal(batcher.activeCount, 0);
});

test('D138B-04: v1130 全景展示台/DemoHub 登记与文件预算/卫生红线审计', async () => {
  const trackDomain = SHOWCASE_DOMAINS.find((d) => d.id === 'render-tracks');
  assert.ok(trackDomain, 'render-tracks 功能域应存在');
  const entry = trackDomain.features.find((f) => f.id === 'ft-srp-batcher-statues');
  assert.ok(entry, 'v1130 必须登记入 showcase-catalog.js 01 四大统一渲染轨');
  assert.equal(entry.href, './v1130-ft-srp-batcher-statues-demo.html');

  const hubHtml = await readFile(path.join(ROOT_DIR, 'examples/index.html'), 'utf8');
  assert.ok(hubHtml.includes('./v1130-ft-srp-batcher-statues-demo.html'), 'examples/index.html 须登记 v1130 卡片');

  const filesToAudit = [
    { rel: 'examples/srp-statues/SrpStatuesSceneBuilder.js', maxLines: 320 },
    { rel: 'examples/srp-statues/SrpStatuesShaderMaterials.js', maxLines: 270 },
    { rel: 'examples/srp-statues/SrpStatuesDemoRuntime.js', maxLines: 310 },
    { rel: 'examples/v1130-ft-srp-batcher-statues-demo.html', maxLines: 420 },
  ];
  for (const item of filesToAudit) {
    const src = await readFile(path.join(ROOT_DIR, item.rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= item.maxLines, `${item.rel} 行数(${lines})超过预算 ${item.maxLines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${item.rel} 严禁空 catch`);
    assert.equal(/[A-Za-z]:[\\/]/.test(src) || /file:\/\/\/[A-Za-z]:/i.test(src), false, `${item.rel} 严禁硬编码盘符`);
    assert.equal(/\.innerHTML\b/.test(src), false, `${item.rel} 严禁未转义动态 innerHTML`);
  }

  const demoSrc = await readFile(path.join(ROOT_DIR, 'examples/v1130-ft-srp-batcher-statues-demo.html'), 'utf8');
  const runtimeSrc = await readFile(path.join(ROOT_DIR, 'examples/srp-statues/SrpStatuesDemoRuntime.js'), 'utf8');
  assert.ok(demoSrc.includes('FtShowcaseCameraBinder.js') || demoSrc.includes('FtShowcaseHost.js'), 'v1130 必须接入统一 FT-VM 相机操控');
  assert.ok(runtimeSrc.includes('__FT_SRP_STATUES_API__'), 'v1130 运行时必须暴露 __FT_SRP_STATUES_API__');
});
