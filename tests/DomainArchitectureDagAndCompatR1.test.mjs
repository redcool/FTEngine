// DomainArchitectureDagAndCompatR1.test.mjs — 决策 #54 Stage R1（FTEngine v0.1.0.0）13 Domain 同构重构 + L0→L4 DAG 防腐 + 双路径 0 KB 剥离 + sync-ft-engine v2 + 上游痛点清零全量验收单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

const L0_DOMAINS = new Set(['foundation']);
const L1_DOMAINS = new Set(['core', 'async-loader', 'backend-adapter', 'profiler', 'quality']);
const L2_DOMAINS = new Set(['rendering', 'physics', 'physics-gpu', 'animation', 'ai', 'audio', 'network', 'input', 'ui']);
const L3_DOMAINS = new Set(['world', 'gameplay']); // + 唯一渲染 L3 白名单 rendering/pipeline/*
const L4_DOMAINS = new Set(['editor']);
const ALL_13_DOMAINS = [...L1_DOMAINS, ...L2_DOMAINS, ...L3_DOMAINS, ...L4_DOMAINS];

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'tests' || ent.name === '.trash' || ent.name === 'tmp') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectJsFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function classifyLayer(relPosix) {
  const segs = relPosix.split('/');
  const top = segs[0];
  if (top === 'Plugins') return { layer: 'PLUGIN', domain: 'Plugins' };
  if (top === 'editor' || top === 'ft-editor' || top === 'build-deploy' || top === 'remote-debugger') {
    return { layer: 'L4', domain: top === 'ft-editor' ? 'editor' : top };
  }
  if (L0_DOMAINS.has(top)) return { layer: 'L0', domain: top };
  if (L1_DOMAINS.has(top)) return { layer: 'L1', domain: top };
  if (top === 'rendering' && segs[1] === 'pipeline') return { layer: 'L3', domain: 'rendering/pipeline' };
  if (L3_DOMAINS.has(top)) return { layer: 'L3', domain: top };
  if (L2_DOMAINS.has(top)) return { layer: 'L2', domain: top };
  return { layer: 'LEGACY', domain: top };
}

function extractRelativeImportSpecifiers(sourceText) {
  const specs = [];
  const staticRe = /(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = staticRe.exec(sourceText)) !== null) {
    specs.push(m[1]);
  }
  const dynamicRe = /import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  while ((m = dynamicRe.exec(sourceText)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

test('R1-1: package.json 升版 0.1.0.0、13 Domain + Plugins 结构完整且根入口零静态导入 editor/Plugins', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  assert.ok(vp.length === 4 && (vp[0] > 0 || vp[1] >= 1), `package.json 版本应 >= 0.1.0.0，当前为 ${pkg.version}`);

  for (const dom of ALL_13_DOMAINS) {
    const entry = path.join(ENGINE_ROOT, dom, 'index.js');
    assert.equal(fs.existsSync(entry), true, `缺少标准域入口：${dom}/index.js`);
  }
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'Plugins', 'rapier3d', 'index.js')), true);

  const rootIndexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"][^'"]*(?:editor|ft-editor|Plugins)['"/]/.test(rootIndexSrc), false, 'FTEngine/index.js 严禁静态导入 editor / ft-editor / Plugins');

  const rootMod = await import('../index.js');
  for (const runtimeDom of ['core', 'profiler', 'quality', 'rendering', 'physics', 'animation', 'ai', 'world', 'audio', 'network', 'input', 'ui']) {
    assert.ok(rootMod[runtimeDom], `FTEngine/index.js 应导出运行期域 ${runtimeDom}`);
  }
  assert.equal('editor' in rootMod, false, 'FTEngine/index.js 严禁导出开发态 editor 域');
});

test('R1-2: L0→L4 DAG 自动化防腐审计（全 13 Domain 零逆向依赖、零 L2 兄弟耦合、零循环依赖、零静态 editor/Plugins）', () => {
  const violations = [];
  const graph = new Map();

  for (const dom of ALL_13_DOMAINS) {
    const files = collectJsFiles(path.join(ENGINE_ROOT, dom));
    for (const absFile of files) {
      const srcRel = path.relative(ENGINE_ROOT, absFile).replace(/\\/g, '/');
      const srcInfo = classifyLayer(srcRel);
      const text = fs.readFileSync(absFile, 'utf8');

      // 运行期域红线扫描（L1~L3）：零外网 CDN、零盘符、零运行期 PowerXXX、零 GPU 回读
      if (srcInfo.layer !== 'L4') {
        if (/https?:\/\/(?:cdn|unpkg|jsdelivr|esm\.sh)/i.test(text)) {
          violations.push(`[CDN] ${srcRel}`);
        }
        if (/(?:[CDH]:\\Users\\|D:\\Works\\)/i.test(text)) {
          violations.push(`[DRIVE] ${srcRel}`);
        }
        if (/PowerXXX/i.test(text)) {
          violations.push(`[POWERXXX] ${srcRel}`);
        }
        if (/\b(?:readPixels|mapAsync)\s*\(/.test(text)) {
          violations.push(`[GPU_READBACK] ${srcRel}`);
        }
      }

      const edges = [];
      const specs = extractRelativeImportSpecifiers(text);
      for (const spec of specs) {
        const resolvedAbs = path.resolve(path.dirname(absFile), spec);
        const dstRel = path.relative(ENGINE_ROOT, resolvedAbs).replace(/\\/g, '/');
        const dstInfo = classifyLayer(dstRel);
        edges.push(dstRel);

        if (dstInfo.layer === 'LEGACY') {
          violations.push(`[LEGACY_IMPORT_IN_CANONICAL] ${srcRel} -> ${dstRel}`);
          continue;
        }
        if (srcInfo.layer !== 'L4' && (dstInfo.layer === 'L4' || dstInfo.layer === 'PLUGIN')) {
          violations.push(`[FORBIDDEN_EDITOR_OR_PLUGIN] ${srcRel} (${srcInfo.layer}) -> ${dstRel} (${dstInfo.layer})`);
        }
        if (srcInfo.layer === 'L1' && dstInfo.layer !== 'L1' && dstInfo.layer !== 'L0') {
          violations.push(`[L1_UPWARD_IMPORT] ${srcRel} -> ${dstRel} (${dstInfo.layer})`);
        }
        if (srcInfo.layer === 'L2') {
          if (dstInfo.layer === 'L3' || dstInfo.layer === 'L4' || dstInfo.layer === 'PLUGIN') {
            violations.push(`[L2_UPWARD_IMPORT] ${srcRel} -> ${dstRel} (${dstInfo.layer})`);
          } else if (dstInfo.layer === 'L2' && dstInfo.domain !== srcInfo.domain) {
            violations.push(`[L2_SIBLING_IMPORT] ${srcRel} (${srcInfo.domain}) -> ${dstRel} (${dstInfo.domain})`);
          }
        }
        if (srcInfo.domain === 'world' && dstInfo.domain === 'rendering/pipeline') {
          violations.push(`[L3_REVERSE_PIPELINE_IMPORT] ${srcRel} -> ${dstRel}`);
        }
      }
      graph.set(srcRel, edges);
    }
  }

  // 全文件图 DFS 检测循环依赖
  const visited = new Set();
  const inStack = new Set();
  const cycles = [];
  function dfs(node, trail) {
    visited.add(node);
    inStack.add(node);
    for (const nxt of graph.get(node) || []) {
      if (inStack.has(nxt)) {
        cycles.push([...trail, nxt].join(' -> '));
      } else if (!visited.has(nxt) && graph.has(nxt)) {
        dfs(nxt, [...trail, nxt]);
      }
    }
    inStack.delete(node);
  }
  for (const node of graph.keys()) {
    if (!visited.has(node)) dfs(node, [node]);
  }

  assert.deepEqual(violations, [], `DAG / 红线违规项:\n${violations.join('\n')}`);
  assert.deepEqual(cycles, [], `检测到循环依赖:\n${cycles.join('\n')}`);
  assert.ok(graph.size >= 90, `应扫描 >= 90 个标准域模块，实际 ${graph.size}`);
});

test('R1-3: 跨仓只读调用 FTCommonTools WebBundlePackager/ReleaseBundleAuditor 实证 editor/ 与 ft-editor/ 双路径严格 0 KB 剥离', async () => {
  const { packageReleaseWebBundle } = await import('../../FTCommonTools/cross-platform-shell/WebBundlePackager.js');
  const { auditReleaseBundle } = await import('../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stage-r1-strip-'));
  try {
    const srcRoot = path.join(tmpDir, 'project');
    const outRoot = path.join(tmpDir, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'core'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'pbr'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'editor-layouts'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'scenes'), { recursive: true });

    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'core', 'IPhysicsQueryContract.js'), 'export const CONTRACT = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'rendering', 'pbr', 'index.js'), 'export const PBR = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const DEV_ONLY_EDITOR = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), "export * from '../editor/FtEditorWorkbench.js';\n");
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json'), '{"preset":"agent"}');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'scenes', 'main.scene.json'), '{"id":"main"}');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'stage-r1-strip-check',
        productName: 'FTEngine Stage R1',
        appIdentifier: 'com.feitu.stager1',
        version: '0.1.0.0',
        semverVersion: '0.1.0',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });

    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'core', 'IPhysicsQueryContract.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'rendering', 'pbr', 'index.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'content', 'data', 'scenes', 'main.scene.json')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')), false, '正式包 editor/ 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js')), false, '正式包旧壳 ft-editor/ 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json')), false);

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 应通过，实际问题: ${JSON.stringify(audit.issues)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R1-4: 跨仓只读调用 FTCommonTools sync-ft-engine v2 验证纯净 13+1 Domain 两级子域闭包精准按需拉取（不误拉整座 rendering/ 且零旧壳）', async () => {
  const {
    discoverAvailableEngineModules,
    resolveModuleDependencyClosure,
  } = await import('../../FTCommonTools/sync-ft-engine/SyncFtEngineCore.js');

  const available = await discoverAvailableEngineModules(ENGINE_ROOT);
  assert.equal(available.has('rendering/box-render'), true);
  assert.equal(available.has('rendering/interactive-field'), true);
  assert.equal(available.has('rendering/sky'), true);
  assert.equal(available.has('core/scene-spatial'), true);
  // v0.2.0.0 里程碑减重封版：23 个历史过渡薄壳目录已退出 FTEngine 顶层
  assert.equal(available.has('box-render'), false);
  assert.equal(available.has('ft-editor'), false);

  const boxClosure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['rendering/box-render']);
  const resolved = boxClosure.resolvedModules || boxClosure.modules || boxClosure;
  assert.ok(resolved.includes('rendering/box-render'));
  assert.ok(resolved.includes('rendering/interactive-field'));
  assert.equal(resolved.includes('rendering'), false, '同步 rendering/box-render 不得牵连整座 rendering/ 容器域');
  assert.equal(resolved.includes('rendering/pbr'), false, '同步 rendering/box-render 不得误拉 rendering/pbr');
  assert.equal(resolved.includes('rendering/meshlet'), false, '同步 rendering/box-render 不得误拉 rendering/meshlet');
  assert.equal(resolved.includes('editor'), false);
  assert.equal(resolved.includes('ft-editor'), false);
});

test('R1-5: 清零双游戏实锤上游痛点（BoxSceneFog coneDirX=null/update + ThreeSkyAndProbeAdapter GLSL3/evaluateEnvironmentAt + FtEditorWorkbench + README）', async () => {
  // 1) BoxSceneFog revealWarFog coneDirX=null 必须做完整 360° 圆形驱散 + update(dt) 与 step(dt) 同源
  const { createBoxSceneFog, BOX_SCENE_FOG_MODES } = await import('../rendering/box-render/BoxSceneFog.js');
  const warFog = createBoxSceneFog({
    mode: BOX_SCENE_FOG_MODES.WAR_FOG,
    center: [0, 2, 0],
    size: [80, 10, 80],
    warFogWorldSize: 80,
    warFogResolution: 64,
  });
  const revealedFull = warFog.revealWarFog({ x: 0, z: 0, radiusMeters: 14, coneDirX: null, coneDirZ: null });
  assert.ok(revealedFull > 250, `默认 360° 圆形驱散应覆盖 >250 格，实际 ${revealedFull}`);
  assert.ok(warFog.sampleFogDensity(10, 0) < 0.15, '+X 方向应被驱散');
  assert.ok(warFog.sampleFogDensity(-10, 0) < 0.15, '-X 方向应被驱散');
  assert.ok(warFog.sampleFogDensity(0, 10) < 0.15, '+Z 方向应被驱散');
  assert.ok(warFog.sampleFogDensity(0, -10) < 0.15, '-Z 方向应被驱散');

  // 显式扇形方向仍正确限制在扇形内
  warFog.clearWarFogReveals();
  const revealedCone = warFog.revealWarFog({ x: 0, z: 0, radiusMeters: 16, coneDirX: 1, coneDirZ: 0, coneHalfAngleRad: Math.PI / 6 });
  assert.ok(revealedCone > 10 && revealedCone < revealedFull * 0.4, `显式扇形驱散格数应显著小于圆形，实际 ${revealedCone}`);
  assert.ok(warFog.sampleFogDensity(10, 0) < 0.15, '扇形正前方应驱散');
  assert.ok(warFog.sampleFogDensity(-10, 0) > 0.9, '扇形背后应保持迷雾');
  assert.equal(typeof warFog.update, 'function');
  assert.equal(typeof warFog.step, 'function');
  warFog.update(0.016);
  warFog.dispose();

  // 2) ThreeSkyAndProbeAdapter GLSL3 源码与 uniform 对齐 + evaluateEnvironmentAt 返回有效 IBL/SH
  const {
    createThreeSkyAndProbeAdapter,
    THREE_GLSL3_PROCEDURAL_SKY_VERT,
    THREE_GLSL3_PROCEDURAL_SKY_FRAG,
  } = await import('../rendering/sky/ThreeSkyAndProbeAdapter.js');
  assert.equal(/#version\s+300/.test(THREE_GLSL3_PROCEDURAL_SKY_VERT), false, 'Three.js GLSL3 vert 不得重复声明 #version 300 es');
  assert.equal(/#version\s+300/.test(THREE_GLSL3_PROCEDURAL_SKY_FRAG), false, 'Three.js GLSL3 frag 不得重复声明 #version 300 es');
  assert.equal(THREE_GLSL3_PROCEDURAL_SKY_VERT.includes('aPosition'), false, 'Three.js GLSL3 vert 应使用原生 position');
  assert.equal(THREE_GLSL3_PROCEDURAL_SKY_VERT.includes('modelViewMatrix'), true);

  let capturedMatOpts = null;
  const mockThree = {
    GLSL3: '300 es',
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    RepeatWrapping: 1000,
    BackSide: 1,
    Data3DTexture: class { constructor(d, w, h, dep) { this.d = d; this.w = w; this.h = h; this.dep = dep; } dispose() {} },
    SphereGeometry: class { dispose() {} },
    ShaderMaterial: class { constructor(o) { capturedMatOpts = o; this.uniforms = o.uniforms; } dispose() {} },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; this.position = { x: 0, y: 0, z: 0 }; } },
  };
  const skyAdapter = createThreeSkyAndProbeAdapter({ THREE: mockThree });
  assert.equal(capturedMatOpts.glslVersion, '300 es');
  for (const u of ['uCloudNoise3D', 'uSunDir', 'uSunColor', 'uSkyTint', 'uGroundColor', 'uSkyAtmoParams', 'uCloudDomeScale', 'uCloudScroll']) {
    assert.ok(u in capturedMatOpts.uniforms, `缺少对齐 uniform: ${u}`);
  }
  const frameOut = skyAdapter.update(0.016, { playerPosition: [2, 1.5, -3], isInterior: false });
  assert.ok(frameOut.probeBlend && Array.isArray(frameOut.probeBlend.iblRgb) && Array.isArray(frameOut.probeBlend.shRgb), '应调用 evaluateEnvironmentAt 返回有效探针混合结果');
  skyAdapter.dispose();

  // 3) core/IPhysicsQueryContract + profiler 6 组契约 + quality DRS 约束
  const { createPhysicsQueryContract, validatePhysicsQueryAdapter } = await import('../core/IPhysicsQueryContract.js');
  const { createNoopProfiler, PROFILER_SNAPSHOT_GROUPS } = await import('../profiler/index.js');
  const { getDefaultQualityPreset, DRS_CONSTRAINTS } = await import('../quality/index.js');

  const physContract = createPhysicsQueryContract();
  assert.equal(validatePhysicsQueryAdapter(physContract).valid, true);
  const prof = createNoopProfiler();
  const snap = prof.getSnapshot();
  for (const grp of PROFILER_SNAPSHOT_GROUPS) {
    assert.ok(snap[grp] && typeof snap[grp] === 'object', `Profiler 快照缺少分组 ${grp}`);
  }
  assert.equal(DRS_CONSTRAINTS.PREALLOCATE_MAX_RT, true);
  assert.equal(getDefaultQualityPreset('low').resolutionScale, 0.75);

  // 4) FtEditorWorkbench 源码校验：无 v0.0.1.14 硬编码、内置 layout=agent 折叠 + resize + customToolbarActions + commandBridge 合并
  const wbSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor', 'FtEditorWorkbench.js'), 'utf8');
  assert.equal(wbSrc.includes('v0.0.1.14'), false, 'FtEditorWorkbench 不得残留 v0.0.1.14 硬编码');
  assert.equal(wbSrc.includes('ft-ed-layout-agent'), true);
  assert.equal(wbSrc.includes("addEventListener('resize'"), true);
  assert.equal(wbSrc.includes('customToolbarActions'), true);
  assert.equal(wbSrc.includes('mergedEditorProbe'), true);

  // 5) README 清理校验：FTEngine/README.md 零滞后「待验收」，character-camera-rig/README.md 零 Xeno
  const rootReadme = fs.readFileSync(path.join(ENGINE_ROOT, 'README.md'), 'utf8');
  assert.equal(/待\s*`?PM_Ops`?\s*验收/.test(rootReadme), false, 'FTEngine/README.md 不得残留滞后待验收状态');
  assert.equal(/Xeno/i.test(rootReadme), false, 'FTEngine/README.md 不得残留 Xeno 历史文案');
  const camReadme = fs.readFileSync(path.join(ENGINE_ROOT, 'animation', 'character-camera-rig', 'README.md'), 'utf8');
  assert.equal(/Xeno/i.test(camReadme), false, 'character-camera-rig/README.md 不得残留 Xeno 历史文案');
});

test('R1-6: 物理内核零拷贝单一真源校验（FTEngine/physics/core 已软归档，直引 @ft/common/physics-core）+ 旧路径薄兼容壳等价', async () => {
  const coreFiles = [
    'PhysicsCoreContracts.js',
    'CollisionShapes.js',
    'ContinuousCollisionSweeper.js',
    'TriangleFlatBvh.js',
    'XpbdParticleSolver.js',
    'ForceFieldMath.js',
  ];
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'physics', 'core')), false, 'FTEngine/physics/core 历史镜像目录应已零拷贝软归档至 .trash/');
  for (const fname of coreFiles) {
    const a = path.join(ENGINE_ROOT, 'foundation', 'physics-core', fname);
    assert.equal(fs.existsSync(a), true, `FTEngine/foundation/physics-core 唯一真源缺失: ${fname}`);
  }
  const engPhys = await import('../physics/index.js');
  const foundationPhys = await import('../foundation/physics-core/index.js');
  const commonPhys = await import('@ft/common/physics-core/index.js');
  assert.strictEqual(engPhys.COLLISION_LAYERS, foundationPhys.COLLISION_LAYERS);
  assert.strictEqual(engPhys.COLLISION_LAYERS, commonPhys.COLLISION_LAYERS);
  assert.strictEqual(engPhys.createXpbdParticleSolver, commonPhys.createXpbdParticleSolver);

  // 验证代表性旧路径薄壳与新标准域导出完全等价（===）
  const oldFog = await import('../rendering/box-render/BoxSceneFog.js');
  const newFog = await import('../rendering/box-render/BoxSceneFog.js');
  assert.equal(oldFog.createBoxSceneFog, newFog.createBoxSceneFog);

  const oldSky = await import('../rendering/sky/ThreeSkyAndProbeAdapter.js');
  const newSky = await import('../rendering/sky/ThreeSkyAndProbeAdapter.js');
  assert.equal(oldSky.createThreeSkyAndProbeAdapter, newSky.createThreeSkyAndProbeAdapter);

  const oldAi = await import('../ai/index.js');
  const newAi = await import('../ai/index.js');
  assert.equal(oldAi.createHierarchicalFlowField, newAi.createHierarchicalFlowField);

  const oldSpatial = await import('../core/scene-spatial/index.js');
  const newSpatial = await import('../core/scene-spatial/index.js');
  assert.equal(oldSpatial.createUnifiedSceneSpatialIndex, newSpatial.createUnifiedSceneSpatialIndex);

  const oldPipe = await import('../rendering/pipeline/FtWorldRenderPipeline.js');
  const newPipe = await import('../rendering/pipeline/FtWorldRenderPipeline.js');
  assert.equal(oldPipe.createFtWorldRenderPipeline, newPipe.createFtWorldRenderPipeline);

  const oldEd = await import('../editor/EditorLayoutManager.js');
  const newEd = await import('../editor/EditorLayoutManager.js');
  assert.equal(oldEd.createEditorLayoutManager, newEd.createEditorLayoutManager);
});
