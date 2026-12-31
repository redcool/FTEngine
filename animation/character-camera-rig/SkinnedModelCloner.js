// SkinnedModelCloner.js — 零外部依赖的 SkinnedMesh 安全深拷贝与骨架健康诊断工具。
// 根治缺陷：普通 Object3D.clone(true) 不会重绑 SkinnedMesh.skeleton.bones[]，
// 导致克隆出的 71 骨机甲或 50 骨人形仍指向未挂载的原型骨架（永远卡死在原点、只动外挂武器）。
// 本模块采用「确定性先序拓扑节点映射 + 独立 Skeleton 重绑 + 强制自检」永久杜绝该问题复发。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';

/**
 * 按确定性先序遍历收集整棵节点子树（顺序在源树与 clone(true) 产物之间严格一一对应）。
 * @param {object} rootNode - 根节点。
 * @returns {object[]} 节点数组。
 */
function collectNodesPreOrder(rootNode) {
  const orderedNodes = [];
  const stack = [rootNode];
  while (stack.length > 0) {
    const currentNode = stack.pop();
    if (!currentNode) continue;
    orderedNodes.push(currentNode);
    const children = Array.isArray(currentNode.children) ? currentNode.children : [];
    for (let childIndex = children.length - 1; childIndex >= 0; childIndex -= 1) {
      stack.push(children[childIndex]);
    }
  }
  return orderedNodes;
}

/**
 * 扫描骨架中是否存在 Synty/FBX 常见的 0.01 厘米缩放 Armature，便于下游自动校准位移与外挂武器缩放。
 * @param {object[]} orderedNodes - 节点数组。
 * @returns {number} 检测到的最小非零等比缩放值（常规米制为 1，Synty 厘米骨架为 0.01）。
 */
function detectArmatureUniformScale(orderedNodes) {
  for (const node of orderedNodes) {
    const scale = node?.scale;
    if (!scale) continue;
    const isArmatureLike =
      String(node.name || '').toLowerCase().includes('armature') ||
      (Math.abs(scale.x - 0.01) < 0.002 &&
        Math.abs(scale.y - 0.01) < 0.002 &&
        Math.abs(scale.z - 0.01) < 0.002);
    if (isArmatureLike && Number.isFinite(scale.x) && scale.x > 0) {
      return Number(scale.x.toFixed(4));
    }
  }
  return 1;
}

/**
 * 对任意包含 SkinnedMesh 的场景层级执行骨架健康诊断，检查是否存在悬空或指向外部原型树的骨骼引用。
 * @param {object} rootNode - 待检根节点。
 * @returns {{ healthy: boolean, skinnedMeshCount: number, totalBoneCount: number, detachedBoneCount: number, detachedBones: Array<{ meshName: string, boneIndex: number, boneName: string }>, issues: string[], detectedArmatureScale: number }} 诊断报告。
 */
export function diagnoseSkinnedRig(rootNode) {
  if (!rootNode || typeof rootNode !== 'object') {
    return {
      healthy: false,
      skinnedMeshCount: 0,
      totalBoneCount: 0,
      detachedBoneCount: 0,
      detachedBones: [],
      issues: ['rootNode 为空或不是合法的场景节点对象'],
      detectedArmatureScale: 1,
    };
  }

  const subtreeNodes = collectNodesPreOrder(rootNode);
  const ownedNodeSet = new Set(subtreeNodes);
  const detectedArmatureScale = detectArmatureUniformScale(subtreeNodes);

  let skinnedMeshCount = 0;
  let totalBoneCount = 0;
  const detachedBones = [];
  const issues = [];

  for (const node of subtreeNodes) {
    if (!node.isSkinnedMesh) continue;
    skinnedMeshCount += 1;
    const meshName = node.name || `SkinnedMesh_${skinnedMeshCount}`;

    if (!node.skeleton || !Array.isArray(node.skeleton.bones) || node.skeleton.bones.length === 0) {
      issues.push(`SkinnedMesh "${meshName}" 缺少有效的 skeleton 或 bones 为空`);
      continue;
    }

    const bones = node.skeleton.bones;
    const boneInverses = Array.isArray(node.skeleton.boneInverses) ? node.skeleton.boneInverses : [];
    totalBoneCount += bones.length;

    if (boneInverses.length > 0 && boneInverses.length !== bones.length) {
      issues.push(
        `SkinnedMesh "${meshName}" boneInverses 数量 (${boneInverses.length}) 与 bones 数量 (${bones.length}) 不匹配`
      );
    }

    for (let boneIndex = 0; boneIndex < bones.length; boneIndex += 1) {
      const bone = bones[boneIndex];
      if (!bone || !ownedNodeSet.has(bone)) {
        detachedBones.push({
          meshName,
          boneIndex,
          boneName: bone?.name || `<missing_${boneIndex}>`,
        });
      }
    }
  }

  if (detachedBones.length > 0) {
    issues.push(
      `检测到 ${detachedBones.length} 根骨骼未归属当前根节点子树（典型原因：对 SkinnedMesh 调用了普通 clone(true) 而未重绑骨架），首个异常骨骼: ${detachedBones[0].meshName} -> ${detachedBones[0].boneName}`
    );
  }

  return {
    healthy: issues.length === 0,
    skinnedMeshCount,
    totalBoneCount,
    detachedBoneCount: detachedBones.length,
    detachedBones,
    issues,
    detectedArmatureScale,
  };
}

/**
 * 零外部依赖安全深拷贝包含 SkinnedMesh 的 Three.js（或同契约）层级，等效并增强 SkeletonUtils.clone。
 * 保证每个克隆实例拥有完全独立的 Skeleton、克隆子树内部的 bones[] 与深拷贝 boneInverses，
 * 移动或旋转克隆体根节点时所有蒙皮顶点与骨骼世界坐标严格同步更新。
 * @param {object} sourceRoot - 原始模型/场景根节点。
 * @param {{ threeNamespace?: object, cloneMaterials?: boolean, strictVerify?: boolean }} [options] - 克隆配置。
 * @returns {object} 骨骼完全解耦重绑后的克隆根节点。
 */
export function cloneSkinnedHierarchy(sourceRoot, options = {}) {
  if (!sourceRoot || typeof sourceRoot.clone !== 'function') {
    throw new Error('cloneSkinnedHierarchy 需要传入支持 clone(true) 的合法根节点对象');
  }

  const cloneMaterials = Boolean(options.cloneMaterials ?? false);
  const strictVerify = options.strictVerify !== false;
  const backendAdapter = resolveSystemsBackendAdapter(options.backendAdapter || options.threeNamespace);

  const sourceNodes = collectNodesPreOrder(sourceRoot);
  const clonedRoot = sourceRoot.clone(true);
  const clonedNodes = collectNodesPreOrder(clonedRoot);

  if (sourceNodes.length !== clonedNodes.length) {
    throw new Error(
      `克隆前后节点数量不一致（原 ${sourceNodes.length}，克隆 ${clonedNodes.length}），无法安全建立骨骼映射`
    );
  }

  // 按先序拓扑一对一映射原节点到克隆节点，天然免疫同名骨骼节点冲突
  const sourceToClonedNodeMap = new Map();
  const clonedNodeByNameMap = new Map();
  for (let index = 0; index < sourceNodes.length; index += 1) {
    const sourceNode = sourceNodes[index];
    const clonedNode = clonedNodes[index];
    sourceToClonedNodeMap.set(sourceNode, clonedNode);
    if (clonedNode && clonedNode.name && !clonedNodeByNameMap.has(clonedNode.name)) {
      clonedNodeByNameMap.set(clonedNode.name, clonedNode);
    }
  }

  // 共享同一原型 Skeleton 的多个 SkinnedMesh 在克隆后仍可共享同一份全新克隆 Skeleton（减少冗余计算）
  const sourceSkeletonToClonedMap = new Map();

  for (let index = 0; index < sourceNodes.length; index += 1) {
    const sourceNode = sourceNodes[index];
    const clonedNode = clonedNodes[index];

    if (cloneMaterials && clonedNode.material) {
      if (Array.isArray(clonedNode.material)) {
        clonedNode.material = clonedNode.material.map((material) =>
          typeof material?.clone === 'function' ? material.clone() : material
        );
      } else if (typeof clonedNode.material.clone === 'function') {
        clonedNode.material = clonedNode.material.clone();
      }
    }

    if (!sourceNode.isSkinnedMesh || !sourceNode.skeleton) {
      continue;
    }

    const sourceSkeleton = sourceNode.skeleton;
    let clonedSkeleton = sourceSkeletonToClonedMap.get(sourceSkeleton);

    if (!clonedSkeleton) {
      const sourceBones = Array.isArray(sourceSkeleton.bones) ? sourceSkeleton.bones : [];
      const clonedBones = sourceBones.map((sourceBone) => {
        const mappedBone = sourceToClonedNodeMap.get(sourceBone);
        if (mappedBone) return mappedBone;
        if (sourceBone?.name && clonedNodeByNameMap.has(sourceBone.name)) {
          return clonedNodeByNameMap.get(sourceBone.name);
        }
        throw new Error(
          `克隆 SkinnedMesh "${sourceNode.name || 'unnamed'}" 时无法在克隆子树中找到骨骼 "${sourceBone?.name || 'unknown'}"`
        );
      });

      const sourceInverses = Array.isArray(sourceSkeleton.boneInverses)
        ? sourceSkeleton.boneInverses
        : [];
      const clonedInverses = sourceInverses.map((inverseMatrix) =>
        typeof inverseMatrix?.clone === 'function' ? inverseMatrix.clone() : inverseMatrix
      );

      clonedSkeleton = backendAdapter
        ? backendAdapter.createSkeleton(clonedBones, clonedInverses, sourceSkeleton.constructor)
        : typeof sourceSkeleton.constructor === 'function'
          ? new sourceSkeleton.constructor(clonedBones, clonedInverses)
          : null;
      if (!clonedSkeleton) {
        throw new Error('无法解析 Skeleton 构造函数，请在 options.backendAdapter 或 options.threeNamespace 中传入有效驱动');
      }
      sourceSkeletonToClonedMap.set(sourceSkeleton, clonedSkeleton);
    }

    if (sourceNode.bindMatrix && typeof sourceNode.bindMatrix.clone === 'function') {
      clonedNode.bindMatrix = sourceNode.bindMatrix.clone();
    }
    if (sourceNode.bindMode !== undefined) {
      clonedNode.bindMode = sourceNode.bindMode;
    }

    if (typeof clonedNode.bind === 'function') {
      clonedNode.bind(clonedSkeleton, clonedNode.bindMatrix);
    } else {
      clonedNode.skeleton = clonedSkeleton;
    }
  }

  if (typeof clonedRoot.updateMatrixWorld === 'function') {
    clonedRoot.updateMatrixWorld(true);
  }

  if (strictVerify) {
    const diagnosis = diagnoseSkinnedRig(clonedRoot);
    if (!diagnosis.healthy) {
      throw new Error(`cloneSkinnedHierarchy 自检失败: ${diagnosis.issues.join('; ')}`);
    }
  }

  return clonedRoot;
}

const doubleSidedMaterialCache = new WeakMap();

/**
 * 为角色/模型子树统一替换共享图集材质时，自动检测并保留原网格的 doubleSided / 双面渲染特性：
 *   - 原材质为 DoubleSide 的网格改用缓存派生双面材质（同一 baseMaterial 全局最多仅派生 1 份，零显存暴涨），
 *     彻底根治 Synty 衣服/衣领/披风薄片背面镂空破面；
 *   - 原材质为 FrontSide 的网格保持原单面共享材质不变，不额外增加光栅化开销。
 * @param {object} rootNode - 目标模型根节点。
 * @param {object} baseMaterial - 基础共享材质（需支持 clone() 或浅拷贝）。
 * @param {object} [backendAdapterOrThree] - 可选跨框架后端驱动或兼容命名空间（用于读取 DoubleSide 常量，默认 2）。
 * @returns {{ totalMeshCount: number, doubleSidedMeshCount: number, frontSidedMeshCount: number, doubleSidedMaterial: object | null }} 统计结果。
 */
export function applySharedMaterialPreservingDoubleSide(
  rootNode,
  baseMaterial,
  backendAdapterOrThree = null
) {
  if (!rootNode || !baseMaterial) {
    return {
      totalMeshCount: 0,
      doubleSidedMeshCount: 0,
      frontSidedMeshCount: 0,
      doubleSidedMaterial: null,
    };
  }

  const backendAdapter = resolveSystemsBackendAdapter(backendAdapterOrThree);
  const doubleSideValue =
    backendAdapter && typeof backendAdapter.constants?.DoubleSide === 'number'
      ? backendAdapter.constants.DoubleSide
      : 2;

  function getOrCreateDoubleSidedMaterial() {
    if (doubleSidedMaterialCache.has(baseMaterial)) {
      return doubleSidedMaterialCache.get(baseMaterial);
    }
    const derived =
      typeof baseMaterial.clone === 'function'
        ? baseMaterial.clone()
        : { ...baseMaterial };
    derived.side = doubleSideValue;
    if ('needsUpdate' in derived) {
      derived.needsUpdate = true;
    }
    doubleSidedMaterialCache.set(baseMaterial, derived);
    return derived;
  }

  function isMaterialDoubleSided(mat) {
    if (!mat || typeof mat !== 'object') return false;
    return mat.side === doubleSideValue || mat.doubleSided === true || mat.userData?.doubleSided === true;
  }

  const nodes = collectNodesPreOrder(rootNode);
  let totalMeshCount = 0;
  let doubleSidedMeshCount = 0;
  let frontSidedMeshCount = 0;
  let cachedDoubleSided = null;

  for (const node of nodes) {
    if (!node || (!node.isMesh && !node.isSkinnedMesh)) continue;
    totalMeshCount += 1;

    if (Array.isArray(node.material)) {
      let hasDouble = false;
      node.material = node.material.map((origMat) => {
        if (isMaterialDoubleSided(origMat)) {
          hasDouble = true;
          cachedDoubleSided = getOrCreateDoubleSidedMaterial();
          return cachedDoubleSided;
        }
        return baseMaterial;
      });
      if (hasDouble) doubleSidedMeshCount += 1;
      else frontSidedMeshCount += 1;
    } else if (isMaterialDoubleSided(node.material)) {
      cachedDoubleSided = getOrCreateDoubleSidedMaterial();
      node.material = cachedDoubleSided;
      doubleSidedMeshCount += 1;
    } else {
      node.material = baseMaterial;
      frontSidedMeshCount += 1;
    }
  }

  return {
    totalMeshCount,
    doubleSidedMeshCount,
    frontSidedMeshCount,
    doubleSidedMaterial: cachedDoubleSided,
  };
}
