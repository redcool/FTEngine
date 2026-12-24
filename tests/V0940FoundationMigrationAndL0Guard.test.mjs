import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FOUNDATION_MODULES } from '../foundation/index.js';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');
const FOUNDATION_ROOT = path.join(ENGINE_ROOT, 'foundation');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

const FORBIDDEN_UPPER_DIRS = new Set([
  'core', 'profiler', 'quality', 'rendering', 'physics', 'physics-gpu',
  'animation', 'ai', 'world', 'audio', 'network', 'input', 'ui', 'editor', 'Plugins',
]);

test('TC-V094-01: 全部 16 个 L0 运行时基础模块已归位 FTEngine/foundation/* 且入口完整', () => {
  assert.equal(FOUNDATION_MODULES.length, 16);
  for (const mod of FOUNDATION_MODULES) {
    const entry = path.join(FOUNDATION_ROOT, mod, 'index.js');
    assert.equal(fs.existsSync(entry), true, `缺少 L0 基础模块入口: foundation/${mod}/index.js`);
  }
});

test('TC-V094-02: L0 foundation/* 严守零逆向依赖 L1~L4/Plugins、零静态 three 导入红线', () => {
  const violations = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'tests' || ent.name === 'test' || ent.name === 'baker-rs') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && /\.(?:js|mjs)$/.test(ent.name) && !/\.test\.(?:js|mjs)$/.test(ent.name)) {
        const src = fs.readFileSync(full, 'utf8');
        const rel = path.relative(ENGINE_ROOT, full).replace(/\\/g, '/');
        if (/from\s+['"]three['"]/.test(src)) {
          violations.push(`[STATIC_THREE_IN_L0] ${rel}`);
        }
        const re = /(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
        let m;
        while ((m = re.exec(src)) !== null) {
          const targetRel = path.relative(ENGINE_ROOT, path.resolve(path.dirname(full), m[1])).replace(/\\/g, '/');
          const topSeg = targetRel.split('/')[0];
          if (FORBIDDEN_UPPER_DIRS.has(topSeg)) {
            violations.push(`[L0_UPWARD_IMPORT] ${rel} -> ${targetRel}`);
          }
        }
      }
    }
  }
  walk(FOUNDATION_ROOT);
  assert.deepEqual(violations, [], `L0 隔离红线违规:\n${violations.join('\n')}`);
});

test('TC-V094-03: 全部 16 个模块 @ft/common/<mod> 与 FTEngine/foundation/<mod> 严格单例等价(===)，且 FTCommonTools 仅存薄转发壳', async () => {
  for (const mod of FOUNDATION_MODULES) {
    const fMod = await import(`../foundation/${mod}/index.js`);
    const cMod = await import(`@ft/common/${mod}/index.js`);
    assert.strictEqual(fMod, cMod, `模块 ${mod} 必须为同一 ESM 实例 (===)`);

    // 验证 FTCommonTools/<mod>/ 下全部 .js/.mjs 均为 <=5 行薄兼容转发壳（0 重复业务代码）
    const shimDir = path.join(COMMON_ROOT, mod);
    assert.equal(fs.existsSync(shimDir), true, `缺少兼容目录 FTCommonTools/${mod}`);
    for (const ent of fs.readdirSync(shimDir, { withFileTypes: true })) {
      if (ent.isFile() && /\.(?:js|mjs)$/.test(ent.name)) {
        const lines = fs.readFileSync(path.join(shimDir, ent.name), 'utf8').trim().split(/\r?\n/);
        assert.ok(lines.length <= 5 && lines[0].includes('Compat forwarding shim'), `FTCommonTools/${mod}/${ent.name} 应为薄转发壳，实测 ${lines.length} 行`);
      }
    }
  }
});
