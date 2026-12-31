// Decision177TimelineSequencerEngine.test.mjs — 决策 #177 Wave 1B 多轨过场与技能编排引擎专项单测（<= 240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SEQUENCER_SCHEMA_VERSION,
  FT_SEQUENCER_SNAPSHOT_SCHEMA,
  FT_SEQUENCER_TRACK_TYPES,
  FT_SEQUENCER_INTERPOLATIONS,
  FT_SEQUENCER_PLAY_STATES,
  validateFtSequenceAsset,
  createFtSequenceAsset,
  serializeFtSequenceAsset,
  deserializeFtSequenceAsset,
  evaluateCatmullRomScalar,
  evaluateHermiteScalar,
  evaluateKeyframeTrackAtTime,
  createFtSequencerPlayer,
} from '../world/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function buildFullFiveTrackSequence() {
  return createFtSequenceAsset({
    id: 'boss_intro_and_ultimate',
    name: 'Boss 出场与技能演出',
    durationSec: 6.0,
    frameRate: 60,
    loop: false,
    tracks: [
      {
        id: 'trk_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: '主导演机位',
        clips: [
          {
            id: 'shot_wide', startSec: 0.0, endSec: 3.0, blendInSec: 0, blendOutSec: 0.4,
            payload: {
              cameraId: 'cam_wide',
              keyframes: [
                { timeSec: 0.0, position: [0, 3, 12], target: [0, 1.5, 0], fov: 60, interpolation: 'catmull_rom' },
                { timeSec: 1.5, position: [4, 2.5, 8], target: [0, 1.6, 0], fov: 50, interpolation: 'catmull_rom' },
                { timeSec: 3.0, position: [2, 2.0, 5], target: [0, 1.7, 0], fov: 42, interpolation: 'catmull_rom' },
              ],
            },
          },
          {
            id: 'shot_closeup', startSec: 2.6, endSec: 6.0, blendInSec: 0.4, blendOutSec: 0,
            payload: { cameraId: 'cam_closeup', position: [0.5, 1.9, 2.4], target: [0, 1.7, 0], fov: 35, rollRad: 0.05 },
          },
        ],
      },
      {
        id: 'trk_anim', type: FT_SEQUENCER_TRACK_TYPES.ANIMATION, name: '主角动作', targetId: 'hero',
        clips: [
          { id: 'anim_charge', startSec: 0.0, endSec: 3.2, blendInSec: 0.2, blendOutSec: 0.4, payload: { clipName: 'SkillCharge', timeScale: 1.0, weight: 1.0 } },
          { id: 'anim_slash', startSec: 2.8, endSec: 6.0, blendInSec: 0.4, blendOutSec: 0.2, payload: { clipName: 'UltimateSlash', timeScale: 1.2, weight: 1.0 } },
        ],
      },
      {
        id: 'trk_audio', type: FT_SEQUENCER_TRACK_TYPES.AUDIO, name: 'BGM 与音效',
        clips: [
          {
            id: 'aud_bgm', startSec: 0.0, endSec: 6.0, blendInSec: 0.5, blendOutSec: 0.5,
            payload: {
              cueId: 'bgm_boss_intro', bus: 'music', volume: 0.9,
              envelope: [{ timeSec: 0, value: 0.5 }, { timeSec: 3.0, value: 1.0 }, { timeSec: 6.0, value: 0.6 }],
            },
          },
        ],
      },
      {
        id: 'trk_prop', type: FT_SEQUENCER_TRACK_TYPES.PROPERTY, name: '日光强度', targetId: 'sun', propertyPath: 'intensity',
        keyframes: [
          { timeSec: 0.0, value: 2.0, interpolation: FT_SEQUENCER_INTERPOLATIONS.HERMITE, outTangent: 0 },
          { timeSec: 3.0, value: 4.5, interpolation: FT_SEQUENCER_INTERPOLATIONS.HERMITE, inTangent: 0, outTangent: 0 },
          { timeSec: 6.0, value: 1.5, interpolation: FT_SEQUENCER_INTERPOLATIONS.LINEAR },
        ],
      },
      {
        id: 'trk_evt', type: FT_SEQUENCER_TRACK_TYPES.EVENT, name: '导演事件轨',
        events: [
          { id: 'ev_start', timeSec: 0.0, endSec: 2.0, kind: 'subtitle', name: '字幕：黑潮降临', payload: { text: '黑潮降临' } },
          { id: 'ev_hit', timeSec: 3.4, kind: 'skill_hitbox', name: '斩击判定帧', payload: { damageMultiplier: 2.8 } },
          { id: 'ev_skip', timeSec: 5.5, kind: 'skip_point', name: 'skip_after_intro', payload: { targetPhase: 'combat' } },
        ],
      },
    ],
  });
}

test('D177-1: FtSequencerSchema 5 轨结构校验、非法拦截与确定性 JSON 往返', () => {
  const seq = buildFullFiveTrackSequence();
  assert.equal(seq.schemaVersion, FT_SEQUENCER_SCHEMA_VERSION);
  assert.equal(seq.tracks.length, 5);

  const json = serializeFtSequenceAsset(seq);
  const restored = deserializeFtSequenceAsset(json);
  assert.deepEqual(restored, seq, 'JSON 序列化与反序列化必须逐字段一致');

  // 非法轨道类型 / 重复轨道 ID / 倒挂 Clip 区间拦截
  const bad = validateFtSequenceAsset({
    durationSec: -1,
    tracks: [
      { id: 'dup', type: 'unknown_track', clips: [{ startSec: 3, endSec: 1 }] },
      { id: 'dup', type: 'event', events: [{ timeSec: -2 }] },
    ],
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 4);
});

test('D177-2: Catmull-Rom / Hermite 数学精确性与 5 轨协同播放/重叠切镜融合', () => {
  // Catmull-Rom 严格过控制点 p1(t=0) 和 p2(t=1)
  assert.equal(evaluateCatmullRomScalar(0, 10, 20, 30, 0), 10);
  assert.equal(evaluateCatmullRomScalar(0, 10, 20, 30, 1), 20);
  assert.ok(Math.abs(evaluateCatmullRomScalar(0, 10, 20, 30, 0.5) - 15) < 1e-9);
  // Hermite 边界严格命中端点且中点满足零切线 S 曲线
  assert.equal(evaluateHermiteScalar(2, 0, 6, 0, 2, 0), 2);
  assert.equal(evaluateHermiteScalar(2, 0, 6, 0, 2, 1), 6);
  assert.equal(evaluateHermiteScalar(2, 0, 6, 0, 2, 0.5), 4);

  const stepVal = evaluateKeyframeTrackAtTime([{ timeSec: 0, value: 1, interpolation: 'step' }, { timeSec: 2, value: 9 }], 1.9);
  assert.equal(stepVal, 1);

  const player = createFtSequencerPlayer(buildFullFiveTrackSequence());
  // t=2.8 处于两机位重叠区 [2.6, 3.0] 与两动作重叠区 [2.8, 3.2]
  const atOverlap = player.seek(2.8).state;
  assert.equal(atOverlap.camera.blendFromClipId, 'shot_wide');
  assert.ok(atOverlap.camera.blendAlpha > 0 && atOverlap.camera.blendAlpha < 1);
  assert.equal(atOverlap.animations.length, 2, '重叠淡入淡出区必须同时产出两个动作混合权重');
  assert.equal(atOverlap.audio.length, 1);
  assert.ok(atOverlap.audio[0].volume > 0.7 && atOverlap.audio[0].volume <= 0.9);
  assert.ok(atOverlap.properties['sun.intensity'] > 4.0 && atOverlap.properties['sun.intensity'] <= 4.5);

  // 跳过点精准跳转
  const skipped = player.jumpToSkipPoint('skip_after_intro');
  assert.equal(skipped.state.timeSec, 5.5);
  assert.equal(skipped.state.camera.cameraId, 'cam_closeup');
  player.dispose();
});

test('D177-3: 任意反拖 Scrubbing 严格幂等 + 区间/循环回绕事件 0 漏发 0 重复 + 调试快照', () => {
  const seq = buildFullFiveTrackSequence();
  const player = createFtSequencerPlayer(seq, { loop: false });

  // 幂等 Scrubbing：正向播放到 2.4 -> 跳尾 5.8 -> 反拖 0.2 -> 再回到 2.4，结果逐字段一致
  const refAt24 = player.seek(2.4).state;
  player.seek(5.8);
  player.seek(0.2);
  player.seek(4.9);
  const backAt24 = player.seek(2.4).state;
  assert.deepEqual(backAt24, refAt24, '任意来回反拖 Scrubbing 必须严格幂等零状态漂移');

  // 单帧步进与轨道静音
  player.stop();
  player.setTrackMuted('trk_prop', true);
  assert.equal(player.getEvaluatedState().properties['sun.intensity'], undefined);
  player.setTrackMuted('trk_prop', false);
  player.stepFrame(6); // 6/60 = 0.1s
  assert.ok(Math.abs(player.getCurrentTimeSec() - 0.1) < 1e-6);

  // 循环播放跨 2.5 圈（15.0s / 6.0s），统计全部 3 个事件精准触发次数：ev_start(3), ev_hit(2), ev_skip(2)
  const loopSeq = buildFullFiveTrackSequence();
  loopSeq.loop = true;
  const firedById = new Map();
  const loopPlayer = createFtSequencerPlayer(loopSeq, {
    playbackRate: 2.0,
    onEvent(ev) { firedById.set(ev.id, (firedById.get(ev.id) || 0) + 1); },
  });
  loopPlayer.play();
  // 实际推演 7.5s * 2x = 15.0s（含单帧超大 dt=3.5s 跨圈压测，验证不漏发）
  for (let i = 0; i < 40; i += 1) loopPlayer.update(0.1); // 4.0 * 2 = 8.0s (1 圈 + 2.0s)
  loopPlayer.update(3.5); // +7.0s -> 累计 15.0s (2 圈 + 3.0s)
  assert.equal(firedById.get('ev_start'), 3, 't=0 起点事件在 2.5 圈内须触发恰好 3 次（0 漏发 0 重复）');
  assert.equal(firedById.get('ev_hit'), 2, 't=3.4 技能判定帧在 2.5 圈内须触发恰好 2 次');
  assert.equal(firedById.get('ev_skip'), 2, 't=5.5 标记在 2.5 圈内须触发恰好 2 次');

  const snap = loopPlayer.getSequencerDebugSnapshot();
  assert.equal(snap.schemaVersion, FT_SEQUENCER_SNAPSHOT_SCHEMA);
  assert.equal(snap.playState, FT_SEQUENCER_PLAY_STATES.PLAYING);
  assert.equal(snap.tracks.length, 5);
  assert.equal(snap.loopCount, 2);
  assert.ok(snap.stats.totalEventsFired === 7);

  player.dispose();
  loopPlayer.dispose();
});

test('D177-4: 4 轮创建/销毁零残留 + 行数上限与代码卫生红线门禁', () => {
  const seq = buildFullFiveTrackSequence();
  for (let r = 0; r < 4; r += 1) {
    const p = createFtSequencerPlayer(seq);
    p.play();
    p.update(0.5);
    p.seek(3.0);
    p.dispose();
    assert.equal(p.getSequencerDebugSnapshot().stats.disposed, true);
  }

  const caps = [
    ['world/sequencer/FtSequencerSchema.js', 180],
    ['world/sequencer/FtSequencerTrackEvaluators.js', 180],
    ['world/sequencer/FtSequencerPlayer.js', 300],
    ['tests/Decision177TimelineSequencerEngine.test.mjs', 240],
  ];
  for (const [rel, maxLines] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数 ${lines} 超出上限 ${maxLines}`);
    assert.equal(/\.innerHTML\s*=/.test(src), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false);
    assert.equal(/[A-Za-z]:\\/.test(src), false);
    assert.equal(/\b(document|window)\./.test(src), false, `${rel} 严禁 DOM 依赖`);
    assert.equal(/from\s+['"]three['"]/.test(src), false, `${rel} 严禁 Three 依赖`);
  }
});
