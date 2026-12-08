// WalkableSurfaceResolver.js — 共用坡道斜面高度插值、楼顶/高台平台与可进建筑门洞碰撞解析器。
// 职责：
//   1. 零 DOM / Three.js 依赖，供 FeiTuGameWorld 与 FeiTuGamePrj_rpg 共用，支持 Node 毫秒级单测。
//   2. 统一管理三类空间体：水平平台/楼顶（PlatformBox）、可行走坡道（WalkableRamp）与带开放门洞的可进建筑墙段（WallSegment / EnterableBuilding）。
//   3. 提供 resolveCharacterMove（自动平滑爬坡、登顶、限制最大台阶高、实墙滑移推离、穿越门洞进屋判定）
//      与 raycastCameraObstacle（直连 ThirdPersonFollowCamera，遇障碍物停在靠近主角一侧，零穿墙）。
//   4. 原生支持 applyOriginShift(deltaX, deltaZ) 兼容 world-streaming 100m 整格原点漂移。

function sanitizeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function cloneVec3(vec, fallback = { x: 0, y: 0, z: 0 }) {
  return {
    x: sanitizeNumber(vec?.x, fallback.x),
    y: sanitizeNumber(vec?.y, fallback.y),
    z: sanitizeNumber(vec?.z, fallback.z),
  };
}

/**
 * 2D 圆（角色水平半径）与 AABB 的最小穿透推离（XZ 切向滑动）。
 */
function resolveCircleVsAabbXZ(pos, radius, box) {
  const closestX = clampScalar(pos.x, box.minX, box.maxX);
  const closestZ = clampScalar(pos.z, box.minZ, box.maxZ);
  const dx = pos.x - closestX;
  const dz = pos.z - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= radius * radius) return false;

  if (distSq > 1e-8) {
    const dist = Math.sqrt(distSq);
    const push = radius - dist;
    pos.x += (dx / dist) * push;
    pos.z += (dz / dist) * push;
    return true;
  }

  // 圆心在盒内部时沿最近边推出
  const penLeft = Math.abs(pos.x - box.minX);
  const penRight = Math.abs(box.maxX - pos.x);
  const penNorth = Math.abs(pos.z - box.minZ);
  const penSouth = Math.abs(box.maxZ - pos.z);
  const minPen = Math.min(penLeft, penRight, penNorth, penSouth);
  if (minPen === penLeft) pos.x = box.minX - radius;
  else if (minPen === penRight) pos.x = box.maxX + radius;
  else if (minPen === penNorth) pos.z = box.minZ - radius;
  else pos.z = box.maxZ + radius;
  return true;
}

/**
 * 3D 线段（origin -> target）与 AABB 的 Slab 精确求交，返回最近命中距离或 null。
 */
function intersectSegmentAabb(origin, dir, maxDistance, box) {
  let tMin = 0;
  let tMax = maxDistance;
  const axes = [
    ['x', 'minX', 'maxX'],
    ['y', 'minY', 'maxY'],
    ['z', 'minZ', 'maxZ'],
  ];

  for (const [axis, minKey, maxKey] of axes) {
    const d = dir[axis];
    const o = origin[axis];
    const bMin = box[minKey];
    const bMax = box[maxKey];
    if (Math.abs(d) < 1e-7) {
      if (o < bMin || o > bMax) return null;
    } else {
      let t1 = (bMin - o) / d;
      let t2 = (bMax - o) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }
  }

  return tMin >= 0 && tMin <= maxDistance ? tMin : null;
}

/**
 * 2D 圆（角色半径）与圆柱体障碍的水平切向推离。
 */
function resolveCircleVsCylinderXZ(pos, radius, cyl) {
  const dx = pos.x - cyl.x;
  const dz = pos.z - cyl.z;
  const minDist = radius + cyl.radius;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist) return false;
  if (distSq > 1e-8) {
    const dist = Math.sqrt(distSq);
    const push = minDist - dist;
    pos.x += (dx / dist) * push;
    pos.z += (dz / dist) * push;
    return true;
  }
  pos.x += minDist;
  return true;
}

/**
 * 2D 圆（角色半径）与水平旋转 OBB（centerX, centerZ, halfX, halfZ, rotationY）的精确局部空间推离。
 */
function resolveCircleVsObbXZ(pos, radius, obb) {
  const cosY = Math.cos(obb.rotationY);
  const sinY = Math.sin(obb.rotationY);
  const relX = pos.x - obb.centerX;
  const relZ = pos.z - obb.centerZ;
  // 转入 OBB 局部坐标（与绕 Y 旋转的逆变换一致）
  const localPos = {
    x: relX * cosY - relZ * sinY,
    z: relX * sinY + relZ * cosY,
  };
  const localBox = {
    minX: -obb.halfX,
    maxX: obb.halfX,
    minZ: -obb.halfZ,
    maxZ: obb.halfZ,
  };
  const hit = resolveCircleVsAabbXZ(localPos, radius, localBox);
  if (!hit) return false;
  // 转回世界坐标
  pos.x = obb.centerX + localPos.x * cosY + localPos.z * sinY;
  pos.z = obb.centerZ - localPos.x * sinY + localPos.z * cosY;
  return true;
}

/**
 * 创建共用可行走坡道、楼顶平台、可进建筑门洞与高度感知实体家具碰撞解析器。
 * @param {{ baseGroundY?: number, characterHeightMeters?: number, defaultStepHeightMeters?: number, solidObstacles?: object[] }} [options] - 基础配置。
 */
export function createWalkableSurfaceResolver(options = {}) {
  const baseGroundY = sanitizeNumber(options.baseGroundY, 0);
  const characterHeightMeters = Math.max(0.8, sanitizeNumber(options.characterHeightMeters, 1.75));
  const defaultStepHeightMeters = Math.max(0.1, sanitizeNumber(options.defaultStepHeightMeters, 0.55));

  const platforms = new Map();
  const ramps = new Map();
  const walls = new Map();
  const interiorZones = new Map();
  const solidObstacles = new Map();
  let autoObstacleSeq = 0;

  /**
   * ④ 注册高度感知实体障碍物（家具/道具/箱柜，支持 AABB、旋转 OBB 与圆柱体）：
   *   仅在角色垂直区间 [playerY, playerY + characterHeight] 与障碍物 [minY, maxY] 重叠时推离，
   *   1 楼室内家具精准挡人、绝不误挡 2 楼/楼顶行走！
   */
  function addSolidObstacle(spec) {
    if (!spec || typeof spec !== 'object') {
      throw new Error('addSolidObstacle 需要传入合法障碍物对象');
    }
    autoObstacleSeq += 1;
    const id =
      typeof spec.id === 'string' && spec.id.trim()
        ? spec.id.trim()
        : `solid_obstacle_${autoObstacleSeq}`;
    const minY = sanitizeNumber(spec.minY, baseGroundY);
    const maxY = Math.max(minY + 0.05, sanitizeNumber(spec.maxY, minY + 1.2));
    const blocksCamera = spec.blocksCamera !== false;

    let record;
    if (spec.type === 'cylinder' || (Number.isFinite(spec.radius) && !Number.isFinite(spec.minX))) {
      const cx = sanitizeNumber(spec.x ?? spec.centerX, 0);
      const cz = sanitizeNumber(spec.z ?? spec.centerZ, 0);
      const radius = Math.max(0.05, sanitizeNumber(spec.radius, 0.5));
      record = {
        id,
        type: 'cylinder',
        x: cx,
        z: cz,
        radius,
        minX: cx - radius,
        maxX: cx + radius,
        minZ: cz - radius,
        maxZ: cz + radius,
        minY,
        maxY,
        blocksCamera,
      };
    } else if (
      Number.isFinite(spec.centerX) &&
      Number.isFinite(spec.centerZ) &&
      Number.isFinite(spec.halfX) &&
      Number.isFinite(spec.halfZ) &&
      Math.abs(sanitizeNumber(spec.rotationY, 0)) > 1e-4
    ) {
      const rotY = sanitizeNumber(spec.rotationY, 0);
      const absCos = Math.abs(Math.cos(rotY));
      const absSin = Math.abs(Math.sin(rotY));
      const extX = spec.halfX * absCos + spec.halfZ * absSin;
      const extZ = spec.halfX * absSin + spec.halfZ * absCos;
      record = {
        id,
        type: 'obb',
        centerX: sanitizeNumber(spec.centerX, 0),
        centerZ: sanitizeNumber(spec.centerZ, 0),
        halfX: Math.max(0.05, sanitizeNumber(spec.halfX, 0.5)),
        halfZ: Math.max(0.05, sanitizeNumber(spec.halfZ, 0.5)),
        rotationY: rotY,
        minX: sanitizeNumber(spec.minX, spec.centerX - extX),
        maxX: sanitizeNumber(spec.maxX, spec.centerX + extX),
        minZ: sanitizeNumber(spec.minZ, spec.centerZ - extZ),
        maxZ: sanitizeNumber(spec.maxZ, spec.centerZ + extZ),
        minY,
        maxY,
        blocksCamera,
      };
    } else {
      record = {
        id,
        type: 'box',
        minX: Math.min(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0)),
        maxX: Math.max(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0)),
        minZ: Math.min(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0)),
        maxZ: Math.max(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0)),
        minY,
        maxY,
        blocksCamera,
      };
    }

    solidObstacles.set(record.id, record);
    return { ...record };
  }

  function addSolidObstacles(list) {
    if (!Array.isArray(list)) return [];
    return list.map((item) => addSolidObstacle(item));
  }

  function removeSolidObstacle(obstacleId) {
    return solidObstacles.delete(obstacleId);
  }

  /**
   * 一键将 PrefabRegistry.instantiate(...) 的产物全部物理体注册到当前解析器，确保视觉与碰撞 1:1 零脱节。
   */
  function registerPrefabInstance(prefabInstance) {
    if (!prefabInstance || typeof prefabInstance !== 'object') {
      throw new Error('registerPrefabInstance 需要有效的 Prefab 实例对象');
    }
    const registeredObstacleIds = [];
    const registeredSurfaceIds = [];

    if (Array.isArray(prefabInstance.worldColliders)) {
      for (const collider of prefabInstance.worldColliders) {
        const added = addSolidObstacle(collider);
        registeredObstacleIds.push(added.id);
      }
    }
    if (Array.isArray(prefabInstance.worldWalkableSurfaces)) {
      for (const surf of prefabInstance.worldWalkableSurfaces) {
        if (surf.type === 'ramp') {
          const added = registerRamp(surf);
          registeredSurfaceIds.push(added.id);
        } else if (surf.type === 'walkablePlatform') {
          const added = registerPlatform(surf);
          registeredSurfaceIds.push(added.id);
        }
      }
    }
    return { registeredObstacleIds, registeredSurfaceIds };
  }

  if (Array.isArray(options.solidObstacles)) {
    addSolidObstacles(options.solidObstacles);
  }

  /**
   * ① 注册水平平台 / 楼顶（支持站在顶面，亦支持从楼板下方进入室内）。
   */
  function registerPlatform(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('registerPlatform 需要非空字符串 id');
    }
    const minX = Math.min(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0));
    const maxX = Math.max(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0));
    const minZ = Math.min(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0));
    const maxZ = Math.max(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0));
    const topY = sanitizeNumber(spec.topY, 0);
    const bottomY = sanitizeNumber(spec.bottomY, topY - 0.3);

    const record = {
      id: spec.id.trim(),
      minX,
      maxX,
      minZ,
      maxZ,
      bottomY: Math.min(bottomY, topY),
      topY,
      blocksCamera: spec.blocksCamera !== false,
    };
    platforms.set(record.id, record);

    // 可选楼顶护栏（阻挡角色从非坡道侧意外掉落，支持按边配置）
    if (Array.isArray(spec.guardRails) && spec.guardRails.length > 0) {
      const railH = Math.max(0.5, sanitizeNumber(spec.guardRailHeight, 1.0));
      const railT = 0.2;
      for (const side of spec.guardRails) {
        if (side === 'north') {
          registerWallSegment({
            id: `${record.id}_rail_n`,
            minX, maxX, minY: topY, maxY: topY + railH, minZ: minZ - railT, maxZ: minZ,
          });
        } else if (side === 'south') {
          registerWallSegment({
            id: `${record.id}_rail_s`,
            minX, maxX, minY: topY, maxY: topY + railH, minZ: maxZ, maxZ: maxZ + railT,
          });
        } else if (side === 'west') {
          registerWallSegment({
            id: `${record.id}_rail_w`,
            minX: minX - railT, maxX: minX, minY: topY, maxY: topY + railH, minZ, maxZ,
          });
        } else if (side === 'east') {
          registerWallSegment({
            id: `${record.id}_rail_e`,
            minX: maxX, maxX: maxX + railT, minY: topY, maxY: topY + railH, minZ, maxZ,
          });
        }
      }
    }

    return { ...record };
  }

  /**
   * ② 注册可行走坡道（按起终点投影自动线性插值脚下高度 y(x, z)）。
   */
  function registerRamp(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('registerRamp 需要非空字符串 id');
    }
    const start = cloneVec3(spec.start);
    const end = cloneVec3(spec.end);
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const horizontalLength = Math.hypot(dx, dz);
    if (horizontalLength < 0.2) {
      throw new Error(`坡道 "${spec.id}" 水平投影长度过短`);
    }
    const dirX = dx / horizontalLength;
    const dirZ = dz / horizontalLength;
    const rightX = -dirZ;
    const rightZ = dirX;
    const widthMeters = Math.max(0.5, sanitizeNumber(spec.widthMeters, 2.2));
    const halfWidth = widthMeters * 0.5;
    const thicknessMeters = Math.max(0.1, sanitizeNumber(spec.thicknessMeters, 0.3));

    const record = {
      id: spec.id.trim(),
      start,
      end,
      horizontalLength,
      dirX,
      dirZ,
      rightX,
      rightZ,
      widthMeters,
      halfWidth,
      thicknessMeters,
      blocksCamera: spec.blocksCamera !== false,
    };
    ramps.set(record.id, record);
    return { ...record, start: { ...start }, end: { ...end } };
  }

  /**
   * ③ 注册实心墙段 AABB（阻挡角色穿墙 + 阻挡相机视线停在角色一侧）。
   */
  function registerWallSegment(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('registerWallSegment 需要非空字符串 id');
    }
    const record = {
      id: spec.id.trim(),
      minX: Math.min(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0)),
      maxX: Math.max(sanitizeNumber(spec.minX, 0), sanitizeNumber(spec.maxX, 0)),
      minY: Math.min(sanitizeNumber(spec.minY, 0), sanitizeNumber(spec.maxY, 3)),
      maxY: Math.max(sanitizeNumber(spec.minY, 0), sanitizeNumber(spec.maxY, 3)),
      minZ: Math.min(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0)),
      maxZ: Math.max(sanitizeNumber(spec.minZ, 0), sanitizeNumber(spec.maxZ, 0)),
      blocksCamera: spec.blocksCamera !== false,
    };
    walls.set(record.id, record);
    return { ...record };
  }

  /**
   * 一键注册带开放门洞的可进建筑（自动切割门洞两侧实墙+门楣+可选可上人楼顶平台+室内区域判定）。
   */
  function registerEnterableBuilding(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('registerEnterableBuilding 需要非空字符串 id');
    }
    const id = spec.id.trim();
    const zoneId = String(spec.zoneId || id);
    const minX = Math.min(sanitizeNumber(spec.minX, -4), sanitizeNumber(spec.maxX, 4));
    const maxX = Math.max(sanitizeNumber(spec.minX, -4), sanitizeNumber(spec.maxX, 4));
    const minZ = Math.min(sanitizeNumber(spec.minZ, -4), sanitizeNumber(spec.maxZ, 4));
    const maxZ = Math.max(sanitizeNumber(spec.minZ, -4), sanitizeNumber(spec.maxZ, 4));
    const floorY = sanitizeNumber(spec.floorY, baseGroundY);
    const wallHeight = Math.max(2.2, sanitizeNumber(spec.wallHeight, 3.2));
    const wallThickness = Math.max(0.15, sanitizeNumber(spec.wallThickness, 0.32));
    const roofTopY = sanitizeNumber(spec.roofTopY, floorY + wallHeight);
    const doorways = Array.isArray(spec.doorways) ? spec.doorways : [];

    const createdWallIds = [];

    function addSplitWall(sideName, axisStart, axisEnd, fixedMin, fixedMax, isAlongX) {
      const sideDoors = doorways
        .filter((d) => d.wall === sideName)
        .map((d) => {
          const center = (axisStart + axisEnd) * 0.5 + sanitizeNumber(d.offsetMeters, 0);
          const halfW = Math.max(0.45, sanitizeNumber(d.widthMeters, 1.8) * 0.5);
          const doorHeight = Math.min(wallHeight, Math.max(1.8, sanitizeNumber(d.heightMeters, 2.4)));
          return {
            start: clampScalar(center - halfW, axisStart, axisEnd),
            end: clampScalar(center + halfW, axisStart, axisEnd),
            doorHeight,
          };
        })
        .sort((a, b) => a.start - b.start);

      let cursor = axisStart;
      let segIndex = 0;

      const emitWall = (a0, a1, y0, y1, suffix) => {
        if (a1 - a0 < 0.05 || y1 - y0 < 0.05) return;
        const wallId = `${id}_wall_${sideName}_${suffix}`;
        if (isAlongX) {
          registerWallSegment({
            id: wallId,
            minX: a0, maxX: a1, minY: y0, maxY: y1, minZ: fixedMin, maxZ: fixedMax,
          });
        } else {
          registerWallSegment({
            id: wallId,
            minX: fixedMin, maxX: fixedMax, minY: y0, maxY: y1, minZ: a0, maxZ: a1,
          });
        }
        createdWallIds.push(wallId);
      };

      for (const door of sideDoors) {
        emitWall(cursor, door.start, floorY, floorY + wallHeight, `${segIndex++}`);
        // 门洞上方门楣（阻挡高于门框的碰撞并保持实心外观）
        emitWall(door.start, door.end, floorY + door.doorHeight, floorY + wallHeight, `lintel_${segIndex}`);
        cursor = Math.max(cursor, door.end);
      }
      emitWall(cursor, axisEnd, floorY, floorY + wallHeight, `${segIndex++}`);
    }

    // 北 (-Z)、南 (+Z)、西 (-X)、东 (+X) 四面墙
    addSplitWall('north', minX, maxX, minZ, minZ + wallThickness, true);
    addSplitWall('south', minX, maxX, maxZ - wallThickness, maxZ, true);
    addSplitWall('west', minZ, maxZ, minX, minX + wallThickness, false);
    addSplitWall('east', minZ, maxZ, maxX - wallThickness, maxX, false);

    // 室内底板（高于基础地面时提供精确室内地板高度）
    if (floorY > baseGroundY + 0.01) {
      registerPlatform({
        id: `${id}_floor`,
        minX, maxX, minZ, maxZ,
        bottomY: baseGroundY,
        topY: floorY,
        blocksCamera: false,
      });
    }

    // 可选楼顶平台（玩家可经坡道登顶，同时在室内抬头不会穿模）
    if (spec.hasRoof !== false) {
      registerPlatform({
        id: `${id}_roof`,
        minX,
        maxX,
        minZ,
        maxZ,
        bottomY: floorY + wallHeight - 0.22,
        topY: roofTopY,
        guardRails: spec.roofGuardRails || [],
        blocksCamera: true,
      });
    }

    // 室内判定盒（不含外墙厚度，高度严格在天花板下方，站在楼顶时不算室内！）
    interiorZones.set(zoneId, {
      zoneId,
      buildingId: id,
      minX: minX + wallThickness,
      maxX: maxX - wallThickness,
      minZ: minZ + wallThickness,
      maxZ: maxZ - wallThickness,
      minY: floorY - 0.1,
      maxY: floorY + wallHeight - 0.25,
    });

    if (spec.ramp) {
      registerRamp({ ...spec.ramp, id: spec.ramp.id || `${id}_ramp` });
    }

    return {
      id,
      zoneId,
      createdWallIds,
      roofPlatformId: spec.hasRoof !== false ? `${id}_roof` : null,
    };
  }

  /**
   * 评估指定 (x, z) 落在坡道上的线性插值高度；若超出坡道平面范围返回 null。
   */
  function sampleRampSurfaceY(ramp, x, z) {
    const relX = x - ramp.start.x;
    const relZ = z - ramp.start.z;
    const along = relX * ramp.dirX + relZ * ramp.dirZ;
    // 允许端点 0.18m 容差，保证从坡道平稳衔接至楼顶平台不断层
    if (along < -0.18 || along > ramp.horizontalLength + 0.18) {
      return null;
    }
    const lateral = Math.abs(relX * ramp.rightX + relZ * ramp.rightZ);
    if (lateral > ramp.halfWidth) {
      return null;
    }
    const t = clampScalar(along / ramp.horizontalLength, 0, 1);
    return ramp.start.y + (ramp.end.y - ramp.start.y) * t;
  }

  /**
   * 在 (x, z) 处查找当前角色可站立的最高可达地面（坡道 / 平台 / 基础地面，严守 stepHeight 上限）。
   */
  function resolveWalkableFloorAt(x, z, referenceY, stepHeight) {
    let bestY = baseGroundY;
    let surfaceType = 'ground';
    let surfaceId = null;

    const maxReachableY = referenceY + stepHeight;

    // 1. 坡道评估
    for (const ramp of ramps.values()) {
      const rampY = sampleRampSurfaceY(ramp, x, z);
      if (rampY !== null && rampY <= maxReachableY && rampY >= bestY - 1e-4) {
        bestY = rampY;
        surfaceType = 'ramp';
        surfaceId = ramp.id;
      }
    }

    // 2. 水平平台/楼顶评估
    for (const platform of platforms.values()) {
      if (x >= platform.minX && x <= platform.maxX && z >= platform.minZ && z <= platform.maxZ) {
        if (platform.topY <= maxReachableY && platform.topY >= bestY - 1e-4) {
          bestY = platform.topY;
          surfaceType = 'platform';
          surfaceId = platform.id;
        }
      }
    }

    return { y: Number(bestY.toFixed(4)), surfaceType, surfaceId };
  }

  function detectInteriorZone(pos) {
    for (const zone of interiorZones.values()) {
      if (
        pos.x >= zone.minX &&
        pos.x <= zone.maxX &&
        pos.z >= zone.minZ &&
        pos.z <= zone.maxZ &&
        pos.y >= zone.minY &&
        pos.y <= zone.maxY
      ) {
        return zone.zoneId;
      }
    }
    return null;
  }

  /**
   * 解析角色从 prevPos 移动到 nextPos 后的合法三维坐标、站立表面与室内外区域状态。
   * @param {{ x: number, y: number, z: number }} prevPos - 上一帧位置。
   * @param {{ x: number, y: number, z: number }} nextPos - 期望目标位置。
   * @param {number} [radius=0.42] - 角色水平碰撞半径（米）。
   * @param {number} [stepHeight=0.55] - 最大可跨越台阶/坡道接入高度（米）。
   */
  function resolveCharacterMove(
    prevPos,
    nextPos,
    radius = 0.42,
    stepHeight = defaultStepHeightMeters
  ) {
    const safeRadius = Math.max(0.15, sanitizeNumber(radius, 0.42));
    const safeStepHeight = Math.max(0.05, sanitizeNumber(stepHeight, defaultStepHeightMeters));
    const start = cloneVec3(prevPos);
    const target = cloneVec3(nextPos, start);

    const totalDx = target.x - start.x;
    const totalDz = target.z - start.z;
    const totalDist = Math.hypot(totalDx, totalDz);
    const maxSubstepDist = safeRadius * 0.6;
    const stepCount = Math.max(1, Math.min(16, Math.ceil(totalDist / maxSubstepDist)));

    const cursor = { x: start.x, y: start.y, z: start.z };
    const collidedWallIds = new Set();

    for (let step = 1; step <= stepCount; step += 1) {
      cursor.x += totalDx / stepCount;
      cursor.z += totalDz / stepCount;

      // 先探测当前坐标是否位于衔接坡道上，避免坡道顶端接缝被楼顶/过渡平台侧边沿误拦
      const previewFloor = resolveWalkableFloorAt(cursor.x, cursor.z, cursor.y, safeStepHeight);
      const activeRamp =
        previewFloor.surfaceType === 'ramp' && previewFloor.surfaceId
          ? ramps.get(previewFloor.surfaceId)
          : null;
      const activeRampMaxY = activeRamp ? Math.max(activeRamp.start.y, activeRamp.end.y) : -Infinity;

      // 2 次迭代 XZ 墙体与高台侧壁切向滑动推离
      for (let iter = 0; iter < 2; iter += 1) {
        const effectiveFootY = Math.max(cursor.y, previewFloor.y);
        const charFootMinY = effectiveFootY + safeStepHeight;
        const charHeadMaxY = effectiveFootY + characterHeightMeters;

        for (const wall of walls.values()) {
          // 仅阻挡垂直区间与角色躯干（脚底+台阶高 ~ 头顶）重叠的实墙，门洞上方门楣不会误拦矮角色
          if (wall.maxY <= charFootMinY || wall.minY >= charHeadMaxY) continue;
          if (resolveCircleVsAabbXZ(cursor, safeRadius, wall)) {
            collidedWallIds.add(wall.id);
          }
        }

        // 不可跨上的实心高台侧壁阻挡；若角色正沿衔接至该高台顶面的坡道爬升，则放行平滑过渡登顶
        for (const platform of platforms.values()) {
          if (platform.topY <= charFootMinY || platform.bottomY >= charHeadMaxY) continue;
          if (activeRamp && Math.abs(activeRampMaxY - platform.topY) <= safeStepHeight) {
            continue;
          }
          if (resolveCircleVsAabbXZ(cursor, safeRadius, platform)) {
            collidedWallIds.add(platform.id);
          }
        }

        // 高度感知实体障碍物（室内家具/箱柜/柱子）：仅当 [effectiveFootY, charHeadMaxY] 与障碍 [minY, maxY] 重叠时阻挡
        const obstacleFootY = effectiveFootY + 0.02;
        for (const obstacle of solidObstacles.values()) {
          if (obstacle.maxY <= obstacleFootY || obstacle.minY >= charHeadMaxY) continue;
          let hit = false;
          if (obstacle.type === 'cylinder') {
            hit = resolveCircleVsCylinderXZ(cursor, safeRadius, obstacle);
          } else if (obstacle.type === 'obb') {
            hit = resolveCircleVsObbXZ(cursor, safeRadius, obstacle);
          } else {
            hit = resolveCircleVsAabbXZ(cursor, safeRadius, obstacle);
          }
          if (hit) {
            collidedWallIds.add(obstacle.id);
          }
        }
      }

      // 更新当前步脚下坡道/楼顶/地面高度
      const floor = resolveWalkableFloorAt(cursor.x, cursor.z, cursor.y, safeStepHeight);
      cursor.y = floor.y;
    }

    const finalFloor = resolveWalkableFloorAt(cursor.x, cursor.z, cursor.y, safeStepHeight);
    cursor.y = finalFloor.y;
    const insideZoneId = detectInteriorZone(cursor);

    return {
      position: {
        x: Number(cursor.x.toFixed(4)),
        y: Number(cursor.y.toFixed(4)),
        z: Number(cursor.z.toFixed(4)),
      },
      surfaceType: finalFloor.surfaceType,
      surfaceId: finalFloor.surfaceId,
      insideZoneId,
      isInsideBuilding: insideZoneId !== null,
      collidedWallIds: Array.from(collidedWallIds),
    };
  }

  /**
   * 从主角中心向期望相机位置发射射线，检测墙体/楼板/坡道遮挡；
   * 返回 { hit: true, hitDistance, hitPoint, obstacleId } 或 null，可直接作为 ThirdPersonFollowCamera.wallCollisionResolver。
   */
  function raycastCameraObstacle(originPos, targetPos) {
    const origin = cloneVec3(originPos);
    const target = cloneVec3(targetPos);
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const maxDistance = Math.hypot(dx, dy, dz);
    if (maxDistance < 1e-4) return null;

    const dir = { x: dx / maxDistance, y: dy / maxDistance, z: dz / maxDistance };
    let closestHitDist = null;
    let closestObstacleId = null;

    for (const wall of walls.values()) {
      if (!wall.blocksCamera) continue;
      const hitDist = intersectSegmentAabb(origin, dir, maxDistance, wall);
      if (hitDist !== null && (closestHitDist === null || hitDist < closestHitDist)) {
        closestHitDist = hitDist;
        closestObstacleId = wall.id;
      }
    }

    for (const platform of platforms.values()) {
      if (!platform.blocksCamera) continue;
      const box = {
        minX: platform.minX,
        maxX: platform.maxX,
        minY: platform.bottomY,
        maxY: platform.topY,
        minZ: platform.minZ,
        maxZ: platform.maxZ,
      };
      const hitDist = intersectSegmentAabb(origin, dir, maxDistance, box);
      if (hitDist !== null && (closestHitDist === null || hitDist < closestHitDist)) {
        closestHitDist = hitDist;
        closestObstacleId = platform.id;
      }
    }

    for (const obstacle of solidObstacles.values()) {
      if (!obstacle.blocksCamera) continue;
      const hitDist = intersectSegmentAabb(origin, dir, maxDistance, obstacle);
      if (hitDist !== null && (closestHitDist === null || hitDist < closestHitDist)) {
        closestHitDist = hitDist;
        closestObstacleId = obstacle.id;
      }
    }

    if (closestHitDist === null) return null;

    return {
      hit: true,
      hitDistance: closestHitDist,
      obstacleId: closestObstacleId,
      hitPoint: {
        x: origin.x + dir.x * closestHitDist,
        y: origin.y + dir.y * closestHitDist,
        z: origin.z + dir.z * closestHitDist,
      },
    };
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移：平移全部平台、坡道、墙段与室内区域。
   */
  function applyOriginShift(deltaX, deltaZ) {
    const dx = sanitizeNumber(deltaX, 0);
    const dz = sanitizeNumber(deltaZ, 0);
    if (dx === 0 && dz === 0) return;

    for (const platform of platforms.values()) {
      platform.minX += dx;
      platform.maxX += dx;
      platform.minZ += dz;
      platform.maxZ += dz;
    }
    for (const ramp of ramps.values()) {
      ramp.start.x += dx;
      ramp.start.z += dz;
      ramp.end.x += dx;
      ramp.end.z += dz;
    }
    for (const wall of walls.values()) {
      wall.minX += dx;
      wall.maxX += dx;
      wall.minZ += dz;
      wall.maxZ += dz;
    }
    for (const zone of interiorZones.values()) {
      zone.minX += dx;
      zone.maxX += dx;
      zone.minZ += dz;
      zone.maxZ += dz;
    }
    for (const obstacle of solidObstacles.values()) {
      obstacle.minX += dx;
      obstacle.maxX += dx;
      obstacle.minZ += dz;
      obstacle.maxZ += dz;
      if (obstacle.type === 'cylinder') {
        obstacle.x += dx;
        obstacle.z += dz;
      } else if (obstacle.type === 'obb') {
        obstacle.centerX += dx;
        obstacle.centerZ += dz;
      }
    }
  }

  function getDebugGeometrySnapshot() {
    return {
      platforms: Array.from(platforms.values()).map((p) => ({ ...p })),
      ramps: Array.from(ramps.values()).map((r) => ({ ...r, start: { ...r.start }, end: { ...r.end } })),
      walls: Array.from(walls.values()).map((w) => ({ ...w })),
      interiorZones: Array.from(interiorZones.values()).map((z) => ({ ...z })),
      solidObstacles: Array.from(solidObstacles.values()).map((o) => ({ ...o })),
    };
  }

  return {
    registerPlatform,
    registerRamp,
    registerWallSegment,
    registerEnterableBuilding,
    addSolidObstacle,
    addSolidObstacles,
    removeSolidObstacle,
    registerPrefabInstance,
    resolveWalkableFloorAt,
    resolveCharacterMove,
    raycastCameraObstacle,
    applyOriginShift,
    getDebugGeometrySnapshot,
  };
}
