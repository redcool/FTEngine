// FtMockMathPrimitives.js — 零外部依赖纯 JS 3D 数学基础对象（供 FtMockWeb3dDriver 与无 Three.js 单测共享 · <=100L）。

export function createMockVec2(x = 0, y = 0) {
  const vector = {
    x: Number(x) || 0,
    y: Number(y) || 0,
    set(nextX, nextY) { vector.x = nextX; vector.y = nextY; return vector; },
    copy(other) { vector.x = other.x; vector.y = other.y; return vector; },
    clone() { return createMockVec2(vector.x, vector.y); },
  };
  return vector;
}

export function createMockVec3(x = 0, y = 0, z = 0) {
  const vector = {
    x: Number(x) || 0,
    y: Number(y) || 0,
    z: Number(z) || 0,
    set(nextX, nextY, nextZ) { vector.x = nextX; vector.y = nextY; vector.z = nextZ; return vector; },
    copy(other) { vector.x = other.x; vector.y = other.y; vector.z = other.z; return vector; },
    clone() { return createMockVec3(vector.x, vector.y, vector.z); },
    add(other) { vector.x += other.x; vector.y += other.y; vector.z += other.z; return vector; },
    sub(other) { vector.x -= other.x; vector.y -= other.y; vector.z -= other.z; return vector; },
    length() { return Math.hypot(vector.x, vector.y, vector.z); },
    normalize() {
      const lengthValue = vector.length() || 1;
      vector.x /= lengthValue; vector.y /= lengthValue; vector.z /= lengthValue;
      return vector;
    },
    dot(other) { return vector.x * other.x + vector.y * other.y + vector.z * other.z; },
  };
  return vector;
}

export function createMockVec4(x = 0, y = 0, z = 0, w = 1) {
  const vector = {
    x: Number(x) || 0, y: Number(y) || 0, z: Number(z) || 0, w: Number(w) || 0,
    set(nextX, nextY, nextZ, nextW) {
      vector.x = nextX; vector.y = nextY; vector.z = nextZ; vector.w = nextW;
      return vector;
    },
    clone() { return createMockVec4(vector.x, vector.y, vector.z, vector.w); },
  };
  return vector;
}

export function createMockMat4() {
  const elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const matrix = {
    elements,
    identity() { elements.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); return matrix; },
    copy(other) { elements.set(other.elements); return matrix; },
    clone() { return createMockMat4().copy(matrix); },
  };
  return matrix;
}

export function createMockColor(value = 0xffffff) {
  const hex = typeof value === 'number' ? (value >>> 0) & 0xffffff : 0xffffff;
  const color = {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
    setHex(nextHex) {
      const cleanHex = (nextHex >>> 0) & 0xffffff;
      color.r = ((cleanHex >> 16) & 255) / 255;
      color.g = ((cleanHex >> 8) & 255) / 255;
      color.b = (cleanHex & 255) / 255;
      return color;
    },
    getHex() {
      return (Math.round(color.r * 255) << 16) | (Math.round(color.g * 255) << 8) | Math.round(color.b * 255);
    },
    clone() { return createMockColor(color.getHex()); },
  };
  return color;
}

/** 组装完整的零依赖数学对象构造表，与 IFtWeb3dBackendDriver.math 契约 1:1 对齐。 */
export function createMockMathFactory() {
  return Object.freeze({
    createVec2: createMockVec2,
    createVec3: createMockVec3,
    createVec4: createMockVec4,
    createMat3: () => ({ elements: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]) }),
    createMat4: createMockMat4,
    createQuat: (x = 0, y = 0, z = 0, w = 1) => ({
      x, y, z, w,
      set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; },
    }),
    createEuler: (x = 0, y = 0, z = 0, order = 'XYZ') => ({ x, y, z, order }),
    createBox3: (min = createMockVec3(Infinity, Infinity, Infinity), max = createMockVec3(-Infinity, -Infinity, -Infinity)) => ({ min, max }),
    createSphere: (center = createMockVec3(), radius = -1) => ({ center, radius }),
    createRay: (origin = createMockVec3(), direction = createMockVec3(0, 0, -1)) => ({ origin, direction }),
    createFrustum: () => ({ planes: [] }),
    createColor: createMockColor,
  });
}
