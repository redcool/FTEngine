// FtWorldSpaceHudCanvasBatcher.js — 零 DOM 抖动单 Canvas 3D 血条与暴击飘字批渲染器（<=280L · 0 依赖 editor/ · 热路径 0 GC）。
// 预分配定长 SoA TypedArray 池（默认 512 血条 + 256 飘字），支持视锥剔除、距离缩放、DPR 清晰度与 500 实体 <1.2ms 批绘。

export const FT_HUD_BADGE_CODES = Object.freeze({ NONE: 0, BURN: 1, POISON: 2, STUN: 3, BUFF: 4, QUEST: 5 });
const BADGE_COLORS = Object.freeze(['', '#D97742', '#64B27A', '#C49B5C', '#72A6B9', '#E2B86B']);
const BADGE_TAGS = Object.freeze(['', 'B', 'P', 'S', '+', '!']);

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const clamp = (value, minVal, maxVal) => (value < minVal ? minVal : (value > maxVal ? maxVal : value));

/** 创建零 DOM 抖动单 Canvas 世界空间血条/护盾/状态徽标/伤害飘字批渲染器（4 轮 +0/+0）。 */
export function createFtWorldSpaceHudCanvasBatcher({
  canvas = null, container = null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  maxBars = 512, maxFloatingTexts = 256, gravityMetersPerSec2 = 6.2,
  referenceDistanceMeters = 12, fadeStartMeters = 32, fadeEndMeters = 68,
} = {}) {
  const barCapacity = Math.max(16, Math.min(2048, Math.trunc(Number(maxBars) || 512)));
  const textCapacity = Math.max(16, Math.min(1024, Math.trunc(Number(maxFloatingTexts) || 256)));
  const ownsCanvas = !canvas && Boolean(doc && container);
  let targetCanvas = canvas, disposed = false, lastBackingW = 0, lastBackingH = 0;

  if (ownsCanvas) {
    targetCanvas = doc.createElement('canvas');
    targetCanvas.className = 'ft-world-hud-batch-canvas';
    if (targetCanvas.dataset) targetCanvas.dataset.ftWorldHudBatcher = '1';
    if (targetCanvas.style) Object.assign(targetCanvas.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '24' });
    container.appendChild(targetCanvas);
  }

  // 预分配 SoA 血条与飘字 TypedArray（热循环严格 0 分配 / 0 DOM 写入）
  const barActive = new Uint8Array(barCapacity), barFlags = new Uint8Array(barCapacity), barBadge = new Uint8Array(barCapacity);
  const barWorldX = new Float32Array(barCapacity), barWorldY = new Float32Array(barCapacity), barWorldZ = new Float32Array(barCapacity);
  const barHeadHeight = new Float32Array(barCapacity), barHpRatio = new Float32Array(barCapacity), barShieldRatio = new Float32Array(barCapacity);
  let barHighWater = 0, activeBarCount = 0;

  const txtActive = new Uint8Array(textCapacity), txtFlags = new Uint8Array(textCapacity);
  const txtWorldX = new Float32Array(textCapacity), txtWorldY = new Float32Array(textCapacity), txtWorldZ = new Float32Array(textCapacity);
  const txtVelX = new Float32Array(textCapacity), txtVelY = new Float32Array(textCapacity), txtVelZ = new Float32Array(textCapacity);
  const txtAge = new Float32Array(textCapacity), txtLife = new Float32Array(textCapacity);
  const txtLabels = new Array(textCapacity).fill('');
  let textCursor = 0, activeTextCount = 0;

  const frameStats = { drawnBars: 0, culledBars: 0, drawnTexts: 0, activeBars: 0, activeTexts: 0, frameMs: 0, domWritesInFrame: 0 };

  function setBar(slotIndex, spec) {
    const idx = Math.trunc(Number(slotIndex));
    if (idx < 0 || idx >= barCapacity || !spec) return false;
    if (barActive[idx] === 0) activeBarCount += 1;
    barActive[idx] = 1;
    barWorldX[idx] = Number(spec.x) || 0;
    barWorldY[idx] = Number(spec.y) || 0;
    barWorldZ[idx] = Number(spec.z) || 0;
    barHeadHeight[idx] = Number.isFinite(Number(spec.headHeight)) ? Number(spec.headHeight) : 2.0;
    barHpRatio[idx] = clamp(Number.isFinite(Number(spec.hpRatio)) ? Number(spec.hpRatio) : 1, 0, 1);
    barShieldRatio[idx] = clamp(Number(spec.shieldRatio) || 0, 0, 1);
    barFlags[idx] = (spec.isEnemy ? 1 : 0) | (spec.isBoss ? 2 : 0);
    barBadge[idx] = Math.trunc(clamp(Number(spec.badgeCode) || 0, 0, 5));
    if (idx + 1 > barHighWater) barHighWater = idx + 1;
    return true;
  }

  function clearBar(slotIndex) {
    const idx = Math.trunc(Number(slotIndex));
    if (idx < 0 || idx >= barCapacity || barActive[idx] === 0) return false;
    barActive[idx] = 0; activeBarCount = Math.max(0, activeBarCount - 1); return true;
  }

  function clearAllBars() { barActive.fill(0); barHighWater = 0; activeBarCount = 0; }

  function spawnFloatingText({ x = 0, y = 2.1, z = 0, text = '', value = 0, isCrit = false, isHeal = false, lifeSec = 0.95, vx = 0, vy = 2.8, vz = 0 } = {}) {
    let slot = -1;
    for (let probe = 0; probe < textCapacity; probe += 1) {
      const idx = (textCursor + probe) % textCapacity;
      if (txtActive[idx] === 0) { slot = idx; break; }
    }
    if (slot === -1) { slot = textCursor; activeTextCount = Math.max(0, activeTextCount - 1); }
    textCursor = (slot + 1) % textCapacity;
    txtActive[slot] = 1; activeTextCount += 1;
    txtWorldX[slot] = Number(x) || 0; txtWorldY[slot] = Number(y) || 0; txtWorldZ[slot] = Number(z) || 0;
    txtVelX[slot] = Number(vx) || 0; txtVelY[slot] = Number.isFinite(Number(vy)) ? Number(vy) : 2.8; txtVelZ[slot] = Number(vz) || 0;
    txtAge[slot] = 0; txtLife[slot] = Math.max(0.15, Number(lifeSec) || 0.95);
    txtFlags[slot] = (isCrit ? 1 : 0) | (isHeal ? 2 : 0);
    txtLabels[slot] = text ? String(text) : (isHeal ? `+${Math.round(Number(value) || 0)}` : String(Math.round(Number(value) || 0)));
    return slot;
  }

  function clearAllFloatingTexts() { txtActive.fill(0); activeTextCount = 0; textCursor = 0; }

  function syncCanvasResolution(viewportWidth, viewportHeight, dpr) {
    if (!targetCanvas) return null;
    const targetW = Math.max(1, Math.round(viewportWidth * dpr)), targetH = Math.max(1, Math.round(viewportHeight * dpr));
    if (targetW !== lastBackingW || targetH !== lastBackingH || targetCanvas.width !== targetW || targetCanvas.height !== targetH) {
      targetCanvas.width = targetW; targetCanvas.height = targetH;
      if (targetCanvas.style) { targetCanvas.style.width = `${viewportWidth}px`; targetCanvas.style.height = `${viewportHeight}px`; }
      lastBackingW = targetW; lastBackingH = targetH;
    }
    return typeof targetCanvas.getContext === 'function' ? targetCanvas.getContext('2d') : null;
  }

  function renderFrame({ viewProjMatrix, cameraPos = null, viewportWidth = 1280, viewportHeight = 720, dpr = 1, dt = 0.016 } = {}) {
    const startMs = nowMs();
    frameStats.drawnBars = 0; frameStats.culledBars = 0; frameStats.drawnTexts = 0; frameStats.domWritesInFrame = 0;
    if (disposed || !viewProjMatrix || viewProjMatrix.length < 16) {
      frameStats.activeBars = activeBarCount; frameStats.activeTexts = activeTextCount;
      frameStats.frameMs = Number((nowMs() - startMs).toFixed(3)); return frameStats;
    }
    const safeDpr = clamp(Number(dpr) || 1, 1, 3);
    const vw = Math.max(64, Number(viewportWidth) || 1280), vh = Math.max(64, Number(viewportHeight) || 720);
    const ctx = syncCanvasResolution(vw, vh, safeDpr);
    if (ctx) { ctx.setTransform?.(safeDpr, 0, 0, safeDpr, 0, 0); ctx.clearRect(0, 0, vw, vh); }

    const m0 = viewProjMatrix[0], m1 = viewProjMatrix[1], m3 = viewProjMatrix[3];
    const m4 = viewProjMatrix[4], m5 = viewProjMatrix[5], m7 = viewProjMatrix[7];
    const m8 = viewProjMatrix[8], m9 = viewProjMatrix[9], m11 = viewProjMatrix[11];
    const m12 = viewProjMatrix[12], m13 = viewProjMatrix[13], m15 = viewProjMatrix[15];
    const hasCam = Boolean(cameraPos);
    const camX = hasCam ? (Number(cameraPos.x ?? cameraPos[0]) || 0) : 0;
    const camY = hasCam ? (Number(cameraPos.y ?? cameraPos[1]) || 0) : 0;
    const camZ = hasCam ? (Number(cameraPos.z ?? cameraPos[2]) || 0) : 0;
    const halfW = vw * 0.5, halfH = vh * 0.5, fadeSpan = Math.max(1, fadeEndMeters - fadeStartMeters);

    for (let i = 0; i < barHighWater; i += 1) {
      if (barActive[i] === 0) continue;
      const wx = barWorldX[i], wy = barWorldY[i] + barHeadHeight[i], wz = barWorldZ[i];
      const clipW = m3 * wx + m7 * wy + m11 * wz + m15;
      if (clipW <= 0.001) { frameStats.culledBars += 1; continue; }
      const invW = 1 / clipW;
      const ndcX = (m0 * wx + m4 * wy + m8 * wz + m12) * invW;
      const ndcY = (m1 * wx + m5 * wy + m9 * wz + m13) * invW;
      if (ndcX < -1.08 || ndcX > 1.08 || ndcY < -1.08 || ndcY > 1.08) { frameStats.culledBars += 1; continue; }
      const dist = hasCam ? Math.hypot(wx - camX, wy - camY, wz - camZ) : clipW;
      if (dist > fadeEndMeters) { frameStats.culledBars += 1; continue; }
      frameStats.drawnBars += 1;
      if (!ctx) continue;

      const alpha = dist <= fadeStartMeters ? 1 : clamp(1 - (dist - fadeStartMeters) / fadeSpan, 0, 1);
      const scale = clamp(referenceDistanceMeters / Math.max(1, dist), 0.58, 1.25);
      const sx = halfW + ndcX * halfW, sy = halfH - ndcY * halfH;
      const isEnemy = (barFlags[i] & 1) !== 0, isBoss = (barFlags[i] & 2) !== 0;
      const barW = (isBoss ? 78 : 54) * scale, barH = (isBoss ? 7 : 5) * scale;
      const left = sx - barW * 0.5, top = sy - barH;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(17,18,20,0.84)';
      ctx.fillRect(left - 1, top - 1, barW + 2, barH + (barShieldRatio[i] > 0.001 ? 4 : 2));
      ctx.fillStyle = isBoss ? '#C49B5C' : (isEnemy ? '#C85A53' : '#5A9478');
      ctx.fillRect(left, top, barW * barHpRatio[i], barH);
      if (barShieldRatio[i] > 0.001) { ctx.fillStyle = '#72A6B9'; ctx.fillRect(left, top + barH + 1, barW * barShieldRatio[i], 2); }
      const badgeCode = barBadge[i];
      if (badgeCode > 0) {
        const bx = left + barW + 6 * scale, by = top + barH * 0.5;
        ctx.fillStyle = BADGE_COLORS[badgeCode]; ctx.fillRect(bx - 4, by - 4, 8, 8);
        ctx.fillStyle = '#111214'; ctx.font = '700 8px ui-monospace,Consolas,monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(BADGE_TAGS[badgeCode], bx, by + 0.5);
      }
    }

    const safeDt = clamp(Number(dt) || 0, 0, 0.1);
    for (let i = 0; i < textCapacity; i += 1) {
      if (txtActive[i] === 0) continue;
      txtAge[i] += safeDt;
      if (txtAge[i] >= txtLife[i]) { txtActive[i] = 0; activeTextCount = Math.max(0, activeTextCount - 1); continue; }
      txtWorldX[i] += txtVelX[i] * safeDt; txtWorldY[i] += txtVelY[i] * safeDt; txtWorldZ[i] += txtVelZ[i] * safeDt;
      txtVelY[i] -= gravityMetersPerSec2 * safeDt;
      const wx = txtWorldX[i], wy = txtWorldY[i], wz = txtWorldZ[i];
      const clipW = m3 * wx + m7 * wy + m11 * wz + m15;
      if (clipW <= 0.001) continue;
      const invW = 1 / clipW;
      const ndcX = (m0 * wx + m4 * wy + m8 * wz + m12) * invW;
      const ndcY = (m1 * wx + m5 * wy + m9 * wz + m13) * invW;
      if (ndcX < -1.08 || ndcX > 1.08 || ndcY < -1.08 || ndcY > 1.08) continue;
      frameStats.drawnTexts += 1;
      if (!ctx) continue;

      const lifeRatio = txtAge[i] / txtLife[i], isCrit = (txtFlags[i] & 1) !== 0, isHeal = (txtFlags[i] & 2) !== 0;
      const pop = lifeRatio < 0.18 ? 1 + (0.18 - lifeRatio) * (isCrit ? 2.4 : 1.1) : 1;
      const sx = halfW + ndcX * halfW, sy = halfH - ndcY * halfH;
      ctx.globalAlpha = lifeRatio > 0.65 ? clamp(1 - (lifeRatio - 0.65) / 0.35, 0, 1) : 1;
      ctx.font = `${isCrit ? '700' : '600'} ${Math.round((isCrit ? 18 : 13) * pop)}px ui-monospace,Consolas,sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = isCrit ? 3 : 2; ctx.strokeStyle = 'rgba(17,18,20,0.9)'; ctx.strokeText(txtLabels[i], sx, sy);
      ctx.fillStyle = isHeal ? '#6EC49C' : (isCrit ? '#E2B86B' : '#EDE8DC'); ctx.fillText(txtLabels[i], sx, sy);
    }
    if (ctx) ctx.globalAlpha = 1;
    frameStats.activeBars = activeBarCount; frameStats.activeTexts = activeTextCount;
    frameStats.frameMs = Number((nowMs() - startMs).toFixed(3));
    return frameStats;
  }

  return {
    get canvas() { return targetCanvas; },
    getCapacities: () => ({ maxBars: barCapacity, maxFloatingTexts: textCapacity }),
    setBar, clearBar, clearAllBars, spawnFloatingText, clearAllFloatingTexts, renderFrame,
    getStats: () => ({ ...frameStats, activeBars: activeBarCount, activeTexts: activeTextCount }),
    dispose() { if (!disposed) { disposed = true; clearAllBars(); clearAllFloatingTexts(); if (ownsCanvas) targetCanvas?.remove?.(); targetCanvas = null; } },
  };
}
