// CharacterGroundingAndSockets.js — NPC/角色统一贴地辅助函数与武器手心挂点局部校准约定。
// 职责：
//   1. groundObjectToFloorY(object3D, floorY, options)：精确按世界包围盒底面（或纯数据脚底偏移）贴合地面，幂等无漂移，根治 NPC/道具悬空与陷地。
//   2. 提供对齐 BoxSouls 与 Synty 50/71 骨骨骼的左右手武器手心挂点查找与局部位置/旋转校准约定。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';

export const HAND_SOCKET_BONE_CANDIDATES = Object.freeze({
  right: Object.freeze([
    'Hand_R',
    'RightHand',
    'mixamorigRightHand',
    'Bip01_R_Hand',
    'WeaponSocket_R',
    'R_Hand',
  ]),
  left: Object.freeze([
    'Hand_L',
    'LeftHand',
    'mixamorigLeftHand',
    'Bip01_L_Hand',
    'WeaponSocket_L',
    'L_Hand',
  ]),
});

/**
 * 手心局部坐标系校准预设：
 *   +Y 沿武器握把指向刀尖/枪口，+Z 朝向手背外侧，+X 指向虎口。
 */
export const HAND_SOCKET_CALIBRATION_PRESETS = Object.freeze({
  melee_one_hand: Object.freeze({
    right: Object.freeze({
      position: Object.freeze({ x: 0.02, y: 0.08, z: 0.02 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
    left: Object.freeze({
      position: Object.freeze({ x: -0.02, y: 0.08, z: 0.02 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
  }),
  melee_two_hand: Object.freeze({
    right: Object.freeze({
      position: Object.freeze({ x: 0.025, y: 0.09, z: 0.025 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0.08, z: 0 }),
    }),
    left: Object.freeze({
      position: Object.freeze({ x: -0.025, y: 0.09, z: 0.025 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: -0.08, z: 0 }),
    }),
  }),
  shield: Object.freeze({
    right: Object.freeze({
      position: Object.freeze({ x: 0.05, y: 0.02, z: 0.06 }),
      rotationEuler: Object.freeze({ x: 0, y: Math.PI * 0.5, z: 0 }),
    }),
    left: Object.freeze({
      position: Object.freeze({ x: -0.05, y: 0.02, z: 0.06 }),
      rotationEuler: Object.freeze({ x: 0, y: -Math.PI * 0.5, z: 0 }),
    }),
  }),
  firearm: Object.freeze({
    right: Object.freeze({
      position: Object.freeze({ x: 0.015, y: 0.07, z: 0.035 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
    left: Object.freeze({
      position: Object.freeze({ x: -0.015, y: 0.07, z: 0.035 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
  }),
  // 对齐 SharedAssets/reports/gameworld-rig-weapon-and-souls-anims-audit.md（<0.5mm Synty 50 骨精准入掌校准）
  synty_50bone_melee: Object.freeze({
    right: Object.freeze({
      position: Object.freeze({ x: -0.068, y: 0.026, z: -0.063 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
    left: Object.freeze({
      position: Object.freeze({ x: 0.067, y: -0.024, z: 0.089 }),
      rotationEuler: Object.freeze({ x: Math.PI * 0.5, y: 0, z: 0 }),
    }),
  }),
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 估算任意 Object3D（真实 Three.js 对象或纯数据 Mock 对象）的当前世界底面 minY。
 */
function measureObjectWorldMinY(object3D, options = {}) {
  const backendAdapter = resolveSystemsBackendAdapter(options.backendAdapter || options.threeNamespace);

  if (typeof object3D.updateMatrixWorld === 'function') {
    object3D.updateMatrixWorld(true);
  }

  // 1. 优先通过跨框架后端驱动精确求世界包围盒
  if (backendAdapter && typeof backendAdapter.computeObjectWorldBox === 'function') {
    const box = backendAdapter.computeObjectWorldBox(object3D);
    if (box && !box.isEmpty && Number.isFinite(box.min?.y)) {
      return box.min.y;
    }
  }

  // 2. 若调用方显式给出模型局部脚底偏移 footOffsetY（相对于 object3D.position.y）
  if (Number.isFinite(options.footOffsetY)) {
    const posY = sanitizeFinite(object3D.position?.y, 0);
    const scaleY = sanitizeFinite(object3D.scale?.y, 1);
    return posY + Number(options.footOffsetY) * scaleY;
  }

  // 3. 若对象自身缓存了 boundingMinY 或 geometry.boundingBox
  if (Number.isFinite(object3D.boundingMinY)) {
    const posY = sanitizeFinite(object3D.position?.y, 0);
    const scaleY = sanitizeFinite(object3D.scale?.y, 1);
    return posY + object3D.boundingMinY * scaleY;
  }

  // 4. 遍历纯数据节点树（支持单元测试 MockObject3D 与轻量几何体树）
  let minY = Infinity;
  const stack = [{ node: object3D, worldY: 0, scaleY: 1 }];
  while (stack.length > 0) {
    const { node, worldY, scaleY } = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const nodePosY = sanitizeFinite(node.position?.y, 0);
    const nodeScaleY = sanitizeFinite(node.scale?.y, 1);
    const curWorldY = worldY + nodePosY * scaleY;
    const curScaleY = scaleY * nodeScaleY;

    if (node.geometry?.boundingBox && Number.isFinite(node.geometry.boundingBox.min?.y)) {
      minY = Math.min(minY, curWorldY + node.geometry.boundingBox.min.y * curScaleY);
    } else if (Number.isFinite(node.localMinY)) {
      minY = Math.min(minY, curWorldY + node.localMinY * curScaleY);
    }

    const children = Array.isArray(node.children) ? node.children : [];
    for (let i = 0; i < children.length; i += 1) {
      stack.push({ node: children[i], worldY: curWorldY, scaleY: curScaleY });
    }
  }

  if (Number.isFinite(minY)) {
    return minY;
  }

  return sanitizeFinite(object3D.position?.y, 0);
}

/**
 * 将角色/NPC/道具对象的视觉底面精确贴齐目标地面高度 floorY（幂等无漂移，杜绝 NPC 悬空或陷地）。
 * @param {object} object3D - Three.js Object3D 或带 position 的纯数据场景节点。
 * @param {number} floorY - 目标脚下地面世界高度（米）。
 * @param {{ threeNamespace?: object, sinkBiasMeters?: number, footOffsetY?: number }} [options] - 可选参数。
 * @returns {{ appliedDeltaY: number, previousMinY: number, groundedMinY: number, positionY: number }} 贴地结果。
 */
export function groundObjectToFloorY(object3D, floorY = 0, options = {}) {
  if (!object3D || typeof object3D !== 'object' || !object3D.position) {
    throw new Error('groundObjectToFloorY 需要传入包含 position 属性的合法对象');
  }

  const targetFloorY = sanitizeFinite(floorY, 0);
  const sinkBiasMeters = sanitizeFinite(options.sinkBiasMeters, 0);
  const previousMinY = measureObjectWorldMinY(object3D, options);
  const desiredMinY = targetFloorY - sinkBiasMeters;
  const appliedDeltaY = desiredMinY - previousMinY;

  if (Math.abs(appliedDeltaY) > 1e-6) {
    object3D.position.y = sanitizeFinite(object3D.position.y, 0) + appliedDeltaY;
    if (typeof object3D.updateMatrixWorld === 'function') {
      object3D.updateMatrixWorld(true);
    }
  }

  return {
    appliedDeltaY: Number(appliedDeltaY.toFixed(6)),
    previousMinY: Number(previousMinY.toFixed(6)),
    groundedMinY: Number(desiredMinY.toFixed(6)),
    positionY: Number(sanitizeFinite(object3D.position.y, 0).toFixed(6)),
  };
}

/**
 * 在角色骨骼层级中查找左/右手武器挂点骨骼节点（兼容 Synty 50/71 骨、Mixamo 与 BoxSouls 命名）。
 * @param {object} rootObject - 角色根节点。
 * @param {'right' | 'left'} [handSide='right'] - 左右手侧。
 * @param {string[]} [extraCandidates] - 可选额外候选骨名。
 * @returns {object | null} 命中的骨骼节点或 null。
 */
export function findHandSocketBone(rootObject, handSide = 'right', extraCandidates = []) {
  if (!rootObject || typeof rootObject !== 'object') return null;
  const sideKey = handSide === 'left' ? 'left' : 'right';
  const candidates = [...(Array.isArray(extraCandidates) ? extraCandidates : []), ...HAND_SOCKET_BONE_CANDIDATES[sideKey]];
  const lowerCandidates = candidates.map((name) => String(name).toLowerCase());

  const nodesByLowerName = new Map();
  const stack = [rootObject];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    const rawName = String(cur.name || '').trim();
    if (rawName) {
      const lower = rawName.toLowerCase();
      if (!nodesByLowerName.has(lower)) {
        nodesByLowerName.set(lower, cur);
      }
    }
    const children = Array.isArray(cur.children) ? cur.children : [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }

  for (const cand of lowerCandidates) {
    if (nodesByLowerName.has(cand)) {
      return nodesByLowerName.get(cand);
    }
  }
  return null;
}

/**
 * 获取标准化手心挂点局部校准参数（位置 + 欧拉角）。
 * @param {'right' | 'left'} [handSide='right'] - 左右手侧。
 * @param {'melee_one_hand' | 'melee_two_hand' | 'shield' | 'firearm'} [weaponCategory='melee_one_hand'] - 武器类别。
 * @returns {{ handSide: string, weaponCategory: string, position: { x: number, y: number, z: number }, rotationEuler: { x: number, y: number, z: number } }}
 */
export function resolveHandSocketCalibration(handSide = 'right', weaponCategory = 'melee_one_hand') {
  const sideKey = handSide === 'left' ? 'left' : 'right';
  const categoryKey = HAND_SOCKET_CALIBRATION_PRESETS[weaponCategory]
    ? weaponCategory
    : 'melee_one_hand';
  const preset = HAND_SOCKET_CALIBRATION_PRESETS[categoryKey][sideKey];
  return {
    handSide: sideKey,
    weaponCategory: categoryKey,
    position: { ...preset.position },
    rotationEuler: { ...preset.rotationEuler },
  };
}

/**
 * 将武器对象按标准手心校准偏移挂载至角色手部骨骼。
 * @param {object} rootObject - 角色根节点。
 * @param {object} weaponObject - 武器 Object3D。
 * @param {{ handSide?: 'right' | 'left', weaponCategory?: string, positionOffset?: object, rotationEuler?: object }} [options]
 * @returns {{ attached: boolean, boneName: string | null, calibration: object }}
 */
export function attachWeaponToHandSocket(rootObject, weaponObject, options = {}) {
  const calibration = resolveHandSocketCalibration(options.handSide, options.weaponCategory);
  if (!rootObject || !weaponObject) {
    return { attached: false, boneName: null, calibration };
  }
  const handBone = findHandSocketBone(rootObject, calibration.handSide, options.extraBoneCandidates);
  if (!handBone || typeof handBone.add !== 'function') {
    return { attached: false, boneName: null, calibration };
  }

  const pos = options.positionOffset || calibration.position;
  const rot = options.rotationEuler || calibration.rotationEuler;
  if (weaponObject.position) {
    if (typeof weaponObject.position.set === 'function') {
      weaponObject.position.set(
        sanitizeFinite(pos.x, 0),
        sanitizeFinite(pos.y, 0),
        sanitizeFinite(pos.z, 0)
      );
    } else {
      weaponObject.position.x = sanitizeFinite(pos.x, 0);
      weaponObject.position.y = sanitizeFinite(pos.y, 0);
      weaponObject.position.z = sanitizeFinite(pos.z, 0);
    }
  }
  if (weaponObject.rotation) {
    if (typeof weaponObject.rotation.set === 'function') {
      weaponObject.rotation.set(
        sanitizeFinite(rot.x, 0),
        sanitizeFinite(rot.y, 0),
        sanitizeFinite(rot.z, 0)
      );
    } else {
      weaponObject.rotation.x = sanitizeFinite(rot.x, 0);
      weaponObject.rotation.y = sanitizeFinite(rot.y, 0);
      weaponObject.rotation.z = sanitizeFinite(rot.z, 0);
    }
  }

  handBone.add(weaponObject);
  return {
    attached: true,
    boneName: String(handBone.name || ''),
    calibration,
  };
}
