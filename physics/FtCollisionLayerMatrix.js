// FtCollisionLayerMatrix.js — 32×32 对称位掩码物理碰撞过滤矩阵（对齐 Unity Layer Collision Matrix · O(1) 零 GC · <= 200L）。

export const FT_MAX_COLLISION_LAYERS = 32;
export const FT_COLLISION_MATRIX_SCHEMA = 'ft.physics.collision-matrix/v1';

export const FT_DEFAULT_COLLISION_LAYER_NAMES = Object.freeze([
  'Default', 'Player', 'Enemy', 'Projectile', 'Vehicle', 'Terrain', 'Trigger', 'Ragdoll',
  'Debris', 'Interactable', 'CameraCollision', 'CameraDither', 'Water', 'Foliage', 'Destructible', 'Npc',
  'UserLayer16', 'UserLayer17', 'UserLayer18', 'UserLayer19', 'UserLayer20', 'UserLayer21', 'UserLayer22', 'UserLayer23',
  'UserLayer24', 'UserLayer25', 'UserLayer26', 'UserLayer27', 'UserLayer28', 'UserLayer29', 'UserLayer30', 'UserLayer31',
]);

export const FT_COLLISION_MATRIX_PRESETS = Object.freeze({
  STANDARD_ACTION: 'standard_action',
  WASTELAND_VEHICLE: 'wasteland_vehicle',
  ALL_ENABLED: 'all_enabled',
  ALL_DISABLED: 'all_disabled',
});

const ALL_BITS_MASK = 0xffffffff;
const isValidLayerIndex = (index) => Number.isInteger(index) && index >= 0 && index < FT_MAX_COLLISION_LAYERS;

export class FtCollisionLayerMatrix {
  constructor(options = {}) {
    this._masks = new Uint32Array(FT_MAX_COLLISION_LAYERS);
    this._layerNames = FT_DEFAULT_COLLISION_LAYER_NAMES.slice();
    this._nameToIndex = new Map();
    if (Array.isArray(options.layerNames)) {
      for (let i = 0; i < Math.min(FT_MAX_COLLISION_LAYERS, options.layerNames.length); i += 1) {
        const cleaned = String(options.layerNames[i] ?? '').trim();
        if (cleaned) this._layerNames[i] = cleaned;
      }
    }
    this._rebuildNameIndex();
    this.applyPreset(options.preset || FT_COLLISION_MATRIX_PRESETS.STANDARD_ACTION);
    if (options.initialState) this.fromJSON(options.initialState);
  }

  _rebuildNameIndex() {
    this._nameToIndex.clear();
    for (let i = 0; i < FT_MAX_COLLISION_LAYERS; i += 1) this._nameToIndex.set(this._layerNames[i].toLowerCase(), i);
  }

  getLayerIndex(layerRef) {
    if (typeof layerRef === 'number') return isValidLayerIndex(layerRef) ? layerRef : -1;
    if (typeof layerRef === 'string') {
      const idx = this._nameToIndex.get(layerRef.trim().toLowerCase());
      return idx === undefined ? -1 : idx;
    }
    return -1;
  }

  getLayerName(layerIndex) { return isValidLayerIndex(layerIndex) ? this._layerNames[layerIndex] : null; }
  getLayerNames() { return this._layerNames.slice(); }
  getLayerBit(layerRef) { const idx = this.getLayerIndex(layerRef); return idx >= 0 ? ((1 << idx) >>> 0) : 0; }

  setLayerName(layerIndex, nextName) {
    if (!isValidLayerIndex(layerIndex)) throw new RangeError(`层索引超出 [0, 31] 范围: ${layerIndex}`);
    const trimmed = String(nextName ?? '').trim();
    if (!trimmed) throw new Error('层名称不能为空字符串');
    const existingIdx = this._nameToIndex.get(trimmed.toLowerCase());
    if (existingIdx !== undefined && existingIdx !== layerIndex) {
      throw new Error(`层名称冲突: "${trimmed}" 已绑定至层 ${existingIdx}`);
    }
    this._layerNames[layerIndex] = trimmed;
    this._rebuildNameIndex();
    return layerIndex;
  }

  /** 设置两层碰撞开关，强制维护 32×32 对称位掩码不变式。 */
  setCollision(layerA, layerB, enabled = true) {
    const idxA = this.getLayerIndex(layerA);
    const idxB = this.getLayerIndex(layerB);
    if (idxA < 0 || idxB < 0) throw new RangeError(`无效碰撞层引用: layerA=${String(layerA)}, layerB=${String(layerB)}`);
    const bitA = (1 << idxA) >>> 0;
    const bitB = (1 << idxB) >>> 0;
    if (enabled) {
      this._masks[idxA] = (this._masks[idxA] | bitB) >>> 0;
      this._masks[idxB] = (this._masks[idxB] | bitA) >>> 0;
    } else {
      this._masks[idxA] = (this._masks[idxA] & ~bitB) >>> 0;
      this._masks[idxB] = (this._masks[idxB] & ~bitA) >>> 0;
    }
    return Boolean(enabled);
  }

  /** 热路径 O(1) 零 GC 索引碰撞判定。 */
  shouldCollideByIndex(idxA, idxB) {
    if ((idxA | idxB) < 0 || idxA >= FT_MAX_COLLISION_LAYERS || idxB >= FT_MAX_COLLISION_LAYERS) return false;
    return ((this._masks[idxA] >>> idxB) & 1) === 1;
  }

  /** 通用 O(1) 零 GC 碰撞过滤（支持层索引 0..31 或层名称）。 */
  shouldCollide(layerA, layerB) {
    const idxA = typeof layerA === 'number' ? layerA : this.getLayerIndex(layerA);
    const idxB = typeof layerB === 'number' ? layerB : this.getLayerIndex(layerB);
    return this.shouldCollideByIndex(idxA, idxB);
  }

  /** 一次位运算检查目标层是否与候选位掩码存在任意可碰撞交集。 */
  shouldCollideWithMask(layerRef, targetMask) {
    const idx = typeof layerRef === 'number' ? layerRef : this.getLayerIndex(layerRef);
    if (idx < 0 || idx >= FT_MAX_COLLISION_LAYERS) return false;
    return ((this._masks[idx] & (targetMask >>> 0)) >>> 0) !== 0;
  }

  getCollisionMask(layerRef) {
    const idx = typeof layerRef === 'number' ? layerRef : this.getLayerIndex(layerRef);
    return idx >= 0 && idx < FT_MAX_COLLISION_LAYERS ? this._masks[idx] : 0;
  }

  applyPreset(presetName = FT_COLLISION_MATRIX_PRESETS.STANDARD_ACTION) {
    if (presetName === FT_COLLISION_MATRIX_PRESETS.ALL_ENABLED) { this._masks.fill(ALL_BITS_MASK); return this; }
    if (presetName === FT_COLLISION_MATRIX_PRESETS.ALL_DISABLED) { this._masks.fill(0); return this; }
    // 常规动作/废土载具默认先全开，再按职责剥离易炸堆或误阻挡的组合
    this._masks.fill(ALL_BITS_MASK);
    const disablePairs = [
      [3, 3], [3, 6], [6, 5], [6, 6], [6, 8], // 子弹互不拦、Trigger 不误触地形与碎片
      [7, 7], [7, 1], [8, 1], [8, 2], [8, 3], // 布娃娃不自撞防炸堆，碎片不卡角色与子弹
      [10, 11], [10, 1], [10, 6], [10, 8],    // 相机防穿墙与 Dither 透视层严格解耦
    ];
    if (presetName === FT_COLLISION_MATRIX_PRESETS.WASTELAND_VEHICLE) {
      disablePairs.push([8, 4], [13, 4]); // 废土载具高速压过碎片/低矮植被不触发翻车硬停
    }
    for (let i = 0; i < disablePairs.length; i += 1) this.setCollision(disablePairs[i][0], disablePairs[i][1], false);
    return this;
  }

  toJSON() {
    return {
      schemaVersion: FT_COLLISION_MATRIX_SCHEMA,
      layerCount: FT_MAX_COLLISION_LAYERS,
      layerNames: this._layerNames.slice(),
      masks: Array.from(this._masks),
    };
  }

  fromJSON(serialized) {
    if (!serialized || typeof serialized !== 'object') {
      throw new Error('FtCollisionLayerMatrix.fromJSON 需要有效的对象输入');
    }
    if (Array.isArray(serialized.layerNames)) {
      const nextNames = FT_DEFAULT_COLLISION_LAYER_NAMES.slice();
      for (let i = 0; i < Math.min(FT_MAX_COLLISION_LAYERS, serialized.layerNames.length); i += 1) {
        const cleaned = String(serialized.layerNames[i] ?? '').trim();
        if (cleaned) nextNames[i] = cleaned;
      }
      this._layerNames = nextNames;
      this._rebuildNameIndex();
    }
    if (Array.isArray(serialized.masks)) {
      this._masks.fill(0);
      // 反序列化按上三角回写，自动修复手工编辑可能引入的非对称脏位
      const count = Math.min(FT_MAX_COLLISION_LAYERS, serialized.masks.length);
      for (let row = 0; row < count; row += 1) {
        const rowMask = (Number(serialized.masks[row]) >>> 0);
        for (let col = row; col < count; col += 1) {
          if (((rowMask >>> col) & 1) === 1) this.setCollision(row, col, true);
        }
      }
    }
    return this;
  }

  clone() { return new FtCollisionLayerMatrix({ initialState: this.toJSON() }); }
}

export function createFtCollisionLayerMatrix(options = {}) { return new FtCollisionLayerMatrix(options); }
