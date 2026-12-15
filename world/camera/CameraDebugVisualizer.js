// CameraDebugVisualizer.js — 标准化摄影机实时调试可视化钩子（FTEngine v0.5.1.0 · Phase M2 · <= 240L）。
// 职责：
//   1. 原生承接 FT Statistics UE 风格调试指令契约：cam.DebugSphere 0|1、cam.LockOnDebug 0|1、cam.DitherDebug 0|1；
//   2. 零硬耦合渲染：无 Three.js 环境返回纯只读调试快照（Node 单测可用）；传入 THREE + scene 即可实时绘制物理外球体、4.1 安全点 P_safe、3 号理想支点与 1-2 锁怪连线；
//   3. 4 轮创建/销毁严格 dispose 全部几何体与材质（显存 +0/+0）。

export const CAMERA_DEBUG_COMMANDS = Object.freeze({
  DEBUG_SPHERE: 'cam.DebugSphere',
  LOCK_ON_DEBUG: 'cam.LockOnDebug',
  DITHER_DEBUG: 'cam.DitherDebug',
});

export function createCameraDebugVisualizer({ THREE = null, scene = null } = {}) {
  const flags = {
    debugSphere: false,
    lockOnDebug: false,
    ditherDebug: false,
  };

  let rootGroup = null;
  let sphereMesh = null;
  let safePointMesh = null;
  let idealPointMesh = null;
  let armLine = null;
  let lockLine = null;
  let ownedGeos = [];
  let ownedMats = [];
  let disposed = false;

  const lastSnapshot = {
    debugSphere: false,
    lockOnDebug: false,
    ditherDebug: false,
    sphereRadius: 0.25,
    sphereCenter: [0, 0, 0],
    safePoint: [0, 0, 0],
    idealPoint: [0, 0, 0],
    lockOnActive: false,
    lockOnLineStart: [0, 0, 0],
    lockOnLineEnd: [0, 0, 0],
    ditherHighlightedIds: [],
  };

  function ensureThreeObjects() {
    if (rootGroup || !THREE || !scene || disposed) return;
    rootGroup = new THREE.Group();
    rootGroup.name = 'FTCameraDebugVisualizer';

    const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true, transparent: true, opacity: 0.16, depthWrite: false });
    sphereMesh = new THREE.Mesh(sphereGeo, sphereMat);
    rootGroup.add(sphereMesh);

    const safeGeo = new THREE.SphereGeometry(0.11, 10, 8);
    const safeMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    safePointMesh = new THREE.Mesh(safeGeo, safeMat);
    rootGroup.add(safePointMesh);

    const idealGeo = new THREE.SphereGeometry(0.11, 10, 8);
    const idealMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, transparent: true, opacity: 0.25, depthWrite: false });
    idealPointMesh = new THREE.Mesh(idealGeo, idealMat);
    rootGroup.add(idealPointMesh);

    const armGeo = new THREE.BufferGeometry();
    armGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const armMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    armLine = new THREE.Line(armGeo, armMat);
    rootGroup.add(armLine);

    const lockGeo = new THREE.BufferGeometry();
    lockGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const lockMat = new THREE.LineBasicMaterial({ color: 0xf43f5e });
    lockLine = new THREE.Line(lockGeo, lockMat);
    rootGroup.add(lockLine);

    ownedGeos = [sphereGeo, safeGeo, idealGeo, armGeo, lockGeo];
    ownedMats = [sphereMat, safeMat, idealMat, armMat, lockMat];
    scene.add(rootGroup);
  }

  /**
   * 执行 UE 风格调试指令（如 "cam.DebugSphere 1" / "cam.LockOnDebug 1" / "cam.DitherDebug 0"）。
   */
  function executeCommand(commandString) {
    const parts = String(commandString || '').trim().split(/\s+/);
    const cmd = parts[0];
    const enabled = parts[1] === undefined ? true : parts[1] !== '0' && parts[1] !== 'false';
    if (cmd === CAMERA_DEBUG_COMMANDS.DEBUG_SPHERE) {
      flags.debugSphere = enabled;
      return { handled: true, command: cmd, enabled };
    }
    if (cmd === CAMERA_DEBUG_COMMANDS.LOCK_ON_DEBUG) {
      flags.lockOnDebug = enabled;
      return { handled: true, command: cmd, enabled };
    }
    if (cmd === CAMERA_DEBUG_COMMANDS.DITHER_DEBUG) {
      flags.ditherDebug = enabled;
      return { handled: true, command: cmd, enabled };
    }
    return { handled: false, command: cmd, enabled: false };
  }

  function setFlags({ debugSphere, lockOnDebug, ditherDebug } = {}) {
    if (typeof debugSphere === 'boolean') flags.debugSphere = debugSphere;
    if (typeof lockOnDebug === 'boolean') flags.lockOnDebug = lockOnDebug;
    if (typeof ditherDebug === 'boolean') flags.ditherDebug = ditherDebug;
    return { ...flags };
  }

  function syncFromRigState(rigDebugState, ditherHighlightMaterialsById = null) {
    if (disposed || !rigDebugState) return lastSnapshot;
    const anyOn = flags.debugSphere || flags.lockOnDebug || flags.ditherDebug;
    if (anyOn && THREE && scene) ensureThreeObjects();

    const cam = rigDebugState.cameraPosition;
    const piv = rigDebugState.pivotPosition;
    const safePt = rigDebugState.safePoint;
    const idealPt = rigDebugState.idealPoint;
    const targetPt = rigDebugState.lockOnTargetPoint;
    const r = rigDebugState.sphereRadius || 0.25;

    lastSnapshot.debugSphere = flags.debugSphere;
    lastSnapshot.lockOnDebug = flags.lockOnDebug;
    lastSnapshot.ditherDebug = flags.ditherDebug;
    lastSnapshot.sphereRadius = r;
    lastSnapshot.sphereCenter[0] = cam.x; lastSnapshot.sphereCenter[1] = cam.y; lastSnapshot.sphereCenter[2] = cam.z;
    lastSnapshot.safePoint[0] = safePt.x; lastSnapshot.safePoint[1] = safePt.y; lastSnapshot.safePoint[2] = safePt.z;
    lastSnapshot.idealPoint[0] = idealPt.x; lastSnapshot.idealPoint[1] = idealPt.y; lastSnapshot.idealPoint[2] = idealPt.z;
    lastSnapshot.lockOnActive = Boolean(rigDebugState.lockOnActive);
    lastSnapshot.lockOnLineStart[0] = piv.x; lastSnapshot.lockOnLineStart[1] = piv.y; lastSnapshot.lockOnLineStart[2] = piv.z;
    if (targetPt) {
      lastSnapshot.lockOnLineEnd[0] = targetPt.x; lastSnapshot.lockOnLineEnd[1] = targetPt.y; lastSnapshot.lockOnLineEnd[2] = targetPt.z;
    }

    lastSnapshot.ditherHighlightedIds.length = 0;
    const activeDither = rigDebugState.activeDitherEntities || [];
    for (let i = 0; i < activeDither.length; i += 1) {
      lastSnapshot.ditherHighlightedIds.push(activeDither[i].id);
    }

    if (rootGroup) {
      rootGroup.visible = anyOn;
      sphereMesh.visible = flags.debugSphere;
      safePointMesh.visible = flags.debugSphere;
      idealPointMesh.visible = flags.debugSphere;
      armLine.visible = flags.debugSphere;
      lockLine.visible = flags.lockOnDebug && Boolean(rigDebugState.lockOnActive && targetPt);

      if (flags.debugSphere) {
        sphereMesh.position.set(cam.x, cam.y, cam.z);
        sphereMesh.scale.setScalar(r);
        safePointMesh.position.set(safePt.x, safePt.y, safePt.z);
        idealPointMesh.position.set(idealPt.x, idealPt.y, idealPt.z);
        const armArr = armLine.geometry.attributes.position.array;
        armArr[0] = piv.x; armArr[1] = piv.y; armArr[2] = piv.z;
        armArr[3] = idealPt.x; armArr[4] = idealPt.y; armArr[5] = idealPt.z;
        armLine.geometry.attributes.position.needsUpdate = true;
      }
      if (lockLine.visible) {
        const lockArr = lockLine.geometry.attributes.position.array;
        lockArr[0] = piv.x; lockArr[1] = piv.y; lockArr[2] = piv.z;
        lockArr[3] = targetPt.x; lockArr[4] = targetPt.y; lockArr[5] = targetPt.z;
        lockLine.geometry.attributes.position.needsUpdate = true;
      }
    }

    if (ditherHighlightMaterialsById && typeof ditherHighlightMaterialsById.forEach === 'function') {
      ditherHighlightMaterialsById.forEach((mat, id) => {
        if (!mat || !mat.emissive) return;
        const isDithered = flags.ditherDebug && lastSnapshot.ditherHighlightedIds.includes(id);
        mat.emissive.setHex(isDithered ? 0xf59e0b : 0x000000);
        if ('emissiveIntensity' in mat) mat.emissiveIntensity = isDithered ? 0.55 : 0.0;
      });
    }
    return lastSnapshot;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (rootGroup && scene && typeof scene.remove === 'function') {
      scene.remove(rootGroup);
    }
    for (let i = 0; i < ownedGeos.length; i += 1) ownedGeos[i].dispose();
    for (let i = 0; i < ownedMats.length; i += 1) ownedMats[i].dispose();
    ownedGeos = [];
    ownedMats = [];
    rootGroup = null;
  }

  return {
    get flags() { return { ...flags }; },
    executeCommand,
    setFlags,
    syncFromRigState,
    getSnapshot: () => lastSnapshot,
    dispose,
  };
}
