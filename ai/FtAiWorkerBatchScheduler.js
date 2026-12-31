// FtAiWorkerBatchScheduler.js — 1,000+ 智能体 SoA 扁平 ORCA/流场 WorkerJobSystem 多线程批调度器（零 DOM/Three · 0 GC · <=300L · 决策 #173）。

import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';
import { PASSAGE_PRIORITIES } from './LocalAvoidanceRvoLite.js';

export const FT_AI_CROWD_JOB_TYPE = 'ai_crowd_orca_batch';

const HASH_PRIME_X = 73856093;
const HASH_PRIME_Z = 19349663;
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const nextPow2 = (value) => { let size = 256; while (size < value && size < 65536) size <<= 1; return size; };

/**
 * 创建 1,000+ 智能体 SoA 扁平 ORCA 局部避障 + HierarchicalFlowField 流场引导多线程批调度器。
 */
export function createFtAiWorkerBatchScheduler({
  capacity = 1024, cellSizeMeters = 2.5, neighborHorizonMeters = 2.4, orcaTimeHorizonSec = 1.5,
  chunkSize = 128, workerJobSystem = null, flowField = null, clipDisplacement = null, worldBounds = null,
} = {}) {
  const maxAgents = Math.max(16, Math.trunc(sanitizeFinite(capacity, 1024)));
  const invCellSize = 1 / Math.max(0.5, sanitizeFinite(cellSizeMeters, 2.5));
  const horizonDist = Math.max(0.8, sanitizeFinite(neighborHorizonMeters, 2.4));
  const horizonDistSq = horizonDist * horizonDist;
  const invTimeHorizon = 1 / Math.max(0.25, sanitizeFinite(orcaTimeHorizonSec, 1.5));
  const safeChunkSize = Math.max(16, Math.trunc(sanitizeFinite(chunkSize, 128)));

  // SoA 扁平 TypedArray 热路径缓冲（零对象分配）
  const posX = new Float32Array(maxAgents), posZ = new Float32Array(maxAgents);
  const velX = new Float32Array(maxAgents), velZ = new Float32Array(maxAgents);
  const prefVx = new Float32Array(maxAgents), prefVz = new Float32Array(maxAgents);
  const nextVx = new Float32Array(maxAgents), nextVz = new Float32Array(maxAgents);
  const goalX = new Float32Array(maxAgents), goalZ = new Float32Array(maxAgents);
  const radius = new Float32Array(maxAgents), maxSpeed = new Float32Array(maxAgents);
  const priority = new Uint8Array(maxAgents), hasGoal = new Uint8Array(maxAgents), active = new Uint8Array(maxAgents);

  // 零分配 Int32Array 开放链空间哈希（3×3 邻域 O(1) 均摊查询）
  const hashMask = nextPow2(maxAgents * 2) - 1;
  const cellHead = new Int32Array(hashMask + 1);
  const agentNext = new Int32Array(maxAgents);
  const flowWorldScratch = { x: 0, z: 0, floorId: 0 };
  const flowTargetScratch = { x: 0, z: 0, floorId: 0 };
  const flowSampleScratch = { x: 0, z: 0, sectorId: -1, floorId: 0, reachable: false, nextVerticalPortal: null };

  let activeFlowField = flowField || null;
  let activeCount = 0, highWaterMark = 0, totalSteps = 0;
  let workerDispatches = 0, mainFallbacks = 0, overlapResolvedCount = 0, nanGuardTrips = 0;
  let lastFrameMs = 0, maxFrameMs = 0, totalFrameMs = 0, disposed = false;

  const hashBucket = (cx, cz) => (((Math.imul(cx, HASH_PRIME_X) ^ Math.imul(cz, HASH_PRIME_Z)) >>> 0) & hashMask);

  if (workerJobSystem && typeof workerJobSystem.registerMainFallbackHandler === 'function') {
    workerJobSystem.registerMainFallbackHandler(FT_AI_CROWD_JOB_TYPE, (payload) => {
      return solveOrcaSlice(payload?.start || 0, payload?.end || 0, payload?.dt || (1 / 60));
    });
  }

  function spawnAgent({
    x = 0, z = 0, vx = 0, vz = 0, prefVx: pvx = 0, prefVz: pvz = 0,
    goalX: gx = null, goalZ: gz = null, radius: rad = 0.36, maxSpeed: spd = 4.2, priority: prio = PASSAGE_PRIORITIES.MELEE,
  } = {}) {
    if (disposed) return -1;
    let slot = -1;
    for (let index = 0; index < maxAgents; index += 1) if (active[index] === 0) { slot = index; break; }
    if (slot < 0) return -1;
    active[slot] = 1;
    posX[slot] = sanitizeFinite(x, 0); posZ[slot] = sanitizeFinite(z, 0);
    velX[slot] = sanitizeFinite(vx, 0); velZ[slot] = sanitizeFinite(vz, 0);
    prefVx[slot] = sanitizeFinite(pvx, 0); prefVz[slot] = sanitizeFinite(pvz, 0);
    radius[slot] = Math.max(0.18, sanitizeFinite(rad, 0.36));
    maxSpeed[slot] = Math.max(0.25, sanitizeFinite(spd, 4.2));
    priority[slot] = Math.max(0, Math.min(255, Math.trunc(sanitizeFinite(prio, PASSAGE_PRIORITIES.MELEE))));
    if (gx !== null && gz !== null && Number.isFinite(Number(gx)) && Number.isFinite(Number(gz))) {
      hasGoal[slot] = 1; goalX[slot] = Number(gx); goalZ[slot] = Number(gz);
    } else {
      hasGoal[slot] = 0; goalX[slot] = posX[slot]; goalZ[slot] = posZ[slot];
    }
    activeCount += 1;
    if (slot + 1 > highWaterMark) highWaterMark = slot + 1;
    return slot;
  }

  function removeAgent(slot) {
    const index = Math.trunc(Number(slot));
    if (index < 0 || index >= maxAgents || active[index] === 0) return false;
    active[index] = 0;
    activeCount = Math.max(0, activeCount - 1);
    return true;
  }

  function setAgentGoal(slot, gx, gz) {
    const index = Math.trunc(Number(slot));
    if (index < 0 || index >= maxAgents || active[index] === 0) return false;
    hasGoal[index] = 1; goalX[index] = sanitizeFinite(gx, posX[index]); goalZ[index] = sanitizeFinite(gz, posZ[index]);
    return true;
  }

  function setAgentPreferredVelocity(slot, pvx, pvz) {
    const index = Math.trunc(Number(slot));
    if (index < 0 || index >= maxAgents || active[index] === 0) return false;
    hasGoal[index] = 0; prefVx[index] = sanitizeFinite(pvx, 0); prefVz[index] = sanitizeFinite(pvz, 0);
    return true;
  }

  function rebuildSpatialHashAndPreferredVelocities() {
    cellHead.fill(-1);
    const hasFlowSampler = Boolean(activeFlowField && typeof activeFlowField.sampleDirection === 'function');
    for (let index = 0; index < highWaterMark; index += 1) {
      if (active[index] === 0) continue;
      const ax = posX[index], az = posZ[index];
      const bucket = hashBucket(Math.floor(ax * invCellSize), Math.floor(az * invCellSize));
      agentNext[index] = cellHead[bucket];
      cellHead[bucket] = index;

      if (hasGoal[index] === 1) {
        const gx = goalX[index], gz = goalZ[index];
        const distToGoal = Math.hypot(gx - ax, gz - az);
        if (distToGoal <= 0.12) { prefVx[index] = 0; prefVz[index] = 0; continue; }
        const desiredSpeed = Math.min(maxSpeed[index], distToGoal * 2.5);
        if (hasFlowSampler) {
          flowWorldScratch.x = ax; flowWorldScratch.z = az;
          flowTargetScratch.x = gx; flowTargetScratch.z = gz;
          const sampled = activeFlowField.sampleDirection(flowWorldScratch, flowTargetScratch, flowSampleScratch);
          const flowX = sanitizeFinite(sampled?.x ?? sampled?.dx, 0);
          const flowZ = sanitizeFinite(sampled?.z ?? sampled?.dz, 0);
          const flowLen = Math.hypot(flowX, flowZ);
          if (flowLen > 1e-4) {
            prefVx[index] = (flowX / flowLen) * desiredSpeed;
            prefVz[index] = (flowZ / flowLen) * desiredSpeed;
            continue;
          }
        }
        prefVx[index] = ((gx - ax) / distToGoal) * desiredSpeed;
        prefVz[index] = ((gz - az) / distToGoal) * desiredSpeed;
      }
    }
  }

  /** 对 [start, end) 分块智能体执行 ORCA 速度障碍避障与防叠堆分离（双缓冲写入 nextVx/nextVz 保障多线程确定性）。 */
  function solveOrcaSlice(start, end, dt) {
    const safeEnd = Math.min(highWaterMark, Math.max(start, end));
    let processed = 0, sliceOverlaps = 0;
    const invDt = 1 / Math.max(0.004, dt);

    for (let index = start; index < safeEnd; index += 1) {
      if (active[index] === 0) continue;
      processed += 1;
      const ax = posX[index], az = posZ[index], radA = radius[index], spdA = maxSpeed[index], prioA = priority[index];
      let outVx = prefVx[index], outVz = prefVz[index], corrX = 0, corrZ = 0;
      const baseCellX = Math.floor(ax * invCellSize), baseCellZ = Math.floor(az * invCellSize);

      for (let offsetZ = -1; offsetZ <= 1; offsetZ += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          let neighbor = cellHead[hashBucket(baseCellX + offsetX, baseCellZ + offsetZ)];
          while (neighbor !== -1) {
            if (neighbor !== index) {
              const relX = ax - posX[neighbor], relZ = az - posZ[neighbor];
              const distSq = relX * relX + relZ * relZ;
              if (distSq < horizonDistSq) {
                const combinedR = radA + radius[neighbor], minSep = combinedR + 0.04;
                const dist = Math.sqrt(distSq);
                let normalX, normalZ;
                if (dist > 1e-4) { normalX = relX / dist; normalZ = relZ / dist; }
                else {
                  const angle = ((index * 2654435761) >>> 0) * 1.4629180792671596e-9;
                  normalX = Math.cos(angle); normalZ = Math.sin(angle);
                }
                const prioDiff = priority[neighbor] - prioA;
                const yieldWeight = prioDiff > 0 ? 0.78 : (prioDiff < 0 ? 0.28 : 0.52);

                if (dist < minSep) {
                  sliceOverlaps += 1;
                  const penSpeed = ((minSep - dist) * invDt) * 0.65 + (minSep - dist) * 2.2;
                  corrX += normalX * penSpeed * yieldWeight;
                  corrZ += normalZ * penSpeed * yieldWeight;
                } else {
                  const relVx = outVx - velX[neighbor], relVz = outVz - velZ[neighbor];
                  const closing = -(relVx * normalX + relVz * normalZ);
                  const safeClosing = (dist - combinedR) * invTimeHorizon;
                  if (closing > safeClosing) {
                    const push = (closing - safeClosing) * yieldWeight;
                    const sideSign = (relVx * normalZ - relVz * normalX) >= 0 ? 1 : -1;
                    corrX += (normalX * push) + (-normalZ * sideSign * push * 0.35);
                    corrZ += (normalZ * push) + (normalX * sideSign * push * 0.35);
                  }
                }
              }
            }
            neighbor = agentNext[neighbor];
          }
        }
      }

      outVx += corrX; outVz += corrZ;
      if (!Number.isFinite(outVx) || !Number.isFinite(outVz)) {
        outVx = 0; outVz = 0; nanGuardTrips += 1;
      } else {
        const magSq = outVx * outVx + outVz * outVz;
        if (magSq > spdA * spdA) { const scale = spdA / Math.sqrt(magSq); outVx *= scale; outVz *= scale; }
      }
      nextVx[index] = outVx; nextVz[index] = outVz;
    }
    return { processed, sliceOverlaps };
  }

  function integratePositions(dt) {
    const hasBounds = worldBounds && Number.isFinite(worldBounds.minX) && Number.isFinite(worldBounds.maxX);
    for (let index = 0; index < highWaterMark; index += 1) {
      if (active[index] === 0) continue;
      let vx = nextVx[index], vz = nextVz[index], dx = vx * dt, dz = vz * dt;
      if (typeof clipDisplacement === 'function') {
        const clipped = clipDisplacement(index, posX[index], posZ[index], dx, dz, radius[index]);
        if (clipped) { dx = sanitizeFinite(clipped.dx ?? clipped[0], dx); dz = sanitizeFinite(clipped.dz ?? clipped[1], dz); vx = dx / dt; vz = dz / dt; }
      }
      let nextPosX = posX[index] + dx, nextPosZ = posZ[index] + dz;
      if (hasBounds) { nextPosX = clampScalar(nextPosX, worldBounds.minX, worldBounds.maxX); nextPosZ = clampScalar(nextPosZ, worldBounds.minZ, worldBounds.maxZ); }
      velX[index] = vx; velZ[index] = vz; posX[index] = nextPosX; posZ[index] = nextPosZ;
    }
  }

  function finishFrameMetrics(startMs, mode) {
    const elapsed = Math.max(0, nowMs() - startMs);
    lastFrameMs = Number(elapsed.toFixed(3));
    if (elapsed > maxFrameMs) maxFrameMs = lastFrameMs;
    totalFrameMs += elapsed; totalSteps += 1;
    return { activeCount, frameMs: lastFrameMs, mode, overlapResolvedCount, nanGuardTrips };
  }

  function stepSync(dt = 1 / 60) {
    if (disposed) return { activeCount: 0, frameMs: 0, mode: 'disposed', overlapResolvedCount, nanGuardTrips };
    const safeDt = clampScalar(sanitizeFinite(dt, 1 / 60), 0.001, 0.1), startMs = nowMs();
    rebuildSpatialHashAndPreferredVelocities();
    for (let start = 0; start < highWaterMark; start += safeChunkSize) {
      const res = solveOrcaSlice(start, Math.min(highWaterMark, start + safeChunkSize), safeDt);
      overlapResolvedCount += res.sliceOverlaps; mainFallbacks += 1;
    }
    integratePositions(safeDt);
    return finishFrameMetrics(startMs, 'sync');
  }

  async function stepAsync(dt = 1 / 60) {
    if (disposed) return { activeCount: 0, frameMs: 0, mode: 'disposed', overlapResolvedCount, nanGuardTrips };
    if (!workerJobSystem || typeof workerJobSystem.enqueue !== 'function') return stepSync(dt);
    const safeDt = clampScalar(sanitizeFinite(dt, 1 / 60), 0.001, 0.1), startMs = nowMs();
    rebuildSpatialHashAndPreferredVelocities();
    const jobs = [];
    for (let start = 0; start < highWaterMark; start += safeChunkSize) {
      const end = Math.min(highWaterMark, start + safeChunkSize);
      workerDispatches += 1;
      jobs.push(
        workerJobSystem.enqueue(FT_AI_CROWD_JOB_TYPE, { start, end, dt: safeDt }, { priority: 1 }).catch((err) => {
          console.debug?.('[FtAiWorkerBatchScheduler] slice fallback:', err?.message || err);
          mainFallbacks += 1; return solveOrcaSlice(start, end, safeDt);
        })
      );
    }
    const results = await Promise.all(jobs);
    for (let index = 0; index < results.length; index += 1) overlapResolvedCount += Number(results[index]?.sliceOverlaps) || 0;
    integratePositions(safeDt);
    return finishFrameMetrics(startMs, 'worker_async');
  }

  function applyOriginShift(dx = 0, _dy = 0, dz = 0) {
    const shiftX = sanitizeFinite(dx, 0), shiftZ = sanitizeFinite(dz, 0);
    for (let index = 0; index < highWaterMark; index += 1) {
      if (active[index] === 0) continue;
      posX[index] += shiftX; posZ[index] += shiftZ;
      if (hasGoal[index] === 1) { goalX[index] += shiftX; goalZ[index] += shiftZ; }
    }
  }

  function getAgentState(slot, out = {}) {
    const index = Math.trunc(Number(slot));
    if (index < 0 || index >= maxAgents || active[index] === 0) return null;
    out.index = index; out.x = posX[index]; out.z = posZ[index]; out.vx = velX[index]; out.vz = velZ[index];
    out.radius = radius[index]; out.maxSpeed = maxSpeed[index]; out.priority = priority[index];
    return out;
  }

  return {
    spawnAgent, removeAgent, setAgentGoal, setAgentPreferredVelocity,
    setFlowField(field) { activeFlowField = field || null; },
    stepSync, stepAsync, applyOriginShift, getAgentState,
    getSoaBuffers: () => ({ posX, posZ, velX, velZ, prefVx, prefVz, radius, priority, active, activeCount, highWaterMark, capacity: maxAgents }),
    getStats: () => ({
      activeCount, capacity: maxAgents, lastFrameMs, avgFrameMs: totalSteps > 0 ? Number((totalFrameMs / totalSteps).toFixed(3)) : 0,
      maxFrameMs, totalSteps, overlapResolvedCount, workerDispatches, mainFallbacks, nanGuardTrips, disposed,
    }),
    dispose() { disposed = true; active.fill(0); activeCount = 0; highWaterMark = 0; },
  };
}
