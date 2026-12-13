// PrefabAssembly.test.mjs — FTEngine/prefab-assembly 全量纯逻辑单元测试（含与 WalkableSurfaceResolver 高度感知联动）。

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COLLIDER_TYPES,
  PREFAB_CATEGORIES,
  attachPrefabInstanceToSurfaceResolver,
  createPrefabRegistry,
  validatePrefabDefinition,
} from '../world/prefab-assembly/index.js';
import { createWalkableSurfaceResolver } from '../animation/character-camera-rig/WalkableSurfaceResolver.js';

test('PrefabValidator 硬门禁：严禁无碰撞体的实体家具/道具/建筑与缺程序化回退的定义通过校验', () => {
  // 1. 实体家具无 colliders -> 必须拦截失败
  const badChair = validatePrefabDefinition({
    id: 'broken_chair_no_collider',
    category: PREFAB_CATEGORIES.FURNITURE,
    visual: {
      glbUrl: '/shared-assets/glb/props/chair.glb',
      proceduralFallback: { shape: 'box', size: [0.6, 0.9, 0.6] },
    },
    colliders: [],
  });
  assert.equal(badChair.valid, false);
  assert.ok(badChair.errors.some((msg) => msg.includes('colliders 不能为空')));

  // 2. 显式声明 isPassThrough: true 的地毯/装饰允许空 colliders
  const validRug = validatePrefabDefinition({
    id: 'floor_rug',
    category: PREFAB_CATEGORIES.FURNITURE,
    isPassThrough: true,
    visual: {
      proceduralFallback: { shape: 'box', size: [2.0, 0.02, 1.4] },
    },
    colliders: [],
  });
  assert.equal(validRug.valid, true);

  // 3. 缺少 proceduralFallback -> 必须拦截（守牢 --no-commercial 回退红线）
  const badNoFallback = validatePrefabDefinition({
    id: 'missing_fallback_crate',
    category: PREFAB_CATEGORIES.PROP,
    visual: { glbUrl: '/shared-assets/glb/props/crate.glb' },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [1, 1, 1], minY: 0, maxY: 1 }],
  });
  assert.equal(badNoFallback.valid, false);
  assert.ok(badNoFallback.errors.some((msg) => msg.includes('proceduralFallback')));

  // 4. 注册表 register() 对非法定义直接抛错
  const registry = createPrefabRegistry();
  assert.throws(
    () =>
      registry.register({
        id: 'illegal_table',
        category: PREFAB_CATEGORIES.FURNITURE,
        visual: { proceduralFallback: { shape: 'box', size: [1.8, 0.8, 0.9] } },
        colliders: [],
      }),
    /Prefab 校验失败/
  );
});

test('PrefabRegistry 旋转变换 worldColliders + WalkableSurfaceResolver 1楼精准挡人而楼顶(y=3.8m)绝不误挡', () => {
  const registry = createPrefabRegistry();
  registry.registerMany([
    {
      id: 'steelbone_workbench',
      category: PREFAB_CATEGORIES.FURNITURE,
      audioTag: 'metal',
      visual: {
        glbUrl: '/shared-assets/glb/props/workbench.glb',
        preserveDoubleSide: true,
        proceduralFallback: { shape: 'box', size: [2.4, 1.1, 0.8] },
      },
      colliders: [{ id: 'body', type: COLLIDER_TYPES.BOX, size: [2.4, 1.1, 0.8], minY: 0, maxY: 1.1 }],
      sockets: { lantern: { x: 0.9, y: 1.1, z: 0 } },
      interact: { offset: { x: 0, y: 0.9, z: 0.9 }, radiusMeters: 1.6, promptText: '整备工作台' },
    },
    {
      id: 'oil_drum_cylinder',
      category: PREFAB_CATEGORIES.PROP,
      visual: {
        proceduralFallback: { shape: 'cylinder', radius: 0.45, height: 1.15 },
      },
      colliders: [{ id: 'drum', type: COLLIDER_TYPES.CYLINDER, radius: 0.45, minY: 0, maxY: 1.15 }],
    },
  ]);

  // 将宽 2.4m × 深 0.8m 的工作台旋转 90°（Math.PI / 2），旋转后 X 方向变为 0.8m、Z 方向变为 2.4m！
  const bench = registry.instantiate('steelbone_workbench', {
    position: { x: 2.0, y: 0, z: 0 },
    rotationY: Math.PI * 0.5,
    scale: 1,
  });
  const col = bench.worldColliders[0];
  assert.equal(col.type, 'box');
  assert.ok(Math.abs(col.maxX - col.minX - 0.8) < 1e-3, `旋转90°后X宽应为0.8m，实测 ${col.maxX - col.minX}`);
  assert.ok(Math.abs(col.maxZ - col.minZ - 2.4) < 1e-3, `旋转90°后Z长应为2.4m，实测 ${col.maxZ - col.minZ}`);
  assert.equal(col.minY, 0);
  assert.equal(col.maxY, 1.1);
  // 校验挂点与交互点同步随 rotationY 旋转
  assert.ok(Math.abs(bench.sockets.lantern.z - -0.9) < 1e-3);
  assert.ok(Math.abs(bench.interactPoint.position.x - 2.9) < 1e-3);

  const drum = registry.instantiate('oil_drum_cylinder', {
    position: { x: -1.5, y: 0, z: 0 },
    rotationY: 0,
  });

  // 搭建带 3.8m 楼顶平台的可走建筑，并 1 行注册工作台与油桶
  const resolver = createWalkableSurfaceResolver({ baseGroundY: 0, characterHeightMeters: 1.75 });
  resolver.registerPlatform({
    id: 'house_rooftop',
    minX: -5,
    maxX: 5,
    minZ: -5,
    maxZ: 5,
    bottomY: 3.55,
    topY: 3.8,
  });
  attachPrefabInstanceToSurfaceResolver(bench, resolver);
  drum.attachToSurfaceResolver(resolver);

  // 1. 在 1 楼（y = 0）撞向旋转后的工作台 (x=2.0, minX=1.6, maxX=2.4)：必须被精准推离阻挡！
  const hitGround = resolver.resolveCharacterMove({ x: 0.8, y: 0, z: 0 }, { x: 2.0, y: 0, z: 0 }, 0.42);
  assert.ok(hitGround.position.x <= 1.2, `1楼旋转家具必须阻挡玩家，实测 x=${hitGround.position.x}`);
  assert.ok(hitGround.collidedWallIds.includes(col.id));

  // 在 1 楼撞向圆柱油桶 (x=-1.5, r=0.45)：同样精准推离！
  const hitDrum = resolver.resolveCharacterMove({ x: -0.2, y: 0, z: 0 }, { x: -1.5, y: 0, z: 0 }, 0.42);
  assert.ok(hitDrum.position.x >= -0.65, `1楼圆柱油桶必须阻挡玩家，实测 x=${hitDrum.position.x}`);
  assert.ok(hitDrum.collidedWallIds.includes(drum.worldColliders[0].id));

  // 2. 在楼顶（y = 3.8）直接从工作台正上方走过 (x=0.8 -> x=3.2)：高度 [3.8, 5.55] 与家具 [0, 1.1] 无重叠，完全不误挡！
  const roofWalk = resolver.resolveCharacterMove({ x: 0.8, y: 3.8, z: 0 }, { x: 3.2, y: 3.8, z: 0 }, 0.42);
  assert.ok(Math.abs(roofWalk.position.x - 3.2) < 1e-3, `楼顶行走绝不可被1楼家具误挡，实测 x=${roofWalk.position.x}`);
  assert.equal(roofWalk.position.y, 3.8);
  assert.equal(roofWalk.collidedWallIds.length, 0);

  // 3. 100m 整格原点漂移后 1 楼家具碰撞体同步平移生效
  resolver.applyOriginShift(-100, 100);
  const shiftedHit = resolver.resolveCharacterMove(
    { x: -99.2, y: 0, z: 100 },
    { x: -98.0, y: 0, z: 100 },
    0.42
  );
  assert.ok(shiftedHit.position.x <= -98.8);
});

test('PrefabRegistry 支持同步 fallback 构建 + 异步热升级 GLB 并保留 DoubleSide 且释放 fallback 显存', async () => {
  let disposedFallbacks = 0;
  class MockNode {
    constructor(name = '') {
      this.name = name;
      this.children = [];
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.rotation = { x: 0, y: 0, z: 0 };
      this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    }
    add(c) { this.children.push(c); }
    remove(c) { this.children = this.children.filter((x) => x !== c); }
  }
  const mockThree = {
    DoubleSide: 2,
    Group: MockNode,
    BoxGeometry: class { dispose() { disposedFallbacks += 1; } },
    MeshStandardMaterial: class { constructor(p) { Object.assign(this, p); } dispose() { disposedFallbacks += 1; } },
    Mesh: class extends MockNode {
      constructor(g, m) { super(); this.isMesh = true; this.geometry = g; this.material = m; }
    },
  };

  const registry = createPrefabRegistry();
  registry.register({
    id: 'wasteland_tent',
    category: PREFAB_CATEGORIES.PROP,
    visual: {
      glbUrl: '/shared-assets/glb/props/tent.glb',
      preserveDoubleSide: true,
      proceduralFallback: { shape: 'box', size: [2.2, 1.8, 2.2] },
    },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [2.2, 1.8, 2.2], minY: 0, maxY: 1.8 }],
  });

  const glbMesh = new mockThree.Mesh({}, { side: 0, doubleSided: true });
  const instance = registry.instantiate(
    'wasteland_tent',
    { position: { x: 5, y: 0, z: -3 }, rotationY: 0.5 },
    {
      threeNamespace: mockThree,
      meshResolver: async () => glbMesh,
    }
  );

  // 同步阶段立即可见 fallback
  assert.equal(instance.object3D.children.length, 1);
  assert.ok(instance.object3D.children[0].name.includes('_fallback'));

  // 异步热升级完成：fallback 被移除释放，GLB 保留 DoubleSide
  await instance.upgradePromise;
  assert.equal(instance.object3D.children.length, 1);
  assert.equal(instance.object3D.children[0], glbMesh);
  assert.equal(glbMesh.material.side, 2);
  assert.equal(disposedFallbacks, 2); // geometry + material 均被回收
});
