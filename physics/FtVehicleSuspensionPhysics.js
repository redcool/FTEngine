// FtVehicleSuspensionPhysics.js — Zero-GC SoA 4-wheel raycast spring-damper suspension & wasteland drift physics.
// Right-handed FTEngine/Three.js basis: +X = Right, +Y = Up, -Z = Forward (wheels: 0=FL, 1=FR, 2=RL, 3=RR).

export const FT_VEHICLE_SURFACE_TYPES = Object.freeze({ sand: 0, canyon_rock: 1, gravel: 2, asphalt: 3, water_shallow: 4 });

const _RAW_SURFACES = [
  Object.freeze({ id: 0, name: 'sand', grip: 0.74, lateralGrip: 0.62, rollingDrag: 0.045, driftSlipFactor: 1.45, dustFactor: 1.0 }),
  Object.freeze({ id: 1, name: 'canyon_rock', grip: 0.92, lateralGrip: 0.88, rollingDrag: 0.022, driftSlipFactor: 0.85, dustFactor: 0.45 }),
  Object.freeze({ id: 2, name: 'gravel', grip: 0.80, lateralGrip: 0.74, rollingDrag: 0.032, driftSlipFactor: 1.20, dustFactor: 0.85 }),
  Object.freeze({ id: 3, name: 'asphalt', grip: 1.08, lateralGrip: 1.05, rollingDrag: 0.015, driftSlipFactor: 0.65, dustFactor: 0.08 }),
  Object.freeze({ id: 4, name: 'water_shallow', grip: 0.68, lateralGrip: 0.60, rollingDrag: 0.095, driftSlipFactor: 1.35, dustFactor: 0.15 }),
];
for (let i = 0; i < _RAW_SURFACES.length; i++) _RAW_SURFACES[_RAW_SURFACES[i].name] = _RAW_SURFACES[i];
export const FT_VEHICLE_SURFACE_PROFILES = Object.freeze(_RAW_SURFACES);

export const FT_DEFAULT_VEHICLE_CONFIG = Object.freeze({
  mass: 1200, halfTrack: 0.95, halfWheelbase: 1.45, mountOffsetY: -0.15, restLength: 0.55,
  wheelRadius: 0.38, springK: 28000, damperC: 3800, antiRollK: 6500, maxDriveForce: 9800,
  maxBrakeForce: 13000, maxSteerRad: 0.52, dragCoeff: 0.38, downforceCoeff: 0.85, gravity: 9.81, driveType: 'awd',
});

const V_F32 = (
  'posX posY posZ velX velY velZ quatX quatY quatZ quatW angVelX angVelY angVelZ windX windY windZ ' +
  'throttle steer brake handbrake mass invMass invIx invIy invIz halfTrack halfWheelbase mountOffsetY ' +
  'restLength wheelRadius springK damperC antiRollK maxDriveForce maxBrakeForce maxSteerRad dragCoeff ' +
  'downforceCoeff gravity speed slipAngle dustIntensity landingShock airborneTime pitchRad rollRad yawRad'
).split(' ');
const W_F32 = ['wheelCompression', 'wheelPrevCompression', 'wheelSlipAngle', 'wheelDust', 'wheelHitY'];
const DRIVE_MAP = { awd: 0, rwd: 1, fwd: 2 }, WX_SIGN = [-1, 1, -1, 1], WZ_SIGN = [-1, -1, 1, 1];
const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const fin = (v, fb) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
const defaultTerrainSampler = (x, z, out) => { out.height = 0; out.nx = 0; out.ny = 1; out.nz = 0; out.surfaceType = 'sand'; return out; };

export class FtVehicleSuspensionSystem {
  constructor(options = {}) {
    this._cap = Math.max(1, (options.capacity | 0) || 64);
    this._count = 0; this._nextId = 1;
    this._maxSubstepDt = Math.max(1 / 480, fin(options.maxSubstepDt, 1 / 120));
    this._sampleTerrain = typeof options.sampleTerrain === 'function' ? options.sampleTerrain : defaultTerrainSampler;
    this._globalWindX = 0; this._globalWindY = 0; this._globalWindZ = 0; this._totalSteps = 0; this._totalSubsteps = 0; this._lastStepMs = 0;
    this._terrainOut = { height: 0, nx: 0, ny: 1, nz: 0, normal: [0, 1, 0], surfaceType: 'sand' }; this._b = new Float32Array(9);
    this._wFn = new Float32Array(4); this._wComp = new Float32Array(4); this._wRmx = new Float32Array(4); this._wRmy = new Float32Array(4); this._wRmz = new Float32Array(4);
    this._wNx = new Float32Array(4); this._wNy = new Float32Array(4); this._wNz = new Float32Array(4); this._wSurf = new Uint8Array(4); this._wGrd = new Uint8Array(4);
    this._idToIndex = new Int32Array(Math.max(128, this._cap * 2)).fill(-1);
    this._alloc(this._cap, false);
  }
  get count() { return this._count; }
  get capacity() { return this._cap; }
  _idx(id) { return (id > 0 && id < this._idToIndex.length) ? this._idToIndex[id] : -1; }
  setTerrainSampler(fn) { this._sampleTerrain = typeof fn === 'function' ? fn : defaultTerrainSampler; }
  hasVehicle(vehicleId) { return this._idx(vehicleId) >= 0; }
  setGlobalWindForce(fx, fy, fz) { return this.applyWindForce(fx, fy, fz, -1); }

  _alloc(cap, preserve) {
    const n = preserve ? this._count : 0;
    const grow = (Ctor, old, len) => { const a = new Ctor(len); if (preserve && old) a.set(old.subarray(0, n * (len / cap))); return a; };
    this._indexToId = grow(Uint32Array, this._indexToId, cap); this.groundedCount = grow(Uint8Array, this.groundedCount, cap); this.driveType = grow(Uint8Array, this.driveType, cap);
    this.wheelGrounded = grow(Uint8Array, this.wheelGrounded, cap * 4); this.wheelSurfaceId = grow(Uint8Array, this.wheelSurfaceId, cap * 4);
    for (let k = 0; k < V_F32.length; k++) this[V_F32[k]] = grow(Float32Array, this[V_F32[k]], cap);
    for (let k = 0; k < W_F32.length; k++) this[W_F32[k]] = grow(Float32Array, this[W_F32[k]], cap * 4);
    this._cap = cap;
  }
  _quatBasis(qx, qy, qz, qw) {
    const b = this._b, xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
    b[0] = 1 - 2 * (yy + zz); b[1] = 2 * (xy + wz); b[2] = 2 * (xz - wy);
    b[3] = 2 * (xy - wz); b[4] = 1 - 2 * (xx + zz); b[5] = 2 * (yz + wx);
    b[6] = 2 * (xz + wy); b[7] = 2 * (yz - wx); b[8] = 1 - 2 * (xx + yy);
    return b;
  }
  _syncEuler(i) {
    const b = this._quatBasis(this.quatX[i], this.quatY[i], this.quatZ[i], this.quatW[i]);
    this.pitchRad[i] = Math.asin(clamp(-b[7], -1, 1)); this.rollRad[i] = Math.atan2(-b[1], b[4]); this.yawRad[i] = Math.atan2(b[6], b[8]);
  }
  _sampleGround(x, z, w) {
    const tOut = this._terrainOut;
    tOut.height = 0; tOut.nx = NaN; tOut.ny = 1; tOut.nz = 0; tOut.normal[0] = 0; tOut.normal[1] = 1; tOut.normal[2] = 0; tOut.surfaceType = 'sand';
    const res = this._sampleTerrain(x, z, tOut) || tOut;
    let nx = 0, ny = 1, nz = 0;
    if (typeof res.nx === 'number' && Number.isFinite(res.nx)) { nx = res.nx; ny = fin(res.ny, 1); nz = fin(res.nz, 0); }
    else if (res.normal) { const n = res.normal; if (n.length >= 3) { nx = fin(n[0], 0); ny = fin(n[1], 1); nz = fin(n[2], 0); } else { nx = fin(n.x, 0); ny = fin(n.y, 1); nz = fin(n.z, 0); } }
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-6) { nx /= nl; ny /= nl; nz /= nl; } else { nx = 0; ny = 1; nz = 0; }
    this._wNx[w] = nx; this._wNy[w] = ny; this._wNz[w] = nz;
    this._wSurf[w] = typeof res.surfaceType === 'number' ? clamp(res.surfaceType | 0, 0, 4) : (FT_VEHICLE_SURFACE_TYPES[res.surfaceType] ?? 0);
    return fin(res.height, 0);
  }

  addVehicle(config = {}) {
    if (this._count >= this._cap) this._alloc(this._cap * 2, true);
    const id = this._nextId++;
    if (id >= this._idToIndex.length) { let sz = this._idToIndex.length; while (sz <= id) sz *= 2; const next = new Int32Array(sz).fill(-1); next.set(this._idToIndex); this._idToIndex = next; }
    const i = this._count++, d = FT_DEFAULT_VEHICLE_CONFIG; this._idToIndex[id] = i; this._indexToId[i] = id;
    for (let k = 0; k < V_F32.length; k++) this[V_F32[k]][i] = 0;
    this.groundedCount[i] = 0;
    for (let w = 0; w < 4; w++) { const wi = i * 4 + w; for (let k = 0; k < W_F32.length; k++) this[W_F32[k]][wi] = 0; this.wheelGrounded[wi] = 0; this.wheelSurfaceId[wi] = 0; }
    const m = Math.max(50, fin(config.mass, d.mass)), ht = Math.max(0.2, fin(config.halfTrack, d.halfTrack)), hw = Math.max(0.3, fin(config.halfWheelbase, d.halfWheelbase));
    const wBox = ht * 2.2, hBox = 1.3, lBox = hw * 2.4;
    this.mass[i] = m; this.invMass[i] = 1 / m; this.invIx[i] = 12 / (m * (hBox * hBox + lBox * lBox)); this.invIy[i] = 12 / (m * (wBox * wBox + lBox * lBox)); this.invIz[i] = 12 / (m * (wBox * wBox + hBox * hBox));
    this.halfTrack[i] = ht; this.halfWheelbase[i] = hw; this.mountOffsetY[i] = fin(config.mountOffsetY, d.mountOffsetY); this.restLength[i] = Math.max(0.05, fin(config.restLength, d.restLength));
    this.wheelRadius[i] = Math.max(0.05, fin(config.wheelRadius, d.wheelRadius)); this.springK[i] = Math.max(100, fin(config.springK, d.springK)); this.damperC[i] = Math.max(10, fin(config.damperC, d.damperC));
    this.antiRollK[i] = Math.max(0, fin(config.antiRollK, d.antiRollK)); this.maxDriveForce[i] = Math.max(0, fin(config.maxDriveForce, d.maxDriveForce)); this.maxBrakeForce[i] = Math.max(0, fin(config.maxBrakeForce, d.maxBrakeForce));
    this.maxSteerRad[i] = clamp(fin(config.maxSteerRad, d.maxSteerRad), 0, 1.2); this.dragCoeff[i] = Math.max(0, fin(config.dragCoeff, d.dragCoeff)); this.downforceCoeff[i] = Math.max(0, fin(config.downforceCoeff, d.downforceCoeff));
    this.gravity[i] = fin(config.gravity, d.gravity); this.driveType[i] = DRIVE_MAP[config.driveType] ?? 0;
    this.windX[i] = this._globalWindX; this.windY[i] = this._globalWindY; this.windZ[i] = this._globalWindZ; this.posY[i] = 1.0; this.quatW[i] = 1;
    this.setVehiclePose(id, config); return id;
  }
  removeVehicle(vehicleId) {
    const idx = this._idx(vehicleId);
    if (idx < 0) return false;
    const last = this._count - 1;
    if (idx !== last) {
      for (let k = 0; k < V_F32.length; k++) { const a = this[V_F32[k]]; a[idx] = a[last]; }
      this.groundedCount[idx] = this.groundedCount[last]; this.driveType[idx] = this.driveType[last];
      const dstW = idx * 4, srcW = last * 4;
      for (let w = 0; w < 4; w++) {
        for (let k = 0; k < W_F32.length; k++) { const a = this[W_F32[k]]; a[dstW + w] = a[srcW + w]; }
        this.wheelGrounded[dstW + w] = this.wheelGrounded[srcW + w]; this.wheelSurfaceId[dstW + w] = this.wheelSurfaceId[srcW + w];
      }
      const movedId = this._indexToId[last]; this._indexToId[idx] = movedId; this._idToIndex[movedId] = idx;
    }
    this._idToIndex[vehicleId] = -1; this._count--;
    return true;
  }
  setVehicleControls(vehicleId, ctrl = {}) {
    const i = this._idx(vehicleId); if (i < 0) return false;
    if (ctrl.throttle !== undefined) this.throttle[i] = clamp(fin(ctrl.throttle, 0), -1, 1);
    if (ctrl.steer !== undefined) this.steer[i] = clamp(fin(ctrl.steer, 0), -1, 1);
    if (ctrl.brake !== undefined) this.brake[i] = clamp(fin(ctrl.brake, 0), 0, 1);
    if (ctrl.handbrake !== undefined) this.handbrake[i] = clamp(fin(ctrl.handbrake, 0), 0, 1);
    return true;
  }
  setVehiclePose(vehicleId, pose = {}) {
    const i = this._idx(vehicleId); if (i < 0) return false;
    if (pose.position) { this.posX[i] = fin(pose.position[0], 0); this.posY[i] = fin(pose.position[1], 0); this.posZ[i] = fin(pose.position[2], 0); }
    if (pose.velocity) { this.velX[i] = fin(pose.velocity[0], 0); this.velY[i] = fin(pose.velocity[1], 0); this.velZ[i] = fin(pose.velocity[2], 0); this.speed[i] = Math.hypot(this.velX[i], this.velY[i], this.velZ[i]); }
    if (pose.rotation) { const rx = fin(pose.rotation[0], 0), ry = fin(pose.rotation[1], 0), rz = fin(pose.rotation[2], 0), rw = fin(pose.rotation[3], 1), l = Math.hypot(rx, ry, rz, rw) || 1; this.quatX[i] = rx / l; this.quatY[i] = ry / l; this.quatZ[i] = rz / l; this.quatW[i] = rw / l; }
    else if (pose.yaw !== undefined) { const hy = fin(pose.yaw, 0) * 0.5; this.quatX[i] = 0; this.quatY[i] = Math.sin(hy); this.quatZ[i] = 0; this.quatW[i] = Math.cos(hy); }
    if (pose.angularVelocity) { this.angVelX[i] = fin(pose.angularVelocity[0], 0); this.angVelY[i] = fin(pose.angularVelocity[1], 0); this.angVelZ[i] = fin(pose.angularVelocity[2], 0); }
    this._syncEuler(i); return true;
  }
  applyWindForce(fx, fy, fz, vehicleId = -1) {
    const wx = fin(fx, 0), wy = fin(fy, 0), wz = fin(fz, 0);
    if (vehicleId < 0) { this._globalWindX = wx; this._globalWindY = wy; this._globalWindZ = wz; for (let i = 0; i < this._count; i++) { this.windX[i] = wx; this.windY[i] = wy; this.windZ[i] = wz; } return true; }
    const i = this._idx(vehicleId); if (i < 0) return false;
    this.windX[i] = wx; this.windY[i] = wy; this.windZ[i] = wz; return true;
  }
  applyImpulseAtPoint(vehicleId, ix, iy, iz, px, py, pz) {
    const i = this._idx(vehicleId);
    if (i < 0) return false;
    const jx = fin(ix, 0), jy = fin(iy, 0), jz = fin(iz, 0), invM = this.invMass[i];
    this.velX[i] += jx * invM; this.velY[i] += jy * invM; this.velZ[i] += jz * invM;
    const dx = fin(px, this.posX[i]) - this.posX[i], dy = fin(py, this.posY[i]) - this.posY[i], dz = fin(pz, this.posZ[i]) - this.posZ[i];
    const tx = dy * jz - dz * jy, ty = dz * jx - dx * jz, tz = dx * jy - dy * jx, b = this._quatBasis(this.quatX[i], this.quatY[i], this.quatZ[i], this.quatW[i]);
    const lx = (tx * b[0] + ty * b[1] + tz * b[2]) * this.invIx[i], ly = (tx * b[3] + ty * b[4] + tz * b[5]) * this.invIy[i], lz = (tx * b[6] + ty * b[7] + tz * b[8]) * this.invIz[i];
    this.angVelX[i] += b[0] * lx + b[3] * ly + b[6] * lz; this.angVelY[i] += b[1] * lx + b[4] * ly + b[7] * lz; this.angVelZ[i] += b[2] * lx + b[5] * ly + b[8] * lz;
    this.speed[i] = Math.hypot(this.velX[i], this.velY[i], this.velZ[i]);
    return true;
  }
  applyExplosionShockwave(ox, oy, oz, radius, peakImpulse) {
    const r = fin(radius, 0), peak = fin(peakImpulse, 0);
    if (r <= 1e-6 || peak === 0) return 0;
    const cx = fin(ox, 0), cy = fin(oy, 0), cz = fin(oz, 0);
    let hit = 0;
    for (let i = 0; i < this._count; i++) {
      const dx = this.posX[i] - cx, dy = this.posY[i] - cy, dz = this.posZ[i] - cz, dist = Math.hypot(dx, dy, dz);
      if (dist >= r) continue;
      let ux = 0, uy = 1, uz = 0;
      if (dist > 1e-4) { ux = dx / dist; uy = dy / dist + 0.35; uz = dz / dist; const il = 1 / Math.hypot(ux, uy, uz); ux *= il; uy *= il; uz *= il; }
      const imp = peak * (1 - dist / r);
      this.applyImpulseAtPoint(this._indexToId[i], ux * imp, uy * imp, uz * imp, this.posX[i], this.posY[i] - 0.15, this.posZ[i]);
      hit++;
    }
    return hit;
  }

  stepVehicles(dt) {
    const clampedDt = clamp(fin(dt, 0), 0, 0.05), count = this._count;
    if (clampedDt <= 0 || count === 0) return count;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const steps = Math.max(1, Math.ceil(clampedDt / this._maxSubstepDt)), subDt = clampedDt / steps;
    const profiles = FT_VEHICLE_SURFACE_PROFILES, wFn = this._wFn, wComp = this._wComp, wSurf = this._wSurf, wGrd = this._wGrd;
    const wRmx = this._wRmx, wRmy = this._wRmy, wRmz = this._wRmz, wNx = this._wNx, wNy = this._wNy, wNz = this._wNz;
    for (let i = 0; i < count; i++) {
      let px = this.posX[i], py = this.posY[i], pz = this.posZ[i], vx = this.velX[i], vy = this.velY[i], vz = this.velZ[i];
      let qx = this.quatX[i], qy = this.quatY[i], qz = this.quatZ[i], qw = this.quatW[i], wx = this.angVelX[i], wy = this.angVelY[i], wz = this.angVelZ[i];
      let airTime = this.airborneTime[i], lShock = this.landingShock[i], grounded = 0, dustMax = 0, dustSum = 0;
      const mass = this.mass[i], invM = this.invMass[i], invIx = this.invIx[i], invIy = this.invIy[i], invIz = this.invIz[i];
      const ht = this.halfTrack[i], hw = this.halfWheelbase[i], mOffY = this.mountOffsetY[i], restL = this.restLength[i], wRad = this.wheelRadius[i], maxReach = restL + wRad;
      const spK = this.springK[i], dmC = this.damperC[i], arK = this.antiRollK[i], maxDrv = this.maxDriveForce[i], maxBrk = this.maxBrakeForce[i];
      const steerRad = this.steer[i] * this.maxSteerRad[i], cs = Math.cos(steerRad), sn = Math.sin(steerRad);
      const thr = this.throttle[i], brk = this.brake[i], hb = this.handbrake[i], dType = this.driveType[i], dragC = this.dragCoeff[i], downC = this.downforceCoeff[i], grav = this.gravity[i];
      const wndX = this.windX[i], wndY = this.windY[i], wndZ = this.windZ[i], wndSq = wndX * wndX + wndY * wndY + wndZ * wndZ, wBase = i * 4, stopCap = (mass * 0.25) / subDt;
      for (let s = 0; s < steps; s++) {
        const b = this._quatBasis(qx, qy, qz, qw);
        const rx = b[0], ry = b[1], rz = b[2], ux = b[3], uy = b[4], uz = b[5], bx = b[6], by = b[7], bz = b[8], fx = -bx, fy = -by, fz = -bz;
        lShock = lShock > subDt * 1.8 ? lShock - subDt * 1.8 : 0; grounded = 0; dustMax = 0; dustSum = 0; let avgGy = 0;
        for (let w = 0; w < 4; w++) {
          const wi = wBase + w, lx = WX_SIGN[w] * ht, lz = WZ_SIGN[w] * hw;
          const rmx = rx * lx + ux * mOffY + bx * lz, rmy = ry * lx + uy * mOffY + by * lz, rmz = rz * lx + uz * mOffY + bz * lz;
          wRmx[w] = rmx; wRmy[w] = rmy; wRmz[w] = rmz;
          const gy = this._sampleGround(px + rmx, pz + rmz, w), nx = wNx[w], ny = wNy[w], nz = wNz[w];
          this.wheelSurfaceId[wi] = wSurf[w]; this.wheelHitY[wi] = gy; avgGy += gy * 0.25;
          const upDotN = ux * nx + uy * ny + uz * nz, dist = ((py + rmy - gy) * ny) / (upDotN > 0.35 ? upDotN : 0.35);
          const prevComp = this.wheelCompression[wi], prevGrd = this.wheelGrounded[wi]; this.wheelPrevCompression[wi] = prevComp;
          if (upDotN > 0.25 && dist <= maxReach) {
            const rawComp = maxReach - dist, comp = clamp(rawComp, 0, restL);
            const vAlong = (vx + wy * rmz - wz * rmy) * ux + (vy + wz * rmx - wx * rmz) * uy + (vz + wx * rmy - wy * rmx) * uz;
            const dComp = clamp(prevGrd ? 0.5 * ((comp - prevComp) / subDt - vAlong) : -vAlong, -18, 18);
            const fn = spK * comp + dmC * dComp + (rawComp > restL ? (rawComp - restL) * spK * 4.5 + (dComp > 0 ? dComp * dmC * 1.5 : 0) : 0);
            wFn[w] = fn > 0 ? fn : 0; wComp[w] = comp; wGrd[w] = 1; grounded++;
          } else { wFn[w] = 0; wComp[w] = 0; wGrd[w] = 0; this.wheelSlipAngle[wi] = 0; this.wheelDust[wi] = 0; }
          this.wheelCompression[wi] = wComp[w]; this.wheelGrounded[wi] = wGrd[w];
        }
        const arF = (wComp[0] - wComp[1]) * arK, arR = (wComp[2] - wComp[3]) * arK;
        if (wGrd[0]) wFn[0] = Math.max(0, wFn[0] + arF); if (wGrd[1]) wFn[1] = Math.max(0, wFn[1] - arF);
        if (wGrd[2]) wFn[2] = Math.max(0, wFn[2] + arR); if (wGrd[3]) wFn[3] = Math.max(0, wFn[3] - arR);
        if (grounded === 0) airTime += subDt;
        else { if (airTime > 0.08) lShock = Math.max(lShock, clamp(Math.abs(vy) / 10, 0, 1)); airTime = 0; }
        const vSq = vx * vx + vy * vy + vz * vz, aero = dragC * 2.5 * Math.sqrt(vSq), df = downC * vSq;
        let totFx = wndX - aero * vx - df * ux, totFy = -mass * grav + wndY - aero * vy - df * uy, totFz = wndZ - aero * vz - df * uz, totTx = 0, totTy = 0, totTz = 0;
        for (let w = 0; w < 4; w++) {
          if (!wGrd[w]) continue;
          const wi = wBase + w, fn = wFn[w], nx = wNx[w], ny = wNy[w], nz = wNz[w], rmx = wRmx[w], rmy = wRmy[w], rmz = wRmz[w];
          const sFx = nx * fn, sFy = ny * fn, sFz = nz * fn;
          totFx += sFx; totFy += sFy; totFz += sFz; totTx += rmy * sFz - rmz * sFy; totTy += rmz * sFx - rmx * sFz; totTz += rmx * sFy - rmy * sFx;
          let wfx = w < 2 ? fx * cs + rx * sn : fx, wfy = w < 2 ? fy * cs + ry * sn : fy, wfz = w < 2 ? fz * cs + rz * sn : fz;
          const dN = wfx * nx + wfy * ny + wfz * nz; wfx -= dN * nx; wfy -= dN * ny; wfz -= dN * nz;
          const wfl = Math.hypot(wfx, wfy, wfz) || 1; wfx /= wfl; wfy /= wfl; wfz /= wfl;
          let wrx = wfy * nz - wfz * ny, wry = wfz * nx - wfx * nz, wrz = wfx * ny - wfy * nx;
          const wrl = Math.hypot(wrx, wry, wrz) || 1; wrx /= wrl; wry /= wrl; wrz /= wrl;
          const ext = maxReach - wComp[w], extT = ext * 0.45, rcx = rmx - ux * ext, rcy = rmy - uy * ext, rcz = rmz - uz * ext;
          const rtx = rmx - ux * extT, rty = rmy - uy * extT, rtz = rmz - uz * extT;
          const vcx = vx + wy * rcz - wz * rcy, vcy = vy + wz * rcx - wx * rcz, vcz = vz + wx * rcy - wy * rcx;
          const vLong = vcx * wfx + vcy * wfy + vcz * wfz, vLat = vcx * wrx + vcy * wry + vcz * wrz;
          const slip = (vLong * vLong + vLat * vLat > 0.01) ? Math.atan2(vLat, Math.max(1, Math.abs(vLong))) : 0;
          const surf = profiles[wSurf[w]], latGrip = surf.lateralGrip * (w >= 2 && hb > 0 ? 1 - clamp(0.62 * surf.driftSlipFactor, 0.35, 0.85) * hb : 1);
          let fLat = clamp(-fn * latGrip * Math.sin(1.35 * Math.atan((7.0 / surf.driftSlipFactor) * slip)) * Math.min(1, Math.abs(vLat) / 0.35), -Math.abs(vLat) * stopCap, Math.abs(vLat) * stopCap);
          const fDrv = thr * maxDrv * (dType === 0 ? 0.25 : (dType === 1 ? (w >= 2 ? 0.5 : 0) : (w < 2 ? 0.5 : 0)));
          const bMag = brk * maxBrk * 0.25 + (w >= 2 ? Math.min(hb * maxBrk * 0.25, fn * surf.grip * 0.65) : 0), resCap = bMag + fn * surf.rollingDrag;
          let fLong = Math.abs(vLong) > 0.02 ? fDrv - Math.sign(vLong) * Math.min(resCap, Math.abs(vLong) * stopCap) : (bMag > 0 && Math.abs(fDrv) <= bMag ? 0 : fDrv) - vLong * Math.min(resCap * 20, stopCap);
          const maxT = fn * surf.grip * 1.15, m2 = fLong * fLong + fLat * fLat;
          if (m2 > maxT * maxT && m2 > 1e-12) { const sc = maxT / Math.sqrt(m2); fLong *= sc; fLat *= sc; }
          const tFx = wfx * fLong + wrx * fLat, tFy = wfy * fLong + wry * fLat, tFz = wfz * fLong + wrz * fLat;
          totFx += tFx; totFy += tFy; totFz += tFz; totTx += rty * tFz - rtz * tFy; totTy += rtz * tFx - rtx * tFz; totTz += rtx * tFy - rty * tFx;
          this.wheelSlipAngle[wi] = slip;
          const wDust = clamp(surf.dustFactor * Math.min(1, Math.hypot(vLong, vLat) / 22) * (0.35 + Math.min(1.5, Math.abs(slip) * 2.2)), 0, 1);
          this.wheelDust[wi] = wDust; dustSum += wDust; if (wDust > dustMax) dustMax = wDust;
        }
        vx += totFx * invM * subDt; vy += totFy * invM * subDt; vz += totFz * invM * subDt;
        const alx = (totTx * rx + totTy * ry + totTz * rz) * invIx, aly = (totTx * ux + totTy * uy + totTz * uz) * invIy, alz = (totTx * bx + totTy * by + totTz * bz) * invIz, aDamp = 1 - 0.65 * subDt;
        wx = (wx + (rx * alx + ux * aly + bx * alz) * subDt) * aDamp; wy = (wy + (ry * alx + uy * aly + by * alz) * subDt) * aDamp; wz = (wz + (rz * alx + uz * aly + bz * alz) * subDt) * aDamp;
        if (grounded >= 3 && Math.abs(thr) < 1e-4 && wndSq < 1e-4 && (vx * vx + vy * vy + vz * vz) < 1e-4 && (wx * wx + wy * wy + wz * wz) < 1e-4 && (totFx * totFx + totFy * totFy + totFz * totFz) < mass * mass * 0.0225) {
          vx = Math.abs(vx) < 2e-4 ? 0 : vx * 0.5; vy = Math.abs(vy) < 2e-4 ? 0 : vy * 0.5; vz = Math.abs(vz) < 2e-4 ? 0 : vz * 0.5;
          wx = Math.abs(wx) < 2e-4 ? 0 : wx * 0.5; wy = Math.abs(wy) < 2e-4 ? 0 : wy * 0.5; wz = Math.abs(wz) < 2e-4 ? 0 : wz * 0.5;
        }
        px += vx * subDt; py += vy * subDt; pz += vz * subDt;
        const minY = avgGy + Math.max(0.25, wRad * 0.75 - mOffY);
        if (py < minY) { py = minY; if (vy < 0) vy *= -0.15; }
        const hs = 0.5 * subDt, nqx = qx + hs * (wx * qw + wy * qz - wz * qy), nqy = qy + hs * (-wx * qz + wy * qw + wz * qx);
        const nqz = qz + hs * (wx * qy - wy * qx + wz * qw), nqw = qw + hs * (-wx * qx - wy * qy - wz * qz), ql = Math.hypot(nqx, nqy, nqz, nqw) || 1;
        qx = nqx / ql; qy = nqy / ql; qz = nqz / ql; qw = nqw / ql;
      }
      this.posX[i] = px; this.posY[i] = py; this.posZ[i] = pz; this.velX[i] = vx; this.velY[i] = vy; this.velZ[i] = vz;
      this.quatX[i] = qx; this.quatY[i] = qy; this.quatZ[i] = qz; this.quatW[i] = qw; this.angVelX[i] = wx; this.angVelY[i] = wy; this.angVelZ[i] = wz;
      this.airborneTime[i] = airTime; this.landingShock[i] = lShock; this.groundedCount[i] = grounded; this.speed[i] = Math.hypot(vx, vy, vz);
      this.dustIntensity[i] = grounded > 0 ? clamp(dustMax * 0.65 + (dustSum / grounded) * 0.35, 0, 1) : 0;
      const b = this._quatBasis(qx, qy, qz, qw), vFwd = -(vx * b[6] + vy * b[7] + vz * b[8]), vRgt = vx * b[0] + vy * b[1] + vz * b[2];
      this.slipAngle[i] = (vFwd * vFwd + vRgt * vRgt > 0.25) ? Math.atan2(vRgt, Math.max(1, Math.abs(vFwd))) : 0;
      this.pitchRad[i] = Math.asin(clamp(-b[7], -1, 1)); this.rollRad[i] = Math.atan2(-b[1], b[4]); this.yawRad[i] = Math.atan2(b[6], b[8]);
    }
    this._totalSteps++; this._totalSubsteps += steps; this._lastStepMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return count;
  }

  getVehicleState(vehicleId, out) {
    const i = this._idx(vehicleId);
    if (i < 0) return null;
    const o = out || {}, p = o.position || (o.position = [0, 0, 0]), v = o.velocity || (o.velocity = [0, 0, 0]), r = o.rotation || (o.rotation = [0, 0, 0, 1]), a = o.angularVelocity || (o.angularVelocity = [0, 0, 0]);
    p[0] = this.posX[i]; p[1] = this.posY[i]; p[2] = this.posZ[i]; v[0] = this.velX[i]; v[1] = this.velY[i]; v[2] = this.velZ[i];
    r[0] = this.quatX[i]; r[1] = this.quatY[i]; r[2] = this.quatZ[i]; r[3] = this.quatW[i]; a[0] = this.angVelX[i]; a[1] = this.angVelY[i]; a[2] = this.angVelZ[i];
    o.id = vehicleId; o.speed = this.speed[i]; o.slipAngle = this.slipAngle[i]; o.dustIntensity = this.dustIntensity[i]; o.landingShock = this.landingShock[i];
    o.airborneTime = this.airborneTime[i]; o.pitchRad = this.pitchRad[i]; o.rollRad = this.rollRad[i]; o.yawRad = this.yawRad[i]; o.groundedCount = this.groundedCount[i];
    return o;
  }
  getWheelState(vehicleId, wheelIndex, out) {
    const i = this._idx(vehicleId);
    if (i < 0 || wheelIndex < 0 || wheelIndex > 3) return null;
    const wi = i * 4 + (wheelIndex | 0), o = out || {};
    o.compression = this.wheelCompression[wi]; o.grounded = this.wheelGrounded[wi] !== 0; o.slipAngle = this.wheelSlipAngle[wi];
    o.dustIntensity = this.wheelDust[wi]; o.surfaceId = this.wheelSurfaceId[wi]; o.hitY = this.wheelHitY[wi];
    return o;
  }
  applyOriginShift(dx, dy, dz) {
    const sx = fin(dx, 0), sy = fin(dy, 0), sz = fin(dz, 0);
    for (let i = 0; i < this._count; i++) { this.posX[i] += sx; this.posY[i] += sy; this.posZ[i] += sz; }
    for (let wi = 0; wi < this._count * 4; wi++) this.wheelHitY[wi] += sy;
  }
  getDiagnostics() { return { activeCount: this._count, capacity: this._cap, totalSteps: this._totalSteps, totalSubsteps: this._totalSubsteps, lastStepMs: this._lastStepMs, globalWind: [this._globalWindX, this._globalWindY, this._globalWindZ] }; }
  dispose() { this._count = 0; this._idToIndex.fill(-1); this._globalWindX = 0; this._globalWindY = 0; this._globalWindZ = 0; this._totalSteps = 0; this._totalSubsteps = 0; this._lastStepMs = 0; }
}

export function createFtVehicleSuspensionSystem(options = {}) { return new FtVehicleSuspensionSystem(options); }
