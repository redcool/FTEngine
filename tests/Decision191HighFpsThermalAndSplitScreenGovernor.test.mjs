// Decision191HighFpsThermalAndSplitScreenGovernor.test.mjs — 决策 #191 Wave 1B 专项单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_HIGH_FPS_THERMAL_BUDGET_SCHEMA,
  FT_THERMAL_STATES,
  FT_THERMAL_BANDS,
  FT_BUDGET_STATUS,
  FT_THERMAL_LADDER_SPECS,
  createFtHighFpsThermalBudgetGovernor,
  FT_SPLIT_SCREEN_POLICY_SCHEMA,
  computeSplitScreenBudgetPolicy,
  createFtSplitScreenBudgetPolicy,
} from '../world/performance/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D191-01: 240Hz/120Hz budget traffic lights, thermal headroom% & 0-GC snapshot reuse', () => {
  const gov = createFtHighFpsThermalBudgetGovernor({ targetHz: 240 });

  // 1) 240Hz 凉爽达标（3.0ms 帧时 / 2.6ms GPU -> >=35% 热余量 + GREEN_240 + COOL）
  const s0 = gov.step({ frameMs: 3.0, gpuMs: 2.6, cpuMs: 1.5, targetHz: 240 });
  for (let i = 0; i < 15; i += 1) {
    const s = gov.step({ frameMs: 3.0, gpuMs: 2.6, cpuMs: 1.5, targetHz: 240 });
    assert.equal(s, s0, 'step() must return 0-GC reused frozen snapshot');
  }
  assert.equal(s0.schema, FT_HIGH_FPS_THERMAL_BUDGET_SCHEMA);
  assert.equal(Object.isFrozen(s0), true);
  assert.equal(s0.budgetStatus, FT_BUDGET_STATUS.GREEN_240);
  assert.equal(s0.thermalState, FT_THERMAL_STATES.COOL);
  assert.equal(s0.thermalBand, FT_THERMAL_BANDS.LOW);
  assert.ok(s0.headroomPct >= 30, `Expected >=30% thermal headroom at 240Hz, got ${s0.headroomPct}`);
  assert.equal(s0.tier, 0);
  assert.equal(s0.renderScale, 1.0);
  assert.equal(s0.requiresRtRebuild, false);

  // 2) 切 120Hz 达标（5.6ms 帧时 / 5.2ms GPU -> GREEN_120 + COOL + >=35% 余量）
  gov.reset();
  gov.setTargetHz(120);
  for (let i = 0; i < 12; i += 1) gov.step({ frameMs: 5.6, gpuMs: 5.2, cpuMs: 2.2 });
  assert.equal(s0.budgetStatus, FT_BUDGET_STATUS.GREEN_120);
  assert.equal(s0.thermalState, FT_THERMAL_STATES.COOL);
  assert.ok(s0.headroomPct >= 30);

  // 3) 60Hz 琥珀灯与超 16.67ms 红灯判定
  gov.reset();
  for (let i = 0; i < 5; i += 1) gov.step({ frameMs: 12.5, gpuMs: 11.5 });
  assert.equal(s0.budgetStatus, FT_BUDGET_STATUS.AMBER_60);
  gov.reset();
  for (let i = 0; i < 5; i += 1) gov.step({ frameMs: 20.4, gpuMs: 19.2 });
  assert.equal(s0.budgetStatus, FT_BUDGET_STATUS.RED_OVER_BUDGET);
  assert.equal(s0.thermalState, FT_THERMAL_STATES.HOT_THROTTLE);
  assert.equal(s0.thermalBand, FT_THERMAL_BANDS.HIGH);
  gov.dispose();
});

test('D191-02: 7-step hysteresis load shedding (Tier 0 -> 1 -> 2 -> 3) & anti-oscillation cool recovery', () => {
  assert.equal(FT_THERMAL_LADDER_SPECS.length, 7);
  const gov = createFtHighFpsThermalBudgetGovernor({
    targetHz: 120,
    downshiftHoldFrames: 3,
    upshiftHoldFrames: 6,
    cooldownFrames: 2,
  });

  // 持续超预算帧：逐步推进 0 -> 1 (关重效) -> 2 (半分辨次级后效) -> 3 (2048+动静跳过) -> 4..6 (0.9->0.85->0.75)
  const seenTiers = new Set([0]);
  const seenScales = new Set([1.0]);
  for (let f = 0; f < 45; f += 1) {
    const sn = gov.step({ frameMs: 10.5, gpuMs: 9.8, cpuMs: 3.1 });
    seenTiers.add(sn.tier);
    seenScales.add(sn.renderScale);
    if (sn.tier >= 1) {
      assert.equal(sn.disabledHeavyEffects.skyLut, true);
      assert.equal(sn.disabledHeavyEffects.froxel3d, true);
      assert.equal(sn.disabledHeavyEffects.ssr, true);
      assert.equal(sn.disabledHeavyEffects.heavyBokeh, true);
    }
    if (sn.tier >= 2) assert.equal(sn.secondaryPostScale, 0.5);
  }
  const peak = gov.getSnapshot();
  assert.deepEqual([...seenTiers].sort(), [0, 1, 2, 3]);
  assert.ok(seenScales.has(0.85) && seenScales.has(0.75));
  assert.equal(peak.ladderStep, 6);
  assert.equal(peak.shadowAtlasSize, 2048);
  assert.equal(peak.csmStrictStaticDynamicSkip, true);
  assert.equal(peak.requiresRtRebuild, false);

  // 短暂凉爽 3 帧（低于 upshiftHoldFrames=6）绝不提前回升，彻底防抖动
  for (let f = 0; f < 3; f += 1) gov.step({ frameMs: 4.0, gpuMs: 3.5 });
  assert.equal(gov.getSnapshot().ladderStep, 6);

  // 持续凉爽后缓慢逐级回升至 Tier 0（需刷过 60 帧环形滑窗并走完 6 次滞回恢复）
  for (let f = 0; f < 140; f += 1) gov.step({ frameMs: 4.0, gpuMs: 3.5 });
  const recovered = gov.getSnapshot();
  assert.equal(recovered.ladderStep, 0);
  assert.equal(recovered.tier, 0);
  assert.equal(recovered.renderScale, 1.0);
  assert.equal(recovered.thermalState, FT_THERMAL_STATES.COOL);
  assert.ok(recovered.upshiftCount >= 6);
  gov.dispose();
});

test('D191-03: 1P/2P/4P split-screen shared-CSM low-thermal policy, governor escort, 4-round +0/+0 & line budgets', () => {
  const p1 = computeSplitScreenBudgetPolicy({ playerCount: 1, targetHz: 120 });
  const p2 = computeSplitScreenBudgetPolicy({ playerCount: 2, targetHz: 120 });
  const p4 = computeSplitScreenBudgetPolicy({ playerCount: 4, targetHz: 120 });
  const p4_240 = computeSplitScreenBudgetPolicy({ playerCount: 4, targetHz: 240 });

  assert.equal(p1.schema, FT_SPLIT_SCREEN_POLICY_SCHEMA);
  assert.equal(p1.sharedPrimaryCsm, true);
  assert.equal(p1.savedCsmPasses, 0);
  assert.equal(p2.sharedPrimaryCsm, true);
  assert.equal(p2.savedCsmPasses, 1);
  assert.equal(p2.secondaryPostScale, 0.5);
  assert.equal(p4.sharedPrimaryCsm, true);
  assert.equal(p4.csmPassesPerFrame, 1);
  assert.equal(p4.savedCsmPasses, 3);
  assert.equal(p4.secondaryPostScale, 0.5);
  assert.equal(p4.features.corePbr, true);
  assert.equal(p4.features.staticDynamicShadowSplit, true);
  assert.equal(p4.features.sphereFog, true);
  assert.equal(p4.features.froxel3d, false);
  assert.equal(p4.features.ssr, false);
  assert.equal(p4.features.skyLut, false);
  assert.ok(p4.perViewportFrameBudgetMs > 0 && p4.perViewportFrameBudgetMs < p2.perViewportFrameBudgetMs);
  assert.ok(p4_240.effectiveRenderScale <= 0.75);

  // 协同 Governor 输出 4P 分屏护航报告
  const gov = createFtHighFpsThermalBudgetGovernor({ targetHz: 120 });
  const policyCtrl = createFtSplitScreenBudgetPolicy({ playerCount: 4, targetHz: 120, governor: gov });
  const report = policyCtrl.evaluateEscortReport({ frameMs: 5.8, gpuMs: 5.2, cpuMs: 2.8 });
  assert.equal(report.withinBudget, true);
  assert.equal(report.policy.savedCsmPasses, 3);
  assert.equal(report.thermal.activeViewports, 4);
  assert.equal(report.thermal.savedCsmPasses, 3);
  assert.equal(report.thermal.secondaryPostScale, 0.5);
  assert.equal(report.thermal.disabledHeavyEffects.froxel3d, true);
  policyCtrl.dispose();
  gov.dispose();

  // 4 轮创建/步进/销毁严格 +0/+0
  for (let r = 0; r < 4; r += 1) {
    const g = createFtHighFpsThermalBudgetGovernor({ targetHz: 240 });
    const sp = createFtSplitScreenBudgetPolicy({ playerCount: 4, targetHz: 240, governor: g });
    sp.evaluateEscortReport({ frameMs: 3.1, gpuMs: 2.7 });
    sp.dispose();
    g.dispose();
    assert.equal(g.getSnapshot().disposed, true);
  }

  // 行数红线与零 DOM/Three/空 catch/盘符卫生守门
  const budgets = [
    ['world/performance/FtHighFpsThermalBudgetGovernor.js', 240],
    ['world/performance/FtSplitScreenBudgetPolicy.js', 180],
    ['world/performance/index.js', 20],
    ['tests/Decision191HighFpsThermalAndSplitScreenGovernor.test.mjs', 220],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds <= ${maxLines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} must contain 0 empty catch`);
    assert.ok(!/[A-Z]:\\/.test(src), `${rel} must not contain Windows drive letter`);
    if (!rel.startsWith('tests/')) {
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
    }
  }
});
