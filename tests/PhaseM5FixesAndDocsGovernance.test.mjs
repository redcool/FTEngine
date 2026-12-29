// PhaseM5FixesAndDocsGovernance.test.mjs — 决策 #73 Wave 1（FTEngine v0.5.4.0）专项回归单测：
//   M5-P0: FtPbrMaterialAdapter.js:172 复合缓存键保留 prevCacheKey + ftatLayout + blendSlotBudget + precision + socketKind，同场景混挂 8 槽/4 槽/71 骨机甲/v2 零撞车
//   M5-P1: FtStatisticsOverlay.js:312 优先读取 ThreePostProcessComposer 真实 sceneDrawCalls/sceneTriangles，根治后效 Blit 误报 1 DC
//   M5-P2A: mountFtDevToolsDefault.js 抽屉展开立即刷新 pbrStatusEl 与实时诊断模式，不显示过时缓存
//   M5-P2B: createCharacterAnimationSystem().updateAll(dt) 零 GC 批量驱动全部已注册启用组件
//   M5-DOCS: 21 份已实现文档随码归仓 FTEngine/docs/<domain>/、0 断链、0 盘符、v0.5.4.0 对齐与 R8 零空 catch

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FLOATS_PER_BONE,
  createBoneTextureAtlas,
  writeColumnMajorMatrixToAtlas,
} from '@ft/common/anim-texture/index.js';
import { upgradeMaterialToFtPbr, convertSceneToFtPbr } from '../rendering/pbr/index.js';
import { createFtStatisticsOverlay } from '../profiler/index.js';
import { mountFtDevToolsDefault } from '../editor/index.js';
import {
  CharacterAnimationComponent,
  createCharacterAnimationSystem,
} from '../animation/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMockVatMaterial({ name, prevKey, ftatLayout, blendSlotBudget, ftPrecision, ftSocketKind, side = 0, onHook }) {
  const mat = {
    name,
    type: 'MeshStandardMaterial',
    isMaterial: true,
    side,
    depthWrite: true,
    vertexColors: false,
    transparent: false,
    userData: {
      ftAnimTexture: true,
      ftatLayout,
      blendSlotBudget,
      ftPrecision,
      ftSocketKind,
    },
    customProgramCacheKey: () => prevKey,
    onBeforeCompile: (shader) => {
      if (onHook) onHook(shader);
      shader.vertexShader = `${shader.vertexShader}\n// upstream_${prevKey}`;
    },
    clone() {
      return makeMockVatMaterial({ name, prevKey, ftatLayout, blendSlotBudget, ftPrecision, ftSocketKind, side, onHook });
    },
    dispose() { this._disposed = true; },
  };
  return mat;
}

test('M5-P0: FtPbrMaterialAdapter 复合缓存键保留 prevCacheKey + ftatLayout/blendSlotBudget/precision/socketKind 彻底杜绝 8槽/4槽/71骨/v2 撞车', () => {
  const hooksCalled = [];
  const hero8SlotV1 = makeMockVatMaterial({
    name: 'Hero8Slot', prevKey: 'ft_multi_clip_8_color', ftatLayout: 'v1', blendSlotBudget: 8, ftPrecision: 'f16', ftSocketKind: 'weapon_hand',
    onHook: () => hooksCalled.push('hero8'),
  });
  const villager4SlotV1 = makeMockVatMaterial({
    name: 'Villager4Slot', prevKey: 'ft_bone_anim_tex_color_flash', ftatLayout: 'v1', blendSlotBudget: 4, ftPrecision: 'f16', ftSocketKind: 'none',
    onHook: () => hooksCalled.push('villager4'),
  });
  const mech71Float32 = makeMockVatMaterial({
    name: 'Mech71', prevKey: 'ft_bone_anim_tex_color_flash', ftatLayout: 'v1', blendSlotBudget: 4, ftPrecision: 'f32', ftSocketKind: 'shoulder_cannon',
    onHook: () => hooksCalled.push('mech71'),
  });
  const hero8SlotV2 = makeMockVatMaterial({
    name: 'Hero8SlotV2', prevKey: 'ft_multi_clip_8_color', ftatLayout: 'v2', blendSlotBudget: 8, ftPrecision: 'f16', ftSocketKind: 'weapon_hand',
    onHook: () => hooksCalled.push('hero8_v2'),
  });

  const scene = {
    children: [
      { isMesh: true, name: 'Hero', material: hero8SlotV1, children: [] },
      { isMesh: true, name: 'Villager', material: villager4SlotV1, children: [] },
      { isMesh: true, name: 'Mech', material: mech71Float32, children: [] },
      { isMesh: true, name: 'HeroV2', material: hero8SlotV2, children: [] },
    ],
  };

  const report = convertSceneToFtPbr(scene, { rainWetness: 0.3 });
  assert.equal(report.convertedCount, 4);

  const keys = scene.children.map((m) => m.material.customProgramCacheKey());
  const uniqueKeys = new Set(keys);
  assert.equal(uniqueKeys.size, 4, `4 种不同 VAT 组合的缓存键必须严格互不冲突，实得: ${JSON.stringify(keys)}`);

  assert.ok(keys[0].includes('ft_multi_clip_8_color') && keys[0].includes('lay_v1') && keys[0].includes('b8') && keys[0].includes('p_f16') && keys[0].includes('sk_weapon_hand'));
  assert.ok(keys[1].includes('ft_bone_anim_tex_color_flash') && keys[1].includes('b4'));
  assert.ok(keys[2].includes('p_f32') && keys[2].includes('sk_shoulder_cannon'));
  assert.ok(keys[3].includes('lay_v2') && keys[3].includes('b8'));

  // 确认每个材质编译时上游 VAT 钩子 + FT_PBR 注入均无损执行
  for (const child of scene.children) {
    const fakeShader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <normal_fragment_begin>\n#include <roughnessmap_fragment>\n#include <dithering_fragment>',
    };
    child.material.onBeforeCompile(fakeShader);
    assert.ok(fakeShader.vertexShader.includes('vFtWorldNormal'));
    assert.ok(fakeShader.fragmentShader.includes('uFtRainWetness'));
  }
  assert.deepEqual(hooksCalled, ['hero8', 'villager4', 'mech71', 'hero8_v2']);

  // 显式透传 options 也能覆写复合键维度
  const explicitRec = upgradeMaterialToFtPbr(
    makeMockVatMaterial({ name: 'Custom', prevKey: 'custom_vat', ftatLayout: 'v1', blendSlotBudget: 4, ftPrecision: 'f16', ftSocketKind: 'none' }),
    { ftatLayout: 'v2', blendSlotBudget: 10, animPrecision: 'f32', socketKind: 'dual_cannon' },
  );
  const kExp = explicitRec.material.customProgramCacheKey();
  assert.ok(kExp.includes('custom_vat') && kExp.includes('lay_v2') && kExp.includes('b10') && kExp.includes('p_f32') && kExp.includes('sk_dual_cannon'));
  report.dispose();
});

test('M5-P1: FtStatisticsOverlay 优先采纳 ThreePostProcessComposer 真实 sceneDrawCalls/sceneTriangles，彻底根治后效 Blit 误报 1 DC', () => {
  const overlay = createFtStatisticsOverlay({ initialStatView: 'rhi' });
  const mockRendererAfterBlit = {
    info: { render: { calls: 1, triangles: 2 }, memory: { geometries: 12, textures: 7 } },
    domElement: { clientWidth: 1280, clientHeight: 800 },
  };
  const mockPostComposer = {
    getDiagnostics: () => ({
      lastRender: { sceneDrawCalls: 47, sceneTriangles: 68420, totalDrawCalls: 53 },
    }),
  };

  overlay.bindRenderer(mockRendererAfterBlit, null, { postProcessComposer: mockPostComposer });
  const snapWithPost = overlay.sampleAndUpdate(16.6);
  assert.equal(snapWithPost.drawCalls, 47, '开启后处理时必须上报真实 sceneDrawCalls=47，严禁误报 Blit 的 1 DC');
  assert.equal(snapWithPost.gpu.batches, 47);
  assert.equal(snapWithPost.triangles, 68420);

  // 无后效合成器时优雅回落 renderer.info.render
  const mockDirectRenderer = {
    info: { render: { calls: 19, triangles: 12300 }, memory: { geometries: 8, textures: 4 } },
    domElement: { clientWidth: 1280, clientHeight: 800 },
  };
  overlay.bindRenderer(mockDirectRenderer, null, {});
  const snapDirect = overlay.sampleAndUpdate(16.6);
  assert.equal(snapDirect.drawCalls, 19);
  assert.equal(snapDirect.triangles, 12300);
  overlay.dispose();
});

test('M5-P2A: mountFtDevToolsDefault 展开抽屉时立即刷新 pbrStatusEl，避免显示过时缓存', () => {
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), style: {}, children: [], listeners: {}, textContent: '', value: '',
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
      setAttribute() {},
      addEventListener(e, fn) { (this.listeners[e] ||= []).push(fn); },
      removeEventListener() {},
    };
    return el;
  };
  const body = makeEl('body');
  const docObj = { body, createElement: makeEl };
  const winObj = { addEventListener() {}, removeEventListener() {} };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = docObj;
  globalThis.window = winObj;
  try {
    let dynamicConverted = 3;
    let dynamicSlots = 5;
    let dynamicMode = 'ft_pbr';
    const fakePbr = {
      get convertedCount() { return dynamicConverted; },
      get maxTextureSlotsUsed() { return dynamicSlots; },
      get diagnosticMode() { return dynamicMode; },
      setGlobalParams() {},
    };

    const dev = mountFtDevToolsDefault({
      isDev: true,
      container: body,
      documentObj: docObj,
      windowObj: winObj,
      pbrAdapter: fakePbr,
      initialDrawerOpen: false,
    });

    // 抽屉关闭期间外部升级了新场景材质并切换了诊断态
    dynamicConverted = 18;
    dynamicSlots = 11;
    dynamicMode = 'standard';

    // 展开抽屉必须立即刷新 pbrStatusEl 显示最新 18 mats / 11/16 slots / STANDARD
    dev.setDrawerOpen(true);
    const allTexts = [];
    const walk = (n) => { if (n.textContent) allTexts.push(n.textContent); for (const c of (n.children || [])) walk(c); };
    walk(body);
    assert.ok(
      allTexts.some((t) => t.includes('STANDARD(18 mats · 11/16 slots)')),
      `抽屉展开必须即时刷新最新 FT_PBR 状态，实际文本样本: ${JSON.stringify(allTexts.filter((t) => t.includes('slots')))}`,
    );
    dev.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('M5-P2B: createCharacterAnimationSystem().updateAll(dt) 零 GC 批量驱动所有已注册启用组件', () => {
  const floatData = new Float32Array(2 * 6 * FLOATS_PER_BONE);
  for (let f = 0; f < 6; f += 1) {
    for (let b = 0; b < 2; b += 1) {
      writeColumnMajorMatrixToAtlas(floatData, 2, f, b, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, f * 0.2, 0, 0, 1]);
    }
  }
  const atlas = createBoneTextureAtlas({
    boneCount: 2, totalFrames: 6, sampleFrameRate: 30, precision: 'float32',
    boneNames: ['Root', 'Tip'],
    clips: [{ name: 'Idle', startFrame: 0, endFrame: 5, durationSeconds: 0.2, sampleFrameRate: 30, isLooping: true }],
    floatData,
  });

  const sys = createCharacterAnimationSystem();
  const c1 = new CharacterAnimationComponent({ rigId: 'r1', atlas, instanceCount: 14 });
  const c2 = new CharacterAnimationComponent({ rigId: 'r2', atlas, instanceCount: 1 });
  const cDisabled = new CharacterAnimationComponent({ rigId: 'r3', atlas, enabled: false, instanceCount: 3 });
  sys.register(c1);
  sys.register(c2);
  sys.register(cDisabled);

  const firstRef = sys.updateAll(1 / 60);
  assert.equal(firstRef.updatedCount, 2);
  assert.equal(firstRef.totalInstances, 15);
  assert.ok(c1.playbackState.currentPlayTimeSeconds > 0);
  assert.equal(cDisabled.playbackState.currentPlayTimeSeconds, 0, 'disabled 组件不应被 updateAll 推进');

  for (let i = 0; i < 1000; i += 1) {
    const ref = sys.updateAll(1 / 60);
    assert.strictEqual(ref, firstRef, 'updateAll 必须复用预分配汇总对象实现零 GC');
  }
  sys.dispose();
});

test('M5-DOCS: 21 份已实现文档随码归仓 FTEngine/docs/ + 0 断链 + v0.5.4.0 对齐 + <=450L & 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:5\.[4-9]|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/.test(pkg.version), `pkg.version 应 >= 0.5.4.0，实得 ${pkg.version}`);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const docsRoot = path.join(ENGINE_ROOT, 'docs');
  assert.equal(fs.existsSync(path.join(docsRoot, 'README.md')), true);

  const expectedDocs21 = [
    'architecture/FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md',
    'architecture/FTEngine整体架构设计与Domain大重构总纲.md',
    'architecture/纯核心单元与流程调度器KISS编码规范.md',
    'core/大世界场景管理与渲染寻路架构总纲.md',
    'rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md',
    'rendering/FTGraphics跨WebGL2与WebGPU统一图形抽象层设计案.md',
    'rendering/FTGraphics与WorkerJobs五行业务直连手册.md',
    'rendering/FT废土引擎渲染路线与地形水体交互雾技术设计案.md',
    'rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md',
    'rendering/大世界渲染增强PhaseG_天空云与双算法BoxFog及IBL_SH探针技术设计案.md',
    'rendering/水体植被短毛Box家族与后效反射增强设计案.md',
    'physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md',
    'animation/魂系第三人称摄影机与角色控制器技术设计案.md',
    'ai/AI调试区域Gizmos与零GC快照契约设计案.md',
    'world/Camera子域与SoulsCameraRig收敛设计案.md',
    'world/魂系第三人称摄影机细节需求与分阶段演进设计案.md',
    'world/FT通用Prefab预制体构件规范.md',
    'world/FTStoryRuntime与FTEditor_Story标签页技术设计案.md',
    'ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md',
    'editor/FTEditor_Phase1技术设计案.md',
    'editor/FTEditor产品级全功能架构规划方案.md',
  ];
  for (const rel of expectedDocs21) {
    assert.equal(fs.existsSync(path.join(docsRoot, rel)), true, `FTEngine/docs 缺少归仓文档: ${rel}`);
  }

  // 校验 FTEngine/docs/README.md 内部相对链接全部 0 断链
  const docsReadme = fs.readFileSync(path.join(docsRoot, 'README.md'), 'utf8');
  const linkRe = /\]\(\.\/([^)]+\.md)\)/g;
  let m;
  let linkCount = 0;
  while ((m = linkRe.exec(docsReadme)) !== null) {
    linkCount += 1;
    assert.equal(fs.existsSync(path.join(docsRoot, m[1])), true, `docs/README.md 断链: ./${m[1]}`);
  }
  assert.ok(linkCount >= 21, `docs/README.md 必须完整索引 >= 21 份已归仓文档，实得 ${linkCount}`);

  // 校验 4 份模块 README 不再指向旧 EngineDev/ 断链
  for (const rel of [
    'animation/character-controller/README.md',
    'rendering/meshlet/README.md',
    'world/camera/README.md',
    'world/prefab-assembly/README.md',
  ]) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(txt.includes('EngineDev/'), false, `${rel} 不应再残留旧 EngineDev/ 断链`);
  }

  // 校验本次修改的 4 份运行期源码全部 <=450L 且 0 空 catch
  for (const rel of [
    'rendering/pbr/FtPbrMaterialAdapter.js',
    'profiler/FtStatisticsOverlay.js',
    'editor/mountFtDevToolsDefault.js',
    'animation/CharacterAnimationComponent.js',
  ]) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= 450, `${rel} 行数 ${lc} 超出 450L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
  }
});
