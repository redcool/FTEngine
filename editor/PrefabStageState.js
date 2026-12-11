// PrefabStageState.js — Prefab 独立编辑器状态内核（100% 兼容 prefab-assembly 契约 + 自由朝向零限制 + 右手实时试握姿态）。
// 铁律：遵循 Three.js 标准右手 Y-up 坐标系，绝不硬锁武器或任何构件朝向，用户与 Agent 可任意自由摆放。

import {
  COLLIDER_TYPES,
  PREFAB_CATEGORIES,
  validatePrefabDefinition,
} from '../world/prefab-assembly/PrefabValidator.js';

export const RIGHT_HAND_PREVIEW_POSES = Object.freeze({
  IDLE: 'idle',
  ATTACK: 'attack',
  ROLL: 'roll',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeVec3Array(vec, fallback = [0, 0, 0]) {
  if (Array.isArray(vec) && vec.length >= 3) {
    return [
      sanitizeFinite(vec[0], fallback[0]),
      sanitizeFinite(vec[1], fallback[1]),
      sanitizeFinite(vec[2], fallback[2]),
    ];
  }
  if (vec && typeof vec === 'object') {
    return [
      sanitizeFinite(vec.x, fallback[0]),
      sanitizeFinite(vec.y, fallback[1]),
      sanitizeFinite(vec.z, fallback[2]),
    ];
  }
  return [...fallback];
}

function normalizeScaleArray(vec) {
  const raw = normalizeVec3Array(vec, [1, 1, 1]);
  // 仅防 0 奇异矩阵，允许任意正负缩放与镜像
  return raw.map((v) => (Math.abs(v) < 1e-4 ? (v < 0 ? -0.01 : 0.01) : v));
}

function normalizePrefabInput(input = {}) {
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : 'untitled_prefab';
  const category = Object.values(PREFAB_CATEGORIES).includes(input.category)
    ? input.category
    : PREFAB_CATEGORIES.PROP;
  const visualIn = input.visual || {};
  const collidersIn = Array.isArray(input.colliders) ? structuredClone(input.colliders) : [];
  const socketsIn = input.sockets && typeof input.sockets === 'object' ? structuredClone(input.sockets) : {};

  return {
    schemaVersion: 1,
    id,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : id,
    category,
    isPassThrough: Boolean(input.isPassThrough),
    visual: {
      glbUrl: typeof visualIn.glbUrl === 'string' ? visualIn.glbUrl : null,
      proceduralFallback:
        visualIn.proceduralFallback && typeof visualIn.proceduralFallback === 'object'
          ? {
              shape: visualIn.proceduralFallback.shape || visualIn.proceduralFallback.type || 'box',
              ...structuredClone(visualIn.proceduralFallback),
            }
          : { shape: 'box', size: [0.5, 0.5, 0.5] },
      // 自由朝向零限制：原样保留用户/Agent 任意偏移与任意 360° 欧拉角
      offset: normalizeVec3Array(visualIn.offset, [0, 0, 0]),
      rotationDeg: normalizeVec3Array(visualIn.rotationDeg, [0, 0, 0]),
      scale: normalizeScaleArray(visualIn.scale),
      doubleSided: Boolean(visualIn.doubleSided),
      roughness: Math.min(1, Math.max(0, sanitizeFinite(visualIn.roughness, 0.65))),
      metalness: Math.min(1, Math.max(0, sanitizeFinite(visualIn.metalness, 0.35))),
      baseColorHex: typeof visualIn.baseColorHex === 'string' ? visualIn.baseColorHex : '#8b95a3',
    },
    colliders: collidersIn,
    sockets: socketsIn,
    metadata: input.metadata && typeof input.metadata === 'object' ? structuredClone(input.metadata) : {},
  };
}

/**
 * 计算主角右手实时试握预览在三种动作（Idle / Attack / Roll）下的确定性手腕姿态（Three.js 右手系，原点在手心握持点）。
 */
export function computeRightHandPreviewPose(pose = RIGHT_HAND_PREVIEW_POSES.IDLE, timeSeconds = 0) {
  const t = sanitizeFinite(timeSeconds, 0);
  if (pose === RIGHT_HAND_PREVIEW_POSES.ATTACK) {
    // 魂系斜劈挥砍弧线（约 0.85s 一轮）
    const phase = (t * 1.15) % 1.0;
    const swing = Math.sin(phase * Math.PI * 2);
    return {
      pose,
      wristPosition: [swing * 0.14, Math.cos(phase * Math.PI * 2) * 0.08, -Math.abs(swing) * 0.18],
      wristRotationDeg: [-28 + swing * 58, 12 + swing * 32, -16 + swing * 22],
      fingerCurl: 0.92,
    };
  }
  if (pose === RIGHT_HAND_PREVIEW_POSES.ROLL) {
    // 翻滚收臂保护姿态
    const phase = (t * 1.6) % 1.0;
    const tuck = Math.sin(phase * Math.PI * 2);
    return {
      pose,
      wristPosition: [-0.08, -0.06 + tuck * 0.04, 0.08],
      wristRotationDeg: [38 + tuck * 18, -32, 44],
      fingerCurl: 0.86,
    };
  }
  // 默认 Idle 轻微呼吸起伏
  const breath = Math.sin(t * 2.0);
  return {
    pose: RIGHT_HAND_PREVIEW_POSES.IDLE,
    wristPosition: [0, breath * 0.012, 0],
    wristRotationDeg: [breath * 2.5, 0, breath * 1.5],
    fingerCurl: 0.85,
  };
}

/**
 * 创建独立 Prefab 编辑器状态管理器。
 */
export function createPrefabStageState(initialPrefab = {}, previewOptions = {}) {
  let definition = normalizePrefabInput(initialPrefab);
  const preview = {
    showRightHandPreview: Boolean(previewOptions.showRightHandPreview),
    rightHandPose: Object.values(RIGHT_HAND_PREVIEW_POSES).includes(previewOptions.rightHandPose)
      ? previewOptions.rightHandPose
      : RIGHT_HAND_PREVIEW_POSES.IDLE,
    showFallbackOverlay: Boolean(previewOptions.showFallbackOverlay),
    showColliderWireframes: previewOptions.showColliderWireframes !== false,
    showAxisGuide: previewOptions.showAxisGuide !== false,
  };

  /**
   * 自由更新视觉网格变换（不限制任何朝向、不强制归一化角度）。
   */
  function setVisualTransform({ offset, rotationDeg, scale } = {}) {
    if (offset !== undefined) definition.visual.offset = normalizeVec3Array(offset, definition.visual.offset);
    if (rotationDeg !== undefined) {
      definition.visual.rotationDeg = normalizeVec3Array(rotationDeg, definition.visual.rotationDeg);
    }
    if (scale !== undefined) definition.visual.scale = normalizeScaleArray(scale);
    return structuredClone(definition.visual);
  }

  function setVisualMaterial({ roughness, metalness, doubleSided, baseColorHex } = {}) {
    if (roughness !== undefined) {
      definition.visual.roughness = Math.min(1, Math.max(0, sanitizeFinite(roughness, definition.visual.roughness)));
    }
    if (metalness !== undefined) {
      definition.visual.metalness = Math.min(1, Math.max(0, sanitizeFinite(metalness, definition.visual.metalness)));
    }
    if (doubleSided !== undefined) definition.visual.doubleSided = Boolean(doubleSided);
    if (typeof baseColorHex === 'string' && baseColorHex.trim()) {
      definition.visual.baseColorHex = baseColorHex.trim();
    }
    return structuredClone(definition.visual);
  }

  function addCollider(colliderSpec) {
    const next = colliderSpec && typeof colliderSpec === 'object'
      ? structuredClone(colliderSpec)
      : { type: COLLIDER_TYPES.BOX, offset: [0, 0.5, 0], size: [1, 1, 1] };
    definition.colliders.push(next);
    return { index: definition.colliders.length - 1, collider: structuredClone(next) };
  }

  function updateCollider(index, patch) {
    if (index < 0 || index >= definition.colliders.length) return null;
    definition.colliders[index] = { ...definition.colliders[index], ...structuredClone(patch) };
    return structuredClone(definition.colliders[index]);
  }

  function removeCollider(index) {
    if (index < 0 || index >= definition.colliders.length) return false;
    definition.colliders.splice(index, 1);
    return true;
  }

  function setSocket(socketName, { position = [0, 0, 0], rotationDeg = [0, 0, 0] } = {}) {
    if (typeof socketName !== 'string' || !socketName.trim()) return false;
    definition.sockets[socketName.trim()] = {
      position: normalizeVec3Array(position, [0, 0, 0]),
      rotationDeg: normalizeVec3Array(rotationDeg, [0, 0, 0]),
    };
    return true;
  }

  function removeSocket(socketName) {
    if (!Object.prototype.hasOwnProperty.call(definition.sockets, socketName)) return false;
    delete definition.sockets[socketName];
    return true;
  }

  function setPreviewOptions(patch = {}) {
    if (patch.showRightHandPreview !== undefined) preview.showRightHandPreview = Boolean(patch.showRightHandPreview);
    if (patch.rightHandPose && Object.values(RIGHT_HAND_PREVIEW_POSES).includes(patch.rightHandPose)) {
      preview.rightHandPose = patch.rightHandPose;
    }
    if (patch.showFallbackOverlay !== undefined) preview.showFallbackOverlay = Boolean(patch.showFallbackOverlay);
    if (patch.showColliderWireframes !== undefined) preview.showColliderWireframes = Boolean(patch.showColliderWireframes);
    if (patch.showAxisGuide !== undefined) preview.showAxisGuide = Boolean(patch.showAxisGuide);
    return { ...preview };
  }

  /**
   * 实时对接 FTEngine/prefab-assembly/PrefabValidator.js 进行规范门禁校验。
   */
  function validate() {
    return validatePrefabDefinition(definition);
  }

  function serializeToJson(pretty = true) {
    return JSON.stringify(definition, null, pretty ? 2 : 0);
  }

  function loadFromJson(jsonOrObject) {
    const parsed = typeof jsonOrObject === 'string' ? JSON.parse(jsonOrObject) : jsonOrObject;
    definition = normalizePrefabInput(parsed);
    return getDefinition();
  }

  function getDefinition() {
    return structuredClone(definition);
  }

  return {
    getDefinition,
    getPreviewOptions: () => ({ ...preview }),
    setVisualTransform,
    setVisualMaterial,
    addCollider,
    updateCollider,
    removeCollider,
    setSocket,
    removeSocket,
    setPreviewOptions,
    validate,
    serializeToJson,
    loadFromJson,
  };
}
