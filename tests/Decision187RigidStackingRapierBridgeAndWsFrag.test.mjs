// Decision187RigidStackingRapierBridgeAndWsFrag.test.mjs — 决策 #187 Wave 1B 专项单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  FT_RIGID_STACK_STATS_SCHEMA,
  createFtRigidBodyStackingSolver,
  createRagdollController,
  RAGDOLL_STATES,
  createPhysicalAnimationBlender,
} from '../physics/index.js';
import { createFtNodeWebSocketServer } from '../network/FtNodeWebSocketServer.js';
import { createNavigationGrid, findGridAStarPath, createFlowFieldSolver } from '../ai/GridAStarAndFlowField.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMaskedClientFrame({ fin = true, opcode = 0x01, payload = new Uint8Array(0) }) {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
  const len = data.length;
  const b0 = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const header = len < 126 ? Buffer.from([b0, 0x80 | len]) : Buffer.from([b0, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectRawWs(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const key = crypto.randomBytes(16).toString('base64');
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx >= 0) {
        sock.off('data', onData);
        const head = buf.subarray(0, idx).toString('utf8');
        if (!head.includes('101 Switching Protocols')) return reject(new Error(`Bad upgrade: ${head}`));
        resolve({ sock, trailing: buf.subarray(idx + 4) });
      }
    };
    sock.on('error', reject);
    sock.on('data', onData);
    sock.on('connect', () => {
      sock.write([
        'GET / HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Upgrade: websocket',
        'Connection: Upgrade', `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13', '', '',
      ].join('\r\n'));
    });
  });
}

test('D187-01: 10-box tower 180-frame stacking + auto-sleep + impact collapse + origin shift + Rapier hot-swap', () => {
  const solver = createFtRigidBodyStackingSolver({ groundY: 0, solverIterations: 20 });
  for (let i = 0; i < 10; i += 1) {
    solver.addBoxBody({ id: `box_${i}`, position: [0, 0.5 + i, 0], halfExtents: [0.5, 0.5, 0.5], mass: 1.0 });
  }
  for (let f = 0; f < 180; f += 1) solver.step(1 / 60);

  const settledSnap = solver.getStatsSnapshot();
  assert.equal(settledSnap.schema, FT_RIGID_STACK_STATS_SCHEMA);
  assert.equal(settledSnap.backend, 'pure_js_manifold');
  assert.equal(settledSnap.sleepingBodyCount, 10, 'All 10 stacked boxes must auto-sleep within 180 frames');
  const topSettled = solver.getBodyState('box_9');
  const topSink = 9.5 - topSettled.position[1];
  assert.ok(topSink >= -0.02 && topSink < 0.02, `Top box sink ${topSink.toFixed(5)}m must stay < 0.02m`);
  assert.ok(Math.hypot(topSettled.position[0], topSettled.position[2]) < 0.02, 'Tower must stay upright without drift');

  const beforeShiftY = topSettled.position[1];
  solver.applyOriginShift(100, 0, -100);
  solver.applyOriginShift(-100, 0, 100);
  assert.ok(Math.abs(solver.getBodyState('box_9').position[1] - beforeShiftY) < 1e-9);

  // 炮弹撞击塔基：唤醒整塔并引发明显位移与坍塌
  solver.addBoxBody({ id: 'cannonball', position: [-2.0, 1.55, 0], halfExtents: [0.45, 0.45, 0.45], mass: 6.0 });
  solver.applyImpulseAtPoint('cannonball', [135, 2, 0]);
  for (let f = 0; f < 120; f += 1) solver.step(1 / 60);
  assert.ok(solver.getStatsSnapshot().wakeEvents > 0, 'Impact must wake sleeping tower bodies');
  const baseAfter = solver.getBodyState('box_1');
  const topAfter = solver.getBodyState('box_9');
  assert.ok(Math.abs(baseAfter.position[0]) > 0.5 || topAfter.position[1] < 9.0, 'Cannonball impact must collapse tower');
  for (let i = 0; i < 10; i += 1) {
    const st = solver.getBodyState(`box_${i}`);
    assert.ok(st.position.every(Number.isFinite) && st.quaternion.every(Number.isFinite));
  }

  // 热插拔模拟 Rapier 后端 + 无损解绑回落纯 JS
  let synced = [], mockSteps = 0;
  const mockRapier = {
    name: 'mock-rapier-adapter',
    syncRigidBodies(list) { synced = list.map((b) => ({ ...b, position: [...b.position], quaternion: [...b.quaternion], velocity: [...b.velocity] })); },
    step(dt) { mockSteps += 1; for (const b of synced) { if (!b.isStatic) b.position[0] += 0.25 * dt * 60; } },
    getSyncedBodies() { return synced; },
  };
  const prevTopX = solver.getBodyState('box_9').position[0];
  assert.equal(solver.attachRapierBackend(mockRapier).backend, 'rapier_backend');
  solver.step(1 / 60); solver.step(1 / 60);
  assert.equal(mockSteps, 2);
  assert.equal(solver.getStatsSnapshot().backend, 'rapier_backend');
  assert.ok(solver.getBodyState('box_9').position[0] > prevTopX + 0.4);

  assert.equal(solver.detachRapierBackend().backend, 'pure_js_manifold');
  const poseAtDetach = solver.getBodyState('box_9').position[0];
  solver.step(1 / 60);
  assert.equal(solver.getStatsSnapshot().backend, 'pure_js_manifold');
  assert.ok(Number.isFinite(solver.getBodyState('box_9').position[0]) && Math.abs(solver.getBodyState('box_9').position[0] - poseAtDetach) < 5);
  solver.dispose();
});

test('D187-02: RFC 6455 multi-frame fragmentation + interleaved Ping/Pong + oversize OOM rejection', async () => {
  const received = [], errors = [];
  const server = createFtNodeWebSocketServer({
    host: '127.0.0.1', port: 0, maxMessageBytes: 1024,
    onMessage: (_conn, payload, isBinary) => received.push({ payload, isBinary }),
    onProtocolError: (_conn, err) => errors.push(err),
  });
  const info = await server.start();

  const { sock: s1 } = await connectRawWs(info.port);
  const incomingFrames = [];
  s1.on('data', (chunk) => incomingFrames.push(Buffer.from(chunk)));
  s1.write(makeMaskedClientFrame({ fin: false, opcode: 0x01, payload: 'FT-PART-1:' }));
  s1.write(makeMaskedClientFrame({ fin: true, opcode: 0x09, payload: 'ping-mid' }));
  s1.write(makeMaskedClientFrame({ fin: false, opcode: 0x00, payload: 'FT-PART-2:' }));
  s1.write(makeMaskedClientFrame({ fin: true, opcode: 0x00, payload: 'FT-PART-3' }));
  s1.write(makeMaskedClientFrame({ fin: false, opcode: 0x02, payload: Uint8Array.from([1, 2, 3, 4]) }));
  s1.write(makeMaskedClientFrame({ fin: true, opcode: 0x00, payload: Uint8Array.from([5, 6, 7, 8]) }));

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(received.length, 2);
  assert.equal(received[0].payload, 'FT-PART-1:FT-PART-2:FT-PART-3');
  assert.equal(received[0].isBinary, false);
  assert.deepEqual(Array.from(received[1].payload), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(received[1].isBinary, true);

  const rawReply = Buffer.concat(incomingFrames);
  assert.equal(rawReply[0] & 0x0f, 0x0a);
  assert.equal(rawReply.subarray(2, 2 + rawReply[1]).toString('utf8'), 'ping-mid');

  const { sock: s2 } = await connectRawWs(info.port);
  let s2Closed = false;
  s2.on('close', () => { s2Closed = true; });
  s2.write(makeMaskedClientFrame({ fin: false, opcode: 0x01, payload: 'A'.repeat(600) }));
  s2.write(makeMaskedClientFrame({ fin: true, opcode: 0x00, payload: 'B'.repeat(600) }));

  await new Promise((r) => setTimeout(r, 80));
  assert.ok(s2Closed);
  assert.ok(errors.some((e) => e.code === 1009 && e.reason === 'payload_too_large'));
  assert.equal(received.length, 2);
  const stats = server.getStats();
  assert.equal(stats.reassembledFragmentedMessages, 2);
  assert.ok(stats.oversizeRejectedCount >= 1);

  s1.destroy(); s2.destroy();
  await server.stop();
  assert.equal(server.getConnectionCount(), 0);
});

test('D187-03: 4-round +0/+0, line budgets, Batch B regression, and full 7-domain zero empty-catch', () => {
  for (let round = 0; round < 4; round += 1) {
    const s = createFtRigidBodyStackingSolver();
    s.addBoxBody({ id: 'b0', position: [0, 0.5, 0] });
    s.step(1 / 60); s.dispose();
    assert.equal(s.getStatsSnapshot().bodyCount, 0);
    assert.equal(s.getStatsSnapshot().disposed, true);
  }

  const ragdollCtrl = createRagdollController();
  const rd = ragdollCtrl.createRagdoll({ id: 'r1', rootPosition: [0, 0, 0] });
  rd.enterFullRagdoll({ impulse: [0, 1, -2] });
  ragdollCtrl.step(1 / 60);
  assert.equal(rd.state, RAGDOLL_STATES.FULL_RAGDOLL);
  ragdollCtrl.dispose();

  const blender = createPhysicalAnimationBlender();
  blender.triggerPartialRagdoll({ regionId: 'upper_body' });
  assert.ok(blender.step(1 / 60).partialRagdolls.upper_body);
  blender.dispose();

  const nav = createNavigationGrid({ width: 16, height: 16, cellSizeMeters: 1 });
  assert.equal(findGridAStarPath(nav, { x: 1.5, z: 1.5 }, { x: 12.5, z: 12.5 }).found, true);
  assert.equal(createFlowFieldSolver(nav).computeForTargets([{ x: 12.5, z: 12.5 }]).validTargets, 1);

  const budgets = [
    ['physics/FtRigidBodyStackingSolver.js', 320],
    ['physics/FtRigidContactManifold.js', 320],
    ['network/FtNodeWebSocketServer.js', 180],
    ['network/FtWsFrameCodec.js', 240],
    ['physics/RagdollController.js', 340],
    ['physics/RagdollBoneSolver.js', 320],
    ['physics/PhysicalAnimationBlender.js', 340],
    ['physics/PartialRagdollAndFootIk.js', 320],
    ['ai/GridAStarAndFlowField.js', 340],
    ['ai/GridAStarPathfinder.js', 320],
    ['tests/Decision187RigidStackingRapierBridgeAndWsFrag.test.mjs', 240],
  ];
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds budget <= ${maxLines}L`);
    if (rel.startsWith('physics/FtRigid')) {
      assert.ok(!/import\s+[^;]*Plugins\//.test(src), `${rel} must not statically import Plugins/`);
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
    }
  }

  const domains = ['core', 'physics', 'ai', 'audio', 'input', 'network', 'world'];
  const emptyCatchWithParamRe = /catch\s*\([^)]*\)\s*\{\s*\}/;
  const emptyCatchStrictRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  let emptyCatchHits = 0;
  let touchedDomainStrictHits = 0;
  const walk = (dir, isTouchedDomain) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, isTouchedDomain);
      else if (/\.(js|mjs)$/.test(ent.name)) {
        const txt = fs.readFileSync(full, 'utf8');
        if (emptyCatchWithParamRe.test(txt)) emptyCatchHits += 1;
        if (isTouchedDomain && emptyCatchStrictRe.test(txt)) touchedDomainStrictHits += 1;
      }
    }
  };
  for (const d of domains) walk(path.join(ROOT, d), d !== 'core');
  assert.equal(emptyCatchHits, 0, `Expected 0 empty catch(e){} across 7 domains, found ${emptyCatchHits}`);
  assert.equal(touchedDomainStrictHits, 0, `Expected 0 strict empty catch across physics/ai/audio/input/network/world`);
});
