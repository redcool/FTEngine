// ProxyVolumeContract.js — L1 核心层代理体积形态与单位盒几何契约（解耦 physics/ 与 rendering/box-render）。

export const PROXY_VOLUME_SHAPES = Object.freeze({
  QUAD: 'quad',
  BOX: 'box',
  SPHERE: 'sphere',
});

export const PROXY_CULL_MODES = Object.freeze({
  NONE: 'DoubleSide',
  FRONT: 'FrontSide',
  BACK: 'BackSide',
});

/**
 * 构建单位 3D OBB 代理盒几何数据（局部 [-0.5..+0.5]^3，BackSide + depthWrite=false）。
 */
export function buildProxyBoxGeometry() {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5,  0.5, -0.5, -0.5,  0.5,  0.5, -0.5, -0.5,  0.5, -0.5,
    -0.5, -0.5,  0.5,  0.5, -0.5,  0.5,  0.5,  0.5,  0.5, -0.5,  0.5,  0.5,
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return {
    shape: PROXY_VOLUME_SHAPES.BOX,
    vertexCount: 8,
    triangleCount: 12,
    frustumCulled: true,
    side: PROXY_CULL_MODES.BACK,
    depthWrite: false,
    depthTest: false,
    positions,
    indices,
    byteLength: positions.byteLength + indices.byteLength,
  };
}
