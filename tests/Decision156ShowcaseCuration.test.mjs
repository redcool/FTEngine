// Decision156ShowcaseCuration.test.mjs — 决策 #156 全景展示台 38→15 精炼落地与根目录 .bat 8→4 收编专项单测（<=220L · 0 盘符 · 0 空 catch）。
// 覆盖：1) 5 域 × 3 = 15 旗舰（含 v1150 入域 03）+ 1 独立切片 (v1110) + 22 历史归档 = 全量 38 项无重无漏零死链；
//       2) showcase.html / showcase-curated-manifest.js 行预算、0 .innerHTML、0 Emoji、0 全桶 editor/index.js、域 05 自动折叠与加载流接入；
//       3) 根目录 .bat 严格收编为 4 个 + tools/legacy-launchers 归档 4 个 + startDarkFantasySlice.bat 补齐 /__ft_health 自愈与全量 CRLF。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { flattenShowcaseFeatures } from '../examples/showcase-catalog.js';
import {
  SHOWCASE_CURATED_DOMAINS,
  SHOWCASE_INDEPENDENT_SLICES,
  SHOWCASE_LEGACY_ARCHIVE,
  SHOWCASE_PROJECT_ENTRIES,
  SHOWCASE_CURATION_KPIS,
  resolveCuratedShowcaseModel,
  createShowcaseSvgIcon,
} from '../examples/showcase-curated-manifest.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES_DIR = path.join(ENGINE_ROOT, 'examples');
const LEGACY_BAT_DIR = path.join(ENGINE_ROOT, 'tools', 'legacy-launchers');

test('TC-D156-01: 5 大引擎域 × 3 = 15 旗舰（含 v1150 入域 03）+ 1 独立切片 (v1110) + 22 历史归档 = 全量 38/38 零失联零死链', () => {
  const catalogFeatures = flattenShowcaseFeatures();
  assert.ok(catalogFeatures.length >= 38, `showcase-catalog 应含 >=38 项，实测 ${catalogFeatures.length}`);
  assert.equal(SHOWCASE_CURATED_DOMAINS.length, 5, '精选目录必须为 5 大引擎能力域');
  for (const dom of SHOWCASE_CURATED_DOMAINS) {
    assert.equal(dom.items.length, 3, `域 ${dom.index} ${dom.name} 必须严格含 3 个旗舰台`);
  }

  const dom03 = SHOWCASE_CURATED_DOMAINS.find((d) => d.index === '03');
  assert.ok(dom03?.items.some((i) => i.id === 'async-streaming-loader'), '域 03 必须纳入 v1150 async-streaming-loader');
  assert.equal(SHOWCASE_INDEPENDENT_SLICES.length, 1);
  assert.equal(SHOWCASE_INDEPENDENT_SLICES[0].id, 'souls-dark-fantasy-slice', 'v1110 必须剥离归入 Tier 2 独立切片');
  assert.equal(SHOWCASE_LEGACY_ARCHIVE.length, catalogFeatures.length - 16, 'Tier 3 历史归档应覆盖其余全部非旗舰/非切片项');
  assert.ok(SHOWCASE_LEGACY_ARCHIVE.some((a) => a.id === 'sh16-ibl'), 'sh16-ibl 应平滑归入 Tier 3 历史归档');
  assert.ok(SHOWCASE_PROJECT_ENTRIES.length >= 2 && SHOWCASE_CURATION_KPIS.length === 4);

  const model = resolveCuratedShowcaseModel(catalogFeatures);
  assert.equal(model.flagshipCount, 15);
  assert.equal(model.slices.length, 1);
  assert.equal(model.archives.length, SHOWCASE_LEGACY_ARCHIVE.length);

  // 三层互斥且并集严格覆盖全量 38 项，同时校验每个物理 HTML 文件存在（0 死链）
  const seen = new Set();
  for (const list of [model.domains.flatMap((d) => d.features), model.slices, model.archives]) {
    for (const f of list) {
      assert.equal(seen.has(f.id), false, `重复归类 ID: ${f.id}`);
      seen.add(f.id);
      const htmlName = path.posix.basename(String(f.href || '').split(/[?#]/)[0]);
      assert.equal(fs.existsSync(path.join(EXAMPLES_DIR, htmlName)), true, `模块 ${f.id} 死链: ${f.href}`);
    }
  }
  assert.equal(seen.size, catalogFeatures.length, '15 + 1 + 22 必须 100% 精确覆盖 showcase-catalog 全量条目');
  for (const raw of catalogFeatures) {
    assert.equal(seen.has(raw.id), true, `漏归类条目: ${raw.id}`);
    assert.ok(model.featureById.has(raw.id), `深链查找表缺少 ${raw.id}`);
  }

  // 域 05 (v1100 / v1140) 必须声明 autoCollapseSidebar: true
  assert.equal(model.featureById.get('gom-data-driven-editor')?.autoCollapseSidebar, true);
  assert.equal(model.featureById.get('build-deploy-remote-debugger')?.autoCollapseSidebar, true);
  assert.equal(model.domains.some((d) => d.features.some((f) => f.id === 'souls-dark-fantasy-slice')), false, 'v1110 不得混入引擎 5 大域');
});

test('TC-D156-02: showcase.html + manifest 行预算 / 0 动态HTML拼接 / 0 Emoji / 0 盘符 / 0 全桶导入 + v1000/v1130 接入 FtLoadingFlowOverlay', () => {
  const manifestSrc = fs.readFileSync(path.join(EXAMPLES_DIR, 'showcase-curated-manifest.js'), 'utf8');
  const showcaseSrc = fs.readFileSync(path.join(EXAMPLES_DIR, 'showcase.html'), 'utf8');
  const v1000Src = fs.readFileSync(path.join(EXAMPLES_DIR, 'v1000-unified-4track-webgpu-hybrid-demo.html'), 'utf8');
  const v1130Src = fs.readFileSync(path.join(EXAMPLES_DIR, 'v1130-ft-srp-batcher-statues-demo.html'), 'utf8');

  assert.ok(manifestSrc.split(/\r?\n/).length <= 200, 'showcase-curated-manifest.js 不得超过 200L');
  assert.ok(showcaseSrc.split(/\r?\n/).length <= 360, 'showcase.html 不得超过 360L');
  assert.ok(v1130Src.split(/\r?\n/).length <= 420, 'v1130 不得超过 420L');

  const badHtmlProp = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

  for (const [label, src, checkEmoji] of [
    ['showcase-curated-manifest.js', manifestSrc, true],
    ['showcase.html', showcaseSrc, true],
    ['Decision156ShowcaseCuration.test.mjs', fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'), false],
  ]) {
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(badHtmlProp.test(noComments), false, `${label} 严禁动态 innerHTML`);
    assert.equal(emptyCatch.test(src), false, `${label} 严禁空 catch`);
    assert.equal(driveRe.test(src), false, `${label} 严禁硬编码盘符`);
    if (checkEmoji) assert.equal(emojiRe.test(noComments), false, `${label} 严禁 Emoji 结构图标`);
  }

  assert.equal(/\.\.\/editor\/index\.js/.test(showcaseSrc), false, 'showcase.html 严禁全桶导入 editor/index.js');
  assert.ok(showcaseSrc.includes('../editor/ui-core/FtUiTokens.js'), 'showcase.html 应单文件直引 FtUiTokens.js');
  assert.ok(showcaseSrc.includes('./showcase-curated-manifest.js'), 'showcase.html 应消费 showcase-curated-manifest.js');
  assert.ok(showcaseSrc.includes('autoCollapseSidebar') && showcaseSrc.includes('openArchiveModal'), 'showcase.html 须具备自动折叠侧栏与历史归档抽屉');

  // SVG 图标工厂无头安全验证
  const fakeDoc = {
    createElementNS: (_ns, tag) => ({
      tag, attrs: {}, children: [], style: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
    }),
  };
  const svg = createShowcaseSvgIcon('layers', fakeDoc, 14, '#5A8FA3');
  assert.equal(svg.tag, 'svg');
  assert.equal(svg.children.length, 3);

  // v1000 & v1130 轻接 FtLoadingFlowOverlay
  for (const [name, src] of [['v1000', v1000Src], ['v1130', v1130Src]]) {
    assert.ok(src.includes('createFtLoadingFlowOverlay') && src.includes('createFtLoadingFlowChannel'), `${name} 必须接入 FtLoadingFlowOverlay + Channel`);
    assert.ok(src.includes('loadingChannel.complete('), `${name} 须在首帧就绪后收尾 loadingChannel.complete`);
  }
});

test('TC-D156-03: 根目录 .bat 严守 8→4 洁净收编 + tools/legacy-launchers 保留 4 旧脚本 + startDarkFantasySlice.bat 补齐 /__ft_health 自愈与 CRLF', () => {
  const rootBats = fs.readdirSync(ENGINE_ROOT).filter((f) => f.toLowerCase().endsWith('.bat')).sort();
  const expectedRoot = [
    'startDarkFantasySlice.bat',
    '启动_FTEngine全景展示台.bat',
    '启动_FTEngine全景展示台_解除60FPS锁.bat',
    '运行_全部单元测试_NodeTest.bat',
  ].sort();
  assert.deepEqual(rootBats, expectedRoot, `根目录 .bat 必须严格收编为 4 个，实际: ${rootBats.join(', ')}`);

  assert.equal(fs.existsSync(LEGACY_BAT_DIR), true, '缺少 tools/legacy-launchers/ 归档目录');
  const legacyBats = fs.readdirSync(LEGACY_BAT_DIR).filter((f) => f.toLowerCase().endsWith('.bat')).sort();
  const expectedLegacy = [
    '启动_演示大厅_DemoHub.bat',
    '打开_FTEditor编辑器与剧情Demo.bat',
    '打开_大世界架构PhaseA到D.bat',
    '打开_魂系相机与角色Demo.bat',
  ].sort();
  assert.deepEqual(legacyBats, expectedLegacy, `tools/legacy-launchers 须完整归档 4 个旧脚本，实际: ${legacyBats.join(', ')}`);

  const sliceRaw = fs.readFileSync(path.join(ENGINE_ROOT, 'startDarkFantasySlice.bat'), 'utf8');
  assert.ok(sliceRaw.includes('/__ft_health') && sliceRaw.includes('dynamicCommonMount') && sliceRaw.includes('devServerMtimeMs'), 'startDarkFantasySlice.bat 必须补齐 /__ft_health 自愈逻辑');
  assert.equal(/(?<!\r)\n/.test(sliceRaw), false, 'startDarkFantasySlice.bat 必须严格 CRLF');
  assert.equal(/[A-Za-z]:\\/.test(sliceRaw), false, 'startDarkFantasySlice.bat 严禁盘符');

  for (const name of legacyBats) {
    const raw = fs.readFileSync(path.join(LEGACY_BAT_DIR, name), 'utf8');
    assert.equal(/(?<!\r)\n/.test(raw), false, `legacy ${name} 必须严格 CRLF`);
    assert.ok(raw.includes('cd /d "%~dp0..\\.."'), `legacy ${name} 必须更新相对路径为 cd /d "%~dp0..\\.." 以支持独立双击`);
  }
});
