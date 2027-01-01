// XpbdFluidAndCollisionKernels.js — L0 XPBD 零 GC 空间哈希、PBF 流体密度与粒子/地面/胶囊碰撞子单元（零 DOM/Three/跨模块 import · <=240L）。

export const XPBD_HASH_TABLE_SIZE = 2048;
const XPBD_HASH_TABLE_MASK = XPBD_HASH_TABLE_SIZE - 1;

export function hashXpbdCellCoords(cx, cy, cz) {
  const h = Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791);
  return (h >>> 0) & XPBD_HASH_TABLE_MASK;
}

export function rebuildXpbdSpatialHash(particleCount, pos64, invCellSize, cellHead, particleNext) {
  cellHead.fill(-1);
  for (let i = 0; i < particleCount; i += 1) {
    const o3 = i * 3;
    const bucket = hashXpbdCellCoords(Math.floor(pos64[o3] * invCellSize), Math.floor(pos64[o3 + 1] * invCellSize), Math.floor(pos64[o3 + 2] * invCellSize));
    particleNext[i] = cellHead[bucket];
    cellHead[bucket] = i;
  }
}

/** PBF 不可压缩流体密度与表面张力双 Pass 零 GC 求解。 */
export function solvePbfFluidDensityKernel({
  particleCount, pos64, posInvMass, metaPhase, fluidConfigs, fluidFlag,
  invCellSize, cellHead, particleNext, pbfLambda, pbfDeltaPos, invDtSq,
}) {
  if (fluidConfigs.size === 0) return;
  for (let i = 0; i < particleCount; i += 1) {
    if ((metaPhase[i * 4 + 3] & fluidFlag) === 0) continue;
    const cfg = fluidConfigs.get(metaPhase[i * 4 + 1]);
    if (!cfg) continue;
    const oI = i * 3, ix = pos64[oI], iy = pos64[oI + 1], iz = pos64[oI + 2];
    const cx0 = Math.floor(ix * invCellSize), cy0 = Math.floor(iy * invCellSize), cz0 = Math.floor(iz * invCellSize);
    let rho = 0, sumGradSq = 0, gradIx = 0, gradIy = 0, gradIz = 0;
    const invRho0 = 1 / cfg.restDensity;

    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          let j = cellHead[hashXpbdCellCoords(cx0 + ox, cy0 + oy, cz0 + oz)];
          while (j !== -1) {
            if ((metaPhase[j * 4 + 3] & fluidFlag) !== 0) {
              const oJ = j * 3, dx = ix - pos64[oJ], dy = iy - pos64[oJ + 1], dz = iz - pos64[oJ + 2];
              const rSq = dx * dx + dy * dy + dz * dz;
              if (rSq < cfg.h2) {
                const diff = cfg.h2 - rSq;
                rho += cfg.poly6Coeff * diff * diff * diff;
                if (j !== i && rSq > 1e-10) {
                  const r = Math.sqrt(rSq), hr = cfg.h - r;
                  const gradMag = (cfg.spikyCoeff * hr * hr * invRho0) / r;
                  const gx = dx * gradMag, gy = dy * gradMag, gz = dz * gradMag;
                  gradIx += gx; gradIy += gy; gradIz += gz;
                  sumGradSq += gx * gx + gy * gy + gz * gz;
                }
              }
            }
            j = particleNext[j];
          }
        }
      }
    }
    sumGradSq += gradIx * gradIx + gradIy * gradIy + gradIz * gradIz;
    const errC = Math.max(0, rho * invRho0 - 1.0);
    pbfLambda[i] = errC > 0 ? -errC / (sumGradSq + cfg.compliance * invDtSq + 1e-4) : 0;
  }

  for (let i = 0; i < particleCount; i += 1) {
    if ((metaPhase[i * 4 + 3] & fluidFlag) === 0 || posInvMass[i * 4 + 3] <= 0) continue;
    const cfg = fluidConfigs.get(metaPhase[i * 4 + 1]);
    if (!cfg) continue;
    const oI = i * 3, ix = pos64[oI], iy = pos64[oI + 1], iz = pos64[oI + 2];
    const cx0 = Math.floor(ix * invCellSize), cy0 = Math.floor(iy * invCellSize), cz0 = Math.floor(iz * invCellSize);
    const lamI = pbfLambda[i], invRho0 = 1 / cfg.restDensity;
    const wDq = cfg.poly6Coeff * Math.pow(cfg.h2 - (0.2 * cfg.h) * (0.2 * cfg.h), 3);
    let dpx = 0, dpy = 0, dpz = 0;

    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          let j = cellHead[hashXpbdCellCoords(cx0 + ox, cy0 + oy, cz0 + oz)];
          while (j !== -1) {
            if (j !== i && (metaPhase[j * 4 + 3] & fluidFlag) !== 0) {
              const oJ = j * 3, dx = ix - pos64[oJ], dy = iy - pos64[oJ + 1], dz = iz - pos64[oJ + 2];
              const rSq = dx * dx + dy * dy + dz * dz;
              if (rSq < cfg.h2 && rSq > 1e-10) {
                const r = Math.sqrt(rSq), hr = cfg.h - r, diff = cfg.h2 - rSq;
                const wRatio = (cfg.poly6Coeff * diff * diff * diff) / (wDq + 1e-8);
                const sCorr = -cfg.surfaceTension * wRatio * wRatio * wRatio * wRatio;
                const factor = (lamI + pbfLambda[j] + sCorr) * invRho0 * (cfg.spikyCoeff * hr * hr) / r;
                dpx += dx * factor; dpy += dy * factor; dpz += dz * factor;
              }
            }
            j = particleNext[j];
          }
        }
      }
    }
    const maxStep = cfg.h * 0.25, dLen = Math.hypot(dpx, dpy, dpz);
    if (dLen > maxStep) { const s = maxStep / dLen; dpx *= s; dpy *= s; dpz *= s; }
    pbfDeltaPos[oI] = dpx; pbfDeltaPos[oI + 1] = dpy; pbfDeltaPos[oI + 2] = dpz;
  }

  for (let i = 0; i < particleCount; i += 1) {
    if ((metaPhase[i * 4 + 3] & fluidFlag) === 0 || posInvMass[i * 4 + 3] <= 0) continue;
    const oI = i * 3;
    pos64[oI] += pbfDeltaPos[oI]; pos64[oI + 1] += pbfDeltaPos[oI + 1]; pos64[oI + 2] += pbfDeltaPos[oI + 2];
  }
}

/** 粒子间双向碰撞 + 地面摩擦 + 角色胶囊碰撞投影（零 GC）。 */
export function solveXpbdCollisionsAndCapsules({
  particleCount, pos64, prevPos64, posInvMass, prevPosRadius, metaPhase,
  enableParticleCollisions, invCellSize, cellHead, particleNext,
  groundY, groundFriction, capsuleColliders,
}) {
  if (enableParticleCollisions) {
    for (let i = 0; i < particleCount; i += 1) {
      const wI = posInvMass[i * 4 + 3], rI = prevPosRadius[i * 4 + 3], phaseI = metaPhase[i * 4];
      const oI = i * 3, ix = pos64[oI], iy = pos64[oI + 1], iz = pos64[oI + 2];
      const cx0 = Math.floor(ix * invCellSize), cy0 = Math.floor(iy * invCellSize), cz0 = Math.floor(iz * invCellSize);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            let j = cellHead[hashXpbdCellCoords(cx0 + ox, cy0 + oy, cz0 + oz)];
            while (j !== -1) {
              if (j > i) {
                const phaseJ = metaPhase[j * 4];
                if (phaseI !== phaseJ || phaseI === 0) {
                  const wJ = posInvMass[j * 4 + 3], wSum = wI + wJ;
                  if (wSum > 0) {
                    const minDist = rI + prevPosRadius[j * 4 + 3], oJ = j * 3;
                    const dx = pos64[oI] - pos64[oJ], dy = pos64[oI + 1] - pos64[oJ + 1], dz = pos64[oI + 2] - pos64[oJ + 2];
                    const dSq = dx * dx + dy * dy + dz * dz;
                    if (dSq < minDist * minDist && dSq > 1e-10) {
                      const d = Math.sqrt(dSq), corr = (minDist - d) / (d * wSum);
                      if (wI > 0) { pos64[oI] += dx * corr * wI; pos64[oI + 1] += dy * corr * wI; pos64[oI + 2] += dz * corr * wI; }
                      if (wJ > 0) { pos64[oJ] -= dx * corr * wJ; pos64[oJ + 1] -= dy * corr * wJ; pos64[oJ + 2] -= dz * corr * wJ; }
                    }
                  }
                }
              }
              j = particleNext[j];
            }
          }
        }
      }
    }
  }

  for (let i = 0; i < particleCount; i += 1) {
    if (posInvMass[i * 4 + 3] <= 0) continue;
    const o3 = i * 3, r = prevPosRadius[i * 4 + 3], minY = groundY + r;
    if (pos64[o3 + 1] < minY) {
      pos64[o3 + 1] = minY;
      pos64[o3] -= (pos64[o3] - prevPos64[o3]) * groundFriction;
      pos64[o3 + 2] -= (pos64[o3 + 2] - prevPos64[o3 + 2]) * groundFriction;
    }
    for (let c = 0; c < capsuleColliders.length; c += 1) {
      const cap = capsuleColliders[c];
      const abx = cap.ex - cap.sx, aby = cap.ey - cap.sy, abz = cap.ez - cap.sz;
      const abLenSq = abx * abx + aby * aby + abz * abz;
      let t = abLenSq > 1e-10 ? ((pos64[o3] - cap.sx) * abx + (pos64[o3 + 1] - cap.sy) * aby + (pos64[o3 + 2] - cap.sz) * abz) / abLenSq : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const dx = pos64[o3] - (cap.sx + abx * t), dy = pos64[o3 + 1] - (cap.sy + aby * t), dz = pos64[o3 + 2] - (cap.sz + abz * t);
      const dSq = dx * dx + dy * dy + dz * dz, minR = cap.radius + r;
      if (dSq < minR * minR) {
        if (dSq > 1e-10) { const push = (minR - Math.sqrt(dSq)) / Math.sqrt(dSq); pos64[o3] += dx * push; pos64[o3 + 1] += dy * push; pos64[o3 + 2] += dz * push; }
        else pos64[o3 + 1] += minR;
      }
    }
  }
}
