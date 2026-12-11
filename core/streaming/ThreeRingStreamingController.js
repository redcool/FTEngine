// ThreeRingStreamingController.js — 大世界同心三环流式调度器（近全精 0~200m / 中 HLOD 200~800m / 远地标 800m~5km）。
// 职责：
//   1. 与 FTCommonTools/world-streaming 100m 区块坐标系与整格原点漂移契约 100% 对齐，支持 O(1) applyOriginShift(dx, dy, dz)（0.000000m 误差）。
//   2. Tier 0 近环（0~200m）全精度资产 + 碰撞/AI/植被；Tier 1 中环（200~800m）无缝承接离线 hlod-bake-pipeline 产出的
//      .hlod.json/.hlod.glb（每 100m 区块 1~2 DrawCall + 低清 KTX2），带滞回防抖与“先就位中环再卸近环”零视觉空洞保障。
//   3. Tier 2 远环（800m~5km）常驻巨型地标表（如 MIL-05 巨炮、高架主塔）+ 八面体 Impostor 代理 + 远景地形 Clipmap 环级参数。
//   4. 帧挂载时间片节流（<= 2.5ms/帧）防跨区块掉帧，并提供非开发态严格 0 加载的 FTEditor 一键区块 HLOD 烘焙钩子契约。

export const WORLD_RING_TIERS = Object.freeze({
  NEAR_FULL: 0,
  MID_HLOD: 1,
  FAR_LANDMARK: 2,
});

export const DEFAULT_THREE_RING_CONFIG = Object.freeze({
  chunkSizeMeters: 100,
  nearEnterMeters: 200,
  nearExitMeters: 225, // 25m 滞回防边界震荡
  midEnterMeters: 800,
  midExitMeters: 850,  // 50m 滞回防边界震荡
  farLandmarkMaxMeters: 5000,
  frameMountBudgetMs: 2.5,
  maxMountsPerFrame: 8,
});

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function formatRingChunkKey(chunkX, chunkZ) {
  return `${chunkX}_${chunkZ}`;
}

/**
 * 校验并规范化中环区块 .hlod.json 元数据（兼容离线 hlod-bake-pipeline 产出与开发态缺省回退）。
 */
export function normalizeChunkHlodMetadata(rawMeta, chunkX = 0, chunkZ = 0) {
  const key = rawMeta?.chunkKey ? String(rawMeta.chunkKey) : formatRingChunkKey(chunkX, chunkZ);
  return Object.freeze({
    chunkKey: key,
    tier: WORLD_RING_TIERS.MID_HLOD,
    ringRangeMeters: Array.isArray(rawMeta?.ringRangeMeters) && rawMeta.ringRangeMeters.length === 2
      ? [sanitizeFinite(rawMeta.ringRangeMeters[0], 200), sanitizeFinite(rawMeta.ringRangeMeters[1], 800)]
      : [200, 800],
    drawCallCount: Math.max(1, Math.min(2, Math.floor(sanitizeFinite(rawMeta?.drawCallCount, 1)))),
    sourceTriangles: Math.max(0, Math.floor(sanitizeFinite(rawMeta?.sourceTriangles, 0))),
    hlodTriangles: Math.max(0, Math.floor(sanitizeFinite(rawMeta?.hlodTriangles, 0))),
    reductionRatio: Math.max(0, Math.min(1, sanitizeFinite(rawMeta?.reductionRatio, 0.72))),
    hlodGlbUrl: rawMeta?.hlodGlbUrl ? String(rawMeta.hlodGlbUrl) : null,
    sharedTextureKtx2: rawMeta?.sharedTextureKtx2 ? String(rawMeta.sharedTextureKtx2) : null,
    boundingSphere: rawMeta?.boundingSphere || null,
    isProceduralFallback: !rawMeta?.hlodGlbUrl,
  });
}

/**
 * 计算远景地形 Clipmap 同心环级参数（覆盖 0m → 5km，外环步距逐级翻倍）。
 */
export function computeTerrainClipmapRings(cameraPos, ringCount = 5, baseExtentMeters = 160) {
  const cx = sanitizeFinite(cameraPos?.x, 0);
  const cz = sanitizeFinite(cameraPos?.z, 0);
  const rings = [];
  let innerRadius = 0;
  for (let i = 0; i < Math.max(1, Math.floor(ringCount)); i += 1) {
    const outerRadius = baseExtentMeters * Math.pow(2, i);
    const gridSpacing = Math.pow(2, i + 1); // 2m, 4m, 8m, 16m, 32m
    // 按格距吸附中心，防止地形顶点随相机移动发生游泳抖动
    const snappedX = Math.floor(cx / gridSpacing) * gridSpacing;
    const snappedZ = Math.floor(cz / gridSpacing) * gridSpacing;
    rings.push({
      level: i,
      innerRadiusMeters: innerRadius,
      outerRadiusMeters: outerRadius,
      vertexSpacingMeters: gridSpacing,
      centerX: snappedX,
      centerZ: snappedZ,
    });
    innerRadius = outerRadius;
  }
  return rings;
}

/**
 * 为 FTEditor 提供开发态一键区块 HLOD 烘焙命令钩子（严格遵守非开发态 0 加载红线）。
 */
export function createHlodBakeEditorHook({ isDevMode = false, onDispatchCommand = null } = {}) {
  if (!isDevMode) {
    return Object.freeze({
      enabled: false,
      requestChunkHlodBake() {
        return { accepted: false, reason: 'production-disabled' };
      },
    });
  }

  return Object.freeze({
    enabled: true,
    requestChunkHlodBake(chunkKey, options = {}) {
      const cleanKey = String(chunkKey || '').trim();
      if (!cleanKey) {
        return { accepted: false, reason: 'invalid-chunk-key' };
      }
      const command = {
        action: 'bake-chunk-hlod',
        chunkKey: cleanKey,
        targetRatio: Math.max(0.05, Math.min(0.6, sanitizeFinite(options.targetRatio, 0.25))),
        textureSize: options.textureSize === 512 ? 512 : 256,
        textureProfile: 'etc1s',
        outputRelativePath: `SharedAssets/hlod/${cleanKey}`,
      };
      if (typeof onDispatchCommand === 'function') {
        onDispatchCommand(command);
      }
      return { accepted: true, command };
    },
  });
}

/**
 * 创建同心三环大世界流式调度器。
 */
export function createThreeRingStreamingController(options = {}) {
  const cfg = {
    chunkSizeMeters: Math.max(16, sanitizeFinite(options.chunkSizeMeters, DEFAULT_THREE_RING_CONFIG.chunkSizeMeters)),
    nearEnterMeters: Math.max(32, sanitizeFinite(options.nearEnterMeters, DEFAULT_THREE_RING_CONFIG.nearEnterMeters)),
    nearExitMeters: Math.max(40, sanitizeFinite(options.nearExitMeters, DEFAULT_THREE_RING_CONFIG.nearExitMeters)),
    midEnterMeters: Math.max(128, sanitizeFinite(options.midEnterMeters, DEFAULT_THREE_RING_CONFIG.midEnterMeters)),
    midExitMeters: Math.max(160, sanitizeFinite(options.midExitMeters, DEFAULT_THREE_RING_CONFIG.midExitMeters)),
    farLandmarkMaxMeters: Math.max(500, sanitizeFinite(options.farLandmarkMaxMeters, DEFAULT_THREE_RING_CONFIG.farLandmarkMaxMeters)),
    frameMountBudgetMs: Math.max(0.25, sanitizeFinite(options.frameMountBudgetMs, DEFAULT_THREE_RING_CONFIG.frameMountBudgetMs)),
    maxMountsPerFrame: Math.max(1, Math.floor(sanitizeFinite(options.maxMountsPerFrame, DEFAULT_THREE_RING_CONFIG.maxMountsPerFrame))),
  };
  if (cfg.nearExitMeters < cfg.nearEnterMeters) cfg.nearExitMeters = cfg.nearEnterMeters + 20;
  if (cfg.midExitMeters < cfg.midEnterMeters) cfg.midExitMeters = cfg.midEnterMeters + 40;

  const onMountNearChunk = typeof options.onMountNearChunk === 'function' ? options.onMountNearChunk : () => true;
  const onUnmountNearChunk = typeof options.onUnmountNearChunk === 'function' ? options.onUnmountNearChunk : () => {};
  const onMountMidHlod = typeof options.onMountMidHlod === 'function' ? options.onMountMidHlod : () => true;
  const onUnmountMidHlod = typeof options.onUnmountMidHlod === 'function' ? options.onUnmountMidHlod : () => {};

  // FP64 原点漂移偏置，保证 applyOriginShift O(1) 且 0.000000m 误差
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;

  const hlodManifestByKey = new Map(); // chunkKey -> normalized .hlod.json
  const nearLoaded = new Map();        // chunkKey -> { chunkX, chunkZ, handle }
  const midHlodLoaded = new Map();     // chunkKey -> { chunkX, chunkZ, meta, handle }
  const landmarks = new Map();         // id -> { id, name, logicalPos, radiusMeters, impostorSlices, minVisibleDist, maxVisibleDist }

  let pendingQueue = [];
  let totalMounts = 0;
  let totalUnmounts = 0;
  let zeroHoleTransitions = 0;
  let maxUpdateDurationMs = 0;

  function registerChunkHlodManifest(manifestOrList) {
    const list = Array.isArray(manifestOrList)
      ? manifestOrList
      : Array.isArray(manifestOrList?.chunks)
        ? manifestOrList.chunks
        : manifestOrList
          ? [manifestOrList]
          : [];
    let count = 0;
    for (const item of list) {
      const meta = normalizeChunkHlodMetadata(item);
      hlodManifestByKey.set(meta.chunkKey, meta);
      count += 1;
    }
    return count;
  }

  function registerLandmark(spec) {
    if (!spec || !spec.id) throw new Error('registerLandmark 需要非空 id');
    const id = String(spec.id);
    // 存入逻辑坐标（扣除当前原点漂移），保证漂移后位置绝对恒定
    const wx = sanitizeFinite(spec.x ?? spec.position?.x, 0);
    const wy = sanitizeFinite(spec.y ?? spec.position?.y, 0);
    const wz = sanitizeFinite(spec.z ?? spec.position?.z, 0);
    const record = {
      id,
      name: String(spec.name || id),
      logicalX: wx - originShiftX,
      logicalY: wy - originShiftY,
      logicalZ: wz - originShiftZ,
      heightMeters: Math.max(5, sanitizeFinite(spec.heightMeters, 80)),
      radiusMeters: Math.max(2, sanitizeFinite(spec.radiusMeters, 30)),
      impostorSlices: Math.max(4, Math.floor(sanitizeFinite(spec.impostorSlices, 8))), // 八面体 Impostor 切片
      minVisibleDist: Math.max(0, sanitizeFinite(spec.minVisibleDist, cfg.nearEnterMeters * 0.8)),
      maxVisibleDist: Math.max(cfg.midEnterMeters, sanitizeFinite(spec.maxVisibleDist, cfg.farLandmarkMaxMeters)),
    };
    landmarks.set(id, record);
    return record;
  }

  function getLandmarkRenderPosition(id) {
    const lm = landmarks.get(String(id));
    if (!lm) return null;
    return {
      x: lm.logicalX + originShiftX,
      y: lm.logicalY + originShiftY,
      z: lm.logicalZ + originShiftZ,
    };
  }

  function chunkCenterLogical(chunkX, chunkZ) {
    return {
      x: (chunkX + 0.5) * cfg.chunkSizeMeters,
      z: (chunkZ + 0.5) * cfg.chunkSizeMeters,
    };
  }

  function chunkRenderOrigin(chunkX, chunkZ) {
    return {
      x: chunkX * cfg.chunkSizeMeters + originShiftX,
      y: originShiftY,
      z: chunkZ * cfg.chunkSizeMeters + originShiftZ,
    };
  }

  /**
   * 按相机世界位置执行三环流式规划与时间片挂载（确保近↔中切换零视觉空洞，且 5km 地标常驻可见）。
   */
  function update(cameraWorldPos, options = {}) {
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const t0 = nowFn();
    const budgetMs = Math.max(0.1, sanitizeFinite(options.frameMountBudgetMs, cfg.frameMountBudgetMs));
    const maxMounts = Math.max(1, Math.floor(sanitizeFinite(options.maxMountsPerFrame, cfg.maxMountsPerFrame)));

    const camLx = sanitizeFinite(cameraWorldPos?.x, 0) - originShiftX;
    const camLz = sanitizeFinite(cameraWorldPos?.z, 0) - originShiftZ;

    const centerCx = Math.floor(camLx / cfg.chunkSizeMeters);
    const centerCz = Math.floor(camLz / cfg.chunkSizeMeters);
    const scanRadiusChunks = Math.ceil(cfg.midExitMeters / cfg.chunkSizeMeters) + 1;

    const desiredNear = new Set();
    const desiredMid = new Set();
    const mountTasks = [];

    for (let dz = -scanRadiusChunks; dz <= scanRadiusChunks; dz += 1) {
      for (let dx = -scanRadiusChunks; dx <= scanRadiusChunks; dx += 1) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const key = formatRingChunkKey(cx, cz);
        const c = chunkCenterLogical(cx, cz);
        const dist = Math.hypot(c.x - camLx, c.z - camLz);

        const isCurrentlyNear = nearLoaded.has(key);
        const isCurrentlyMid = midHlodLoaded.has(key);

        // 滞回判断近环与中环归属
        const shouldBeNear = isCurrentlyNear ? dist <= cfg.nearExitMeters : dist <= cfg.nearEnterMeters;
        const shouldBeMid = !shouldBeNear && (isCurrentlyMid ? dist <= cfg.midExitMeters : dist <= cfg.midEnterMeters);

        if (shouldBeNear) {
          desiredNear.add(key);
          if (!isCurrentlyNear) {
            mountTasks.push({ kind: 'near', key, chunkX: cx, chunkZ: cz, dist, priority: 0 });
          }
        } else if (shouldBeMid) {
          desiredMid.add(key);
          if (!isCurrentlyMid) {
            mountTasks.push({ kind: 'mid', key, chunkX: cx, chunkZ: cz, dist, priority: 1 });
          }
        }
      }
    }

    // 优先挂载近环，其次按距相机由近到远挂载中环 HLOD，受帧时间片与每帧数量上限双节流
    mountTasks.sort((a, b) => a.priority - b.priority || a.dist - b.dist);

    let mountedThisFrame = 0;
    const deferredTasks = [];

    for (let i = 0; i < mountTasks.length; i += 1) {
      const task = mountTasks[i];
      if (mountedThisFrame >= maxMounts || (mountedThisFrame > 0 && nowFn() - t0 >= budgetMs)) {
        deferredTasks.push(task);
        continue;
      }

      const renderOrigin = chunkRenderOrigin(task.chunkX, task.chunkZ);
      if (task.kind === 'near') {
        const handle = onMountNearChunk({ chunkKey: task.key, chunkX: task.chunkX, chunkZ: task.chunkZ, renderOrigin });
        nearLoaded.set(task.key, { chunkX: task.chunkX, chunkZ: task.chunkZ, handle });
        // 近环就位后若存在旧中环 HLOD，立即平稳卸除（无缝切换无重叠）
        if (midHlodLoaded.has(task.key)) {
          const oldMid = midHlodLoaded.get(task.key);
          midHlodLoaded.delete(task.key);
          onUnmountMidHlod({ chunkKey: task.key, handle: oldMid.handle });
          totalUnmounts += 1;
          zeroHoleTransitions += 1;
        }
      } else {
        const meta = hlodManifestByKey.get(task.key) || normalizeChunkHlodMetadata(null, task.chunkX, task.chunkZ);
        const handle = onMountMidHlod({ chunkKey: task.key, chunkX: task.chunkX, chunkZ: task.chunkZ, renderOrigin, meta });
        midHlodLoaded.set(task.key, { chunkX: task.chunkX, chunkZ: task.chunkZ, meta, handle });
      }
      mountedThisFrame += 1;
      totalMounts += 1;
    }

    pendingQueue = deferredTasks;

    // 零视觉空洞卸载策略：
    // 若一个近环区块需要降级到中环，必须确认其中环 HLOD 已挂载完毕后才卸载近环！
    let unmountedThisFrame = 0;
    for (const [key, entry] of Array.from(nearLoaded.entries())) {
      if (desiredNear.has(key)) continue;
      if (desiredMid.has(key) && !midHlodLoaded.has(key)) {
        // 中环 HLOD 尚未因时间片挂载完：临时保留近环 1 帧，杜绝出现空白洞！
        continue;
      }
      nearLoaded.delete(key);
      onUnmountNearChunk({ chunkKey: key, chunkX: entry.chunkX, chunkZ: entry.chunkZ, handle: entry.handle });
      unmountedThisFrame += 1;
      totalUnmounts += 1;
      if (desiredMid.has(key)) zeroHoleTransitions += 1;
    }

    for (const [key, entry] of Array.from(midHlodLoaded.entries())) {
      if (desiredMid.has(key)) continue;
      if (desiredNear.has(key) && !nearLoaded.has(key)) {
        // 近环尚未就位，保留中环防止空洞
        continue;
      }
      midHlodLoaded.delete(key);
      onUnmountMidHlod({ chunkKey: key, chunkX: entry.chunkX, chunkZ: entry.chunkZ, handle: entry.handle });
      unmountedThisFrame += 1;
      totalUnmounts += 1;
    }

    // Tier 2 远环巨型地标评估（覆盖至 5km 远眺）
    const visibleLandmarks = [];
    for (const lm of landmarks.values()) {
      const dist = Math.hypot(lm.logicalX - camLx, lm.logicalZ - camLz);
      if (dist <= lm.maxVisibleDist) {
        const useImpostor = dist >= cfg.midEnterMeters;
        visibleLandmarks.push({
          id: lm.id,
          name: lm.name,
          distanceMeters: dist,
          renderPosition: {
            x: lm.logicalX + originShiftX,
            y: lm.logicalY + originShiftY,
            z: lm.logicalZ + originShiftZ,
          },
          heightMeters: lm.heightMeters,
          radiusMeters: lm.radiusMeters,
          representation: useImpostor ? 'octahedral-impostor' : 'proxy-mesh',
          impostorSlices: lm.impostorSlices,
        });
      }
    }
    visibleLandmarks.sort((a, b) => a.distanceMeters - b.distanceMeters);

    const clipmapRings = computeTerrainClipmapRings(cameraWorldPos, 5, 160);
    const elapsedMs = nowFn() - t0;
    if (elapsedMs > maxUpdateDurationMs) maxUpdateDurationMs = elapsedMs;

    return {
      nearChunkKeys: Array.from(nearLoaded.keys()),
      midHlodChunkKeys: Array.from(midHlodLoaded.keys()),
      visibleLandmarks,
      clipmapRings,
      mountedThisFrame,
      unmountedThisFrame,
      pendingMountCount: pendingQueue.length,
      elapsedMs,
    };
  }

  /**
   * 100m 整格原点漂移（O(1) FP64 偏置，0.000000m 误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originShiftX += sanitizeFinite(dx, 0);
    originShiftY += sanitizeFinite(dy, 0);
    originShiftZ += sanitizeFinite(dz, 0);
  }

  function getStats() {
    let midDrawCalls = 0;
    for (const entry of midHlodLoaded.values()) {
      midDrawCalls += entry.meta.drawCallCount;
    }
    return {
      config: { ...cfg },
      nearCount: nearLoaded.size,
      midHlodCount: midHlodLoaded.size,
      midHlodDrawCalls: midDrawCalls,
      landmarkCount: landmarks.size,
      pendingMountCount: pendingQueue.length,
      totalMounts,
      totalUnmounts,
      zeroHoleTransitions,
      maxUpdateDurationMs,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
    };
  }

  return {
    config: cfg,
    registerChunkHlodManifest,
    registerLandmark,
    getLandmarkRenderPosition,
    update,
    applyOriginShift,
    getStats,
  };
}
