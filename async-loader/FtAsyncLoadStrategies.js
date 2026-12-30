// FtAsyncLoadStrategies.js — 可插拔多策略异步流式加载优先级调度核（L1 零 DOM / 零 Three / Import Pure，<=240L）。
// 对标 UE5 AsyncLoading2 / World Partition / Nanite Streaming：4 级静态优先级 + 5 大可组合动态评分策略。

export const FT_ASYNC_PRIORITIES = Object.freeze({
  CRITICAL: 0, // P0 首帧必见
  HIGH: 1,     // P1 相机近景
  NORMAL: 2,   // P2 中远景
  PREFETCH: 3, // P3 预测预加载与后台懒资源
});

export const FT_ASYNC_STRATEGY_IDS = Object.freeze({
  CAMERA_PROXIMITY: 'camera_proximity',
  FRUSTUM_CONE: 'frustum_cone',
  VELOCITY_VM_PREFETCH: 'velocity_vm_prefetch',
  TIERED_LAZY: 'tiered_lazy',
  FIFO_BASELINE: 'fifo_baseline',
  INDEXEDDB_PERSISTENT_CACHE: 'indexeddb_persistent_cache',
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

function norm3(v, fallback = [0, 0, -1]) {
  const x = Number(v?.[0]), y = Number(v?.[1]), z = Number(v?.[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return fallback;
  const len = Math.hypot(x, y, z);
  return len > 1e-6 ? [x / len, y / len, z / len] : fallback;
}

function dist3(a, b) {
  return Math.hypot((a[0] - b[0]), (a[1] - b[1]), (a[2] - b[2]));
}

/** 策略 1：相机周围距离优先 + 包围球屏幕投影占比（近大优先）。 */
export const CameraProximityStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.CAMERA_PROXIMITY,
  label: '相机周围距离优先',
  score(task, cam) {
    if (!task?.boundsCenter || !cam?.eye) return 1.0;
    const d = dist3(cam.eye, task.boundsCenter);
    const radius = Math.max(0.25, Number(task.boundsRadius) || 1.0);
    const screenRatio = radius / Math.max(d, 0.5);
    const proximityScore = 100.0 / (1.0 + d * 0.08);
    return proximityScore + clamp(screenRatio * 42.0, 0, 120);
  },
});

/** 策略 2：视锥前方加权（dot(forward, dir) 视锥内给予 2.5×~3.0× 强加权，背后大幅降权）。 */
export const FrustumConeStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.FRUSTUM_CONE,
  label: '视锥前方加权',
  mode: 'multiplier',
  score(task, cam) {
    if (!task?.boundsCenter || !cam?.eye) return 1.0;
    const dx = task.boundsCenter[0] - cam.eye[0];
    const dy = task.boundsCenter[1] - cam.eye[1];
    const dz = task.boundsCenter[2] - cam.eye[2];
    const d = Math.hypot(dx, dy, dz);
    const radius = Math.max(0.25, Number(task.boundsRadius) || 1.0);
    if (d <= radius * 1.1) return 3.0; // 相机正处包围球内部或紧贴
    const fwd = norm3(cam.forward);
    const cosAng = (dx * fwd[0] + dy * fwd[1] + dz * fwd[2]) / d;
    const halfRad = (clamp(Number(cam.fovDeg) || 60, 20, 140) * 0.5) * (Math.PI / 180);
    const cosCone = Math.cos(Math.min(Math.PI * 0.48, halfRad + Math.atan2(radius, d)));
    if (cosAng >= cosCone) {
      const centerT = clamp((cosAng - cosCone) / Math.max(1e-4, 1.0 - cosCone), 0, 1);
      return 2.5 + 0.5 * centerT; // [2.5×, 3.0×]
    }
    if (cosAng >= 0) return 0.9 + 0.5 * (cosAng / Math.max(1e-4, cosCone));
    return 0.32; // 相机背后降权延后
  },
});

/** 策略 3：相机速度向量 1.5s 预测 + VirtualMesh 簇邻域/粗到精 LOD 预取与转向自动失效判定。 */
export const VelocityAndVmClusterPrefetchStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.VELOCITY_VM_PREFETCH,
  label: '速度预测与 VM 簇邻域预取',
  lookAheadSec: 1.5,
  score(task, cam) {
    if (!task?.boundsCenter || !cam?.eye) return 0;
    const vx = Number(cam.velocity?.[0]) || 0;
    const vy = Number(cam.velocity?.[1]) || 0;
    const vz = Number(cam.velocity?.[2]) || 0;
    const speed = Math.hypot(vx, vy, vz);
    const lookSec = Number(task.lookAheadSec) > 0 ? Number(task.lookAheadSec) : 1.5;
    const predEye = [cam.eye[0] + vx * lookSec, cam.eye[1] + vy * lookSec, cam.eye[2] + vz * lookSec];
    const dNow = dist3(cam.eye, task.boundsCenter);
    const dPred = dist3(predEye, task.boundsCenter);
    let bonus = 0;
    if (speed > 0.25 && dPred < dNow) {
      const approachGain = (dNow - dPred) / Math.max(1.0, dNow);
      bonus += (65.0 / (1.0 + dPred * 0.06)) * clamp(0.4 + approachGain * 1.4, 0, 2.0);
    }
    if (task.isVmCluster || task.decodeType === 'ftvm_cluster') {
      const lod = Math.max(0, Math.trunc(Number(task.lodLevel ?? 0)));
      // 粗到精 LOD：同距离下更粗层级(更高 lodLevel)先到位防空洞，邻域簇额外加分
      bonus += 14.0 + Math.min(lod, 6) * 4.5 + (task.neighborCluster ? 12.0 : 0);
    }
    return bonus;
  },
  shouldCancelStalePrefetch(task, cam) {
    if (!task || task.priority < FT_ASYNC_PRIORITIES.PREFETCH || !task.boundsCenter || !cam?.eye) return false;
    const vx = Number(cam.velocity?.[0]) || 0;
    const vy = Number(cam.velocity?.[1]) || 0;
    const vz = Number(cam.velocity?.[2]) || 0;
    const speed = Math.hypot(vx, vy, vz);
    if (speed < 0.5) return false;
    const dx = task.boundsCenter[0] - cam.eye[0];
    const dy = task.boundsCenter[1] - cam.eye[1];
    const dz = task.boundsCenter[2] - cam.eye[2];
    const dist = Math.hypot(dx, dy, dz);
    const radius = Math.max(0.5, Number(task.boundsRadius) || 1.0);
    if (dist <= radius * 2.0) return false;
    const velDot = (dx * vx + dy * vy + dz * vz) / (dist * speed);
    const fwd = norm3(cam.forward);
    const fwdDot = (dx * fwd[0] + dy * fwd[1] + dz * fwd[2]) / dist;
    // 相机转向远离且已落出视野前方 -> 立即取消过时 P3 预取释放 Worker 槽位
    return velDot < -0.25 && fwdDot < 0.15;
  },
});

/** 策略 4：分层按需懒加载（区分首帧必达 boot/active 与非激活轨道 lazy/inactive_track）。 */
export const TieredLazyStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.TIERED_LAZY,
  label: '分层按需懒加载',
  score(task) {
    const tier = String(task?.tier || 'active');
    if (tier === 'boot' || tier === 'critical') return 90;
    if (tier === 'active') return 20;
    if (tier === 'inactive_track' || tier === 'lazy') return -80;
    return 0;
  },
});

/** 策略 5：传统 FIFO 顺序对照基线（仅按入队先后排序，供压测台 A/B 对比）。 */
export const FifoBaselineStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.FIFO_BASELINE,
  label: '传统顺序基线 (FIFO)',
  ignorePriorityBuckets: true,
  score(task) {
    return -(Number(task?.seq) || 0);
  },
});

/** 策略 6：IndexedDB 本地持久化热缓存策略（命中本地 512MB 有界 LRU 缓存时直接提权至毫秒级本地解压轨，跳过网络往返）。 */
export const IndexedDbPersistentCacheStrategy = Object.freeze({
  id: FT_ASYNC_STRATEGY_IDS.INDEXEDDB_PERSISTENT_CACHE,
  label: 'IndexedDB 持久化热缓存优先',
  score(task, cam) {
    if (!task || task.bypassIndexedDb || task.preferPersistentCache === false) return 0;
    const key = String(task.persistentKey || task.cacheKey || '');
    const isWarmHit = Boolean(task.idbCached || task.persistentCacheHit || (key && typeof cam?.hasPersistentCacheKey === 'function' && cam.hasPersistentCacheKey(key)));
    return isWarmHit ? 180.0 : 0;
  },
});

export const BUILTIN_ASYNC_STRATEGIES = Object.freeze({
  [FT_ASYNC_STRATEGY_IDS.CAMERA_PROXIMITY]: CameraProximityStrategy,
  [FT_ASYNC_STRATEGY_IDS.FRUSTUM_CONE]: FrustumConeStrategy,
  [FT_ASYNC_STRATEGY_IDS.VELOCITY_VM_PREFETCH]: VelocityAndVmClusterPrefetchStrategy,
  [FT_ASYNC_STRATEGY_IDS.TIERED_LAZY]: TieredLazyStrategy,
  [FT_ASYNC_STRATEGY_IDS.FIFO_BASELINE]: FifoBaselineStrategy,
  [FT_ASYNC_STRATEGY_IDS.INDEXEDDB_PERSISTENT_CACHE]: IndexedDbPersistentCacheStrategy,
});

/** 组合多个策略为加权策略链（自动区分加性策略与视锥乘性加权策略）。 */
export function createStrategyChain(entries = [], { name = 'custom_chain' } = {}) {
  const list = entries.map((item) => {
    if (typeof item === 'string') return { strategy: BUILTIN_ASYNC_STRATEGIES[item], weight: 1.0 };
    if (item && typeof item.score === 'function') return { strategy: item, weight: 1.0 };
    if (item?.strategy && typeof item.strategy.score === 'function') return { strategy: item.strategy, weight: Number(item.weight ?? 1.0) };
    return null;
  }).filter((e) => e && e.strategy);

  return Object.freeze({
    id: name,
    entries: Object.freeze(list),
    ignorePriorityBuckets: list.length === 1 && Boolean(list[0].strategy.ignorePriorityBuckets),
    score(task, cam) {
      let additive = 0;
      let mult = 1.0;
      for (let i = 0; i < list.length; i += 1) {
        const { strategy, weight } = list[i];
        const raw = Number(strategy.score(task, cam)) || 0;
        if (strategy.mode === 'multiplier') mult *= (1.0 + (raw - 1.0) * weight);
        else additive += raw * weight;
      }
      if (additive <= 0 && mult !== 1.0) additive = 1.0;
      return additive * Math.max(0.05, mult);
    },
    shouldCancelStalePrefetch(task, cam) {
      for (let i = 0; i < list.length; i += 1) {
        const fn = list[i].strategy.shouldCancelStalePrefetch;
        if (typeof fn === 'function' && fn(task, cam)) return true;
      }
      return false;
    },
  });
}

/** 构造引擎默认推荐策略链：相机周围距离 + 视锥前方 2.5~3× 加权 + 速度/VM 簇预测 + 分层懒加载 + IndexedDB 持久化热缓存。 */
export function createDefaultCameraStreamingStrategies() {
  return createStrategyChain([
    { strategy: CameraProximityStrategy, weight: 1.0 },
    { strategy: FrustumConeStrategy, weight: 1.0 },
    { strategy: VelocityAndVmClusterPrefetchStrategy, weight: 1.0 },
    { strategy: TieredLazyStrategy, weight: 1.0 },
    { strategy: IndexedDbPersistentCacheStrategy, weight: 1.0 },
  ], { name: 'camera_frustum_velocity_vm_default' });
}

/** 比较两个等待任务优先级（返回负数表示 a 优先于 b）。 */
export function compareAsyncTasks(a, b, ignorePriorityBuckets = false) {
  if (!ignorePriorityBuckets && a.priority !== b.priority) return a.priority - b.priority;
  if (a.score !== b.score) return b.score - a.score;
  return a.seq - b.seq;
}
